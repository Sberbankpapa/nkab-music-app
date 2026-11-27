import express from 'express';
import helmet from 'helmet';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const TRACKS_FILE = path.join(DATA_DIR, 'tracks.json');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const scrypt = promisify(crypto.scrypt);
const SESSION_SECRET = process.env.SESSION_SECRET || 'local-development-secret-change-before-deploying';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const ONLINE_WINDOW = 50 * 1000;
const MAX_TRACK_BYTES = 50 * 1024 * 1024;
const MAX_USER_STORAGE = 500 * 1024 * 1024;
const MAX_TRACKS_PER_USER = 150;
const ALLOWED_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.oga', '.m4a', '.mp4', '.aac', '.flac', '.opus', '.webm', '.aiff']);
const AUDIO_MIME_BY_EXTENSION = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/ogg', '.webm': 'audio/webm', '.aiff': 'audio/aiff' };
const presence = new Map();
const attempts = new Map();

if (process.env.NODE_ENV === 'production' && (SESSION_SECRET.length < 32 || SESSION_SECRET === 'local-development-secret-change-before-deploying')) {
  throw new Error('В production задайте SESSION_SECRET длиной не менее 32 символов.');
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'data:']
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '24kb' }));
app.use(express.urlencoded({ extended: false, limit: '8kb' }));

let users = [];
let tracks = [];
let writeQueue = Promise.resolve();

async function loadJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.writeFile(file, `${JSON.stringify(fallback, null, 2)}\n`, 'utf8');
    return fallback;
  }
}

async function loadData() {
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  const loadedUsers = await loadJson(USERS_FILE, []);
  const loadedTracks = await loadJson(TRACKS_FILE, []);
  users = Array.isArray(loadedUsers) ? loadedUsers : [];
  tracks = Array.isArray(loadedTracks) ? loadedTracks : [];
}

function saveJson(file, value) {
  writeQueue = writeQueue.then(async () => {
    const temp = `${file}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await fs.rename(temp, file);
  });
  return writeQueue;
}
const saveUsers = () => saveJson(USERS_FILE, users);
const saveTracks = () => saveJson(TRACKS_FILE, tracks);

function safeUser(user) {
  return { id: user.id, name: user.name, createdAt: user.createdAt };
}
function accountUser(user) {
  return { ...safeUser(user), email: user.email };
}
function safeTrack(track) {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    fileName: track.fileName,
    sizeBytes: track.sizeBytes,
    favorite: Boolean(track.favorite),
    createdAt: track.createdAt,
    url: `/api/tracks/${encodeURIComponent(track.id)}/audio`
  };
}

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
}
function makeSession(userId) {
  const payload = Buffer.from(JSON.stringify({ sub: userId, exp: Date.now() + SESSION_TTL })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key === name) {
      try { return decodeURIComponent(part.slice(index + 1).trim()); }
      catch { return null; }
    }
  }
  return null;
}
function sessionUser(req) {
  const token = readCookie(req, 'nkab_session');
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded.sub || !Number.isFinite(decoded.exp) || decoded.exp < Date.now()) return null;
    return users.find(user => user.id === decoded.sub) || null;
  } catch {
    return null;
  }
}
function setSession(res, userId) {
  const token = makeSession(userId);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `nkab_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}${secure}`);
}
function clearSession(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `nkab_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}
function requireAuth(req, res, next) {
  const user = sessionUser(req);
  if (!user) return res.status(401).json({ error: 'Сначала войдите в аккаунт.' });
  req.user = user;
  next();
}
function rateLimit({ windowMs = 10 * 60 * 1000, max = 12 } = {}) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const current = attempts.get(key);
    if (!current || current.until < now) {
      attempts.set(key, { count: 1, until: now + windowMs });
      return next();
    }
    current.count += 1;
    if (current.count > max) return res.status(429).json({ error: 'Слишком много попыток. Попробуйте позже.' });
    next();
  };
}
async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64);
  return { salt, hash: derived.toString('hex') };
}
async function passwordMatches(password, user) {
  const derived = await scrypt(password, user.passwordSalt, 64);
  const stored = Buffer.from(user.passwordHash, 'hex');
  return stored.length === derived.length && crypto.timingSafeEqual(stored, derived);
}
function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}
function decodedHeader(req, key, maxLength) {
  try { return cleanText(decodeURIComponent(req.get(key) || ''), maxLength); }
  catch { return ''; }
}
function trackForUser(id, userId) {
  return tracks.find(track => track.id === id && track.userId === userId) || null;
}

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'nkab', time: new Date().toISOString() }));

app.post('/api/register', rateLimit({ max: 8 }), async (req, res, next) => {
  try {
    const name = cleanText(req.body.name, 24);
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (name.length < 2) return res.status(400).json({ error: 'Имя должно содержать минимум 2 символа.' });
    if (!emailOk) return res.status(400).json({ error: 'Введите корректный адрес электронной почты.' });
    if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Пароль должен содержать от 8 до 128 символов.' });
    if (users.some(user => user.email === email)) return res.status(409).json({ error: 'Этот email уже зарегистрирован. Войдите в аккаунт.' });

    const credentials = await hashPassword(password);
    const user = {
      id: crypto.randomUUID(), name, email,
      passwordSalt: credentials.salt,
      passwordHash: credentials.hash,
      createdAt: new Date().toISOString()
    };
    users.push(user);
    await saveUsers();
    presence.set(user.id, Date.now());
    setSession(res, user.id);
    res.status(201).json({ user: accountUser(user) });
  } catch (error) { next(error); }
});

app.post('/api/login', rateLimit({ max: 12 }), async (req, res, next) => {
  try {
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = users.find(item => item.email === email);
    if (!user || !(await passwordMatches(password, user))) return res.status(401).json({ error: 'Неверный email или пароль.' });
    presence.set(user.id, Date.now());
    setSession(res, user.id);
    res.json({ user: accountUser(user) });
  } catch (error) { next(error); }
});

app.post('/api/logout', (req, res) => {
  const user = sessionUser(req);
  if (user) presence.delete(user.id);
  clearSession(res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = sessionUser(req);
  if (!user) return res.status(401).json({ error: 'Не выполнен вход.' });
  presence.set(user.id, Date.now());
  res.json({ user: accountUser(user) });
});

app.post('/api/presence', requireAuth, (req, res) => {
  presence.set(req.user.id, Date.now());
  res.json({ ok: true });
});

app.get('/api/community', requireAuth, (req, res) => {
  const now = Date.now();
  const online = users
    .filter(user => user.id !== req.user.id && now - (presence.get(user.id) || 0) < ONLINE_WINDOW)
    .sort((a, b) => (presence.get(b.id) || 0) - (presence.get(a.id) || 0))
    .map(safeUser);
  const recent = [...users].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 12).map(safeUser);
  res.json({ online, recent, totalUsers: users.length });
});

// Personal cloud library: uploads are private to the account that owns them.
app.get('/api/tracks', requireAuth, (req, res) => {
  const mine = tracks.filter(track => track.userId === req.user.id).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  res.json({ tracks: mine.map(safeTrack), usedBytes: mine.reduce((sum, track) => sum + track.sizeBytes, 0), quotaBytes: MAX_USER_STORAGE });
});

app.put('/api/tracks', requireAuth, express.raw({ type: 'application/octet-stream', limit: MAX_TRACK_BYTES }), async (req, res, next) => {
  let storedPath;
  try {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Файл пустой или не был передан.' });
    const originalName = decodedHeader(req, 'X-File-Name', 180);
    const extension = path.extname(originalName).toLowerCase();
    if (!originalName || !ALLOWED_AUDIO_EXTENSIONS.has(extension)) return res.status(415).json({ error: 'Этот аудиоформат не поддерживается.' });
    if (req.body.length > MAX_TRACK_BYTES) return res.status(413).json({ error: 'Размер одной записи не должен превышать 50 МБ.' });

    const mine = tracks.filter(track => track.userId === req.user.id);
    const used = mine.reduce((sum, track) => sum + track.sizeBytes, 0);
    if (mine.length >= MAX_TRACKS_PER_USER) return res.status(409).json({ error: `Можно хранить не более ${MAX_TRACKS_PER_USER} записей.` });
    if (used + req.body.length > MAX_USER_STORAGE) return res.status(409).json({ error: 'В личной фонотеке закончилось место (500 МБ).' });

    const id = crypto.randomUUID();
    const storedFileName = `${id}${extension}`;
    storedPath = path.join(UPLOADS_DIR, storedFileName);
    await fs.writeFile(storedPath, req.body, { flag: 'wx' });
    const title = decodedHeader(req, 'X-Track-Title', 120) || originalName.replace(/\.[^.]+$/, '');
    const artist = decodedHeader(req, 'X-Track-Artist', 100) || 'Личная запись';
    const declaredType = cleanText(req.get('X-Audio-Type') || '', 100);
    const track = {
      id, userId: req.user.id, title, artist, fileName: originalName,
      storedFileName, mimeType: declaredType.startsWith('audio/') ? declaredType : (AUDIO_MIME_BY_EXTENSION[extension] || 'application/octet-stream'),
      sizeBytes: req.body.length, favorite: false, createdAt: new Date().toISOString()
    };
    tracks.push(track);
    await saveTracks();
    res.status(201).json({ track: safeTrack(track) });
  } catch (error) {
    if (storedPath) await fs.rm(storedPath, { force: true }).catch(() => {});
    next(error);
  }
});

app.get('/api/tracks/:id/audio', requireAuth, async (req, res, next) => {
  try {
    const track = trackForUser(req.params.id, req.user.id);
    if (!track) return res.status(404).json({ error: 'Запись не найдена.' });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', track.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', 'inline');
    res.sendFile(path.join(UPLOADS_DIR, track.storedFileName), error => { if (error && !res.headersSent) next(error); });
  } catch (error) { next(error); }
});

app.patch('/api/tracks/:id/favorite', requireAuth, async (req, res, next) => {
  try {
    const track = trackForUser(req.params.id, req.user.id);
    if (!track) return res.status(404).json({ error: 'Запись не найдена.' });
    if (typeof req.body.favorite !== 'boolean') return res.status(400).json({ error: 'Укажите состояние избранного.' });
    track.favorite = req.body.favorite;
    await saveTracks();
    res.json({ track: safeTrack(track) });
  } catch (error) { next(error); }
});

app.delete('/api/tracks/:id', requireAuth, async (req, res, next) => {
  try {
    const track = trackForUser(req.params.id, req.user.id);
    if (!track) return res.status(404).json({ error: 'Запись не найдена.' });
    tracks = tracks.filter(item => item.id !== track.id);
    await saveTracks();
    await fs.rm(path.join(UPLOADS_DIR, track.storedFileName), { force: true });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  const status = Number(error.status || error.statusCode) || 500;
  const message = status === 413 ? 'Файл слишком большой. Максимальный размер — 50 МБ.' : 'Внутренняя ошибка сервера. Попробуйте ещё раз.';
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: status === 413 ? message : status < 500 ? (error.message || message) : message });
});

await loadData();
app.listen(PORT, '0.0.0.0', () => {
  console.log(`СШ / NKAB запущен на порту ${PORT}`);
  console.log(`Хранилище данных: ${DATA_DIR}`);
});

setInterval(() => {
  const cutoff = Date.now() - ONLINE_WINDOW * 3;
  for (const [userId, lastSeen] of presence.entries()) if (lastSeen < cutoff) presence.delete(userId);
  const now = Date.now();
  for (const [key, value] of attempts.entries()) if (value.until < now) attempts.delete(key);
}, 60_000).unref();
