/* 演出 C: ルーレット（円盤が回り、白い玉が逆向きに走って数字のポケットに入る → カメラが寄る）
   円盤の絵は最初に 1 回だけ描いて、あとは回すだけ（Fire TV でも軽い）。ポケットは数字の数だけ（1〜BingoCore.MAXN ＝ 99 個）、色は数字の 5 色。細いので、玉が入ったポケットにはくっきりした数字の札を重ねる。
   玉は入る前にポケットを何個か跳ねる（じらしの回は多め）。円盤は選ばれたポケットが真上に来て止まる（数字が正しい向きで読める） */
(function () {
  'use strict';
  var ORDER = null;
  function order() { // ポケットの並び（毎回同じ。となりに同じ列が来にくい順）
    if (ORDER) return ORDER;
    var r = BingoFX.U.rng(20261206), cols = [[], [], [], [], []], out = [], i, c, NP = BingoFX.MAXN;
    for (i = 1; i <= NP; i++) cols[BingoFX.U.groupOf(i)].push(i);
    cols.forEach(function (a) { for (var k = a.length - 1; k > 0; k--) { var j = Math.floor(r() * (k + 1)), t = a[k]; a[k] = a[j]; a[j] = t; } });
    var seq = [0, 2, 4, 1, 3];
    for (i = 0; out.length < NP; i++) for (c = 0; c < 5; c++) if (cols[seq[c]][i] != null) out.push(cols[seq[c]][i]);
    ORDER = out; return out;
  }
  function drawWheel(cv, C) {
    var g = cv.getContext('2d'), c = C / 2, R = c * 0.985, ord = order(), NP = ord.length, PA = Math.PI * 2 / NP, i, a, gr;
    function ring(r1, r2, fill) { g.beginPath(); g.arc(c, c, r1, 0, 6.2832); g.arc(c, c, r2, 0, 6.2832, true); g.fillStyle = fill; g.fill('evenodd'); }
    gr = g.createLinearGradient(0, 0, C, C); gr.addColorStop(0, '#fff1c0'); gr.addColorStop(0.5, '#e6a92e'); gr.addColorStop(1, '#fff1c0'); ring(R, R * 0.95, gr);
    gr = g.createRadialGradient(c, c, R * 0.82, c, c, R * 0.95); gr.addColorStop(0, '#f3c98f'); gr.addColorStop(1, '#c98a45'); ring(R * 0.95, R * 0.82, gr);
    for (i = 0; i < NP; i++) {
      a = -Math.PI / 2 + i * PA; var col = BingoFX.U.groupOf(ord[i]);
      g.beginPath(); g.arc(c, c, R * 0.82, a - PA / 2, a + PA / 2); g.arc(c, c, R * 0.6, a + PA / 2, a - PA / 2, true); g.closePath(); g.fillStyle = BingoFX.COLORS[col]; g.fill();
      g.beginPath(); g.arc(c, c, R * 0.7, a - PA / 2, a + PA / 2); g.arc(c, c, R * 0.6, a + PA / 2, a - PA / 2, true); g.closePath(); g.fillStyle = BingoFX.COLORS_DK[col]; g.fill(); // 玉が入るくぼみ
    }
    g.strokeStyle = '#ffe9a8'; g.lineWidth = C * 0.0022;
    for (i = 0; i < NP; i++) { a = -Math.PI / 2 + (i + 0.5) * PA; g.beginPath(); g.moveTo(c + Math.cos(a) * R * 0.6, c + Math.sin(a) * R * 0.6); g.lineTo(c + Math.cos(a) * R * 0.82, c + Math.sin(a) * R * 0.82); g.stroke(); }
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '900 ' + Math.round(C * 0.0135) + 'px "Noto Sans JP","Hiragino Sans","Arial Black",sans-serif';
    for (i = 0; i < NP; i++) { g.save(); g.translate(c, c); g.rotate(i * PA); g.fillText(String(ord[i]), 0, -R * 0.762); g.restore(); }
    g.lineWidth = C * 0.004; g.strokeStyle = '#ffe9a8'; g.beginPath(); g.arc(c, c, R * 0.82, 0, 6.2832); g.stroke(); g.beginPath(); g.arc(c, c, R * 0.6, 0, 6.2832); g.stroke();
    gr = g.createRadialGradient(c, c, R * 0.1, c, c, R * 0.6); gr.addColorStop(0, '#fff6d8'); gr.addColorStop(0.55, '#ffd15a'); gr.addColorStop(1, '#e8a321'); g.beginPath(); g.arc(c, c, R * 0.596, 0, 6.2832); g.fillStyle = gr; g.fill();
    g.strokeStyle = 'rgba(160,100,10,.5)'; g.lineWidth = C * 0.006;
    for (i = 0; i < 8; i++) { a = i * Math.PI / 4; g.beginPath(); g.moveTo(c + Math.cos(a) * R * 0.2, c + Math.sin(a) * R * 0.2); g.lineTo(c + Math.cos(a) * R * 0.58, c + Math.sin(a) * R * 0.58); g.stroke(); }
    g.beginPath(); g.arc(c, c, R * 0.2, 0, 6.2832); g.fillStyle = '#d8283e'; g.fill(); g.lineWidth = C * 0.008; g.strokeStyle = '#fff1c0'; g.stroke();
    g.fillStyle = '#fff'; g.font = '900 ' + Math.round(C * 0.05) + 'px "Noto Sans JP","Hiragino Sans","Arial Black",sans-serif'; g.fillText('casa', c, c + C * 0.004);
  }
  BingoFX.register('C', { name: 'ルーレット', note: '大きく寄った円盤が回り、針の下の数字が止まる', build: function (stage, ctx) {
    /* 最初から円盤の上の方に大きく寄った絵（数字が読める）。真上の金の針の下を数字が流れ、「いま針の下の数字」を上の大きな窓にも出す。
       円盤がだんだん遅くなって止まり、白い玉が上から針の下のポケットに落ちて決まり。じらしの回は 1 つ手前で止まったと見せて、もう 1 つ進む */
    var U = ctx.U, inp = ctx.input, T = ctx.T, DW = 760, RW = DW / 2, C = ctx.quality === 'low' ? 1280 : 2048, ord = order(), NP = ord.length, PA = Math.PI * 2 / NP, TAU = Math.PI * 2;
    var idx = ord.indexOf(inp.n), phi = idx * PA;
    var root = U.el('<div class="fc-wrap"><div class="fc-rays"></div><div class="fc-cam"><div class="fc-wheel"><div class="fc-rot"><canvas width="' + C + '" height="' + C + '"></canvas><i class="fc-glow" style="transform:rotate(' + (phi * 180 / Math.PI).toFixed(3) + 'deg)"><b class="g' + inp.group + '"><em>' + inp.n + '</em></b></i></div><i class="fc-ball"></i></div></div>' +
      '<div class="fc-now"><b></b></div><i class="fc-ptr"></i></div>');
    stage.appendChild(root);
    drawWheel(root.querySelector('canvas'), C);
    var rot = root.querySelector('.fc-rot'), ball = root.querySelector('.fc-ball'), camEl = root.querySelector('.fc-cam'), glow = root.querySelector('.fc-glow'), nowEl = root.querySelector('.fc-now'), nowB = root.querySelector('.fc-now b');
    var tease = ctx.tease, Tw = T - (tease ? Math.min(2300, T * 0.24) : Math.min(1000, T * 0.12)), Wtot = TAU * Math.max(1.6, Math.min(2.6, T / 4500)), wEnd = TAU * 6 - phi, wStop = tease ? wEnd - PA : wEnd;
    var tN0 = T - Math.min(1250, T * 0.13), tN1 = tN0 + 220, tDrop = tease ? tN1 + 40 : Tw + 40, tLand = tDrop + 380;
    function wheelAt(t) { var w = wStop - Wtot * Math.pow(1 - U.seg(t, 0, Tw), 2.6); if (tease && t > tN0) w += PA * U.back(U.seg(t, tN0, tN1)); return w; }
    function under(w) { var j = Math.round((((-w) % TAU) + TAU) % TAU / PA) % NP; return ord[j]; }
    (function () { var pv = under(wheelAt(0)), last = -999; for (var t = 0; t <= tN1 + 10; t += 8) { var n = under(wheelAt(t)); if (n !== pv) { pv = n; if (t - last > 65) { last = t; ctx.cue(t, 'tick', { pitch: 0.8 + 0.6 * U.seg(t, 0, Tw) }); } } } })();
    ctx.cue(0, 'loop:spin', { rate: 1.6 }); ctx.cue(Tw * 0.5, 'loop:spin', { rate: 1.0 }); ctx.cue(Tw * 0.8, 'loop:off');
    if (tease) { ctx.cue(Tw, 'stop'); ctx.hit(Tw, 'punch', 0.05); ctx.hit(tN0, 'boom', 0.6); }
    ctx.cue(tLand, 'clack'); ctx.hit(tLand, 'boom', 0.9); ctx.cue(tLand + 60, 'chime');
    var SX = 380, PY = RW - 0.652 * RW, FY = RW - 0.74 * RW * 0.985, WX = 420, WY = 82, glowOn = false, shown = 0;
    return { frame: function (t) {
      var w = wheelAt(t), n = under(w);
      rot.style.transform = 'rotate(' + (w % TAU).toFixed(5) + 'rad)';
      if (n !== shown) { shown = n; nowB.textContent = n; nowEl.className = 'fc-now g' + U.groupOf(n); }
      var s = U.lerp(2.7, 3.5, U.inn(U.seg(t, 0, T))), fx = WX + SX, fy = WY + FY;
      camEl.style.transform = 'translate3d(' + (800 - fx * s).toFixed(1) + 'px,' + (560 - fy * s).toFixed(1) + 'px,0) scale(' + s.toFixed(4) + ')';
      var kd = U.seg(t, tDrop, tLand), by = t < tDrop ? -80 : U.lerp(-60, PY, kd * kd) - (t >= tLand ? Math.abs(Math.sin((t - tLand) / 90)) * 14 * Math.max(0, 1 - (t - tLand) / 400) : 0);
      ball.style.transform = 'translate3d(' + SX + 'px,' + by.toFixed(1) + 'px,0)';
      var on = t >= tLand; if (on !== glowOn) { glowOn = on; glow.classList.toggle('on', on); nowEl.classList.toggle('fix', on); }
    } };
  } });
})();
