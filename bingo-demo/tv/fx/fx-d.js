/* 演出 D: カードめくり（伏せ札を 5 枚配る → 4 枚が 1 枚ずつはじかれて 1 枚残る → 真ん中へ大きく出てくる → ゆっくりめくると数字。伏せ札から数字まで 1 本道）
   絵は DOM だけ（札 5 枚を動かす）。じらしの回は、めくりかけて一度戻す */
(function () {
  'use strict';
  BingoFX.register('D', { name: 'カードめくり', note: '伏せ札を配って 1 枚をめくる', build: function (stage, ctx) {
    var U = ctx.U, inp = ctx.input, T = ctx.T, rng = ctx.rng, CW = 200, CH = 284, N = 5, i;
    var slotX = function (s) { return 800 + (s - 2) * 252 - CW / 2; }, SY = 318, DX = 1330, DY = 96;
    var h = '<div class="fd-wrap"><div class="fd-rays"></div><div class="fd-felt"><i class="arc"></i></div><div class="fd-deck"><i></i><i></i><i></i></div><i class="fd-sel"></i>';
    for (i = 0; i < N; i++) h += '<div class="fd-card" data-i="' + i + '"><div class="in"><div class="bk"><i></i></div>' + (i === 0 ? '<div class="ft g' + inp.group + '"><span class="cn tl">' + inp.n + '</span><b>' + inp.n + '</b><span class="cn br">' + inp.n + '</span></div>' : '<div class="ft"></div>') + '</div></div>';
    var root = U.el(h + '</div>'); stage.appendChild(root);
    var cards = [].slice.call(root.querySelectorAll('.fd-card')), inner = cards.map(function (c) { return c.querySelector('.in'); }), sel = root.querySelector('.fd-sel');

    // 時刻
    var tDeal0 = T * 0.02, dealGap = T * 0.022, dealDur = Math.max(200, T * 0.03), tOut0 = T * 0.2, outGap = T * 0.065, tClr1 = tOut0 + outGap * 4, tCen1 = tClr1 + T * 0.1, tFlip1 = T - Math.min(330, T * 0.04), tFlip0 = tFlip1 - Math.min(1100, T * 0.13);
    var start = [0, 1, 2, 3, 4], heroSlot = Math.floor(rng() * N), outOrder = [], tOut = {}; start[0] = heroSlot; start[heroSlot] = 0; // 札 0 が選ばれる札
    for (i = 1; i < N; i++) outOrder.push(i); for (i = outOrder.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)), tmp = outOrder[i]; outOrder[i] = outOrder[j]; outOrder[j] = tmp; }
    outOrder.forEach(function (c, k) { tOut[c] = tOut0 + k * outGap; ctx.cue(tOut[c], 'whoosh'); ctx.cue(tOut[c] + 40, 'clack', { vol: 0.6 + k * 0.12 }); ctx.hit(tOut[c], 'shake', 5 + k * 2); });
    for (i = 0; i < N; i++) ctx.cue(tDeal0 + i * dealGap, 'deal');
    ctx.hit(tClr1 + 20, 'punch', 0.05); ctx.cue(tClr1, 'chime'); ctx.hit(tCen1, 'boom', 0.6); ctx.cue(tFlip0, 'flip');

    function posOf(ci, t) { // 札 ci の場所 → [x, y, 回転, 重なりの順, 濃さ]
      var k = U.out(U.seg(t, tDeal0 + ci * dealGap, tDeal0 + ci * dealGap + dealDur));
      return [U.lerp(DX, slotX(start[ci]), k), U.lerp(DY, SY, k), (1 - k) * 200, 2, k > 0 ? 1 : 0];
    }
    var selAt = -2;
    return { frame: function (t) {
      for (var c = 0; c < N; c++) {
        var p = posOf(c, t), sc = 1, op = p[4], ry = 0, rx = 0;
        if (c !== 0 && t > tOut[c]) { var kc = U.out(U.seg(t, tOut[c], tOut[c] + 380)), dir = start[c] < start[0] ? -1 : 1; p[0] += dir * kc * 1100; p[1] -= Math.sin(kc * Math.PI) * 160; p[2] = dir * kc * 420; op = 1 - U.seg(kc, 0.75, 1); }
        if (c === 0 && t > tClr1) {
          var k2 = U.inOut(U.seg(t, tClr1, tCen1)); p[0] = U.lerp(p[0], 800 - CW / 2, k2); p[1] = U.lerp(p[1], 330, k2); sc = 1 + 1.15 * k2; p[3] = 9;
          var kp = U.seg(t, tCen1, tFlip0); // めくる前: 札を傾けてのぞく
          rx = Math.sin(kp * Math.PI * 3) * 9 * (kp > 0 && kp < 1 ? 1 : 0); ry = ctx.tease ? Math.sin(U.seg(kp, 0.45, 0.95) * Math.PI) * 62 : Math.sin(U.seg(kp, 0.5, 0.95) * Math.PI) * 24;
          var kf = U.seg(t, tFlip0, tFlip1); if (kf > 0) { ry = 180 * U.inOut(kf); sc += Math.sin(kf * Math.PI) * 0.12; }
        }
        cards[c].style.transform = 'translate3d(' + p[0].toFixed(1) + 'px,' + p[1].toFixed(1) + 'px,0) rotate(' + p[2].toFixed(1) + 'deg) scale(' + sc.toFixed(3) + ')';
        cards[c].style.zIndex = p[3]; cards[c].style.opacity = op.toFixed(2);
        inner[c].style.transform = 'rotateX(' + rx.toFixed(1) + 'deg) rotateY(' + ry.toFixed(1) + 'deg)';
      }
      var si = t >= tClr1 - outGap * 0.4 && t < tClr1 + 250 ? heroSlot : -1; // 残った 1 枚に金の枠
      if (si !== selAt) { selAt = si; if (si < 0) sel.style.opacity = '0'; else { sel.style.opacity = '1'; sel.style.transform = 'translate3d(' + (slotX(si) - 14) + 'px,' + (SY - 14) + 'px,0)'; } }
    } };
  } });
})();
