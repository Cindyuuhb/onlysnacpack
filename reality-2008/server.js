/* ==================== REALITY (2008) BACKEND ====================
   Stack: Node.js + Express + SQLite (better-sqlite3) + JWT + WebSocket
   ================================================================= */

require('dotenv').config();
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const http = require('http');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const cors = require('cors');
const Database = require('better-sqlite3');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'REALITY_2008_SECRET_KEY_CHANGE_IN_PRODUCTION';
const UPLOAD_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH 
    ? '/app/uploads' 
    : path.join(__dirname, 'uploads');
// Ensure upload directories exist
['avatars', 'banners', 'posts', 'games', 'stories', 'snackpack'].forEach(d => {
    const dir = path.join(UPLOAD_DIR, d);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// ==================== DATABASE ====================
const db = new Database(process.env.RAILWAY_VOLUME_MOUNT_PATH 
    ? '/app/reality2008.db' 
    : 'reality2008.db');
db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    avatar TEXT,
    banner TEXT,
    bio TEXT DEFAULT '',
    signal INTEGER DEFAULT 0,
    is_admin INTEGER DEFAULT 0,
    joined_at INTEGER DEFAULT (strftime('%s','now') * 1000),
    last_active INTEGER DEFAULT (strftime('%s','now') * 1000),
    is_online INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS login_attempts (
    username TEXT PRIMARY KEY,
    count INTEGER DEFAULT 0,
    last_attempt INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    comm_id TEXT,
    text TEXT DEFAULT '',
    photo TEXT,
    video TEXT,
    audio TEXT,
    audio_name TEXT,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000),
    views INTEGER DEFAULT 0,
    tags TEXT DEFAULT '[]',
    poll TEXT,
    reports TEXT DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS post_likes (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS post_reposts (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS post_saves (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS post_pins (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, user_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS communities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    color TEXT DEFAULT '#ff3333',
    banner TEXT,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS community_members (
    community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (community_id, user_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS follows (
    follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (follower_id, following_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (blocker_id, blocked_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000),
    read INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000),
    read INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media TEXT NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS story_views (
    story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (story_id, user_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    uploaded_at INTEGER DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS snackpack (
    id TEXT PRIMARY KEY,
    image TEXT,
    video TEXT,
    caption TEXT,
    author TEXT NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS snackpack_settings (
    key TEXT PRIMARY KEY,
    value TEXT
);
`);

// Seed defaults
db.prepare(`INSERT OR IGNORE INTO snackpack_settings (key, value) VALUES (?, ?)`).run('access_code', 'cindy');
db.prepare(`INSERT OR IGNORE INTO snackpack_settings (key, value) VALUES (?, ?)`).run('header_color', '#ff3333');

// Seed system account if empty
const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
if (userCount === 0) {
    const hash = bcrypt.hashSync('system', 10);
    const now = Date.now();
    db.prepare(`INSERT INTO users (id, username, password_hash, bio, is_admin, signal, is_online, last_active)
                VALUES (?, ?, ?, ?, 1, 999, 1, ?)`)
      .run('u_system', 'system', hash, 'REALITY (2008) SYSTEM ACCOUNT', now);
}

// ==================== MIDDLEWARE ====================
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, 'public'))); // serve your HTML frontend

function auth(req, res, next) {
    const header = req.headers.authorization;
    if (!header) return res.status(401).json({ error: 'No token' });
    const token = header.split(' ')[1];
    try {
        req.user = jwt.verify(token, JWT_SECRET);
        next();
    } catch {
        return res.status(403).json({ error: 'Invalid token' });
    }
}

function adminOnly(req, res, next) {
    if (!req.user?.isAdmin) return res.status(403).json({ error: 'Admin only' });
    next();
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        let folder = 'posts';
        if (req.path.includes('avatar')) folder = 'avatars';
        else if (req.path.includes('banner')) folder = 'banners';
        else if (req.path.includes('game')) folder = 'games';
        else if (req.path.includes('story')) folder = 'stories';
        else if (req.path.includes('snackpack')) folder = 'snackpack';
        cb(null, path.join(UPLOAD_DIR, folder));
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname) || '';
        cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

// ==================== HELPERS ====================
function generateId(prefix) { return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`; }
function touchUser(userId) {
    db.prepare('UPDATE users SET last_active = ?, is_online = 1 WHERE id = ?').run(Date.now(), userId);
}

const clients = new Map();
function broadcast(toUserIds, payload) {
    const msg = JSON.stringify(payload);
    toUserIds.forEach(uid => {
        const set = clients.get(uid);
        if (set) set.forEach(ws => { if (ws.readyState === 1) ws.send(msg); });
    });
}

wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    if (!token) return ws.close();
    try {
        const user = jwt.verify(token, JWT_SECRET);
        ws.userId = user.id;
        if (!clients.has(user.id)) clients.set(user.id, new Set());
        clients.get(user.id).add(ws);
        touchUser(user.id);
        ws.send(JSON.stringify({ type: 'connected', userId: user.id }));
    } catch { return ws.close(); }

    ws.on('close', () => {
        if (ws.userId && clients.has(ws.userId)) {
            clients.get(ws.userId).delete(ws);
            if (clients.get(ws.userId).size === 0) {
                db.prepare('UPDATE users SET is_online = 0 WHERE id = ?').run(ws.userId);
                clients.delete(ws.userId);
            }
        }
    });
});

// ==================== AUTH ====================
app.post('/api/auth/register', (req, res) => {
    const { username, password } = req.body;
    const u = (username || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(u)) return res.status(400).json({ error: 'Username: 3-20 chars, lowercase, numbers, underscores only' });
    if (!password || password.length < 6) return res.status(400).json({ error: 'Password must be 6+ characters' });

    const exists = db.prepare('SELECT 1 FROM users WHERE username = ?').get(u);
    if (exists) return res.status(409).json({ error: 'Username taken' });

    const id = generateId('u');
    const hash = bcrypt.hashSync(password, 10);
    const now = Date.now();
    db.prepare('INSERT INTO users (id, username, password_hash, joined_at, last_active, is_online) VALUES (?, ?, ?, ?, ?, 1)')
      .run(id, u, hash, now, now);

    const isAdmin = db.prepare('SELECT COUNT(*) as c FROM users').get().c === 1;
    if (isAdmin) db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(id);

    const token = jwt.sign({ id, username: u, isAdmin: isAdmin }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id, username: u, isAdmin } });
});

app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body;
    const u = (username || '').trim().toLowerCase();
    const now = Date.now();

    const attempt = db.prepare('SELECT * FROM login_attempts WHERE username = ?').get(u);
    if (attempt && attempt.count >= 5 && now - attempt.last_attempt < 300000) {
        return res.status(429).json({ error: 'Too many attempts. Wait 5 minutes.' });
    }

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(u);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
        db.prepare(`INSERT INTO login_attempts (username, count, last_attempt) VALUES (?, 1, ?)
                    ON CONFLICT(username) DO UPDATE SET count = count + 1, last_attempt = ?`)
          .run(u, now, now);
        const a = db.prepare('SELECT count FROM login_attempts WHERE username = ?').get(u);
        return res.status(401).json({ error: `Invalid credentials (${a.count}/5)` });
    }

    db.prepare('DELETE FROM login_attempts WHERE username = ?').run(u);
    db.prepare('UPDATE users SET is_online = 1, last_active = ? WHERE id = ?').run(now, user.id);

    const token = jwt.sign({ id: user.id, username: user.username, isAdmin: !!user.is_admin }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user.id, username: user.username, isAdmin: !!user.is_admin } });
});

app.post('/api/auth/logout', auth, (req, res) => {
    db.prepare('UPDATE users SET is_online = 0, last_active = ? WHERE id = ?').run(Date.now(), req.user.id);
    res.json({ ok: true });
});

app.post('/api/auth/change-password', auth, (req, res) => {
    const { oldPassword, newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) return res.status(400).json({ error: 'Password must be 6+ chars' });
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(oldPassword, user.password_hash)) return res.status(400).json({ error: 'Wrong current password' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(newPassword, 10), req.user.id);
    res.json({ ok: true });
});

app.delete('/api/auth/account', auth, (req, res) => {
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
    res.json({ ok: true });
});

// ==================== USERS ====================
app.get('/api/users/me', auth, (req, res) => {
    touchUser(req.user.id);
    const u = db.prepare('SELECT id, username, avatar, banner, bio, signal, is_admin, joined_at, last_active, is_online FROM users WHERE id = ?').get(req.user.id);
    const posts = db.prepare('SELECT COUNT(*) as c FROM posts WHERE user_id = ?').get(req.user.id).c;
    const comms = db.prepare('SELECT COUNT(*) as c FROM community_members WHERE user_id = ?').get(req.user.id).c;
    const following = db.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').get(req.user.id).c;
    const followers = db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(req.user.id).c;
    const views = db.prepare('SELECT COALESCE(SUM(views),0) as v FROM posts WHERE user_id = ?').get(req.user.id).v;
    res.json({ ...u, posts, comms, following, followers, views });
});

app.get('/api/users/:id', auth, (req, res) => {
    const u = db.prepare('SELECT id, username, avatar, banner, bio, signal, is_admin, joined_at, last_active, is_online FROM users WHERE id = ?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    const posts = db.prepare('SELECT COUNT(*) as c FROM posts WHERE user_id = ?').get(req.params.id).c;
    const comms = db.prepare('SELECT COUNT(*) as c FROM community_members WHERE user_id = ?').get(req.params.id).c;
    const following = db.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').get(req.params.id).c;
    const followers = db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(req.params.id).c;
    const isFollowing = !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.user.id, req.params.id);
    const isBlocked = !!db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(req.user.id, req.params.id);
    res.json({ ...u, posts, comms, following, followers, isFollowing, isBlocked });
});

app.get('/api/users/:id/posts', auth, (req, res) => {
    const posts = db.prepare(`
        SELECT p.*,
            (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) as likes_count,
            (SELECT COUNT(*) FROM post_reposts WHERE post_id = p.id) as reposts_count,
            (SELECT COUNT(*) FROM comments WHERE post_id = p.id) as comments_count,
            EXISTS(SELECT 1 FROM post_likes WHERE post_id = p.id AND user_id = ?) as liked,
            EXISTS(SELECT 1 FROM post_reposts WHERE post_id = p.id AND user_id = ?) as reposted,
            EXISTS(SELECT 1 FROM post_saves WHERE post_id = p.id AND user_id = ?) as saved,
            EXISTS(SELECT 1 FROM post_pins WHERE post_id = p.id AND user_id = ?) as pinned
        FROM posts p WHERE p.user_id = ? ORDER BY p.created_at DESC LIMIT 50
    `).all(req.user.id, req.user.id, req.user.id, req.user.id, req.params.id);
    res.json(posts);
});

app.put('/api/users/bio', auth, (req, res) => {
    const bio = (req.body.bio || '').substring(0, 200);
    db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(bio, req.user.id);
    res.json({ ok: true });
});

app.post('/api/users/avatar', auth, upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    const url = `/uploads/avatars/${req.file.filename}`;
    db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(url, req.user.id);
    res.json({ url });
});

app.post('/api/users/banner', auth, upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    const url = `/uploads/banners/${req.file.filename}`;
    db.prepare('UPDATE users SET banner = ? WHERE id = ?').run(url, req.user.id);
    res.json({ url });
});

app.get('/api/users/search/all', auth, (req, res) => {
    const q = (req.query.q || '').toLowerCase();
    const blocked = db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?').all(req.user.id).map(r => r.blocked_id);
    const users = db.prepare(`SELECT id, username, avatar, bio, signal FROM users WHERE username LIKE ? AND id != ? LIMIT 20`)
        .all(`%${q}%`, req.user.id);
    res.json(users.filter(u => !blocked.includes(u.id)));
});

// ==================== FOLLOW / BLOCK ====================
app.post('/api/follow/:id', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.user.id, req.params.id);
    if (exists) {
        db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.user.id, req.params.id);
        res.json({ following: false });
    } else {
        db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id) VALUES (?, ?)').run(req.user.id, req.params.id);
        const nid = generateId('n');
        db.prepare('INSERT INTO notifications (id, to_id, text) VALUES (?, ?, ?)').run(nid, req.params.id, `${req.user.username} started following you`);
        broadcast([req.params.id], { type: 'notification', id: nid, text: `${req.user.username} started following you` });
        res.json({ following: true });
    }
});

app.post('/api/block/:id', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(req.user.id, req.params.id);
    if (exists) {
        db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(req.user.id, req.params.id);
        res.json({ blocked: false });
    } else {
        db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)').run(req.user.id, req.params.id);
        db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.user.id, req.params.id);
        db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.params.id, req.user.id);
        res.json({ blocked: true });
    }
});

// ==================== POSTS ====================
app.get('/api/posts', auth, (req, res) => {
    touchUser(req.user.id);
    const sort = req.query.sort || 'latest';
    const commId = req.query.comm_id || null;
    const blocked = db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?').all(req.user.id).map(r => r.blocked_id);
    const blockedPlaceholders = blocked.length ? blocked.map(()=>'?').join(',') : "'__none__'";

    let sql = `
        SELECT p.*, u.username, u.avatar, u.is_admin,
            (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) as likes_count,
            (SELECT COUNT(*) FROM post_reposts WHERE post_id = p.id) as reposts_count,
            (SELECT COUNT(*) FROM comments WHERE post_id = p.id) as comments_count,
            EXISTS(SELECT 1 FROM post_likes WHERE post_id = p.id AND user_id = ?) as liked,
            EXISTS(SELECT 1 FROM post_reposts WHERE post_id = p.id AND user_id = ?) as reposted,
            EXISTS(SELECT 1 FROM post_saves WHERE post_id = p.id AND user_id = ?) as saved,
            EXISTS(SELECT 1 FROM post_pins WHERE post_id = p.id AND user_id = ?) as pinned
        FROM posts p JOIN users u ON p.user_id = u.id
        WHERE p.user_id NOT IN (${blockedPlaceholders})
    `;
    const params = [req.user.id, req.user.id, req.user.id, req.user.id, ...blocked];

    if (commId) { sql += ' AND p.comm_id = ?'; params.push(commId); }
    if (sort === 'saved') {
        sql += ' AND EXISTS(SELECT 1 FROM post_saves WHERE post_id = p.id AND user_id = ?)';
        params.push(req.user.id);
    }
    if (sort === 'following') {
        sql += ` AND (p.user_id = ? OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = ?))`;
        params.push(req.user.id, req.user.id);
    }

    if (sort === 'trending') {
        sql += ` ORDER BY ((COALESCE(likes_count,0)*3) + (COALESCE(comments_count,0)*2) + (p.views*0.1) - ((strftime('%s','now')*1000 - p.created_at)/86400000.0)) DESC`;
    } else {
        sql += ` ORDER BY p.created_at DESC`;
    }
    sql += ' LIMIT 100';

    const posts = db.prepare(sql).all(...params);
    res.json(posts);
});

app.post('/api/posts', auth, upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'audio', maxCount: 1 }]), (req, res) => {
    const { text, comm_id, poll_opt1, poll_opt2, tags } = req.body;
    const id = generateId('p');
    const photo = req.files?.photo?.[0] ? `/uploads/posts/${req.files.photo[0].filename}` : null;
    const video = req.files?.video?.[0] ? `/uploads/posts/${req.files.video[0].filename}` : null;
    const audio = req.files?.audio?.[0] ? `/uploads/posts/${req.files.audio[0].filename}` : null;
    const audioName = audio ? (req.body.audio_name || 'track') : null;
    const tagList = JSON.stringify((tags || '').match(/#\w+/g) || []);
    let poll = null;
    if (poll_opt1 && poll_opt2) poll = JSON.stringify({ opt1: poll_opt1, opt2: poll_opt2, v1: 0, v2: 0, voters: [] });

    db.prepare(`INSERT INTO posts (id, user_id, comm_id, text, photo, video, audio, audio_name, tags, poll)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.user.id, comm_id || null, text || '', photo, video, audio, audioName, tagList, poll);

    db.prepare('UPDATE users SET signal = signal + 10 WHERE id = ?').run(req.user.id);

    const post = db.prepare('SELECT p.*, u.username, u.avatar FROM posts p JOIN users u ON p.user_id = u.id WHERE p.id = ?').get(id);
    broadcast([], { type: 'new_post', post });
    res.json(post);
});

app.delete('/api/posts/:id', auth, (req, res) => {
    const post = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Not found' });
    if (post.user_id !== req.user.id && !req.user.isAdmin) return res.status(403).json({ error: 'Forbidden' });
    db.prepare('DELETE FROM posts WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

app.post('/api/posts/:id/like', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (exists) {
        db.prepare('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?').run(req.params.id, req.user.id);
        res.json({ liked: false });
    } else {
        db.prepare('INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
        const post = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(req.params.id);
        if (post && post.user_id !== req.user.id) {
            const nid = generateId('n');
            db.prepare('INSERT INTO notifications (id, to_id, text) VALUES (?, ?, ?)').run(nid, post.user_id, `${req.user.username} liked your broadcast`);
            broadcast([post.user_id], { type: 'notification', id: nid });
        }
        res.json({ liked: true });
    }
});

app.post('/api/posts/:id/repost', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM post_reposts WHERE post_id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (exists) {
        db.prepare('DELETE FROM post_reposts WHERE post_id = ? AND user_id = ?').run(req.params.id, req.user.id);
        res.json({ reposted: false });
    } else {
        db.prepare('INSERT INTO post_reposts (post_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
        const post = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(req.params.id);
        if (post && post.user_id !== req.user.id) {
            const nid = generateId('n');
            db.prepare('INSERT INTO notifications (id, to_id, text) VALUES (?, ?, ?)').run(nid, post.user_id, `${req.user.username} reposted your broadcast`);
            broadcast([post.user_id], { type: 'notification', id: nid });
        }
        res.json({ reposted: true });
    }
});

app.post('/api/posts/:id/save', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM post_saves WHERE post_id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (exists) {
        db.prepare('DELETE FROM post_saves WHERE post_id = ? AND user_id = ?').run(req.params.id, req.user.id);
        res.json({ saved: false });
    } else {
        db.prepare('INSERT INTO post_saves (post_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
        res.json({ saved: true });
    }
});

app.post('/api/posts/:id/pin', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM post_pins WHERE post_id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (exists) {
        db.prepare('DELETE FROM post_pins WHERE post_id = ? AND user_id = ?').run(req.params.id, req.user.id);
        res.json({ pinned: false });
    } else {
        db.prepare('INSERT INTO post_pins (post_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
        res.json({ pinned: true });
    }
});

app.post('/api/posts/:id/view', auth, (req, res) => {
    db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

app.post('/api/posts/:id/comment', auth, (req, res) => {
    const { text } = req.body;
    if (!text || !text.trim()) return res.status(400).json({ error: 'Empty comment' });
    const id = generateId('c');
    db.prepare('INSERT INTO comments (id, post_id, user_id, username, text) VALUES (?, ?, ?, ?, ?)')
      .run(id, req.params.id, req.user.id, req.user.username, text.trim());
    const post = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(req.params.id);
    if (post && post.user_id !== req.user.id) {
        const nid = generateId('n');
        db.prepare('INSERT INTO notifications (id, to_id, text) VALUES (?, ?, ?)').run(nid, post.user_id, `${req.user.username} commented on your broadcast`);
        broadcast([post.user_id], { type: 'notification', id: nid });
    }
    res.json({ id, username: req.user.username, text: text.trim(), created_at: Date.now() });
});

app.post('/api/posts/:id/vote', auth, (req, res) => {
    const { option } = req.body;
    const post = db.prepare('SELECT poll FROM posts WHERE id = ?').get(req.params.id);
    if (!post || !post.poll) return res.status(400).json({ error: 'No poll' });
    let poll = JSON.parse(post.poll);
    if (!poll.voters) poll.voters = [];
    if (poll.voters.includes(req.user.id)) return res.status(409).json({ error: 'Already voted' });
    poll.voters.push(req.user.id);
    if (option === 1) poll.v1++; else poll.v2++;
    db.prepare('UPDATE posts SET poll = ? WHERE id = ?').run(JSON.stringify(poll), req.params.id);
    res.json(poll);
});

app.post('/api/posts/:id/report', auth, (req, res) => {
    const post = db.prepare('SELECT reports FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Not found' });
    let reports = JSON.parse(post.reports || '[]');
    reports.push({ by: req.user.id, time: Date.now() });
    db.prepare('UPDATE posts SET reports = ? WHERE id = ?').run(JSON.stringify(reports), req.params.id);
    res.json({ ok: true });
});

// ==================== SEARCH ====================
app.get('/api/search', auth, (req, res) => {
    const q = (req.query.q || '').toLowerCase();
    const tab = req.query.tab || 'posts';
    const blocked = db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?').all(req.user.id).map(r => r.blocked_id);
    const blockedIn = blocked.length ? blocked.map(()=>'?').join(',') : "'__none__'";

    if (tab === 'posts') {
        const posts = db.prepare(`
            SELECT p.*, u.username, u.avatar,
                (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) as likes_count,
                (SELECT COUNT(*) FROM comments WHERE post_id = p.id) as comments_count
            FROM posts p JOIN users u ON p.user_id = u.id
            WHERE p.text LIKE ? AND p.user_id NOT IN (${blockedIn})
            ORDER BY p.created_at DESC LIMIT 50
        `).all(`%${q}%`, ...blocked);
        res.json(posts);
    } else if (tab === 'users') {
        const users = db.prepare("SELECT id, username, avatar, bio, signal FROM users WHERE username LIKE ? AND id != ? LIMIT 20")
            .all(`%${q}%`, req.user.id);
        res.json(users.filter(u => !blocked.includes(u.id)));
    } else if (tab === 'channels') {
        const comms = db.prepare("SELECT * FROM communities WHERE name LIKE ? OR description LIKE ? LIMIT 20")
            .all(`%${q}%`, `%${q}%`);
        res.json(comms);
    } else if (tab === 'tags') {
        const tag = q.startsWith('#') ? q : '#'+q;
        const posts = db.prepare(`
            SELECT p.*, u.username, u.avatar FROM posts p
            JOIN users u ON p.user_id = u.id
            WHERE p.tags LIKE ? AND p.user_id NOT IN (${blockedIn})
            ORDER BY p.created_at DESC LIMIT 50
        `).all(`%${tag}%`, ...blocked);
        res.json(posts);
    }
});

// ==================== EXPLORE ====================
app.get('/api/explore', auth, (req, res) => {
    const posts = db.prepare('SELECT p.*, u.username, u.avatar FROM posts p JOIN users u ON p.user_id = u.id').all();
    const users = db.prepare('SELECT id, username, avatar, bio, signal, is_admin, is_online, last_active FROM users').all();

    const trending = posts.map(p => ({
        ...p,
        _heat: ((p.likes_count||0)*3 + (p.comments_count||0)*2 + (p.views||0)*0.1)
    })).sort((a,b) => b._heat - a._heat).slice(0, 5);

    const creators = users.map(u => ({
        ...u,
        _score: (u.signal||0) + posts.filter(p => p.user_id === u.id).length * 5
    })).sort((a,b) => b._score - a._score).slice(0, 5);

    const lb = users.map(u => ({
        name: u.username,
        score: (u.signal||0) + posts.filter(p => p.user_id === u.id).length * 10
    })).sort((a,b) => b.score - a.score).slice(0, 10);

    const tagMap = {};
    posts.forEach(p => {
        try { JSON.parse(p.tags || '[]').forEach(t => tagMap[t] = (tagMap[t]||0)+1); } catch(e){}
    });
    const trendingTags = Object.entries(tagMap).sort((a,b) => b[1]-a[1]).slice(0, 8);

    const following = db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.user.id).map(r => r.following_id);
    const blocked = db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?').all(req.user.id).map(r => r.blocked_id);
    const suggested = users.filter(u => u.id !== req.user.id && !following.includes(u.id) && !blocked.includes(u.id)).slice(0, 5);

    const now = Date.now();
    const online = users.filter(u => u.is_online && (now - u.last_active) < 120000);

    res.json({ trending, creators, leaderboard: lb, trendingTags, suggested, online });
});

// ==================== COMMUNITIES ====================
app.get('/api/communities', auth, (req, res) => {
    const comms = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM community_members WHERE community_id = c.id) as member_count FROM communities c').all();
    const joined = db.prepare('SELECT community_id FROM community_members WHERE user_id = ?').all(req.user.id).map(r => r.community_id);
    res.json(comms.map(c => ({ ...c, joined: joined.includes(c.id) })));
});

app.post('/api/communities', auth, upload.single('banner'), (req, res) => {
    const { name, description, color } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    const id = generateId('c');
    const banner = req.file ? `/uploads/banners/${req.file.filename}` : null;
    db.prepare('INSERT INTO communities (id, name, description, color, banner, creator_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, name, description || '', color || '#ff3333', banner, req.user.id);
    db.prepare('INSERT INTO community_members (community_id, user_id) VALUES (?, ?)').run(id, req.user.id);
    res.json({ id, name, description, color, banner, creator_id: req.user.id });
});

app.get('/api/communities/:id', auth, (req, res) => {
    const c = db.prepare('SELECT * FROM communities WHERE id = ?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Not found' });
    const members = db.prepare('SELECT user_id FROM community_members WHERE community_id = ?').all(req.params.id).map(r => r.user_id);
    const posts = db.prepare(`
        SELECT p.*, u.username, u.avatar,
            (SELECT COUNT(*) FROM post_likes WHERE post_id = p.id) as likes_count,
            (SELECT COUNT(*) FROM comments WHERE post_id = p.id) as comments_count
        FROM posts p JOIN users u ON p.user_id = u.id
        WHERE p.comm_id = ? ORDER BY p.created_at DESC LIMIT 100
    `).all(req.params.id);
    res.json({ ...c, members, posts, joined: members.includes(req.user.id) });
});

app.post('/api/communities/:id/join', auth, (req, res) => {
    const exists = db.prepare('SELECT 1 FROM community_members WHERE community_id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (exists) {
        db.prepare('DELETE FROM community_members WHERE community_id = ? AND user_id = ?').run(req.params.id, req.user.id);
        res.json({ joined: false });
    } else {
        db.prepare('INSERT INTO community_members (community_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
        res.json({ joined: true });
    }
});

// ==================== MESSAGES ====================
app.get('/api/messages/threads', auth, (req, res) => {
    const rows = db.prepare(`
        SELECT DISTINCT CASE WHEN from_id = ? THEN to_id ELSE from_id END as other_id
        FROM messages WHERE from_id = ? OR to_id = ?
    `).all(req.user.id, req.user.id, req.user.id);
    const threads = rows.map(r => {
        const u = db.prepare('SELECT id, username, avatar, is_online, last_active FROM users WHERE id = ?').get(r.other_id);
        const last = db.prepare(`
            SELECT * FROM messages
            WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
            ORDER BY created_at DESC LIMIT 1
        `).get(req.user.id, r.other_id, r.other_id, req.user.id);
        const unread = db.prepare(`
            SELECT COUNT(*) as c FROM messages WHERE to_id = ? AND from_id = ? AND read = 0
        `).get(req.user.id, r.other_id).c;
        return { user: u, lastMessage: last, unread };
    });
    res.json(threads);
});

app.get('/api/messages/:userId', auth, (req, res) => {
    const msgs = db.prepare(`
        SELECT * FROM messages
        WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
        ORDER BY created_at ASC LIMIT 200
    `).all(req.user.id, req.params.userId, req.params.userId, req.user.id);
    db.prepare('UPDATE messages SET read = 1 WHERE to_id = ? AND from_id = ?').run(req.user.id, req.params.userId);
    res.json(msgs);
});

app.post('/api/messages/:userId', auth, (req, res) => {
    const { text } = req.body;
    if (!text || !text.trim()) return res.status(400).json({ error: 'Empty message' });
    const id = generateId('m');
    db.prepare('INSERT INTO messages (id, from_id, to_id, text) VALUES (?, ?, ?, ?)')
      .run(id, req.user.id, req.params.userId, text.trim());
    const nid = generateId('n');
    db.prepare('INSERT INTO notifications (id, to_id, text) VALUES (?, ?, ?)')
      .run(nid, req.params.userId, `New signal from ${req.user.username}`);
    broadcast([req.params.userId], { type: 'message', from: req.user.id, text: text.trim() });
    res.json({ id, from_id: req.user.id, to_id: req.params.userId, text: text.trim(), created_at: Date.now(), read: 0 });
});

// ==================== NOTIFICATIONS ====================
app.get('/api/notifications', auth, (req, res) => {
    const notifs = db.prepare('SELECT * FROM notifications WHERE to_id = ? ORDER BY created_at DESC LIMIT 50').all(req.user.id);
    res.json(notifs);
});

app.post('/api/notifications/:id/read', auth, (req, res) => {
    db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND to_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
});

// ==================== STORIES ====================
app.get('/api/stories', auth, (req, res) => {
    const following = db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.user.id).map(r => r.following_id);
    const ids = [req.user.id, ...following];
    if (!ids.length) return res.json([]);
    const stories = db.prepare(`
        SELECT s.*, u.username, u.avatar,
            EXISTS(SELECT 1 FROM story_views WHERE story_id = s.id AND user_id = ?) as seen
        FROM stories s JOIN users u ON s.user_id = u.id
        WHERE s.user_id IN (${ids.map(()=>'?').join(',')}) AND s.created_at > ?
        ORDER BY s.created_at DESC
    `).all(req.user.id, ...ids, Date.now() - 86400000);
    res.json(stories);
});

app.post('/api/stories', auth, upload.single('media'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No media' });
    const id = generateId('s');
    const media = `/uploads/stories/${req.file.filename}`;
    db.prepare('INSERT INTO stories (id, user_id, media) VALUES (?, ?, ?)').run(id, req.user.id, media);
    res.json({ id, media, created_at: Date.now() });
});

app.post('/api/stories/:id/view', auth, (req, res) => {
    db.prepare('INSERT OR IGNORE INTO story_views (story_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
    res.json({ ok: true });
});

// ==================== GAMES ====================
app.get('/api/games', auth, (req, res) => {
    const games = db.prepare('SELECT g.*, u.username FROM games g JOIN users u ON g.user_id = u.id ORDER BY g.uploaded_at DESC').all();
    res.json(games);
});

app.post('/api/games', auth, upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    if (req.file.size > 2 * 1024 * 1024) return res.status(400).json({ error: 'Max 2MB' });
    const id = generateId('g');
    const name = req.body.name || req.file.originalname.replace('.html', '');
    db.prepare('INSERT INTO games (id, name, file_path, user_id) VALUES (?, ?, ?, ?)')
      .run(id, name, req.file.path, req.user.id);
    res.json({ id, name, file_path: req.file.path });
});

app.get('/api/games/:id/play', auth, (req, res) => {
    const game = db.prepare('SELECT file_path FROM games WHERE id = ?').get(req.params.id);
    if (!game) return res.status(404).json({ error: 'Not found' });
    res.sendFile(path.resolve(game.file_path));
});

app.delete('/api/games/:id', auth, (req, res) => {
    const game = db.prepare('SELECT user_id, file_path FROM games WHERE id = ?').get(req.params.id);
    if (!game) return res.status(404).json({ error: 'Not found' });
    if (game.user_id !== req.user.id && !req.user.isAdmin) return res.status(403).json({ error: 'Forbidden' });
    try { fs.unlinkSync(game.file_path); } catch(e){}
    db.prepare('DELETE FROM games WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

// ==================== ONLYSNACKPACK ====================
app.get('/api/snackpack', auth, (req, res) => {
    const items = db.prepare('SELECT * FROM snackpack ORDER BY created_at DESC').all();
    const settings = db.prepare('SELECT * FROM snackpack_settings').all();
    const config = {};
    settings.forEach(s => config[s.key] = s.value);
    res.json({ items, settings: config });
});

app.post('/api/snackpack', auth, upload.single('file'), (req, res) => {
    const { caption, code } = req.body;
    const storedCode = db.prepare('SELECT value FROM snackpack_settings WHERE key = ?').get('access_code');
    if (!storedCode || code !== storedCode.value) return res.status(403).json({ error: 'Invalid access code' });
    if (!req.file) return res.status(400).json({ error: 'No file' });

    const id = generateId('sp');
    const isVideo = req.file.mimetype.startsWith('video/');
    const url = `/uploads/snackpack/${req.file.filename}`;
    db.prepare('INSERT INTO snackpack (id, image, video, caption, author) VALUES (?, ?, ?, ?, ?)')
      .run(id, isVideo ? null : url, isVideo ? url : null, caption || 'ONLYSNACKPACK content', req.user.username);
    res.json({ id, url, caption });
});

app.put('/api/snackpack/settings', auth, (req, res) => {
    const { headerColor } = req.body;
    if (headerColor) db.prepare(`INSERT INTO snackpack_settings (key, value) VALUES ('header_color', ?)
        ON CONFLICT(key) DO UPDATE SET value = ?`).run(headerColor, headerColor);
    res.json({ ok: true });
});

// ==================== ADMIN ====================
app.get('/api/admin/stats', auth, adminOnly, (req, res) => {
    const users = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
    const posts = db.prepare('SELECT COUNT(*) as c FROM posts').get().c;
    const comms = db.prepare('SELECT COUNT(*) as c FROM communities').get().c;
    const games = db.prepare('SELECT COUNT(*) as c FROM games').get().c;
    const msgs = db.prepare('SELECT COUNT(*) as c FROM messages').get().c;
    const online = db.prepare("SELECT COUNT(*) as c FROM users WHERE is_online = 1 AND last_active > ?").get(Date.now() - 300000).c;
    res.json({ users, posts, comms, games, messages: msgs, online });
});

app.get('/api/admin/reports', auth, adminOnly, (req, res) => {
    const posts = db.prepare("SELECT * FROM posts WHERE reports != '[]'").all();
    const result = posts.map(p => {
        const u = db.prepare('SELECT username FROM users WHERE id = ?').get(p.user_id);
        return { ...p, author: u?.username, reports: JSON.parse(p.reports) };
    });
    res.json(result);
});

app.delete('/api/admin/posts/:id', auth, adminOnly, (req, res) => {
    db.prepare('DELETE FROM posts WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

app.post('/api/admin/posts/:id/clear-reports', auth, adminOnly, (req, res) => {
    db.prepare("UPDATE posts SET reports = '[]' WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
});

app.post('/api/admin/users/:id/ban', auth, adminOnly, (req, res) => {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'Cannot ban self' });
    db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

// ==================== START ====================
server.listen(PORT, () => {
    console.log(`REALITY (2008) server running on http://localhost:${PORT}`);
    console.log(`Uploads: ${UPLOAD_DIR}`);
});