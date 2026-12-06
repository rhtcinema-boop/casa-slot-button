/* casa BINGO 管理画面（デモ・2026-12-06）: 「今日」「設定」「集計」。
   見た目は競馬・競艇の管理画面（v2/admin.css）のまま。つなぎ先は模擬クラウドだけ（BingoClient。約束は bingo/ref/CONTRACT.md）。本番にはつながない。
   ニックネーム・賞品の名前は人が入れた字 ＝ 画面に出す時は必ず esc() を通す。 */
(function () {
  'use strict';
  var Core = window.BingoCore, esc = Core.esc;
  var $ = function (id) { return document.getElementById(id); };
  // 演出の名前: 管理の見え方の fxNames（テレビの係の定義と同じ）→ BingoCore.FX_NAMES。固定の表は持たない
  /* 毎回ちがう演出（6 種類を組み合わせて出す。2026-12-06 オーナー決定）: 設定の値は 'X'（CONTRACT 5 章・7 章。名前は Core.FX_NAMES.X）。古い土台では仮の 'mix'。
     土台がまだこの値を受け付けない間は、選べない形で見せる（保存しても元に戻ってしまうため） */
  var MIX = (Core.FX_NAMES && Core.FX_NAMES.X ? 'X' : (Core.FX_MIX || 'mix')), MIX_NAME = (Core.FX_NAMES && Core.FX_NAMES[MIX]) || '毎回ちがう演出'; // 約束の紙: fx 'X' ＝ 毎回ちがう演出（初期）
  function mixOk() { try { return Core.configOf({ fx: MIX }).fx === MIX; } catch (e) { return false; } }
  var fxName = function (k) { var n = (S.C && S.C.state && S.C.state.fxNames) || Core.FX_NAMES || {}; return n[k] || '演出 ' + k; };
  var q = window.BingoClient.params();
  var S = { tab: /^(today|config|stats)$/.test(q.tab || '') ? q.tab : 'today', store: q.store || 'shibuya', drafts: {}, dirty: {}, msg: null, busy: false, ask: null, stats: null, statsErr: '', stStore: 'all', C: null };
  window.__bingoAdmin = S; // 試験から中を見る用

  /* ---------- 小さな道具 ---------- */
  var hm = function (ms) { return Core.fmtBizTime(ms); }; // 25 時表記（競馬と同じ）
  function left(ms) { var s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return h > 0 ? h + ' 時間 ' + (m % 60) + ' 分' : m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  function dayText(day) { var d = new Date(day + 'T00:00:00Z'); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + '（' + '日月火水木金土'[d.getUTCDay()] + '）'; }
  var toastT = null;
  function toast(t) { var el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(function () { el.classList.remove('show'); }, 2600); }
  function now() { return S.C ? S.C.now() : Date.now(); }
  function st() { return (S.C && S.C.state) || { stores: [], fxList: [] }; }
  function storeOf(id) { var r = null; st().stores.forEach(function (x) { if (x.store.id === id) r = x; }); return r; }
  function dis() { return S.busy ? ' disabled' : ''; }
  function claimText(w) {
    if (!w) return '';
    if (w.claim === 'done') return '受け取り済み' + (w.claimedAt ? ' ' + hm(w.claimedAt) : '') + '（' + (w.by === 'phone' ? 'お客さんのスマホ' : 'スタッフ') + '）';
    if (w.claim === 'expired') return '期限切れ';
    return 'まだ受け取っていません';
  }
  function phaseChip(x, t) {
    if (!x.cfg.on || x.phase === 'off') return '<span class="chip">オフ</span>';
    if (x.announcing) return '<span class="chip warn">発表中</span>';
    if (x.phase === 'before') return '<span class="chip info">開始前</span>';
    if (x.phase === 'closed') return '<span class="chip">終了</span>';
    if (x.stopped) return '<span class="chip">本日の数字は終了</span>';
    return '<span class="chip ok">受付中</span>';
  }
  function nextText(x, t) {
    if (!x.cfg.on || x.phase === 'off') return '';
    if (x.announcing) return '発表中（' + x.announcing.seq + ' 個目）';
    if (x.phase === 'before') return x.cfg.start + ' に開始';
    if (x.nextAt == null || x.stopped) return x.phase === 'closed' ? '' : 'もう数字は出ません';
    return '次の数字 <b>' + hm(x.nextAt) + '</b> <span class="nw">（あと <span data-cd="' + x.nextAt + '">' + left(x.nextAt - t) + '</span>）</span>';
  }

  /* ---------- 今日 ---------- */
  function ballsHtml(x) {
    var nums = x.numbers.slice(0, x.shown);
    if (!nums.length) return '<p class="hint bnone">まだ数字は出ていません</p>';
    return '<div class="bnums" aria-label="出た数字">' + nums.map(function (n, i) { return '<span class="bball g' + (Core.groupOf ? Core.groupOf(n) : 0) + (i === nums.length - 1 ? ' last' : '') + '">' + n + '</span>'; }).join('') + '</div>';
  }
  function storeCard(x, t) {
    var id = x.store.id, w = x.winner, wShown = w && w.at <= t, nx = nextText(x, t);
    var ask = S.ask === id;
    return '<div class="panel bstore' + (x.cfg.on ? '' : ' isoff') + '" data-store="' + esc(id) + '">' +
      '<h3><span class="bsname">' + esc(x.store.name) + '</span>' + phaseChip(x, t) + '<span class="sp"></span>' + (nx ? '<small class="bnext">' + nx + '</small>' : '') + '</h3>' +
      '<div class="summary bsum">' +
        '<div class="stat"><small>参加</small><b>' + x.players + '<small class="pt">人</small></b>' + (x.joined > x.players ? '<small class="bsub">カードを選ぶ前 ' + (x.joined - x.players) + ' 人</small>' : '') + '</div>' +
        '<div class="stat"><small>出た数字</small><b>' + x.shown + '<span class="of"> / ' + x.total + '</span></b></div>' +
        '<div class="stat"><small>リーチ</small><b>' + x.reach + '<small class="pt">人</small></b></div>' +
        '<div class="stat ' + (wShown ? (w.claim === 'done' ? 'ok' : w.claim === 'wait' ? 'ng' : '') : '') + '"><small>ビンゴ</small><b class="bwn">' + (wShown ? esc(w.nick) : 'まだ') + '</b>' + (wShown ? '<small class="bsub">' + hm(w.at) + '・' + esc(claimText(w)) + '</small>' : '') + '</div>' +
      '</div>' +
      ballsHtml(x) +
      (x.reach ? '<p class="hint breach"><b>リーチ</b> ' + x.reachNicks.map(function (n) { return '<span class="nw">' + esc(n) + '</span>'; }).join('・') + '</p>' : '') +
      '<div class="acts l">' +
        '<button type="button" class="btn sm ghost" data-act="draw"' + (S.busy || x.announcing || x.stopped ? ' disabled' : '') + '>いま数字を 1 つ出す<small class="btag">テスト用</small></button>' +
        (wShown && w.claim === 'wait' ? '<button type="button" class="btn sm" data-act="give"' + dis() + '>渡した</button>' : '') +
        '<span class="sp"></span>' +
        (ask ? '<span class="bask"><span class="nw">' + esc(x.store.name) + 'の今日を</span><wbr><span class="nw">消してやり直します</span></span><button type="button" class="btn sm danger" data-act="reset-yes"' + dis() + '>やり直す</button><button type="button" class="btn sm ghost" data-act="reset-no">やめる</button>'
          : '<button type="button" class="btn sm ghost" data-act="reset"' + dis() + '>今日をやり直す</button>') +
      '</div></div>';
  }
  function viewToday() {
    var t = now(), s = st();
    if (!s.stores.length) return '<div class="empty">読み込み中…</div>';
    return '<div class="bingoadm" data-sub="today">' + s.stores.map(function (x) { return storeCard(x, t); }).join('') + '</div>';
  }

  /* ---------- 設定（店ごと） ---------- */
  var KEYS = ['on', 'start', 'end', 'everyMin', 'bingoFrom', 'bingoTo', 'bingoSpread', 'fx', 'fxSet', 'prize', 'prizeChip', 'announceSec']; // bingoSpread ＝ ビンゴの時刻を散らす（裏の設定。お客さん・テレビ・スタッフには出さない）
  function draftOf(id) {
    if (!S.drafts[id] || !S.dirty[id]) { var x = storeOf(id), d = {}; if (!x) return null; KEYS.forEach(function (k) { d[k] = x.cfg[k]; }); S.drafts[id] = d; }
    return S.drafts[id];
  }
  function normHM(v) { // 「1900」「25」「7:5」も受ける。読めなければそのまま返す（保存の前に確かめる）
    var s = String(v == null ? '' : v).trim().replace(/[：.]/g, ':').replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); }), m;
    if ((m = /^(\d{1,2})$/.exec(s))) s = m[1] + ':00'; else if ((m = /^(\d{1,2})(\d{2})$/.exec(s))) s = m[1] + ':' + m[2]; else if ((m = /^(\d{1,2}):(\d)$/.exec(s))) s = m[1] + ':0' + m[2];
    var p = Core.parseHM(s); return p == null ? s : Core.fmtHM(p);
  }
  function checkDraft(d) { // 通れば null。だめなら { key, text }
    var bad = null;
    ['start', 'end', 'bingoFrom', 'bingoTo'].forEach(function (k) { if (!bad && Core.parseHM(d[k]) == null) bad = { key: k, text: '時刻は 05:00〜28:59 で入れてください（深夜 1 時は 25:00）' }; });
    if (bad) return bad;
    if (Core.parseHM(d.end) <= Core.parseHM(d.start)) return { key: 'end', text: '終了は開始より後にしてください' };
    if (Core.parseHM(d.bingoTo) <= Core.parseHM(d.bingoFrom)) return { key: 'bingoTo', text: 'ビンゴを出す時間帯の終わりは、始まりより後にしてください' };
    var ev = Number(d.everyMin); if (!(ev >= 1 && ev <= 120) || Math.round(ev) !== ev) return { key: 'everyMin', text: '間隔は 1〜120 分で入れてください' };
    var an = Number(d.announceSec); if (!(an >= 5 && an <= 40) || Math.round(an) !== an) return { key: 'announceSec', text: '発表の長さは 5〜40 秒で入れてください' };
    if (an > ev * 60 - 10) return { key: 'announceSec', text: '発表は、次の数字の 10 秒前までに終わる長さにしてください' };
    if (Core.parseHM(d.bingoFrom) < Core.parseHM(d.start) || Core.parseHM(d.bingoFrom) > Core.parseHM(d.end)) return { key: 'bingoFrom', text: 'ビンゴを出す時間帯は、開始〜終了の間にしてください' };
    var pc = Number(d.prizeChip || 0); if (!(pc >= 0 && pc <= 99999999) || Math.round(pc) !== pc) return { key: 'prizeChip', text: 'リングチップの数は 0 以上の整数で入れてください' };
    try { Core.checkConfig(d); } catch (e) { return { key: '', text: e.message }; }
    return null;
  }
  function planText(d) {
    if (checkDraft(d)) return '';
    var ts = Core.drawTimes(Core.bizDate(now()), d); if (!ts.length) return '<b>この設定では数字が 1 つも出ません</b>（終了を遅くするか、間隔を短くしてください）';
    return '数字は <b>' + hm(ts[0]) + '</b> から <b>' + Number(d.everyMin) + ' 分ごと</b>、<wbr>最後は <b>' + hm(ts[ts.length - 1]) + '</b>（全部で <b>' + ts.length + ' 個</b>）';
  }
  function setOf(d) { var all = ((st().fxList && st().fxList.length ? st().fxList : Core.FX) || []).filter(function (k) { return k !== MIX; }), v = String(d.fxSet == null ? '' : d.fxSet), r = all.filter(function (k) { return v.indexOf(k) >= 0; }); return r.length ? r : all; }
  function prizeText(d) { var t = Core.prizeLabel ? Core.prizeLabel({ prize: String(d.prize || '').trim(), prizeChip: Math.floor(Number(d.prizeChip) || 0) }) : d.prize; return t ? 'テレビとスマホの表示: <b>' + esc(t) + '</b>' : 'テレビとスマホには出しません'; }
  function spreadText(d) { return d.bingoSpread !== false ? '時間帯の中の<wbr>どの回で出るかを、<wbr>毎日ばらばらにします' : '時間帯に入って<wbr>最初に出せる回で<wbr>出します'; }
  function viewConfig() {
    var s = st(); if (!s.stores.length) return '<div class="empty">読み込み中…</div>';
    if (!storeOf(S.store)) S.store = s.stores[0].store.id;
    var d = draftOf(S.store), bad = checkDraft(d), fxs = (s.fxList && s.fxList.length ? s.fxList : Core.FX).slice();
    fxs = fxs.filter(function (k) { return k !== MIX; }); // 固定で選べるのは A〜F（X は上の「毎回ちがう演出」）
    if (d.fx !== MIX && fxs.indexOf(d.fx) < 0) fxs.push(d.fx);
    var tm = function (k, lab) { return '<label class="f"><span>' + lab + '</span><input type="text" class="tm' + (bad && bad.key === k ? ' bad' : '') + '" inputmode="numeric" maxlength="5" placeholder="' + Core.DEF[k] + '" data-k="' + k + '" value="' + esc(d[k]) + '"></label>'; };
    var num = function (k, lab, unit, min, max) { return '<label class="f"><span>' + lab + '</span><span class="bunit"><input type="number" inputmode="numeric" min="' + min + '" max="' + max + '" step="1" class="' + (bad && bad.key === k ? 'bad' : '') + '" data-k="' + k + '" value="' + esc(d[k]) + '"><small>' + unit + '</small></span></label>'; };
    return '<div class="bingoadm" data-sub="config">' +
      '<div class="seg bstores" role="tablist">' + s.stores.map(function (x) { return '<button type="button" data-act="cstore" data-id="' + esc(x.store.id) + '" class="' + (x.store.id === S.store ? 'on' : '') + '">' + esc(x.store.name) + (S.dirty[x.store.id] ? '<i class="bdot" title="保存していない変更"></i>' : '') + '</button>'; }).join('') + '</div>' +
      '<div class="panel"><h3>' + esc(storeOf(S.store).store.name) + 'の casa BINGO<span class="sp"></span><button type="button" class="btn onoff' + (d.on ? ' on' : '') + '" data-act="onoff" aria-pressed="' + !!d.on + '">' + (d.on ? 'オン' : 'オフ') + '</button></h3>' +
        '<p class="hint">オフの店は、<wbr>テレビにもスマホにも出ません。</p></div>' +
      '<div class="panel"><h3>時刻</h3><div class="bgrid g3">' + tm('start', '開始') + tm('end', '終了') + num('everyMin', '数字を出す間隔', '分', 1, 120) + '</div>' +
        '<p class="hint" id="bplan">' + planText(d) + '</p>' +
        '<p class="hint">深夜は 25 時表記（1 時 ＝ 25:00）。<wbr>受付は開始の時刻から。</p></div>' +
      '<div class="panel"><h3>ビンゴを出す時間帯</h3><div class="bgrid g2">' + tm('bingoFrom', 'ここから') + tm('bingoTo', 'ここまで（目安）') + '</div>' +
        '<p class="hint">この時間帯に入ってから、<wbr>1 人だけビンゴが出ます<wbr><span class="nw">（1 店 1 日 1 人）。</span><wbr>お客さんには見せません。</p>' +
        '<div class="brow"><div class="blbl"><b>ビンゴの時刻を散らす</b><small id="bspreadHint">' + spreadText(d) + '</small></div><button type="button" class="btn onoff' + (d.bingoSpread !== false ? ' on' : '') + '" data-act="spread" aria-pressed="' + (d.bingoSpread !== false) + '">' + (d.bingoSpread !== false ? 'オン' : 'オフ') + '</button></div></div>' +
      '<div class="panel"><h3>発表の演出</h3><div class="seg bmode"><button type="button" data-act="fxmode" data-m="mix" class="' + (d.fx === MIX ? 'on' : '') + '"' + (mixOk() ? '' : ' disabled') + '>' + MIX_NAME + (mixOk() ? '' : '（準備中）') + '</button><button type="button" data-act="fxmode" data-m="one" class="' + (d.fx === MIX ? '' : 'on') + '">1 つに固定</button></div>' +
        (d.fx === MIX ? '<div class="seg bfx bfxset">' + fxs.map(function (k) { var on = setOf(d).indexOf(k) >= 0; return '<button type="button" data-act="fxset" data-fx="' + esc(k) + '" aria-pressed="' + on + '" class="' + (on ? 'on' : '') + '">' + esc(k + ' ' + fxName(k)) + '</button>'; }).join('') + '</div>' +
            '<p class="hint">選んだ <b>' + setOf(d).length + ' 種類</b>を、<wbr>毎回ちがう演出で出します。<wbr>押すと外せます。</p>'
          : '<div class="seg bfx">' + fxs.map(function (k) { return '<button type="button" data-act="fx" data-fx="' + esc(k) + '" class="' + (d.fx === k ? 'on' : '') + '">' + esc(k + ' ' + fxName(k)) + '</button>'; }).join('') + '</div>') +
        '<div class="bgrid g3 bsec">' + num('announceSec', '発表の長さ', '秒', 5, 40) + '</div></div>' +
      '<div class="panel"><h3>賞品</h3><div class="bgrid g2"><label class="f"><span>名前（空でもよい）</span><input type="text" maxlength="30" data-k="prize" value="' + esc(d.prize) + '" placeholder="リングチップ"></label>' + num('prizeChip', 'リングチップの数', '', 0, 99999999) + '</div>' +
        '<p class="hint">1 店 1 日 1 人なので、<wbr>この数が<wbr>1 日に出る上限です。<wbr><span class="nw">0 のときは</span><wbr>数を出しません。</p><p class="hint" id="bprize">' + prizeText(d) + '</p></div>' +
      '<div class="savebar"><div class="msg" id="bmsg">' + msgHtml(bad) + '</div><button type="button" class="btn" data-act="save"' + (S.busy || bad || !S.dirty[S.store] ? ' disabled' : '') + '>保存</button></div></div>';
  }
  function msgHtml(bad) {
    if (bad) return '<p class="err">' + esc(bad.text) + '</p>';
    if (S.msg) return '<p class="' + (S.msg.ok ? 'okmsg' : 'err') + '">' + esc(S.msg.text) + '</p>';
    return S.dirty[S.store] ? '<p class="warnmsg">保存していない変更があります</p>' : '';
  }
  function touchConfig(focusKeep) { // 入力の途中: 欄は作り直さず、案内と保存ボタンだけ直す
    var d = draftOf(S.store), bad = checkDraft(d), m = $('bmsg'), p = $('bplan'), b = document.querySelector('[data-act=save]');
    if (m) m.innerHTML = msgHtml(bad); if (p) p.innerHTML = planText(d); if ($('bprize')) $('bprize').innerHTML = prizeText(d);
    if (b) b.disabled = !!(S.busy || bad || !S.dirty[S.store]);
    document.querySelectorAll('.bingoadm [data-k]').forEach(function (el) { el.classList.toggle('bad', !!(bad && bad.key === el.dataset.k)); });
    document.querySelectorAll('.bstores button').forEach(function (el) { var has = !!el.querySelector('.bdot'); if (!!S.dirty[el.dataset.id] !== has) { if (has) el.querySelector('.bdot').remove(); else el.insertAdjacentHTML('beforeend', '<i class="bdot" title="保存していない変更"></i>'); } });
  }

  /* ---------- 集計（日ごと） ---------- */
  function viewStats() {
    var s = st(), rows = S.stats ? S.stats.rows.filter(function (r) { return S.stStore === 'all' || r.store === S.stStore; }) : null;
    var ord = s.stores.map(function (x) { return x.store.id; }); if (rows) rows.sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : ord.indexOf(a.store) - ord.indexOf(b.store); }); // 新しい日が上、店は管理画面の並び
    var tot = { joined: 0, bingo: 0, done: 0, wait: 0, expired: 0 };
    (rows || []).forEach(function (r) { tot.joined += r.players; if (r.winner != null) tot.bingo++; if (r.claim === 'done') tot.done++; else if (r.claim === 'wait') tot.wait++; else if (r.claim === 'expired') tot.expired++; });
    var cl = function (r) { return r.winner == null ? '' : r.claim === 'done' ? '<span class="chip ok">受け取り済み</span>' + (r.claimedAt ? ' <span class="nw">' + hm(r.claimedAt) + '・' + (r.by === 'phone' ? 'お客さんのスマホ' : 'スタッフ') + '</span>' : '') : r.claim === 'expired' ? '<span class="chip ng">期限切れ</span>' : '<span class="chip warn">まだ</span>'; };
    return '<div class="bingoadm" data-sub="stats"><div class="panel"><h3>casa BINGO の集計<span class="sp"></span><button type="button" class="btn sm ghost" data-act="st-reload"' + dis() + '>最新にする</button></h3>' +
      '<div class="seg bstores">' + [{ store: { id: 'all', name: '全店' } }].concat(s.stores).map(function (x) { return '<button type="button" data-act="ststore" data-id="' + esc(x.store.id) + '" class="' + (x.store.id === S.stStore ? 'on' : '') + '">' + esc(x.store.name) + '</button>'; }).join('') + '</div>' +
      (S.statsErr ? '<div class="err">' + esc(S.statsErr) + '</div>' : '') +
      '<div class="summary" id="bstSum"><div class="stat"><small>参加（のべ）</small><b>' + tot.joined + '<small class="pt">人</small></b></div><div class="stat"><small>ビンゴ</small><b>' + tot.bingo + '<small class="pt">人</small></b></div><div class="stat ok"><small>受け取り済み</small><b>' + tot.done + '<small class="pt">人</small></b></div><div class="stat ' + (tot.wait ? 'ng' : '') + '"><small>まだ</small><b>' + tot.wait + '<small class="pt">人</small></b></div></div>' +
      (rows == null ? '<div class="empty">読み込み中…</div>' :
        '<h4 class="sumh">日ごと</h4><div class="tbl"><table class="cards" id="bstDays"><tr class="hd"><th>日付</th><th>店</th><th class="n">参加</th><th class="n">出た数字</th><th>ビンゴの人</th><th>受け取り</th></tr>' +
        (rows.length ? rows.map(function (r) { return '<tr data-day="' + esc(r.day) + '" data-store="' + esc(r.store) + '"><td class="dt"><b>' + dayText(r.day) + '</b></td><td>' + esc(r.storeName) + '</td><td class="n" data-l="参加">' + r.players + ' 人</td><td class="n" data-l="出た数字">' + r.drawn + ' 個</td><td class="nick" data-l="ビンゴ">' + (r.winner != null ? '<b>' + esc(r.winner) + '</b> <small class="hint">' + hm(r.bingoAt) + '</small>' : '<span class="hint">なし</span>') + '</td><td class="bcl">' + cl(r) + '</td></tr>'; }).join('')
          : '<tr><td colspan="6" class="empty">まだ記録がありません</td></tr>') + '</table></div>') +
      '</div></div>';
  }
  var stSeq = 0;
  function loadStats() { var my = ++stSeq; if (!S.C) return Promise.resolve(); return S.C.stats().then(function (d) { if (my !== stSeq) return; var k = JSON.stringify(d.rows); S.statsErr = ''; if (S.stats && S.statsKey === k) return; S.stats = d; S.statsKey = k; if (S.tab === 'stats') paint(); }, function (e) { if (my !== stSeq) return; S.statsErr = '読み込めませんでした（' + e.message + '）'; if (S.tab === 'stats') paint(); }); }

  /* ---------- 描く ---------- */
  function paint() {
    var main = $('main'), a = document.activeElement;
    if (S.tab === 'config' && a && main.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName)) { touchConfig(); return; } // 入力の途中は欄を作り直さない
    var y = window.scrollY;
    main.innerHTML = S.tab === 'config' ? viewConfig() : S.tab === 'stats' ? viewStats() : viewToday();
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === S.tab); });
    window.scrollTo(0, y);
  }
  function go(tab) { S.tab = tab; S.msg = null; S.ask = null; paint(); window.scrollTo(0, 0); if (tab === 'stats') loadStats(); }
  function tickClock() {
    var t = now(), c = $('clock'), s = st();
    if (c) c.textContent = hm(t) + (s.clock && s.clock.speed > 1 ? '（早送り ×' + s.clock.speed + '）' : '');
    document.querySelectorAll('[data-cd]').forEach(function (el) { el.textContent = left(Number(el.dataset.cd) - t); });
  }
  function run(p, okText) { // 操作: 終わるまでボタンを止め、失敗はそのまま日本語で出す
    S.busy = true; paint();
    return p.then(function (v) { S.busy = false; if (okText) toast(okText); paint(); return v; }, function (e) { S.busy = false; toast(e.message || 'できませんでした'); paint(); });
  }

  $('tabs').addEventListener('click', function (e) { var b = e.target.closest('button[data-tab]'); if (b) go(b.dataset.tab); });
  $('games').addEventListener('click', function (e) { var a = e.target.closest('a'); if (a && !a.classList.contains('cur')) { e.preventDefault(); toast('デモでは casa BINGO だけ開けます'); } });
  $('main').addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b || b.disabled || !S.C) return;
    var act = b.dataset.act, card = b.closest('[data-store]'), id = card ? card.dataset.store : S.store, x = storeOf(id);
    if (act === 'draw') run(S.C.drawNow(id), x.store.name + ': 数字を出しました');
    else if (act === 'give') run(S.C.give({ store: id, day: x.day }), x.store.name + ': 渡した、にしました');
    else if (act === 'reset') { S.ask = id; paint(); }
    else if (act === 'reset-no') { S.ask = null; paint(); }
    else if (act === 'reset-yes') { S.ask = null; run(S.C.resetDay(id), x.store.name + ': 今日をやり直しました').then(loadStats); }
    else if (act === 'cstore') { S.store = b.dataset.id; S.msg = null; paint(); }
    else if (act === 'onoff') { var d = draftOf(S.store); d.on = !d.on; S.dirty[S.store] = true; S.msg = null; paint(); }
    else if (act === 'spread') { var d3 = draftOf(S.store); d3.bingoSpread = d3.bingoSpread === false; S.dirty[S.store] = true; S.msg = null; paint(); }
    else if (act === 'fxmode') { var d4 = draftOf(S.store), want = b.dataset.m === 'mix' ? MIX : (S.lastFx && S.lastFx !== MIX ? S.lastFx : (st().fxList || Core.FX).filter(function (k) { return k !== MIX; })[0]); if (d4.fx !== MIX) S.lastFx = d4.fx; if ((b.dataset.m === 'mix') !== (d4.fx === MIX)) { d4.fx = want; S.dirty[S.store] = true; S.msg = null; } paint(); }
    else if (act === 'fxset') { var d5 = draftOf(S.store), cur = setOf(d5), k5 = b.dataset.fx, nx = cur.indexOf(k5) >= 0 ? cur.filter(function (k) { return k !== k5; }) : cur.concat([k5]); if (nx.length) { d5.fxSet = nx.sort().join(''); S.dirty[S.store] = true; S.msg = null; } else S.msg = { ok: false, text: '演出は 1 つ以上 選んでください' }; paint(); }
    else if (act === 'fx') { var d2 = draftOf(S.store); if (d2.fx !== b.dataset.fx) { d2.fx = b.dataset.fx; S.dirty[S.store] = true; S.msg = null; } paint(); }
    else if (act === 'save') save();
    else if (act === 'ststore') { S.stStore = b.dataset.id; paint(); }
    else if (act === 'st-reload') { S.statsKey = ''; run(loadStats()); }
  });
  function onField(e, done) {
    var el = e.target; if (!el.dataset || !el.dataset.k || S.tab !== 'config') return;
    var d = draftOf(S.store), k = el.dataset.k, v = el.value;
    if (k === 'everyMin' || k === 'announceSec' || k === 'prizeChip') v = v === '' ? '' : Number(v);
    else if (k === 'prize') v = v; else if (done) { v = normHM(v); el.value = v; }
    if (d[k] !== v) { d[k] = v; S.dirty[S.store] = true; S.msg = null; }
    touchConfig();
  }
  $('main').addEventListener('input', function (e) { onField(e, false); });
  $('main').addEventListener('change', function (e) { onField(e, true); });
  function save() {
    var id = S.store, d = draftOf(id), bad = checkDraft(d); if (bad || S.busy) return;
    var send = {}; KEYS.forEach(function (k) { send[k] = d[k]; }); send.everyMin = Number(d.everyMin); send.prizeChip = Math.floor(Number(d.prizeChip) || 0); send.fxSet = setOf(d).join(''); send.announceSec = Number(d.announceSec); send.on = !!d.on; send.bingoSpread = d.bingoSpread !== false;
    S.busy = true; paint();
    S.C.saveConfig(id, send).then(function () { S.busy = false; S.dirty[id] = false; S.msg = { ok: true, text: '保存しました' }; if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); paint(); toast(storeOf(id).store.name + 'の設定を保存しました'); },
      function (e) { S.busy = false; S.msg = { ok: false, text: e.message || '保存できませんでした' }; paint(); });
  }
  window.addEventListener('beforeunload', function (e) { if (Object.keys(S.dirty).some(function (k) { return S.dirty[k]; }) && !q.embed) { e.preventDefault(); e.returnValue = ''; } });

  window.BingoClient.connect({ role: 'admin' }).then(function (C) {
    S.C = C; paint(); tickClock();
    var last = '';
    C.on('state', function (v) { var k = JSON.stringify([v.stores, v.fxList, v.clock]); if (k === last) return; last = k; paint(); if (S.tab === 'stats') loadStats(); });
    setInterval(tickClock, 250);
    if (S.tab === 'stats') loadStats();
  }, function (e) { $('main').innerHTML = '<div class="err">つながりません: ' + esc(e.message) + '</div>'; });
})();
