/* casa BINGO デモの舞台（2026-12-06）
   - このページが模擬クラウドを 1 つ作る → 中の画面（iframe）は自動でそれにつながる（CONTRACT 2 章）。本番にはつながない。
   - 上の帯: 早送り・にせのお客さん・次の数字を今すぐ・ビンゴの時間帯まで飛ぶ・発表の演出・最初からやり直す
   - パソコン幅は全部並べる。スマホ幅（900 未満）は 1 つずつ切り替え。
   住所: ?store=shibuya ?t=19:02（始める時刻）?bots=8 ?speed=30 ?fx=B（テレビをこの演出で）?tab=p1（スマホ幅で最初に出す画面）?room= */
(function () {
  'use strict';
  var Core = window.BingoCore, $ = function (id) { return document.getElementById(id); };
  var q = window.BingoClient.params(), STORE = q.store || 'shibuya', ROOM = q.room || 'demo';
  // 演出の名前は固定の表を持たない: 管理の見え方の fxNames（テレビの係の定義と同じ）→ 無ければ BingoCore.FX_NAMES
  function fxName(k) { var n = (A && A.state && A.state.fxNames) || Core.FX_NAMES || {}; return n[k] || ''; }
  var MIX = (Core.FX_NAMES && Core.FX_NAMES.X ? 'X' : (Core.FX_MIX || 'mix')); // 毎回ちがう演出（設定の値は土台に合わせる。まだ受け付けない間は選べない形で出す）
  function mixOk() { try { return Core.configOf({ fx: MIX }).fx === MIX; } catch (e) { return false; } }
  var NICKS = { p1: 'あなた', p2: 'さくら', p3: 'たろう' }; // 舞台のスマホ 3 台の名前（最初から QR を読んだ後の状態で渡す）
  var PANES = [
    { id: 'tv', kind: 'tv', label: 'お店のテレビ', tab: 'テレビ', page: 'tv/index.html', query: 'mute=1' + (q.fx ? '&fx=' + encodeURIComponent(q.fx) : ''), role: 'tv' },
    { id: 'p1', kind: 'phone', label: 'お客さんのスマホ 1', tab: 'スマホ1', page: 'phone/index.html', query: 'u=demo1', role: 'customer', code: true },
    { id: 'p2', kind: 'phone', label: 'お客さんのスマホ 2', tab: 'スマホ2', page: 'phone/index.html', query: 'u=demo2', role: 'customer', code: true },
    { id: 'p3', kind: 'phone', label: 'お客さんのスマホ 3', tab: 'スマホ3', page: 'phone/index.html', query: 'u=demo3', role: 'customer', code: true },
    { id: 'staff', kind: 'staff', label: 'スタッフのスマホ', tab: 'スタッフ', page: 'staff/index.html', query: '', role: 'staff' },
    { id: 'admin', kind: 'admin', label: '管理画面', tab: '管理', page: 'admin/index.html', query: 'embed=1', role: 'admin' }
  ];
  var A = null, cur = /^(tv|p1|p2|p3|staff|admin)$/.test(q.tab || '') ? q.tab : 'tv', zoom = null, busy = false, toastT = null;
  /* スマホで開いた時は、いま見ているタブの画面だけ読み込む（6 つを同時に読み込むと iPhone の Safari が「問題が繰り返し起きました」で落ちる。2026-12-06 オーナーの iPhone で発生）。
     ほかのタブは空にしておき、開いた時に読み込む。状態は模擬クラウドが持っているので、読み込み直しても続きから出る */
  var LITE = q.lite === '1' || (q.lite !== '0' && (window.innerWidth < 900 || (navigator.maxTouchPoints > 0 && Math.min(screen.width || 9999, screen.height || 9999) < 700)));
  var isMobile = function () { return LITE || window.innerWidth < 900; };
  function load(p) { if (!p.loaded) { p.loaded = true; p.frame.src = p.src; } }
  function unload(p) { if (p.loaded) { p.loaded = false; p.frame.src = 'about:blank'; } }
  function toast(t) { var el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(function () { el.classList.remove('show'); }, 2600); }
  function left(ms) { var s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return h > 0 ? h + ' 時間 ' + (m % 60) + ' 分' : m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  function mine() { var r = null; ((A && A.state && A.state.stores) || []).forEach(function (x) { if (x.store.id === STORE) r = x; }); return r; }

  /* ---------- 模擬クラウド（このページが 1 つ持つ） ---------- */
  var srv = window.BingoServer.create({ room: ROOM, fresh: true });

  /* ---------- 画面を置く ---------- */
  function exists(url) { return fetch(url, { method: 'HEAD', cache: 'no-store' }).then(function (r) { return r.ok; }, function () { return false; }); }
  function build(code) {
    var stage = $('stage'), tabs = $('tabs');
    stage.innerHTML = '<div id="scrim" hidden></div>'; tabs.innerHTML = '';
    return Promise.all(PANES.map(function (p) { return exists(p.page); })).then(function (oks) {
      PANES.forEach(function (p, i) {
        // まだ出来ていない画面は、つながりを字で出す仮の中身（ref/tsunagu-frame.html）で代わりにする
        var base = oks[i] ? p.page : 'ref/tsunagu-frame.html', qs = 'store=' + encodeURIComponent(STORE) + '&room=' + encodeURIComponent(ROOM) + (p.query ? '&' + p.query : '') + (oks[i] ? '' : '&role=' + p.role);
        p.real = oks[i];
        var el = document.createElement('section'); el.className = 'pane ' + p.kind; el.id = 'pane-' + p.id;
        el.innerHTML = '<div class="head"><i class="dot"></i><span></span><button type="button">大きく</button></div><div class="view"><iframe title="" allow="autoplay"></iframe></div>';
        el.querySelector('.head span').textContent = p.label; var f = el.querySelector('iframe'); f.title = p.label; f.id = 'f-' + p.id;
        p.src = base + '?' + qs + (p.code && code ? '#' + code : ''); p.loaded = false; p.frame = f; if (!LITE || p.id === cur) load(p);
        el.querySelector('.head button').addEventListener('click', function () { zoom = zoom === p.id ? null : p.id; layout(); });
        if (p.kind === 'tv') el.querySelector('.view').insertAdjacentHTML('beforeend', '<p class="tvtip">横向きにすると大きく見られます</p>');
        stage.appendChild(el); p.el = el; p.frame = f;
        var b = document.createElement('button'); b.type = 'button'; b.textContent = p.tab; b.dataset.id = p.id; b.setAttribute('role', 'tab'); tabs.appendChild(b);
      });
      $('scrim').addEventListener('click', function () { zoom = null; layout(); });
      layout();
    });
  }
  $('tabs').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; cur = b.dataset.id; layout(); });

  /* 中の画面は「本物の大きさ」で描いて、枠に合わせて縮める（テレビ 1280×720・スマホ 390×690・管理 1100 幅） */
  function fit(p, mode) {
    var v = p.el.querySelector('.view'), f = p.frame, w = v.clientWidth, h = v.clientHeight, vw, vh, s;
    if (w <= 0 || h <= 0) return;
    if (p.kind === 'tv') { vw = 1280; vh = 720; s = Math.min(w / vw, h / vh); }
    else if (p.kind === 'admin') { vw = mode === 'mobile' ? w : mode === 'zoom' ? Math.min(1280, Math.max(w, 900)) : 1100; s = Math.min(1, w / vw); if (mode !== 'mobile' && mode !== 'zoom') s = w / vw; vh = h / s; }
    else if (mode === 'mobile') { s = Math.min(1, w / 390); vw = w / s; vh = h / s; }
    else { vw = 390; vh = 690; s = Math.min(w / vw, h / vh); }
    var top = p.kind === 'tv' && mode === 'mobile' ? 0 : Math.max(0, (h - vh * s) / 2);
    f.style.width = vw + 'px'; f.style.height = vh + 'px'; f.style.transform = 'scale(' + s + ')'; f.style.left = Math.max(0, (w - vw * s) / 2) + 'px'; f.style.top = top + 'px';
    var tip = v.querySelector('.tvtip'); if (tip) tip.style.top = (top + vh * s + 14) + 'px';
  }
  function place(p, x, y, w, h, mode) { var s = p.el.style; var lb = p.el.querySelector('.head span'), want = w < 250 ? p.tab : p.label; if (lb.textContent !== want) lb.textContent = want; // 枠が細い時は短い名前（見出しが隣の枠にかぶらない）
    s.left = x + 'px'; s.top = y + 'px'; s.width = w + 'px'; s.height = h + 'px'; fit(p, mode); }
  function layout() {
    var st = $('stage'), W = st.clientWidth, H = st.clientHeight, mob = isMobile();
    if (!PANES[0].el) return;
    Array.prototype.forEach.call($('tabs').children, function (b) { b.classList.toggle('on', b.dataset.id === cur); b.setAttribute('aria-selected', String(b.dataset.id === cur)); });
    $('scrim').hidden = mob || !zoom;
    document.body.classList.toggle('tvtab', mob && cur === 'tv'); // スマホ幅のテレビのタブ: テレビを幅いっぱいに出し、下に「ほかの操作」を並べる
    if (mob) { PANES.forEach(function (p) { if (LITE) { if (p.id === cur) load(p); else unload(p); } p.el.classList.toggle('cur', p.id === cur); p.el.classList.remove('zoom'); place(p, 0, 0, W, H, 'mobile'); }); if (cur === 'tv') closeMore(); var fr = PANES[0].frame.getBoundingClientRect(); $('more').style.top = cur === 'tv' ? Math.round(fr.bottom) + 'px' : ''; return; }
    $('more').style.top = '';
    var pad = 12, gap = 12, head = 28, bd = 6;
    var cellH = (H - 2 * pad - gap) / 2, ps = (cellH - head - bd) / 690, pw = Math.floor(390 * ps) + bd;
    var rightW = 2 * pw + gap, leftW = W - 2 * pad - gap - rightW, adminMin = Math.max(220, Math.round(H * 0.3));
    var tvH = Math.min((leftW - 10) * 9 / 16, H - 2 * pad - gap - 2 * head - adminMin), tvW = Math.round(tvH * 16 / 9) + 10; tvH = Math.round(tvH) + 10;
    var pos = {
      tv: [pad + (leftW - tvW) / 2, pad, tvW, tvH + head], admin: [pad, pad + tvH + head + gap, leftW, H - 2 * pad - gap - tvH - head],
      p1: [pad + leftW + gap, pad, pw, cellH], p2: [pad + leftW + gap + pw + gap, pad, pw, cellH],
      p3: [pad + leftW + gap, pad + cellH + gap, pw, cellH], staff: [pad + leftW + gap + pw + gap, pad + cellH + gap, pw, cellH]
    };
    PANES.forEach(function (p) {
      var z = zoom === p.id; p.el.classList.toggle('zoom', z); p.el.classList.remove('cur');
      p.el.querySelector('.head button').textContent = z ? '戻す' : '大きく';
      if (!z) { place(p, pos[p.id][0], pos[p.id][1], pos[p.id][2], pos[p.id][3], 'desk'); return; }
      var zh = H - 2 * pad, zw = p.kind === 'tv' ? Math.min(W - 2 * pad, (zh - head - 10) * 16 / 9 + 10) : p.kind === 'admin' ? Math.min(W - 2 * pad, 1280) : Math.round((zh - head - bd) * 390 / 690) + bd;
      if (p.kind === 'tv') zh = Math.round((zw - 10) * 9 / 16) + 10 + head;
      place(p, (W - zw) / 2, pad + (H - 2 * pad - zh) / 2, zw, zh, 'zoom');
    });
  }
  window.addEventListener('resize', layout);
  // 帯の高さが変わった時（ボタンが折り返した・中身が後から入った）も並べ直す ＝ 枠が画面の外に出ない
  if (window.ResizeObserver) new ResizeObserver(function () { layout(); }).observe($('stage'));

  /* ---------- 上の帯 ---------- */
  function paintBar() {
    var x = mine(), st = $('st'); if (!x) return;
    var t = A.now(), sp = (A.state.clock && A.state.clock.speed) || 1, h = '<span class="clk"><i class="lg">' + x.store.name + '</i><b>' + Core.fmtBizTime(t) + '</b></span>';
    if (x.announcing) h += '<span class="hot">発表中</span>';
    else if (x.phase === 'before') h += '<span>' + x.cfg.start + ' に開始</span>';
    else if (x.phase === 'closed') h += '<span>終了</span>';
    else if (!x.cfg.on) h += '<span>オフ</span>';
    else if (x.nextAt == null || x.stopped) h += '<span>本日の数字は終了</span>';
    else h += '<span><i class="lg">次の数字まで</i><i class="sm">あと</i><b>' + left(x.nextAt - t) + '</b></span>';
    h += '<span class="opt">参加<b>' + x.players + '</b>人</span><span class="opt">数字<b>' + x.shown + '</b>個</span><span class="' + (x.reach ? 'hot' : '') + '">リーチ<b>' + x.reach + '</b>人</span>';
    if (x.winner && x.winner.at <= t) h += '<span class="hot opt">ビンゴ<b>1</b>人</span>';
    if (st.innerHTML !== h) st.innerHTML = h;
    Array.prototype.forEach.call($('speed').children, function (b) { b.classList.toggle('on', Number(b.dataset.speed) === sp); });
    var fxs = (A.state.fxList || Core.FX).filter(function (k) { return k !== MIX; }), fx = $('fx'); if (x.cfg.fx !== MIX && fxs.indexOf(x.cfg.fx) < 0) fxs.push(x.cfg.fx);
    var key = fxs.map(function (k) { return k + fxName(k); }).join('|') + '|' + mixOk();
    if (fx.dataset.key !== key) { fx.dataset.key = key; fx.innerHTML = ''; var om = document.createElement('option'); om.value = MIX; om.textContent = (fxName(MIX) || '毎回ちがう演出') + (mixOk() ? '' : '（準備中）'); om.disabled = !mixOk(); fx.appendChild(om); fxs.forEach(function (k) { var o = document.createElement('option'); o.value = k; o.textContent = k + (fxName(k) ? ' ' + fxName(k) : '') + ' だけ'; fx.appendChild(o); }); }
    if (document.activeElement !== fx && fx.value !== x.cfg.fx) fx.value = x.cfg.fx;
    $('nextBtn').disabled = busy || !!x.announcing || x.stopped || !x.cfg.on;
    $('jumpBtn').disabled = busy || !x.cfg.on;
    $('fxPlay').disabled = busy || !!x.announcing || x.stopped || !x.cfg.on;
  }
  function run(p, okText) { busy = true; paintBar(); return p.then(function (v) { busy = false; if (okText) toast(typeof okText === 'function' ? okText(v) : okText); paintBar(); return v; }, function (e) { busy = false; toast(e.message || 'できませんでした'); paintBar(); }); }
  function closeMore() { $('more').classList.remove('open'); }

  $('speed').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b || !A) return; run(A.clock({ speed: Number(b.dataset.speed) }), Number(b.dataset.speed) > 1 ? '早送り ×' + b.dataset.speed + '（発表の間は等倍）' : '等倍に戻しました'); });
  // 次の数字を今すぐ: 時刻表の次の回の 3 秒前へ時計を進める（時刻表どおりに進むので、ビンゴの時間帯にも近づく）。もう回が無い・開始前は、その場で 1 つ出す
  $('nextBtn').addEventListener('click', function () {
    var x = mine(); if (!x || !A) return;
    if (x.phase === 'open' && x.nextAt != null && !x.stopped) run(A.clock({ toNextDraw: STORE, leadSec: 3 }), '次の数字が出ます');
    else run(A.drawNow(STORE), '数字を 1 つ出します');
  });
  // ビンゴの時間帯まで飛ぶ: 時間帯に入って最初の回の 5 秒前へ（間の回は出ない）
  $('jumpBtn').addEventListener('click', function () {
    var x = mine(); if (!x || !A) return; closeMore();
    var t = A.now(), from = Core.atOf(x.day, x.cfg.bingoFrom), ts = Core.drawTimes(x.day, x.cfg).filter(function (a) { return a >= from; });
    if (!ts.length) { toast('ビンゴの時間帯に、数字の出る回がありません'); return; }
    if (t >= ts[0] - 6000) { toast('もうビンゴの時間帯です（' + x.cfg.bingoFrom + ' から）'); return; }
    // 早送りのまま飛ぶと「通り過ぎた回へ戻す」が働いて次の回で止まる → いったん等倍にして飛び、速さを戻す
    var sp = (A.state.clock && A.state.clock.speed) || 1;
    run(A.clock({ speed: 1 }).then(function (r) { return A.clock({ jumpMs: ts[0] - 5000 - r.now }); }).then(function () { return sp > 1 ? A.clock({ speed: sp }) : null; }), x.cfg.bingoFrom + ' の手前まで飛びました');
  });
  $('more').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || !A) return;
    if (b.dataset.bots) { closeMore(); run(A.addBots(STORE, Number(b.dataset.bots)), function (v) { return v && v.added ? 'にせのお客さんを ' + v.added + ' 人足しました（全部で ' + v.players + ' 人）' : 'これ以上は足せません'; }); }
  });
  /* 選んだ演出は、このタブを閉じるまで覚える（「最初からやり直す」で毎回ちがう演出に戻らない。2026-12-06 オーナー指示） */
  function keepFx(k) { try { sessionStorage.setItem('bingoDemoFx', k); } catch (e) { } }
  function keptFx() { try { var k = sessionStorage.getItem('bingoDemoFx'); return k && Core.configOf({ fx: k }).fx === k ? k : null; } catch (e) { return null; } }
  // 見る: 選んである演出で、数字を今すぐ 1 つ出す（スマホではテレビのタブに切り替える）
  $('fxPlay').addEventListener('click', function () {
    var x = mine(); if (!x || !A) return; closeMore();
    if (cur !== 'tv' && isMobile()) { cur = 'tv'; layout(); }
    var k = $('fx').value || x.cfg.fx, nm = k === MIX ? (fxName(MIX) || '毎回ちがう演出') : '「' + k + (fxName(k) ? ' ' + fxName(k) : '') + '」';
    var go = function () { var y = mine(); return y.phase === 'open' && y.nextAt != null && !y.stopped ? A.clock({ toNextDraw: STORE, leadSec: 3 }) : A.drawNow(STORE); };
    run((x.cfg.fx === k ? Promise.resolve() : A.saveConfig(STORE, { fx: k })).then(go), nm + 'で数字が出ます');
  });
  $('fx').addEventListener('change', function () { var k = $('fx').value; if (!A || !k) return; keepFx(k); $('fx').blur(); closeMore(); run(A.saveConfig(STORE, { fx: k }), k === MIX ? '次の発表から、' + (fxName(MIX) || '毎回ちがう演出') : '次の発表から「' + k + (fxName(k) ? ' ' + fxName(k) : '') + '」だけ'); });
  $('resetBtn').addEventListener('click', function () { window.location.reload(); }); // このページの模擬クラウドは開くたびに新しく作る ＝ 読み込み直すと最初から
  $('moreBtn').addEventListener('click', function () { $('more').classList.toggle('open'); });
  $('moreClose').addEventListener('click', closeMore);

  /* スマホ 3 台を参加済みにする（合言葉はテレビの見え方から。もう参加している人はそのまま） */
  var TVC = null, joining = false, prevJoined = -1;
  function joinPhones() {
    if (q.join === '0' || !TVC || joining) return Promise.resolve(); joining = true;
    return TVC.refresh().then(function (v) { var code = v && v.code;
      return ['p1', 'p2', 'p3'].reduce(function (p, id, i) { return p.then(function () { return window.BingoClient.connect({ role: 'customer', store: STORE, room: ROOM, uid: 'demo' + (i + 1) }); }).then(function (c) { var done = function () { if (c.close) c.close(); }; if (c.state && c.state.me) { done(); return null; } return c.enter({ code: code, nick: NICKS[id] }).then(done, function (e) { done(); throw e; }); }); }, Promise.resolve());
    }).then(function () { joining = false; }, function () { joining = false; /* 参加できない時刻（開始前・終了後）は、スマホの画面にまかせる */ });
  }
  // 管理画面の「今日をやり直す」で参加が消えたら、スマホ 3 台を参加し直す（ログインの板に戻さない）
  function watchReset() { var x = mine(); if (!x) return; if (prevJoined > x.joined && x.shown === 0 && x.phase === 'open') joinPhones(); prevJoined = x.joined; }

  /* ---------- 始める ---------- */
  window.BingoClient.connect({ role: 'admin', room: ROOM }).then(function (c) {
    A = c;
    var st0 = mine(), cfg = st0 ? st0.cfg : Core.DEF, startHM = q.t || Core.fmtHM(Core.parseHM(cfg.start) + 2); // 開始の 2 分後から（すぐ参加できる）
    var nBots = q.bots != null ? Math.round(Number(q.bots)) || 0 : 8;
    return A.clock({ setHM: startHM })
      // 時計を動かしたあとに全店の設定を保存し直す（保存すると「次の回」が今の時刻で数え直される。時計を戻しただけだと、ほかの店の次の数字が元の時刻のまま残る）
      .then(function () { return A.state.stores.reduce(function (p, x) { return p.then(function () { return A.saveConfig(x.store.id, x.store.id === STORE ? (keptFx() ? { on: true, fx: keptFx() } : { on: true }) : {}); }); }, Promise.resolve()); })
      .then(function () { return nBots > 0 ? A.addBots(STORE, nBots) : null; })
      .then(function () { return q.speed ? A.clock({ speed: Number(q.speed) }) : null; })
      .then(function () { return window.BingoClient.connect({ role: 'tv', store: STORE, room: ROOM }); })
      .then(function (tv) {
        // スマホ 3 台は「QR を読んでログインし、名前を入れた後」から始める ＝ 3 台とも「カードを選ぶ」から触れる（?join=0 で、QR を読む前から）
        var code = tv.state && tv.state.code; TVC = tv;
        return joinPhones().then(function () { return build(code); });
      })
      .then(function () { A.on('state', paintBar); A.on('state', watchReset); paintBar(); setInterval(paintBar, 250); window.__stage = { A: A, srv: srv, panes: PANES, store: STORE, layout: layout, ready: true }; });
  }).then(null, function (e) { $('st').textContent = '始められません: ' + (e && e.message); window.__stageErr = e && e.message; });
})();
