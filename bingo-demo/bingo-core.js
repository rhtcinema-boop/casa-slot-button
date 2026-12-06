/* casa BINGO の計算（画面なし・通信なし。node とブラウザの両方で動く）: window.BingoCore
   仕様は bingo/ref/SPEC.md、ほかの係との約束は bingo/ref/CONTRACT.md。
   - カード: 3×3・9 マス全部が数字（真ん中のフリーは無い）・数字は 1〜MAXN から 9 個（列ごとの帯は無い）。cells は 9 個（左上から横に）。1 列は 縦 3・横 3・ななめ 2 の 8 本（2026-12-06 朝オーナー決定。前は 5×5・1〜75）
   - 1 店 1 日 1 人だけビンゴ。数字の選び方（pickNext。出す瞬間にだけ呼ぶ）:
       ① 誰もビンゴにならない数字の中から、穴が開く人数が最大の物（同じなら リーチが増える人数 → でたらめ）
       ②' 設定 bingoSpread（初期 true）: 時間帯の中の各回で「残りの回数ぶんの 1」の確率でだけ②をする（最後の回は必ず）。しない回は①
       ② ビンゴを出す時間帯に入ったら（まだ出ていない日）、ちょうど 1 人だけがビンゴになる数字があればそれを出す（なれる人の中からでたらめに 1 人 → その人の数字からでたらめに 1 つ）
          時間帯の中でリーチの人が 1 人もいないときだけ、①の順を「リーチが増える人数 → 穴が開く人数」にする（SPEC）
       ③ その日ビンゴが出たあとは①だけ
       ④ 誰もビンゴにならない数字が尽きたら、ビンゴの回を前倒しして 1 人だけビンゴにする。それも無い（または出たあと）なら、その日は数字を止める
       ⑤ 参加者 0 人の回はでたらめ
   - 営業日は朝 5 時区切り（日本時間）。時刻は 25 時表記（"05:00"〜"28:59"）
   Fire TV の古い WebView でも動く書き方（?. ?? async を使わない） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BingoCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  /* build(P): 試験・数字の範囲を決める計算用に、大きさと範囲を変えた計算を作れる（画面と模擬クラウドは初期の物だけを使う）
     P: { size: 3, maxN: 数字の範囲の上, banded: 列ごとに数字の帯を分けるか, free: 真ん中を最初から開けるか } */
  function build(P) {
  P = P || {};
  var SIZE = P.size || 3, CELLS = SIZE * SIZE, HAS_FREE = !!P.free && SIZE % 2 === 1, FREE = HAS_FREE ? (CELLS - 1) / 2 : -1, MAXN = P.maxN || DEFAULT_MAXN, BANDED = !!P.banded, PER_COL = BANDED ? Math.floor(MAXN / SIZE) : MAXN;
  var COLS = []; // 列の見出し（B I N G O のような物）は無い
  var DESIGNS = ['a', 'b', 'c'];
  var FX = ['X', 'A', 'B', 'C', 'D', 'E', 'F']; // X ＝ 毎回ちがう演出（テレビが回ごとに A〜F から選ぶ。tv/fx/fx-core.js の BingoFX.AUTO） // 発表の演出（中身はテレビの係の tv/fx/fx-*.js。名前はそこの定義と同じ）
  var FX_NAMES = { X: '毎回ちがう演出', A: '抽選機', B: 'スロット', C: 'ルーレット', D: 'カードめくり', E: '金庫', F: '電飾ボード' };
  var DAY_START_HOUR = 5, JST = 9 * 3600000, DAY = 86400000;
  var NICK_MAX = 8;
  var DEF = { on: false, start: '19:00', end: '28:00', everyMin: 15, bingoFrom: '22:00', bingoTo: '24:00', fx: 'X', fxSet: 'ABCDEF', prize: '', prizeChip: 0, announceSec: 11, bingoSpread: true }; // 2026-12-06 オーナー決定: 演出は約 15 秒（発表 11 秒＋数字の大写し 4.5 秒）・毎回ちがう演出（X）

  function err(status, code, message) { var e = new Error(message || code); e.status = status; e.code = code; return e; }

  /* ---------- 乱数（crypto。0 以上 1 未満） ---------- */
  var nodeCrypto = null;
  try { if (typeof module === 'object' && module.exports && typeof require === 'function') nodeCrypto = require('crypto'); } catch (e) { nodeCrypto = null; }
  function cryptoRand() {
    try {
      var c = (typeof self !== 'undefined' && self.crypto) || (typeof window !== 'undefined' && window.crypto) || null;
      if (c && c.getRandomValues) { var a = new Uint32Array(1); c.getRandomValues(a); return a[0] / 4294967296; }
      if (nodeCrypto) return nodeCrypto.randomBytes(4).readUInt32BE(0) / 4294967296;
    } catch (e) { /* 下へ */ }
    return Math.random();
  }
  // 試験用: 種から同じ並びを作る乱数（本番・デモでは使わない）
  function seeded(seed) { var s = (seed >>> 0) || 1; return function () { s += 0x6D2B79F5; var t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function randInt(rand, n) { return Math.min(n - 1, Math.floor(rand() * n)); }
  function pickOne(rand, list) { return list[randInt(rand, list.length)]; }
  function newId(rand, len) { var a = 'abcdefghijklmnopqrstuvwxyz0123456789', s = ''; for (var i = 0; i < (len || 10); i++) s += a[randInt(rand || cryptoRand, a.length)]; return s; }

  /* ---------- 列（そろうと 1 列: 横 5・縦 5・ななめ 2） ---------- */
  var LINES = (function () {
    var L = [], r, c, a;
    for (r = 0; r < SIZE; r++) { a = []; for (c = 0; c < SIZE; c++) a.push(r * SIZE + c); L.push(a); }
    for (c = 0; c < SIZE; c++) { a = []; for (r = 0; r < SIZE; r++) a.push(r * SIZE + c); L.push(a); }
    a = []; for (r = 0; r < SIZE; r++) a.push(r * SIZE + r); L.push(a);
    a = []; for (r = 0; r < SIZE; r++) a.push(r * SIZE + (SIZE - 1 - r)); L.push(a);
    return L;
  })();
  var LINE_MASKS = LINES.map(function (l) { var m = 0; l.forEach(function (i) { m |= 1 << i; }); return m; });
  var FREE_MASK = HAS_FREE ? 1 << FREE : 0;
  function colOf(n) { return ''; } // 列の見出しは無い（前の形のために残す。いつも空）
  // 色分け用の組（列の見出しの代わり。玉・数字の色を 5 色で塗り分けたい画面用）: 1〜20 → 0、21〜40 → 1、…、81〜99 → 4
  function groupOf(n) { return Math.max(0, Math.min(4, Math.floor((n - 1) / Math.ceil(MAXN / 5)))); }
  function bandOf(c) { return BANDED ? [c * PER_COL + 1, c === SIZE - 1 ? MAXN : (c + 1) * PER_COL] : [1, MAXN]; } // 列 c に入る数字の範囲
  function validNumber(n) { return typeof n === 'number' && n >= 1 && n <= MAXN && Math.floor(n) === n; }

  /* ---------- カード ---------- */
  function drawnSet(drawn) { var s = {}; (drawn || []).forEach(function (n) { s[n] = true; }); return s; }
  // 穴の印（25 ビット。真ん中はいつも 1）
  function maskOf(cells, drawn) {
    var s = Array.isArray(drawn) ? drawnSet(drawn) : (drawn || {}), m = FREE_MASK;
    for (var i = 0; i < CELLS; i++) if (i !== FREE && s[cells[i]]) m |= 1 << i;
    return m;
  }
  function bingoLinesOfMask(m) { var out = []; for (var i = 0; i < LINE_MASKS.length; i++) if ((m & LINE_MASKS[i]) === LINE_MASKS[i]) out.push(i); return out; }
  function isBingoMask(m) { for (var i = 0; i < LINE_MASKS.length; i++) if ((m & LINE_MASKS[i]) === LINE_MASKS[i]) return true; return false; }
  // あと 1 つでそろう列: [{ line, cell, n }]
  function reachOfMask(cells, m) {
    var out = [];
    for (var i = 0; i < LINE_MASKS.length; i++) {
      var miss = LINE_MASKS[i] & ~m;
      if (miss && (miss & (miss - 1)) === 0) { var cell = 31 - Math.clz32(miss); out.push({ line: i, cell: cell, n: cells[cell] }); }
    }
    return out;
  }
  function popcount(m) { var c = 0; while (m) { m &= m - 1; c++; } return c; }
  function poolOf(c) { var b = bandOf(c), pool = []; for (var k = b[0]; k <= b[1]; k++) pool.push(k); return pool; }
  function makeCard(rand, design) {
    var cells = [], c, r, j, pool;
    if (!BANDED) { pool = poolOf(0); for (j = 0; j < CELLS; j++) { r = randInt(rand, pool.length); cells[j] = pool[r]; pool.splice(r, 1); } }
    else for (c = 0; c < SIZE; c++) { pool = poolOf(c); for (r = 0; r < SIZE; r++) { j = randInt(rand, pool.length); cells[r * SIZE + c] = pool[j]; pool.splice(j, 1); } }
    if (HAS_FREE) cells[FREE] = 0;
    return { design: design || DESIGNS[0], cells: cells };
  }
  // もう出た数字が多いとき用: まだ出ていない数字を先に選んで作る（混ぜて、出ていない物から置く）
  function makeCardAvoiding(rand, design, set) {
    var cells = [], groups = BANDED ? SIZE : 1, per = BANDED ? SIZE : CELLS;
    for (var c = 0; c < groups; c++) {
      var fresh = [], old = [];
      poolOf(c).forEach(function (n) { (set[n] ? old : fresh).push(n); });
      var take = []; while (take.length < per && fresh.length) { var j = randInt(rand, fresh.length); take.push(fresh[j]); fresh.splice(j, 1); }
      while (take.length < per) { var j2 = randInt(rand, old.length); take.push(old[j2]); old.splice(j2, 1); }
      for (var r = per - 1; r > 0; r--) { var x = randInt(rand, r + 1), t = take[r]; take[r] = take[x]; take[x] = t; }
      for (var r2 = 0; r2 < per; r2++) cells[BANDED ? r2 * SIZE + c : r2] = take[r2];
    }
    if (HAS_FREE) cells[FREE] = 0;
    return { design: design, cells: cells };
  }
  /* 選べる 3 枚（デザイン a・b・c。数字の並びは 3 枚とも違う）。
     drawn（もう出た数字）を渡すと、最初からビンゴになっているカードは作らない（途中参加でいきなりビンゴにしない）。作れないときは null（＝その日の受付を終える） */
  function makeCards(rand, drawn) {
    rand = rand || cryptoRand;
    var set = drawnSet(drawn), out = [], seen = {};
    for (var d = 0; d < DESIGNS.length; d++) {
      var card = null;
      for (var t = 0; t < 400 && !card; t++) {
        var c = t < 200 ? makeCard(rand, DESIGNS[d]) : makeCardAvoiding(rand, DESIGNS[d], set);
        if (isBingoMask(maskOf(c.cells, set)) || seen[c.cells.join(',')]) continue;
        card = c;
      }
      if (!card) return null;
      seen[card.cells.join(',')] = true; out.push(card);
    }
    return out;
  }
  function validCard(cells) {
    if (!Array.isArray(cells) || cells.length !== CELLS) return false;
    var seen = {};
    for (var i = 0; i < CELLS; i++) {
      if (i === FREE) { if (cells[i] !== 0) return false; continue; }
      var n = cells[i], b = bandOf(i % SIZE);
      if (!validNumber(n) || n < b[0] || n > b[1] || seen[n]) return false;
      seen[n] = true;
    }
    return true;
  }
  /* 画面用: 1 枚のカードのいまの様子。drawn は「発表が終わった数字」だけを渡す
     → { open: [9 個の true/false], holes: 開いた数, lines: そろった列の番号, bingo, reach: あと 1 つの列 [{ line, cell, n }], reachCells: [セルの番号] } */
  function cardState(cells, drawn) {
    var m = maskOf(cells, drawn), open = [], rs = reachOfMask(cells, m), lines = bingoLinesOfMask(m), rc = {};
    for (var i = 0; i < CELLS; i++) open.push(!!(m & (1 << i)));
    rs.forEach(function (r) { rc[r.cell] = true; });
    return { open: open, holes: popcount(m), lines: lines, bingo: lines.length > 0, reach: lines.length ? [] : rs, reachCells: lines.length ? [] : Object.keys(rc).map(Number) };
  }

  /* ---------- 次の数字（進行役だけが、出す瞬間に呼ぶ） ----------
     cards: [{ id, cells }]（その店・その日にカードを選んだ人の全部）
     drawn: もう出た数字（発表中の物も入れる）
     opt: { inWindow: ビンゴを出す時間帯か, bingoDone: その日もうビンゴが出たか, spread: 散らすか（設定 bingoSpread）, windowLeft: この回を入れて時間帯の終わりまでに残っている回の数, rand }
     → { n, kind: 'normal' | 'bingo' | 'random' | 'stop', opened: 穴が開く人数, reachAdd: 新しくリーチになる人数, reach: 出したあとのリーチの人数, winner: ビンゴの人の id（kind==='bingo' のときだけ）, early: 前倒しのビンゴか, safeLeft: 誰もビンゴにならない数字の残り }
     kind==='stop' のとき n は 0（その日はここで止める） */
  function pickNext(cards, drawn, opt) {
    opt = opt || {};
    var rand = opt.rand || cryptoRand, set = drawnSet(drawn), left = [], n, i;
    for (n = 1; n <= MAXN; n++) if (!set[n]) left.push(n);
    cards = cards || [];
    if (!left.length) return { n: 0, kind: 'stop', opened: 0, reachAdd: 0, reach: 0, winner: null, early: false, safeLeft: 0 };
    // いまの様子
    var st = cards.map(function (c) {
      var m = maskOf(c.cells, set), pos = {};
      for (var k = 0; k < CELLS; k++) if (k !== FREE) pos[c.cells[k]] = k;
      var done = isBingoMask(m);
      return { id: c.id, cells: c.cells, m: m, pos: pos, done: done, reach: !done && reachOfMask(c.cells, m).length > 0 };
    });
    var reachNow = 0; st.forEach(function (s) { if (s.reach) reachNow++; });
    if (!cards.length) { n = pickOne(rand, left); return { n: n, kind: 'random', opened: 0, reachAdd: 0, reach: 0, winner: null, early: false, safeLeft: left.length }; }
    // 数字ごと: 穴が開く人数・新しくビンゴになる人・新しくリーチになる人数
    var info = left.map(function (num) {
      var opened = 0, newBingo = [], reachAdd = 0, reachAfter = 0;
      for (var j = 0; j < st.length; j++) {
        var s = st[j], p = s.pos[num];
        if (p == null) { if (s.reach) reachAfter++; continue; }
        opened++;
        if (s.done) continue;
        var m2 = s.m | (1 << p);
        if (isBingoMask(m2)) { newBingo.push(s.id); continue; }
        var r2 = reachOfMask(s.cells, m2).length > 0;
        if (r2) { reachAfter++; if (!s.reach) reachAdd++; }
      }
      return { n: num, opened: opened, newBingo: newBingo, reachAdd: reachAdd, reachAfter: reachAfter };
    });
    var safe = info.filter(function (x) { return x.newBingo.length === 0; });
    var solo = info.filter(function (x) { return x.newBingo.length === 1; });
    function bingoPick(early) {
      var by = {}, ids = [];
      solo.forEach(function (x) { var w = x.newBingo[0]; if (!by[w]) { by[w] = []; ids.push(w); } by[w].push(x); });
      var w = pickOne(rand, ids), x = pickOne(rand, by[w]);
      return { n: x.n, kind: 'bingo', opened: x.opened, reachAdd: x.reachAdd, reach: x.reachAfter, winner: w, early: !!early, safeLeft: safe.length };
    }
    /* 散らす（opt.spread）: 時間帯の中の各回で「残りの回数ぶんの 1」の確率でだけ出す（その回にくじを引く。前もって決めない）。
       時間帯の最後の回（windowLeft が 1 以下）・時間帯のあとは必ず出そうとする */
    var held = false;
    if (!opt.bingoDone && opt.inWindow && solo.length) {
      var left = Math.floor(Number(opt.windowLeft) || 0);
      if (opt.spread === true && left > 1 && safe.length && rand() >= 1 / left) held = true;
      else return bingoPick(false);
    }
    if (!safe.length) {
      if (!opt.bingoDone && solo.length) return bingoPick(!opt.inWindow);
      return { n: 0, kind: 'stop', opened: 0, reachAdd: 0, reach: reachNow, winner: null, early: false, safeLeft: 0 };
    }
    var reachFirst = !opt.bingoDone && opt.inWindow && reachNow === 0;
    var best = [], bk = null;
    safe.forEach(function (x) {
      var k1 = reachFirst ? x.reachAdd : x.opened, k2 = reachFirst ? x.opened : x.reachAdd;
      if (!bk || k1 > bk[0] || (k1 === bk[0] && k2 > bk[1])) { bk = [k1, k2]; best = [x]; } else if (k1 === bk[0] && k2 === bk[1]) best.push(x);
    });
    var c = pickOne(rand, best);
    return { n: c.n, kind: 'normal', opened: c.opened, reachAdd: c.reachAdd, reach: c.reachAfter, winner: null, early: false, safeLeft: safe.length, reachFirst: reachFirst, held: held };
  }

  /* ---------- 営業日と時刻（日本時間・朝 5 時区切り・25 時表記） ---------- */
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function dateStr(ms) { var d = new Date(ms + JST); return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()); }
  function bizDate(ms) { return dateStr(ms - DAY_START_HOUR * 3600000); } // "2026-12-06"
  function dayStart(day) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day)); if (!m) throw err(400, 'bad_day', '日付の形が違います'); return Date.UTC(+m[1], +m[2] - 1, +m[3]) - JST; } // その日の 0:00（日本時間）
  function dayEnd(day) { return dayStart(day) + DAY + DAY_START_HOUR * 3600000; } // 次の朝 5 時（その営業日の終わり・受け取りの期限）
  // "HH:MM" → その日の 0:00 からの分（05:00〜28:59）。違う形は null
  function parseHM(s) { var m = /^(\d{1,2}):(\d{2})$/.exec(String(s == null ? '' : s).trim()); if (!m) return null; var h = +m[1], mi = +m[2]; if (mi > 59 || h < DAY_START_HOUR || h > 28) return null; return h * 60 + mi; }
  function fmtHM(min) { return p2(Math.floor(min / 60)) + ':' + p2(min % 60); }
  function atOf(day, hm) { var m = typeof hm === 'number' ? hm : parseHM(hm); return dayStart(day) + m * 60000; }
  // 時刻 ms → 営業日の中の "HH:MM"（深夜は 24:00〜28:59）
  function fmtBizTime(ms) { var day = bizDate(ms); return fmtHM(Math.floor((ms - dayStart(day)) / 60000)); }

  /* ---------- 設定（店ごと） ---------- */
  function commas(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  // お客さん・テレビ・スタッフに見せる賞品の字（リングチップの数が決まっていれば「名前 数」。名前が空なら「リングチップ」）
  function prizeLabel(cfg) { cfg = cfg || {}; var name = cfg.prize || ''; return cfg.prizeChip > 0 ? (name || 'リングチップ') + ' ' + commas(cfg.prizeChip) : name; }
  // その回の演出の字: 1 つに固定ならその字。毎回ちがう演出（X）で、残す演出が全部ならテレビに任せる（X）。絞ってあれば、前の回と違う物をでたらめに 1 つ
  function fxFor(cfg, prev, rand) {
    if (cfg.fx !== 'X') return cfg.fx;
    var set = String(cfg.fxSet || '').split('').filter(function (k) { return k !== 'X' && FX.indexOf(k) >= 0; });
    if (!set.length || set.length >= FX.length - 1) return 'X';
    var c = set.length > 1 ? set.filter(function (k) { return k !== prev; }) : set;
    return pickOne(rand || cryptoRand, c);
  }
  function configOf(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var o = {}, k; for (k in DEF) o[k] = DEF[k];
    o.on = raw.on === true || raw.on === 1 || raw.on === 'on';
    o.bingoSpread = !(raw.bingoSpread === false || raw.bingoSpread === 0 || raw.bingoSpread === 'off'); // ビンゴを出す回を時間帯の中で散らす（初期 true）
    ['start', 'end', 'bingoFrom', 'bingoTo'].forEach(function (key) { var m = parseHM(raw[key]); if (m != null) o[key] = fmtHM(m); });
    var ev = Math.round(Number(raw.everyMin)); if (ev >= 1 && ev <= 120) o.everyMin = ev;
    var an = Math.round(Number(raw.announceSec)); if (an >= 5 && an <= 40) o.announceSec = an;
    if (typeof raw.fx === 'string' && /^[A-Z]$/.test(raw.fx)) o.fx = raw.fx;
    if (raw.prize != null) o.prize = cleanText(raw.prize, 30);
    // 毎回ちがう演出（X）で使う演出（A〜F のうち残す物。2026-12-06 オーナー「気に入った物だけ残す」）。1 つも無ければ全部
    if (typeof raw.fxSet === 'string') { var fs = FX.filter(function (k) { return k !== 'X' && raw.fxSet.indexOf(k) >= 0; }).join(''); if (fs) o.fxSet = fs; }
    // 賞品のリングチップの数（1 日の当たりの上限。1 店 1 日 1 人なので、この数がその日の上限。0 ＝ 決めていない）。2026-12-06 オーナー「リングチップだから一日の当たる上限とか設定で決めれるように」
    var pc = Math.floor(Number(raw.prizeChip)); if (pc >= 0 && pc <= 99999999) o.prizeChip = pc;
    if (parseHM(o.end) <= parseHM(o.start)) o.end = fmtHM(Math.min(28 * 60 + 59, parseHM(o.start) + 60));
    if (parseHM(o.bingoTo) <= parseHM(o.bingoFrom)) o.bingoTo = fmtHM(Math.min(28 * 60 + 59, parseHM(o.bingoFrom) + 60));
    if (o.announceSec > o.everyMin * 60 - 10) o.announceSec = Math.max(5, o.everyMin * 60 - 10); // 発表は次の数字の 10 秒前までに終わる
    return o;
  }
  // 保存の前の確かめ（管理画面）: おかしければ 400 を投げる。通れば整えた設定
  function checkConfig(raw) {
    raw = raw || {};
    ['start', 'end', 'bingoFrom', 'bingoTo'].forEach(function (key) { if (raw[key] != null && parseHM(raw[key]) == null) throw err(400, 'bad_time', '時刻は 05:00〜28:59 で入れてください'); });
    var c = configOf(raw);
    if (raw.start != null && raw.end != null && parseHM(raw.end) <= parseHM(raw.start)) throw err(400, 'bad_range', '終了は開始より後にしてください');
    if (raw.bingoFrom != null && raw.bingoTo != null && parseHM(raw.bingoTo) <= parseHM(raw.bingoFrom)) throw err(400, 'bad_range', 'ビンゴを出す時間帯の終わりは始まりより後にしてください');
    if (raw.everyMin != null && !(Number(raw.everyMin) >= 1 && Number(raw.everyMin) <= 120)) throw err(400, 'bad_every', '間隔は 1〜120 分で入れてください');
    return c;
  }
  var HIDDEN_RE = new RegExp('[' + [[0, 31], [127, 127], [0x200b, 0x200f], [0x2028, 0x202f], [0x2060, 0x206f], [0xfeff, 0xfeff]].map(function (r) { return String.fromCharCode(r[0]) + '-' + String.fromCharCode(r[1]); }).join('') + ']', 'g'); // 見えない字（制御・幅ゼロ・向きを変える印）
  function cleanText(v, max) { return Array.from(String(v == null ? '' : v).replace(HIDDEN_RE, '').trim()).slice(0, max || 30).join(''); }
  // ニックネーム: 1〜8 文字（競馬と同じ）。見えない字は捨てる。画面に出すときは必ず esc する（ここでは < > などを消さない）
  function cleanNick(v) { var s = cleanText(v, 99); if (!s || Array.from(s).length > NICK_MAX) throw err(400, 'bad_nick', 'ニックネームは 1〜8 文字です'); return s; }
  // 画面で innerHTML に入れる前に必ず通す
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"'`]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]; }); }

  /* ---------- 時刻表（開始・終了・間隔） ----------
     受付は start から。数字は start ＋ 間隔 が 1 つ目で、end まで（end ちょうども出す）。最大 75 個 */
  function drawTimes(day, cfg) {
    cfg = configOf(cfg);
    var s = parseHM(cfg.start), e = parseHM(cfg.end), out = [];
    for (var m = s + cfg.everyMin; m <= e && out.length < MAXN; m += cfg.everyMin) out.push(atOf(day, m));
    return out;
  }
  function inBingoWindow(at, day, cfg) { cfg = configOf(cfg); return at >= atOf(day, cfg.bingoFrom); } // 時間帯に入ったあとは、出るまでずっと（終わりの時刻は「ここまでに出したい」の目安）
  // この回（at）を入れて、時間帯の終わり（bingoTo）までに残っている時刻表の回の数（散らすくじ用。時間帯の前・あとは 0）
  function windowLeft(at, day, cfg) {
    cfg = configOf(cfg); var from = atOf(day, cfg.bingoFrom), to = atOf(day, cfg.bingoTo);
    if (at < from || at > to) return 0;
    var n = drawTimes(day, cfg).filter(function (x) { return x >= at - 1000 && x <= to; }).length;
    return Math.max(1, n);
  }
  /* いまの段: { day, phase, startAt, endAt, nextAt, total, bingoFromAt, bingoToAt }
     phase: 'off'（オフ）｜'before'（開始前）｜'open'（受付中・数字が出る）｜'closed'（終了後〜朝 5 時）
     nextAt: n 個出したあとの次の数字の時刻（もう無ければ null）。count ＝ もう出した数 */
  function scheduleOf(now, cfg, count) {
    cfg = configOf(cfg);
    var day = bizDate(now), times = drawTimes(day, cfg), startAt = atOf(day, cfg.start), endAt = atOf(day, cfg.end);
    var phase = !cfg.on ? 'off' : now < startAt ? 'before' : now <= endAt ? 'open' : 'closed';
    var next = null; count = count || 0;
    if (cfg.on && count < times.length) next = times[count];
    return { day: day, phase: phase, startAt: startAt, endAt: endAt, nextAt: next, total: times.length, bingoFromAt: atOf(day, cfg.bingoFrom), bingoToAt: atOf(day, cfg.bingoTo), dayEndAt: dayEnd(day) };
  }
  // 参加の QR の住所: <base>phone/index.html?store=<店>#<その日の合言葉>
  function joinURL(base, store, code) { return String(base || '') + 'phone/index.html?store=' + encodeURIComponent(store) + (code ? '#' + code : ''); }
  function parseHash(h) { var m = /^#?([a-z0-9]{6,16})$/.exec(String(h || '')); return m ? m[1] : null; }

  return { MAXN: MAXN, BANDED: BANDED, bandOf: bandOf, groupOf: groupOf, GROUPS: 5, SIZE: SIZE, CELLS: CELLS, FREE: FREE, PER_COL: PER_COL, COLS: COLS, DESIGNS: DESIGNS, FX: FX, FX_NAMES: FX_NAMES, fxFor: fxFor, prizeLabel: prizeLabel, LINES: LINES, DEF: DEF, NICK_MAX: NICK_MAX, DAY_START_HOUR: DAY_START_HOUR,
    err: err, cryptoRand: cryptoRand, seeded: seeded, randInt: randInt, pickOne: pickOne, newId: newId,
    colOf: colOf, validNumber: validNumber, makeCard: makeCard, makeCards: makeCards, validCard: validCard, maskOf: maskOf, isBingoMask: isBingoMask, reachOfMask: reachOfMask, cardState: cardState, pickNext: pickNext,
    bizDate: bizDate, dayStart: dayStart, dayEnd: dayEnd, parseHM: parseHM, fmtHM: fmtHM, atOf: atOf, fmtBizTime: fmtBizTime,
    configOf: configOf, checkConfig: checkConfig, cleanText: cleanText, cleanNick: cleanNick, esc: esc, drawTimes: drawTimes, inBingoWindow: inBingoWindow, windowLeft: windowLeft, scheduleOf: scheduleOf, joinURL: joinURL, parseHash: parseHash };
  }
  var DEFAULT_MAXN = 99; // 数字は 1〜これ（3×3 用に計算で決めた値。理由は tests/bingo-core.test.js の最後の表）
  var core = build({});
  core.build = build;
  return core;
});
