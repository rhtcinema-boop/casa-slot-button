/* casa BINGO スタッフのスマホ（デモ・2026-12-06）: ビンゴの受け渡し（競馬と同じ「スライドして渡した」）と、日ごとの履歴。
   見た目は競馬の v2/staff.css。つなぎ先は模擬クラウドだけ（BingoClient）。ニックネーム・賞品の名前は必ず esc() を通す。 */
(function () {
  'use strict';
  var Core = window.BingoCore, esc = Core.esc;
  var $ = function (id) { return document.getElementById(id); };
  var C = null, sheet = null, histDay = null, dragging = false, drawLater = false, claiming = false, toastT = null;
  var hm = function (ms) { return Core.fmtBizTime(ms); };
  function left(ms) { var s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return h > 0 ? h + ' 時間 ' + (m % 60) + ' 分' : m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  function dayText(day) { var d = new Date(day + 'T00:00:00Z'); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '（' + '日月火水木金土'[d.getUTCDay()] + '）'; }
  function addDay(day, n) { return Core.bizDate(Core.dayStart(day) + n * 864e5 + 12 * 36e5); }
  function toast(t, bad) { var el = $('toast'); el.textContent = t; el.className = 'toast' + (bad ? ' err' : ''); clearTimeout(toastT); toastT = setTimeout(function () { el.className = 'toast hidden'; }, 3500); }

  function drawTop() {
    var s = C.state, st = $('store'), nr = $('nextRow');
    st.className = 'store'; $('storeText').textContent = s.store.name + ' につながっています';
    var l1;
    if (!s.on || s.phase === 'off') l1 = '本日は開催していません';
    else if (s.phase === 'before') l1 = '<b>' + hm(s.startAt) + '</b> に始まります';
    else if (s.announcing) l1 = 'テレビで数字を発表中';
    else if (s.phase === 'closed') l1 = '本日の casa BINGO は終わりました';
    else if (s.nextAt == null) l1 = '本日の数字は終了';
    else l1 = '次の数字 <b>' + hm(s.nextAt) + '</b><span class="nw">（あと <span id="cd">' + left(s.nextAt - C.now()) + '</span>）</span>';
    nr.className = 'nextrow';
    nr.innerHTML = '<div class="nl1">' + l1 + '</div><div class="nl2"><span>参加<b>' + s.players + '</b>人</span><span>出た数字<b>' + s.numbers.length + '</b>個</span><span' + (s.reach ? ' class="hot"' : '') + '>リーチ<b>' + s.reach + '</b>人</span></div>';
  }
  function metaOf(w) { return '<span class="nw">' + esc(hm(w.at)) + ' にビンゴ</span>・<span class="nw">' + w.seq + ' 個目の数字</span>'; }
  function winRow(w, hist) {
    var s = C.state, prize = !hist && s.prize ? '<span class="prize">' + esc(s.prize) + '</span>' : '';
    var head = '<span class="bill">ビンゴ</span><b class="nk">' + esc(w.nick || '（名前なし）') + '</b><span class="r2"><small class="meta">';
    if (w.claim === 'wait') {
      return '<div class="win bg unpaid" data-uid="' + esc(w.uid) + '"><div class="wl">' + head + metaOf(w) + prize + '</small></span></div>' +
        (hist ? '' : '<div class="slider" data-uid="' + esc(w.uid) + '" data-day="' + esc(w.day) + '" role="slider" aria-label="スライドして渡した" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="fillbar"></div><span class="lbl">スライドして渡した ›››</span><div class="knob" aria-hidden="true">›</div></div>') + '</div>';
    }
    var sub = w.claim === 'done' ? '渡した ' + esc(hm(w.claimedAt)) + '<span class="via">' + (w.by === 'phone' ? 'お客さんのスマホ' : 'スタッフ') + '</span>' : '期限切れ';
    return '<div class="win bg ' + (w.claim === 'done' ? 'paid' : 'expired') + '" data-uid="' + esc(w.uid) + '"><div class="wl">' + head + sub + '</small></span></div></div>';
  }
  function drawMain() {
    var m = $('main'), s = C.state;
    if (dragging) { drawLater = true; return; } // スライドを動かしている途中は描き直さない
    drawLater = false;
    var today = (s.winners || []).filter(function (w) { return w.day === s.day; });
    var un = today.filter(function (w) { return w.claim === 'wait'; }), pd = today.filter(function (w) { return w.claim === 'done'; });
    var h = '<div class="whead"><h2>今日のビンゴ</h2><span class="cnt"><b class="u">まだ ' + un.length + ' 人</b><span>渡した ' + pd.length + ' 人</span></span></div>';
    if (!today.length) h += '<p class="empty">' + (s.reach ? 'リーチの人が ' + s.reach + ' 人います' : 'まだビンゴは出ていません') + '</p>';
    h += '<div class="wins">' + today.map(function (w) { return winRow(w, false); }).join('') + '</div>';
    m.className = 'body'; m.innerHTML = h; $('dock').className = 'dockbar one';
    Array.prototype.forEach.call(m.querySelectorAll('.slider'), bindSlider);
  }

  /* スライドで「渡した」（競馬のスタッフ画面と同じ動き: つまみから始めて 9 割まで引く） */
  function bindSlider(el) {
    var knob = el.querySelector('.knob'), bar = el.querySelector('.fillbar'), x0 = null, dx = 0, max = 0;
    var set = function (x) { knob.style.transform = 'translateX(' + x + 'px)'; bar.style.width = (x + knob.offsetWidth / 2) + 'px'; el.setAttribute('aria-valuenow', String(Math.round(max ? (x / max) * 100 : 0))); };
    el.addEventListener('pointerdown', function (e) {
      if (claiming || el.classList.contains('busy')) return;
      var k = knob.getBoundingClientRect(); if (e.clientX < k.left - 12 || e.clientX > k.right + 12) return;
      x0 = e.clientX; dx = 0; max = el.clientWidth - knob.offsetWidth - 8; el.classList.add('drag'); dragging = true;
      try { el.setPointerCapture(e.pointerId); } catch (x) { /* なし */ }
      e.preventDefault();
    });
    el.addEventListener('pointermove', function (e) { if (x0 == null) return; dx = Math.max(0, Math.min(max, e.clientX - x0)); set(dx); });
    var end = function () {
      if (x0 == null) return; x0 = null; el.classList.remove('drag'); dragging = false;
      if (max > 0 && dx >= max * 0.9) { set(max); give(el); } else { dx = 0; set(0); if (drawLater) drawMain(); }
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
  function give(el) {
    if (claiming) return; claiming = true; el.classList.add('busy'); var lb = el.querySelector('.lbl'); if (lb) lb.textContent = '記録しています…';
    var w = (C.state.winners || []).filter(function (x) { return x.uid === el.dataset.uid && x.day === el.dataset.day; })[0];
    C.give({ day: el.dataset.day, uid: el.dataset.uid }).then(function () { claiming = false; toast((w ? w.nick + ' さんに' : '') + '渡した、と記録しました'); drawMain(); },
      function (e) { claiming = false; toast(e.message || '記録できませんでした', true); drawMain(); });
  }
  window.__bingoStaffGive = function () { var el = document.querySelector('.slider'); if (el) give(el); return !!el; }; // 試験用（指の動きの代わり）

  /* 履歴（日ごと。競馬の「当たりの履歴」と同じ形） */
  function histHtml() {
    var s = C.state, d = histDay || s.day, isToday = d >= s.day;
    var L = (s.winners || []).filter(function (w) { return w.day === d; });
    return '<h3>ビンゴの履歴</h3><div class="row2 nav3"><button type="button" class="btn ghost" data-act="hday" data-d="-1">前の日</button><b class="hday">' + esc(dayText(d)) + '</b><button type="button" class="btn ghost" data-act="hday" data-d="1"' + (isToday ? ' disabled' : '') + '>次の日</button></div>' +
      (!L.length ? '<p>この日のビンゴはありません</p>' : '<div class="histl">' + L.map(function (w) { return winRow(w, true); }).join('') + '</div>');
  }
  function drawSheet() {
    var s = $('sheet'); if (!sheet) { s.className = 'sheet hidden'; s.innerHTML = ''; return; }
    var fresh = s.classList.contains('hidden');
    s.className = 'sheet'; s.innerHTML = '<div class="card hist' + (fresh ? ' in' : '') + '">' + histHtml() + '<button type="button" class="btn ghost close" data-act="close">閉じる</button></div>';
  }
  $('dock').addEventListener('click', function (e) { var b = e.target.closest('button[data-sheet]'); if (!b || !C) return; sheet = b.dataset.sheet; histDay = C.state.day; drawSheet(); });
  $('sheet').addEventListener('click', function (e) {
    if (e.target.id === 'sheet') { sheet = null; drawSheet(); return; }
    var b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    if (b.dataset.act === 'close') { sheet = null; drawSheet(); }
    else if (b.dataset.act === 'hday') { histDay = addDay(histDay || C.state.day, Number(b.dataset.d)); if (histDay > C.state.day) histDay = C.state.day; drawSheet(); }
  });

  window.BingoClient.connect({ role: 'staff' }).then(function (c) {
    C = c; window.__bingoStaff = c;
    var last = '';
    var draw = function () { var s = C.state, k = JSON.stringify([s.day, s.on, s.phase, s.nextAt, s.announcing, s.players, s.numbers.length, s.reach, s.winners, s.prize, s.stopped]); if (k === last) return; last = k; drawTop(); drawMain(); if (sheet) drawSheet(); };
    draw(); C.on('state', draw);
    C.on('bingo', function (e) { toast(e.nick + ' さんがビンゴ'); });
    setInterval(function () { var el = $('cd'), s = C.state; if (el && s.nextAt != null) el.textContent = left(s.nextAt - C.now()); }, 250);
  }, function (e) { $('storeText').textContent = 'つながりません: ' + e.message; });
})();
