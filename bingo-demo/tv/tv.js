/* casa BINGO 店のテレビ（2026-12-06・テレビの係）: tv/index.html?store=<店>
   模擬クラウドだけにつなぐ（窓口 BingoClient。本番の Firebase・本物の店のテレビにはつながない）。
   画面は競馬・競艇のテレビと同じ作り: 1600×900 の枠で組んで全体を縮める／上に札の帯／左に回る板／左下に紺の時計の板／右に QR の列（いつも大きく「参加無料」）。
   場面:
     開始前    … あそびかた＋「開始 19:00・あと 12:34」。QR は開始から
     待ち      … 回る板（あそびかた 3 つ → 今日 出た数字 → リーチの人）＋「次の数字 21:15・あと 3:24」＋ QR
     数字の発表 … 演出（fx/。設定か住所の ?fx= が A〜F ならその演出に固定。X なら毎回ちがう演出＝6 つをひと回りするまで同じ物を出さない）が画面いっぱい。最後に数字を大きく → 穴が開いた人数・リーチの人数
     発表のあと … 板を「いま出た数字」に固定（40 秒）→ 回る板に戻る（一覧では新しい数字を強調）
     ビンゴ    … 「○○店で ビンゴ！」の大写し（12 秒・金のカード・紙吹雪）→ 受け取るまで右下に「受け取りが まだの方」
     終了・お休み
   音はこのテレビだけ（sound.js。?mute=1 で無音）。お客さんが入れた字（ニックネーム・賞品の名前）は必ず esc() を通す。
   試験用: window.BINGOTV（fake(見え方) で場面を作る・playFx・showBingo） */
(function () {
  'use strict';
  var Core = window.BingoCore, FX = window.BingoFX, U = FX.U, esc = function (s) { return Core && Core.esc ? Core.esc(s) : U.esc(s); };
  var q = window.BingoClient ? BingoClient.params() : {}, MUTE = q.mute === '1';
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('stage');
  var S = { C: null, st: null, fx: null, fxSeq: 0, fxEndAt: 0, page: '', pageAt: 0, pageSig: '', pinUntil: 0, bingoUntil: 0, bingoSeq: 0, fake: null, fakeNow: null, qrCode: null, lastSeq: 0, timers: [] };
  var PAGE_MS = { howto: 12000, board: 14000, reach: 9000, last: 40000, off: 60000, end: 60000 };

  stage.innerHTML =
    '<div class="bt-rays"></div>' +
    '<div class="bt-top"><span class="bt-pill st" id="btSt"><i></i><b id="btStT"></b></span><span class="bt-pill sn" id="btStore"></span><span class="bt-pill ct" id="btCnt" hidden></span><span class="bt-logo">casa <i>BINGO</i></span></div>' +
    '<section class="bt-panel bt-main" id="btMain"><div class="pg" id="btPg"></div></section>' +
    '<section class="bt-panel bt-clock" id="btClock"></section>' +
    '<section class="bt-panel bt-qr" id="btQr"><h3><span>アプリ不要</span> <span>スマホで参加</span></h3><p class="free"><b>参加無料</b><small>カードは 1 人 1 枚</small></p><div class="code" id="btQrCode"></div><p class="ft" id="btQrFt"></p></section>' +
    '<section class="bt-panel bt-pend" id="btPend" hidden></section>' +
    '<div id="btFx"></div><section class="bt-bingo" id="btBingo" hidden></section>';

  function fit() { var vw = window.innerWidth, vh = window.innerHeight, s = Math.min(vw / 1600, vh / 900); stage.style.transform = 'translate(' + ((vw - 1600 * s) / 2).toFixed(2) + 'px,' + ((vh - 900 * s) / 2).toFixed(2) + 'px) scale(' + s.toFixed(5) + ')'; }
  window.addEventListener('resize', fit); fit();

  function now() { return S.fakeNow != null ? S.fakeNow : S.C ? S.C.now() : Date.now(); }
  function setH(e, html) { if (e && e.__h !== html) { e.__h = html; e.innerHTML = html; return true; } return false; }
  function setT(e, t) { if (e && e.__t !== t) { e.__t = t; e.textContent = t; } }
  function hide(e, on) { on = !!on; if (e && e.hidden !== on) e.hidden = on; }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function hm(ms) { var d = new Date(ms); return d.getHours() + ':' + p2(d.getMinutes()); }
  function left(ms) { var s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + p2(m) : m) + ':' + p2(s % 60); }
  function ball(n, cls) { return FX.ballHtml(n, cls); }

  /* ---------- QR ---------- */
  function qrSvg(text) {
    var qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
    var n = qr.getModuleCount(), d = '', r, c;
    for (r = 0; r < n; r++) for (c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + c + ' ' + r + 'h1v1h-1z';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + ' ' + n + '" shape-rendering="crispEdges" role="img" aria-label="参加用の QR"><path d="' + d + '" fill="#14254f"/></svg>';
  }
  function joinUrl(st) { var base = String(location.href).split(/[?#]/)[0].replace(/tv\/[^/]*$/, ''); return Core.joinURL(base, st.store.id, st.code); }
  function renderQr(st) {
    var open = st.joinOpen && st.code, key = open ? st.code : st.phase === 'before' ? 'before:' + st.startAt : 'none:' + st.phase;
    if (S.qrCode !== key) {
      S.qrCode = key;
      if (open) { var url = joinUrl(st), svg = ''; try { svg = qrSvg(url); } catch (e) { svg = ''; } $('btQrCode').innerHTML = svg || '<span class="qw">QR を<br>準備中</span>'; $('btQrCode').setAttribute('data-url', url); }
      else { $('btQrCode').innerHTML = '<span class="qw">' + (st.phase === 'before' ? '<b>' + hm(st.startAt) + '</b> から<br>参加できます' : st.phase === 'closed' ? '本日の受付は<br>終了しました' : '本日は<br>お休みです') + '</span>'; $('btQrCode').removeAttribute('data-url'); }
    }
    setH($('btQrFt'), st.prize ? '<small>賞品</small><b>' + esc(st.prize) + '</b>' : '<b>1 列そろえば ビンゴ</b>');
    $('btQr').classList.toggle('is-off', !open);
  }

  /* ---------- 回る板 ---------- */
  function boardHtml(st, newN) { // 1〜MAXN を 10 列で（出た数字に色。いちばん新しい数字は金の枠）
    var h = '<div class="bd">', set = {}, r, i, MAXN = (Core && Core.MAXN) || FX.MAXN, PER = 10; st.numbers.forEach(function (n) { set[n] = 1; });
    for (r = 0; r * PER < MAXN; r++) { h += '<div class="rw">'; for (i = 1; i <= PER; i++) { var n = r * PER + i; h += n > MAXN ? '<span class="c no"></span>' : '<span class="c' + (set[n] ? ' on g' + U.groupOf(n) : '') + (n === newN ? ' nw' : '') + '">' + n + '</span>'; } h += '</div>'; }
    return h + '</div>';
  }
  function nickChips(list, total, max) { var a = list.slice(0, max), more = total - a.length; return a.map(function (x) { return '<span class="nk">' + esc(x) + '</span>'; }).join('') + (more > 0 ? '<span class="mo">ほか ' + more + ' 人</span>' : ''); }
  function pageHtml(name, st) {
    if (name === 'howto') return '<h3>casa BINGO の あそびかた</h3><div class="hw">' +
      '<div class="s"><b>1</b><div><em>テレビの QR を スマホで読む</em><small>アプリ不要・参加無料</small></div></div>' +
      '<div class="s"><b>2</b><div><em>カードを 3 枚から 1 枚選ぶ</em><small>数字は ' + st.everyMin + ' 分ごとに 1 つ。穴は自動で開きます</small></div></div>' +
      '<div class="s"><b>3</b><div><em>たて・よこ・ななめ 1 列で ビンゴ！</em><small>スマホの画面を スタッフに 見せてください</small></div><span class="mini">' + miniHtml() + '</span></div></div>' +
      '<p class="nt">参加は無料です。換金はできません</p>';
    if (name === 'board') return '<h3>今日 出た数字<small>' + st.numbers.length + ' 個</small>' + (st.winner ? '<span class="wn">ビンゴ <b>' + esc(st.winner.nick) + '</b> さん</span>' : '') + '</h3>' + boardHtml(st, st.last && st.phase === 'open' ? st.last.n : 0);
    if (name === 'reach') return '<h3>リーチ</h3><div class="rc"><p class="big"><b>' + st.reach + '</b><i>人</i></p><div class="nks">' + nickChips(st.reachNicks || [], st.reach, 4) + '</div></div>';
    if (name === 'last') { var L = st.last; return '<h3>' + L.seq + ' 個目の数字</h3><div class="ls">' + ball(L.n, 'lb') + '<div class="sd"><div class="st"><small>穴が開いた</small><p><b>' + L.opened + '</b><i>人</i></p></div><div class="st' + (L.reachAdd > 0 ? ' hot' : '') + '"><small>リーチ</small><p><b>' + L.reach + '</b><i>人</i></p></div>' +
      (st.reach > 0 ? '<div class="nks">' + nickChips(st.reachNicks || [], st.reach, 2) + '</div>' : '') + '</div></div>'; }
    if (name === 'end') return '<div class="msg"><h2>本日の casa BINGO は<br>終了しました</h2></div>';
    return '<div class="msg"><h2>casa BINGO</h2><p>本日は お休みです</p></div>';
  }
  function miniHtml() { var n = (Core && Core.SIZE) || 3, h = '', i; for (i = 0; i < n * n; i++) h += '<i' + (i % (n + 1) === 0 ? ' class="o"' : '') + '></i>'; return h; } // SIZE×SIZE のカードで、ななめ 1 列がそろった絵
  function pagesFor(st, t) {
    if (st.phase === 'off') return ['off'];
    if (st.phase === 'before') return ['howto'];
    if (st.phase === 'closed') return st.numbers.length ? ['board'] : ['end'];
    if (t < S.pinUntil && st.last) return ['last'];
    var a = ['howto']; if (st.numbers.length) a.push('board'); if (st.reach > 0) a.push('reach'); return a;
  }
  function renderPage(st, t) {
    var list = pagesFor(st, t), i = list.indexOf(S.page), perf = performance.now();
    if (i < 0) { S.page = list[0]; S.pageAt = perf; S.pageSig = ''; }
    else if (list.length > 1 && perf - S.pageAt > (PAGE_MS[S.page] || 10000)) { S.page = list[(i + 1) % list.length]; S.pageAt = perf; S.pageSig = ''; }
    var html = pageHtml(S.page, st), pg = $('btPg');
    if (pg.__h !== html) {
      var fresh = S.pageSig !== S.page; S.pageSig = S.page; pg.__h = html; pg.innerHTML = html; pg.className = 'pg pg-' + S.page;
      if (fresh) { pg.classList.remove('in'); void pg.offsetWidth; pg.classList.add('in'); } else pg.classList.add('in'); // 板が替わった時だけ動かす（数字が変わっただけでは動かさない）
    }
  }

  /* ---------- 時計の板・上の帯・受け取り待ち ---------- */
  function renderClock(st, t) {
    var h, chips = '<div class="chips"><span class="ch"><small>参加</small><b>' + st.players + '</b><i>人</i></span><span class="ch' + (st.reach > 0 ? ' hot' : '') + '"><small>リーチ</small><b>' + st.reach + '</b><i>人</i></span></div>';
    if (st.phase === 'before') h = '<div class="l"><small>開始</small><b>' + hm(st.startAt) + '</b></div><div class="r"><small>開始まで あと</small><b id="btLeft"></b></div>';
    else if (st.phase === 'open' && st.nextAt) h = '<div class="l"><small>次の数字</small><b>' + hm(st.nextAt) + '</b></div>' + chips + '<div class="r"><small>あと</small><b id="btLeft"></b></div>';
    else if (st.phase === 'open' && !st.stopped) h = '<div class="l one"><b>まもなく 数字の発表</b></div>' + chips;
    else if (st.phase === 'open') h = '<div class="l one"><b>本日の数字は 終了しました</b></div>' + chips;
    else if (st.phase === 'closed') h = '<div class="l one"><b>本日は 終了しました</b></div>' + chips;
    else h = '<div class="l one"><b>本日は お休みです</b></div>';
    setH($('btClock'), h);
    var e = $('btLeft'); if (e) { var to = st.phase === 'before' ? st.startAt : st.nextAt; var tx = left(to - t); setT(e, tx); e.classList.toggle('soon', to - t < 60000); e.classList.toggle('long', tx.length > 5); }
  }
  function renderTop(st) {
    var lab = { off: 'お休み', before: '開始前', open: '受付中', closed: '終了' }[st.phase] || '';
    setT($('btStT'), lab); $('btSt').classList.toggle('on', st.phase === 'open');
    setT($('btStore'), st.store.name + '店');
    hide($('btCnt'), !(st.phase === 'open' && st.numbers.length)); setH($('btCnt'), '出た数字<b>' + st.numbers.length + '</b>個');
  }
  function renderPend(st) {
    var w = st.winner, on = !!(w && w.claim === 'wait');
    hide($('btPend'), !on); stage.classList.toggle('has-pend', on);
    if (on) setH($('btPend'), '<small>ビンゴ！ 受け取りが まだの方</small><b class="' + (String(w.nick).length > 5 ? 'lg' : '') + '">' + esc(w.nick) + '<i>さん</i></b><p>スタッフに 見せてください</p>');
  }
  function render() {
    var st = S.fake || S.st; if (!st) return; var t = now();
    stage.setAttribute('data-phase', st.phase);
    renderTop(st); renderQr(st); renderPend(st); renderPage(st, t); renderClock(st, t);
  }

  /* ---------- 数字の発表 ---------- */
  function stopFx() { if (S.fx) { try { S.fx.h.stop(); } catch (e) { /* なし */ } S.fx = null; stage.classList.remove('is-fx'); } }
  function playFx(p, opt) {
    opt = opt || {}; stopFx();
    var st = S.fake || S.st || {}, id = FX.choose(opt.fx || q.fx || p.fx || st.fx || FX.AUTO, p.seq, (st.day || '') + '/' + ((st.store && st.store.id) || '')), // 設定が A〜F ならその演出、それ以外（X）は毎回ちがう演出
       dur = Math.max(3000, (p.showAt - p.at) || (st.announceSec || 11) * 1000); // 演出は渡された長さ（設定の「発表の長さ」）に合わせて縮む・伸びる
    var input = { seq: p.seq, n: p.n, opened: p.opened, reach: p.reach, reachAdd: p.reachAdd, reachNew: p.reachNew || [], players: p.players, heat: p.heat, drawn: (st.numbers || []).slice() };
    var rec = { seq: p.seq, p: p, h: null };
    S.fx = rec; S.fxSeq = p.seq; stage.classList.add('is-fx');
    rec.h = FX.play($('btFx'), id, input, {
      dur: dur, fin: p.bingo ? 3000 : 4500, sound: window.BingoSound || null, quality: q.q === 'low' ? 'low' : '', freezeAt: opt.freezeAt,
      elapsed: opt.elapsed, remain: opt.remain || (opt.elapsed != null || opt.freezeAt != null ? null : function () { return p.showAt - now(); }),
      onReveal: function () { S.pinUntil = now() + PAGE_MS.last + (p.bingo ? 16000 : 6000); S.page = ''; },
      onEnd: function () { if (S.fx === rec) stopFx(); if (p.bingo) showBingo(p.bingo.nick, p.seq); render(); }
    });
    S.fxEndAt = performance.now() + dur + 4500 + 20000; // 何かで終わらなかった時の見張り
    return rec.h;
  }
  function onState(st) {
    S.st = st; if (S.fake) return;
    var p = st.pending, t = now();
    if (p && S.fxSeq !== p.seq && p.showAt - t > 800) playFx(p);
    if (!p && S.fx && !S.fx.h.revealed() && st.numbers.length >= S.fx.seq) { /* 数字はもう出ている（時計が飛んだ）→ 演出の時計が追いつく */ }
    if (st.last && st.last.seq !== S.lastSeq) { if (S.lastSeq && !S.fx && t - (st.last.at + (st.announceSec || 0) * 1000) < 20000) { S.pinUntil = t + PAGE_MS.last; S.page = ''; } S.lastSeq = st.last.seq; }
    render();
  }

  /* ---------- ビンゴの大写し ---------- */
  function showBingo(nick, seq, ms) {
    if (seq && S.bingoSeq === seq) return; S.bingoSeq = seq || -1;
    var st = S.fake || S.st || { store: { name: '' } }, len = String(nick).length, cf = '', i, COL = ['#ffd84a', '#e23a4e', '#2b7bf3', '#16a35a', '#fff', '#f58a1f', '#8b4fe0'];
    for (i = 0; i < 64; i++) cf += '<i class="cf" style="left:' + (Math.random() * 100).toFixed(1) + '%;background:' + COL[i % COL.length] + ';animation-delay:' + (Math.random() * 3).toFixed(2) + 's;animation-duration:' + (2.6 + Math.random() * 2.2).toFixed(2) + 's;width:' + (14 + Math.random() * 14).toFixed(0) + 'px;height:' + (20 + Math.random() * 18).toFixed(0) + 'px"></i>';
    var e = $('btBingo');
    e.innerHTML = '<div class="bg-rays"></div>' + cf + '<div class="bg-in"><p class="where">' + esc(st.store.name) + '店で</p><h2><span>ビ</span><span>ン</span><span>ゴ</span><span>！</span></h2>' +
      '<div class="card"><i class="st a"></i><i class="st b"></i><b class="' + (len > 6 ? 'l3' : len > 4 ? 'l2' : 'l1') + '">' + esc(nick) + '<small>さん</small></b></div>' +
      (st.prize ? '<p class="pz"><small>賞品</small>' + esc(st.prize) + '</p>' : '') + '<p class="ft">スタッフに スマホの画面を 見せてください</p></div>';
    e.hidden = false; stage.classList.add('is-bingo');
    if (window.BingoSound) { try { BingoSound.cue('bingo'); } catch (er) { /* 音が出なくても絵は続ける */ } } // 無音の時は記録だけ残る
    S.bingoUntil = performance.now() + (ms || 12000);
  }
  function hideBingo() { S.bingoUntil = 0; var e = $('btBingo'); e.hidden = true; e.innerHTML = ''; stage.classList.remove('is-bingo'); }

  function tick() {
    var perf = performance.now();
    if (S.bingoUntil && perf > S.bingoUntil) hideBingo();
    if (S.fx && S.fxEndAt && perf > S.fxEndAt && !S.fake) stopFx();
    render();
  }

  window.BINGOTV = {
    S: S, render: render, playFx: playFx, stopFx: stopFx, showBingo: showBingo, hideBingo: hideBingo, joinUrl: function () { var st = S.fake || S.st; return st ? joinUrl(st) : ''; },
    // 試験・撮影用: にせの見え方で場面を作る（模擬クラウドの知らせは止める）。fake(null) で戻す
    fake: function (st, o) { o = o || {}; stopFx(); hideBingo(); S.fake = st; S.fakeNow = st ? (o.now != null ? o.now : st.now) : null; S.pinUntil = st && o.pin ? S.fakeNow + 1e9 : 0; S.page = (st && o.page) || ''; S.pageAt = st && o.page ? performance.now() + 1e9 : 0; S.pageSig = ''; S.qrCode = null; $('btPg').__h = null; render(); }
  };

  if (window.BingoSound) BingoSound.init({ mute: MUTE, vol: q.vol != null ? Number(q.vol) : 1 }); // ?vol=0 ＝ 音の部品は動かすが音量 0（音の見張りの試験用）
  if (!window.BingoClient) return;
  BingoClient.connect({ role: 'tv' }).then(function (C) {
    S.C = C; window.BINGOTV.C = C;
    if (C.state && C.state.last) { S.lastSeq = C.state.last.seq; }
    onState(C.state);
    C.on('state', onState);
    C.on('bingo', function (d) { setTimeout(function () { if (!S.fx && !S.bingoUntil && S.st && S.st.winner && S.bingoSeq !== S.st.winner.seq && now() - S.st.winner.at < 30000) showBingo(d.nick, S.st.winner.seq); }, 1500); }); // 演出を流していなかったテレビ（ちょうど開いた）でも大写しは出す
    C.on('newday', function () { S.pinUntil = 0; S.page = ''; S.fxSeq = 0; S.lastSeq = 0; S.bingoSeq = 0; });
    setInterval(tick, 200);
  }, function (e) { stage.setAttribute('data-phase', 'off'); $('btPg').innerHTML = '<div class="msg"><h2>casa BINGO</h2><p>つながりません</p></div>'; if (typeof console !== 'undefined') console.error(e); });
})();
