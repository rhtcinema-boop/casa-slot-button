/* 演出 E: 金庫（ダイヤルが右・左・右に回ってランプが 3 つ点く → ハンドルが回る → 扉が開いて光とコインがあふれ、金の玉が手前に出てくる）
   絵は DOM だけ。じらしの回は、開く前に扉がゆれて金の光がもれる */
(function () {
  'use strict';
  BingoFX.register('E', { name: '金庫', note: 'ダイヤルが回って扉が開く', build: function (stage, ctx) {
    var U = ctx.U, T = ctx.T, rng = ctx.rng, i, NC = ctx.quality === 'low' ? 16 : 26;
    var coins = ''; for (i = 0; i < NC; i++) coins += '<i class="fe-coin"></i>';
    var marks = ''; for (i = 0; i < 10; i++) marks += '<em style="transform:rotate(' + i * 36 + 'deg)"><b>' + i * 10 + '</b></em>';
    var root = U.el('<div class="fe-wrap"><div class="fe-rays"></div><div class="fe-box"><div class="fe-cav"><i class="lt"></i></div>' +
      '<div class="fe-door"><div class="pl"><i class="rv a"></i><i class="rv b"></i><i class="rv c"></i><i class="rv d"></i><div class="fe-lamps"><i></i><i></i><i></i></div><div class="fe-dial"><div class="dk">' + marks + '</div><i class="pt"></i><i class="hb"></i></div><div class="fe-hand"><i></i><i></i><i></i><b></b></div></div></div>' +
      '<i class="fe-leak"></i></div><div class="fe-coins">' + coins + '</div><div class="fe-orb"><span>?</span></div></div>');
    stage.appendChild(root);
    var dial = root.querySelector('.fe-dial .dk'), hand = root.querySelector('.fe-hand'), door = root.querySelector('.fe-door'), lamps = root.querySelectorAll('.fe-lamps i'), cav = root.querySelector('.fe-cav .lt'), orb = root.querySelector('.fe-orb'), leak = root.querySelector('.fe-leak'), box = root.querySelector('.fe-box'), coinEls = root.querySelectorAll('.fe-coin');
    // 時刻
    var d0 = T * 0.04, d1 = T * 0.2, d2 = T * 0.36, d3 = T * 0.5, h0 = T * 0.53, h1 = T * 0.64, o0 = T * 0.66, o1 = T * 0.79, c0 = T * 0.72, b0 = T * 0.82, b1 = T - Math.min(350, T * 0.05);
    var A1 = 250 + rng() * 60, A2 = A1 - 300 - rng() * 60, A3 = A2 + 190 + rng() * 50, G = d1 - d0 > 1200 ? 0.82 : 0.9;
    var dialAt = U.track([[d0, 0], [d0 + (d1 - d0) * G, A1, U.inOut], [d1, A1], [d1 + (d2 - d1) * G, A2, U.inOut], [d2, A2], [d2 + (d3 - d2) * G, A3, U.inOut]]);
    var lampT = [d0 + (d1 - d0) * G, d1 + (d2 - d1) * G, d2 + (d3 - d2) * G];
    (function () { var pv = 0; for (var t = d0; t < lampT[2]; t += 12) { var a = Math.floor(dialAt(t) / 24); if (a !== pv) { pv = a; ctx.cue(t, 'tick', { pitch: 0.8 }); } } })();
    lampT.forEach(function (t, k) { ctx.hit(t, 'boom', 0.45 + k * 0.15); ctx.cue(t, 'stop'); ctx.cue(t + 120, 'coin', { pitch: 0.8 }); });
    ctx.cue(h0, 'lever'); ctx.cue(h0 + 30, 'loop:spin', { rate: 0.8 }); ctx.cue(h1, 'loop:off'); ctx.cue(h1 + 10, 'clack'); ctx.hit(h1, 'shake', 8); ctx.cue(o0, 'door'); ctx.hit(o0 + (o1 - o0) * 0.3, 'boom', 1); ctx.hit(o0 + (o1 - o0) * 0.3, 'rainbow', 0.5);
    for (i = 0; i < 7; i++) ctx.cue(c0 + i * (T - c0) / 9, 'coin', { pitch: 0.9 + (i % 3) * 0.12 });
    ctx.cue(Math.max(b0 - 300, T - 2700), 'rise', { dur: Math.min(2.5, (T - b0 + 300) / 1000) });
    var cs = []; for (i = 0; i < coinEls.length; i++) cs.push({ t: c0 + rng() * (T - c0) * 0.75, vx: (rng() * 2 - 1) * 620, vy: -(520 + rng() * 560), sp: (rng() * 2 - 1) * 900, sc: 0.7 + rng() * 0.6 });
    var lampOn = [false, false, false], shake = false;
    return { frame: function (t) {
      dial.style.transform = 'rotate(' + dialAt(t).toFixed(1) + 'deg)';
      for (var k = 0; k < 3; k++) { var on = t >= lampT[k]; if (on !== lampOn[k]) { lampOn[k] = on; lamps[k].classList.toggle('on', on); } }
      hand.style.transform = 'rotate(' + (U.inOut(U.seg(t, h0, h1)) * 540).toFixed(1) + 'deg)';
      var sh = ctx.tease && t > d3 && t < o0; if (sh !== shake) { shake = sh; box.classList.toggle('shake', sh); }
      leak.style.opacity = (ctx.tease ? U.seg(t, d3, o0) * 0.9 : U.seg(t, h1, o0) * 0.5) * (1 - U.seg(t, o0, o0 + 300));
      var ko = U.inOut(U.seg(t, o0, o1)); door.style.transform = 'rotateY(' + (-118 * ko).toFixed(1) + 'deg)';
      cav.style.opacity = U.seg(t, o0, o0 + (o1 - o0) * 0.5).toFixed(2); cav.style.transform = 'rotate(' + (t / 60 % 360).toFixed(1) + 'deg)';
      for (var c = 0; c < cs.length; c++) {
        var q = cs[c], dt = (t - q.t) / 1000, e = coinEls[c];
        if (dt < 0 || dt > 2.2) { if (e.__on !== 0) { e.__on = 0; e.style.opacity = '0'; } continue; }
        if (e.__on !== 1) { e.__on = 1; e.style.opacity = '1'; }
        e.style.transform = 'translate3d(' + (800 + q.vx * dt).toFixed(1) + 'px,' + (470 + q.vy * dt + 900 * dt * dt).toFixed(1) + 'px,0) rotate(' + (q.sp * dt).toFixed(0) + 'deg) scale(' + q.sc.toFixed(2) + ')';
      }
      var kb = U.seg(t, b0, b1), ke = U.inOut(kb);
      orb.style.opacity = U.seg(t, b0, b0 + (b1 - b0) * 0.2).toFixed(2);
      orb.style.transform = 'translate3d(' + (800 - 150) + 'px,' + (U.lerp(470, 440, ke) - 150 - Math.sin(kb * Math.PI) * 40).toFixed(1) + 'px,0) scale(' + U.lerp(0.25, 1.9, ke).toFixed(3) + ') rotate(' + (Math.sin(kb * 9) * 6 * (1 - kb)).toFixed(1) + 'deg)';
    } };
  } });
})();
