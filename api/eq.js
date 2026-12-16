/* =====================================================================
   English Quest – LỚP ONLINE (Vercel Serverless Function)
   Học sinh vào lớp bằng mã lớp + họ tên + mã bí mật 4 số; tiến độ lưu lên mạng.
   Thầy cô tạo lớp, đăng nhập bằng PIN (kiểm tra trên máy chủ), xem điểm & câu hay sai.
   Lưu trữ: Upstash Redis (dùng chung cơ sở dữ liệu với bảng xếp hạng /api/world).

   POST /api/eq?a=...
     ping                                   → { ok }
     join        {code,name,pin}            → { sid, token, name, cname, isNew, profile? }
     sync        {token, profile, ev[]}     → { ok, score }
     board       {token}                    → { cname, rows:[{sid,name,score,st,lvl}] }
     createClass {code,name,pin,key}        → { token, code, name }
     teacherLogin{code,pin}                 → { token, code, name }
     dash        {token}                    → { code, cname, students[], questions[] }
     resetStudent{token,sid} · delStudent{token,sid} · changePin{token,pin}

   Điểm do máy chủ tính: +10 mỗi câu LẦN ĐẦU làm đúng, +20 mỗi trạm hoàn thành.
   Biến môi trường tuỳ chọn: TEACHER_KEY – nếu đặt, phải nhập đúng mã này mới tạo được lớp.
   ===================================================================== */
const crypto = require('crypto');

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const TEACHER_KEY = process.env.TEACHER_KEY || '';
const P = 'eq:c:';
const DAY = 86400;
const STU_TOK_TTL = String(240 * DAY), TCH_TOK_TTL = String(14 * DAY);
const MAX_OK = 1500, MAX_EV = 150, MAX_STUDENTS = 300;

async function redis(cmds) {
  const r = await fetch(URL_.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds)
  });
  if (!r.ok) throw new Error('Redis HTTP ' + r.status);
  const out = await r.json();
  return out.map((x) => { if (x && x.error) throw new Error(x.error); return x ? x.result : null; });
}

class HttpErr extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpErr(code, msg); };
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>"'`\\]/g, '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const int = (v, lo, hi) => { v = Math.floor(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo; };
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rid = (n) => crypto.randomBytes(n).toString('hex').slice(0, n);
const level = (xp) => Math.floor(xp / 100) + 1;
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
const nameKey = (n) => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hgetall = (arr) => { const o = {}; if (Array.isArray(arr)) for (let i = 0; i < arr.length; i += 2) o[arr[i]] = arr[i + 1]; else if (arr && typeof arr === 'object') Object.assign(o, arr); return o; };
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };

function body(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  if (Buffer.isBuffer(b)) { try { b = JSON.parse(b.toString('utf8')); } catch (e) { b = {}; } }
  if (b && typeof b === 'object' && !Array.isArray(b)) return b;
  return {};
}
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
async function readAll(req) {
  if (req.body !== undefined) return;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  req.body = Buffer.concat(chunks).toString('utf8');
}
const ipOf = (req) => String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || 'x').split(',')[0].trim().slice(0, 64);

// Đếm số lần sai (chống dò mã PIN / mã bí mật)
async function tooMany(key, max) { const [n] = await redis([['GET', key]]); return Number(n || 0) >= max; }
async function addFail(key, ttl) { const [n] = await redis([['INCR', key]]); if (Number(n) === 1) await redis([['EXPIRE', key, String(ttl)]]); }

// Mã PIN băm kèm mã lớp (không lưu PIN gốc)
const pinHash = (code, who, pin) => sha('eq|' + code + '|' + who + '|' + pin);

async function teacherOf(token) {
  if (!/^[a-f0-9]{40}$/.test(String(token || ''))) fail(401, 'Phiên đăng nhập giáo viên đã hết hạn. Hãy đăng nhập lại.');
  const [code] = await redis([['GET', P + 'tt:' + token]]);
  if (!code) fail(401, 'Phiên đăng nhập giáo viên đã hết hạn. Hãy đăng nhập lại.');
  const [cls] = await redis([['HGETALL', P + code]]);
  const c = hgetall(cls);
  if (!c.name) fail(401, 'Lớp không còn tồn tại.');
  return { code, cname: c.name, c };
}
async function studentOf(token) {
  if (!/^[a-f0-9]{40}$/.test(String(token || ''))) fail(401, 'Phiên vào lớp không hợp lệ.');
  const [v] = await redis([['GET', P + 'st:' + token]]);
  const t = json(v, null);
  if (!t || !t.code || !t.sid) fail(401, 'Phiên vào lớp đã hết hạn.');
  const [cname, exists] = await redis([['HGET', P + t.code, 'name'], ['EXISTS', P + t.code + ':s:' + t.sid]]);
  if (!cname || !Number(exists)) fail(401, 'Em không còn trong lớp này.');
  return { code: t.code, sid: t.sid, cname };
}

// Bỏ các phần không cần lưu trên máy chủ (mã bí mật của bảng xếp hạng / mã khôi phục…)
function safeProfile(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const o = Object.assign({}, p);
  delete o.online; delete o.w; delete o.bk;
  const s = JSON.stringify(o);
  return s.length > 120000 ? null : s;
}
function doneCount(p) { let n = 0; const st = (p && p.st) || {}; for (let i = 1; i <= 9; i++) if (st[i] && st[i].done) n++; return n; }
function wrongTop(p) {
  const w = (p && p.wrong) || {};
  return Object.values(w).filter((x) => x && !x.fixed && x.label).sort((a, b) => (b.n || 0) - (a.n || 0)).slice(0, 3).map((x) => clean(x.label, 80));
}
function skillStats(p) {
  const out = {}, s = (p && p.stats) || {};
  for (const k of Object.keys(s).slice(0, 12)) { const v = s[k] || {}; out[clean(k, 12)] = { c: int(v.c, 0, 1e6), t: int(v.t, 0, 1e6) }; }
  return out;
}

const actions = {
  async join(b) {
    const code = normCode(b.code), name = clean(b.name, 28), pin = String(b.pin || '').trim();
    if (code.length < 3) fail(400, 'Mã lớp chưa đúng.');
    if (nameKey(name).length < 2) fail(400, 'Em nhập họ và tên nhé.');
    if (!/^\d{4}$/.test(pin)) fail(400, 'Mã bí mật gồm đúng 4 chữ số.');
    const nk = nameKey(name), fk = P + 'fj:' + code + ':' + sha(nk).slice(0, 16);
    if (await tooMany(fk, 8)) fail(429, 'Em nhập sai mã bí mật quá nhiều lần. Đợi 15 phút hoặc nhờ thầy cô đặt lại mã.');
    const [cname, sidExist, nStu] = await redis([['HGET', P + code, 'name'], ['HGET', P + code + ':names', nk], ['HLEN', P + code + ':names']]);
    if (!cname) fail(404, 'Không tìm thấy lớp có mã này. Em hỏi lại thầy cô nhé.');
    let sid = sidExist, isNew = false, prof = null;
    if (sid) {
      const [h, pj] = await redis([['HGET', P + code + ':s:' + sid, 'pinh'], ['HGET', P + code + ':s:' + sid, 'prof']]);
      if (h && h !== pinHash(code, sid, pin)) { await addFail(fk, 900); fail(403, 'Sai mã bí mật. Nếu quên, em nhờ thầy cô bấm “Đặt lại mã”.'); }
      if (!h) await redis([['HSET', P + code + ':s:' + sid, 'pinh', pinHash(code, sid, pin)]]);
      prof = json(pj, null);
    } else {
      if (Number(nStu) >= MAX_STUDENTS) fail(403, 'Lớp đã đủ số học sinh.');
      sid = rid(10); isNew = true;
      const [ok] = await redis([['HSETNX', P + code + ':names', nk, sid]]);
      if (!Number(ok)) fail(409, 'Có bạn vừa vào lớp cùng tên. Em thử lại nhé.');
      await redis([['HSET', P + code + ':s:' + sid, 'name', name, 'pinh', pinHash(code, sid, pin), 'score', '0', 'xp', '0', 'st', '0', 'last', String(Date.now())]]);
    }
    const [sname] = await redis([['HGET', P + code + ':s:' + sid, 'name']]);
    const token = rid(40);
    await redis([['SET', P + 'st:' + token, JSON.stringify({ code, sid }), 'EX', STU_TOK_TTL]]);
    return { ok: true, sid, token, name: sname || name, cname, isNew, profile: prof };
  },

  async sync(b) {
    const s = await studentOf(b.token);
    const base = P + s.code + ':s:' + s.sid;
    const [rl] = await redis([['SET', P + 'rls:' + s.sid, '1', 'EX', '2', 'NX']]);
    if (rl === null) fail(429, 'Gửi quá nhanh.');
    const pj = safeProfile(b.profile), p = pj ? JSON.parse(pj) : null;
    const ev = Array.isArray(b.ev) ? b.ev.slice(0, MAX_EV) : [];
    // 1) Câu trả lời: thống kê cả lớp + cộng điểm câu lần đầu làm đúng
    const cmds = [], firstOk = [], stations = [];
    for (const e of ev) {
      if (!e || typeof e !== 'object') continue;
      if (e.st != null) { const i = int(e.st, 0, 9); if (i >= 1) stations.push(i); continue; }
      const k = clean(e.k, 80); if (!k) continue;
      cmds.push(['HINCRBY', P + s.code + ':qt', k, '1']);
      if (!e.ok) cmds.push(['HINCRBY', P + s.code + ':qw', k, '1']);
      cmds.push(['HSETNX', P + s.code + ':qm', k, JSON.stringify({ l: clean(e.l, 160), r: clean(e.r, 120), sk: clean(e.sk, 12) })]);
      if (e.ok) firstOk.push(k);
    }
    if (cmds.length) await redis(cmds);
    let add = 0;
    if (firstOk.length) {
      const [n] = await redis([['SCARD', base + ':ok']]);
      const room = Math.max(0, MAX_OK - Number(n || 0));
      const ks = [...new Set(firstOk)].slice(0, room);
      if (ks.length) { const r = await redis(ks.map((k) => ['SADD', base + ':ok', k])); add += 10 * r.reduce((a, x) => a + Number(x || 0), 0); }
    }
    if (stations.length) { const r = await redis([...new Set(stations)].map((i) => ['SADD', base + ':done', String(i)])); add += 20 * r.reduce((a, x) => a + Number(x || 0), 0); }
    // 2) Hồ sơ mới nhất (để đổi máy vẫn chơi tiếp) + số liệu cho trang giáo viên
    const set = ['HSET', base, 'last', String(Date.now())];
    if (p) {
      const xp = int(p.xp, 0, 1e6);
      set.push('prof', pj, 'xp', String(xp), 'lvl', String(level(xp)), 'st', String(doneCount(p)), 'stats', JSON.stringify(skillStats(p)), 'wrong', JSON.stringify(wrongTop(p)));
    }
    const out = await redis([set, ['HINCRBY', base, 'score', String(add)]]);
    return { ok: true, score: Number(out[1] || 0), added: add };
  },

  async board(b) {
    const s = await studentOf(b.token);
    const rows = await listStudents(s.code, ['name', 'score', 'st', 'lvl']);
    rows.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name, 'vi'));
    return { ok: true, cname: s.cname, rows: rows.map((r) => ({ sid: r.sid, name: r.name, score: r.score, st: r.st, lvl: r.lvl })) };
  },

  async createClass(b, req) {
    const code = normCode(b.code), name = clean(b.name, 40), pin = String(b.pin || '').trim();
    if (TEACHER_KEY && String(b.key || '').trim() !== TEACHER_KEY) fail(403, 'Mã đăng ký giáo viên chưa đúng.');
    if (code.length < 4) fail(400, 'Mã lớp cần 4–12 chữ cái hoặc số.');
    if (name.length < 2) fail(400, 'Thầy cô nhập tên lớp nhé.');
    if (!/^\d{4,8}$/.test(pin)) fail(400, 'Mã PIN gồm 4–8 chữ số.');
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) fail(400, 'Mã PIN quá dễ đoán (như 1234, 1111). Thầy cô chọn mã khác nhé.');
    const ik = P + 'fc:' + ipOf(req);
    if (await tooMany(ik, 20)) fail(429, 'Tạo quá nhiều lớp, thử lại sau.');
    const [ok] = await redis([['HSETNX', P + code, 'name', name]]);
    if (!Number(ok)) fail(409, 'Mã lớp này đã có người dùng. Thầy cô chọn mã khác nhé.');
    await addFail(ik, 3600);
    await redis([['HSET', P + code, 'pinh', pinHash(code, 'T', pin), 'created', String(Date.now())]]);
    const token = rid(40);
    await redis([['SET', P + 'tt:' + token, code, 'EX', TCH_TOK_TTL]]);
    return { ok: true, token, code, name };
  },

  async teacherLogin(b) {
    const code = normCode(b.code), pin = String(b.pin || '').trim();
    if (code.length < 3 || !/^\d{4,8}$/.test(pin)) fail(400, 'Nhập mã lớp và mã PIN (4–8 số).');
    const fk = P + 'ft:' + code;
    if (await tooMany(fk, 8)) fail(429, 'Sai PIN quá nhiều lần. Đợi 15 phút rồi thử lại.');
    const [cls] = await redis([['HGETALL', P + code]]);
    const c = hgetall(cls);
    if (!c.name || c.pinh !== pinHash(code, 'T', pin)) { await addFail(fk, 900); fail(403, 'Sai mã lớp hoặc mã PIN.'); }
    const token = rid(40);
    await redis([['SET', P + 'tt:' + token, code, 'EX', TCH_TOK_TTL]]);
    return { ok: true, token, code, name: c.name };
  },

  async dash(b) {
    const t = await teacherOf(b.token);
    const students = await listStudents(t.code, ['name', 'score', 'st', 'lvl', 'xp', 'stats', 'wrong', 'last']);
    students.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name, 'vi'));
    const [qt, qw, qm] = await redis([['HGETALL', P + t.code + ':qt'], ['HGETALL', P + t.code + ':qw'], ['HGETALL', P + t.code + ':qm']]);
    const T = hgetall(qt), W = hgetall(qw), M = hgetall(qm);
    const questions = Object.keys(T).map((k) => { const m = json(M[k], {}); return { k, l: m.l || '', r: m.r || '', sk: m.sk || '', t: Number(T[k] || 0), w: Number(W[k] || 0) }; })
      .filter((q) => q.t >= 3).sort((a, b2) => b2.w / b2.t - a.w / a.t || b2.w - a.w).slice(0, 80);
    return { ok: true, code: t.code, cname: t.cname, students, questions };
  },

  async resetStudent(b) {
    const t = await teacherOf(b.token);
    const sid = clean(b.sid, 20);
    await redis([['HDEL', P + t.code + ':s:' + sid, 'pinh']]);
    return { ok: true };
  },

  async delStudent(b) {
    const t = await teacherOf(b.token);
    const sid = clean(b.sid, 20), base = P + t.code + ':s:' + sid;
    const [nm] = await redis([['HGET', base, 'name']]);
    const cmds = [['DEL', base], ['DEL', base + ':ok'], ['DEL', base + ':done']];
    if (nm) cmds.push(['HDEL', P + t.code + ':names', nameKey(nm)]);
    await redis(cmds);
    return { ok: true };
  },

  async changePin(b) {
    const t = await teacherOf(b.token);
    const pin = String(b.pin || '').trim();
    if (!/^\d{4,8}$/.test(pin)) fail(400, 'Mã PIN gồm 4–8 chữ số.');
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) fail(400, 'Mã PIN quá dễ đoán (như 1234, 1111). Thầy cô chọn mã khác nhé.');
    await redis([['HSET', P + t.code, 'pinh', pinHash(t.code, 'T', pin)]]);
    return { ok: true };
  }
};

async function listStudents(code, fields) {
  const [names] = await redis([['HGETALL', P + code + ':names']]);
  const sids = Object.values(hgetall(names));
  if (!sids.length) return [];
  const data = await redis(sids.map((sid) => ['HMGET', P + code + ':s:' + sid, ...fields]));
  return sids.map((sid, i) => {
    const d = data[i] || [], o = { sid };
    fields.forEach((f, j) => { o[f] = d[j]; });
    o.name = o.name || 'Học sinh';
    for (const f of ['score', 'st', 'lvl', 'xp', 'last']) if (f in o) o[f] = Number(o[f] || 0);
    if ('lvl' in o && !o.lvl) o.lvl = 1;
    if ('stats' in o) o.stats = json(o.stats, {});
    if ('wrong' in o) o.wrong = json(o.wrong, []);
    return o;
  }).filter((o) => o.name);
}

module.exports = async function handler(req, res) {
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    const a = q.get('a') || '';
    if (!URL_ || !TOKEN) return send(res, a === 'ping' ? 200 : 503, { ok: false, error: 'Lớp online chưa được bật (chưa kết nối cơ sở dữ liệu).' });
    if (a === 'ping') return send(res, 200, { ok: true });
    if (!Object.prototype.hasOwnProperty.call(actions, a)) return send(res, 400, { error: 'Thao tác không hợp lệ.' });
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
    await readAll(req);
    const out = await actions[a](body(req), req);
    return send(res, 200, out);
  } catch (e) {
    if (e instanceof HttpErr) return send(res, e.code, { error: e.message });
    return send(res, 500, { error: 'Máy chủ đang bận, thử lại sau.' });
  }
};
