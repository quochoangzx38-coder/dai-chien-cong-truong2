'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const DB_FILE = path.join(__dirname, 'data.json');
const ATTACKS = ['p1', 'p2', 'p3', 'kick', 'e1', 'e2', 'ek', 'slam'];
const AVATARS = ['👤', '👷', '😎', '🐯', '🐲', '⚡'];

let db = { users: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) {}
const save = () => fs.writeFile(DB_FILE, JSON.stringify(db), () => {});

const sessions = new Map(); // token -> phiên đăng nhập
const rooms = new Map();    // tên phòng -> {pass, max, owner}
let nextId = 1, nextTeam = 1;

class Err extends Error {}
const fail = m => { throw new Err(m); };
const str = (v, n) => String(v === undefined || v === null ? '' : v).slice(0, n);
const num = (v, lim) => Math.max(-lim, Math.min(lim, Number(v) || 0));
const hash = (pass, salt) => crypto.scryptSync(pass, salt, 32).toString('hex');
const userOf = name => { const k = str(name, 16).toLowerCase(); return Object.prototype.hasOwnProperty.call(db.users, k) ? db.users[k] : null; };

const send = (s, msg) => { if (s.res) s.res.write('data: ' + JSON.stringify(msg) + '\n\n'); };
const inRoom = room => [...sessions.values()].filter(s => s.room === room);
const toRoom = (s, msg) => { for (const o of inRoom(s.room)) if (o !== s) send(o, msg); };
const findOnline = name => [...sessions.values()].find(s => s.user.name.toLowerCase() === str(name, 16).toLowerCase());
const info = (s, text) => send(s, { t: 'info', text });
const publicPlayer = s => ({ id: s.id, name: s.user.name, look: s.look, p: s.pos });

function leave(s) {
  if (!s.room) return;
  const room = s.room;
  toRoom(s, { t: 'left', id: s.id, name: s.user.name });
  s.room = null; s.pos = null;
  if (!inRoom(room).length) rooms.delete(room);
}
function drop(s) {
  leave(s);
  if (s.res) s.res.end();
  sessions.delete(s.token);
}
function startSession(user) {
  for (const o of sessions.values()) if (o.user === user) drop(o);
  const s = { token: crypto.randomBytes(24).toString('hex'), id: nextId++, user, res: null,
    room: null, pos: null, look: {}, avatar: '👤', team: 0, invite: 0, seen: Date.now(), chatAt: 0 };
  sessions.set(s.token, s);
  return { token: s.token, name: user.name, admin: user.admin, money: user.money };
}

function command(s, text) {
  const [cmd, name, ...rest] = text.split(/\s+/);
  const target = name ? findOnline(name) : null;
  if (cmd === '/w') {
    if (!target) fail('Người này không online');
    const msg = { t: 'chat', at: Date.now(), private: true, from: s.user.name, text: rest.join(' ') };
    send(target, msg); if (target !== s) send(s, msg);
  } else if (cmd === '/d') {
    if (!s.team) fail('Bạn chưa có đội');
    const msg = { t: 'chat', at: Date.now(), from: '[đội] ' + s.user.name, text: [name, ...rest].join(' ') };
    for (const o of sessions.values()) if (o.team === s.team) send(o, msg);
  } else if (cmd === '/ban') {
    const u = userOf(name);
    if (!u || u === s.user) fail('Không kết bạn được');
    const me = s.user.name.toLowerCase(), them = u.name.toLowerCase();
    if (!s.user.friends.includes(them)) s.user.friends.push(them);
    if (!u.friends.includes(me)) u.friends.push(me);
    save();
    info(s, 'Đã kết bạn với ' + u.name);
    if (target) info(target, s.user.name + ' đã kết bạn với bạn');
  } else if (cmd === '/moi') {
    if (!target || target === s) fail('Người này không online');
    if (!s.team) s.team = nextTeam++;
    target.invite = s.team;
    info(s, 'Đã mời ' + target.user.name);
    info(target, s.user.name + ' mời bạn vào đội. Bấm "Nhận lời mời".');
  } else if (cmd === '/ok') {
    if (!s.invite) fail('Không có lời mời nào');
    s.team = s.invite; s.invite = 0;
    for (const o of sessions.values()) if (o.team === s.team) info(o, s.user.name + ' đã vào đội');
  } else if (cmd === '/roidoi') {
    s.team = 0; info(s, 'Đã rời đội');
  } else if (cmd === '/dong' || cmd === '/kick') {
    const room = rooms.get(s.room);
    if (!s.user.admin && !(room && room.owner === s.user.name)) fail('Chỉ chủ phòng hoặc Admin làm được');
    const list = cmd === '/dong' ? inRoom(s.room) : inRoom(s.room).filter(o => o === target);
    for (const o of list) { send(o, { t: 'kicked' }); leave(o); }
  } else if (cmd === '/tien') {
    if (!s.user.admin) fail('Chỉ Admin làm được');
    const u = userOf(name), money = Math.floor(num(rest[0], 1e6));
    if (!u || money <= 0) fail('Cú pháp: /tien tên số_xu');
    u.money += money; save();
    info(s, 'Đã cấp ' + money + ' xu cho ' + u.name);
    const o = findOnline(u.name); if (o) send(o, { t: 'money', money: u.money });
  } else fail('Lệnh không tồn tại');
}

const api = {
  register(d) {
    const name = str(d.name, 16).trim(), pass = str(d.pass, 100);
    if (!/^[\p{L}\p{N}_]{3,16}$/u.test(name) || name === '__proto__') fail('Tên 3-16 ký tự, chỉ gồm chữ, số, dấu _');
    if (pass.length < 8) fail('Mật khẩu ít nhất 8 ký tự');
    if (userOf(name)) fail('Tên đã có người dùng');
    const salt = crypto.randomBytes(16).toString('hex');
    const user = { name, salt, hash: hash(pass, salt), admin: !!ADMIN_KEY && d.adminKey === ADMIN_KEY, money: 0, friends: [], minutes: 0 };
    db.users[name.toLowerCase()] = user; save();
    return startSession(user);
  },
  login(d) {
    const user = userOf(str(d.name, 16).trim());
    if (!user || user.locked > Date.now()) fail(user ? 'Sai quá nhiều lần, thử lại sau 1 phút' : 'Sai tên hoặc mật khẩu');
    if (hash(str(d.pass, 100), user.salt) !== user.hash) {
      user.fails = (user.fails || 0) + 1;
      if (user.fails >= 5) { user.fails = 0; user.locked = Date.now() + 60000; }
      fail('Sai tên hoặc mật khẩu');
    }
    user.fails = 0;
    if (ADMIN_KEY && d.adminKey === ADMIN_KEY) { user.admin = true; save(); }
    return startSession(user);
  },
  logout(d, s) { drop(s); return {}; },
  join(d, s) {
    const name = str(d.room, 20).trim() || 'Thế giới chung';
    const pass = str(d.pass, 50);
    let room = rooms.get(name);
    if (d.create) {
      if (room) fail('Phòng đã tồn tại, hãy bấm Vào phòng');
      room = { pass, max: Math.max(2, Math.min(30, Math.floor(Number(d.max)) || 10)), owner: s.user.name };
    } else if (!room) {
      if (name !== 'Thế giới chung') fail('Không có phòng này');
      room = { pass: '', max: 30, owner: '' };
    }
    if (room.pass !== pass) fail('Sai mật khẩu phòng');
    if (inRoom(name).filter(o => o !== s).length >= room.max) fail('Phòng đã đầy');
    leave(s);
    rooms.set(name, room);
    s.room = name;
    s.look = {};
    for (const [k, v] of Object.entries(d.look || {}).slice(0, 30)) if (Number.isInteger(v) && v >= 0 && v < 20) s.look[k] = v;
    const players = inRoom(name).filter(o => o !== s).map(publicPlayer);
    toRoom(s, Object.assign({ t: 'joined' }, publicPlayer(s)));
    return { room: name, players, area: Math.floor(Math.max(0, Math.min(7, Number(d.area) || 0))) };
  },
  leave(d, s) { leave(s); return {}; },
  pos(d, s) {
    if (!s.room) return {};
    s.pos = { x: num(d.x, 120), y: num(d.y, 40), z: num(d.z, 120), f: num(d.f, 1e4), a: ATTACKS.includes(d.a) ? d.a : null };
    toRoom(s, { t: 'pos', id: s.id, p: s.pos });
    return {};
  },
  chat(d, s) {
    const text = str(d.text, 160).trim();
    if (!text) return {};
    if (Date.now() - s.chatAt < 300) fail('Bạn nhắn nhanh quá');
    s.chatAt = Date.now();
    if (text[0] === '/') command(s, text);
    else if (s.room) for (const o of inRoom(s.room)) send(o, { t: 'chat', at: Date.now(), from: s.user.name, text });
    return {};
  },
  avatar(d, s) { if (AVATARS.includes(d.avatar)) s.avatar = d.avatar; return {}; },
  claim(d, s) { const money = s.user.money; s.user.money = 0; if (money) save(); return { money }; },
  who(d, s) {
    const room = rooms.get(s.room);
    return {
      owner: !!room && (room.owner === s.user.name || s.user.admin),
      players: (s.room ? inRoom(s.room) : []).map(o => ({ id: o.id, name: o.user.name, avatar: o.avatar,
        level: 1 + Math.floor(o.user.minutes / 10), me: o === s, mate: o !== s && !!s.team && o.team === s.team })),
      friends: s.user.friends.map(n => userOf(n)).filter(Boolean).map(u => ({ name: u.name, online: !!findOnline(u.name) }))
    };
  }
};

function gamePage() {
  const files = fs.readdirSync(__dirname).filter(f => f.toLowerCase().endsWith('.html'));
  const file = files.includes('index.html') ? 'index.html' : files[0];
  return file ? path.join(__dirname, file) : null;
}
function reply(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/events') {
    const s = sessions.get(url.searchParams.get('token'));
    if (!s) { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.write(': ok\n\n');
    if (s.res) s.res.end();
    s.res = res; s.seen = Date.now();
    req.on('close', () => { if (s.res === res) { s.res = null; s.seen = Date.now(); } });
    return;
  }
  if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 10000) req.destroy(); });
    req.on('end', () => {
      try {
        const name = url.pathname.slice(5), d = JSON.parse(body || '{}') || {};
        if (!Object.prototype.hasOwnProperty.call(api, name)) fail('Không có chức năng này');
        let s = null;
        if (name !== 'register' && name !== 'login') {
          s = sessions.get(d.token);
          if (!s) fail('Hãy đăng nhập lại');
          s.seen = Date.now();
        }
        reply(res, 200, api[name](d, s));
      } catch (e) {
        if (!(e instanceof Err)) console.error(e);
        reply(res, 400, { error: e instanceof Err ? e.message : 'Yêu cầu không hợp lệ' });
      }
    });
    return;
  }
  const page = req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html') && gamePage();
  if (!page) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
}).listen(PORT, () => console.log('Máy chủ chạy ở cổng ' + PORT));

setInterval(() => { // giữ kết nối, đuổi người đã thoát
  for (const s of sessions.values()) {
    if (s.res) s.res.write(': ping\n\n');
    else if (Date.now() - s.seen > 30000) drop(s);
  }
}, 15000);
setInterval(() => { for (const s of sessions.values()) if (s.room) s.user.minutes++; save(); }, 60000);
