/* casa BINGO テレビの音（2026-12-06・テレビの係）: window.BingoSound
   効果音だけ。全部 WebAudio の合成（声・音のファイルは無い）。こもった柔らかい音にするため、全部の音を低い音だけ通す部品（ローパス）に通す。
   ?mute=1 の時は音の部品を作らない（記録だけ残す）。試験は必ず ?mute=1。
   音が出なくなる道をふさぐ: 2 秒ごとに見張り、止まっていれば動かし直す・時計が進まなければ作り直す（競馬・競艇の tv-sound-guard と同じ考え）。
   使い方: BingoSound.init({ mute }) → BingoSound.cue('reveal') / BingoSound.loop('spin', { rate: 1 }) / BingoSound.loop(null)
   記録: BingoSound.log（鳴らした音の名前と時刻）・BingoSound.health（見張りの様子） */
(function () {
  'use strict';
  var AC = window.AudioContext || window.webkitAudioContext;
  var ctx = null, master = null, lp = null, muted = false, inited = false, noiseBuf = null, vol = 1;
  var log = [], health = { state: 'none', ct: 0, made: 0, resumed: 0, remade: 0, stall: 0, lastErr: '' };
  var want = null, cur = null, guard = 0, lastCt = -1;

  var counts = {};
  function note(name, extra) { counts[name] = (counts[name] || 0) + 1; log.push({ name: name, at: Date.now(), st: ctx ? ctx.state : (muted ? 'mute' : 'none'), x: extra || null }); if (log.length > 400) log.splice(0, 100); } // 記録は新しい 400 件まで。回数は counts に全部残る
  // 音の通り道を組む: 全部の音 → 音量 → 低い音だけ通す部品（こもった柔らかい音）→ 音の山をならす部品 → 出口
  function wire(c, v) {
    master = c.createGain(); master.gain.value = 0.72 * v;
    lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2900; lp.Q.value = 0.5;
    var cp = c.createDynamicsCompressor(); cp.threshold.value = -16; cp.ratio.value = 4;
    master.connect(lp); lp.connect(cp); cp.connect(c.destination);
    var len = Math.floor(c.sampleRate * 1.5), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0), x = 0;
    for (var i = 0; i < len; i++) { x = x * 0.86 + (Math.random() * 2 - 1) * 0.14; d[i] = x * 3; } // 角を落とした雑音
    noiseBuf = b;
  }
  function make() {
    if (muted || !AC) return null;
    try {
      ctx = new AC(); health.made++; wire(ctx, vol); cur = null; lastCt = -1;
      if (ctx.state !== 'running' && ctx.resume) ctx.resume().then(null, function () { /* 見張りがやり直す */ });
    } catch (e) { health.lastErr = String(e && e.message || e); ctx = null; }
    return ctx;
  }
  function remake() { health.remade++; try { if (ctx && ctx.state !== 'closed') ctx.close(); } catch (e) { /* なし */ } ctx = null; make(); if (want) startLoop(want.name, want.a); }
  function kick() { if (muted) return; if (!ctx) { make(); return; } if (ctx.state === 'closed') { remake(); return; } if (ctx.state !== 'running' && ctx.resume) { health.resumed++; ctx.resume().then(null, function () { /* 次の見回りで */ }); } }
  function watch() {
    if (muted) { health.state = 'mute'; return; }
    if (!ctx) { make(); health.state = ctx ? ctx.state : 'none'; return; }
    health.state = ctx.state; health.ct = ctx.currentTime;
    if (ctx.state !== 'running') { kick(); return; }
    if (ctx.currentTime === lastCt) { // 動いていると言うのに時計が進まない → 作り直す
      health.stall++;
      if (health.stall >= 4) { health.stall = 0; remake(); }
    } else health.stall = 0;
    lastCt = ctx.currentTime;
  }
  function ready() { if (muted) return false; if (!ctx) make(); if (!ctx) return false; if (ctx.state !== 'running') { kick(); return ctx.state === 'running'; } return true; }

  // 1 音（osc）: 柔らかい立ち上がりと余韻
  function tone(f, t0, dur, vol, type, f2) {
    var o = ctx.createOscillator(), g = ctx.createGain(); o.type = type || 'triangle';
    o.frequency.setValueAtTime(f, t0); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.03, dur * 0.3)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function noise(t0, dur, vol, freq, q, type) {
    var s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = noiseBuf; s.loop = true;
    f.type = type || 'bandpass'; f.frequency.value = freq || 800; f.Q.value = q || 1;
    g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.02, dur * 0.3)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t0, Math.random()); s.stop(t0 + dur + 0.05);
  }
  var N = { C4: 261.6, D4: 293.7, E4: 329.6, F4: 349.2, G4: 392, A4: 440, B4: 493.9, C5: 523.3, D5: 587.3, E5: 659.3, F5: 698.5, G5: 784, A5: 880, C6: 1046.5, E6: 1318.5, G3: 196, C3: 130.8, G2: 98 };
  function chord(fs, t0, dur, vol) { fs.forEach(function (f) { tone(f, t0, dur, vol, 'triangle'); tone(f * 2, t0, dur * 0.7, vol * 0.25, 'sine'); }); }

  var CUES = {
    tick: function (t, a) { var p = (a && a.pitch) || 1; tone(620 * p, t, 0.07, 0.22, 'sine', 420 * p); noise(t, 0.04, 0.12, 1800, 2); },
    clack: function (t, a) { var v = (a && a.vol) || 1; noise(t, 0.06, 0.3 * v, 1300, 3); tone(240, t, 0.08, 0.2 * v, 'sine', 150); },
    stop: function (t) { tone(170, t, 0.22, 0.5, 'sine', 80); noise(t, 0.09, 0.3, 500, 1.2); tone(520, t + 0.02, 0.18, 0.12, 'triangle'); },
    lever: function (t) { noise(t, 0.25, 0.25, 420, 1.5); tone(140, t + 0.18, 0.2, 0.35, 'sine', 90); },
    whoosh: function (t) { var s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = noiseBuf; s.loop = true; f.type = 'bandpass'; f.Q.value = 1.2; f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(1500, t + 0.35); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.3, t + 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55); s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + 0.6); },
    flip: function (t) { noise(t, 0.12, 0.22, 2000, 0.8); tone(700, t + 0.05, 0.08, 0.1, 'sine', 500); },
    deal: function (t) { noise(t, 0.09, 0.2, 1500, 0.9); },
    coin: function (t, a) { var p = (a && a.pitch) || 1; tone(1318 * p, t, 0.3, 0.14, 'sine'); tone(1976 * p, t + 0.01, 0.22, 0.08, 'sine'); },
    chime: function (t) { [N.E5, N.G5, N.C6].forEach(function (f, i) { tone(f, t + i * 0.09, 0.5, 0.2, 'sine'); }); },
    door: function (t) { tone(90, t, 0.9, 0.5, 'sine', 55); noise(t, 0.8, 0.22, 240, 0.8); tone(60, t + 0.75, 0.4, 0.5, 'sine', 40); },
    // だんだん上がる（じらし）。a.dur 秒
    rise: function (t, a) {
      var d = (a && a.dur) || 2.5, n = Math.max(6, Math.round(d * 11));
      for (var i = 0; i < n; i++) { var k = i / n, tt = t + d * (1 - Math.pow(1 - k, 1.35)) * 0.999; noise(tt, 0.06, 0.1 + 0.2 * k, 500 + 900 * k, 1.5); tone(110 + 110 * k, tt, 0.07, 0.12 + 0.12 * k, 'sine'); }
      var o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'triangle'; o.frequency.setValueAtTime(196, t); o.frequency.exponentialRampToValueAtTime(587, t + d); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.14, t + d * 0.9); g.gain.linearRampToValueAtTime(0.0001, t + d); o.connect(g); g.connect(master); o.start(t); o.stop(t + d + 0.05);
    },
    // ドン（腹にくる低い音＋はじける音）
    boom: function (t, a) { var v = Math.min(1.3, (a && a.vol) || 1); tone(150, t, 0.55, 0.85 * v, 'sine', 38); tone(75, t, 0.7, 0.6 * v, 'sine', 30); noise(t, 0.22, 0.5 * v, 420, 0.6); noise(t, 0.5, 0.22 * v, 1600, 0.5); },
    // きらきら
    sparkle: function (t) { for (var i = 0; i < 10; i++) tone([N.C6, N.E6, N.G5 * 2, N.C6 * 2, N.E6 * 2][i % 5], t + i * 0.045, 0.28, 0.1, 'sine'); },
    // じらしの回の知らせ（上がる 2 音のくり返し）
    alarm: function (t) { for (var i = 0; i < 6; i++) { tone(i % 2 ? 880 : 660, t + i * 0.14, 0.13, 0.22, 'square'); tone(i % 2 ? 1760 : 1320, t + i * 0.14, 0.1, 0.06, 'sine'); } },
    // 最後の山場: 速く上がっていく音（太鼓の連打＋上がる音）。a.dur 秒・a.hot で一段激しく
    riseFast: function (t, a) {
      var d = Math.max(0.3, (a && a.dur) || 1.4), hot = a && a.hot, n = Math.round(d * (hot ? 22 : 16)), i;
      for (i = 0; i < n; i++) { var k = i / n, tt = t + d * (1 - Math.pow(1 - k, 1.5)); noise(tt, 0.05, 0.14 + 0.3 * k, 600 + 1500 * k, 1.4); tone(90 + 200 * k, tt, 0.06, 0.16 + 0.2 * k, 'sine'); }
      [1, 1.5, 2].forEach(function (m, j) { var o = ctx.createOscillator(), g = ctx.createGain(); o.type = j ? 'triangle' : 'sawtooth'; o.frequency.setValueAtTime(140 * m, t); o.frequency.exponentialRampToValueAtTime((hot ? 1250 : 880) * m, t + d); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(j ? 0.1 : 0.13, t + d * 0.92); g.gain.linearRampToValueAtTime(0.0001, t + d); o.connect(g); g.connect(master); o.start(t); o.stop(t + d + 0.05); });
    },
    // 数字が出た: ドン＋短いファンファーレ＋きらきら
    reveal: function (t) {
      CUES.boom(t, { vol: 1.2 }); CUES.sparkle(t + 0.35);
      [[N.C5, 0], [N.E5, 0.1], [N.G5, 0.2]].forEach(function (x) { tone(x[0], t + x[1], 0.22, 0.26, 'triangle'); });
      chord([N.C5, N.E5, N.G5, N.C6], t + 0.32, 1.3, 0.2);
    },
    // リーチが出た回: ファンファーレ＋きらきら
    revealHot: function (t) { CUES.reveal(t); [N.C6, N.E6, N.G5 * 2, N.E6, N.C6 * 2].forEach(function (f, i) { tone(f, t + 0.7 + i * 0.08, 0.35, 0.1, 'sine'); }); },
    // ビンゴ: 長いファンファーレ
    bingo: function (t) {
      tone(N.C3, t, 0.8, 0.5, 'sine', 65); noise(t, 0.4, 0.3, 600, 0.7);
      var m = [[N.G4, 0, 0.16], [N.C5, 0.16, 0.16], [N.E5, 0.32, 0.16], [N.G5, 0.48, 0.36], [N.E5, 0.86, 0.16], [N.G5, 1.02, 0.6]];
      m.forEach(function (x) { tone(x[0], t + x[1], x[2] + 0.12, 0.28, 'triangle'); tone(x[0] / 2, t + x[1], x[2] + 0.12, 0.16, 'sine'); });
      chord([N.C5, N.E5, N.G5, N.C6], t + 1.66, 2.2, 0.22); tone(N.C3, t + 1.66, 1.6, 0.4, 'sine');
      for (var i = 0; i < 22; i++) tone([N.C6, N.E6, N.G5 * 2, N.C6 * 2][i % 4], t + 1.7 + i * 0.09, 0.3, 0.07, 'sine');
      for (var j = 0; j < 3; j++) chord([N.C5, N.E5, N.G5], t + 4.0 + j * 0.42, 0.34, 0.16);
      chord([N.C5, N.E5, N.G5, N.C6], t + 5.3, 2.4, 0.2);
    }
  };

  /* 鳴り続ける音（回る音）: 名前 spin（リール・円盤）・rattle（玉がガラガラ）・roll（玉が転がる）。a.rate で速さ */
  function startLoop(name, a, force) {
    stopLoop();
    if (!name || (!force && !ready())) return;
    try {
      var t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), l = ctx.createOscillator(), lg = ctx.createGain(), rate = (a && a.rate) || 1;
      s.buffer = noiseBuf; s.loop = true; f.type = 'bandpass';
      var P = { spin: [520, 0.9, 0.2, 9], rattle: [900, 0.7, 0.2, 13], roll: [300, 1.2, 0.22, 6] }[name] || [520, 0.9, 0.2, 9];
      f.frequency.value = P[0]; f.Q.value = P[1]; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(P[2], t + 0.3);
      l.type = name === 'rattle' ? 'square' : 'sine'; l.frequency.value = P[3] * rate; lg.gain.value = P[2] * 0.7; l.connect(lg); lg.connect(g.gain);
      s.connect(f); f.connect(g); g.connect(master); s.start(t); l.start(t);
      cur = { name: name, s: s, l: l, g: g, base: P[3] };
    } catch (e) { health.lastErr = String(e && e.message || e); cur = null; }
  }
  function stopLoop() {
    if (!cur) return; var c = cur; cur = null;
    try { var t = ctx.currentTime; c.g.gain.cancelScheduledValues(t); c.g.gain.setValueAtTime(Math.max(0.0001, c.g.gain.value), t); c.g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25); c.s.stop(t + 0.3); c.l.stop(t + 0.3); } catch (e) { /* なし */ }
  }

  var S = {
    log: log, counts: counts, health: health,
    init: function (o) {
      o = o || {}; muted = !!o.mute; if (o.vol != null && isFinite(o.vol)) vol = Math.max(0, Math.min(1, Number(o.vol))); if (inited) return S; inited = true;
      if (!muted) { make(); ['pointerdown', 'keydown', 'touchstart', 'visibilitychange', 'focus', 'pageshow'].forEach(function (ev) { window.addEventListener(ev, kick, true); }); } // 止まった音は、触った時・画面が戻った時にも動かし直す
      guard = setInterval(watch, 2000); watch();
      return S;
    },
    isMuted: function () { return muted; },
    names: function () { return Object.keys(CUES); },
    cue: function (name, a) {
      note(name, a && a.dur ? { dur: a.dur } : null);
      if (!CUES[name] || !ready()) return false;
      try { CUES[name](ctx.currentTime + 0.02, a); } catch (e) { health.lastErr = String(e && e.message || e); return false; }
      return true;
    },
    loop: function (name, a) {
      if ((want && want.name) === (name || null) && cur) { if (cur && a && a.rate) { try { cur.l.frequency.setTargetAtTime(cur.base * a.rate, ctx.currentTime, 0.1); } catch (e) { /* なし */ } } return; }
      if (!name && !want) return;
      note(name ? 'loop:' + name : 'loop:off'); want = name ? { name: name, a: a || null } : null; startLoop(name, a);
    },
    stopAll: function () { want = null; stopLoop(); },
    ctx: function () { return ctx; },
    /* 試験用: 音を鳴らさずに、その効果音を計算だけして大きさを測る（OfflineAudioContext。スピーカーには出ない）。name は効果音の名前か 'loop:spin' など */
    renderTest: function (name, sec, a) {
      var O = window.OfflineAudioContext || window.webkitOfflineAudioContext; if (!O) return Promise.resolve({ name: name, err: 'offline なし' });
      var keep = [ctx, master, lp, noiseBuf, cur, muted], oc = new O(1, Math.round(44100 * (sec || 2)), 44100), err = '';
      try { ctx = oc; muted = false; wire(oc, 1); cur = null; if (name.indexOf('loop:') === 0) { startLoop(name.slice(5), a, true); cur = null; } else CUES[name](0.02, a); } catch (e) { err = String(e && e.message || e); }
      ctx = keep[0]; master = keep[1]; lp = keep[2]; noiseBuf = keep[3]; cur = keep[4]; muted = keep[5];
      if (err) return Promise.resolve({ name: name, err: err });
      return oc.startRendering().then(function (buf) { var d = buf.getChannelData(0), pk = 0, sq = 0, hi = 0, pv = 0; for (var i = 0; i < d.length; i++) { var x = Math.abs(d[i]); if (x > pk) pk = x; sq += x * x; hi += (d[i] - pv) * (d[i] - pv); pv = d[i]; }
        return { name: name, peak: Math.round(pk * 1000) / 1000, rms: Math.round(Math.sqrt(sq / d.length) * 1000) / 1000, sharp: Math.round(Math.sqrt(hi / Math.max(sq, 1e-9)) * 100) / 100 }; }); // sharp ＝ 高い音の割合の目安（小さいほどこもった音）
    }
  };
  window.BingoSound = S;
})();
