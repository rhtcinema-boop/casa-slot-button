/* 演出 B: スロット（2 本のリール ＝ 十の位 → 一の位。左から順に止まる。数字は 1〜99 の 2 けた。1 けたの数字は十の位が 0）
   最後のリールはゆっくりすべって止まる。じらしの回（リーチが出る回など）は 1 つ行きすぎて止まり、逆回転して戻る。
   絵は DOM だけ（リールの帯を縦に動かす）。Fire TV でも軽い */
(function () {
  'use strict';
  BingoFX.register('B', { name: 'スロット', note: 'リールが回って左から順に止まる', build: function (stage, ctx) {
    var U = ctx.U, inp = ctx.input, T = ctx.T, HC = 300, WIN = 420;
    var D10 = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'], SY = [D10, D10], NR = 2, LAST = NR - 1;
    var target = [Math.floor(inp.n / 10), inp.n % 10];
    function strip(k) {
      var L = SY[k].length, h = '';
      for (var i = 0; i < L * 3; i++) { var s = SY[k][((2 * L - i) % L + L) % L]; h += '<div class="c"><b>' + s + '</b></div>'; }
      return '<div class="fb-win" data-k="' + k + '"><div class="fb-strip">' + h + '</div><i class="sh"></i></div>';
    }
    var bulbs = ''; for (var b = 0; b < 22; b++) bulbs += '<i></i>';
    var root = U.el('<div class="fb-wrap"><div class="fb-rays"></div><div class="fb-mc"><div class="fb-sign"><div class="bl">' + bulbs + '</div><em>casa <i>BINGO</i></em><div class="bl">' + bulbs + '</div></div>' +
      '<div class="fb-reels"><span class="ar l"></span>' + strip(0) + strip(1) + '<span class="ar r"></span></div><div class="fb-foot"><i></i><i></i><i></i></div></div>' +
      '<div class="fb-lever"><i class="rod"></i><i class="knob"></i></div></div>');
    stage.appendChild(root);
    var wins = root.querySelectorAll('.fb-win'), strips = root.querySelectorAll('.fb-strip'), lever = root.querySelector('.fb-lever');

    var t0 = Math.min(700, T * 0.08), ts = [Math.max(t0 + 1200, T * 0.46)], V0 = 11, tracks = [], stopAt = [];
    function plain(k, tStop) { // 回る → 止まる（少し行きすぎて戻る）
      var L = SY[k].length, dec = Math.min(900, (tStop - t0) * 0.5), tDec = tStop - dec, d = V0 * dec / 1000 / 3;
      var F = target[k] + L * Math.max(1, Math.round((V0 * (tDec - t0) / 1000 + d - target[k]) / L));
      stopAt[k] = tStop;
      return U.track([[t0, 0], [tDec, F - d], [tStop, F, U.out], [tStop + 90, F + 0.06, U.out], [tStop + 220, F, U.inOut]]);
    }
    tracks[0] = plain(0, ts[0]);
    (function () { // 最後のリール
      var L = 10, k = LAST, tEnd = T - (ctx.tease ? Math.min(2700, T * 0.3) : Math.min(600, T * 0.1)), tSlow = Math.max(ts[0] + 300, tEnd - Math.min(3800, T * 0.3)), dec = tEnd - tSlow, d = V0 * dec / 1000 / 3;
      var over = ctx.tease ? 1 : 0, F = target[k] + over + L * Math.max(1, Math.round((V0 * (tSlow - t0) / 1000 + d - target[k] - over) / L));
      if (!ctx.tease) { stopAt[k] = tEnd; tracks[k] = U.track([[t0, 0], [tSlow, F - d], [tEnd, F, U.out], [tEnd + 90, F + 0.05, U.out], [tEnd + 220, F, U.inOut]]); return; }
      var tRev0 = tEnd + Math.min(650, T * 0.06), tRev1 = T - Math.min(650, T * 0.08);
      stopAt[k] = tRev1;
      tracks[k] = U.track([[t0, 0], [tSlow, F - d], [tEnd, F, U.out], [tRev0, F, null], [tRev1, F - 1 - L, U.inOut], [tRev1 + 90, F - 1 - L - 0.05, U.out], [tRev1 + 200, F - 1 - L, U.inOut]]);
      ctx.cue(tEnd, 'stop'); ctx.hit(tEnd, 'punch', 0.05); ctx.hit(tRev0, 'flash', 0.5); ctx.hit(tRev0, 'rainbow', 0.8); ctx.cue(tRev0, 'whoosh'); ctx.cue(tRev0 + 60, 'rise', { dur: Math.max(0.4, (tRev1 - tRev0) / 1000 - 0.1) });
    })();
    ctx.cue(Math.max(0, t0 - 350), 'lever'); ctx.cue(t0, 'loop:spin', { rate: 1.3 });
    ctx.cue(stopAt[0], 'stop'); ctx.cue(stopAt[0] + 10, 'loop:spin', { rate: 0.8 }); ctx.hit(stopAt[0], 'boom', 0.7); ctx.hit(stopAt[LAST], 'boom', 0.9);
    ctx.cue(stopAt[LAST], 'stop'); ctx.cue(stopAt[LAST] - 30, 'loop:off');
    (function () { var prev = Math.round(tracks[LAST](stopAt[0])), pv = tracks[LAST](stopAt[0]); for (var t = stopAt[0]; t < stopAt[LAST] - 120; t += 8) { var p = tracks[LAST](t), sp = Math.abs(p - pv) / 0.008; pv = p; var r = Math.round(p); if (r !== prev) { prev = r; if (sp < 6.5) ctx.cue(t, 'tick', { pitch: 0.9 + 0.5 * (1 - sp / 6.5) }); } } })(); // ゆっくりの間は 1 こま通るたびにカチッ

    var on = [false, false], hot = false;
    return { frame: function (t) {
      for (var k = 0; k < NR; k++) {
        var L = SY[k].length, p = tracks[k](t), m = ((p % L) + L) % L;
        strips[k].style.transform = 'translate3d(0,' + ((WIN - HC) / 2 - 2 * L * HC + m * HC).toFixed(1) + 'px,0)';
        var st = t >= stopAt[k]; if (st !== on[k]) { on[k] = st; wins[k].classList.toggle('on', st); }
      }
      var lk = U.seg(t, Math.max(0, t0 - 400), t0) - U.seg(t, t0, t0 + 500); lever.style.transform = 'rotate(' + (lk * 38).toFixed(1) + 'deg)';
      var h = t >= stopAt[0]; if (h !== hot) { hot = h; root.classList.toggle('hot', h); }
    } };
  } });
})();
