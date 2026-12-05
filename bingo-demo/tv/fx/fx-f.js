/* 演出 F: 電飾ボード（1〜BingoCore.MAXN ＝ 99 の数字の板（10 列）の上を光が走る。まず段が決まり、次にその段の中を光が走ってだんだん遅くなり、1 つの数字で止まる）
   もう出た数字は色つきで沈めてあり、光はまだ出ていない数字だけを通る。絵は DOM だけ（光っているマスの印を付け替えるだけ）なので、いちばん軽い */
(function () {
  'use strict';
  BingoFX.register('F', { name: '電飾ボード', note: '数字の板の上を光が走って止まる', build: function (stage, ctx) {
    var U = ctx.U, inp = ctx.input, T = ctx.T, i, r, h = '<div class="ff-wrap"><div class="ff-rays"></div><div class="ff-board">';
    var PER = 10, NROW = Math.ceil(U.MAXN / PER), row = Math.floor((inp.n - 1) / PER), cand = [];
    for (r = 0; r < NROW; r++) {
      h += '<div class="ff-row" data-r="' + r + '">';
      for (i = 1; i <= PER; i++) { var n = r * PER + i; if (n > U.MAXN) { h += '<span class="c no"></span>'; continue; } var dn = inp.drawn.indexOf(n) >= 0 && n !== inp.n; h += '<span class="c' + (dn ? ' dn g' + U.groupOf(n) : '') + '" data-n="' + n + '">' + n + '</span>'; if (r === row && !dn) cand.push(n); }
      h += '</div>';
    }
    var root = U.el(h + '</div></div>'); stage.appendChild(root);
    var rows = [].slice.call(root.querySelectorAll('.ff-row')), cell = {}; [].forEach.call(root.querySelectorAll('.c[data-n]'), function (e) { cell[e.getAttribute('data-n')] = e; });
    // 段を決める
    var r0 = T * 0.04, r1 = T * 0.4, KR = 32, rowSeq = [], rowT = [];
    for (i = 0; i <= KR; i++) { rowSeq.push((((row - (KR - i)) % NROW) + NROW) % NROW); rowT.push(r0 + (r1 - r0) * Math.pow(i / KR, 1.7)); if (i > 0 && rowT[i] - rowT[i - 1] > 70) ctx.cue(rowT[i], 'tick', { pitch: 0.75 }); }
    ctx.cue(r1 + 40, 'stop'); ctx.cue(r1 + 200, 'chime'); ctx.hit(r1 + 40, 'boom', 0.7);
    // 数字を決める
    var c0 = T * 0.46, c1 = T - (ctx.tease ? Math.min(2300, T * 0.2) : Math.min(900, T * 0.1)), m = cand.length, ti = cand.indexOf(inp.n), KC = m > 1 ? Math.max(m * 3, 30) : 0, over = ctx.tease && m > 1 ? 1 : 0, cSeq = [], cT = [], last = 0;
    for (i = 0; i <= KC; i++) { cSeq.push(cand[(((ti - over - (KC - i)) % m) + m) % m]); cT.push(c0 + (c1 - c0) * Math.pow(i / Math.max(1, KC), 1.9)); if (i > 0 && cT[i] - last > 75) { last = cT[i]; ctx.cue(cT[i], 'tick', { pitch: 0.9 + 0.5 * i / KC }); } }
    var tFix = c1;
    if (over) { tFix = T - Math.min(850, T * 0.09); cSeq.push(inp.n); cT.push(tFix); ctx.cue(tFix, 'clack'); } // じらし: 1 つ手前で止まったと見せて、もう 1 つ進む
    ctx.cue(0, 'loop:spin', { rate: 1.2 }); ctx.cue(r1, 'loop:spin', { rate: 0.9 }); ctx.cue(c1 - 600, 'loop:off'); ctx.cue(tFix + 30, 'stop'); ctx.hit(tFix, 'boom', 0.9);
    ctx.cue(Math.max(c0, T - 2700), 'rise', { dur: Math.min(2.5, (T - c0) / 1000) });
    var curRow = -1, curN = 0, locked = false, fixed = false;
    return { frame: function (t) {
      var ri = -1, q; if (t >= r0) { for (q = KR; q >= 0; q--) if (t >= rowT[q]) { ri = rowSeq[q]; break; } }
      if (ri !== curRow) { if (curRow >= 0) rows[curRow].classList.remove('on'); curRow = ri; if (ri >= 0) rows[ri].classList.add('on'); }
      var lk = t >= r1 + 250; if (lk !== locked) { locked = lk; root.classList.toggle('locked', lk); }
      var n = 0; if (t >= c0) { n = cSeq[0]; for (q = cSeq.length - 1; q >= 0; q--) if (t >= cT[q]) { n = cSeq[q]; break; } }
      if (n !== curN) { if (curN) cell[curN].classList.remove('on'); curN = n; if (n) cell[n].classList.add('on'); }
      var fx = t >= tFix; if (fx !== fixed) { fixed = fx; if (cell[inp.n]) cell[inp.n].classList.toggle('fix', fx); }
    } };
  } });
})();
