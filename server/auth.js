const crypto = require('node:crypto');
const { db } = require('./db');

function hash(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function hasUsers() {
  return db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0;
}

function createUser(username, password) {
  if (!username || !password || String(password).length < 6) throw Object.assign(new Error('Username and a password of at least 6 characters are required'), { status: 400 });
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO users (username, password_hash, salt) VALUES (?,?,?)').run(String(username).trim(), hash(password, salt), salt);
}

function login(username, password) {
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
  if (!u) return null;
  const a = Buffer.from(hash(password, u.salt), 'hex');
  const b = Buffer.from(u.password_hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, u.id);
  return { token, username: u.username };
}

function changePassword(userId, oldPw, newPw) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u || hash(oldPw, u.salt) !== u.password_hash) throw Object.assign(new Error('Current password is wrong'), { status: 400 });
  if (!newPw || String(newPw).length < 6) throw Object.assign(new Error('New password must be at least 6 characters'), { status: 400 });
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET password_hash=?, salt=? WHERE id=?').run(hash(newPw, salt), salt, userId);
}

function requireAuth(req, res, next) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  const row = token && db.prepare('SELECT s.user_id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(String(token));
  if (!row) return res.status(401).json({ error: 'Please log in' });
  req.user = { id: row.user_id, username: row.username, token };
  next();
}

function logout(token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

module.exports = { hasUsers, createUser, login, logout, changePassword, requireAuth };
