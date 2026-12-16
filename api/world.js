/* =====================================================================
   English Quest – BẢNG XẾP HẠNG TOÀN BỘ NGƯỜI CHƠI (Vercel Serverless Function)
   Lưu trữ: Upstash Redis (qua REST API, không cần cài thư viện).
   Biến môi trường (Vercel tự thêm khi kết nối Upstash Redis vào dự án):
     KV_REST_API_URL + KV_REST_API_TOKEN   hoặc
     UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN

   GET  /api/world?a=ping                 → { ok: true } khi đã có cơ sở dữ liệu
   POST /api/world?a=sync  {id,sec,name,cls,xp,st,stars,shirt}
                                          → { ok, rank, total }
   GET  /api/world?a=top&n=50&id=...      → { ok, rows:[{name,cls,xp,lvl,st,stars,shirt,me}], me, total }
   POST /api/world?a=bksave {code?,sec?,profile} → { ok, code, sec? }   (MÃ KHÔI PHỤC: lưu bản sao hồ sơ)
   POST /api/world?a=bkload {code}              → { ok, profile, sec }  (lấy lại hồ sơ ở máy khác)
   ===================================================================== */
const crypto = require('crypto');

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const P = 'eq:w:';            // tiền tố khoá
const RANK = P + 'rank';      // sorted set: điểm = XP
const MAX_XP = 200000;        // chặn số liệu vô lý
const MAX_JUMP = 5000;        // XP tăng tối đa mỗi lần gửi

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

const clean = (s, n) => String(s == null ? '' : s).replace(/[<>"'`\\]/g, '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const int = (v, lo, hi) => { v = Math.floor(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo; };
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const level = (xp) => Math.floor(xp / 100) + 1;
// Bảo vệ thông tin trẻ em: chỉ hiện TÊN + chữ cái đầu của HỌ ("Nguyễn Minh An" → "An N.")
function shortName(name) {
  const w = clean(name, 28).split(' ').filter(Boolean);
  if (!w.length) return 'Bạn nhỏ';
  if (w.length === 1) return w[0].slice(0, 16);
  return w[w.length - 1].slice(0, 16) + ' ' + w[0][0].toUpperCase() + '.';
}

function body(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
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
  // Môi trường không tự đọc body (chạy thử ngoài Vercel)
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  req.body = raw;
}

module.exports = async function handler(req, res) {
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    const a = q.get('a') || '';
    if (!URL_ || !TOKEN) return send(res, a === 'ping' ? 200 : 503, { ok: false, error: 'Bảng xếp hạng toàn bộ chưa được bật (chưa kết nối cơ sở dữ liệu).' });

    if (a === 'ping') return send(res, 200, { ok: true });

    if (a === 'sync') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
      await readAll(req);
      const b = body(req);
      const id = clean(b.id, 32), sec = String(b.sec || '');
      if (!/^[a-z0-9]{12,32}$/.test(id) || sec.length < 16 || sec.length > 64) return send(res, 400, { error: 'Dữ liệu không hợp lệ.' });
      const key = P + 'p:' + id;
      // Giới hạn tần suất: 1 lần / 3 giây cho mỗi người chơi
      const [rl, h, oldXp] = await redis([['SET', P + 'rl:' + id, '1', 'EX', '3', 'NX'], ['HGET', key, 'h'], ['ZSCORE', RANK, id]]);
      if (rl === null) return send(res, 429, { error: 'Gửi quá nhanh, thử lại sau.' });
      const hs = sha(sec);
      if (h && h !== hs) return send(res, 403, { error: 'Sai mã người chơi.' });
      let xp = int(b.xp, 0, MAX_XP);
      const prev = oldXp == null ? 0 : Number(oldXp);
      if (xp > prev + MAX_JUMP) xp = prev + MAX_JUMP;
      const st = int(b.st, 0, 9), stars = int(b.stars, 0, 27);
      const shirt = /^#[0-9a-fA-F]{6}$/.test(String(b.shirt || '')) ? b.shirt : '#1e63d6';
      const name = shortName(b.name), cls = clean(b.cls, 12);
      const out = await redis([
        ['HSET', key, 'h', hs, 'n', name, 'c', cls, 'xp', String(xp), 'st', String(st), 'sr', String(stars), 'sh', shirt, 'u', String(Date.now())],
        ['ZADD', RANK, String(xp), id],
        ['ZREVRANK', RANK, id],
        ['ZCARD', RANK]
      ]);
      return send(res, 200, { ok: true, rank: Number(out[2]) + 1, total: Number(out[3]) });
    }

    if (a === 'top') {
      const n = int(q.get('n') || 50, 1, 100);
      const me = clean(q.get('id'), 32);
      const [ids, total, myRank, myXp] = await redis([
        ['ZREVRANGE', RANK, '0', String(n - 1)],
        ['ZCARD', RANK],
        me ? ['ZREVRANK', RANK, me] : ['ECHO', ''],
        me ? ['ZSCORE', RANK, me] : ['ECHO', '']
      ]);
      const list = ids || [];
      const data = list.length ? await redis(list.map((id) => ['HMGET', P + 'p:' + id, 'n', 'c', 'xp', 'st', 'sr', 'sh'])) : [];
      const rows = list.map((id, i) => {
        const d = data[i] || [];
        const xp = Number(d[2] || 0);
        return { name: d[0] || 'Bạn nhỏ', cls: d[1] || '', xp, lvl: level(xp), st: Number(d[3] || 0), stars: Number(d[4] || 0), shirt: d[5] || '#1e63d6', me: !!me && id === me };
      });
      const mine = me && myRank !== null && myRank !== '' ? { rank: Number(myRank) + 1, xp: Number(myXp || 0) } : null;
      return send(res, 200, { ok: true, rows, me: mine, total: Number(total || 0) });
    }

    // ---------- MÃ KHÔI PHỤC TIẾN TRÌNH ----------
    // Mã 8 ký tự (bỏ chữ dễ nhầm 0/O, 1/I/L). Ai có mã thì lấy lại được hồ sơ, nên mã cần được giữ kín.
    // Máy vừa khôi phục nhận mã bí mật mới; máy cũ không ghi đè được nữa (tránh 2 máy giành nhau).
    if (a === 'bksave' || a === 'bkload') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
      await readAll(req);
      const b = body(req);
      const ip = String(req.headers['x-forwarded-for'] || req.socket && req.socket.remoteAddress || 'x').split(',')[0].trim().slice(0, 64);
      const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      const newSec = () => crypto.randomBytes(18).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 24) || crypto.randomBytes(12).toString('hex');
      const TTL = String(400 * 86400); // giữ 400 ngày kể từ lần lưu cuối
      if (a === 'bkload') {
        // Chỉ đếm lần nhập SAI (cả lớp dùng chung một mạng vẫn khôi phục được)
        const code = normCode(b.code);
        if (code.length !== 8) return send(res, 400, { error: 'Mã khôi phục gồm 8 ký tự.' });
        const [bad, raw] = await redis([['GET', P + 'rlb:' + ip], ['GET', P + 'bk:' + code]]);
        if (Number(bad) >= 30) return send(res, 429, { error: 'Nhập sai quá nhiều lần, đợi 10 phút rồi thử lại nhé.' });
        if (!raw) {
          const [n] = await redis([['INCR', P + 'rlb:' + ip]]);
          if (Number(n) === 1) await redis([['EXPIRE', P + 'rlb:' + ip, '600']]);
          return send(res, 404, { error: 'Không tìm thấy mã này. Em kiểm tra lại từng chữ nhé.' });
        }
        let d; try { d = JSON.parse(raw); } catch (e) { return send(res, 500, { error: 'Bản lưu bị lỗi.' }); }
        const sec = newSec();
        d.h = sha(sec); d.u = Date.now();
        await redis([['SET', P + 'bk:' + code, JSON.stringify(d), 'EX', TTL]]);
        return send(res, 200, { ok: true, code, sec, profile: d.p });
      }
      // bksave
      const prof = b.profile;
      if (!prof || typeof prof !== 'object' || Array.isArray(prof)) return send(res, 400, { error: 'Thiếu hồ sơ.' });
      const pj = JSON.stringify(prof);
      if (pj.length > 120000) return send(res, 413, { error: 'Hồ sơ quá lớn.' });
      let code = normCode(b.code), sec = String(b.sec || '');
      if (code) {
        if (code.length !== 8 || sec.length < 16 || sec.length > 64) return send(res, 400, { error: 'Dữ liệu không hợp lệ.' });
        const [rl, raw] = await redis([['SET', P + 'rlk:' + code, '1', 'EX', '5', 'NX'], ['GET', P + 'bk:' + code]]);
        if (rl === null) return send(res, 429, { error: 'Gửi quá nhanh, thử lại sau.' });
        let d = null; try { d = raw ? JSON.parse(raw) : null; } catch (e) {}
        if (!d) return send(res, 404, { error: 'Mã khôi phục đã hết hạn.', gone: true });
        if (d.h !== sha(sec)) return send(res, 403, { error: 'Mã này đã được dùng để khôi phục ở máy khác.', moved: true });
        await redis([['SET', P + 'bk:' + code, JSON.stringify({ h: d.h, p: prof, u: Date.now() }), 'EX', TTL]]);
        return send(res, 200, { ok: true, code });
      }
      const [n] = await redis([['INCR', P + 'rln:' + ip]]);
      if (Number(n) === 1) await redis([['EXPIRE', P + 'rln:' + ip, '3600']]);
      if (Number(n) > 300) return send(res, 429, { error: 'Tạo quá nhiều mã, thử lại sau.' });
      sec = newSec();
      for (let tries = 0; tries < 5; tries++) {
        const r = crypto.randomBytes(8); code = '';
        for (const x of r) code += ABC[x % ABC.length];
        const [ok] = await redis([['SET', P + 'bk:' + code, JSON.stringify({ h: sha(sec), p: prof, u: Date.now() }), 'EX', TTL, 'NX']]);
        if (ok) return send(res, 200, { ok: true, code, sec });
      }
      return send(res, 500, { error: 'Không tạo được mã, thử lại.' });
    }

    return send(res, 400, { error: 'Thao tác không hợp lệ.' });
  } catch (e) {
    return send(res, 500, { error: 'Máy chủ đang bận, thử lại sau.' });
  }
};
