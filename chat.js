/* =====================================================================
   English Quest – TRÒ CHUYỆN NHIỀU PHÒNG ("server")
   Lưu trữ: Firebase Realtime Database của Google (gói miễn phí Spark).
   Không cần thư viện: đăng nhập ẩn danh + đọc/ghi qua REST, nhận tin mới
   trực tiếp qua EventSource (luồng sự kiện).

   ĐỂ BẬT: dán 2 giá trị từ Firebase (Project settings → Your apps → Web)
   vào FIREBASE bên dưới. apiKey của Firebase là mã công khai (không phải
   mật khẩu); quyền đọc/ghi do "Rules" trong database.rules.json quyết định.
   ===================================================================== */
(function () {
  'use strict';

  const FIREBASE = {
    apiKey: 'AIzaSyAH5LkgvCIGvIvkFixf5vOSdu9mb2xkP38',
    databaseURL: 'https://english-quest-7af66-default-rtdb.asia-southeast1.firebasedatabase.app'
  };

  // Chỉ dùng khi chạy thử trên máy (bộ giả lập Firebase); trang thật bỏ qua.
  const CFG = Object.assign({
    authBase: 'https://identitytoolkit.googleapis.com',
    tokenBase: 'https://securetoken.googleapis.com',
    ns: ''
  }, FIREBASE, window.__EQ_CHAT_TEST || {});
  const DB = String(CFG.databaseURL || '').replace(/\/+$/, '');
  const ON = !!(CFG.apiKey && DB);

  // ---------------- Danh sách phòng ----------------
  const ROOMS = [
    { id: 'sanh', e: '🌍', n: 'Sảnh chung', d: 'Chào hỏi mọi người trên Đảo Sở Thích' },
    { id: 'english', e: '🗣️', n: 'English Corner', d: 'Chỉ nói Tiếng Anh nhé! English only, please.' },
    { id: 'hoibai', e: '📚', n: 'Hỏi bài', d: 'Hỏi – đáp về từ vựng, ngữ pháp Unit 1' },
    { id: 'thidua', e: '🏆', n: 'Thi đua', d: 'Khoe điểm, rủ nhau cùng học' }
  ];
  const QUICK = ['Hello! 👋', 'How are you?', "I'm fine, thank you.", "What's your hobby?", 'I like gardening.',
    'Do you like collecting coins?', 'Yes, I do.', "No, I don't.", 'Good job! 👏', 'See you! 👋'];

  const MAX_LEN = 140, COOLDOWN = 3000, SHOW = 60, HIDE_AT = 3;
  const K_AUTH = 'eq_chat_auth_v1', K_ROOMS = 'eq_chat_rooms_v1', K_MUTE = 'eq_chat_mute_v1', K_LAST = 'eq_chat_last_v1', K_SEEN = 'eq_chat_seen_v1', K_CLEAN = 'eq_chat_clean_v1';
  const KEEP_DAYS = 7; // tin cũ hơn 7 ngày được tự dọn

  // ---------------- Tiện ích ----------------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const noMark = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  const slug = (s, n) => noMark(s).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, n || 16);
  // "Nguyễn Minh An" → "An N." (không lộ họ tên đầy đủ)
  function shortName(full) {
    const p = String(full || '').trim().split(/\s+/).filter(Boolean);
    if (!p.length) return 'Bạn nhỏ';
    if (p.length === 1) return p[0].slice(0, 16);
    return (p[p.length - 1].slice(0, 14) + ' ' + p[0][0].toUpperCase() + '.');
  }

  // ---------------- Bộ lọc an toàn ----------------
  // Từ ngữ thô tục (Việt + Anh) → ***. Lọc cả khi gửi lẫn khi hiển thị.
  const BAD = [
    'đm', 'dm', 'đmm', 'dmm', 'đcm', 'dcm', 'đkm', 'dkm', 'đkmm', 'cmm', 'clm', 'clgt', 'vcl', 'vkl', 'vcc', 'vl', 'vcđ', 'cc', 'cmnr',
    'địt', 'đ[i1!]t', 'đéo', 'đếch', 'lồn', 'cặc', 'buồi', 'đụ', 'đù má', 'đù mé', 'đĩ', 'nứng',
    'mẹ mày', 'má mày', 'bố mày', 'tao giết', 'giết mày', 'óc chó', 'oc cho', 'đồ ngu', 'thằng ngu', 'con ngu', 'ngu học',
    'khốn nạn', 'mất dạy', 'súc vật', 'câm mồm', 'cam mom', 'cút đi', 'chó chết', 'đồ chó',
    'f+u+c+k\\w*', 'fck\\w*', 'fuk\\w*', 'shit\\w*', 'bitch\\w*', 'bastard', 'asshole', 'dick', 'pussy', 'cunt', 'wtf', 'stfu',
    'idiot', 'stupid', 'dumb', 'loser', 'shut up', 'kill you', 'sex\\w*', 'porn\\w*', 'nude\\w*'
  ];
  const BAD_RE = new RegExp('(^|[^\\p{L}\\p{N}])(' + BAD.join('|') + ')(?=$|[^\\p{L}\\p{N}])', 'giu');
  function clean(t) {
    t = String(t || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
    t = t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email đã ẩn]')
      .replace(/(https?:\/\/|www\.)\S+/gi, '[link đã ẩn]')
      .replace(/\b[\w-]+\.(com|vn|net|org|io|app|me|xyz|info|ly|gg|link|site|online|top|click)\b\S*/gi, '[link đã ẩn]')
      .replace(/(\+?\d[\d\s.\-]{6,}\d)/g, (m) => (m.replace(/\D/g, '').length >= 8 ? '[số đã ẩn]' : m));
    for (let i = 0; i < 2; i++) t = t.replace(BAD_RE, (m, a, w) => a + '*'.repeat(Math.min(6, [...w].length)));
    return t.slice(0, MAX_LEN);
  }

  // ---------------- Kết nối Firebase ----------------
  function dbUrl(path, q) {
    const u = new URL(DB + '/' + path.replace(/^\/+/, '') + '.json');
    if (CFG.ns) u.searchParams.set('ns', CFG.ns);
    if (q) for (const k in q) u.searchParams.set(k, q[k]);
    return u.toString();
  }
  let AUTH = lsGet(K_AUTH, null);
  async function signIn(force) {
    if (!force && AUTH && AUTH.exp > Date.now() + 120000) return AUTH;
    if (AUTH && AUTH.refresh) {
      try {
        const r = await fetch(CFG.tokenBase + '/v1/token?key=' + encodeURIComponent(CFG.apiKey), {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(AUTH.refresh)
        });
        const j = await r.json();
        if (j.id_token) {
          AUTH = { uid: j.user_id, token: j.id_token, refresh: j.refresh_token, exp: Date.now() + (+j.expires_in || 3600) * 1000 };
          lsSet(K_AUTH, AUTH); return AUTH;
        }
      } catch (e) { if (!navigator.onLine) throw new Error('offline'); }
    }
    const r = await fetch(CFG.authBase + '/v1/accounts:signUp?key=' + encodeURIComponent(CFG.apiKey), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true })
    });
    const j = await r.json();
    if (!j.idToken) throw new Error((j.error && j.error.message) || 'auth');
    AUTH = { uid: j.localId, token: j.idToken, refresh: j.refreshToken, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
    lsSet(K_AUTH, AUTH); return AUTH;
  }
  // ID tin nhắn tăng dần theo thời gian (giống push-id của Firebase) để sắp xếp đúng thứ tự
  const PCH = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
  let lastPush = 0, lastRand = [];
  function pushId() {
    let now = Date.now(); const same = now === lastPush; lastPush = now;
    const tc = new Array(8);
    for (let i = 7; i >= 0; i--) { tc[i] = PCH.charAt(now % 64); now = Math.floor(now / 64); }
    let id = tc.join('');
    if (!same) { for (let i = 0; i < 12; i++) lastRand[i] = Math.floor(Math.random() * 64); }
    else { let i = 11; for (; i >= 0 && lastRand[i] === 63; i--) lastRand[i] = 0; if (i >= 0) lastRand[i]++; }
    for (let i = 0; i < 12; i++) id += PCH.charAt(lastRand[i]);
    return id;
  }

  // ---------------- Trạng thái ----------------
  let root = null, me = null, room = 'sanh', es = null, msgs = {}, lastSend = 0, live = false, retryT = null, gen = 0;
  let isMod = false, locked = false, lockEs = null, unread = {}, onUnread = null, getMe = null, watchT = null, panelInfo = false;
  const myRooms = () => lsGet(K_ROOMS, []).filter((r) => /^p_[a-z0-9]{3,16}$/.test(r));
  const muted = () => lsGet(K_MUTE, []);
  function allRooms() {
    const list = ROOMS.slice();
    if (me && me.cls) { const c = slug(me.cls, 12); if (c) list.push({ id: 'lop_' + c, e: '🏫', n: 'Lớp ' + String(me.cls).slice(0, 12), d: 'Phòng riêng của lớp ' + String(me.cls).slice(0, 12) }); }
    for (const r of myRooms()) list.push({ id: r, e: '🔑', n: 'Phòng ' + r.slice(2), d: 'Phòng riêng – chỉ ai biết mã mới vào được', own: 1 });
    return list;
  }
  const roomOf = (id) => allRooms().find((r) => r.id === id) || ROOMS[0];

  // ---------------- Giao diện ----------------
  const CSS = `
.eqc{display:flex;gap:12px;height:min(600px,calc(100dvh - 150px));min-height:300px}
.eqc-side{width:200px;flex:none;display:flex;flex-direction:column;gap:6px;overflow-y:auto}
.eqc-rm{display:flex;align-items:center;gap:8px;border:2px solid var(--line,#e8dcbc);background:#fff;border-radius:12px;padding:8px 10px;font-weight:800;font-size:13.5px;text-align:left;min-width:0}
.eqc-rm span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.eqc-rm.on{background:var(--blue,#1e63d6);border-color:var(--blue,#1e63d6);color:#fff}
.eqc-rm .e{font-size:17px}
.eqc-add{border-style:dashed;color:var(--mut,#6b7280)}
.eqc-join{display:flex;flex-direction:column;gap:6px;background:#fff;border:2px solid var(--blue,#1e63d6);border-radius:12px;padding:8px;flex:none}
.eqc-join.hidden{display:none}
.eqc-join div{display:flex;gap:6px}
.eqc-join input{flex:1;min-width:0;border:2px solid var(--line,#e8dcbc);border-radius:10px;padding:7px 9px;font:inherit;font-size:16px;user-select:text;-webkit-user-select:text}
.eqc-join input:focus{outline:none;border-color:var(--blue,#1e63d6)}
.eqc-join small{font-size:11.5px;color:var(--mut,#6b7280);line-height:1.3}
.eqc-join small.bad{color:#dc2626;font-weight:700}
.eqc-m .act.arm{color:#fff;background:#dc2626;border-radius:8px;padding:1px 7px}
.eqc-main{flex:1;min-width:0;display:flex;flex-direction:column;background:#fff;border:2px solid var(--line,#e8dcbc);border-radius:16px;overflow:hidden}
.eqc-hd{padding:9px 12px;border-bottom:2px solid var(--line,#e8dcbc);display:flex;align-items:center;gap:8px}
.eqc-hd b{font-size:15px}.eqc-hd small{display:block;color:var(--mut,#6b7280);font-size:12px}
.eqc-st{margin-left:auto;font-size:11.5px;font-weight:800;padding:3px 8px;border-radius:9px;background:#e5e7eb;color:#374151;white-space:nowrap}
.eqc-st.ok{background:#dcfce7;color:#166534}.eqc-st.bad{background:#fee2e2;color:#991b1b}
.eqc-list{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px;user-select:text;-webkit-user-select:text}
.eqc-m{max-width:82%;align-self:flex-start}
.eqc-m.me{align-self:flex-end;text-align:right}
.eqc-m .who{font-size:11.5px;color:var(--mut,#6b7280);font-weight:700;display:flex;gap:5px;align-items:center}
.eqc-m.me .who{justify-content:flex-end}
.eqc-m .dot{width:9px;height:9px;border-radius:50%;display:inline-block;flex:none}
.eqc-m .bb{display:inline-block;background:#f1f5f9;border-radius:14px 14px 14px 4px;padding:7px 11px;font-size:14.5px;line-height:1.35;word-break:break-word;text-align:left;margin-top:2px}
.eqc-m.me .bb{background:var(--blue,#1e63d6);color:#fff;border-radius:14px 14px 4px 14px}
.eqc-m.gone .bb{background:none;border:1.5px dashed #cbd5e1;color:#94a3b8;font-style:italic}
.eqc-m .act{border:0;background:none;color:#94a3b8;font-size:11px;font-weight:700;padding:0 2px;cursor:pointer}
.eqc-m .act:hover{color:#dc2626}
.eqc-empty{margin:auto;text-align:center;color:var(--mut,#6b7280);font-size:13.5px;padding:20px}
.eqc-q{display:flex;gap:6px;overflow-x:auto;padding:6px 10px 0;scrollbar-width:none}
.eqc-q::-webkit-scrollbar{display:none}
.eqc-q button{flex:none;border:1.5px solid #bfdbfe;background:#eff6ff;color:#1e40af;border-radius:20px;padding:4px 10px;font-size:12.5px;font-weight:700;white-space:nowrap}
.eqc-in{display:flex;gap:8px;padding:8px 10px 10px}
.eqc-in input{flex:1;min-width:0;border:2px solid var(--line,#e8dcbc);border-radius:12px;padding:9px 12px;font:inherit;font-size:16px;user-select:text;-webkit-user-select:text}
.eqc-in input:focus{outline:none;border-color:var(--blue,#1e63d6)}
.eqc-in button{flex:none}
.eqc-rule{font-size:11.5px;color:var(--mut,#6b7280);padding:0 12px 8px}
.eqc-off{padding:18px;text-align:center}
.eqc-rm{position:relative}
.eqc-rm .nw{position:absolute;top:5px;right:6px;width:10px;height:10px;border-radius:50%;background:#ef4444;border:2px solid #fff}
.eqc-tch{border:0;background:none;color:var(--mut,#6b7280);font-size:12px;font-weight:700;text-align:left;padding:4px 6px;flex:none;text-decoration:underline}
.eqc-mod{display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end}
.eqc-mod .btn{padding:4px 8px;font-size:12px}
.eqc-lock{margin:6px 10px 0;padding:8px 10px;border-radius:10px;background:#fef3c7;color:#92400e;font-weight:800;font-size:13px;text-align:center}
.eqc-info{margin:auto 0;padding:4px 2px;font-size:13.5px;line-height:1.5}
.eqc-info code{display:inline-block;background:#f1f5f9;border-radius:8px;padding:4px 8px;font-size:13px;word-break:break-all;user-select:all;-webkit-user-select:all}
.eqc-info ol{padding-left:20px;margin:6px 0}
@media (max-width:700px){
 .eqc{flex-direction:column;gap:8px;height:calc(100dvh - 120px)}
 .eqc-side{width:auto;flex-direction:row;overflow-x:auto;overflow-y:hidden;flex:none;padding-bottom:2px;scrollbar-width:none}
 .eqc-side::-webkit-scrollbar{display:none}
 .eqc-rm{flex:none;padding:6px 10px;font-size:13px}
 .eqc-join{width:min(270px,78vw)}
 .eqc-join small{display:none}
 .eqc-join small.bad{display:block}
 .eqc-m{max-width:90%}
}
@media (orientation:landscape) and (max-height:520px){
 .eqc{flex-direction:row;height:calc(100dvh - 90px);min-height:0}
 .eqc-side{width:150px;flex-direction:column;overflow-y:auto;overflow-x:hidden}
 .eqc-q,.eqc-rule{display:none}
}`;
  function injectCss() {
    if (document.getElementById('eqcCss')) return;
    const s = document.createElement('style'); s.id = 'eqcCss'; s.textContent = CSS; document.head.appendChild(s);
  }
  const $ = (s) => root && root.querySelector(s);

  function status(txt, kind) { const el = $('.eqc-st'); if (el) { el.textContent = txt; el.className = 'eqc-st ' + (kind || ''); } }
  function note(t, bad) { if (window.__eqToast) window.__eqToast(t, bad ? 'bad' : 'ok'); else status(t, bad ? 'bad' : ''); }

  function renderShell() {
    const R = roomOf(room);
    root.innerHTML = `<div class="eqc">
  <div class="eqc-side">${allRooms().map((r) => `<button class="eqc-rm ${r.id === room ? 'on' : ''}" data-room="${esc(r.id)}" title="${esc(r.d)}"><span class="e">${r.e}</span><span>${esc(r.n)}</span>${unread[r.id] && r.id !== room ? '<i class="nw"></i>' : ''}</button>`).join('')}
   <button class="eqc-rm eqc-add" data-add><span class="e">➕</span><span>Vào phòng bằng mã</span></button>
   <div class="eqc-join hidden"><div><input id="eqcCode" maxlength="16" autocomplete="off" enterkeyhint="go" placeholder="VD: nhom7a"><button class="btn sm pri" id="eqcJoin">Vào</button></div><small id="eqcJoinMsg">3–16 chữ cái hoặc số, không dấu. Bạn bè nhập cùng mã sẽ vào chung một phòng.</small></div>
   <button class="eqc-tch" data-tch>👩‍🏫 Dành cho thầy cô</button></div>
  <div class="eqc-main">
   <div class="eqc-hd"><span style="font-size:22px">${R.e}</span><div style="min-width:0"><b>${esc(R.n)}</b><small>${esc(R.d)}</small></div><span class="eqc-mod"></span><span class="eqc-st">Đang kết nối…</span></div>
   <div class="eqc-list" aria-live="polite"><div class="eqc-empty">Đang tải tin nhắn…</div></div>
   <div class="eqc-lock" hidden>🔒 Thầy cô đang tạm khoá trò chuyện. Em vẫn đọc được tin nhắn.</div>
   <div class="eqc-q">${QUICK.map((q) => `<button data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
   <div class="eqc-in"><input id="eqcIn" maxlength="${MAX_LEN}" autocomplete="off" enterkeyhint="send" placeholder="Nhập tin nhắn… (Enter để gửi)"><button class="btn pri" id="eqcSend">Gửi</button></div>
   <div class="eqc-rule">🛡️ Lịch sự, tôn trọng bạn bè. Không chia sẻ số điện thoại, địa chỉ, mật khẩu. Thấy tin xấu hãy bấm <b>⚑ Báo cáo</b>.</div>
  </div></div>`;
    root.querySelectorAll('[data-room]').forEach((b) => (b.onclick = () => switchRoom(b.dataset.room)));
    const jf = $('.eqc-join'), ci = $('#eqcCode');
    root.querySelector('[data-add]').onclick = () => { jf.classList.toggle('hidden'); if (!jf.classList.contains('hidden')) { ci.focus(); jf.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } };
    ci.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addRoom(); } else if (e.key === 'Escape') { e.preventDefault(); jf.classList.add('hidden'); } };
    ci.onkeyup = (e) => e.stopPropagation();
    $('#eqcJoin').onclick = addRoom;
    root.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => { const i = $('#eqcIn'); i.value = b.dataset.q; i.focus(); }));
    const inp = $('#eqcIn');
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } };
    inp.onkeyup = (e) => e.stopPropagation();
    $('#eqcSend').onclick = send;
    root.querySelector('[data-tch]').onclick = showInfo;
    renderMod();
  }

  // ---------------- Thầy cô: máy quản lý ----------------
  function renderMod() {
    if (!root) return;
    const box = $('.eqc-mod');
    if (box) {
      box.innerHTML = isMod ? `<button class="btn sm ${locked ? 'org' : ''}" data-lock title="Khoá/mở trò chuyện ở mọi phòng">${locked ? '🔓 Mở chat' : '🔒 Khoá chat'}</button><button class="btn sm" data-clear title="Xoá mọi tin nhắn của phòng này">🧹 Xoá phòng</button>` : '';
      const l = box.querySelector('[data-lock]'); if (l) l.onclick = toggleLock;
      const c = box.querySelector('[data-clear]'); if (c) c.onclick = () => twoTap(c, clearRoom);
    }
    const lk = $('.eqc-lock'), inp = $('#eqcIn'), b = $('#eqcSend');
    const off = locked && !isMod;
    if (lk) lk.hidden = !locked;
    if (lk && isMod && locked) lk.textContent = '🔒 Chat đang khoá với học sinh (máy quản lý vẫn gửi được).';
    if (inp) { inp.disabled = off; inp.placeholder = off ? 'Trò chuyện đang tạm khoá' : 'Nhập tin nhắn… (Enter để gửi)'; }
    if (b) b.disabled = off;
  }
  async function showInfo() {
    const box = $('.eqc-list'); if (!box) return;
    panelInfo = true;
    let uid = '…';
    try { uid = (await signIn()).uid; } catch (e) { uid = '(chưa kết nối được)'; }
    if (!root) return;
    box.innerHTML = `<div class="eqc-info"><b>👩‍🏫 Biến máy này thành máy quản lý trò chuyện</b>
     <p>Máy quản lý được: xoá tin của bất kỳ ai, xoá sạch một phòng, khoá/mở trò chuyện (ví dụ trong giờ kiểm tra).</p>
     <p>Mã của máy này:<br><code>${esc(uid)}</code> <button class="btn sm" data-cp>Sao chép</button></p>
     <p>Người quản lý Firebase làm 1 lần:</p>
     <ol><li>Vào <b>console.firebase.google.com</b> → dự án → <b>Realtime Database</b> → tab <b>Data</b>.</li>
     <li>Di chuột vào dòng trên cùng → bấm <b>+</b> → Key: <code>mods</code>, bấm <b>+</b> lần nữa để thêm dòng con: Key là mã ở trên, Value: <code>true</code> → <b>Add</b>.</li>
     <li>Đóng rồi mở lại khung trò chuyện trên máy này.</li></ol>
     <p>${isMod ? '✅ <b>Máy này đang là máy quản lý.</b>' : 'Trạng thái: <b>chưa phải máy quản lý</b>.'}</p>
     <button class="btn sm pri" data-back>← Quay lại tin nhắn</button></div>`;
    const cp = box.querySelector('[data-cp]');
    cp.onclick = async () => { try { await navigator.clipboard.writeText(uid); cp.textContent = '✔ Đã chép'; } catch (e) { cp.textContent = 'Hãy chọn và chép mã'; } };
    box.querySelector('[data-back]').onclick = () => { panelInfo = false; box.dataset.first = ''; renderMsgs(); };
  }
  async function checkMod() {
    try {
      const a = await signIn();
      const r = await fetch(dbUrl('mods/' + a.uid, { auth: a.token }));
      isMod = r.ok && (await r.json()) === true;
    } catch (e) { isMod = false; }
    renderMod(); if (isMod) renderMsgs();
  }
  function watchLock(token) {
    if (lockEs) { try { lockEs.close(); } catch (e) {} }
    const src = new EventSource(dbUrl('cfg/lock', { auth: token }));
    lockEs = src;
    const on = (e) => { let d; try { d = JSON.parse(e.data); } catch (x) { return; } if (d && d.path === '/') { locked = d.data === true; renderMod(); } };
    src.addEventListener('put', on); src.addEventListener('patch', on);
    src.addEventListener('auth_revoked', () => { src.close(); if (lockEs === src) lockEs = null; });
    src.addEventListener('cancel', () => { src.close(); if (lockEs === src) lockEs = null; });
  }
  async function toggleLock() {
    try { const r = locked ? await write('DELETE', 'cfg/lock') : await write('PUT', 'cfg/lock', true); if (!r.ok) note('Không đổi được trạng thái khoá.', true); else note(locked ? 'Đã mở lại trò chuyện.' : 'Đã khoá trò chuyện ở mọi phòng.'); } catch (e) { note('Mất mạng.', true); }
  }
  async function clearRoom() {
    try { const r = await write('DELETE', 'rooms/' + room + '/msgs'); note(r.ok ? 'Đã xoá sạch tin nhắn của phòng này.' : 'Không xoá được.', !r.ok); } catch (e) { note('Mất mạng.', true); }
  }

  // ---------------- Tự dọn tin cũ hơn 7 ngày ----------------
  function keyAt(t) { let s = ''; for (let i = 0; i < 8; i++) { s = PCH.charAt(t % 64) + s; t = Math.floor(t / 64); } return s; }
  async function cleanOld(r) {
    const done = lsGet(K_CLEAN, {});
    if (Date.now() - (done[r] || 0) < 30 * 60000) return;
    done[r] = Date.now(); lsSet(K_CLEAN, done);
    try {
      const a = await signIn();
      const res = await fetch(dbUrl('rooms/' + r + '/msgs', { orderBy: '"$key"', endAt: JSON.stringify(keyAt(Date.now() - KEEP_DAYS * 86400000)), limitToFirst: 100, auth: a.token }));
      if (!res.ok) return;
      const old = await res.json(); if (!old || typeof old !== 'object') return;
      const cut = Date.now() - KEEP_DAYS * 86400000 - 3600000, body = {};
      for (const k in old) if (old[k] && typeof old[k].ts === 'number' && old[k].ts < cut) body[k] = null;
      if (Object.keys(body).length) await fetch(dbUrl('rooms/' + r + '/msgs', { auth: a.token }), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (e) {}
  }

  // ---------------- Chấm đỏ báo tin mới (khi khung chat đang đóng) ----------------
  function markSeen(r, k) { if (!k) return; const s = lsGet(K_SEEN, {}); if (!s[r] || k > s[r]) { s[r] = k; lsSet(K_SEEN, s); } if (unread[r]) { delete unread[r]; fireUnread(); } }
  function fireUnread() { if (onUnread) try { onUnread(Object.keys(unread).length); } catch (e) {} }
  async function checkUnread() {
    if (!ON || !AUTH || document.hidden || root || !navigator.onLine) return;
    const p = getMe && getMe(); if (!p) return;
    me = p;
    const seen = lsGet(K_SEEN, {});
    let a; try { a = await signIn(); } catch (e) { return; }
    for (const r of allRooms()) {
      if (root) return;
      try {
        const res = await fetch(dbUrl('rooms/' + r.id + '/msgs', { orderBy: '"$key"', limitToLast: 1, auth: a.token }));
        if (!res.ok) continue;
        const d = await res.json(); if (!d || typeof d !== 'object') continue;
        const k = Object.keys(d)[0], m = d[k];
        if (!seen[r.id]) { seen[r.id] = k; continue; }
        if (k > seen[r.id] && m && m.u !== a.uid && !muted().includes(m.u)) unread[r.id] = 1;
      } catch (e) {}
    }
    lsSet(K_SEEN, Object.assign(lsGet(K_SEEN, {}), seen));
    fireUnread();
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts), n = new Date();
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return d.toDateString() === n.toDateString() ? hm : d.getDate() + '/' + (d.getMonth() + 1) + ' ' + hm;
  }
  function renderMsgs() {
    const box = $('.eqc-list'); if (!box || panelInfo) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const mu = muted();
    const keys = Object.keys(msgs).sort().slice(-SHOW);
    const rows = keys.map((k) => {
      const m = msgs[k]; if (!m || typeof m !== 'object' || typeof m.t !== 'string') return '';
      if (mu.includes(m.u)) return '';
      const mine = AUTH && m.u === AUTH.uid;
      const reps = m.r && typeof m.r === 'object' ? Object.keys(m.r).length : 0;
      const col = /^#[0-9a-fA-F]{6}$/.test(m.s || '') ? m.s : '#94a3b8';
      const who = `<span class="dot" style="background:${col}"></span><b>${esc(clean(String(m.n || 'Bạn nhỏ').slice(0, 24)))}</b>${m.c ? ' · ' + esc(String(m.c).slice(0, 12)) : ''} · ${fmtTime(m.ts)}`;
      if (reps >= HIDE_AT && !mine && !isMod) return `<div class="eqc-m gone"><div class="who">${who}</div><div class="bb">Tin nhắn đã bị ẩn vì nhiều bạn báo cáo.</div></div>`;
      const acts = mine ? `<button class="act" data-del="${esc(k)}" title="Thu hồi tin nhắn">Thu hồi</button>`
        : `<button class="act" data-rep="${esc(k)}" title="Báo cáo tin nhắn xấu">⚑ Báo cáo</button><button class="act" data-mute="${esc(m.u)}" title="Không hiện tin của bạn này nữa">Ẩn</button>${isMod ? `<button class="act" data-mdel="${esc(k)}" title="Xoá tin (máy quản lý)">🗑 Xoá</button>` : ''}`;
      return `<div class="eqc-m ${mine ? 'me' : ''}"><div class="who">${mine ? acts + ' ' + who : who + ' ' + acts}</div><div class="bb">${esc(clean(m.t))}</div></div>`;
    }).join('');
    box.innerHTML = rows || '<div class="eqc-empty">Chưa có tin nhắn nào.<br>Hãy là người đầu tiên chào mọi người nhé! 👋</div>';
    box.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => twoTap(b, () => del(b.dataset.del))));
    box.querySelectorAll('[data-rep]').forEach((b) => (b.onclick = () => twoTap(b, () => report(b.dataset.rep))));
    box.querySelectorAll('[data-mute]').forEach((b) => (b.onclick = () => twoTap(b, () => mute(b.dataset.mute))));
    box.querySelectorAll('[data-mdel]').forEach((b) => (b.onclick = () => twoTap(b, () => del(b.dataset.mdel))));
    if (keys.length) markSeen(room, keys[keys.length - 1]);
    if (near || box.dataset.first !== '1') { box.scrollTop = box.scrollHeight; box.dataset.first = '1'; }
  }

  // Áp một thay đổi (path, data) từ luồng sự kiện vào danh sách tin nhắn
  function apply(path, data) {
    const p = path.split('/').filter(Boolean);
    if (!p.length) { msgs = data && typeof data === 'object' ? data : {}; return; }
    let o = msgs;
    for (let i = 0; i < p.length - 1; i++) { if (!o[p[i]] || typeof o[p[i]] !== 'object') { if (data === null) return; o[p[i]] = {}; } o = o[p[i]]; }
    const last = p[p.length - 1];
    if (data === null) delete o[last]; else o[last] = data;
  }

  function stop() { gen++; if (es) { try { es.close(); } catch (e) {} es = null; } clearTimeout(retryT); live = false; }
  async function listen() {
    stop(); const my = gen; msgs = {};
    if (!ON) return;
    status('Đang kết nối…');
    let a;
    try { a = await signIn(); } catch (e) {
      if (my !== gen) return;
      const m = String(e.message || '');
      if (/OPERATION_NOT_ALLOWED|ADMIN_ONLY|CONFIGURATION_NOT_FOUND/.test(m)) { offline('Máy chủ chưa bật đăng nhập ẩn danh (Anonymous) trong Firebase.'); return; }
      if (/API_KEY|API key/i.test(m)) { offline('Mã apiKey của Firebase chưa đúng.'); return; }
      status('Mất mạng – thử lại…', 'bad'); retryT = setTimeout(() => { if (my === gen) listen(); }, 5000); return;
    }
    if (my !== gen) return;
    if (!lockEs) { watchLock(a.token); checkMod(); }
    cleanOld(room);
    const src = new EventSource(dbUrl('rooms/' + room + '/msgs', { orderBy: '"$key"', limitToLast: SHOW, auth: a.token }));
    es = src;
    const onData = (e, patch) => {
      if (my !== gen) return;
      let d; try { d = JSON.parse(e.data); } catch (x) { return; }
      if (!d || typeof d.path !== 'string') return;
      if (patch && d.data && typeof d.data === 'object') { for (const k in d.data) apply(d.path.replace(/\/$/, '') + '/' + k, d.data[k]); }
      else apply(d.path, d.data);
      live = true; status('● Trực tuyến', 'ok'); renderMsgs();
    };
    src.addEventListener('put', (e) => onData(e, false));
    src.addEventListener('patch', (e) => onData(e, true));
    src.addEventListener('keep-alive', () => { if (my === gen) status('● Trực tuyến', 'ok'); });
    src.addEventListener('auth_revoked', async () => { if (my !== gen) return; try { await signIn(true); } catch (e) {} if (my === gen) listen(); });
    src.addEventListener('cancel', () => { if (my !== gen) return; src.close(); offline('Máy chủ từ chối truy cập phòng này (kiểm tra Rules của Firebase).'); });
    src.onerror = () => {
      if (my !== gen) return;
      status('Đang kết nối lại…', 'bad');
      if (src.readyState === 2) { retryT = setTimeout(async () => { if (my !== gen) return; try { await signIn(true); } catch (e) {} if (my === gen) listen(); }, 4000); }
    };
  }
  function offline(why) {
    status('Chưa bật', 'bad');
    const box = $('.eqc-list'); if (box) box.innerHTML = `<div class="eqc-empty">⚠️ ${esc(why)}</div>`;
  }

  async function write(method, path, body, retry) {
    const a = await signIn();
    const r = await fetch(dbUrl(path, { auth: a.token }), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 401 && !retry) { await signIn(true); return write(method, path, body, true); }
    return r;
  }
  async function send() {
    const inp = $('#eqcIn'); if (!inp) return;
    const raw = inp.value; const t = clean(raw);
    if (!t) return;
    BAD_RE.lastIndex = 0;
    if (BAD_RE.test(raw.replace(/\s+/g, ' '))) { BAD_RE.lastIndex = 0; note('Tin nhắn có từ ngữ không phù hợp nên không gửi được. Em sửa lại cho lịch sự nhé!', true); inp.focus(); return; }
    BAD_RE.lastIndex = 0;
    if (!ON) { note('Phòng trò chuyện chưa được bật.', true); return; }
    if (locked && !isMod) { note('Thầy cô đang tạm khoá trò chuyện.', true); return; }
    const wait = COOLDOWN - (Date.now() - Math.max(lastSend, lsGet(K_LAST, 0)));
    if (wait > 0) { note('Gửi chậm lại một chút nhé (' + Math.ceil(wait / 1000) + ' giây).', true); return; }
    if (!t.replace(/[*\s]/g, '')) { note('Tin nhắn có từ không phù hợp nên không gửi được.', true); return; }
    lastSend = Date.now(); lsSet(K_LAST, lastSend);
    const btn = $('#eqcSend'); if (btn) btn.disabled = true;
    try {
      const a = await signIn(); const id = pushId();
      const msg = { u: a.uid, n: shortName(me.name).slice(0, 24), c: String(me.cls || '').trim().slice(0, 12), t, s: /^#[0-9a-fA-F]{6}$/.test(me.shirt || '') ? me.shirt : '#1e63d6', ts: { '.sv': 'timestamp' } };
      const body = {}; body['rooms/' + room + '/msgs/' + id] = msg; body['last/' + a.uid] = { '.sv': 'timestamp' };
      const r = await write('PATCH', '', body);
      if (r.ok) { inp.value = ''; if (t !== raw.replace(/\s+/g, ' ').trim()) note('Số điện thoại, email hoặc link đã được ẩn để giữ an toàn cho em.'); }
      else if (r.status === 403 || r.status === 401) note('Chưa gửi được – đợi vài giây rồi thử lại nhé.', true);
      else note('Chưa gửi được (lỗi ' + r.status + ').', true);
    } catch (e) { note('Mất mạng – chưa gửi được tin nhắn.', true); }
    if (btn) btn.disabled = false;
    if (inp && root && root.isConnected) inp.focus();
  }
  // Bấm lần 1: nút đổi thành "Chắc chưa?"; bấm lần 2 (trong 3 giây) mới thực hiện
  function twoTap(b, fn) {
    if (b.classList.contains('arm')) { fn(); return; }
    const old = b.textContent; b.classList.add('arm'); b.textContent = 'Chắc chưa?';
    setTimeout(() => { if (b.isConnected) { b.classList.remove('arm'); b.textContent = old; } }, 3000);
  }
  async function del(k) {
    try { const r = await write('DELETE', 'rooms/' + room + '/msgs/' + k); if (!r.ok) note('Không thu hồi được tin nhắn.', true); } catch (e) { note('Mất mạng.', true); }
  }
  async function report(k) {
    try { const a = await signIn(); const r = await write('PUT', 'rooms/' + room + '/msgs/' + k + '/r/' + a.uid, true); note(r.ok ? 'Cảm ơn em đã báo cáo!' : 'Em đã báo cáo tin này rồi.', !r.ok); } catch (e) { note('Mất mạng.', true); }
  }
  function mute(uid) {
    const m = muted(); if (!m.includes(uid)) m.push(uid); lsSet(K_MUTE, m.slice(-200)); renderMsgs();
  }
  function switchRoom(id) {
    if (!allRooms().some((r) => r.id === id)) return;
    room = id; panelInfo = false; try { sessionStorage.setItem('eq_chat_room', id); } catch (e) {}
    renderShell(); listen();
  }
  function addRoom() {
    const ci = $('#eqcCode'), msg = $('#eqcJoinMsg'); if (!ci) return;
    const c = slug(ci.value, 16);
    if (c.length < 3) { msg.textContent = 'Mã phòng cần từ 3 đến 16 chữ cái hoặc số.'; msg.className = 'bad'; ci.focus(); return; }
    const id = 'p_' + c, list = myRooms();
    if (!list.includes(id)) { list.push(id); lsSet(K_ROOMS, list.slice(-8)); }
    switchRoom(id);
  }

  // ---------------- Mở / đóng (gọi từ index.html) ----------------
  window.EQChat = {
    enabled: ON,
    mount(el, profile) {
      injectCss(); root = el; me = profile || {};
      let saved = null; try { saved = sessionStorage.getItem('eq_chat_room'); } catch (e) {}
      room = saved && allRooms().some((r) => r.id === saved) ? saved : 'sanh';
      if (!ON) {
        root.innerHTML = `<div class="eqc-off"><div style="font-size:42px">💬</div><p><b>Phòng trò chuyện chưa được bật.</b></p><p style="color:var(--mut,#6b7280);font-size:13.5px">Người quản lý ứng dụng cần kết nối cơ sở dữ liệu Firebase (xem hướng dẫn trong file <code>chat.js</code>). Các phần khác của game vẫn chơi bình thường.</p></div>`;
        return;
      }
      renderShell(); listen();
    },
    unmount() { stop(); if (lockEs) { try { lockEs.close(); } catch (e) {} lockEs = null; } root = null; panelInfo = false; fireUnread(); },
    // Kiểm tra tin mới mỗi phút khi khung chat đang đóng (chỉ khi máy đã từng mở chat)
    watch(getProfile, cb) {
      getMe = getProfile; onUnread = cb; if (!ON) return;
      clearInterval(watchT); setTimeout(checkUnread, 8000); watchT = setInterval(checkUnread, 60000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUnread(); });
    },
    _clean: clean, _shortName: shortName
  };
})();
