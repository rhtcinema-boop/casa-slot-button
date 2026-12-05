/* casa DERBY・BOAT 店のテレビの「音の見張り」（2026-11-30 オーナー「馬の音が出ない・実況の音が出ない・締め切り前の声が出ない。絶対に起きないように対策してほしい」）。
   index.html?store=<店> のテレビだけ（見るだけ ?watch=1・Web デモ・?mute=1 では何もしない）。ほかのファイルの動きは変えず、外から見て直す。

   調べて分かった「音が出なくなる道」（テレビの中は遠くから見えないので、道を全部ふさぐ）:
     1) 音の部品（AudioContext）が止まったまま戻らない: テレビの電源を切った・入力を替えた・アプリが裏に回ったあと、部品が止まる（suspended / interrupted）。
        戻す所は「最初の 1 回」と「競馬のレースに入るとき」しか無く、いちど鳴らせた（audioOn）あとはレースに入っても戻さなかった。
        → 蹄・効果音は鳴らず、案内の声は「音がまだ出せない」で黙り、実況は始める瞬間に止まっていればそのレースは無し
     2) 部品は「動いている」と言うのに、音の時計（currentTime）が進まない: 音の出口を取られたまま戻らない端末がある。どこも見ていなかった
     3) 部品が作れなかった・閉じた（closed）: 作り直す所が無かった
   直し方（2 秒ごとに見る。競馬の部品 Sfx.ctx() とボートの部品 BOAT.Sound の両方）:
     ・止まっている → その場で動かす（resume）。動いていると言うのに時計が進まない → 止めてから動かし直す（suspend → resume）
     ・部品が無い → 作り直す（Sfx.unlock・Commentary.unlock）
     ・30 秒たっても直らない → レースの合間に、このテレビのページを読み込み直す（casa のテレビアプリの中だけ。次の締切まで 4 分以上・映像の間でない・15 分に 1 回・6 時間に 4 回まで）
       2026-11-30 公開の直後に本番で分かったこと: 札幌のテレビ（閉店後の時間）は「動いていると言うのに時計が進まない」ままで、読み込み直しても同じだった（テレビの画面が消えていて音の出口が無い時間とみている）。
       → 夜中に読み込み直しを繰り返さない: 6 時間に 4 回の枠を使い切ったら、次は「レースの締切の 12〜4 分前」（音が要る直前）にだけ、もう 1 回ずつ試す（15 分に 1 回は同じ）。
         止めて動かし直すのは 10 秒おきに続ける（軽い）。記録に 画面の様子（vis）・1 秒あたりのコマ（fps）・音の時計（ct）も入れる
   記録（「入れない」の記録と同じ送り先 ＝ ログイン係 → derbyDiag。名前などは入れない。管理画面のマスターだけが読める）:
     tv_snd_bad    … 音の部品が 6 秒より長く止まっていた（c: derby / boat、why: state / stall / none、st: 状態）
     tv_snd_fix    … 直った（by: resume / kick / self、sec: 止まっていた秒）
     tv_snd_reload … 直らないので読み込み直す
     tv_snd_lib    … 声の部品（競馬の実況・ボートの実況・ボートの案内・合図の音）が 3 分たっても読めていない（lib・e: 理由）
     tv_snd_race   … 1 レースのまとめ（com: 実況の行・hoof: 蹄・sfx: 効果音・st: 部品の状態）。おかしいレースは毎回、ふつうのレースは 6 時間に 1 回だけ
   確かめ: tests/tv-sound-guard.test.js（にせの部品で、止まる・進まない・無い・直らない を全部通す） */
(function (root) {
  'use strict';
  const TICK = 2000, BAD_REPORT = 6000, KICK_AFTER = 10000, KICK_EVERY = 10000, RELOAD_AFTER = 30000;
  const RELOAD_GAP = 15 * 60000, RELOAD_WIN = 6 * 3600000, RELOAD_MAX = 4, CLOSE_GUARD = 4 * 60000, NEED_SOON = 12 * 60000;
  const LIB_LATE = 3 * 60000, OK_EVERY = 6 * 3600000, SEND_WIN = 10 * 60000, SEND_MAX = 8, KEY = 'casa.derby.sndfix';

  function create(d) {
    d = d || {};
    const W = d.win || root;
    const now = d.now || (() => Date.now());
    const ls = () => { try { return d.storage || W.localStorage || null; } catch (e) { return null; } };
    const isApp = d.isApp != null ? !!d.isApp : /casaTV/.test(String((W.navigator && W.navigator.userAgent) || ''));
    const reload = d.reload || (() => { try { W.location.reload(); } catch (e) { /* noop */ } });
    const G = { on: true, t0: now(), list: [], sent: [], seen: {}, log: [], lib: {}, race: { id: null, live: false }, okAt: -1e15, okAtB: -1e15, reloading: false, stat: { resumes: 0, kicks: 0, remakes: 0, reloads: 0, bad: 0 } };
    const note = (o) => { G.log.push(o); if (G.log.length > 200) G.log.shift(); };

    // ---------- 見るもの ----------
    const Sfx = () => W.Sfx || null, D = () => W.DERBY || null, BT = () => W.BOATTV || null;
    const boatSound = () => (W.BOAT && W.BOAT.Sound) || null;
    const muted = () => { try { if (/[?&]mute=1\b/.test(String((W.location && W.location.search) || ''))) return true; const s = Sfx(); return !!(s && s.isMuted && s.isMuted()); } catch (e) { return false; } };
    const srcs = [
      { name: 'derby', get() { const s = Sfx(); try { return s && s.ctx ? s.ctx() : null; } catch (e) { return null; } },
        remake() { const s = Sfx(); try { if (s && s.unlock) s.unlock(); if (W.Commentary && W.Commentary.unlock) W.Commentary.unlock(); } catch (e) { /* noop */ } }, must: true },
      { name: 'boat', get() { const b = boatSound(); try { return b && b._bus ? b._bus.ctx : null; } catch (e) { return null; } }, remake: null, must: false }, // ボートの部品は映像の用意ができてから作られる（無いのはふつう）
    ];
    srcs.forEach((s) => { G.list.push({ src: s, ctx: null, lastT: 0, lastW: 0, stall: 0, badSince: 0, why: '', reported: false, kickAt: 0, tried: '' }); });

    // 画面が描かれているか（1 秒あたりのコマ）: テレビの画面が消えている時間かどうかの手がかり
    const RF = { n: 0, at: now(), fps: -1 };
    try { const raf = d.raf || (W.requestAnimationFrame ? W.requestAnimationFrame.bind(W) : null); if (raf) { const f = () => { RF.n++; raf(f); }; raf(f); } } catch (e) { /* noop */ }
    const fpsNow = (t) => { const dt = t - RF.at; if (dt >= 1500) { RF.fps = Math.round(RF.n * 1000 / dt); RF.n = 0; RF.at = t; } return RF.fps; };
    const scene = (g) => { let vis = ''; try { vis = String((W.document && W.document.visibilityState) || ''); } catch (e) { vis = ''; } return { vis, fps: RF.fps, ct: g && g.ctx ? Math.round(g.ctx.currentTime) : -1 }; };
    // ---------- 記録を送る ----------
    function devTag() { try { const s = ls(); if (!s) return ''; let t = s.getItem('casa.derby.dg'); if (!/^[a-z0-9]{8}$/.test(t || '')) { t = ''; for (let i = 0; i < 8; i++) t += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]; s.setItem('casa.derby.dg', t); } return t; } catch (e) { return ''; } }
    function send(k, x, once) {
      try {
        const o = { k: String(k).slice(0, 16) }; Object.keys(x || {}).slice(0, 9).forEach((f) => { const v = x[f]; o[String(f).slice(0, 8)] = typeof v === 'number' || typeof v === 'boolean' ? v : String(v == null ? '' : v).slice(0, 40); });
        if (once) { const sig = JSON.stringify(o); if (G.seen[sig]) return false; G.seen[sig] = 1; }
        const t = now(); G.sent = G.sent.filter((a) => a > t - SEND_WIN); if (G.sent.length >= SEND_MAX) return false; G.sent.push(t);
        const dd = D(); let ver = ''; try { const e = dd && dd.health && dd.health.extra; ver = String((typeof e === 'function' ? e() : e || {}).ver || ''); } catch (e2) { ver = ''; }
        o.pg = 'tv'; o.s = String((dd && dd.store) || '').slice(0, 32); o.ver = ver.slice(0, 12); o.d = devTag(); o.up = Math.round((t - G.t0) / 60000); o.app = isApp;
        note({ t, send: o });
        const cfg = W.DERBY_LINE, f = d.fetch || (W.fetch ? W.fetch.bind(W) : null);
        if (!cfg || !/^https:\/\//.test(String(cfg.loginUrl || '')) || !f) return false;
        const p = f(cfg.loginUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ diag: o }), redirect: 'follow', credentials: 'omit', keepalive: true });
        if (p && p.catch) p.catch(() => {});
        return true;
      } catch (e) { return false; }
    }

    // ---------- 音の部品 1 つを見る ----------
    const call = (c, m) => { try { const p = c[m](); if (p && p.catch) p.catch(() => {}); return p; } catch (e) { return null; } };
    function kick(c) { // 止めてから動かし直す（音の出口を取り直させる）
      G.stat.kicks++;
      try { const p = c.suspend(); if (p && p.then) p.then(() => call(c, 'resume'), () => call(c, 'resume')); else call(c, 'resume'); } catch (e) { call(c, 'resume'); }
    }
    function look(g, t) {
      const c = g.src.get();
      if (c !== g.ctx) { g.ctx = c; g.lastT = c ? c.currentTime : 0; g.lastW = t; g.stall = 0; } // 部品が替わった（作り直した・初めてできた）
      if (!c) {
        if (!g.src.must) { clear(g, t, 'self'); return; }
        bad(g, t, 'none', 'none'); if (g.src.remake) { G.stat.remakes++; g.src.remake(); }
        return;
      }
      const st = String(c.state || '');
      if (st === 'closed') { bad(g, t, 'state', st); return; } // 閉じた部品は戻せない（読み込み直しだけ）
      if (st !== 'running') { bad(g, t, 'state', st); G.stat.resumes++; g.tried = 'resume'; call(c, 'resume'); g.lastT = c.currentTime; g.lastW = t; g.stall = 0; return; }
      // 動いている: 音の時計が進んでいるか（見張りの間隔が大きく空いたとき ＝ ページごと止められていた間は数えない）
      const dw = t - g.lastW, dt = c.currentTime - g.lastT; g.lastW = t; g.lastT = c.currentTime;
      if (dw < 1000 || dw > 6000) return;
      if (dt < dw / 1000 * 0.2) { g.stall++; if (g.stall >= 2) { bad(g, t, 'stall', st); if (t - g.kickAt >= KICK_EVERY) { g.kickAt = t; g.tried = 'kick'; kick(c); } } return; }
      g.stall = 0; clear(g, t, g.tried || 'self');
    }
    function bad(g, t, why, st) {
      if (!g.badSince) { g.badSince = t; g.why = why; g.st = st; g.reported = false; G.stat.bad++; note({ t, bad: g.src.name, why, st }); }
      g.why = why; g.st = st;
      const dur = t - g.badSince;
      if (dur >= BAD_REPORT && !g.reported) { g.reported = true; send('tv_snd_bad', Object.assign({ c: g.src.name, why, st, sec: Math.round(dur / 1000) }, scene(g))); }
      if (why === 'state' && st !== 'closed' && dur >= KICK_AFTER && g.ctx && t - g.kickAt >= KICK_EVERY) { g.kickAt = t; g.tried = 'kick'; kick(g.ctx); } // resume だけで戻らない: 止めてから動かし直す
    }
    function clear(g, t, by) {
      if (!g.badSince) { g.tried = ''; return; }
      const sec = Math.round((t - g.badSince) / 1000); note({ t, fix: g.src.name, by, sec });
      if (g.reported) send('tv_snd_fix', Object.assign({ c: g.src.name, by, sec, why: g.why }, scene(g)));
      g.badSince = 0; g.why = ''; g.reported = false; g.tried = '';
    }

    // ---------- 読み込み直し（最後の手） ----------
    /* いちばん近い締切までの ms（締切〜結果の間・映像の間は 0。レースの予定が無ければ Infinity。分からなければ 0 ＝ 読み込み直さない） */
    function toClose(t) {
      const dd = D(); let best = Infinity;
      const eat = (L) => { for (const r of L) { if (!r) continue; const c = Number(isFinite(Number(r.closeAt)) ? r.closeAt : r.at); if (!isFinite(c)) continue; if (c >= t) best = Math.min(best, c - t); else if (t - c < 6 * 60000) best = 0; } };
      try {
        if (dd && (dd.phase === 'live' || (dd.tv && dd.tv.playing))) return 0;
        const S = dd && dd.state; eat(S ? [S.open, S.next].concat(Array.isArray(S.upcoming) ? S.upcoming : []) : []);
      } catch (e) { return 0; }
      try {
        const b = BT();
        if (b) { if (b.stage === 'closed' || b.stage === 'film' || b.show === 'race') return 0; const live = typeof b.preview === 'function' ? b.preview() : null; eat(live ? [live.race, live.next].concat(Array.isArray(live.nexts) ? live.nexts : []) : []); }
      } catch (e) { return 0; }
      return best;
    }
    const closeSoon = (t) => toClose(t) < CLOSE_GUARD; // 次の締切まで CLOSE_GUARD より近い・締切〜結果の間のレースがある
    function reloadLog() { try { const s = ls(), a = JSON.parse((s && s.getItem(KEY)) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'number') : []; } catch (e) { return []; } }
    function maybeReload(t) {
      if (G.reloading || !isApp) return false;
      const g = G.list.find((x) => x.badSince && t - x.badSince >= RELOAD_AFTER); if (!g) return false;
      const dd = D(), tv = dd && dd.now ? dd.now() : t; // レースの時刻はテレビの時計（サーバーに合わせてある）
      const tc = toClose(tv); if (tc < CLOSE_GUARD) return false;
      const a = reloadLog().filter((x) => x > t - RELOAD_WIN && x <= t);
      if (a.length && t - a[a.length - 1] < RELOAD_GAP) return false;
      if (a.length >= RELOAD_MAX && !(tc <= NEED_SOON)) return false; // 枠を使い切ったあとは、レースの締切の 12〜4 分前にだけ試す
      while (a.length > 12) a.shift();
      a.push(t); try { const s = ls(); if (s) s.setItem(KEY, JSON.stringify(a)); } catch (e) { return false; } // 覚えられない端末では読み込み直さない（回数を数えられず、繰り返すおそれ）
      G.reloading = true; G.stat.reloads++; note({ t, reload: g.src.name, why: g.why });
      send('tv_snd_reload', Object.assign({ c: g.src.name, why: g.why, st: g.st, sec: Math.round((t - g.badSince) / 1000), n: a.length }, scene(g)));
      (d.setTimeout || setTimeout)(() => reload(), 1500); // 記録を送る間を置く
      return true;
    }

    // ---------- 声の部品が読めているか ----------
    function libs(t) {
      if (t - G.t0 < LIB_LATE) return;
      const rep = (lib, ok, e) => { if (ok) { if (G.lib[lib]) { G.lib[lib] = 0; send('tv_snd_lib', { lib, e: 'ok' }); } return; } if (G.lib[lib] && t - G.lib[lib] < 3600000) return; G.lib[lib] = t; send('tv_snd_lib', { lib, e: String(e || '').slice(0, 40) }); };
      try { const C = W.Commentary && W.Commentary._, L = C && C.Lib; if (L) rep('horse', !!L.ready, L.failed ? 'failed ' + (L.err || '') : L.decoding ? 'decoding' : 'idle'); } catch (e) { /* noop */ }
      try { const b = boatSound(); if (b && b._bus && b._bus.ctx) { const dbg = b.debug(); rep('boat', !!dbg.voice, (dbg.stat && dbg.stat.voiceErr) || 'loading'); rep('cue', !dbg.cue || dbg.cue.loaded >= 1, (dbg.stat && dbg.stat.cueErr) || 'loading'); } } catch (e) { /* noop */ }
      try { const b = BT(), a = b && b.ann && b.ann.state ? b.ann.state() : null; if (a && a.st && a.st !== 'ready' && b.linked) rep('bann', false, a.st); else if (a && a.st === 'ready') rep('bann', true); } catch (e) { /* noop */ }
    }

    // ---------- 1 レースのまとめ ----------
    function races(t) {
      const dd = D(), s = Sfx(), R = G.race;
      try {
        const live = !!(dd && dd.phase === 'live') && !(BT() && BT().active), id = dd && dd.race ? String(dd.race.id || '') : '';
        if (live && !R.live) { R.live = true; R.id = id; R.hoof = W.Hooves && W.Hooves.stats ? W.Hooves.stats.hits : 0; R.sfx = s && s.log ? s.log.length : 0; R.com = 0; R.bad = 0; }
        if (R.live) {
          const C = W.Commentary; if (C && C.log && C.log.length > R.com) R.com = C.log.length;
          if (G.list[0].badSince) R.bad++;
        }
        if (!live && R.live) {
          R.live = false;
          const hoof = (W.Hooves && W.Hooves.stats ? W.Hooves.stats.hits : 0) - R.hoof, c = G.list[0].ctx, st = c ? String(c.state) : 'none';
          const odd = !R.com || hoof < 20 || R.bad > 0 || st !== 'running';
          if (!muted() && (odd || t - G.okAt >= OK_EVERY)) { if (!odd) G.okAt = t; send('tv_snd_race', { r: R.id.slice(0, 40), g: 'derby', com: R.com, hoof, bad: R.bad, st, ok: !odd }); }
        }
      } catch (e) { /* noop */ }
      try {
        const b = BT(), bs = boatSound(), B = G.boat || (G.boat = { live: false });
        const film = !!(b && b.active && b.stage === 'film');
        if (film && !B.live) { B.live = true; B.id = String(b.race || ''); B.bad = 0; B.said = 0; }
        if (B.live && bs && bs._bus && bs._bus.ctx) { const dbg = bs.debug(); if (dbg.voices > 0 || dbg.voiceLeft > 0) B.said++; if (G.list[1].badSince) B.bad++; B.voice = dbg.voice; B.cue = dbg.cue; B.st = dbg.state; }
        if (!film && B.live) {
          B.live = false;
          const odd = !B.voice || !B.said || B.bad > 0 || B.st !== 'running' || !(B.cue && B.cue.fan);
          if (!muted() && (odd || t - G.okAtB >= OK_EVERY)) { if (!odd) G.okAtB = t; send('tv_snd_race', { r: B.id.slice(0, 40), g: 'boat', com: B.said, voice: !!B.voice, fan: !!(B.cue && B.cue.fan), file: !!(B.cue && B.cue.file), bad: B.bad, st: String(B.st || 'none'), ok: !odd }); }
        }
      } catch (e) { /* noop */ }
    }

    function tick() {
      if (!G.on || G.reloading) return;
      const t = now(); fpsNow(t);
      if (muted()) { G.list.forEach((g) => { g.badSince = 0; g.stall = 0; g.lastW = t; g.lastT = g.ctx ? g.ctx.currentTime : 0; }); return; } // 消音（試験）: 何もしない
      G.list.forEach((g) => { try { look(g, t); } catch (e) { note({ t, err: String(e && e.message) }); } });
      try { libs(t); } catch (e) { /* noop */ }
      try { races(t); } catch (e) { /* noop */ }
      maybeReload(t);
    }
    // テレビが戻ってきた（表に出た・電波が戻った）ときは、次の 2 秒を待たずにその場で動かす
    function nudge() { if (!G.on || muted()) return; G.list.forEach((g) => { const c = g.src.get(); if (c && c.state !== 'running' && c.state !== 'closed') { G.stat.resumes++; call(c, 'resume'); } }); }
    return { tick, nudge, send, closeSoon, toClose, state: () => ({ app: isApp, stat: Object.assign({}, G.stat), list: G.list.map((g) => ({ c: g.src.name, st: g.ctx ? String(g.ctx.state) : 'none', badSec: g.badSince ? Math.round((now() - g.badSince) / 1000) : 0, why: g.why })), reloading: G.reloading }), log: G.log, _: G, stop() { G.on = false; } };
  }

  const API = { create, TICK, BAD_REPORT, KICK_AFTER, RELOAD_AFTER, RELOAD_GAP, RELOAD_MAX, RELOAD_WIN, CLOSE_GUARD, NEED_SOON, KEY };
  if (typeof module !== 'undefined' && module.exports) { module.exports = API; return; }
  root.DerbySoundGuard = API;
  const Q = String((root.location && root.location.search) || '');
  const on = /[?&]store=[^&]/.test(Q) && !/[?&]watch=1\b/.test(Q) && !/[?&]mute=1\b/.test(Q) && !/[?&]sndguard=0\b/.test(Q) && !(root.DERBY_FIREBASE && root.DERBY_FIREBASE.demo) && !root.__derbyDemoPage;
  if (!on) return;
  const g = (API.it = create());
  setInterval(() => { try { g.tick(); } catch (e) { /* 見張りの失敗でテレビを止めない */ } }, TICK);
  /* 2026-12-05 上野のテレビが 12:17〜12:46 の間に固まった（原因不明）。次に固まったとき手がかりが残るよう、10 分おきに小さな記録を送る（見た目は変えない）:
     mem ＝ 使っているメモリ（MB。取れない機種は -1）・dom ＝ 画面の部品の数・gap ＝ この 10 分で見張りの時計が止まっていた最長の秒数・scr ＝ 画面の印（body の class）・g ＝ いま映しているゲーム */
  try {
    let last = Date.now(), gap = 0;
    setInterval(() => { const t = Date.now(); gap = Math.max(gap, t - last - 5000); last = t; }, 5000);
    setInterval(() => {
      try {
        let mem = -1; try { const m = root.performance && root.performance.memory; if (m && m.usedJSHeapSize) mem = Math.round(m.usedJSHeapSize / 1048576); } catch (e) { mem = -1; }
        let dom = -1, scr = '', gm = ''; try { dom = document.getElementsByTagName('*').length; scr = String(document.body.className || '').slice(0, 40); gm = document.querySelector('.bo-tv, #boatTv, [data-game="boat"]') ? 'boat' : 'derby'; } catch (e) { /* noop */ }
        g.send('tv_alive', { mem, dom, gap: Math.round(gap / 1000), scr, g: gm }); gap = 0;
      } catch (e) { /* 記録の失敗でテレビを止めない */ }
    }, 10 * 60000);
  } catch (e) { /* noop */ }
  try {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) g.nudge(); });
    ['pageshow', 'focus', 'online'].forEach((ev) => root.addEventListener(ev, () => g.nudge()));
  } catch (e) { /* noop */ }
})(typeof window !== 'undefined' ? window : globalThis);
