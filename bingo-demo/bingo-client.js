/* casa BINGO の窓口（画面はここだけを使う）: window.BingoClient
   約束は bingo/ref/CONTRACT.md。読み込む順: bingo-core.js → bingo-server.js → bingo-client.js
   つなぎ先は自動で探す:
     1. 親のページ（デモの舞台）や開いた元のページが持つ模擬クラウド（window.__bingoHub）
     2. 同じ部屋（room）の模擬クラウドを持つ別のタブ・親（postMessage・BroadcastChannel）
     3. どこにも無ければ、このページの中に模擬クラウドを作る（1 画面だけで開発・確認できる。ほかのタブからもつながる）
   本番の Firebase には一切つながない。Fire TV の古い WebView でも動く書き方（?. ?? async を使わない） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bingo-core.js'), require('./bingo-server.js'));
  else root.BingoClient = factory(root.BingoCore, root.BingoServer);
})(typeof self !== 'undefined' ? self : this, function (Core, Server) {
  'use strict';
  var HAS_WIN = typeof window !== 'undefined';
  var ROLES = ['customer', 'tv', 'staff', 'admin'];
  function mkErr(e) { var x = new Error((e && e.message) || 'エラー'); x.status = (e && e.status) || 500; x.code = (e && e.code) || 'error'; return x; }

  // 住所の ? と # を読む: { store, role, u, room, mute, fx, t, bots, speed, fresh, code }
  function params(loc) {
    var out = {}, l = loc || (HAS_WIN ? window.location : null); if (!l) return out;
    String(l.search || '').replace(/^\?/, '').split('&').forEach(function (kv) { if (!kv) return; var i = kv.indexOf('='), k = i < 0 ? kv : kv.slice(0, i), v = i < 0 ? '' : kv.slice(i + 1); try { out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { /* 読めない物は捨てる */ } });
    var c = Core.parseHash(l.hash); if (c) out.code = c;
    return out;
  }
  function localUid() {
    var k = 'casa.bingo.uid', v = null;
    try { v = window.localStorage.getItem(k); } catch (e) { v = null; }
    if (!v || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) { v = 'u' + Core.newId(null, 14); try { window.localStorage.setItem(k, v); } catch (e) { /* なし */ } }
    return v;
  }
  function findHub(room) {
    if (!HAS_WIN) return null;
    var w = window, i, h;
    for (i = 0; i < 6; i++) { try { h = w.__bingoHub; if (h && h.room === room) return h; } catch (e) { /* よそのページ */ } var p = null; try { p = w.parent; } catch (e) { p = null; } if (!p || p === w) break; w = p; }
    try { h = window.opener && window.opener.__bingoHub; if (h && h.room === room) return h; } catch (e) { /* なし */ }
    return null;
  }

  /* ---------- つなぎ方 3 つ ---------- */
  function directLink(hub, who) {
    var offs = [];
    return { kind: 'direct', call: function (fn, args) { return new Promise(function (res, rej) { var r; try { r = hub.call(who, fn, args); } catch (e) { rej(mkErr(e)); return; } if (r.ok) res(r.value); else rej(mkErr(r.error)); }); },
      onChange: function (cb) { offs.push(hub.sub(cb)); }, close: function () { offs.forEach(function (f) { f(); }); offs = []; } };
  }
  function remoteLink(room, who, cid, onLost) {
    var bc = null, target = null, via = null, wait = {}, seq = 0, cbs = [], closed = false, found = null;
    function onMsg(m, src) {
      if (closed || !m || m.bingo !== 1 || m.room !== room) return;
      if (m.t === 'pong' && m.to === cid) { if (found) found(src); }
      else if (m.t === 'res' && m.to === cid && wait[m.id]) { var w = wait[m.id]; delete wait[m.id]; clearTimeout(w.timer); if (m.ok) w.res(m.value); else w.rej(mkErr(m.error)); }
      else if (m.t === 'chg') cbs.forEach(function (f) { try { f(); } catch (e) { /* なし */ } });
    }
    var winL = function (ev) { onMsg(ev.data, { win: ev.source }); };
    window.addEventListener('message', winL);
    try { if (typeof BroadcastChannel !== 'undefined') { bc = new BroadcastChannel('casa-bingo-' + room); bc.onmessage = function (ev) { onMsg(ev.data, { bc: true }); }; } } catch (e) { bc = null; }
    function send(m) { m.bingo = 1; m.room = room; m.cid = cid; if (via === 'win') { try { target.postMessage(m, '*'); } catch (e) { /* なし */ } } else if (bc) { try { bc.postMessage(m); } catch (e) { /* なし */ } } }
    var link = { kind: 'remote',
      find: function (ms) {
        return new Promise(function (res) {
          var done = false, t = setTimeout(function () { if (!done) { done = true; found = null; res(false); } }, ms || 350);
          found = function (src) { if (done) return; done = true; clearTimeout(t); found = null; if (src.win) { via = 'win'; target = src.win; } else via = 'bc'; res(true); };
          var ping = { bingo: 1, room: room, t: 'ping', cid: cid }, w = window, i;
          for (i = 0; i < 6; i++) { var p = null; try { p = w.parent; } catch (e) { p = null; } if (!p || p === w) break; try { p.postMessage(ping, '*'); } catch (e) { /* なし */ } w = p; }
          try { if (window.opener) window.opener.postMessage(ping, '*'); } catch (e) { /* なし */ }
          try { if (bc) bc.postMessage(ping); } catch (e) { /* なし */ }
        });
      },
      call: function (fn, args) { return new Promise(function (res, rej) { var id = cid + '.' + (++seq); wait[id] = { res: res, rej: rej, timer: setTimeout(function () { if (!wait[id]) return; delete wait[id]; rej(mkErr({ status: 503, code: 'timeout', message: 'つながりません' })); if (onLost) onLost(); }, 4000) }; send({ t: 'req', id: id, who: who, fn: fn, args: args || {} }); }); },
      onChange: function (cb) { cbs.push(cb); },
      close: function () { closed = true; window.removeEventListener('message', winL); try { if (bc) bc.close(); } catch (e) { /* なし */ } Object.keys(wait).forEach(function (k) { clearTimeout(wait[k].timer); }); wait = {}; } };
    return link;
  }

  /* ---------- つなぐ ----------
     opt: { role: 'customer' | 'tv' | 'staff' | 'admin', store, uid（お客さんだけ。無ければ ?u= → このブラウザの控え）, room（初期 'main'。?room=）, server（試験用: BingoServer.create() の返り値） } */
  function connect(opt) {
    opt = opt || {};
    var q = params(), role = String(opt.role || q.role || 'customer'), room = String(opt.room || q.room || 'main');
    if (ROLES.indexOf(role) < 0) return Promise.reject(mkErr({ status: 400, code: 'bad_role', message: '役が違います' }));
    var store = String(opt.store || q.store || q.s || 'shibuya');
    var uid = role === 'customer' ? String(opt.uid || q.u || (HAS_WIN ? localUid() : '')) : '';
    var who = { role: role, store: store, uid: uid }, cid = 'c' + Core.newId(null, 10);
    var link = null, state = null, gotAt = 0, hs = {}, cur = null, next = null, poll = null, closed = false, local = null, relinking = null;

    function emit(ev, data) { (hs[ev] || []).slice().forEach(function (f) { try { f(data, state); } catch (e) { if (typeof console !== 'undefined') console.error('bingo handler', ev, e); } }); }
    function diff(a, b) {
      if (!a) return;
      if (role === 'admin') return;
      if (a.day !== b.day) { emit('newday', { day: b.day }); return; }
      var me = b.me || null, was = a.me || null, i;
      if (b.announcing && (!a.announcing || a.announcing.seq !== b.announcing.seq)) emit('announce', role === 'tv' && b.pending ? b.pending : b.announcing);
      for (i = a.numbers.length; i < b.numbers.length; i++) {
        var n = b.numbers[i], isLast = i === b.numbers.length - 1;
        emit('number', { seq: i + 1, n: n, col: Core.colOf(n), latest: isLast, detail: isLast ? b.last : null, mine: !!(me && me.card && me.card.cells.indexOf(n) >= 0) });
      }
      var myReach = !!(me && me.reach && !(was && was.reach));
      if (b.reach > a.reach || myReach) emit('reach', { count: b.reach, nicks: b.reachNicks, added: b.reachNicks.filter(function (x) { return a.reachNicks.indexOf(x) < 0; }), mine: myReach });
      if (b.winner && !a.winner) emit('bingo', { nick: b.winner.nick, at: b.winner.at, mine: !!(me && me.bingo) });
      if (b.winner && a.winner && b.winner.claim === 'done' && a.winner.claim !== 'done') emit('claimed', { nick: b.winner.nick });
    }
    function take(v) { var prev = state; state = v; gotAt = Date.now(); C.state = v; emit('state', v); diff(prev, v); return v; }
    function run() { next = null; cur = link.call('view').then(function (v) { cur = null; take(v); return v; }, function (e) { cur = null; throw e; }); return cur; }
    function refresh() { // いつも「呼んだあとに読んだ見え方」を返す（読んでいる途中なら、終わってからもう一度読む）
      if (closed) return Promise.resolve(state);
      if (cur) { if (!next) next = cur.then(run, run); return next; }
      return run();
    }
    function quiet() { refresh().then(null, function () { /* 次の見回りでやり直す */ }); }
    function act(fn, args, isView) { return link.call(fn, args).then(function (v) { if (isView) take(v); else quiet(); return v; }); }

    function useLink(l) { if (link) link.close(); link = l; l.onChange(quiet); }
    function relink() { // つなぎ先が消えた・ゆずったとき: 探し直す
      if (closed) return Promise.resolve();
      if (relinking) return relinking;
      relinking = open().then(function () { relinking = null; quiet(); }, function () { relinking = null; });
      return relinking;
    }
    function open() {
      if (opt.server) { useLink(directLink(opt.server.hub || opt.server, who)); return Promise.resolve(); }
      var hub = findHub(room);
      if (hub) { useLink(directLink(hub, who)); return Promise.resolve(); }
      if (!HAS_WIN) return Promise.reject(mkErr({ status: 500, code: 'no_server', message: '模擬クラウドがありません' }));
      var r = remoteLink(room, who, cid, relink);
      return r.find(350).then(function (ok) {
        if (ok) { useLink(r); return; }
        r.close();
        if (!Server) throw mkErr({ status: 500, code: 'no_server', message: 'bingo-server.js を読み込んでください' });
        var st = null; try { st = window.localStorage; } catch (e) { st = null; }
        local = Server.create({ room: room, storage: st, fresh: q.fresh === '1' });
        local.onResign = function () { local = null; relink(); };
        var adm = { role: 'admin', store: store, uid: '' };
        // 1 画面だけで開いたときの下ごしらえ（住所で指定）: ?t=21:55（時計）・?bots=20（にせのお客さん）・?speed=30（早送り）
        if (q.t) local.safeCall(adm, 'clock', { setHM: q.t });
        if (q.bots) local.safeCall(adm, 'addBots', { store: store, n: Number(q.bots) });
        if (q.speed) local.safeCall(adm, 'clock', { speed: Number(q.speed) });
        useLink(directLink(local.hub, who));
      });
    }

    var C = {
      role: role, store: store, uid: uid, room: room, state: null, Core: Core,
      /* 知らせ: 'state'（見え方が変わるたび）・'announce'（発表が始まった）・'number'（数字が出た＝発表が終わった）・'reach'・'bingo'・'claimed'（受け取った）・'newday'
         返り値は「聞くのをやめる」関数 */
      on: function (ev, cb) { (hs[ev] = hs[ev] || []).push(cb); return function () { var i = (hs[ev] || []).indexOf(cb); if (i >= 0) hs[ev].splice(i, 1); }; },
      refresh: refresh,
      now: function () { return state ? state.now + (Date.now() - gotAt) : Date.now(); }, // 模擬クラウドの時計（早送り中は読み直しのたびに合う）
      call: function (fn, args) { return act(fn, args, false); },
      /* お客さん */
      enter: function (a) { a = a || {}; return act('enter', { code: a.code != null ? a.code : q.code, nick: a.nick }, true); },
      setNick: function (nick) { return act('setNick', { nick: nick }, true); },
      choose: function (design) { return act('choose', { design: design }, true); },
      receive: function () { return act('receive', {}, true); },
      demoCode: function () { return link.call('demoCode', {}).then(function (r) { return r.code; }); },
      /* スタッフ */
      give: function (a) { return act('give', a || {}, true); },
      /* 管理 */
      saveConfig: function (storeId, cfg) { return act('saveConfig', { store: storeId, cfg: cfg }, true); },
      drawNow: function (storeId) { return act('drawNow', { store: storeId }, true); },
      resetDay: function (storeId) { return act('resetDay', { store: storeId }, true); },
      stats: function () { return link.call('stats', {}); },
      addBots: function (storeId, n) { return act('addBots', { store: storeId, n: n }, false); },
      clock: function (a) { return act('clock', a, false); },
      /* テレビ: QR の住所（base は bingo/ の場所。無ければ今の住所から作る） */
      joinUrl: function (base) {
        if (base == null && HAS_WIN) base = String(window.location.href).replace(/[?#].*$/, '').replace(/[^/]*$/, '').replace(/(tv|phone|staff|admin|demo)\/$/, '');
        return Core.joinURL(base || '', store, state && state.code);
      },
      kind: function () { return link ? link.kind : ''; },
      close: function () { closed = true; if (poll) clearInterval(poll); if (link) link.close(); if (local) { local.stop(); local = null; } }
    };
    return open().then(function () {
      return refresh().then(function () {
        if (typeof setInterval === 'function' && opt.poll !== false) { poll = setInterval(quiet, link.kind === 'direct' ? 1000 : 2500); if (poll && poll.unref) poll.unref(); }
        return C;
      });
    });
  }

  return { connect: connect, params: params, ROLES: ROLES };
});
