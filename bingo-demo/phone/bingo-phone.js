/* casa BINGO お客さんのスマホ（2026-12-06）。窓口は BingoClient だけ（bingo/ref/CONTRACT.md）。本番にはつながない。
   流れ: ① QR を読む前 → ② LINE ログイン（デモでは模擬。競馬の入口と同じ形）→ ③ ニックネーム → ④ カードを 3 種類から選ぶ → ⑤ 自分のカード（穴は自動）
        → ⑥ ビンゴ（当たり・スタッフがスライドして受け取り）→ 受け取り済み。ほかに: 始まる前・本日は終了・開催なし・あそびかた・出た数字の一覧。
   画面は「見え方（C.state）」だけから決める。読み込み直しても同じ画面に戻る。演出（穴が開く・リーチ・ビンゴ）は、開いている間に変わった時だけ出す（読み込み直しでやり直さない）。
   穴はテレビの発表のあとに開く（発表中は C.state.announcing があり、数字はまだ届かない）。残り時間は C.now()（模擬クラウドの時計）で数える。
   ニックネームはお客さんが入れた字 ＝ 画面に出す時は必ず esc() か textContent。音は出さない（音はテレビだけ）。
   確かめ用: ?still=1（動きを止める）。場面づくりは ?t=・?bots=・?speed=・?fresh=1（CONTRACT.md 3 章） */
(function () {
  'use strict';
  const TX = {
    loading: '読み込み中…', loadErr: '読み込めませんでした', reload: 'もう一度',
    noQr: ['テレビの QR を', '読んでください'], demoQr: 'QR を読む', demoTag: 'デモ',
    lnTitle: 'ログイン', lnLead: 'LINEでログインしてください', lnBtn: 'LINEでログイン', lnBusy: 'ログイン中…', /* 競馬の v2/line-login.js と同じ言葉 */
    nickHead: 'ニックネーム', nickAria: 'ニックネーム（8文字まで）', toPick: 'カードを選ぶ', errNick: 'ニックネームを入れてください', errNickLong: 'ニックネームは 8文字までです',
    pickHead: 'カードを選ぶ', pickBtn: 'このカードにする', sending: '送っています…', offerNew: ['カードが新しくなりました。', '選び直してください'],
    dName: { a: 'ハート', b: 'スペード', c: 'クローバー' },
    nowK: 'いま出た数字', nextK: '次の数字まで', numEnd: '本日の数字は終了', annK: '数字の発表中', annT: 'テレビを見てください',
    histK: 'これまで', histAll: 'すべて', boardHead: '出た数字', close: 'とじる',
    reach: 'リーチ！', bingo: 'ビンゴ！', win: '当たり', showStaff: 'スタッフに見せてください', prize: '賞品',
    staffOps: 'スタッフが操作します', slide: 'スライドして受け取り', saving: '記録しています…', paid: '受け取り済み', expired: '受け取りの期限が切れました',
    claimNet: ['通信できませんでした。', 'もう一度スライドしてください'], netErr: ['通信できませんでした。', 'もう一度押してください'],
    otherBingo: ' さんが ビンゴ！',
    beforeK: '本日の開始', beforeLeft: '開始まで あと', closedHead: '本日は終了しました', tomorrowK: '明日の開始', offHead: '本日は開催していません', fullHead: '本日の受付は終了しました',
    howto: 'あそびかた', howHead: ['casa BINGO の', 'あそびかた'], go: 'はじめる',
    h1: ['参加は無料、', 'カードは 1人 1枚'], h1s: '3 種類から 1 枚選ぶ',
    h2: ['数字が出ると、', '自動で穴が開く'], h2s: '数字はお店のテレビで発表',
    h3: ['1列そろったら、', 'スタッフへ'], h3s: '縦・横・ななめ どれか 1列',
    fine: '賞品の換金はできません',
  };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* 文節のまとまりごとに「途中で折れない固まり」にする（日本語は意味の切れ目でだけ折る） */
  const P = (a) => (Array.isArray(a) ? a.map((x) => '<span class="nw">' + esc(x) + '</span>').join('') : esc(a));
  const T = (a) => (Array.isArray(a) ? a.join('') : a);
  const LS = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 覚えられない端末はそのまま */ } } };
  const q = window.BingoClient.params();
  const main = $('main');
  let C = null, Core = null, cur = '', code = q.code || '', logged = false, entering = false, enterErr = null, busy = false, pickSel = 0, pickSig = '', painted = false;
  let lastSeq = -1, wasReach = false, seenWinner = false, claimShown = '', toastTimer = 0, histN = 0;

  /* 絵（マーク 3 種。絵文字は使わない） */
  const SUIT = {
    a: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.2S3.4 15.6 3.4 9.4A4.9 4.9 0 0 1 12 6.3a4.9 4.9 0 0 1 8.6 3.1c0 6.2-8.6 11.8-8.6 11.8z"/></svg>',
    b: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2s8.4 6.6 8.4 12.1a4.3 4.3 0 0 1-7.3 3.1c.2 1.7.9 3.1 2.2 4.4H8.7c1.3-1.3 2-2.7 2.2-4.4a4.3 4.3 0 0 1-7.3-3.1C3.6 8.8 12 2.2 12 2.2z"/></svg>',
    c: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.2" r="4.5"/><circle cx="6.9" cy="13.6" r="4.5"/><circle cx="17.1" cy="13.6" r="4.5"/><path d="M12 11c0 5.6-1 8.3-3.2 10.8h6.4C13 19.300 12 16.600 12 11z"/></svg>',
  };
  const G = (n) => 'g' + Core.groupOf(Number(n)); // 玉の色（数字の大きさで 5 色。列の字は無い）
  const uidKey = (k) => 'casa.bingo.' + k + '.' + (C ? C.uid : '');
  const savedNick = () => LS.get('casa.bingo.nick') || LS.get('casa.derby.nick') || ''; // 競馬で覚えた名前があれば、それを最初から入れておく（同じ人が同じ名前で遊べる）
  const fmtLeft = (ms) => { let s = Math.max(0, Math.ceil(ms / 1000)); const h = Math.floor(s / 3600); s -= h * 3600; const m = Math.floor(s / 60), ss = String(s - m * 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss; };
  function toast(msg, isErr) { const t = $('toast'); t.innerHTML = P(msg); t.className = 'toast' + (isErr ? ' err' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 3200); }

  /* ---------- カード ---------- */
  /* cells・open は Core.CELLS 個（3×3 ＝ 9。大きさは Core.SIZE から読む）・o: { design, nick, reach, reachCells, lines, gold, pop: [新しく開いたマス] } */
  function linesNear(open) { const out = {}; Core.LINES.forEach((l) => { if (l.filter((i) => open[i]).length === Core.SIZE - 1) l.forEach((i) => { out[i] = true; }); }); return out; }
  function cellCls(i, open, o, near) {
    const w = o.winCells && o.winCells[i], rc = !w && o.reachCells && o.reachCells.indexOf(i) >= 0;
    return 'c' + (open[i] ? ' open' : '') + (w ? ' win' : '') + (rc ? ' rc' : '') + (!w && o.reach && open[i] && near[i] ? ' rl' : '');
  }
  function cardHtml(card, open, o) {
    o = o || {}; const near = o.reach ? linesNear(open) : {};
    let h = '<div class="bc d-' + esc(card.design) + (o.gold ? ' gold' : '') + (o.reach ? ' reach' : '') + (o.cls ? ' ' + o.cls : '') + '" id="card" data-design="' + esc(card.design) + '" style="--n:' + Core.SIZE + '"><div class="bg">';
    for (let i = 0; i < Core.CELLS; i++) h += '<div class="' + cellCls(i, open, o, near) + '" data-i="' + i + '"><b>' + Number(card.cells[i]) + '</b></div>';
    return h + '</div><div class="bf" id="cardFoot">' + footHtml(card, o) + '</div></div>';
  }
  function footHtml(card, o) { return o.reach ? esc(TX.reach) : (SUIT[card.design] || '') + (o.nick ? '<span class="nk">' + esc(o.nick) + '</span>' : ''); }
  function winCellsOf(me) { const out = {}; (me.lines || []).forEach((li) => { (Core.LINES[li] || []).forEach((i) => { out[i] = true; }); }); return out; }

  /* ---------- 画面 ---------- */
  const R = {}, U = {};
  const ballsHtml = '<div class="balls" aria-hidden="true">' + ['B', 'I', 'N', 'G', 'O'].map((c, k) => '<i class="g' + k + '">' + c + '</i>').join('') + '</div>';
  const howLink = '<button type="button" class="link" data-act="howto">' + esc(TX.howto) + '</button>';
  R.enter = () => '<div class="scr mid splash">' + ballsHtml + '<p class="lead" role="status">' + esc(TX.loading) + '</p></div>';
  R.login = R.enter; // 入口の板（#lnGate）が上に出る

  /* ① QR を読む前（店のテレビの QR から開いていない） */
  const QRPIC = '<svg viewBox="0 0 190 150" aria-hidden="true"><rect x="8" y="6" width="174" height="112" rx="10" fill="#14213d"/><rect x="16" y="14" width="158" height="96" rx="5" fill="#fff8e6"/><rect x="80" y="118" width="30" height="14" fill="#14213d"/><rect x="52" y="130" width="86" height="9" rx="4.500" fill="#14213d"/>' +
    '<g fill="#2a1a0e"><rect x="64" y="31" width="20" height="20" rx="3"/><rect x="106" y="31" width="20" height="20" rx="3"/><rect x="64" y="73" width="20" height="20" rx="3"/><rect x="92" y="35" width="7" height="7"/><rect x="92" y="52" width="7" height="7"/><rect x="106" y="59" width="7" height="7"/><rect x="119" y="73" width="7" height="7"/><rect x="92" y="80" width="7" height="13"/><rect x="106" y="86" width="20" height="7"/><rect x="64" y="59" width="13" height="7"/></g>' +
    '<g fill="#fff8e6"><rect x="69" y="36" width="10" height="10" rx="1"/><rect x="111" y="36" width="10" height="10" rx="1"/><rect x="69" y="78" width="10" height="10" rx="1"/></g><rect class="scan" x="54" y="36" width="82" height="5" rx="2.500" fill="#e5294b" opacity=".85"/></svg>';
  R.noqr = () => '<div class="scr mid"><div class="qrpic">' + QRPIC + '</div><h1>' + P(TX.noQr) + '</h1><p class="err" id="err" role="alert">' + (enterErr && enterErr.code !== 'need_qr' ? esc(enterErr.message || '') : '') + '</p>' +
    '<button type="button" class="btn demo" data-act="demoQr">' + esc(TX.demoQr) + '<small>' + esc(TX.demoTag) + '</small></button></div>';

  /* ③ ニックネーム */
  R.nick = () => '<div class="scr mid nickscr"><div class="sec"><h1>' + esc(TX.nickHead) + '</h1><input class="big" id="nick" type="text" autocomplete="off" autocapitalize="off" enterkeyhint="done" maxlength="24" value="' + esc((C.state.me && C.state.me.nick) || savedNick()) + '" aria-label="' + esc(TX.nickAria) + '"></div>' +
    '<p class="err" id="err" role="alert"></p><button type="button" class="btn" data-act="saveNick">' + esc(TX.toPick) + '</button></div>';

  /* ④ カードを選ぶ: 大きな 1 枚を見ながら、下の 3 つの札（または左右にはらう）で見比べる */
  const offerSig = (me) => (me.offer || []).map((c) => c.design + c.cells.join('.')).join('|');
  function pickCard(me, cls) { const c = me.offer[pickSel] || me.offer[0], cs = Core.cardState(c.cells, C.state.numbers || []); return cardHtml(c, cs.open, { cls: cls }); }
  R.pick = () => {
    const me = C.state.me; pickSig = offerSig(me); if (pickSel >= me.offer.length) pickSel = 0;
    return '<div class="scr pickscr"><h1>' + esc(TX.pickHead) + '</h1><div class="cwrap" id="pickWrap">' + pickCard(me, 'deal') + '</div>' +
      '<div class="thumbs" role="tablist" style="--n:' + Core.SIZE + '">' + me.offer.map((c, i) => '<button type="button" class="th d-' + esc(c.design) + (i === pickSel ? ' on' : '') + '" role="tab" aria-selected="' + (i === pickSel) + '" aria-label="' + esc(TX.dName[c.design] || '') + '" data-act="sel" data-i="' + i + '"><span>' + (SUIT[c.design] || '') + '</span><em aria-hidden="true">' + new Array(Core.CELLS + 1).join('<i></i>') + '</em></button>').join('') + '</div>' +
      '<p class="err" id="err" role="alert"></p><button type="button" class="btn" data-act="choose">' + esc(TX.pickBtn) + '</button></div>';
  };
  function pickTo(i, dir) {
    const me = C.state.me; if (!me || !me.offer || busy) return; const n = me.offer.length; i = (i + n) % n; if (i === pickSel) return;
    if (!dir) dir = i > pickSel ? 'swl' : 'swr'; pickSel = i;
    $('pickWrap').innerHTML = pickCard(me, dir);
    main.querySelectorAll('.th').forEach((b, k) => { b.classList.toggle('on', k === i); b.setAttribute('aria-selected', String(k === i)); });
  }
  U.pick = () => { const me = C.state.me; if (me && me.offer && offerSig(me) !== pickSig) { cur = ''; draw(); } }; // 待つ間に数字が進んで 3 枚が新しくなった

  /* ⑤ 自分のカード */
  const ballHtml = (n, cls) => (n ? '<div class="ball ' + G(n) + (cls ? ' ' + cls : '') + '" id="ball"><span><b>' + Number(n) + '</b></span></div>' : '<div class="ball none" id="ball"><span><b>–</b></span></div>');
  R.card = () => {
    const st = C.state, me = st.me;
    return '<div class="scr cardscr"><div class="now" id="now">' +
      '<div class="nowb"><span class="k">' + esc(TX.nowK) + '</span><div id="ballBox">' + ballHtml(st.last && st.last.n) + '</div></div>' +
      '<div class="waitbox" id="nx"><p class="wk" id="nxK">' + esc(TX.nextK) + '</p><p class="wt" id="nxT" data-wrap></p></div>' +
      '<div class="annb" role="status"><span class="ak"><i></i>' + esc(TX.annK) + '</span><b class="at">' + esc(TX.annT) + '</b><span class="dots" aria-hidden="true"><i class="g0"></i><i class="g1"></i><i class="g2"></i><i class="g3"></i><i class="g4"></i></span></div></div>' +
      '<div class="hist" id="hist"><span class="hk">' + esc(TX.histK) + '</span><div class="hb" id="hb"></div><button type="button" class="hall" data-act="board">' + esc(TX.histAll) + '</button></div>' +
      '<div class="cwrap">' + cardHtml(me.card, me.open, { nick: me.nick, reach: me.reach, reachCells: me.reachCells }) + '</div>' +
      '<div class="foot">' + howLink + '</div></div>';
  };
  function histDraw(animate) {
    const hb = $('hb'); if (!hb) return; const st = C.state, nums = (st.numbers || []).slice().reverse();
    const fit = Math.max(0, Math.floor((hb.clientWidth + 5) / 33)), sig = nums.slice(0, fit).join(',') + '/' + fit;
    if (hb.dataset.sig === sig) return; hb.dataset.sig = sig;
    hb.innerHTML = nums.slice(0, fit).map((n, i) => '<i class="' + G(n) + (animate && i === 0 ? ' new' : '') + '">' + Number(n) + '</i>').join('');
    $('hist').style.visibility = nums.length ? '' : 'hidden';
  }
  U.card = (first) => {
    const st = C.state, me = st.me, card = $('card'); if (!card) return;
    /* 発表のあいだ */
    $('now').classList.toggle('ann', !!st.announcing);
    /* いま出た数字 */
    const seq = st.last ? st.last.seq : 0;
    if (seq !== lastSeq) { $('ballBox').innerHTML = ballHtml(st.last && st.last.n, !first && st.last ? 'drop' : ''); histDraw(!first); lastSeq = seq; } else histDraw(false);
    /* 次の数字まで */
    const end = st.stopped || (!st.nextAt && !st.announcing) || st.phase !== 'open';
    $('nx').classList.toggle('end', !!end); $('nxK').textContent = end ? TX.numEnd : TX.nextK; $('nxT').style.display = end ? 'none' : '';
    /* 穴・リーチ */
    const near = me.reach ? linesNear(me.open) : {}, o = { reach: me.reach, reachCells: me.reachCells };
    card.querySelectorAll('.c').forEach((el) => {
      const i = Number(el.dataset.i), was = el.classList.contains('open'), cls = cellCls(i, me.open, o, near);
      if (me.open[i] && !was && !first) { el.className = cls + ' pop'; el.addEventListener('animationend', () => el.classList.remove('pop'), { once: true }); }
      else if (el.className.replace(' pop', '') !== cls) el.className = cls + (el.classList.contains('pop') ? ' pop' : '');
    });
    if (card.classList.contains('reach') !== !!me.reach) { card.classList.toggle('reach', !!me.reach); $('cardFoot').innerHTML = footHtml(me.card, { reach: me.reach, nick: me.nick }); }
    if (me.reach && !wasReach && !first) reachFx();
    wasReach = !!me.reach;
    tick();
  };

  /* ⑥ ビンゴ（当たり）: 金の板「ビンゴ！」・スタッフに見せる・スライドで受け取り → 緑のはんこ */
  R.win = () => {
    const st = C.state, me = st.me;
    return '<div class="scr winscr"><div class="hit"><span class="k">' + esc(TX.win) + '</span><b class="t">' + esc(TX.bingo) + '</b></div><p class="show" id="showStaff">' + esc(TX.showStaff) + '</p>' +
      (st.prize ? '<div class="prize">' + esc(TX.prize) + '<b>' + esc(st.prize) + '</b></div>' : '') +
      '<div class="cwrap">' + cardHtml(me.card, me.open, { nick: me.nick, gold: true, winCells: winCellsOf(me) }) + '</div><div id="pay"></div></div>';
  };
  U.win = () => {
    const me = C.state.me, cl = me.claim || 'wait', pay = $('pay'); if (!pay || claimShown === cl) return;
    claimShown = cl;
    $('showStaff').style.display = cl === 'wait' ? '' : 'none';
    if (cl === 'wait') { pay.innerHTML = '<div class="payop"><p class="ops">' + esc(TX.staffOps) + '</p><div class="slider" id="slider" role="slider" aria-label="' + esc(TX.slide) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="fillbar"></div><span class="lbl">' + esc(TX.slide) + ' ›››</span><div class="knob" aria-hidden="true"></div></div><p class="err" id="err" role="alert"></p></div>'; bindSlider($('slider')); }
    else if (cl === 'done') { const at = Number(me.claimedAt) || 0; pay.innerHTML = '<div class="stamp" role="status"><b>' + esc(TX.paid) + '</b>' + (at ? '<small>' + esc(Core.fmtBizTime(at)) + '</small>' : '') + '</div>'; }
    else pay.innerHTML = '<div class="note red" role="status">' + esc(TX.expired) + '</div>';
  };
  /* スタッフが動かすスライド（競馬の v2/bet.js の bindSlider と同じ: つまみから始めた時だけ動く・9 割まで引いたら受け取り） */
  function bindSlider(el) {
    const knob = el.querySelector('.knob'), bar = el.querySelector('.fillbar');
    let x0 = null, dx = 0, max = 0;
    const set = (x) => { knob.style.transform = 'translateX(' + x + 'px)'; bar.style.width = (x + knob.offsetWidth / 2) + 'px'; el.setAttribute('aria-valuenow', String(Math.round(max ? (x / max) * 100 : 0))); };
    el.addEventListener('pointerdown', (e) => {
      if (busy || el.classList.contains('busy')) return;
      const k = knob.getBoundingClientRect(); if (e.clientX < k.left - 12 || e.clientX > k.right + 12) return;
      x0 = e.clientX; dx = 0; max = el.clientWidth - knob.offsetWidth - 8; el.classList.add('drag');
      try { el.setPointerCapture(e.pointerId); } catch (x) { /* noop */ }
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => { if (x0 == null) return; dx = Math.max(0, Math.min(max, e.clientX - x0)); set(dx); });
    const end = () => {
      if (x0 == null) return; x0 = null; el.classList.remove('drag');
      if (max > 0 && dx >= max * 0.9) { set(max); claim(el, () => { dx = 0; set(0); }); } else { dx = 0; set(0); }
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
  function claim(el, back) {
    if (busy) return; busy = true; el.classList.add('busy'); const lb = el.querySelector('.lbl'), keep = lb.textContent; lb.textContent = TX.saving;
    C.receive().then(() => { busy = false; draw(); })
      .catch((e) => { busy = false; el.classList.remove('busy'); lb.textContent = keep; back(); const er = $('err'); if (er) er.innerHTML = e && (e.code === 'expired' || e.code === 'no_win') ? esc(e.message) : P(TX.claimNet); draw(); });
  }

  /* ⑦ 始まる前・本日は終了・開催なし */
  R.before = () => '<div class="scr mid endscr">' + ballsHtml + '<div class="waitbox"><p class="wk">' + esc(TX.beforeK) + '</p><p class="wt">' + esc(Core.fmtBizTime(C.state.startAt)) + '</p><p class="wv">' + esc(TX.beforeLeft) + '<b id="cdStart" data-wrap></b></p></div>' + howLink + '</div>';
  U.before = () => tick();
  R.closed = () => {
    const st = C.state, me = st.me, full = enterErr && enterErr.code === 'full' && st.phase === 'open';
    return '<div class="scr endscr' + (me && me.card ? '' : ' mid') + '"><h1>' + esc(full ? TX.fullHead : TX.closedHead) + '</h1>' +
      (st.startAt && !full ? '<div class="waitbox"><p class="wk">' + esc(TX.tomorrowK) + '</p><p class="wt">' + esc(Core.fmtBizTime(st.startAt)) + '</p></div>' : '') +
      (me && me.card ? '<div class="cwrap">' + cardHtml(me.card, me.open, { nick: me.nick }) + '</div>' : '') + '</div>';
  };
  R.off = () => '<div class="scr mid endscr">' + ballsHtml + '<h1>' + esc(TX.offHead) + '</h1></div>';

  /* 残り時間（0.25 秒ごと。模擬クラウドの時計で） */
  function tick() {
    if (!C || !C.state) return; const st = C.state, t = C.now();
    const a = $('nxT'); if (a && st.nextAt) { const s = fmtLeft(st.nextAt - t); if (a.textContent !== s) a.textContent = s; }
    const b = $('cdStart'); if (b && st.startAt) { const s = fmtLeft(st.startAt - t); if (b.textContent !== s) b.textContent = s; }
  }

  /* ---------- 演出 ---------- */
  function reachFx() { const old = document.querySelector('.rfx'); if (old) old.remove(); const d = document.createElement('div'); d.className = 'rfx'; d.setAttribute('role', 'status'); d.innerHTML = '<b>' + esc(TX.reach) + '</b>'; document.body.appendChild(d); setTimeout(() => d.remove(), 1700); }
  function bingoFx() {
    if ($('bfx')) return; const d = document.createElement('div'); d.className = 'bfx'; d.id = 'bfx'; d.setAttribute('role', 'alert');
    const COL = ['#ffd84a', '#fff', '#35e07a', '#62c4f7', '#ff8fa1', '#ffb800']; let cf = '';
    for (let i = 0; i < 44; i++) cf += '<i class="cf" style="left:' + ((i * 37) % 100) + '%;background:' + COL[i % COL.length] + ';animation-duration:' + (2.2 + ((i * 13) % 20) / 10) + 's;animation-delay:-' + ((i * 7) % 30) / 10 + 's;width:' + (8 + (i % 3) * 3) + 'px"></i>';
    d.innerHTML = '<div class="rays"></div>' + cf + '<p class="bt">' + esc(TX.bingo) + '</p><p class="bs">' + esc(TX.showStaff) + '</p>';
    const close = () => { if (!d.parentNode || d.classList.contains('out')) return; d.classList.add('out'); setTimeout(() => d.remove(), 380); };
    d.addEventListener('click', close); setTimeout(close, 4200); document.body.appendChild(d);
  }

  /* ---------- あそびかた（3 つだけ） ---------- */
  const sq = (x, y, st, q, f) => [0, 1, 2].map((r) => [0, 1, 2].map((c) => (f && !f(r, c) ? '' : '<rect x="' + (x + c * st) + '" y="' + (y + r * st) + '" width="' + q + '" height="' + q + '" rx="2"/>')).join('')).join('');
  const HP1 = '<svg viewBox="0 0 76 66" aria-hidden="true"><g transform="rotate(-10 22 36)"><rect x="6" y="16" width="30" height="34" rx="4" fill="#16a34a"/></g><g transform="rotate(8 54 36)"><rect x="40" y="16" width="30" height="34" rx="4" fill="#2456c8"/></g><rect x="20" y="10" width="36" height="40" rx="5" fill="#e5294b"/><g fill="#fff">' + sq(24, 14, 10, 8) + '</g></svg>';
  const HP2 = '<svg viewBox="0 0 76 66" aria-hidden="true"><circle cx="22" cy="30" r="17" fill="#1e73e8"/><circle cx="22" cy="30" r="11" fill="#fff"/><text x="22" y="35" text-anchor="middle" font-size="14" font-weight="900" fill="#1a1408" font-family="inherit">7</text><path d="M42 24l10 6-10 6z" fill="#b85c00"/><rect x="54" y="19" width="20" height="22" rx="4" fill="#fff" stroke="#7d1c33" stroke-width="1.500"/><circle cx="64" cy="30" r="8" fill="#e5294b"/><text x="64" y="34.500" text-anchor="middle" font-size="11" font-weight="900" fill="#fff" font-family="inherit">7</text></svg>';
  const HP3 = '<svg viewBox="0 0 76 66" aria-hidden="true"><rect x="13" y="8" width="50" height="50" rx="6" fill="#fff" stroke="#7d1c33" stroke-width="1.500"/><g fill="#eadfc8">' + sq(18, 13, 14, 12, (r, c) => r !== c) + '</g><g fill="#ffb800" stroke="#b85c00" stroke-width="1">' + [0, 1, 2].map((k) => '<circle cx="' + (24 + k * 14) + '" cy="' + (19 + k * 14) + '" r="6"/>').join('') + '</g><path d="M17 12l42 42" stroke="#e5294b" stroke-width="2.500" stroke-linecap="round"/></svg>';
  function howto(firstTime) {
    if ($('howto')) return; const d = document.createElement('div'); d.id = 'howto'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    const st = (pic, h, s) => '<div class="st"><div class="pic">' + pic + '</div><div><h2>' + P(h) + '</h2><p>' + esc(s) + '</p></div></div>';
    d.innerHTML = '<div class="in"><h1>' + P(TX.howHead) + '</h1><div class="steps">' + st(HP1, TX.h1, TX.h1s) + st(HP2, TX.h2, TX.h2s) + st(HP3, TX.h3, TX.h3s) + '</div><p class="fine">' + esc(TX.fine) + '</p><button type="button" class="btn" id="howGo">' + esc(firstTime ? TX.go : TX.close) + '</button></div>';
    document.body.appendChild(d);
    $('howGo').addEventListener('click', () => { LS.set('casa.bingo.intro', '1'); d.remove(); const n = $('nick'); if (n && firstTime) { try { n.focus(); } catch (e) { /* noop */ } } });
  }
  /* ---------- 出た数字の一覧 ---------- */
  function board() {
    if ($('board')) return; const st = C.state, got = {}; (st.numbers || []).forEach((n) => { got[n] = true; });
    const d = document.createElement('div'); d.id = 'board'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    let h = ''; for (let n = 1; n <= Core.MAXN; n++) h += '<i class="n ' + G(n) + (got[n] ? ' on' : '') + (st.last && st.last.n === n ? ' last' : '') + '">' + n + '</i>';
    d.innerHTML = '<div class="sheet"><h2>' + esc(TX.boardHead) + '<b>' + (st.numbers || []).length + '</b></h2><div class="brd">' + h + '</div><button type="button" class="btn ghost" id="brdClose">' + esc(TX.close) + '</button></div>';
    document.body.appendChild(d);
    d.addEventListener('click', (e) => { if (e.target === d || e.target.id === 'brdClose') d.remove(); });
  }

  /* ---------- LINE ログインの入口（デモでは模擬。形と言葉は競馬の #lnGate と同じ） ---------- */
  function gate(show) {
    let g = $('lnGate');
    if (!show) { if (g) g.remove(); return; }
    if (g) return;
    g = document.createElement('div'); g.id = 'lnGate'; g.setAttribute('role', 'dialog'); g.setAttribute('aria-modal', 'true'); g.setAttribute('aria-labelledby', 'lnT');
    g.innerHTML = '<div class="in"><h1 id="lnT">' + esc(TX.lnTitle) + '</h1><p>' + esc(TX.lnLead) + '</p><button type="button" id="lnB">' + esc(TX.lnBtn) + '</button></div>';
    document.body.appendChild(g);
    $('lnB').addEventListener('click', (e) => { const b = e.currentTarget; if (b.disabled) return; b.disabled = true; b.textContent = TX.lnBusy; setTimeout(() => { logged = true; LS.set(uidKey('line'), '1'); draw(); }, 600); });
  }

  /* ---------- どの画面を出すか（見え方だけから決める） ---------- */
  function decide() {
    const st = C.state, me = st.me;
    if (me && me.stage === 'card' && me.bingo) return 'win'; // 受け取るまで当たりの画面のまま（競馬と同じ）
    if (me && st.phase === 'open') return me.stage === 'card' ? 'card' : me.stage === 'pick' ? 'pick' : 'nick';
    if (me && me.stage === 'card') return 'closed'; // 終了後: 自分のカードを添えて
    if (me) return st.phase === 'before' ? 'before' : !st.on || st.phase === 'off' ? 'off' : 'closed';
    if (!code) return 'noqr';
    if (!logged) return 'login';
    if (!st.on || st.phase === 'off') return 'off';
    if (st.phase === 'before') return 'before';
    if (st.phase === 'closed') return 'closed';
    if (enterErr) return enterErr.code === 'full' ? 'closed' : 'noqr';
    return 'enter';
  }
  function tryEnter() {
    if (entering) return; entering = true;
    C.enter({ code: code }).then(() => { entering = false; enterErr = null; draw(); })
      .catch((e) => { entering = false; if (e && (e.code === 'not_open' || e.code === 'closed' || e.code === 'off')) { C.refresh().then(draw, draw); return; } enterErr = e || { code: 'error', message: T(TX.netErr) }; if (enterErr.code === 'need_qr') code = ''; draw(); });
  }
  function draw() {
    if (!C || !C.state) return; const st = C.state, scr = decide();
    $('store').classList.remove('off'); $('storeText').textContent = st.store ? st.store.name : '';
    gate(scr === 'login');
    let first = false;
    if (scr !== cur) {
      const from = cur; cur = scr; first = true; claimShown = '';
      main.innerHTML = R[scr](); const el = main.firstElementChild; if (el && painted) el.classList.add('in');
      if (scr === 'card') { lastSeq = -1; wasReach = !!(st.me && st.me.reach); }
      if (scr === 'win' && (from === 'card' || from === 'pick') && painted) bingoFx(); // 開いている間にビンゴになった時だけ（読み込み直しではやり直さない）
      if (scr === 'nick' && !LS.get('casa.bingo.intro')) howto(true); // 初めての人に 1 回だけ
      if (scr !== 'win' && $('bfx')) $('bfx').remove();
      if (scr !== 'card' && $('board')) $('board').remove();
    }
    if (scr === 'enter') tryEnter();
    if (U[scr]) U[scr](first);
    /* ほかの人のビンゴ（テレビにも出る）: 1 回だけ知らせる */
    if (st.winner && !seenWinner) { seenWinner = true; if (painted && !first && scr === 'card' && !(st.me && st.me.bingo)) { const t = $('toast'); t.textContent = st.winner.nick + TX.otherBingo; t.className = 'toast'; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 3600); } }
    if (!st.winner) seenWinner = false;
    painted = true;
  }

  /* ---------- 押した時 ---------- */
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || busy) return; const act = b.dataset.act, er = $('err');
    if (act === 'howto') howto(false);
    else if (act === 'board') board();
    else if (act === 'demoQr') { busy = true; C.demoCode().then((c) => { busy = false; code = c; enterErr = null; logged = LS.get(uidKey('line')) === '1'; draw(); }).catch(() => { busy = false; if (er) er.innerHTML = P(TX.netErr); }); }
    else if (act === 'saveNick') {
      const v = String($('nick').value || '').replace(/\s+/g, ' ').trim();
      if (!v) { er.textContent = TX.errNick; return; }
      if (Array.from(v).length > 8) { er.textContent = TX.errNickLong; return; }
      busy = true; b.disabled = true; er.textContent = '';
      C.setNick(v).then(() => { busy = false; LS.set('casa.bingo.nick', v); draw(); }).catch((x) => { busy = false; b.disabled = false; er.innerHTML = x && x.code === 'bad_nick' ? esc(TX.errNickLong) : P(TX.netErr); });
    } else if (act === 'sel') pickTo(Number(b.dataset.i));
    else if (act === 'choose') {
      const me = C.state.me, c = me && me.offer && me.offer[pickSel]; if (!c) return;
      busy = true; b.disabled = true; b.textContent = TX.sending; er.textContent = '';
      const card = $('card'); if (card) { card.classList.remove('deal', 'swl', 'swr'); void card.offsetWidth; card.classList.add('take'); }
      const t0 = Date.now(), hold = document.documentElement.classList.contains('still') ? 0 : 750;
      holdDraw = true;
      C.choose(c.design).then(() => { setTimeout(() => { busy = false; holdDraw = false; draw(); }, Math.max(0, hold - (Date.now() - t0))); })
        .catch((x) => { busy = false; holdDraw = false; b.disabled = false; b.textContent = TX.pickBtn; if (x && x.code === 'offer_changed') { toast(TX.offerNew, true); C.refresh().then(() => { cur = ''; draw(); }); } else { er.innerHTML = P(TX.netErr); if (card) card.classList.remove('take'); } });
    }
  });
  let holdDraw = false; // 選んだカードの動きが終わるまで、次の画面へ替えない
  /* 選ぶ画面: 大きなカードを左右にはらって替える */
  let sx = null, sy = 0;
  main.addEventListener('pointerdown', (e) => { if (cur === 'pick' && e.target.closest('#pickWrap')) { sx = e.clientX; sy = e.clientY; } else sx = null; });
  main.addEventListener('pointerup', (e) => { if (sx == null) return; const dx = e.clientX - sx, dy = e.clientY - sy; sx = null; if (Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy) * 1.5) pickTo(pickSel + (dx < 0 ? 1 : -1), dx < 0 ? 'swl' : 'swr'); });
  main.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'nick' && !e.isComposing) { e.preventDefault(); const b = main.querySelector('[data-act="saveNick"]'); if (b) b.click(); } });
  window.addEventListener('resize', () => { if (cur === 'card') histDraw(false); });

  /* ---------- 始める ---------- */
  function boot() {
    window.BingoClient.connect({ role: 'customer' }).then((c) => {
      C = c; Core = c.Core; window.__bingoPhone = { C: c, draw: () => { cur = ''; draw(); }, screen: () => cur }; // 確かめ用
      logged = LS.get(uidKey('line')) === '1';
      C.on('state', () => { if (!holdDraw && !window.__bingoPhone.freeze) draw(); }); // freeze ＝ 確かめ用（見え方を書き換えた場面を撮る間、描き直さない）
      C.on('newday', () => { enterErr = null; });
      draw(); setInterval(tick, 250);
    }).catch(() => {
      main.innerHTML = '<div class="scr mid splash">' + ballsHtml + '<p class="lead" role="alert">' + esc(TX.loadErr) + '</p><button type="button" class="btn ghost" id="again">' + esc(TX.reload) + '</button></div>';
      $('again').addEventListener('click', () => location.reload());
    });
  }
  boot();
})();
