// 킥오프 교실 - 실시간 승부차기 서버
// 실행: npm install && npm start  (Render에서는 Build: npm install, Start: npm start)
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, { pingInterval: 20000, pingTimeout: 30000 });

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/healthz', (req, res) => res.send('ok'));

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => console.log('킥오프 교실 서버가 켜졌어요. 포트:', PORT));

// ---------- 기본 도구 ----------
const CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const gen = (n, ch) => Array.from({ length: n }, () => ch[Math.floor(Math.random() * ch.length)]).join('');
const rnd = a => a[Math.floor(Math.random() * a.length)];
const shuf = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const other = t => (t === 'R' ? 'B' : 'R');
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>&"'`]/g, '').trim().slice(0, n);
const WARM = 15000; // 경기 시작 전 응원 타임
const TIME = 15000;
const DIRS = ['L', 'C', 'R'];
const SHOTS = ['fire', 'dragon', 'thunder', 'wave', 'ice', 'portal', 'meteor', 'inferno', 'spear', 'tiger', 'pegasus', 'samba'], SAVES = ['wall', 'shield', 'gold', 'vine', 'golem', 'hands', 'mirror', 'circus', 'crimson', 'hole', 'knuckle', 'aegis'];

const SERVERS = {}; // 서버코드 -> { code, name, created, stats, ver, rooms }

function sanitizeStats(st) {
  const out = {};
  if (!st || typeof st !== 'object') return out;
  Object.entries(st).slice(0, 600).forEach(([k, v]) => {
    if (!v || typeof v !== 'object') return;
    const n = x => Math.max(0, Math.min(100000, Math.floor(+x || 0)));
    out[clean(k, 24)] = { g: n(v.g), k: n(v.k), s: n(v.s), f: n(v.f), w: n(v.w), games: n(v.games) };
  });
  return out;
}

// 무료 서버는 잠들면 기록이 사라져요. 그래서 교사·학생 기기에 저장해 둔 백업으로 되살려요.
function ensureServer(code, backup) {
  let sv = SERVERS[code];
  if (backup && typeof backup === 'object' && backup.code === code && typeof backup.name === 'string') {
    const bv = Math.floor(+backup.ver || 0);
    if (!sv) {
      sv = SERVERS[code] = { code, name: clean(backup.name, 20) || '우리 반', created: +backup.created || Date.now(), stats: sanitizeStats(backup.stats), ver: bv, rooms: {} };
    } else if (bv > sv.ver) {
      sv.stats = sanitizeStats(backup.stats);
      sv.ver = bv;
    }
  }
  return sv;
}

function srvInfo(sv) {
  return {
    code: sv.code, name: sv.name, created: sv.created, ver: sv.ver, stats: sv.stats,
    rooms: Object.values(sv.rooms).map(r => ({
      code: r.code, state: r.state,
      n: r.players.filter(p => !p.cpu).length,
      tot: r.M ? r.M.tot : null,
    })),
  };
}
const pushSrv = sv => io.to('s:' + sv.code).emit('srv', srvInfo(sv));

// ---------- 방 ----------
const rk = r => `r:${r.srv}:${r.code}`;
const P = (r, pid) => r.players.find(p => p.pid === pid);
function roomInfo(r) {
  return {
    code: r.code, host: r.host, size: r.size, laps: r.laps, state: r.state,
    players: r.players.map(p => ({ pid: p.pid, name: p.name, num: p.num, team: p.team, cpu: !!p.cpu, online: !!p.online })),
  };
}
const pushRoom = r => io.to(rk(r)).emit('room', roomInfo(r));
const cnt = (r, t) => r.players.filter(p => p.team === t).length;
function freeNum(r) {
  const used = new Set(r.players.map(p => p.num));
  for (let i = 0; i < 300; i++) { const n = 1 + Math.floor(Math.random() * 99); if (!used.has(n)) return n; }
  let n = 1; while (used.has(n)) n++; return n;
}
function roomOf(so) {
  const sv = SERVERS[so.data.code];
  return sv && so.data.room ? sv.rooms[so.data.room] : null;
}

// ---------- 경기 ----------
const hasSp = (M, p, kind) => !!(M.sp[p.team][kind] || (M.item[p.pid] && M.item[p.pid][kind]));
function future(M, pid) {
  const cr = M.seq[M.i] ? M.seq[M.i].ri : 0;
  for (let j = M.phase === 'warm' || M.phase === 'order' ? 0 : cr + 1; j < M.rnds.length; j++) { const x = M.pairs[M.rnds[j].pi]; if (x.R === pid || x.B === pid) return true; }
  return false;
}

function snap(r) {
  const M = r.M;
  return {
    phase: M.phase, left: Math.max(0, M.left - (Date.now() - M.at)), i: M.i, first: M.first, base: M.base,
    pairs: M.pairs, rnds: M.rnds, seq: M.seq, tot: M.tot, sp: M.sp, cg: M.cg, drawn: M.drawn, item: M.item,
    picked: M.kp ? { k: !!M.picks[M.kp], g: !!M.picks[M.gp] } : { k: false, g: false },
    rec: M.rec, recBy: M.recBy, cnt: M.cnt, cycles: M.cycles, dcount: M.dcount,
    k: M.k, kp: M.kp, gp: M.gp, laps: M.laps,
    players: r.players.map(p => ({ pid: p.pid, name: p.name, num: p.num, team: p.team, cpu: !!p.cpu, online: !!p.online })),
  };
}
function pushM(r, soon) {
  if (!r.M) return;
  if (soon) {
    if (r.pushT) return;
    r.pushT = setTimeout(() => { r.pushT = null; if (r.M) io.to(rk(r)).emit('m:state', snap(r)); }, 300);
    return;
  }
  clearTimeout(r.pushT); r.pushT = null;
  io.to(rk(r)).emit('m:state', snap(r));
}
function setPhase(r, ph, ms, fn) {
  const M = r.M; clearTimeout(M.t);
  M.phase = ph; M.left = ms; M.at = Date.now();
  if (fn) M.t = setTimeout(() => { if (r.M === M) fn(); }, ms);
  pushM(r);
}

function startMatch(r) {
  const sv = SERVERS[r.srv];
  // 팀을 안 고른 학생은 인원이 적은 팀으로
  r.players.filter(p => !p.team).forEach(p => { p.team = cnt(r, 'R') <= cnt(r, 'B') ? 'R' : 'B'; });
  // 모자란 팀은 컴퓨터로 채우기
  let ci = 1;
  ['R', 'B'].forEach(t => {
    while (cnt(r, t) < cnt(r, other(t))) r.players.push({ pid: 'cpu' + gen(6, CH), name: '컴퓨터 ' + ci++, num: freeNum(r), team: t, cpu: true, online: true });
  });
  if (!cnt(r, 'R') || !cnt(r, 'B')) return;
  const R = shuf(r.players.filter(p => p.team === 'R')), B = shuf(r.players.filter(p => p.team === 'B'));
  const first = Math.random() < 0.5 ? 'R' : 'B';
  const M = {
    laps: r.laps, first, i: 0, tot: { R: 0, B: 0 }, st: {}, pairs: R.map((p, i) => ({ R: p.pid, B: B[i].pid })),
    rnds: [], seq: [], dcount: 0, cycles: 0, kickId: 0,
    sp: { R: { a: 0, d: 0, shot: false, save: false }, B: { a: 0, d: 0, shot: false, save: false } },
    cg: {}, drawn: {}, item: {}, rec: { R: { L: 0, C: 0, R: 0 }, B: { L: 0, C: 0, R: 0 } }, recBy: {}, cnt: { R: 0, B: 0 },
    picks: {}, useSp: {}, auto: {}, phase: 'order', left: 0, at: Date.now(),
  };
  for (let l = 0; l < M.laps; l++) M.pairs.forEach((x, pi) => M.rnds.push({ pi, res: { R: null, B: null }, death: false, dn: 0 }));
  M.base = M.rnds.length;
  M.rnds.forEach((x, ri) => M.seq.push({ ri, k: first }, { ri, k: other(first) }));
  r.players.forEach(p => { M.st[p.pid] = { g: 0, k: 0, s: 0, f: 0 }; });
  r.M = M; r.state = 'match';
  pushRoom(r); pushSrv(sv);
  setPhase(r, 'order', 4200, () => setPhase(r, 'warm', WARM, () => nextKick(r)));
}

function nextKick(r) {
  const M = r.M;
  if (M.i % 2 === 0 && M.introAt !== M.i) { M.introAt = M.i; return setPhase(r, 'intro', 2700, () => nextKick(r)); }
  const s = M.seq[M.i], x = M.pairs[M.rnds[s.ri].pi];
  Object.assign(M, {
    k: s.k, g: other(s.k), kp: x[s.k], gp: x[other(s.k)], picks: {}, useSp: {}, mv: {}, auto: {}, resolving: false,
    rec: { R: { L: 0, C: 0, R: 0 }, B: { L: 0, C: 0, R: 0 } }, recBy: {}, cnt: { R: 0, B: 0 },
  });
  const kid = ++M.kickId;
  [M.kp, M.gp].forEach(pid => {
    const p = P(r, pid);
    if (p && p.cpu) {
      const v = rnd(DIRS), kind = pid === M.kp ? 'shot' : 'save';
      setTimeout(() => {
        if (r.M !== M || M.kickId !== kid || M.resolving) return;
        pick(r, pid, v, hasSp(M, p, kind) && Math.random() < 0.75, rnd(kind === 'shot' ? SHOTS : SAVES));
      }, 2000 + Math.random() * 5000);
    }
  });
  setPhase(r, 'choose', TIME, () => resolve(r));
}

function pick(r, pid, v, sp, mv) {
  const M = r.M;
  if (!M || M.phase !== 'choose' || M.resolving) return;
  if (pid !== M.kp && pid !== M.gp) return;
  if (M.picks[pid] || !DIRS.includes(v)) return;
  M.picks[pid] = v;
  if (sp) { M.useSp[pid] = true; const ok = pid === M.kp ? SHOTS : SAVES; M.mv[pid] = ok.includes(mv) ? mv : ok[pid === M.kp ? 1 : 2]; }
  pushM(r);
  if (M.picks[M.kp] && M.picks[M.gp]) { clearTimeout(M.t); M.t = setTimeout(() => { if (r.M === M) resolve(r); }, 500); }
}

function resolve(r) {
  const M = r.M;
  if (!M || M.resolving || M.phase !== 'choose') return;
  M.resolving = true; clearTimeout(M.t);
  const k = M.k, g = M.g, kp = P(r, M.kp), gp = P(r, M.gp), s = M.seq[M.i];
  [kp, gp].forEach(p => { if (!M.picks[p.pid]) { M.picks[p.pid] = rnd(DIRS); if (!p.cpu) M.auto[p.pid] = true; } });
  const kv = M.picks[kp.pid], gv = M.picks[gp.pid];
  const kSp = !!(M.useSp[kp.pid] && hasSp(M, kp, 'shot')), gSp = !!(M.useSp[gp.pid] && hasSp(M, gp, 'save'));
  const goal = kSp && !gSp ? true : gSp && !kSp ? false : kv !== gv;
  const useOne = (p, kind) => { if (M.item[p.pid] && M.item[p.pid][kind]) M.item[p.pid][kind] = false; else M.sp[p.team][kind] = false; };
  if (kSp) useOne(kp, 'shot');
  if (gSp) useOne(gp, 'save');
  const SK = M.sp[k], SG = M.sp[g], newly = [];
  if (kSp) SK.a = 0; else if (!SK.shot) { SK.a = goal ? SK.a + 1 : 0; if (SK.a >= 2) { SK.a = 0; SK.shot = true; newly.push({ t: k, kind: 'shot' }); } }
  if (gSp) SG.d = 0; else if (!SG.save) { SG.d = goal ? 0 : SG.d + 1; if (SG.d >= 2) { SG.d = 0; SG.save = true; newly.push({ t: g, kind: 'save' }); } }
  M.st[kp.pid].k++; M.st[gp.pid].f++;
  if (goal) { M.st[kp.pid].g++; M.tot[k]++; } else M.st[gp.pid].s++;
  M.rnds[s.ri].res[k] = goal;
  io.to(rk(r)).emit('m:kick', { i: M.i, ri: s.ri, k, kp: kp.pid, gp: gp.pid, kv, gv, goal, kSp, gSp, kMv: kSp ? M.mv[kp.pid] : null, gMv: gSp ? M.mv[gp.pid] : null, auto: M.auto, newly, tot: M.tot });
  M.i++;
  const dur = 4600 + (kSp ? 2200 : 0) + (gSp ? 1500 : 0);
  setPhase(r, 'reveal', dur, () => afterKick(r));
}

function afterKick(r) {
  const M = r.M;
  if (M.i % 2 === 0) { const rr = M.rnds[M.seq[M.i - 1].ri]; if (rr.death && M.tot.R !== M.tot.B) return finish(r); }
  if (M.i >= M.seq.length) { if (M.tot.R === M.tot.B && M.cycles < 3) return startDeath(r); return finish(r); }
  nextKick(r);
}

function startDeath(r) {
  const M = r.M; M.cycles++;
  M.pairs.forEach((x, pi) => { const ri = M.rnds.length; M.rnds.push({ pi, res: { R: null, B: null }, death: true, dn: ++M.dcount }); M.seq.push({ ri, k: M.first }, { ri, k: other(M.first) }); });
  setPhase(r, 'death', 4300, () => nextKick(r));
}

function finish(r) {
  const M = r.M, sv = SERVERS[r.srv];
  clearTimeout(M.t);
  const w = M.tot.R > M.tot.B ? 'R' : M.tot.B > M.tot.R ? 'B' : null;
  r.players.forEach(p => {
    if (p.cpu) return;
    const key = `${p.num}번 ${p.name}`;
    const st = sv.stats[key] || (sv.stats[key] = { g: 0, k: 0, s: 0, f: 0, w: 0, games: 0 });
    const s = M.st[p.pid] || { g: 0, k: 0, s: 0, f: 0 };
    st.g += s.g; st.k += s.k; st.s += s.s; st.f += s.f; st.games++;
    if (w && p.team === w) st.w++;
  });
  sv.ver++;
  const lastDeath = M.dcount && w ? M.rnds[M.seq[M.i - 1].ri].dn : 0;
  io.to(rk(r)).emit('m:end', {
    tot: M.tot, w, lastDeath, dcount: M.dcount, st: M.st, pairs: M.pairs,
    players: r.players.map(p => ({ pid: p.pid, name: p.name, num: p.num, team: p.team, cpu: !!p.cpu })),
    srv: srvInfo(sv),
  });
  r.M = null; r.state = 'locker';
  r.players = r.players.filter(p => !p.cpu && p.online);
  if (!r.players.some(p => p.pid === r.host)) r.host = r.players[0] ? r.players[0].pid : null;
  if (!r.players.length) delete sv.rooms[r.code];
  else pushRoom(r);
  pushSrv(sv);
}

function leaveRoom(so, r, sv) {
  const p = P(r, so.data.pid);
  so.leave(rk(r)); so.data.room = null;
  if (!p) return;
  if (r.state === 'match') { p.online = false; p.sock = null; pushRoom(r); pushM(r); }
  else {
    r.players = r.players.filter(x => x !== p);
    if (r.host === p.pid) { const h = r.players.find(x => !x.cpu); r.host = h ? h.pid : null; }
    if (!r.players.some(x => !x.cpu)) delete sv.rooms[r.code];
    else pushRoom(r);
  }
  maybeCloseRoom(r, sv);
  pushSrv(sv);
}

// 경기 중에 모두 나가 버린 방은 2분 뒤 정리
function maybeCloseRoom(r, sv) {
  if (!sv.rooms[r.code]) return;
  if (r.players.some(p => !p.cpu && p.online)) return;
  clearTimeout(r.closeT);
  r.closeT = setTimeout(() => {
    if (r.players.some(p => !p.cpu && p.online)) return;
    if (r.M) clearTimeout(r.M.t);
    delete sv.rooms[r.code]; pushSrv(sv);
  }, 120000);
}

function attach(so, sv, r, p) {
  so.join('s:' + sv.code); so.join(rk(r));
  so.data.code = sv.code; so.data.room = r.code;
  p.sock = so.id; p.online = true; clearTimeout(p.goneT); clearTimeout(r.closeT);
  so.emit('room', roomInfo(r));
  if (r.M) so.emit('m:state', snap(r));
  pushRoom(r);
}

// ---------- 접속 ----------
io.on('connection', so => {
  so.data.pid = so.id;
  const reply = (cb, v) => { if (typeof cb === 'function') cb(v); };

  so.on('hello', ({ pid } = {}) => { so.data.pid = clean(pid, 40) || so.id; });

  // 교사: 새 서버
  so.on('t:create', ({ name } = {}, cb) => {
    let code; do code = gen(6, CH); while (SERVERS[code]);
    const sv = SERVERS[code] = { code, name: clean(name, 20) || '우리 반', created: Date.now(), stats: {}, ver: 0, rooms: {} };
    so.join('s:' + code); so.data.code = code; so.data.teacher = true;
    reply(cb, { ok: true, srv: srvInfo(sv) });
  });
  // 교사: 서버 열기(백업으로 되살리기 포함)
  so.on('t:open', ({ code, backup } = {}, cb) => {
    code = clean(code, 6).toUpperCase();
    const sv = ensureServer(code, backup);
    if (!sv) return reply(cb, { ok: false, msg: '서버를 찾을 수 없어요.' });
    so.join('s:' + code); so.data.code = code; so.data.teacher = true;
    reply(cb, { ok: true, srv: srvInfo(sv) });
  });
  so.on('t:reset', ({ code } = {}) => {
    const sv = SERVERS[code];
    if (!sv || !so.data.teacher || so.data.code !== code) return;
    sv.stats = {}; sv.ver++; pushSrv(sv);
  });

  // 학생: 서버 입장
  so.on('s:join', ({ code, name, num, backup } = {}, cb) => {
    code = clean(code, 6).toUpperCase(); name = clean(name, 8); num = Math.floor(+num);
    if (!name || !(num >= 1 && num <= 99)) return reply(cb, { ok: false, msg: '번호와 이름을 확인해 주세요.' });
    const sv = ensureServer(code, backup);
    if (!sv) return reply(cb, { ok: false, msg: '그런 서버 코드가 없어요. 코드를 확인하거나, 선생님께 교사 화면을 먼저 열어 달라고 해주세요.' });
    so.join('s:' + code); so.data.code = code; so.data.name = name; so.data.num = num;
    reply(cb, { ok: true, srv: srvInfo(sv) });
  });

  // 방 만들기 / 들어가기 / 다시 연결
  so.on('r:create', (_, cb) => {
    const sv = SERVERS[so.data.code];
    if (!sv || !so.data.name) return reply(cb, { ok: false, msg: '서버에 다시 들어와 주세요.' });
    const old = roomOf(so); if (old) leaveRoom(so, old, sv);
    let code; do code = gen(4, '0123456789'); while (sv.rooms[code]);
    const r = sv.rooms[code] = { code, srv: sv.code, host: so.data.pid, size: 15, laps: 1, state: 'locker', players: [], M: null };
    const p = { pid: so.data.pid, name: so.data.name, num: so.data.num, team: null, cpu: false, online: true };
    r.players.push(p); attach(so, sv, r, p); pushSrv(sv);
    reply(cb, { ok: true, code, room: roomInfo(r) });
  });
  so.on('r:join', ({ room } = {}, cb) => {
    const sv = SERVERS[so.data.code];
    if (!sv || !so.data.name) return reply(cb, { ok: false, msg: '서버에 다시 들어와 주세요.' });
    const r = sv.rooms[clean(room, 4)];
    if (!r) return reply(cb, { ok: false, msg: '그런 방이 없어요. 방 코드를 확인해 주세요.' });
    let p = P(r, so.data.pid);
    if (!p) {
      if (r.state !== 'locker') return reply(cb, { ok: false, msg: '이 방은 지금 경기 중이에요. 경기가 끝나면 들어갈 수 있어요.' });
      if (r.players.filter(x => !x.cpu).length >= r.size * 2) return reply(cb, { ok: false, msg: '방이 꽉 찼어요.' });
      const old = roomOf(so); if (old) leaveRoom(so, old, sv);
      p = { pid: so.data.pid, name: so.data.name, num: so.data.num, team: null, cpu: false, online: true };
      r.players.push(p);
    }
    attach(so, sv, r, p); pushSrv(sv);
    reply(cb, { ok: true, code: r.code, room: roomInfo(r) });
  });
  so.on('r:resume', ({ code, room, name, num, backup } = {}, cb) => {
    code = clean(code, 6).toUpperCase();
    const sv = ensureServer(code, backup);
    if (!sv) return reply(cb, { ok: false });
    so.data.code = code; so.data.name = clean(name, 8); so.data.num = Math.floor(+num) || 0; so.join('s:' + code);
    const r = sv.rooms[clean(room, 4)], p = r && P(r, so.data.pid);
    if (!r || !p) return reply(cb, { ok: false });
    attach(so, sv, r, p);
    reply(cb, { ok: true });
  });
  so.on('r:leave', () => { const r = roomOf(so), sv = SERVERS[so.data.code]; if (r && sv) leaveRoom(so, r, sv); });

  so.on('r:team', ({ team } = {}) => {
    const r = roomOf(so); if (!r || r.state !== 'locker' || !['R', 'B'].includes(team)) return;
    const p = P(r, so.data.pid); if (!p || p.team === team) return;
    if (cnt(r, team) >= r.size) return;
    p.team = team; pushRoom(r);
  });
  so.on('r:set', ({ size, laps } = {}) => {
    const r = roomOf(so); if (!r || r.state !== 'locker' || r.host !== so.data.pid) return;
    if ([6, 8, 10, 12, 15].includes(size)) r.size = size;
    if ([1, 2, 3].includes(laps)) r.laps = laps;
    // 줄어든 정원을 넘는 팀원은 팀 선택을 풀어요
    ['R', 'B'].forEach(t => { const ps = r.players.filter(p => p.team === t); ps.slice(r.size).forEach(p => { p.team = null; }); });
    pushRoom(r);
  });
  so.on('r:start', () => {
    const r = roomOf(so); if (!r || r.state !== 'locker' || r.host !== so.data.pid) return;
    if (!r.players.some(p => !p.cpu)) return;
    startMatch(r);
  });

  // 경기 중 입력
  so.on('m:pick', ({ v, sp, mv } = {}) => { const r = roomOf(so); if (r && r.M) pick(r, so.data.pid, v, !!sp, mv); });
  so.on('m:cheer', ({ n } = {}) => {
    const r = roomOf(so), M = r && r.M; if (!M) return;
    const warm = M.phase === 'warm'; if (!warm && !M.kp) return;
    const p = P(r, so.data.pid); if (!p || (!warm && (p.pid === M.kp || p.pid === M.gp))) return;
    const now = Date.now();
    if (!p.cw || now - p.cw > 1000) { p.cw = now; p.cc = 0; }
    n = Math.max(0, Math.min(Math.floor(+n || 0), 12 - p.cc)); if (!n) return;
    p.cc += n;
    M.cnt[p.team] += n;
    if (!M.drawn[p.pid] && future(M, p.pid)) M.cg[p.pid] = Math.min(100, (M.cg[p.pid] || 0) + 2.5 * n);
    pushM(r, true);
  });
  so.on('m:rec', ({ d } = {}) => {
    const r = roomOf(so), M = r && r.M; if (!M || M.phase !== 'choose' || M.resolving || !DIRS.includes(d)) return;
    const p = P(r, so.data.pid); if (!p || p.pid === M.kp || p.pid === M.gp) return;
    const prev = M.recBy[p.pid]; if (prev === d) return;
    if (prev) M.rec[p.team][prev]--;
    M.recBy[p.pid] = d; M.rec[p.team][d]++;
    pushM(r, true);
  });
  so.on('m:draw', () => {
    const r = roomOf(so), M = r && r.M; if (!M) return;
    const p = P(r, so.data.pid); if (!p || M.drawn[p.pid] || (M.cg[p.pid] || 0) < 100 || !future(M, p.pid)) return;
    const roll = Math.random() * 100, res = roll < 15 ? 'shot' : roll < 30 ? 'save' : 'miss';
    M.drawn[p.pid] = res;
    if (res !== 'miss') M.item[p.pid] = { [res]: true };
    io.to(rk(r)).emit('m:draw', { pid: p.pid, name: p.name, team: p.team, res });
    pushM(r);
  });

  so.on('disconnect', () => {
    const sv = SERVERS[so.data.code], r = roomOf(so); if (!sv || !r) return;
    const p = P(r, so.data.pid); if (!p || p.sock !== so.id) return;
    p.online = false; p.sock = null;
    if (r.state === 'locker') {
      // 잠깐 끊긴 거라면 20초 안에 돌아올 수 있게 기다려요
      clearTimeout(p.goneT);
      p.goneT = setTimeout(() => {
        if (p.online || !sv.rooms[r.code] || r.state !== 'locker') return;
        r.players = r.players.filter(x => x !== p);
        if (r.host === p.pid) { const h = r.players.find(x => !x.cpu && x.online) || r.players.find(x => !x.cpu); r.host = h ? h.pid : null; }
        if (!r.players.some(x => !x.cpu)) delete sv.rooms[r.code]; else pushRoom(r);
        pushSrv(sv);
      }, 20000);
      pushRoom(r);
    } else { pushRoom(r); pushM(r); maybeCloseRoom(r, sv); }
  });
});
