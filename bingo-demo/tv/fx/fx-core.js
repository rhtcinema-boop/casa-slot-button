/* casa BINGO 数字の発表の演出・土台（2026-12-06・テレビの係）: window.BingoFX
   演出は差し替えできる部品。どれも同じ入力・同じ終わり方（最後は数字を画面いっぱいに → 穴が開いた人数・リーチの人数）。
   使い方:
     var h = BingoFX.play(host, 'A', input, opt);   // host は 1600×900 の枠
     h.stop();
   input: { seq, n（1〜BingoCore.MAXN）, opened, reach, reachAdd, reachNew: [ニックネーム], players, heat: 'normal'|'reach'|'bingo', drawn: [もう出た数字] }
   opt:   { dur: 発表の長さ ms（初期 11000。演出は渡された長さに合わせて縮む・伸びる）（始まり → 数字を出すまで）, elapsed: もう過ぎた ms, remain: fn → 数字を出すまでの残り ms（模擬クラウドの時計。あれば時々合わせる）,
            fin: 数字を出したあと見せる ms（初期 4500）, sound: BingoSound（無ければ無音）, onReveal: fn, onEnd: fn, freezeAt: この ms の絵で止める（撮影用）, quality: 'low' で軽く }
   演出の足し方（fx-a.js など）:
     BingoFX.register('A', { name: '抽選機', build: function (stage, ctx) { …; return { frame: function (t) { … }, dispose: function () { … } }; } });
     ctx: { input, T（数字を出す時刻 ms）, rng()（毎回同じ並びの乱数）, cue(時刻 ms, 音の名前, 中身), U（道具）, tease（true ＝ じらしを足す）, quality }
     frame(t) は「時刻 t の絵」を描く（途中から開いたテレビは途中の時刻から呼ぶ）。数字そのものは T の少し前まで見せない。
   Fire TV の古い WebView でも動く書き方（?. ?? async を使わない） */
(function () {
  'use strict';
  // 数字の範囲は計算の部品（BingoCore.MAXN）から読む。無いページ（部品だけで開いた時）は 99
  var Core = window.BingoCore || null, MAXN = (Core && Core.MAXN) || 99;
  // 数字の色（5 色。玉・一覧・カードで同じ色を使う）。どの色かは BingoCore.groupOf(n)（0〜4。数字の小さい順に 5 つに分けた組）
  var COLORS = ['#2b7bf3', '#e23a4e', '#8b4fe0', '#16a35a', '#f58a1f'];
  var COLORS_DK = ['#1450b8', '#a81b30', '#5c2bb0', '#0b7440', '#c2600a'];
  var AUTO = 'X'; // 設定の字がこれ（か、登録の無い字）の時は「毎回ちがう演出」
  var U = {
    clamp: function (v, a, b) { return v < a ? a : v > b ? b : v; },
    lerp: function (a, b, k) { return a + (b - a) * k; },
    // 0〜1 に直す（t が a→b の間でどこか）
    seg: function (t, a, b) { return b <= a ? (t >= b ? 1 : 0) : U.clamp((t - a) / (b - a), 0, 1); },
    inOut: function (k) { return k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; },
    out: function (k) { return 1 - Math.pow(1 - k, 3); },
    out5: function (k) { return 1 - Math.pow(1 - k, 5); },
    inn: function (k) { return k * k * k; },
    back: function (k) { var c = 1.70158; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2); },
    groupOf: function (n) { return Core && Core.groupOf ? Core.groupOf(n) : Math.max(0, Math.min(4, Math.floor((n - 1) / Math.ceil(MAXN / 5)))); },
    esc: function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); },
    el: function (html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; },
    rng: function (seed) { var a = (seed >>> 0) || 1; return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; },
    // 折れ線の動き: keys = [[時刻, 値, つなぎ方], …]（つなぎ方はその区間の終わり側に書く）
    track: function (keys) {
      return function (t) {
        if (t <= keys[0][0]) return keys[0][1];
        for (var i = 1; i < keys.length; i++) { if (t <= keys[i][0]) { var a = keys[i - 1], b = keys[i], k = U.seg(t, a[0], b[0]), e = b[2]; return a[1] + (b[1] - a[1]) * (e ? e(k) : k); } }
        return keys[keys.length - 1][1];
      };
    },
    MAXN: MAXN, COLORS: COLORS, COLORS_DK: COLORS_DK
  };

  var defs = {}, order = [];
  function register(id, def) { id = String(id).toUpperCase(); if (!defs[id]) order.push(id); defs[id] = def; def.id = id; }
  function list() { return order.slice().sort().map(function (id) { return { id: id, name: defs[id].name, note: defs[id].note || '' }; }); }
  function has(id) { return !!defs[String(id || '').toUpperCase()]; }
  function pick(id) { id = String(id || '').toUpperCase(); if (defs[id]) return id; var l = order.slice().sort(); return l[0] || null; }
  /* どの演出で出すかを決める: 設定が登録のある字（A〜F）ならそれに固定。'X'（か登録の無い字）なら「毎回ちがう演出」
     毎回ちがう演出: 登録してある演出をひと回り（6 回）で全部 1 回ずつ。並びは回ごと・日ごと・店ごとに変わる。直前と同じ物は続けない（回の変わり目も）。
     何個目の数字か（seq）と合言葉（日付＋店）だけで決まるので、同じ店のテレビが何台あっても・途中で開き直しても同じ演出になる */
  function roundOf(k, key) {
    var ids = order.slice().sort(), h = 2166136261, s = String(key) + '#' + k, i;
    for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    var r = U.rng(h >>> 0);
    for (i = ids.length - 1; i > 0; i--) { var j = Math.floor(r() * (i + 1)), t = ids[i]; ids[i] = ids[j]; ids[j] = t; }
    return ids;
  }
  function choose(setting, seq, key) {
    var id = String(setting || '').toUpperCase(), n = order.length; if (defs[id]) return id; if (!n) return null;
    var i = Math.max(0, (seq | 0) - 1), k = Math.floor(i / n), cur = roundOf(k, key);
    if (k > 0 && n > 2) { var prev = roundOf(k - 1, key); if (cur[0] === prev[n - 1]) { var t = cur[0]; cur[0] = cur[1]; cur[1] = t; } } // 回の頭が前の回の最後と同じなら入れ替える（最後の 1 つは入れ替えで変わらないので、前の回だけ見ればよい）
    return cur[i % n];
  }

  // 玉（2D。最後の大写し・一覧で使う）
  function ballHtml(n, cls) { return '<div class="bfx-ball g' + U.groupOf(n) + (cls ? ' ' + cls : '') + '"><span class="in"><b>' + n + '</b></span></div>'; }

  function finHtml(inp) {
    var nicks = (inp.reachNew || []).slice(0, 2), more = Math.max(0, (inp.reachAdd || 0) - nicks.length), nw = '';
    if (inp.reachAdd > 0) {
      nw = '<div class="fin-new"><em>リーチ！</em>' + nicks.map(function (x) { return '<span class="nk">' + U.esc(x) + '<small>さん</small></span>'; }).join('') + (more > 0 ? '<span class="mo">' + (nicks.length ? 'ほか ' : '') + more + ' 人</span>' : '') + '</div>';
    }
    var cf = '', sh = '', i; for (i = 0; i < 40; i++) cf += '<i class="cf" style="--a:' + (i * 9 + (i % 3) * 4) + 'deg;--d:' + (520 + (i * 53) % 420) + 'px;--w:' + (14 + (i * 7) % 16) + 'px;animation-delay:' + ((i % 5) * 0.03).toFixed(2) + 's"></i>';
    for (i = 0; i < 10; i++) sh += '<i class="sd" style="--a:' + (i * 36 + 8) + 'deg"></i>';
    return '<div class="fx-fin" hidden><div class="fin-rays"></div><div class="fin-ring"></div><div class="fin-bits">' + sh + cf + '</div><div class="fin-flash"></div><div class="fin-pos">' + ballHtml(inp.n, 'fin-ball') + '</div>' +
      '<div class="fin-side"><div class="st op"><small>穴が開いた</small><p><b>' + (inp.opened | 0) + '</b><i>人</i></p></div><div class="st rc' + (inp.reachAdd > 0 ? ' hot' : '') + '"><small>リーチ</small><p><b>' + (inp.reach | 0) + '</b><i>人</i></p></div>' + nw + '</div></div>';
  }

  function play(host, id, input, opt) {
    opt = opt || {};
    var inp = {}, k; for (k in input) inp[k] = input[k];
    inp.n = Math.max(1, Math.min(MAXN, Math.round(Number(inp.n) || 1))); inp.group = U.groupOf(inp.n); inp.seq = inp.seq | 0; inp.drawn = inp.drawn || []; inp.heat = inp.heat || 'normal';
    var T = Math.max(3000, Number(opt.dur) || 11000), FIN = opt.fin != null ? opt.fin : 4500, snd = opt.sound || null;
    var useId = pick(id), def = defs[useId], cues = [], stopped = false, revealed = false, ended = false, raf = 0, timer = 0, lastT = -1, inst = null;
    var root = U.el('<div class="fx fx-' + useId + '" data-fx="' + useId + '"><div class="fx-stage"></div><div class="fx-ov"><i class="ov-rain"></i><i class="ov-lines"></i><i class="ov-dark"></i><i class="ov-flash"></i></div><div class="fx-hd"><span class="hp"><i></i>数字の発表</span>' + (inp.seq ? '<span class="hn"><b>' + inp.seq + '</b>個目</span>' : '') + '<span class="hl">casa <i>BINGO</i></span></div>' + finHtml(inp) + '</div>');
    host.appendChild(root);
    var stage = root.querySelector('.fx-stage'), fin = root.querySelector('.fx-fin'), ovF = root.querySelector('.ov-flash'), ovL = root.querySelector('.ov-lines'), ovD = root.querySelector('.ov-dark'), ovR = root.querySelector('.ov-rain');
    var ctx = { input: inp, T: T, U: U, rng: U.rng(inp.seq * 7919 + inp.n * 104729 + 17), quality: opt.quality || '', tease: inp.heat !== 'normal', // じらし: リーチが出る回とビンゴが出る回は同じ見せ方（数字を出す前に「ビンゴ」とは見せない）
      cue: function (at, name, a) { if (name === 'rise') return; cues.push({ t: at, name: name, a: a || null, done: false }); }, // 上がっていく音は、最後の山場で土台がまとめて鳴らす
      /* 画面の強い動き（どの演出でも同じ部品）: hit(時刻, 種類, 強さ)。種類: 'flash' 白く飛ぶ・'shake' ゆれ・'punch' ぐっと寄る・'rainbow' 虹色の光・'boom' ＝ flash＋shake＋punch＋ドンの音 */
      hit: function (at, kind, amp) { if (kind === 'boom') { hits.push({ t: at, k: 'flash', a: 0.75 * (amp || 1) }, { t: at, k: 'shake', a: 14 * (amp || 1) }, { t: at, k: 'punch', a: 0.07 * (amp || 1) }); cues.push({ t: at, name: 'boom', a: { vol: amp || 1 }, done: false }); } else hits.push({ t: at, k: kind, a: amp == null ? (kind === 'shake' ? 10 : kind === 'punch' ? 0.05 : 0.6) : amp }); } };
    var hits = [], HD = { flash: 260, shake: 420, punch: 380, rainbow: 900 };
    function build(d) { stage.innerHTML = ''; cues.length = 0; return d.build(stage, ctx); }
    try { inst = build(def); } catch (e) {
      // 作れなかった演出（3D が使えないテレビなど）は、軽い演出に替える
      if (typeof console !== 'undefined') console.error('bingo fx ' + useId, e);
      var alt = defs.B && useId !== 'B' ? 'B' : order.filter(function (x) { return x !== useId; })[0];
      if (alt) { root.className = 'fx fx-' + alt; root.setAttribute('data-fx', alt); root.setAttribute('data-fallback', useId); useId = alt; def = defs[alt]; ctx.rng = U.rng(inp.seq * 7919 + inp.n * 104729 + 17); inst = build(def); }
    }
    // 最後の山場（どの演出も同じ）: 集中線が出て、ぐっと寄りながらゆれる → 一瞬画面が消える → 白く飛んで数字。じらしの回（リーチ・ビンゴが出る回）は虹色の光とゆれを足して一段激しく
    var C0 = T - Math.min(1500, T * 0.2), hot = inp.heat !== 'normal';
    cues.push({ t: C0, name: 'riseFast', a: { dur: (T - C0) / 1000 - 0.05, hot: hot }, done: false });
    if (hot) cues.push({ t: Math.max(0, T - Math.min(3200, T * 0.35)), name: 'alarm', a: null, done: false });
    cues.sort(function (a, b) { return a.t - b.t; });
    function overlay(t) {
      var fl = 0, sk = 0, pu = 0, rb = 0, i, k;
      for (i = 0; i < hits.length; i++) { var h0 = hits[i], d = t - h0.t; if (d < 0 || d > HD[h0.k]) continue; k = 1 - d / HD[h0.k]; if (h0.k === 'flash') fl = Math.max(fl, h0.a * k); else if (h0.k === 'shake') sk = Math.max(sk, h0.a * k); else if (h0.k === 'punch') pu = Math.max(pu, h0.a * k * k); else rb = Math.max(rb, 0.6 * h0.a * Math.sin(Math.PI * (1 - k))); }
      var c = U.seg(t, C0, T - 180), z = 1 + pu + 0.12 * c * c;
      sk = Math.max(sk, (hot ? 9 : 4) * c);
      if (hot) rb = Math.max(rb, 0.3 * U.seg(t, T - Math.min(3200, T * 0.35), C0) * (0.6 + 0.4 * Math.sin(t / 55)) + 0.08 * c);
      stage.style.transform = (sk > 0.2 || z > 1.001) ? 'translate3d(' + (Math.sin(t * 0.091) * sk).toFixed(1) + 'px,' + (Math.cos(t * 0.127) * sk).toFixed(1) + 'px,0) scale(' + z.toFixed(4) + ')' : '';
      ovF.style.opacity = fl.toFixed(2); ovL.style.opacity = (c * 0.5).toFixed(2); // 集中線は数字が読める濃さまで ovR.style.opacity = rb.toFixed(2); ovD.style.opacity = U.seg(t, T - 170, T - 50).toFixed(2);
    }

    var perf0 = performance.now(), base = Math.max(0, Number(opt.elapsed) || 0), syncAt = perf0;
    if (opt.remain) { var r0 = Number(opt.remain()); if (isFinite(r0)) base = T - r0; }
    function tNow() {
      var p = performance.now(), t = base + (p - perf0);
      if (opt.remain && p - syncAt > 1000) { syncAt = p; var r = Number(opt.remain()); if (isFinite(r)) { var want = T - r; if (Math.abs(want - t) > 400) { base += want - t; t = want; } } } // 時計のずれが大きい時だけ合わせる（毎コマ合わせると絵がふるえる）
      return t;
    }
    function fire(t) {
      var jump = lastT < 0 || t - lastT > 1500; // 途中から開いた・大きく飛んだ時は、過ぎた音を鳴らさない
      var lastLoop = null;
      for (var i = 0; i < cues.length; i++) {
        var c = cues[i]; if (c.done || c.t > t) continue; c.done = true;
        var isLoop = c.name.indexOf('loop:') === 0;
        if (isLoop && jump) { lastLoop = c; continue; } // 鳴り続ける音は、途中から開いた時も最後の指示だけ生かす
        if (!snd || jump || (!isLoop && t - c.t > 400)) continue;
        try { if (isLoop) snd.loop(c.name === 'loop:off' ? null : c.name.slice(5), c.a); else snd.cue(c.name, c.a); } catch (e) { /* 音が出なくても絵は続ける */ }
      }
      if (lastLoop && snd) { try { snd.loop(lastLoop.name === 'loop:off' ? null : lastLoop.name.slice(5), lastLoop.a); } catch (e) { /* なし */ } }
    }
    function reveal() {
      if (revealed) return; revealed = true;
      try { if (inst && inst.frame) inst.frame(T, T); } catch (e) { /* 続ける */ }
      stage.style.transform = ''; ovF.style.opacity = ovL.style.opacity = ovR.style.opacity = ovD.style.opacity = '0';
      root.classList.add('is-fin'); if (hot) root.classList.add('is-hot'); fin.hidden = false;
      if (snd) { try { snd.loop(null); snd.cue(inp.reachAdd > 0 ? 'revealHot' : 'reveal'); } catch (e) { /* なし */ } }
      if (opt.onReveal) { try { opt.onReveal(inp); } catch (e) { if (typeof console !== 'undefined') console.error(e); } }
    }
    function end() { if (ended) return; ended = true; if (opt.onEnd) { try { opt.onEnd(inp); } catch (e) { if (typeof console !== 'undefined') console.error(e); } } }
    function step() {
      if (stopped) return;
      var t = tNow();
      if (t < T) { try { if (inst && inst.frame) inst.frame(t, T); overlay(t); } catch (e) { if (!step.err) { step.err = 1; if (typeof console !== 'undefined') console.error('bingo fx frame', e); } } fire(t); lastT = t; h.frames++; }
      else { reveal(); if (inst && inst.after) { try { inst.after(t - T); } catch (e) { /* なし */ } } if (t >= T + FIN) { end(); return; } }
    }
    function loop() { raf = 0; step(); if (!stopped && !ended) raf = requestAnimationFrame(loop); }
    var h = { id: useId, root: root, T: T, frames: 0, t: tNow, revealed: function () { return revealed; },
      stop: function () { if (stopped) return; stopped = true; if (raf) cancelAnimationFrame(raf); if (timer) clearInterval(timer); try { if (inst && inst.dispose) inst.dispose(); } catch (e) { /* なし */ } if (snd) { try { snd.loop(null); } catch (e) { /* なし */ } } if (root.parentNode) root.parentNode.removeChild(root); } };
    if (opt.freezeAt != null) { // 撮影用: その時刻の絵で止める
      var ft = Number(opt.freezeAt);
      if (ft >= T) { reveal(); root.classList.add('fx-still'); } else { try { inst.frame(ft, T); overlay(ft); } catch (e) { if (typeof console !== 'undefined') console.error('bingo fx frame', e); h.error = String(e && e.message || e); } }
      return h;
    }
    raf = requestAnimationFrame(loop);
    timer = setInterval(function () { if (!raf || document.hidden) step(); }, 250); // 画面が隠れて絵の更新が止まっても、数字を出す時刻と終わりは守る
    return h;
  }

  window.BingoFX = { register: register, list: list, has: has, pick: pick, choose: choose, AUTO: AUTO, AUTO_NAME: '毎回ちがう演出', play: play, ballHtml: ballHtml, U: U, MAXN: MAXN, COLORS: COLORS, COLORS_DK: COLORS_DK };
})();
