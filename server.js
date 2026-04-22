
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_FILE = path.join(ROOT, 'data', 'state.json');

const sessions = new Map();

function uid() { return crypto.randomUUID(); }

function defaultState() {
  const adminId = uid();
  return {
    settings: { logoType: 'default', logoData: '' },
    users: [{
      id: adminId,
      name: 'Administrator',
      playerName: 'DeltaAdmin',
      email: 'admin@deltagroup.local',
      password: 'Admin123!',
      phone: '',
      roles: ['Squad Leader'],
      bio: '',
      isAdmin: true,
      isActive: true,
      profileCompleted: true,
      createdAt: new Date().toISOString()
    }],
    trainings: [{
      id: uid(),
      title: 'Søndagstræning',
      date: '2026-04-26',
      time: '10:00',
      location: 'Skovbanen',
      description: 'Fælles træning for Delta Group.',
      createdAt: new Date().toISOString()
    }],
    theoryTasks: [{
      id: uid(),
      title: 'Grundregler for sikkerhed',
      category: 'Regler',
      dueDate: '2026-04-29',
      content: 'Læs gruppens sikkerhedsregler hjemme. Fokus på våbenhåndtering, safe zone og kommandoer under spil.',
      questions: '1. Hvornår skal magasin tages ud?\n2. Hvad gør man i safe zone?\n3. Hvem kalder man på ved skade?',
      createdAt: new Date().toISOString()
    }],
    taskProgress: [],
    announcements: [{
      id: uid(),
      title: 'Velkommen til Delta Group appen',
      text: 'Her kan du se opslag, billeder og teoriopgaver. Admin kan oprette nyt indhold direkte i appen.',
      image: '',
      createdAt: new Date().toISOString(),
      authorId: adminId
    }],
    responses: []
  };
}

function loadState() {
  if (!fs.existsSync(DATA_FILE)) {
    const state = defaultState();
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8');
    return state;
  }
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    const state = defaultState();
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8');
    return state;
  }
}

function saveState(state) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function sanitizeState(state, viewerId) {
  const viewer = state.users.find(u => u.id === viewerId);
  const admin = !!viewer?.isAdmin;
  return {
    settings: state.settings || { logoType: 'default', logoData: '' },
    users: state.users.map(u => ({
      id: u.id,
      name: u.name,
      playerName: u.playerName,
      email: admin || u.id === viewerId ? u.email : '',
      phone: admin || u.id === viewerId ? u.phone : '',
      roles: u.roles || [],
      bio: admin || u.id === viewerId ? (u.bio || '') : '',
      isAdmin: !!u.isAdmin,
      isActive: !!u.isActive,
      profileCompleted: !!u.profileCompleted,
      createdAt: u.createdAt
    })),
    trainings: state.trainings || [],
    theoryTasks: state.theoryTasks || [],
    taskProgress: state.taskProgress || [],
    announcements: state.announcements || [],
    responses: state.responses || [],
    currentUserId: viewerId
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, status, text, type='text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(text);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 25 * 1024 * 1024) {
        reject(new Error('For stor forespørgsel.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Ugyldig JSON.')); }
    });
    req.on('error', reject);
  });
}

function authUser(req, state) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !sessions.has(token)) return { token: '', user: null };
  const userId = sessions.get(token);
  return { token, user: state.users.find(u => u.id === userId) || null };
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.ico': 'image/x-icon'
  };
  return map[ext] || 'application/octet-stream';
}

function serveStatic(reqPath, res) {
  let filePath = path.join(PUBLIC_DIR, reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, 403, 'Forbidden');
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) filePath = path.join(PUBLIC_DIR, 'index.html');
  fs.readFile(filePath, (err, data) => {
    if (err) return sendText(res, 404, 'Ikke fundet');
    res.writeHead(200, { 'Content-Type': contentType(filePath) });
    res.end(data);
  });
}

async function handleAction(body, state, user) {
  const { type, payload } = body || {};
  function ensureAdmin() {
    if (!user.isAdmin) {
      const err = new Error('Kun admin');
      err.status = 403;
      throw err;
    }
  }
  switch (type) {
    case 'createMember': {
      ensureAdmin();
      const { name, email, password, playerName, phone, roles, isAdmin } = payload || {};
      if (!name || !email || !password) throw new Error('Udfyld navn, e-mail og kodeord.');
      if (state.users.some(u => u.email.toLowerCase() === String(email).toLowerCase())) throw new Error('Den e-mail findes allerede.');
      state.users.push({
        id: uid(),
        name: String(name).trim(),
        email: String(email).trim().toLowerCase(),
        password: String(password),
        playerName: String(playerName || '').trim(),
        phone: String(phone || '').trim(),
        roles: Array.isArray(roles) ? roles : [],
        bio: '',
        isAdmin: !!isAdmin,
        isActive: true,
        profileCompleted: !!(String(playerName || '').trim() && String(phone || '').trim()),
        createdAt: new Date().toISOString()
      });
      break;
    }
    case 'updateMember': {
      ensureAdmin();
      const target = state.users.find(u => u.id === payload?.id);
      if (!target) throw new Error('Medlem findes ikke.');
      target.name = String(payload.name || '').trim();
      target.playerName = String(payload.playerName || '').trim();
      target.phone = String(payload.phone || '').trim();
      target.roles = Array.isArray(payload.roles) ? payload.roles : [];
      target.isAdmin = !!payload.isAdmin;
      target.profileCompleted = !!(target.playerName && target.phone);
      break;
    }
    case 'toggleMemberActive': {
      ensureAdmin();
      const target = state.users.find(u => u.id === payload?.id);
      if (!target) throw new Error('Medlem findes ikke.');
      if (target.id === user.id && target.isAdmin) throw new Error('Du kan ikke deaktivere dig selv som admin.');
      target.isActive = !target.isActive;
      break;
    }
    case 'createTraining': {
      ensureAdmin();
      const { title, date, time, location, description } = payload || {};
      if (!title || !date || !time || !location) throw new Error('Udfyld titel, dato, tidspunkt og sted.');
      state.trainings.push({ id: uid(), title, date, time, location, description: description || '', createdAt: new Date().toISOString() });
      break;
    }
    case 'updateTraining': {
      ensureAdmin();
      const t = state.trainings.find(x => x.id === payload?.id);
      if (!t) throw new Error('Træning findes ikke.');
      Object.assign(t, {
        title: String(payload.title || '').trim(),
        date: String(payload.date || '').trim(),
        time: String(payload.time || '').trim(),
        location: String(payload.location || '').trim(),
        description: String(payload.description || '').trim()
      });
      break;
    }
    case 'deleteTraining': {
      ensureAdmin();
      state.trainings = state.trainings.filter(t => t.id !== payload?.id);
      state.responses = state.responses.filter(r => r.trainingId !== payload?.id);
      break;
    }
    case 'respondTraining': {
      const { trainingId, status } = payload || {};
      if (!['deltager', 'deltager_ikke'].includes(status)) throw new Error('Ugyldig status.');
      const existing = state.responses.find(r => r.trainingId === trainingId && r.userId === user.id);
      if (existing) existing.status = status;
      else state.responses.push({ id: uid(), trainingId, userId: user.id, status });
      break;
    }
    case 'createTheoryTask': {
      ensureAdmin();
      const { title, category, dueDate, content, questions } = payload || {};
      if (!title || !content) throw new Error('Udfyld mindst titel og opgavetekst.');
      state.theoryTasks.push({ id: uid(), title, category: category || '', dueDate: dueDate || '', content, questions: questions || '', createdAt: new Date().toISOString() });
      break;
    }
    case 'updateTheoryTask': {
      ensureAdmin();
      const task = state.theoryTasks.find(t => t.id === payload?.id);
      if (!task) throw new Error('Teoriopgave findes ikke.');
      Object.assign(task, {
        title: String(payload.title || '').trim(),
        category: String(payload.category || '').trim(),
        dueDate: String(payload.dueDate || '').trim(),
        content: String(payload.content || '').trim(),
        questions: String(payload.questions || '').trim()
      });
      break;
    }
    case 'deleteTheoryTask': {
      ensureAdmin();
      state.theoryTasks = state.theoryTasks.filter(t => t.id !== payload?.id);
      state.taskProgress = state.taskProgress.filter(p => p.taskId !== payload?.id);
      break;
    }
    case 'markTheoryDone': {
      const { taskId, done } = payload || {};
      let progress = state.taskProgress.find(p => p.taskId === taskId && p.userId === user.id);
      if (!progress) {
        progress = { id: uid(), taskId, userId: user.id, done: !!done, updatedAt: new Date().toISOString() };
        state.taskProgress.push(progress);
      } else {
        progress.done = !!done;
        progress.updatedAt = new Date().toISOString();
      }
      break;
    }
    case 'createAnnouncement': {
      ensureAdmin();
      const { title, text, image } = payload || {};
      if (!title || !text) throw new Error('Udfyld overskrift og tekst.');
      state.announcements.push({ id: uid(), title, text, image: image || '', createdAt: new Date().toISOString(), authorId: user.id });
      break;
    }
    case 'deleteAnnouncement': {
      ensureAdmin();
      state.announcements = state.announcements.filter(a => a.id !== payload?.id);
      break;
    }
    case 'saveProfile': {
      const target = state.users.find(u => u.id === user.id);
      const nextEmail = String(payload?.email || '').trim().toLowerCase();
      if (!nextEmail) throw new Error('E-mail mangler.');
      const emailInUse = state.users.some(u => u.id !== user.id && u.email.toLowerCase() === nextEmail);
      if (emailInUse) throw new Error('Den e-mail bruges allerede.');
      target.name = String(payload?.name || '').trim();
      target.playerName = String(payload?.playerName || '').trim();
      target.email = nextEmail;
      target.phone = String(payload?.phone || '').trim();
      target.bio = String(payload?.bio || '').trim();
      target.roles = Array.isArray(payload?.roles) ? payload.roles : [];
      if (payload?.password) target.password = String(payload.password);
      target.profileCompleted = !!(target.playerName && target.phone);
      break;
    }
    case 'saveCustomLogo': {
      ensureAdmin();
      state.settings.logoType = 'custom';
      state.settings.logoData = String(payload?.logoData || '');
      break;
    }
    case 'useDefaultLogo': {
      ensureAdmin();
      state.settings.logoType = 'default';
      state.settings.logoData = '';
      break;
    }
    case 'resetAppData': {
      ensureAdmin();
      const fresh = defaultState();
      saveState(fresh);
      sessions.clear();
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, fresh.users[0].id);
      return { state: sanitizeState(fresh, fresh.users[0].id), token };
    }
    default:
      throw new Error('Ukendt handling.');
  }
  saveState(state);
  return { state: sanitizeState(state, user.id) };
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const reqPath = parsed.pathname;
  const method = req.method || 'GET';

  if (method === 'GET' && reqPath === '/health') return sendText(res, 200, 'ok');

  if (method === 'POST' && reqPath === '/api/login') {
    try {
      const body = await parseBody(req);
      const state = loadState();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const user = state.users.find(u => u.email.toLowerCase() === email && u.password === password && u.isActive);
      if (!user) return sendJson(res, 401, { error: 'Forkert login eller brugeren er inaktiv.' });
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, user.id);
      return sendJson(res, 200, { token });
    } catch (e) {
      return sendJson(res, 400, { error: e.message || 'Noget gik galt.' });
    }
  }

  if (reqPath.startsWith('/api/')) {
    const state = loadState();
    const { token, user } = authUser(req, state);
    if (!user) return sendJson(res, 401, { error: 'Ikke logget ind' });

    if (method === 'POST' && reqPath === '/api/logout') {
      sessions.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && reqPath === '/api/state') {
      return sendJson(res, 200, sanitizeState(state, user.id));
    }

    if (method === 'POST' && reqPath === '/api/action') {
      try {
        const body = await parseBody(req);
        const result = await handleAction(body, state, user);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (e) {
        return sendJson(res, e.status || 400, { error: e.message || 'Noget gik galt.' });
      }
    }

    return sendJson(res, 404, { error: 'API ikke fundet.' });
  }

  if (method === 'GET') return serveStatic(reqPath, res);
  return sendText(res, 405, 'Metode ikke tilladt');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Delta Group kører på http://localhost:${PORT}`);
});
