/* casa DERBY 管理画面（v4・2026-10-21）: 今日／時刻表／テレビ／調整／馬（2026-10-30 出走する馬の一覧の修正・追加）／集計
   元の仕様: 仕様書_v4_大改修.md。中身（core）の関数と項目は v2/V4_CORE_NOTES.md の 8 章。画面のメモは v2/V4_UI_ADMIN_NOTES.md。
   v4 で変わったこと: 参加無料・1 人 1 票（会計番号）・2 連単だけ。リングバウンティの交換の割合・参加受付の秒数・賭けたチップ・当選額の割合・返却はなくした。
   投票の秒数（初期 180 秒・全店同じ）・元の額 100pt（決まり）・倍率のずらし幅（上限なし。1.0 倍より下げない）・払い出しの上限・当たりの幅・時刻表（走り出す時刻・全店同じ・当選額の目標）。
   通信はすべて DerbyCloud（v2/client.js）経由（模擬クラウドも Firestore も同じ関数）。
   方針: 時刻表は「エラーがあったら保存できない」（casa SLOT の配当表と同じ）。見た目と言葉は 2026-10-19 のシンプル化（deploy/ADMIN_SIMPLE_NOTES.md）のまま。
   2026-10-26 オーナー: 営業は 25 時まで。時刻は「25:00」の書き方（05:00〜28:59・文字の欄・Core.fmtBizTime と同じ営業日の時計で表示）。
   時刻表の行ごとに「投票できる店」のチェック（rule.storeIds。null ＝ 全店）。今日のレース・この日の予定に店の札（全店／上野・札幌）。
   2026-10-27 オーナー: 時刻表に「祝日」の予定（kind 'holiday'。祝日は core.js が自動で判定: Core.isHoliday / Core.holidayName。振替休日・国民の休日を含む）。
   使う順は 日付 → 祝日 → 曜日 → 毎日（サーバーと同じ）。この日の予定・今日のレースに「祝日・文化の日」の金の札。 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtN = (v) => Number(v || 0).toLocaleString('en-US');
  const pad = (n) => ('0' + n).slice(-2);
  const main = $('main');
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const RUN_SEC = 60; // 走り（約 58 秒）に少し余裕を足した長さ。最短間隔の計算に使う（v2/core.js の minGapSec と同じ）
  /* 当選額の目標・上限は pt（100pt 単位に丸めて保存＝core.js の roundAmount）。当選額 ＝ 100pt × 2 連単の倍率を 100pt 単位に切り上げ */
  const PAY_MAX = 99999900, STAKE = 100, TEST_VOTE_SEC = 60;
  const ptN = (v) => fmtN(v) + '<small class="pt">pt</small>', ptT = (v) => fmtN(v) + 'pt';
  const per1 = (o) => (o ? (Math.round(Number(o) * 10) / 10).toFixed(1) + '倍' : '');
  const payFor = (o) => Math.ceil(Math.round(Number(o) * 10) / 10 - 1e-9) * STAKE; // 12.4 倍 → 1,300pt（core.js の payFor と同じ）
  const STATUS = { upcoming: ['予定', 'st-upcoming'], vote: ['投票中', 'st-open'], closed: ['締切', 'st-closed'], decided: ['レース中', 'st-decided'], done: ['確定', 'st-done'], void: ['取り消し済み', 'st-void'] };
  const MODES = [['auto', 'ずっと自動で始める'], ['bet', '誰かが投票したら始める'], ['staff', 'スタッフが始める']];
  const modeName = (m) => (MODES.find((x) => x[0] === m) || MODES[0])[1];
  /* 確定演出（店舗には見せない。v4 でも「1 着の馬だけ教える」）: 演出名 → [表示名, どう見えるか]。割合の初期値は v2/core.js の DEFAULT_CUES と同じ */
  const CUES = [['fruit', '木の実の色', 'コース脇の木の実が、その馬の枠の色になる'], ['crowd', '観客の服の色', '観客の服がその馬の枠の色に寄る'], ['sign', '看板の絵柄', '向こう正面の看板にその馬の枠の色が出る'], ['cloud', '雲の形', 'その馬の番号の形をした雲が浮かぶ'], ['gateLate', 'ゲートインで遅れた馬', 'その馬だけゲートに入るのをためらう'], ['eye', '最終コーナーで目が光る', '最終コーナーでその馬の目が光る']];
  const DEF_CUES = { fruit: { show: 30, hit: 100 }, crowd: { show: 40, hit: 70 }, sign: { show: 30, hit: 100 }, cloud: { show: 30, hit: 100 }, gateLate: { show: 25, hit: 70 }, eye: { show: 20, hit: 100 } };
  const DEF_TUNING = { horseLook: 'cute', payoutRate: 0.85, volatility: 1, payoutCap: 0, payoutCapDay: 0, bigCap: 100000, shiftUp: 0.1, shiftDown: 0.1, bandBelow: 0.2, bandAbove: 0.2, payoutSpread: 0.3, voteSec: 180, resultSec: 300, gateSec: 8, postSec: 28, photoExtraSec: 6, closeLeadSec: 0, scenes: { paddock: true, gate: true, replay: true, winner: true }, cues: DEF_CUES, maxBillsPerDevice: 4, noRepeatWin: false, noRepeatRaces: 10, favorBigStore: false, stamp: { on: false, cost: 10, vote: 1, win: 3, near: 1 }, ask: { on: false, stores: [] } }; // noRepeatWin・noRepeatRaces・favorBigStore: 2026-10-31（v2/core.js の DEFAULT_TUNING と同じ）
  const TUNE_PRESETS = [['steady', '堅め', { volatility: 0.7, shiftUp: 0.05, shiftDown: 0.05 }, '人気の組み合わせが来やすい・倍率のずらしは小さめ'], ['normal', 'ふつう', { volatility: 1.0, shiftUp: 0.1, shiftDown: 0.1 }, '今の作り'], ['wild', '荒れやすい', { volatility: 1.5, shiftUp: 0.15, shiftDown: 0.15 }, '人気薄も来る・倍率のずらしは大きめ']];
  const BIG_SHIFT = 50; // ずらし幅がこれ（%）より大きいと「見た倍率と大きく変わります」

  /* ---------- 時刻（サーバー時刻・日本時間） ---------- */
  let C = null, A = null;
  const now = () => (C && typeof C.serverNow === 'function' ? C.serverNow() : Date.now());
  const JST = 9 * 3600e3;
  const iso = (ms) => new Date(ms + JST).toISOString();
  const ymd = (ms) => iso(ms).slice(0, 10);
  const hms = (ms) => iso(ms).slice(11, 19);
  const hm = (ms) => iso(ms).slice(11, 16);
  const todayStr = () => ymd(now());
  // 営業日の「今日」（区切りは dayStartHour 時、初期 5 時）: レース一覧・集計はこちら。時刻表は暦の日付のまま
  const DSH = () => (cfg && cfg.tuning && cfg.tuning.dayStartHour != null ? Number(cfg.tuning.dayStartHour) : 5);
  const bizYmd = (ms) => ymd(ms - DSH() * 3600e3);
  const bizToday = () => bizYmd(now());
  /* 営業日の時計（2026-10-26 オーナー: 深夜 1 時は「25:00」と出す）。core.js の Core.fmtBizTime(ms, dayStartHour) と同じ。
     模擬クラウドでは core.js が読まれないことがあるので、無いときは同じ式で出す（日本時間の時が dayStartHour より前なら +24） */
  const bizHM = (ms) => {
    if (window.DerbyCore && typeof DerbyCore.fmtBizTime === 'function') return DerbyCore.fmtBizTime(ms, DSH());
    const d = new Date(ms + JST); let h = d.getUTCHours(); if (h < DSH()) h += 24;
    return pad(h) + ':' + pad(d.getUTCMinutes());
  };
  const bizMin = (ms) => toMin(bizHM(ms)); // 営業日の 0:00 からの分（25:30 → 1530）
  /* 祝日（2026-10-27 オーナー）: 判定は core.js の Core.isHoliday(日付) / Core.holidayName(日付)（振替休日・国民の休日を含む）。
     模擬クラウドでは client.js が core.js を読まないので、無ければ ensureCore で自分の隣の core.js を読む。読めない間・読めなかったときは「祝日ではない」として何も出さない（bizHM と同じ考え） */
  const holidayName = (ds) => { const K = window.DerbyCore; if (!K || typeof K.holidayName !== 'function' || !isDate(ds)) return null; try { return K.holidayName(ds) || null; } catch (e) { return null; } };
  const isHoliday = (ds) => { const K = window.DerbyCore; if (!K || !isDate(ds)) return false; if (typeof K.isHoliday === 'function') { try { return !!K.isHoliday(ds); } catch (e) { return false; } } return !!holidayName(ds); };
  const holidayChip = (ds, cls) => { const n = holidayName(ds); return n ? '<span class="chip holiday' + (cls ? ' ' + cls : '') + '">祝日・' + esc(n) + '</span>' : ''; }; // 金の札「祝日・文化の日」
  const SELF_SRC = (document.currentScript && document.currentScript.src) || '';
  function ensureCore() {
    if (window.DerbyCore || !SELF_SRC) return;
    const s = document.createElement('script');
    s.src = SELF_SRC.replace(/[?#].*$/, '').replace(/[^/]*$/, '') + 'core.js' + ((/[?]v=[^#&]+/.exec(SELF_SRC) || [''])[0]); // 自分（admin.js?v=…）と同じ版の印を付ける
    s.onload = () => { if (tab === 'timetable' && tt) paintPreview(); if (tab === 'races' && racesData) keepScroll(() => { main.innerHTML = viewRaces(); }); }; // 読めたら祝日の札を出し直す
    s.onerror = () => { /* 読めなければ祝日なしのまま */ };
    document.head.appendChild(s);
  }
  const addDays = (d, n) => ymd(Date.parse(d + 'T00:00:00Z') + n * 864e5);
  const wdOf = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
  const fmtDay = (d) => (+d.slice(5, 7)) + '/' + (+d.slice(8, 10)) + '(' + WD[wdOf(d)] + ')';
  /* 2026-10-26 オーナー: 営業は 25 時（深夜 1 時）まで。時刻表の時刻は「25:00」と書く（05:00〜28:59。深夜は 24:00〜28:59。00:00〜04:59 は受け付けない＝core.js と同じ決まり）。
     toMin は 24 時以上もそのまま分にする（25:00 → 1500）。fromMin は日をまたいでも 0 時に戻さない（1500 → "25:00"）。範囲の確かめは timeOk */
  const toMin = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); if (!m) return NaN; const h = +m[1], mi = +m[2]; return h < 48 && mi < 60 ? h * 60 + mi : NaN; };
  const fromMin = (m) => { m = Math.max(0, Math.round(m)); return pad(Math.floor(m / 60)) + ':' + pad(m % 60); };
  const TT_MIN = 5 * 60, TT_MAX = 28 * 60 + 59, TIME_MSG = '時刻は 05:00〜28:59 で（深夜は 24:00〜28:59）'; // core.js の normalizeRules と同じ言葉
  const timeOk = (m) => !isNaN(m) && m >= TT_MIN && m <= TT_MAX;
  // 文字の時刻欄の整え（欄を離れたとき）: 「1900」→「19:00」・「25」→「25:00」・「9:5」→「09:05」・全角の数字と「：」も半角に。読めない文字はそのまま返す（赤い欄になる）
  const normTime = (s) => {
    s = String(s == null ? '' : s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/：/g, ':').replace(/\s+/g, '');
    let m = /^(\d{1,2}):(\d{1,2})$/.exec(s); if (m) return pad(+m[1]) + ':' + pad(+m[2]);
    m = /^(\d{1,2})(\d{2})$/.exec(s); if (m) return pad(+m[1]) + ':' + m[2];
    m = /^(\d{1,2})$/.exec(s); if (m) return pad(+m[1]) + ':00';
    return s;
  };
  // 時刻の入力欄（type=time だと 24 時以上が打てないので文字の欄。数字キーで開く）
  const timeInput = (attrs, val) => '<input type="text" class="tm" inputmode="numeric" placeholder="19:00" pattern="^\\d{1,2}:\\d{2}$" maxlength="5" autocomplete="off" ' + attrs + ' value="' + esc(val) + '">';
  const secTxt = (s) => (s >= 60 ? Math.floor(s / 60) + '分' + (s % 60 ? (s % 60) + '秒' : '') : s + '秒');
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(Date.parse(d + 'T00:00:00Z'));

  let toastTimer = 0;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800); }
  const errText = (e) => (e && e.code === 'not_supported' ? 'サーバーがまだこの操作に対応していません' : (e && (e.body && e.body.message || e.message)) || '通信できませんでした');

  /* ---------- 通信（DerbyCloud の admin） ---------- */
  async function api(name) {
    const args = Array.prototype.slice.call(arguments, 1);
    if (!A || typeof A[name] !== 'function') { const e = new Error('not_supported'); e.code = 'not_supported'; throw e; }
    try { return await A[name].apply(A, args); }
    catch (e) { if (e && (e.status === 401 || e.code === 'bad_password')) { pwDel(); setTimeout(() => location.reload(), 1200); toast('パスワードが違います。ログインし直してください'); } throw e; }
  }

  /* ---------- 状態 ---------- */
  const PW_KEY = 'casa.derby.admin.pw';
  /* 2026-12-05 セキュリティ: 管理パスワードを端末（localStorage）に平文で覚えない。前に覚えた値は開いたときに 1 回だけ使って消す。
     「一度で覚える」（2026-11-05 オーナー指示）は Firebase のログイン（この端末に保存されるマスターのログイン）で続ける＝ふだんはパスワードを打たない。
     ログアウトで Firebase のログインも消す。模擬クラウド（試験・デモ）はログインが残らないので、開くたびにパスワード */
  const pwGet = () => { try { return localStorage.getItem(PW_KEY) || sessionStorage.getItem(PW_KEY); } catch (e) { return null; } };
  const pwDel = () => { try { localStorage.removeItem(PW_KEY); } catch (e) {} try { sessionStorage.removeItem(PW_KEY); } catch (e) {} };
  let cfg = null; // { stores, rules, tuning }
  const BOAT_ONLY = document.documentElement.classList.contains('boatonly');
  let tab = BOAT_ONLY ? 'boat' : 'races'; // 最初に開くのは「今日」（ボートだけのときはボート）
  let editStore = null; // 店舗の編集中のコピー（「テレビ」タブの中）
  let tt = null; // 時刻表の編集中のコピー { tpls }
  let ttDirty = false, ttOrig = new Set(); // ttOrig: 読み込んだ時点の「テンプレートid|時刻」（過去の時刻を新しく足したかの判定用）
  let tunDirty = false;
  let pvDate = '', pvSrc = 'local', pvServer = null;
  let raceDate = '', racesData = null, racesErr = '', racesTimer = 0;
  let stFrom = '', stTo = '', stStore = '', statsData = null, statsErr = '';
  let abuseData = null, abuseErr = '', abuseOff = false; // 見える化（集計タブの「注意」。2026-10-27）: api('abuse') の答え／使えないサーバー（古い）なら出さない
  let logBill = '', logsData = null, logsErr = '';
  let winsData = null, winsErr = ''; // 当たり一覧（2026-10-30 オーナー「何時何分に誰が何がいくら当たったか全部見れるように」）: 期間・店舗の当たり（記録の win）と受け取り（paid・expired）
  let raceAll = false, refundOpen = null; // 今日のレース: 全部を表示するか／その場で開いているレース取消（レース id）
  let pairData = null, pairErr = '', pairSeq = 0; // 進行役のテレビ: api('tvs') の答え { tvs, decider, backups, fireTvs, lock, lockInfo, now }
  let healthData = null, healthAt = 0; // 進行役のテレビが止まっていないか（2026-10-28）: api('health') の答え { lock, stall, text }
  let memoOn = false, connOpen = false; // memoOn: 勝ち馬の決まり方（オーナー用。最初は隠す）／connOpen: リンクの畳みを開いているか
  const tplOpen = new Set(); // 時刻表: 開いているテンプレート（id）
  const tplAll = new Set(); // 時刻表: 行を全部見せているテンプレート（id）。ふだんは最初の 10 行だけ
  const ROWS_SHOWN = 10;
  let bigSig = ''; // 時刻表の「ビッグレース」の枠を最後に作ったときの中身の印（2026-11-11）
  let uid = 0; const nk = () => 'k' + (++uid);

  function normCfg(c) {
    const T = Object.assign({}, DEF_TUNING, (c && c.tuning) || {});
    T.scenes = Object.assign({}, DEF_TUNING.scenes, (c && c.tuning && c.tuning.scenes) || {});
    { const src = (c && c.tuning && c.tuning.cues) || {}, cz = {}; CUES.forEach(([k]) => { cz[k] = Object.assign({}, DEF_CUES[k], src[k] || {}); }); T.cues = cz; } /* 演出: 足りない演出は初期値 */
    return {
      stores: ((c && c.stores) || []).map((s) => ({ id: s.id, name: s.name || s.id, pin: s.pin == null ? '' : String(s.pin), settings: Object.assign({}, s.settings || {}), tvKey: s.tvKey || null })),
      rules: ((c && c.timetable && c.timetable.rules) || []).map((r) => Object.assign({}, r)),
      bigNames: Object.assign({}, (c && c.timetable && c.timetable.bigNames) || {}), // ビッグレースの名前 { 'YYYY-MM-DD': 名前 }（2026-11-11）
      tuning: T,
      tvKey: (c && c.tvKey) || null, // テレビの合言葉（模擬クラウドだけ。テレビの URL の tvkey=）
    };
  }
  const storeName = (id) => { if (!id) return '全店'; const s = cfg.stores.find((x) => x.id === id); return s ? s.name : id + '（削除済み）'; };
  /* 2026-10-26 オーナー: レース（時刻）ごとに投票できる店（race.storeIds / rule.storeIds。null ＝ 全店）。「全店」か「上野・札幌」のように店名を・でつなぐ */
  const storesTxt = (ids) => (!Array.isArray(ids) || !ids.length ? '全店' : ids.map(storeName).join('・'));
  const storesChip = (ids) => '<span class="chip st' + (Array.isArray(ids) && ids.length ? ' lim' : '') + '">' + esc(storesTxt(ids)) + '</span>';
  // 行の店の選び方（r.s: 店 id の配列。null ＝ 全店）: 知らない店（削除済み）は外し、全部の店がそろっていれば null に
  const cleanStores = (ids) => { if (!Array.isArray(ids)) return null; const all = cfg.stores.map((s) => s.id), out = all.filter((id) => ids.indexOf(id) >= 0); return out.length === all.length ? null : out; };

  /* ---------- ログイン ---------- */
  function viewLogin(msg) {
    return '<div class="panel" id="login"><h3>ログイン</h3><p class="hint">' + (BOAT_ONLY ? 'casa DERBY と同じ管理パスワード' : 'casa DERBY の管理パスワード') + '</p>' +
      '<label class="f"><span>パスワード</span><input type="password" id="pw" autocomplete="current-password"></label>' +
      '<div class="err" id="lerr">' + esc(msg || '') + '</div><div class="acts"><button class="btn" id="dologin">ログイン</button></div></div>';
  }
  async function start() {
    if (!window.DerbyCloud) { main.innerHTML = '<div class="panel"><h3>接続できません</h3><p class="hint">v2/client.js が読み込めませんでした。</p></div>'; return; }
    C = DerbyCloud.create({ role: 'admin' });
    ensureCore(); // 祝日の判定（core.js）。模擬クラウドでは client.js が読まないので自分で読む（2026-10-27）
    try { await C.syncClock(); } catch (e) { /* 時刻合わせに失敗しても端末の時計で続ける */ }
    const saved = pwGet(); pwDel(); // 前の版が覚えたパスワード: 消す（下で 1 回だけ使う）
    if (typeof C.adminSession === 'function') { // Firebase のログインが残っていれば、パスワードなしで入る
      let on = false; try { on = await C.adminSession(); } catch (e) { on = false; }
      if (on) { try { await login(null); return; } catch (e) { if (!(e && (e.status === 401 || e.code === 'bad_password'))) { showLogin('通信がうまくいきませんでした。もう一度ログインを押すか、開き直してください'); return; } } }
    }
    if (saved) {
      try { await login(saved); return; }
      catch (e) { if (e && (e.status === 401 || e.code === 'bad_password')) pwDel(); else { showLogin('通信がうまくいきませんでした。もう一度ログインを押すか、開き直してください'); return; } }
    }
    showLogin('');
  }
  function showLogin(msg) {
    main.innerHTML = viewLogin(msg); main.classList.add('loginv'); // ログインの間だけ画面の真ん中に大きく
    $('pw').focus();
    $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('dologin').click(); });
    $('dologin').addEventListener('click', async () => {
      $('lerr').textContent = '';
      try { await login($('pw').value); }
      catch (e) { $('lerr').textContent = e && (e.status === 401 || e.code === 'bad_password') ? 'パスワードが違います。' : 'ログインできませんでした: ' + errText(e); }
    });
  }
  async function login(p) {
    A = C.admin(p);
    cfg = normCfg(await A.config());
    main.classList.remove('loginv');
    $('who').textContent = '管理者';
    $('logout').style.display = '';
    $('tabs').style.display = ''; markTab();
    setInterval(tick, 1000); tick();
    render();
    loadUsage();
  }
  /* 今日の読み取り（推定）とモード（2026-11-25 ②。オーナー決定「無料のまま 1 日 5 万回を超えない」）: 見出しの時計の横に小さく。
     読むのはログインしたとき・タブを押したとき（1 分に 1 回まで）・この字を押したときだけ（自動では読み直さない。1 回 1 件） */
  const UMODE = { normal: 'ふつう', save: '節約', min: '最低限', stop: '停止' };
  let usageAt = 0;
  async function loadUsage(force) {
    if (!A || typeof A.usage !== 'function' || (!force && Date.now() - usageAt < 60000)) return;
    usageAt = Date.now();
    let el = $('usage'); if (!el) { el = document.createElement('small'); el.id = 'usage'; el.style.cursor = 'pointer'; el.title = '今日（太平洋時間の日付。日本時間 17:00 で切り替わり）の Firestore の読み取りの推定。3 万で節約・4 万で最低限。押すと読み直す'; el.addEventListener('click', () => loadUsage(true)); $('clock').insertAdjacentElement('afterend', el); }
    try { const u = await A.usage(); el.textContent = '読み取り ' + Number(u.est).toLocaleString('ja-JP') + ' / ' + Number(u.limit).toLocaleString('ja-JP') + '（推定）・' + (UMODE[u.mode] || u.mode); el.style.color = u.mode === 'min' || u.mode === 'stop' ? '#ff6b6b' : u.mode === 'save' ? '#f5b041' : ''; }
    catch (e) { el.textContent = ''; }
  }
  $('logout').addEventListener('click', () => { if (!leaveOk()) return; pwDel(); Promise.resolve(typeof C.adminSignOut === 'function' ? C.adminSignOut() : null).catch(() => {}).then(() => location.reload()); }); // Firebase のログインも消す（2026-12-05）
  async function reloadCfg() { cfg = normCfg(await api('config')); }
  function tick() { $('clock').textContent = fmtDay(todayStr()) + ' ' + hms(now()).slice(0, 5); main.querySelectorAll('[data-until]').forEach((el) => { el.textContent = leftTxt(+el.dataset.until - now()); }); }

  const boatDirty = () => !!(window.AdminBoat && AdminBoat.dirty && AdminBoat.dirty()); // ボートのタブに保存していない編集がある（2026-11-20。v2/admin-boat.js）
  const leaveOk = () => !((ttDirty && tab === 'timetable') || (tunDirty && tab === 'tuning') || (hsDirty && tab === 'horses') || (editStore && tab === 'tv') || (tab === 'boat' && boatDirty())) || confirm('保存していない変更があります。破棄して移動しますか？');
  window.addEventListener('beforeunload', (e) => { if (ttDirty || tunDirty || hsDirty || boatDirty()) { e.preventDefault(); e.returnValue = ''; } });
  const markTab = () => document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x.dataset.tab === tab));
  function switchTab(name) {
    if (name === tab) { if (!editStore) { if (tab === 'races') racesData = null; if (tab === 'tv') pairData = null; if (tab === 'stamps') { sm.data = null; sm.err = ''; } if (tab === 'stats') { abuseMemo = null; voidMemo = {}; statsData = null; statsErr = ''; logsData = null; } render(); } return; } // いまのタブを押したら読み直す（スタンプも。2026-12-12）
    if (!leaveOk()) return;
    if (tab === 'timetable' && ttDirty) { tt = null; ttDirty = false; }
    if (tab === 'tuning') tunDirty = false;
    if (tab === 'horses') { hs = null; hsDirty = false; } // 馬: 保存していない変更は捨てる（戻ってきたら保存済みの一覧から）
    if (tab === 'races') { memoOn = false; refundOpen = null; } // 勝ち馬の決まり方・レース取消はほかの画面へ移ったら閉じ直す
    editStore = null; connOpen = false; // 畳みは別の画面に移ったら閉じた状態から
    if (name === 'tv') pairData = null; // 進行役のテレビは開くたびに読み直す
    if (window.AdminBoat && (name === 'boat' || tab === 'boat')) window.AdminBoat.reset(); // ボート: 開くたびに読み直す。離れるとき（上で確かめたあと）は保存していない編集を捨てる
    tab = name; markTab(); window.scrollTo(0, 0);
    render();
    if (name === 'races' && racesData) loadRaces(true); // 今日に戻ったら、前に読んだ一覧を出したまま読み直す（10 秒を待たない）
  }
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { switchTab(b.dataset.tab); loadUsage(); } });

  function render() {
    clearInterval(racesTimer);
    main.classList.toggle('wide', tab === 'timetable' || tab === 'races' || tab === 'stats' || tab === 'horses' || tab === 'stamps' || tab === 'boat');
    if (tab === 'tv') { main.innerHTML = editStore ? viewStoreEdit() : viewTvPanel() + viewStores(); if (editStore) validateStore(); else if (!pairData && pairOk()) loadPair(); }
    else if (tab === 'timetable') { if (!tt) loadTT(); main.innerHTML = viewTT(); paintTT(); }
    else if (tab === 'races') { if (!raceDate) raceDate = bizToday(); main.innerHTML = viewRaces(); if (!racesData) loadRaces(); /* 2026-11-14 オーナー「いらない仕組みは消そう」: 自動の読み直しはやめた（開いたとき・「最新にする」を押したときだけ読む） */ }
    else if (tab === 'tuning') { main.innerHTML = viewTuning(); validateTuning(); }
    else if (tab === 'horses') { main.innerHTML = viewHorses(); paintHorses(); if (!hsVoice) loadVoiceNames(); } // 声の一覧は開くたびに読み直さない（読めなかったときだけもう一度）
    else if (tab === 'stamps') { if (!sm.to) sm.to = bizToday(); main.innerHTML = viewStamps(); if (!sm.data && !sm.err) loadStamps(true); } // スタンプ（2026-11-05）。開いたとき・タブを押し直したときだけ全部読み直す（2026-12-12）
    else if (tab === 'boat') { if (window.AdminBoat) window.AdminBoat.render(main, { api, toast }); else main.innerHTML = '<section class="card"><h2>ボート</h2><p class="hint">読み込み中…</p></section>'; } // casa BOAT（2026-11-19。v2/admin-boat.js）
    else if (tab === 'stats') { if (!stFrom) { stTo = bizToday(); stFrom = addDays(stTo, -6); } main.innerHTML = viewStats(); if (!statsData && !statsErr) loadStats(); }
  }
  const keepScroll = (fn) => { const y = window.scrollY; fn(); window.scrollTo(0, y); };

  /* ---------- 共通の部品 ---------- */
  // 数字の入力（◀ ▶ と直接入力）。値は保存のときに DOM から読む
  const incOfT = (T) => { const x = (T && T.incident) || {}; return { rate: x.rate != null ? Math.round(x.rate) : 0, fall: x.fall != null ? Math.round(x.fall) : 50 }; }; // 脱落の割合（2026-11-04。無ければ 出さない・落馬 50%）
  function stepRow(label, hint, key, val, unit, min, max, step) {
    return '<div class="row"><div class="lbl">' + label + (hint ? '<small>' + hint + '</small>' : '') + '</div>' +
      '<div class="stepper" data-k="' + key + '" data-min="' + min + '" data-max="' + max + '" data-step="' + step + '"><button type="button" data-act="st" data-d="-1" aria-label="減らす">◀</button>' +
      '<input class="pv" type="number" inputmode="decimal" id="n-' + key + '" value="' + val + '" min="' + min + '" max="' + max + '" step="' + step + '" style="--d:' + pvDigits(max, step) + '"><i>' + unit + '</i>' +
      '<button type="button" data-act="st" data-d="1" aria-label="増やす">▶</button></div></div>';
  }
  /* 数字の欄の幅（2026-10-23 見直し）: いちばん大きい値の桁数（99999900 → 8 桁）。admin.css の .stepper input.pv が --d から幅を決める＝大きな上限でも数字が欄からはみ出さない */
  const pvDigits = (max, step) => String(Math.floor(Math.abs(Number(max) || 0))).length + (Number(step) < 1 ? 2 : 0);
  // 変えられない値（決まり）の 1 行
  const fixedRow = (label, hint, val, id) => '<div class="row fixed"' + (id ? ' id="' + id + '"' : '') + '><div class="lbl">' + label + (hint ? '<small>' + hint + '</small>' : '') + '</div><div class="fixv"><b>' + val + '</b><small>決まり</small></div></div>';
  const numOf = (key) => { const el = $('n-' + key); return el ? Number(el.value) : NaN; };
  function numOk(key) { const el = $('n-' + key); if (!el) return true; const st = el.closest('.stepper'), v = Number(el.value), mn = +st.dataset.min, mx = +st.dataset.max, sp = +st.dataset.step; const ok = el.value !== '' && isFinite(v) && v >= mn && v <= mx && Math.abs(Math.round(v / sp) * sp - v) < 1e-9; el.classList.toggle('bad', !ok); return ok; }
  function stepBy(b) {
    const st = b.closest('.stepper'), el = st.querySelector('input'), sp = +st.dataset.step, mn = +st.dataset.min, mx = +st.dataset.max;
    const v = Number(el.value) || 0, d = +b.dataset.d;
    el.value = Math.round(Math.max(mn, Math.min(mx, (Math.round(v / sp) + d) * sp)) * 1000) / 1000;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // 押しっぱなしで連続して増減（casa SLOT と同じ）
  let holdT = 0, holdI = 0;
  const holdStop = () => { clearTimeout(holdT); clearInterval(holdI); };
  main.addEventListener('pointerdown', (e) => { const b = e.target.closest('[data-act="st"]'); holdStop(); if (!b) return; holdT = setTimeout(() => { holdI = setInterval(() => { if (!document.contains(b)) return holdStop(); stepBy(b); }, 70); }, 420); });
  ['pointerup', 'pointercancel', 'blur'].forEach((ev) => window.addEventListener(ev, holdStop));
  function download(name, rows) {
    // Excel 用: 先頭に BOM。お客さんが入れた文字（ニックネーム・会計番号）が = + - @ で始まると Excel が数式として動かすので、先頭に ' を付けて文字にする（数字そのものはそのまま）
    const cell = (v) => { let s = String(v == null ? '' : v); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  // 馬の番号（0 始まりの添字 → 「3番」）と 2 連単の組み合わせ（'2-4' → 「3→5」）
  const noOf = (r, h) => (r && r.horses && r.horses[h] && r.horses[h].no) || h + 1;
  const comboTxt = (k, r) => { const m = /^(\d+)-(\d+)$/.exec(String(k || '')); return m ? noOf(r, +m[1]) + '→' + noOf(r, +m[2]) : ''; };

  /* ======================================================================
     テレビ（テレビの切り替え・画質・進行役・リンク）と店舗（名前・暗証番号・結果の時間など）
     ====================================================================== */
  function sset(s) {
    const st = (s && s.settings) || {}, T = cfg.tuning;
    const n = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    return {
      resultSec: n(st.resultSec, T.resultSec || 300),
      scenes: Object.assign({ paddock: true, gate: true, replay: true }, st.scenes || {}),
      sceneSec: Object.assign({ paddock: 30, gate: T.gateSec, replay: T.postSec }, st.sceneSec || {}),
      modes: Array.isArray(st.modes) ? st.modes.map((m) => ({ k: nk(), from: m.from || '', to: m.to || '', mode: m.mode || 'auto' })) : [],
      modeDefault: st.modeDefault || 'auto',
      test: !!st.test,
      tvGame: st.tvGame === 'derby' ? 'derby' : 'slot', /* テレビのゲーム: casa SLOT のテレビがこれを見て切り替わる */
      tvStrip: stripOf(st), /* 最もなめらか（'min'）のときに会場から削るもの（2026-10-29）。true ＝削る */
      tvQuality: qOf(st), /* テレビの画質: 'min' ＝最もなめらか（演出なし）・'lite' ＝さらになめらか（最軽量）・'auto' ＝なめらか優先・'' ＝標準・'max' ＝きれい優先 */
    };
  }
  const gameName = (g) => (g === 'derby' ? 'casa DERBY' : 'casa SLOT');
  /* 最もなめらか（'min'）の「削るもの」（2026-10-29 オーナー: 店ごとに選ぶ）。settings.tvStrip = { crowd, signs, props, trees, buildings, backdrop }（true ＝削る）。
     v2/core.js の tvStripOf と同じ（無い・変な値は A 案）。テレビは v2/tvswitch.js が 1 分ほどで読み直す（レース中は終わってから）。書くのはマスター（店舗の保存）だけ */
  const STRIPS = [['crowd', '観客'], ['signs', '看板'], ['props', '小物（パラソル・旗・のぼり・飾り）'], ['trees', '木'], ['buildings', '建物・スタンド'], ['backdrop', '背景（観覧車・飛行船・遠くの景色）']];
  const STRIP_A = { crowd: true, signs: true, props: true, trees: false, buildings: false, backdrop: false };
  const STRIP_B = { crowd: true, signs: true, props: true, trees: true, buildings: true, backdrop: true };
  const stripOf = (st) => { const v = st && st.tvStrip, o = {}; STRIPS.forEach(([k]) => { o[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof v[k] === 'boolean' ? v[k] : STRIP_A[k]; }); return o; };
  const sameStrip = (a, b) => STRIPS.every(([k]) => !!a[k] === !!b[k]);
  const stripName = (o) => (sameStrip(o, STRIP_A) ? 'A案' : sameStrip(o, STRIP_B) ? 'B案' : 'カスタム');
  const STRIP_NOTE = '削ると、その場所を使う演出は出ません（結果は変わりません）';
  /* 削るものの欄: where = 'row'（テレビのタブの店の行。押すとすぐ保存）／'edit'（店舗の編集。保存ボタンで） */
  function stripBox(id, name, o, where) {
    const row = where === 'row', pre = (p, label, cur) => '<button type="button" class="btn xs ghost' + (cur ? ' on' : '') + '" data-act="' + (row ? 'strip-preset' : 'sstrip-preset') + '" data-id="' + esc(id) + '" data-p="' + p + '" aria-pressed="' + cur + '">' + label + '</button>';
    return '<div class="tvstrip" data-strip="' + esc(id) + '"' + (where === 'edit-hidden' ? ' hidden' : '') + ' role="group" aria-label="' + esc(name) + 'の最もなめらかで削るもの"><div class="sh"><b>削るもの</b><small>最もなめらか のとき・いま ' + stripName(o) + '</small></div>' +
      '<div class="ck">' + STRIPS.map(([k, nm]) => '<label><input type="checkbox" ' + (row ? 'data-strip-ck="' + esc(id) + '"' : 'id="sstrip-' + k + '"') + ' data-k="' + k + '"' + (o[k] ? ' checked' : '') + '><span>' + esc(nm) + '</span></label>').join('') + '</div>' +
      '<div class="pre">' + pre('a', 'A案（観客と看板と小物を削る・建物は残す）', sameStrip(o, STRIP_A)) + pre('b', 'B案（全部削る）', sameStrip(o, STRIP_B)) + '</div>' +
      '<p class="hint">' + STRIP_NOTE + '</p></div>';
  }
  /* [値, 名前, ひとこと, テレビの行の短い名前]。'lite'（2026-10-28 オーナー: 渋谷のテレビは「なめらか優先」でもカクカクする）は管理画面だけで選べる（スタッフのスマホ・casa SLOT のスタッフの画面は 3 択のまま） */
  /* 'min'（2026-10-28 オーナー: さらになめらかでもカクカクする弱い Fire TV 向け）も管理画面だけ */
  const QUALS = [['min', '最もなめらか（演出なし）', '会場の飾り・観客・看板をなくして一番軽く。木や旗の演出は出ません', '最もなめらか'], ['lite', 'さらになめらか（最軽量）', '動きが重いテレビ向け。画面は少し粗くなります', 'さらになめらか'], ['auto', 'なめらか優先', '重いときは自動で少し粗くして、動きをなめらかに'], ['', '標準', 'ふだんはこれ。細かさはそのまま'], ['max', 'きれい優先', '影までくっきり。動きがカクカクすることがあります']];
  const qOf = (st) => (st && (st.tvQuality === 'min' || st.tvQuality === 'lite' || st.tvQuality === 'auto' || st.tvQuality === 'max') ? st.tvQuality : '');
  const qName = (q) => (q === 'min' ? '最もなめらか（演出なし）' : q === 'lite' ? 'さらになめらか（最軽量）' : q === 'auto' ? 'なめらか優先' : q === 'max' ? 'きれい優先' : '標準');
  function viewStores() {
    const S = cfg.stores;
    return '<div class="panel" id="storePanel"><h3>店舗（名前・暗証番号）<span class="sp"></span><button class="btn sm ghost" data-act="cfg-reload">最新の情報にする</button></h3>' +
      (S.length ? '<div class="list">' + S.map((s) => {
        const x = sset(s);
        return '<div class="item"><div class="name">' + esc(s.name) + (x.test ? ' <span class="chip test">テストモード</span>' : '') + ' <span class="chip' + (x.tvGame === 'derby' ? ' on' : '') + '">テレビ: ' + gameName(x.tvGame) + '</span>' + (x.tvQuality ? ' <span class="chip">画質: ' + qName(x.tvQuality) + '</span>' : '') +
          '<small>暗証番号 ' + esc(s.pin) + '・結果を見せる時間 ' + x.resultSec + '秒</small></div>' +
          '<button class="btn sm ghost" data-act="store-edit" data-id="' + esc(s.id) + '">変える</button></div>';
      }).join('') + '</div>' : '<div class="empty">まだ店舗がありません</div>') +
      '<div class="acts l"><button class="btn ghost" data-act="store-new">＋ 店舗を追加</button></div></div>';
  }
  /* テレビ: 店ごとに 1 行（店名 › ・SLOT|DERBY・読み込み直す・画質）＋全店舗の読み込み直し＋進行役のテレビ＋畳んだリンク */
  function viewTvPanel() {
    const S = cfg.stores;
    const link = (label, href) => '<div class="lnk"><b>' + esc(label) + ' <button type="button" class="btn xs ghost" data-act="copy" data-copy="' + esc(new URL(href, location.href).href) + '">コピー</button></b><a href="' + esc(href) + '" target="_blank">' + esc(href) + '</a></div>';
    return '<div class="panel" id="tvPanel"><h3>テレビを切り替える</h3>' +
      '<p class="hint">ふだんは DERBY のまま。SLOT にしていても、<b>投票が始まると自動で DERBY</b> になります（遊んでいる途中なら終わってから）。</p>' +
      (S.length ? S.map((s) => {
        const g = sset(s).tvGame;
        const x0 = sset(s);
        return '<div class="tvrow' + (x0.tvQuality === 'min' ? ' hasstrip' : '') + '" data-store="' + esc(s.id) + '"><button type="button" class="nm" data-act="store-edit" data-id="' + esc(s.id) + '" aria-label="' + esc(s.name) + 'の設定を開く" title="店舗の設定を開く">' + esc(s.name) + '<i aria-hidden="true">›</i>' + (sset(s).test ? '<span class="chip test">テスト</span>' : '') + '<span class="tvnow" data-g="' + g + '">テレビ: ' + gameName(g) + '</span></button>' +
          '<div class="seg" role="group" aria-label="' + esc(s.name) + 'のテレビに映すゲーム">' + ['slot', 'derby'].map((v) => '<button type="button" data-act="tvgame-set" data-id="' + esc(s.id) + '" data-v="' + v + '" class="' + (g === v ? 'on' : '') + '" aria-pressed="' + (g === v) + '">' + (v === 'derby' ? 'DERBY' : 'SLOT') + '</button>').join('') + '</div>' +
          '<button class="btn sm ghost" data-act="tv-reload" data-store="' + esc(s.id) + '" aria-label="' + esc(s.name) + 'のテレビを読み込み直す">読み込み直す</button>' +
          '<div class="tvq"><span>画質</span><div class="seg q5r" role="group" aria-label="' + esc(s.name) + 'のテレビの画質">' + QUALS.map(([v, nm, , short]) => '<button type="button" data-act="tvq-set" data-id="' + esc(s.id) + '" data-v="' + v + '" class="' + (sset(s).tvQuality === v ? 'on' : '') + '" aria-pressed="' + (sset(s).tvQuality === v) + '"' + (short ? ' title="' + nm + '" aria-label="' + nm + '"' : '') + '>' + (short || nm) + '</button>').join('') + '</div></div>' + (x0.tvQuality === 'min' ? stripBox(s.id, s.name, x0.tvStrip, 'row') : '') + '</div>';
      }).join('') : '<div class="empty">まだ店舗がありません（下の「＋ 店舗を追加」）</div>') +
      (S.length ? '<p class="hint tvqhint">画質は casa DERBY を映しているときのもの。最もなめらか＝さらになめらかでも重いテレビ向け。会場の飾り・観客・看板なし（木や旗の演出も出ません）／さらになめらか＝動きが重いテレビ向け。画面は少し粗くなります／なめらか優先＝重いときは自動で少し粗く／きれい優先＝動きがカクカクすることがあります。1 分ほどで反映（レース中は終わってから）。</p>' : '') +
      (S.length > 1 ? '<div class="acts l tvall"><button class="btn sm ghost" data-act="tv-reload" data-store="">全店舗のテレビを読み込み直す</button></div>' : '') +
      viewPair() +
      '<details class="fold conn" id="connFold"' + (connOpen ? ' open' : '') + '><summary>テレビ・スマホ・スタッフ画面のリンク</summary><div class="in">' +
      S.map((s) => '<details class="fold"><summary>' + esc(s.name) + '</summary><div class="in">' + link('テレビ用', tvUrl(s)) + link('お客様用', 'bet.html?store=' + encodeURIComponent(s.id)) + link('スタッフ用', 'staff.html?store=' + encodeURIComponent(s.id)) + '</div></details>').join('') +
      (cfg.tvKey ? '<p class="hint">テレビ用のリンクはお客さんに見せないでください。</p>' : '') +
      (isFs() ? '<p class="hint">テレビ用アカウントは最初に 1 回だけ作ります。</p>' : '') +
      '<div class="acts l">' + (isFs() ? '<button class="btn sm ghost" data-act="tvacct-new">テレビ用アカウントを作る</button>' : '') + (cfg.tvKey ? '<button class="btn sm ghost" data-act="tvkey-new">テレビのリンクを作り直す（漏れたとき）</button>' : '') + '</div>' +
      '</div></details></div>';
  }
  /* ---------- 進行役のテレビ: パスワードを打たずに、ここで 1 タップ ----------
     名乗っているテレビ（7 日以内に連絡）の一覧と「進行役にする」。押すとそのテレビの上の帯に 4 けたの数字が出る → この画面の数字と同じなら OK。
     進行役は 1 台だけ（前のテレビは外れる）。Web デモでは出さない（デモのテレビはデモの決める係で動く） */
  const pairOk = () => !(window.DERBY_FIREBASE && window.DERBY_FIREBASE.demo) && !!A && typeof A.tvs === 'function';
  const kindName = (k) => (k === 'casatv' ? 'Fire TV' : 'ブラウザ');
  const agoTxt = (ms) => { const m = Math.floor(Math.max(0, ms) / 60000); return m < 2 ? 'たった今' : m < 60 ? m + '分前' : m < 1440 ? Math.floor(m / 60) + '時間前' : Math.floor(m / 1440) + '日前'; };
  function tvLabels(tvs) { // 同じ店に何台もあるときは「上野のテレビ 2」（新しく連絡した順）
    const n = {}, out = {};
    tvs.forEach((x) => { n[x.store] = (n[x.store] || 0) + 1; });
    const seen = {};
    tvs.forEach((x) => { seen[x.store] = (seen[x.store] || 0) + 1; out[x.id] = storeName(x.store) + 'のテレビ' + (n[x.store] > 1 ? ' ' + seen[x.store] : ''); });
    return out;
  }
  /* テレビの調子（2026-10-29。v2/tvhealth.js の label）: テレビ 1 台ぶん。大きな点数（電波・なめらかさ）＋言葉＋小さな細かい数字。
     悪い＝赤・ふつう＝黄。h が無い（古い版のテレビ）は「情報なし（古い版）」 */
  const TH = () => window.DerbyTvHealth || null;
  function healthHtml(x) {
    const T = TH(); if (!T) return '';
    let hh = T.clean ? T.clean(x.h) : x.h; // 2026-12-05 5 回目: 名乗りの調子（h）は誰でも書ける。形の合わない物は「情報なし」として扱う（中の文字を画面に入れない）
    /* 5 回目の穴探し: 「進行役」「予備」の字は、テレビが書いた h.r ではなく管理画面が読んだ本当の役（derbyDeciders）から出す（にせのテレビが自称できないように） */
    if (hh && typeof hh === 'object') { const pd = pairData || {}, role = pd.decider && pd.decider.id === x.id ? 'p' : (pd.backups || []).some((b) => b.id === x.id) ? 'b' : ''; hh = Object.assign({}, hh, { r: role }); }
    const L = T.label(hh);
    if (!L.has) return '<div class="tvh none"><small>' + esc(L.text) + '</small></div>';
    const big = (lv, n, word, name, title) => '<span class="sc lv-' + lv + '"' + (title ? ' title="' + esc(title) + '"' : '') + '><b>' + (n == null ? '—' : n) + '<i>点</i></b><small>' + esc(name) + ' ' + esc(word) + '</small></span>';
    const r = L.race;
    return '<div class="tvh">' + big(L.sig.lv, L.sig.score, L.sig.word, '電波', '直近 5 分') + (L.sig.cut ? '<span class="chip cut">切れていた</span>' : '') +
      (r ? big(r.lv, r.score, r.word, 'なめらかさ', '直近のレース') + (r.avgN > 1 ? '<span class="avg">直近 ' + r.avgN + ' レースの平均 <b>' + r.avg + '点</b></span>' : '') : '<span class="sc lv-none"><b>—</b><small>なめらかさ まだレースなし</small></span>') +
      '<small class="hd">' + esc(L.net) + (r ? '<br>' + esc(r.text) + (r.last.off ? '・レース中に切れていた ' + esc(Number(r.last.off) || 0) + '秒' : '') : '') + '<br>' + esc(L.vid) + '</small></div>';
  }
  function healthStores(tvs) { // 店ごとの 1 行（いちばん悪いテレビに合わせる）
    const T = TH(); if (!T) return '';
    const by = {}; tvs.forEach((x) => { (by[x.store] = by[x.store] || []).push(x.h); });
    const rows = Object.keys(by).map((sid) => { const s = T.storeLine(by[sid]); if (!s) return ''; return '<div class="hsrow"><b>' + esc(storeName(sid)) + '</b><span class="lv-' + s.sigLv + '">電波 ' + (s.sig == null ? '—' : s.sig + '点 ' + s.sigWord) + '</span>' + (s.cut ? '<span class="lv-bad">切れていた</span>' : '') + '<span class="lv-' + s.smoothLv + '">なめらかさ ' + (s.smooth == null ? '—' : s.smooth + '点 ' + s.smoothWord) + '</span></div>'; }).join('');
    return rows ? '<div class="hstores"><small>店ごとの調子（いちばん悪いテレビ）</small>' + rows + '</div>' : '';
  }
  function viewPair() {
    if (!pairOk()) return '';
    const P = pairData, head = '<div class="phd"><b>進行役のテレビ</b><small>結果を決めて進める役（1 台）と予備</small><span class="sp"></span><button type="button" class="btn xs ghost" data-act="pair-reload">最新にする</button></div>';
    if (!P) return '<div class="pair" id="pairBox">' + stallHtml() + head + '<div class="hint">' + (pairErr ? esc(pairErr) : '読み込み中…') + '</div></div>';
    const t = P.now || now(), tvs = P.tvs || [], lab = tvLabels(tvs), d = P.decider, STALE = 12 * 60000;
    const bk = new Set((P.backups || []).map((x) => x.id)), canBk = Array.isArray(P.backups);
    const fireNew = (P.fireTvs || []).filter((id) => !bk.has(id) && !(d && d.id === id)).length;
    const dName = d ? lab[d.id] || storeName(d.store) + 'のテレビ' : '';
    const nowLine = d
      ? '<div class="pnow">いま <b>' + esc(dName) + '</b> <small class="' + (d.seen && t - d.seen < STALE ? '' : 'warn') + '">' + (d.seen ? (t - d.seen < STALE ? (t - d.seen < 120000 ? '連絡あり' : agoTxt(t - d.seen) + 'に連絡') : '連絡がありません（' + agoTxt(t - d.seen) + '）') : '連絡がありません') + '</small><button type="button" class="btn xs ghost" data-act="pair-stop">やめる</button></div>'
      : '<div class="pnow">いま <b>なし</b>' + (P.lock && P.lock.kind === 'account' ? ' <small>パスワードのテレビ（' + esc(storeName(P.lock.store)) + '）が進めています</small>' : '') + '</div>';
    const apv = P.approvals === true; // 2026-11-21（G1）: 許可したテレビだけが進行役・予備・QR の合言葉を使える（Firestore 版）
    const rows = tvs.map((x) => {
      const me = d && d.id === x.id, old = t - x.at >= STALE, isB = bk.has(x.id);
      const okc = apv ? (x.ok ? '<span class="chip">許可ずみ</span>' : '<span class="chip' + (me || isB ? ' warn' : '') + '">' + (me || isB ? '未許可（確かめて許可してください）' : '未許可') + '</span>') : '';
      const okb = apv ? (x.ok ? '<button type="button" class="btn sm ghost" data-act="tv-unok" data-id="' + esc(x.id) + '">許可を外す</button>' : '<button type="button" class="btn sm" data-act="tv-ok" data-id="' + esc(x.id) + '">許可する</button>') : '';
      return '<div class="prow' + (me ? ' me' : '') + (isB ? ' bk' : '') + '" data-tv="' + esc(x.id) + '"><span class="nm">' + esc(lab[x.id]) + '<small' + (old ? ' class="old"' : '') + '>' + kindName(x.kind) + '・' + agoTxt(t - x.at) + '</small>' + healthHtml(x) + '</span>' +
        (isB ? '<span class="chip bkc">予備</span>' : '') + okc +
        (me ? '<span class="chip on">進行役</span>' : '<button type="button" class="btn sm ghost" data-act="pair-set" data-id="' + esc(x.id) + '">進行役にする</button>' +
          (canBk && (!apv || x.ok || isB) ? '<button type="button" class="btn sm ghost" data-act="bk-set" data-id="' + esc(x.id) + '" data-on="' + (isB ? '0' : '1') + '">' + (isB ? '予備をやめる' : '予備にする') + '</button>' : '')) + okb + '</div>';
    }).join('');
    /* いま進めているテレビ（鍵）と最後のエラー（2026-10-28） */
    const li = P.lockInfo, liLine = li && (li.lastErr || (li.until && li.until <= t)) ? '<p class="hint plock">' + (li.until && li.until > t ? 'いま進めている: ' + esc(li.uid && lab[li.uid] ? lab[li.uid] : storeName(li.store) + 'のテレビ') + (li.role === 'backup' ? '（予備）' : '') : '最後に進めていた: ' + esc(li.uid && lab[li.uid] ? lab[li.uid] : li.store ? storeName(li.store) + 'のテレビ' : '—') + '（' + agoTxt(t - (li.lastTickAt || li.at || t)) + '）') + (li.lastErr ? '・最後のエラー ' + esc(String(li.lastErr).slice(0, 80)) + (li.lastErrAt ? '（' + hms(li.lastErrAt).slice(0, 5) + '）' : '') : '') + '</p>' : '';
    const liveB = li && li.until > t && li.role === 'backup' ? '<p class="hint plock warn">いまは予備のテレビが進めています（進行役のテレビが戻ると自動で替わります）</p>' : '';
    return '<div class="pair" id="pairBox">' + stallHtml() + head + nowLine + liveB + liLine + (rows ? healthStores(tvs) + '<div class="plist">' + rows + '</div>' : '<div class="hint">テレビがまだありません。DERBY のテレビをつけると、ここに出ます。</div>') +
      (canBk && fireNew ? '<div class="acts l"><button type="button" class="btn sm ghost" data-act="bk-all">全店の Fire TV を予備にする（' + fireNew + ' 台）</button></div>' : '') +
      '<p class="hint" style="margin:6px 0 0">進行役のテレビは DERBY のままにしてください（SLOT だとレースが進みません）。' + (canBk ? '予備のテレビは、進行役が止まると 1〜2 分で自動で代わりに進めます。' + (apv ? '「許可する」を押した Fire TV は、管理画面を開くと自動で予備に入ります（許可していないテレビは何もできません）。' : '新しくつながった Fire TV は、管理画面を開くと自動で予備に入ります。') : '') + '</p></div>';
  }
  /* 進行役のテレビが止まっている知らせ（2026-10-28）: 今日のタブの見出しの下と、テレビのタブの進行役の枠の上。赤い帯 */
  function stallHtml() { const h = healthData; return h && h.stall && h.text ? '<div class="err stallmsg" id="stallMsg" role="alert">' + esc(h.text) + '</div>' : ''; }
  /* 2026-11-14 オーナー「渋谷が 12:00 のレース投票できない」: 進行役（上野）が朝に止まり、予備が 5〜9 日前の古いテレビだけだったので誰も代われず、その日のレースが作られなかった。
     管理画面を開いている間（今日のタブの見回りと一緒に 10 分に 1 回）、2 日以内につながった Fire TV で進行役でも予備でもないものを自動で予備に入れる。
     テレビが自分で予備になる道は作らない（決まりで derbyDeciders はマスターだけが書く＝誰でも進行役になれないように）。手で「予備をやめる」を押したテレビはこの端末では戻さない */
  const BK_SKIP = 'casa.derby.bkSkip';
  function bkSkip(id, on) { try { const a = JSON.parse(localStorage.getItem(BK_SKIP) || '[]').filter((x) => x !== id); if (on) a.push(id); localStorage.setItem(BK_SKIP, JSON.stringify(a.slice(-50))); } catch (e) { /* noop */ } }
  let autoBkAt = 0;
  async function autoBackups() {
    if (!pairOk() || typeof A.setBackup !== 'function' || Date.now() - autoBkAt < 10 * 60000) return;
    if (C && C.usage && C.usage.mode !== 'normal') return; // 読み取りの枠（2026-11-25）: 節約・最低限のときは自動の見回りをしない（手で押すのはそのまま）
    autoBkAt = Date.now();
    let P; try { P = await api('tvs'); } catch (e) { return; }
    if (!P || !Array.isArray(P.backups)) return;
    let skip = []; try { skip = JSON.parse(localStorage.getItem(BK_SKIP) || '[]'); } catch (e) { /* noop */ }
    const t = P.now || now(), have = new Set(P.backups.map((x) => x.id).concat(P.decider ? [P.decider.id] : []));
    const add = (P.tvs || []).filter((x) => x.kind === 'casatv' && (P.approvals !== true || x.ok === true) /* 許可したテレビだけ（2026-11-21 G1） */ && t - x.at < 2 * 86400000 && !have.has(x.id) && skip.indexOf(x.id) < 0);
    if (!add.length) return;
    const lab = tvLabels(P.tvs || []), done = [];
    for (const x of add) { try { await api('setBackup', x.id, true); done.push(lab[x.id] || storeName(x.store) + 'のテレビ'); } catch (e) { /* 次の見回りで */ } }
    if (done.length) { toast(done.join('・') + 'を予備にしました（進行役が止まったら代わります）'); pairData = null; if (tab === 'tv' && !editStore) loadPair(); }
  }
  async function loadHealth() {
    if (!pairOk() || typeof A.health !== 'function') return;
    autoBackups();
    const before = JSON.stringify(healthData && healthData.text);
    try { healthData = await api('health'); healthAt = Date.now(); } catch (e) { return; }
    if (JSON.stringify(healthData && healthData.text) === before) return;
    const el = $('stallMsg'), html = stallHtml();
    if (tab === 'races') { if (el) { if (html) el.outerHTML = html; else el.remove(); } else if (html) { const h = document.querySelector('#racePanel > h3'); if (h) h.insertAdjacentHTML('afterend', html); } }
    if (tab === 'tv' && !editStore) { const box = $('pairBox'); if (box) box.outerHTML = viewPair(); }
  }
  async function bkSet(btn) {
    const id = btn.dataset.id, on = btn.dataset.on === '1', name = tvLabels((pairData && pairData.tvs) || [])[id] || 'テレビ';
    btn.disabled = true;
    try { await api('setBackup', id, on); bkSkip(id, !on); toast(name + (on ? 'を予備にしました' : 'の予備をやめました')); } catch (e) { toast('失敗しました: ' + errText(e)); }
    pairData = null; loadPair();
  }
  async function bkAll(btn) {
    btn.disabled = true;
    try { const r = await api('setBackupsAll'); toast(r && r.added && r.added.length ? 'Fire TV ' + r.added.length + ' 台を予備にしました' : '予備にする Fire TV はありませんでした'); } catch (e) { toast('失敗しました: ' + errText(e)); }
    pairData = null; loadPair();
  }
  async function loadPair() {
    const my = ++pairSeq;
    loadHealth();
    try { const r = await api('tvs'); if (my !== pairSeq) return; pairData = r || { tvs: [] }; pairErr = ''; }
    catch (e) { if (my !== pairSeq) return; pairErr = errText(e); pairData = null; }
    if (tab === 'tv' && !editStore) { const box = $('pairBox'); if (box) box.outerHTML = viewPair(); }
  }
  /* 確認の窓を開いている間（2026-12-05 4 回目）: 管理画面のくじの数字（r.askCode）をテレビがまだ書き戻していなければ、1.5 秒ごとにテレビの数字を読み直し、
     書き戻しが届いたらくじの数字に差し替える（新しい版のテレビは、くじの数字を先に画面に出している）。古い版のテレビは書き戻さない＝テレビが書いた数字のまま。止める関数を返す */
  function askWatch(w, id, r, onEcho) {
    if (!r || !r.askCode || r.echo) return () => {};
    let off = false, busy = false;
    const t0 = Date.now(), MAX_MS = 3 * 60000; // 2026-12-12 読み取りの枠: テレビが数字を出しているのは 3 分（client-firestore.js の PAIR_ASK_MS）。それを過ぎたら読み直しをやめる（窓を開いたまま放置すると 1 時間 2,400 回読んでいた）。画面が裏のときも読まない
    const iv = setInterval(async () => {
      if (off || busy) return;
      if (!document.body.contains(w) || Date.now() - t0 > MAX_MS) { off = true; clearInterval(iv); return; }
      if (document.hidden) return;
      busy = true;
      try {
        const x = await api('tvAskCode', id, r.askCode);
        if (!off && x && x.echo && x.code === r.askCode) {
          off = true; clearInterval(iv); onEcho(x.code);
          const el = w.querySelector('.pcode'); if (el) el.textContent = x.code;
          w.querySelectorAll('.hint.err').forEach((h) => h.remove()); const ok = w.querySelector('[data-pa="ok"]'); if (ok) ok.disabled = false;
        }
      } catch (e) { if (e && e.code === 'not_supported') { off = true; clearInterval(iv); } } finally { busy = false; }
    }, 1500);
    return () => { off = true; clearInterval(iv); };
  }
  // 「進行役にする」: テレビに数字を出してもらい（tvAsk）、同じ数字なら OK → 進行役に（setDecider）。やめる・閉じるとテレビの数字も消す
  async function pairStart(btn) {
    const id = btn.dataset.id, x = ((pairData && pairData.tvs) || []).find((y) => y.id === id); if (!x) return;
    const name = tvLabels(pairData.tvs)[id];
    btn.disabled = true;
    let r; try { r = await api('tvAsk', id, true); } catch (e) { btn.disabled = false; toast(errText(e)); return; }
    btn.disabled = false;
    let code = (r && r.code) || x.code || '----', codeOk = /^[0-9]{4}$/.test(String(code)); // 2026-11-21 深夜: 4 けたの数字が無いときは OK を押せない（確かめずに許可しない）
    const w = document.createElement('div'); w.className = 'onceScrim'; w.id = 'pairAsk';
    w.innerHTML = '<div class="onceCard pairCard" role="dialog" aria-label="進行役の確認"><h3>' + esc(name) + 'を進行役にします</h3>' +
      '<p>' + esc(name) + 'の画面の上に出ている数字が</p><div class="pcode" id="pairCode">' + esc(code) + '</div><p>なら OK を押してください。</p>' +
      '<p class="hint">数字が出ていない・ちがうときは「やめる」。前の進行役は外れます。</p>' +
      (codeOk ? '' : '<p class="hint err">テレビの 4 けたの数字がまだ届いていません。テレビを読み込み直してから、もう一度押してください。</p>') +
      '<div class="acts"><button type="button" class="btn ghost" data-pa="no">やめる</button><button type="button" class="btn" data-pa="ok"' + (codeOk ? '' : ' disabled') + '>OK</button></div></div>';
    document.body.appendChild(w);
    const stopAsk = askWatch(w, id, r, (c) => { code = c; codeOk = true; }); // テレビの書き戻しが遅れて届いたら数字を差し替える（2026-12-05 4 回目）
    const done = await new Promise((res) => w.addEventListener('click', (e) => { const b = e.target.closest('[data-pa]'); if (b && !b.disabled) res(b.dataset.pa === 'ok' && codeOk); else if (e.target === w) res(false); }));
    stopAsk();
    w.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      if (done) { await api('setDecider', id); toast(name + 'を進行役にしました'); }
      else await api('tvAsk', id, false).catch(() => {});
    } catch (e) { toast('失敗しました: ' + errText(e)); }
    finally { w.remove(); pairData = null; loadPair(); }
  }
  /* テレビの許可（2026-11-21 G1 オーナー決定）: 「許可する」→ そのテレビに 4 けたの数字を出してもらい、同じなら OK → 許可。
     許可したテレビだけが進行役・予備・QR の合言葉・裏の設定を使える。名乗っただけ（スマホのなりすましなど）では何も付かない */
  async function tvOkStart(btn) {
    const id = btn.dataset.id, x = ((pairData && pairData.tvs) || []).find((y) => y.id === id); if (!x) return;
    const name = tvLabels(pairData.tvs)[id];
    btn.disabled = true;
    let r; try { r = await api('tvAsk', id, true); } catch (e) { btn.disabled = false; toast(errText(e)); return; }
    btn.disabled = false;
    let code = (r && r.code) || x.code || '----', codeOk = /^[0-9]{4}$/.test(String(code)); // 2026-11-21 深夜: 4 けたの数字が無いときは OK を押せない（確かめずに許可しない）
    const w = document.createElement('div'); w.className = 'onceScrim'; w.id = 'tvOkAsk';
    w.innerHTML = '<div class="onceCard pairCard" role="dialog" aria-label="テレビの許可"><h3>' + esc(name) + 'を許可します</h3>' +
      '<p>' + esc(name) + '（' + esc(kindName(x.kind)) + '）の画面の上に出ている数字が</p><div class="pcode">' + esc(code) + '</div><p>なら OK を押してください。</p>' +
      '<p class="hint">お店のテレビでないもの（数字が出ない・ちがう）は許可しないでください。許可したテレビは進行役・予備になれます。</p>' +
      (codeOk ? '' : '<p class="hint err">テレビの 4 けたの数字がまだ届いていません。テレビを読み込み直してから、もう一度押してください。</p>') +
      '<div class="acts"><button type="button" class="btn ghost" data-pa="no">やめる</button><button type="button" class="btn" data-pa="ok"' + (codeOk ? '' : ' disabled') + '>OK</button></div></div>';
    document.body.appendChild(w);
    const stopAsk = askWatch(w, id, r, (c) => { code = c; codeOk = true; }); // テレビの書き戻しが遅れて届いたら数字を差し替える（2026-12-05 4 回目）
    const done = await new Promise((res) => w.addEventListener('click', (e) => { const b = e.target.closest('[data-pa]'); if (b && !b.disabled) res(b.dataset.pa === 'ok' && codeOk); else if (e.target === w) res(false); }));
    stopAsk();
    w.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { if (done) { await api('tvApprove', id, true); toast(name + 'を許可しました'); } }
    catch (e) { toast('失敗しました: ' + errText(e)); }
    finally { await api('tvAsk', id, false).catch(() => {}); w.remove(); pairData = null; loadPair(); }
  }
  async function tvUnok(btn) {
    const id = btn.dataset.id, name = tvLabels((pairData && pairData.tvs) || [])[id] || 'テレビ', d = pairData && pairData.decider;
    if (!confirm(name + 'の許可を外しますか？\n予備・進行役からも外れます。' + (d && d.id === id ? '\nこのテレビはいま進行役です。ほかに進めるテレビがないと、レースが進まなくなります。' : ''))) return;
    btn.disabled = true;
    try { await api('tvApprove', id, false); toast(name + 'の許可を外しました'); } catch (e) { toast('失敗しました: ' + errText(e)); }
    pairData = null; loadPair();
  }
  async function pairStop() {
    const d = pairData && pairData.decider; if (!d) return;
    if (!confirm('進行役をやめますか？\nほかに進めるテレビがないと、レースが進まなくなります。')) return;
    try { await api('setDecider', null); toast('進行役をやめました'); } catch (e) { toast('失敗しました: ' + errText(e)); }
    pairData = null; loadPair();
  }
  /* テレビのゲームの切り替え: 書き込みは店舗の編集の「保存」とまったく同じ（saveStore。tvGame だけ変えて保存） */
  async function quickTvGame(b) {
    const s = cfg.stores.find((x) => x.id === b.dataset.id), v = b.dataset.v === 'derby' ? 'derby' : 'slot';
    if (!s || sset(s).tvGame === v) return;
    if (!/^\d{4,8}$/.test(s.pin)) { toast('この店舗の暗証番号を直してから切り替えてください（店名を押すと開きます）'); return; }
    if (!confirm(s.name + 'のテレビを ' + gameName(v) + ' に切り替えます。\n反映まで約 30 秒かかります（遊んでいる途中・レース中は終わってから）。' + (v === 'slot' ? '\n次のレースの投票が始まると、自動で casa DERBY に戻ります。' : ''))) return;
    main.querySelectorAll('[data-act="tvgame-set"][data-id="' + s.id + '"]').forEach((x) => { x.disabled = true; });
    editStore = { isNew: false, id: s.id, name: s.name, pin: s.pin, orig: s.settings, x: sset(s), quick: true }; editStore.x.tvGame = v;
    try { await saveStore(); toast(s.name + 'のテレビを ' + gameName(v) + ' にしました（30 秒ほどで切り替わります）'); }
    finally { editStore = null; keepScroll(render); }
  }
  /* テレビの画質: 書き込みは店舗の編集の「保存」と同じ（saveStore。tvQuality だけ変えて保存） */
  /* 削るもの（テレビのタブの店の行）: チェック・A案・B案を押すとすぐ保存（店舗の保存と同じ saveStore。tvStrip だけ変える） */
  async function quickTvStrip(id, o) {
    const s = cfg.stores.find((x) => x.id === id); if (!s) return;
    if (sameStrip(sset(s).tvStrip, o)) return;
    if (!/^\d{4,8}$/.test(s.pin)) { toast('この店舗の暗証番号を直してから変えてください（店名を押すと開きます）'); return keepScroll(render); }
    main.querySelectorAll('[data-strip="' + id + '"] input, [data-strip="' + id + '"] button').forEach((x) => { x.disabled = true; });
    editStore = { isNew: false, id: s.id, name: s.name, pin: s.pin, orig: s.settings, x: sset(s), quick: true }; editStore.x.tvStrip = Object.assign({}, o);
    try { await saveStore(); toast(s.name + 'の削るものを「' + stripName(o) + '」にしました（1 分ほどで反映。レース中は終わってから）'); }
    finally { editStore = null; keepScroll(render); }
  }
  async function quickTvQuality(b) {
    const s = cfg.stores.find((x) => x.id === b.dataset.id), v = qOf({ tvQuality: b.dataset.v });
    if (!s || sset(s).tvQuality === v) return;
    if (!/^\d{4,8}$/.test(s.pin)) { toast('この店舗の暗証番号を直してから変えてください（店名を押すと開きます）'); return; }
    if (!confirm(s.name + 'のテレビの画質を「' + qName(v) + '」にします。\n1 分ほどでテレビに反映されます（レース中は終わってから）。' + (v === 'max' ? '\nきれい優先は動きがカクカクすることがあります。' : v === 'lite' ? '\nさらになめらかは画面が少し粗くなります。' : v === 'min' ? '\n最もなめらかは会場の飾り・観客・看板が消え、木や旗の演出は出ません。' : ''))) return;
    main.querySelectorAll('[data-act="tvq-set"][data-id="' + s.id + '"]').forEach((x) => { x.disabled = true; });
    editStore = { isNew: false, id: s.id, name: s.name, pin: s.pin, orig: s.settings, x: sset(s), quick: true }; editStore.x.tvQuality = v;
    try { await saveStore(); toast(s.name + 'のテレビの画質を「' + qName(v) + '」にしました（1 分ほどで反映。レース中は終わってから）'); }
    finally { editStore = null; keepScroll(render); }
  }
  const isFs = () => !!(C && C.backend === 'firestore'); /* Firestore 版（本番）。模擬クラウドでは出さないもの用 */
  /* テレビ用アカウントを作る（Firestore 版だけ）: パスワードはこのブラウザの中で作り（crypto.getRandomValues）、Firebase に登録したら
     1 回だけ画面に出す。保存・送信・記録はしない（閉じたら変数ごと捨てる） */
  async function createTvAccount(btn) {
    if (!isFs()) return;
    if (!confirm('テレビ用アカウントを作ります。\nパスワードは 1 回だけ表示されます。テレビに入れる準備ができてから押してください。')) return;
    if (!window.DerbyCore || !DerbyCore.genTvPassword || !(window.crypto && crypto.getRandomValues)) { toast('このブラウザでは作れません'); return; }
    let pw = DerbyCore.genTvPassword((n) => crypto.getRandomValues(new Uint8Array(n)), 20);
    btn.disabled = true;
    try { await api('createTvAccount', pw); showTvPassword(pw); }
    catch (e) { if (e && e.code === 'tv_exists') showTvNote(e.message); else toast(errText(e)); }
    finally { pw = null; btn.disabled = false; }
  }
  function tvModal(html) {
    const w = document.createElement('div'); w.className = 'onceScrim'; w.innerHTML = '<div class="onceCard">' + html + '<div class="acts"><button class="btn" data-once="close">閉じる</button></div></div>';
    w.addEventListener('click', (e) => { const b = e.target.closest('[data-once]'); if (!b) return; if (b.dataset.once === 'close') { w.remove(); return; } const v = b.dataset.copy || ''; const done = () => { b.textContent = 'コピーしました'; setTimeout(() => { b.textContent = 'コピー'; }, 1500); }; try { navigator.clipboard.writeText(v).then(done, () => toast('コピーできませんでした。手で書き写してください')); } catch (err) { toast('コピーできませんでした。手で書き写してください'); } });
    document.body.appendChild(w); return w;
  }
  function showTvNote(msg) { tvModal('<h3>テレビ用アカウント</h3><p>' + esc(msg) + '</p>'); }
  function showTvPassword(pw) {
    const row = (label, v) => '<div class="onceRow"><small>' + esc(label) + '</small><code>' + esc(v) + '</code><button class="btn xs ghost" data-once="copy" data-copy="' + esc(v) + '">コピー</button></div>';
    const urls = cfg.stores.map((s) => row(s.name + '（' + s.id + '）のテレビ', new URL('../index.html?store=' + encodeURIComponent(s.id) + '&tvkey=' + encodeURIComponent(pw), location.href).href)).join('');
    tvModal('<h3>テレビ用アカウントを作りました</h3><p class="onceWarn">この画面を閉じると二度と表示されません。テレビに入れたら控えを安全な場所に</p>' +
      row('テレビ用のパスワード', pw) + urls +
      '<p class="hint">ブラウザのテレビは、上の URL を 1 回開けば覚えます。casa SLOT のアプリのテレビは、casa DERBY の画面で「戻る」を長押し（約 2 秒）してパスワードを入れます。</p>');
  }
  // テレビの URL（模擬クラウドは合言葉 tvkey= つき。店ごとの合言葉があればそちら）
  function tvUrl(s) { const k = s.tvKey || cfg.tvKey; return '../index.html?store=' + encodeURIComponent(s.id) + (k ? '&tvkey=' + encodeURIComponent(k) : ''); }
  function viewStoreEdit() {
    const s = editStore, x = s.x;
    const scene = (k, label, hint) => '<div class="row"><div class="lbl">' + label + '<small>' + hint + '</small></div>' +
      '<label class="check" style="padding:0"><input type="checkbox" id="sc-' + k + '"' + (x.scenes[k] ? ' checked' : '') + '> 出す</label>' +
      '<div class="stepper" data-k="ss-' + k + '" data-min="0" data-max="120" data-step="1"><button type="button" data-act="st" data-d="-1">◀</button><input class="pv" type="number" id="n-ss-' + k + '" value="' + x.sceneSec[k] + '"><i>秒</i><button type="button" data-act="st" data-d="1">▶</button></div></div>';
    const other = x.modes.length || x.test || ['paddock', 'gate', 'replay'].some((k) => !x.scenes[k]); // 初期値から変えてあれば「その他の設定」を開いておく
    return '<div class="backbar"><button class="btn sm ghost" data-act="store-cancel">← 戻る</button><h2>' + (s.isNew ? '店舗を追加' : esc(s.name) + 'の設定') + '</h2></div>' +
      /* テレビのゲーム（いちばん上）。見えるのは 2 択のボタン、保存される値は下の select（#stvgame）と同じ */
      '<div class="panel"><h3>テレビに映すゲーム</h3>' +
      '<div class="seg big" id="stvseg" role="group" aria-label="テレビに映すゲーム">' + ['slot', 'derby'].map((v) => '<button type="button" data-act="sg-tv" data-v="' + v + '" class="' + (x.tvGame === v ? 'on' : '') + '" aria-pressed="' + (x.tvGame === v) + '">' + gameName(v) + '</button>').join('') + '</div>' +
      '<select id="stvgame" class="vh" aria-hidden="true" tabindex="-1"><option value="slot"' + (x.tvGame !== 'derby' ? ' selected' : '') + '>casa SLOT</option><option value="derby"' + (x.tvGame === 'derby' ? ' selected' : '') + '>casa DERBY</option></select>' +
      '<p class="hint" style="margin-bottom:0">保存すると約 30 秒で切り替わります。投票が始まると自動で casa DERBY になります。</p></div>' +
      /* テレビの画質。見えるのは 5 択のボタン、保存される値は下の select（#stvq） */
      '<div class="panel"><h3>テレビの画質 <small class="qsub">casa DERBY を映しているとき</small></h3>' +
      '<div class="seg big q3 q4 q5" id="stvqseg" role="group" aria-label="テレビの画質">' + QUALS.map(([v, nm]) => '<button type="button" data-act="sg-q" data-v="' + v + '" class="' + (x.tvQuality === v ? 'on' : '') + '" aria-pressed="' + (x.tvQuality === v) + '">' + nm + '</button>').join('') + '</div>' +
      '<select id="stvq" class="vh" aria-hidden="true" tabindex="-1">' + QUALS.map(([v, nm]) => '<option value="' + v + '"' + (x.tvQuality === v ? ' selected' : '') + '>' + nm + '</option>').join('') + '</select>' +
      stripBox(s.id || 'new', s.name || '新しい店舗', x.tvStrip, x.tvQuality === 'min' ? 'edit' : 'edit-hidden') +
      '<ul class="qnotes">' + QUALS.map(([, nm, note]) => '<li><b>' + nm + '</b>' + note + '</li>').join('') + '</ul>' +
      '<p class="hint" style="margin-bottom:0">保存すると 1 分ほどでテレビに反映されます（レース中は終わってから）。</p></div>' +
      '<div class="panel"><h3>名前と暗証番号</h3>' +
      '<div class="grid2"><label class="f"><span>店舗名</span><input type="text" id="sname" value="' + esc(s.name) + '" maxlength="20"></label>' +
      (s.isNew ? '<label class="f"><span>店舗ID（英小文字・数字。あとから変えられません）</span><input type="text" id="sid" value="' + esc(s.id) + '" maxlength="20" placeholder="例: ikebukuro" autocapitalize="off"></label>' : '') +
      '<label class="f"><span>スタッフ画面の暗証番号（数字 4〜8 桁）</span><input type="text" id="spin" value="' + esc(s.pin) + '" inputmode="numeric" maxlength="8" autocomplete="off"></label></div>' +
      '</div>' +
      '<div class="panel"><h3>時間</h3>' +
      stepRow('結果を見せる時間', 'テレビに結果と当たった人を出しておく長さ', 'resultSec', x.resultSec, '秒', 10, 1800, 10) +
      '<p class="hint" style="margin-bottom:0">投票の時間は全店同じです（「調整」で変えます）。</p>' +
      '</div>' +
      '<div class="panel"><details class="fold" id="sother" style="border-top:0;margin:0"' + (other ? ' open' : '') + '><summary>テレビの画面・始め方・テスト <small>' + esc('テスト ' + (x.test ? 'ON' : 'OFF') + '・画面 ' + ['paddock', 'gate', 'replay'].filter((k) => x.scenes[k]).length + '/3・' + modeName(x.modeDefault) + (x.modes.length ? '＋時間帯 ' + x.modes.length : '')) + '</small></summary><div class="in">' +
      '<h4 class="sumh">テレビに出す画面</h4><p class="hint">長さを変えても走り出す時刻は変わりません。</p>' +
      scene('paddock', 'パドック', '投票中の馬の紹介') + scene('gate', 'ゲートイン', '走り出す前') + scene('replay', 'リプレイ', 'ゴールのあと') +
      '<h4 class="sumh">レースの始め方</h4><p class="hint">時間帯ごとに変えられます（例 22:00〜02:00）。</p>' +
      '<div class="tbl"><table class="tt-rows"><tr><th>開始</th><th>終了</th><th>始め方</th><th></th><th></th></tr>' +
      x.modes.map((m) => '<tr data-mk="' + m.k + '"><td><input type="time" data-mf="from" value="' + esc(m.from) + '"></td><td><input type="time" data-mf="to" value="' + esc(m.to) + '"></td><td><select data-mf="mode">' + MODES.map((o) => '<option value="' + o[0] + '"' + (m.mode === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></td><td class="msg"></td><td class="ops"><button type="button" class="icon del" data-act="mode-del" data-k="' + m.k + '" aria-label="この時間帯を消す">×</button></td></tr>').join('') +
      '</table></div>' +
      '<div class="acts l"><button type="button" class="btn sm ghost" data-act="mode-add">＋ 時間帯を追加</button></div>' +
      '<label class="f"><span>上の時間帯以外</span><select id="smodedef">' + MODES.map((o) => '<option value="' + o[0] + '"' + (x.modeDefault === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></label>' +
      '<h4 class="sumh">テストモード</h4><p class="hint">ON の間は集計に数えません（テレビとスマホに「TEST」）。</p>' +
      '<label class="check"><input type="checkbox" id="stest"' + (x.test ? ' checked' : '') + '> テストモード</label>' +
      '</div></details></div>' +
      (s.isNew ? '' : '<details class="fold" style="margin-top:18px"><summary>店舗を削除する</summary><div class="in danger-zone" style="margin-top:0">店舗をやめるとき<button class="btn sm danger" data-act="store-del">この店舗を削除</button></div></details>') +
      '<div class="savebar"><div class="msg" id="smsg"></div>' +
      '<button class="btn ghost" data-act="store-cancel">戻る</button><button class="btn" data-act="store-save" id="ssave">保存</button></div>';
  }
  // テレビのゲーム・画質の選択ボタンを select に合わせて塗り直す
  function paintStripEdit() { const box = main.querySelector('#stvqseg ~ .tvstrip'); if (!box) return; const o = {}; STRIPS.forEach(([k]) => { o[k] = !!($('sstrip-' + k) || {}).checked; }); const sm = box.querySelector('.sh small'); if (sm) sm.textContent = '最もなめらか のとき・いま ' + stripName(o); box.querySelectorAll('[data-act="sstrip-preset"]').forEach((b) => { const on = sameStrip(o, b.dataset.p === 'b' ? STRIP_B : STRIP_A); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); }
  function paintQSeg() { const sel = $('stvq'); if (!sel) return; { const sb = main.querySelector('#stvqseg ~ .tvstrip'); if (sb) sb.hidden = sel.value !== 'min'; } main.querySelectorAll('[data-act="sg-q"]').forEach((b) => { const on = b.dataset.v === sel.value; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); }
  function paintTvSeg() { const sel = $('stvgame'); if (!sel) return; main.querySelectorAll('[data-act="sg-tv"]').forEach((b) => { const on = b.dataset.v === sel.value; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); }
  // 画面の入力を editStore に読み込む（行の追加・削除で作り直す前と、保存の前）。「テレビ」の 1 タップの切り替え（quick）は画面に欄がないので読まない
  function captureStore() {
    const s = editStore, x = s.x;
    if (s.quick) return;
    if ($('sname')) s.name = $('sname').value;
    if ($('sid')) s.id = $('sid').value.trim();
    if ($('spin')) s.pin = $('spin').value.trim();
    if ($('n-resultSec')) x.resultSec = Number($('n-resultSec').value);
    ['paddock', 'gate', 'replay'].forEach((k) => { if ($('sc-' + k)) x.scenes[k] = $('sc-' + k).checked; if ($('n-ss-' + k)) x.sceneSec[k] = Number($('n-ss-' + k).value); });
    main.querySelectorAll('[data-mk]').forEach((tr) => { const m = x.modes.find((y) => y.k === tr.dataset.mk); if (!m) return; tr.querySelectorAll('[data-mf]').forEach((el) => { m[el.dataset.mf] = el.value; }); });
    if ($('smodedef')) x.modeDefault = $('smodedef').value;
    if ($('stest')) x.test = $('stest').checked;
    if ($('stvgame')) x.tvGame = $('stvgame').value === 'derby' ? 'derby' : 'slot';
    if ($('stvq')) x.tvQuality = qOf({ tvQuality: $('stvq').value });
    if ($('sstrip-crowd')) { const o = {}; STRIPS.forEach(([k]) => { o[k] = !!($('sstrip-' + k) || {}).checked; }); x.tvStrip = o; }
  }
  function validateStore() {
    if (!editStore) return [];
    if (editStore.quick) return /^\d{4,8}$/.test(editStore.pin) ? [] : ['暗証番号は数字 4〜8 桁にしてください'];
    if (!$('smsg')) return [];
    captureStore();
    const s = editStore, x = s.x, errs = [];
    const mark = (el, bad) => { if (el) el.classList.toggle('bad', !!bad); };
    mark($('sname'), !s.name.trim()); if (!s.name.trim()) errs.push('店舗名を入れてください');
    if (s.isNew) {
      const bad = !/^[a-z0-9][a-z0-9_-]{1,19}$/.test(s.id), dup = cfg.stores.some((y) => y.id === s.id);
      mark($('sid'), bad || dup);
      if (bad) errs.push('店舗ID は英小文字・数字・ - _ の 2〜20 文字にしてください'); else if (dup) errs.push('その店舗ID はもう使われています');
    }
    mark($('spin'), !/^\d{4,8}$/.test(s.pin)); if (!/^\d{4,8}$/.test(s.pin)) errs.push('暗証番号は数字 4〜8 桁にしてください');
    ['resultSec', 'ss-paddock', 'ss-gate', 'ss-replay'].forEach((k) => { if (!numOk(k)) errs.push('数字の範囲を確かめてください（赤い欄）'); });
    // 回し方の時間帯: 時刻の形・開始≠終了・重なり
    const spans = [];
    x.modes.forEach((m) => {
      const tr = main.querySelector('[data-mk="' + m.k + '"]'), f = toMin(m.from), t = toMin(m.to); let msg = '';
      if (isNaN(f) || isNaN(t)) msg = '時刻を入れてください'; else if (f === t) msg = '開始と終了が同じです';
      if (!msg) { const segs = f < t ? [[f, t]] : [[f, 1440], [0, t]]; segs.forEach((g) => spans.push({ g, m })); }
      if (tr) { tr.querySelector('.msg').innerHTML = msg ? '<div class="err">' + msg + '</div>' : ''; tr.querySelectorAll('input').forEach((el) => el.classList.toggle('bad', !!msg)); }
      if (msg) errs.push('始め方の時間帯: ' + msg);
    });
    for (let i = 0; i < spans.length; i++) for (let j = i + 1; j < spans.length; j++) {
      const a = spans[i], b = spans[j];
      if (a.m !== b.m && a.g[0] < b.g[1] && b.g[0] < a.g[1]) {
        [a.m, b.m].forEach((m) => { const tr = main.querySelector('[data-mk="' + m.k + '"]'); if (tr) { tr.querySelector('.msg').innerHTML = '<div class="err">ほかの時間帯と重なっています</div>'; tr.querySelectorAll('input').forEach((el) => el.classList.add('bad')); } });
        errs.push('始め方の時間帯が重なっています');
      }
    }
    const uniq = errs.filter((e, i) => errs.indexOf(e) === i);
    { const so = $('sother'); if (so && !so.open && so.querySelector('.bad')) so.open = true; } // 畳んだ欄にエラーがあれば開く
    $('smsg').innerHTML = uniq.length ? '<div class="err">' + esc(uniq[0]) + (uniq.length > 1 ? '（ほか ' + (uniq.length - 1) + ' 件）' : '') + '</div>' : '<div class="okmsg">保存できます</div>';
    $('ssave').disabled = uniq.length > 0;
    return uniq;
  }
  async function saveStore() {
    if (validateStore().length) return;
    const s = editStore, x = s.x;
    /* 「テレビ」の 1 タップの切り替え（quick）は、テレビのゲーム・画質だけを変える（ほかの設定は今のまま。初期値を書き足さない） */
    const settings = s.quick ? Object.assign({}, s.orig || {}, { tvGame: x.tvGame }) : Object.assign({}, s.orig || {}, {
      resultSec: x.resultSec,
      scenes: Object.assign({}, x.scenes), sceneSec: Object.assign({}, x.sceneSec),
      modes: x.modes.map((m) => ({ from: m.from, to: m.to, mode: m.mode })), modeDefault: x.modeDefault, test: x.test, tvGame: x.tvGame,
    });
    if (!s.quick) ['exchangeSec', 'voteSec', 'betSec'].forEach((k) => { delete settings[k]; }); // v4: 店ごとの参加受付・投票の秒数はなくした（投票の時間は全店同じ＝調整）
    if (x.tvQuality !== qOf(s.orig)) settings.tvQuality = x.tvQuality; // 変えたときだけ書く（前の値 'sharp' などはそのまま）
    if (x.tvStrip && !sameStrip(x.tvStrip, stripOf(s.orig))) settings.tvStrip = Object.assign({}, x.tvStrip); // 削るもの（2026-10-29）も変えたときだけ
    const one = { id: s.id, name: s.name.trim(), pin: s.pin, settings };
    // 店舗の保存は「一覧を丸ごと置き換え」なので、保存の直前にサーバーの最新を読み直して、この店舗だけ差し替える
    // （別のタブ・別の人が足した店舗や変えた設定を、古い画面の内容で消さない）
    await reloadCfg();
    { // テレビのゲーム・画質は、スタッフのスマホ・投票の始まり（自動で DERBY）など別の所からも変わる。この画面で変えていなければ、サーバーの今の値のまま
      const cur = !s.isNew && cfg.stores.find((y) => y.id === s.id), cs = (cur && cur.settings) || null, os = s.orig || {};
      const keep = (k) => { if (Object.prototype.hasOwnProperty.call(cs, k)) settings[k] = cs[k]; else delete settings[k]; };
      if (cs && x.tvGame === (os.tvGame === 'derby' ? 'derby' : 'slot')) keep('tvGame');
      if (cs && x.tvQuality === qOf(os)) keep('tvQuality');
      if (cs && x.tvStrip && sameStrip(x.tvStrip, stripOf(os))) keep('tvStrip');
    }
    if (s.isNew && cfg.stores.some((y) => y.id === s.id)) { toast('その店舗ID は、ほかの画面でもう作られています'); return; }
    if (!s.isNew && !cfg.stores.some((y) => y.id === s.id)) { toast('この店舗は、ほかの画面で削除されています'); editStore = null; return render(); }
    const list = cfg.stores.map((y) => (y.id === s.id ? one : { id: y.id, name: y.name, pin: y.pin, settings: y.settings }));
    if (s.isNew) list.push(one);
    await api('saveStores', list);
    await reloadCfg();
    const quick = s.quick;
    editStore = null; if (!quick) { toast('保存しました'); render(); }
  }
  async function deleteStore() {
    const s = editStore;
    const used = cfg.rules.filter((r) => r.storeId === s.id).length;
    if (!confirm('店舗「' + s.name + '」を削除します。' + (used ? '\nこの店舗だけの時刻表（' + used + ' 件）は動かなくなります。' : '') + '\n過去の集計の記録は残ります。')) return;
    await reloadCfg(); // ほかの画面での変更を消さない
    if (cfg.stores.length <= 1) { toast('最後の 1 店舗は削除できません'); return; }
    await api('saveStores', cfg.stores.filter((y) => y.id !== s.id).map((y) => ({ id: y.id, name: y.name, pin: y.pin, settings: y.settings })));
    await reloadCfg(); editStore = null; toast('削除しました'); render();
  }

  /* ======================================================================
     時刻表（v4: 時刻 ＝ レースが走り出す時刻・全店同じ・行ごとに当選額の目標）
     テンプレート（毎日・曜日・日付）× 行（走り出す時刻・当選額の目標）。
     サーバーの Rule は 1 つに payout が 1 つなので、保存のときに「同じ目標の行」ごとに Rule に分ける（tpl で元のテンプレートに戻す）。
     以前の「店舗だけ」「目標は店舗ごと」の予定は、そのまま残して「全店にそろえる」を出す（新しく作る予定は全店）。
     2026-10-26 オーナー: 行ごとに「投票できる店」のチェック（行の s: 店 id の配列。null ＝ 全店）。Rule は storeIds が 1 つなので、保存のときは
     「同じ目標 × 同じ店の組」ごとに Rule に分ける（決まりの id は t.id・t.id~1・…）。読むときは rule.storeIds を行ごとに写す。
     時刻は 05:00〜28:59 の文字の欄（25:00 ＝ 深夜 1 時。集計・受け取りはその日のぶん）。
     ====================================================================== */
  function ruleRows(r) {
    const out = [];
    const def = Number(r.payout) || 0, s = cleanStores(r.storeIds), b = r.big === true; // b: ビッグレースの印（2026-11-11）
    if (Array.isArray(r.races)) r.races.forEach((x) => out.push({ t: x.time || x.at, p: x.payout == null ? def : x.payout, s, b }));
    else if (Array.isArray(r.times) && r.times.length) r.times.forEach((x) => (typeof x === 'string' ? out.push({ t: x, p: def, s, b }) : out.push({ t: x.time || x.at, p: x.payout == null ? def : x.payout, s, b })));
    else if (r.from && r.to && r.everyMin) { const f = toMin(r.from), t = toMin(r.to), e = Math.max(1, +r.everyMin); if (!isNaN(f) && !isNaN(t)) for (let m = f; m <= t; m += e) out.push({ t: fromMin(m), p: def, s, b }); }
    return out;
  }
  const sKey = (r) => (r.s ? r.s.join(',') : ''); // 行の店の組を文字に（Rule に分けるときの鍵。'' ＝ 全店）
  const copyS = (s) => (Array.isArray(s) ? s.slice() : null);
  const KINDS = ['daily', 'weekday', 'date', 'holiday']; // 予定の種類（2026-10-27: 祝日を足した。知らない種類は毎日として読む）
  // サーバーの Rule → 画面のテンプレート（保存済みの決まりから「この日の予定」を見るときにも使う）
  function tplsFromRules(rules) {
    const map = new Map(), tpls = [];
    rules.forEach((r) => {
      const key = r.tpl || (r.id ? String(r.id).split('~')[0] : nk()); // サーバーが tpl を残さなくても、id の「~」より前で元のテンプレートに戻せる
      let t = map.get(key);
      if (!t) {
        t = { k: nk(), id: key, name: r.name || '', enabled: r.enabled !== false, kind: KINDS.indexOf(r.kind) >= 0 ? r.kind : 'daily', weekdays: (r.weekdays || []).slice(), date: r.date || '', storeId: r.storeId || null, scope: r.scope || 'all', rows: [] };
        map.set(key, t); tpls.push(t);
      }
      ruleRows(r).forEach((x) => t.rows.push({ k: nk(), t: x.t, p: String(x.p), s: copyS(x.s), b: !!x.b }));
    });
    tpls.forEach((t) => sortRows(t));
    return tpls;
  }
  function loadTT() {
    const tpls = tplsFromRules(cfg.rules);
    tt = { tpls, bigNames: Object.assign({}, cfg.bigNames || {}) }; // bigNames: ビッグレースの名前（2026-11-11。保存ボタンで時刻表といっしょに保存）
    bigSig = '';
    ttOrig = new Set(); tpls.forEach((t) => t.rows.forEach((r) => ttOrig.add(t.id + '|' + r.t)));
    ttDirty = false;
  }
  const sortRows = (t) => t.rows.sort((a, b) => { const x = toMin(a.t), y = toMin(b.t); return (isNaN(x) ? 1e9 : x) - (isNaN(y) ? 1e9 : y); });
  const tplName = (t) => t.name || (t.kind === 'daily' ? '毎日' : t.kind === 'holiday' ? '祝日' : t.kind === 'weekday' ? '曜日: ' + (t.weekdays.length ? t.weekdays.slice().sort().map((d) => WD[d]).join('') : 'まだ選んでいない') : '日付: ' + (t.date ? fmtDay(t.date) : 'まだ選んでいない'));
  const legacyTpl = (t) => !!t.storeId || t.scope === 'store'; // 以前の形（店舗だけ・目標は店舗ごと）
  // 閉じた札の 1 行: いつ・件数・時間帯・目標
  function tplSummary(t) {
    const kind = tplName(Object.assign({}, t, { name: '' })), ts = t.rows.map((r) => r.t).filter((x) => !isNaN(toMin(x))).sort(), ps = t.rows.map((r) => Number(r.p)).filter((p) => p > 0);
    const lo = ps.length ? Math.min.apply(null, ps) : 0, hi = ps.length ? Math.max.apply(null, ps) : 0;
    const lim = t.rows.filter((r) => Array.isArray(r.s)).length; // 店を限定している行（2026-10-26）
    return [t.name ? kind : '', t.kind === 'holiday' ? '祝日に使う（自動で判定）' : '', t.storeId ? storeName(t.storeId) + 'だけ' : '', t.rows.length + ' レース', ts.length ? ts[0] + '〜' + ts[ts.length - 1] : '', ps.length ? '目標 ' + (lo === hi ? ptT(lo) : fmtN(lo) + '〜' + ptT(hi)) : '', lim ? lim + ' レースは店を限定' : ''].filter(Boolean).join('・');
  }
  // 画面のテンプレート → サーバーの Rule。「同じ目標 × 同じ店の組」の行をひとつの Rule に（storeIds は配列か null＝全店）。並びは最初に出てきた組の順
  function templatesToRules(tpls) {
    const rules = [];
    tpls.forEach((t) => {
      const groups = new Map();
      t.rows.forEach((r) => { const key = Number(r.p) + '|' + sKey(r) + '|' + (r.b ? 'B' : ''); if (!groups.has(key)) groups.set(key, { p: Number(r.p), s: copyS(r.s), b: !!r.b, times: [] }); groups.get(key).times.push(r.t); }); // ビッグレースの行（r.b）は別の Rule（big: true）に（2026-11-11）
      const base = { tpl: t.id, name: t.name || '', enabled: t.enabled, kind: t.kind, weekdays: t.kind === 'weekday' ? t.weekdays.slice().sort() : [], date: t.kind === 'date' ? t.date : '', scope: t.storeId ? 'store' : t.scope === 'store' ? 'store' : 'all', storeId: t.storeId || null };
      let i = 0;
      groups.forEach((g) => { const times = g.times.slice().sort(); rules.push(Object.assign({ id: i ? t.id + '~' + i : t.id, times, payout: g.p, storeIds: g.s && g.s.length ? g.s : null, races: times.map((x) => ({ time: x, payout: g.p })) }, g.b ? { big: true } : {}, base)); i++; });
    });
    return rules;
  }
  // その日・その店に適用されるテンプレート（サーバーと同じ決まり: 日付 → 祝日 → 曜日 → 毎日。全店の決まりと店舗ごとの決まりは別々に判定）
  // 祝日は core.js の判定（2026-10-27）。core.js が無いときは祝日ではないとして進む（曜日 → 毎日）
  function dayTpls(tpls, d, group) {
    const mine = tpls.filter((t) => t.enabled && (t.storeId || null) === group);
    let pick = mine.filter((t) => t.kind === 'date' && t.date === d);
    if (!pick.length && isHoliday(d)) pick = mine.filter((t) => t.kind === 'holiday');
    if (!pick.length) pick = mine.filter((t) => t.kind === 'weekday' && t.weekdays.indexOf(wdOf(d)) >= 0);
    if (!pick.length) pick = mine.filter((t) => t.kind === 'daily');
    return pick;
  }
  const usesHoliday = (tpls, d) => dayTpls(tpls, d, null).some((t) => t.kind === 'holiday'); // その日は祝日の決まりを使うか（全店の決まりで見る）
  // その日・その店で実際に走るレース（storeId=null なら全店同時のレースだけ）
  // collide（配列）を渡すと、別のテンプレートどうしで同じ時刻になった組を入れる（サーバーは黙って下のテンプレートを使うので、画面ではエラーにする）
  function daySchedule(tpls, d, storeId, collide) {
    const out = [];
    [null].concat(storeId ? [storeId] : []).forEach((g) => {
      const byTime = new Map(); // 同じ時刻が重なったら後ろの決まりが勝つ
      dayTpls(tpls, d, g).forEach((t) => t.rows.forEach((r) => { const m = toMin(r.t); if (isNaN(m)) return; const old = byTime.get(m); if (old && old.tpl !== t && collide) collide.push([old, { t: r.t, tpl: t, row: r }]); byTime.set(m, { m, t: r.t, p: Number(r.p), s: r.s, tpl: t, row: r, group: g }); }));
      byTime.forEach((v) => out.push(v));
    });
    return out.sort((a, b) => a.m - b.m || (a.group ? 1 : -1));
  }
  /* レースとレースの間の目安（v2/core.js の minGapSec と同じ式）: 投票 ＋ ゲートイン ＋ 走り（約 60 秒）＋ ゴール後 ＋ 写真判定の余裕（2 回分） */
  function minGapSec() {
    const T = cfg.tuning, gate = T.scenes && T.scenes.gate === false ? 0 : Number(T.gateSec) || 0, photo = 2 * (Number(T.photoExtraSec) || 0);
    const vote = Number(T.voteSec) || 0, post = Number(T.postSec) || 0;
    return { sec: vote + gate + RUN_SEC + post + photo, vote, gate, post, photo };
  }
  function validateTT() {
    const rowErr = new Map(), rowWarn = new Map(), tplErr = new Map(), list = [];
    const addR = (m, r, msg) => { if (!m.has(r.k)) m.set(r.k, []); if (m.get(r.k).indexOf(msg) < 0) m.get(r.k).push(msg); };
    const addT = (t, msg) => { if (!tplErr.has(t.k)) tplErr.set(t.k, []); if (tplErr.get(t.k).indexOf(msg) < 0) tplErr.get(t.k).push(msg); };
    const pushList = (x) => { if (list.length < 200 && list.indexOf(x) < 0) list.push(x); };
    // 「今日」「いまの時刻」は営業日で見る（2026-10-26: 深夜 1 時は前の日の 25:00。日付の予定は 28:59 まで「今日」のまま）
    const today = bizToday(), nowM = bizMin(now());
    const storeIds = cfg.stores.map((s) => s.id);
    tt.tpls.forEach((t) => {
      if (t.kind === 'weekday' && !t.weekdays.length) addT(t, '曜日を選んでください');
      if (t.kind === 'date') { if (!isDate(t.date)) addT(t, '日付を入れてください'); else if (t.date < today) addT(t, '過去の日付です'); }
      if (t.storeId && storeIds.indexOf(t.storeId) < 0) addT(t, '店舗がありません（削除された店舗）。「全店にそろえる」を押してください');
      const seen = new Map();
      t.rows.forEach((r) => {
        const m = toMin(r.t);
        if (isNaN(m)) addR(rowErr, r, '時刻を入れてください');
        else if (!timeOk(m)) addR(rowErr, r, TIME_MSG);
        else { if (seen.has(m)) { addR(rowErr, r, '同じ時刻が 2 つあります'); addR(rowErr, seen.get(m), '同じ時刻が 2 つあります'); } else seen.set(m, r); }
        const p = String(r.p).trim();
        if (!/^\d+$/.test(p) || +p < 50 || +p > PAY_MAX) addR(rowErr, r, '当選額の目標は 50〜' + ptT(PAY_MAX) + ' の整数（100 単位に丸めて保存）'); // 2026-12-26 総点検: 1〜49 は 100 単位に丸めると 0pt で保存されていた → 50 未満は赤にして保存させない
        if (Array.isArray(r.s) && !r.s.filter((id) => storeIds.indexOf(id) >= 0).length) addR(rowErr, r, '店を 1 つは選んでください'); // 店のチェックが全部外れている（2026-10-26）
        if (t.kind === 'date' && t.date === today && !isNaN(m) && m <= nowM && !ttOrig.has(t.id + '|' + r.t)) addR(rowErr, r, 'もう過ぎた時刻です');
      });
    });
    // 近すぎるレース（最短間隔より近い）: 今日から 14 日分と、日付テンプレートの日で、店ごとに確かめる
    const gap = minGapSec().sec;
    const days = new Set(); for (let i = 0; i < 14; i++) days.add(addDays(today, i));
    tt.tpls.forEach((t) => { if (t.kind === 'date' && isDate(t.date) && t.date >= today) days.add(t.date); });
    const groups = storeIds.length ? storeIds : [null];
    const prev = {}; // 店ごとの「前の日の最後のレース」（深夜 28:30 と次の日の 05:00 のように、日をまたいで近すぎるのも見る。2026-10-26）
    Array.from(days).sort().forEach((d) => groups.forEach((sid) => {
      const col = [], sc = daySchedule(tt.tpls, d, sid, col);
      col.forEach((c) => { const msg = c[0].t + ' が「' + tplName(c[0].tpl) + '」と「' + tplName(c[1].tpl) + '」で同じ時刻です（下の予定だけが使われます）'; addR(rowErr, c[0].row, msg); addR(rowErr, c[1].row, msg); pushList(fmtDay(d) + ' ' + (c[0].row && (c[0].tpl.storeId || c[1].tpl.storeId) ? storeName(sid) : '全店') + ': ' + msg); });
      const near = (a, b, diff) => {
        const where = (a.tpl === b.tpl ? '' : '（「' + tplName(a.tpl) + '」と「' + tplName(b.tpl) + '」）');
        const msg = diff === 0 ? a.t + ' に 2 つのレースが重なっています' + where : a.t + ' と ' + b.t + ' が近すぎます（' + secTxt(gap) + ' 以上あける）' + where;
        addR(rowErr, a.row, a.tpl === b.tpl ? (diff === 0 ? '重なっています' : '次のレースと近すぎます') : msg);
        addR(rowErr, b.row, a.tpl === b.tpl ? (diff === 0 ? '重なっています' : '前のレースと近すぎます') : msg);
        pushList(fmtDay(d) + ' ' + (a.group || b.group ? storeName(sid) : '全店') + ': ' + msg);
      };
      const pk = sid || '', pv = prev[pk];
      if (pv && sc.length && addDays(pv.d, 1) === d && timeOk(pv.last.m) && timeOk(sc[0].m)) { const diff = (sc[0].m + 1440 - pv.last.m) * 60; if (diff < gap) near(pv.last, sc[0], diff); } // 範囲の外の時刻（01:00 など）は別のエラーが出るので、ここでは見ない
      for (let i = 1; i < sc.length; i++) { const a = sc[i - 1], b = sc[i], diff = (b.m - a.m) * 60; if (diff < gap) near(a, b, diff); }
      if (sc.length) prev[pk] = { d, last: sc[sc.length - 1] };
    }));
    tt.tpls.forEach((t) => { if (!t.rows.length) addT(t, 'レースを 1 つ以上入れてください（使わない予定は × で消せます）'); });
    let n = 0; rowErr.forEach((v) => { n += v.length ? 1 : 0; }); tplErr.forEach((v) => { n += v.filter(Boolean).length; });
    return { rowErr, rowWarn, tplErr, list, n };
  }
  /* 行の「投票できる店」のチェック（2026-10-26）: 店ごとに小さな札（押すと ON/OFF）＋「全店」（押すと全部 ON）。全部 ON ＝ 全店（r.s = null） */
  function rowChips(r) {
    const all = !Array.isArray(r.s);
    return '<div class="stchips" role="group" aria-label="投票できる店">' +
      '<button type="button" class="stchip all' + (all ? ' on' : '') + '" data-act="row-all" aria-pressed="' + all + '" title="全部の店で投票できる">全店</button>' +
      cfg.stores.map((s) => { const on = all || r.s.indexOf(s.id) >= 0; return '<label class="stchip' + (on ? ' on' : '') + '"><input type="checkbox" data-rs="' + esc(s.id) + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(s.name) + 'で投票できる">' + esc(s.name) + '</label>'; }).join('') + '</div>';
  }
  /* ビッグレースの印（2026-11-11 オーナー「金・土の 22:30 はビッグレース」）: 行ごとの小さな札「★ビッグ」（押すと ON/OFF。r.b） */
  const bigChip = (r) => '<button type="button" class="stchip bigchip' + (r.b ? ' on' : '') + '" data-act="row-big" aria-pressed="' + !!r.b + '" title="ビッグレースにする">★ビッグ</button>';
  /* ビッグレースの枠（時刻表の上）: いま編集中の時刻表で、この先 4 週間のビッグレースを日付ごとに。名前の欄は日付ごと（tt.bigNames）。保存は時刻表の「保存」で
     名前の欄に入力中に作り直さないよう、日付・時刻・目標・店の組が変わったときだけ作り直す（bigSig） */
  const BIG_WEEKS = 4, BIG_NAME_MAX = 20;
  const fmtDayJa = (d) => (+d.slice(5, 7)) + '月' + (+d.slice(8, 10)) + '日（' + WD[wdOf(d)] + '）';
  function bigList() {
    const today = bizToday(), nowM = bizMin(now()), out = [];
    for (let i = 0; i < BIG_WEEKS * 7; i++) {
      const d = addDays(today, i), list = daySchedule(tt.tpls, d, null).filter((x) => x.row && x.row.b && !(i === 0 && x.m <= nowM));
      if (list.length) out.push({ d, list });
    }
    return out;
  }
  const bigSigOf = (L) => JSON.stringify([tt.tpls.some((t) => t.rows.some((r) => r.b)), L.map((g) => [g.d, g.list.map((x) => [x.t, x.p, x.s])])]);
  function viewBig() {
    const L = bigList(), any = tt.tpls.some((t) => t.rows.some((r) => r.b));
    bigSig = bigSigOf(L);
    const body = !any ? '<div class="empty">まだビッグレースがありません。下の時刻表で、レースの行の「★ビッグ」を押すとビッグレースになります。</div>'
      : !L.length ? '<div class="empty">この先 ' + BIG_WEEKS + ' 週間にビッグレースはありません。</div>'
      : '<div class="tbl"><table class="big-rows"><tr class="hd"><th>日付</th><th>走り出す</th><th>名前</th><th class="n">目標</th><th>投票できる店</th></tr>' +
        L.map((g) => '<tr><td class="bd"><b>' + esc(fmtDayJa(g.d)) + '</b></td><td>' + g.list.map((x) => '<b>' + esc(x.t) + '</b>').join('<br>') + '</td>' +
          '<td class="bn"><input type="text" data-bn="' + esc(g.d) + '" value="' + esc((tt.bigNames || {})[g.d] || '') + '" maxlength="' + BIG_NAME_MAX + '" placeholder="ビッグレース" aria-label="' + esc(fmtDayJa(g.d)) + 'のビッグレースの名前"></td>' +
          '<td class="n">' + g.list.map((x) => ptN(x.p)).join('<br>') + '</td><td>' + g.list.map((x) => storesChip(x.s)).join('<br>') + '</td></tr>').join('') + '</table></div>';
    return '<div class="panel bigpanel" id="bigbox"><h3>ビッグレース</h3><p class="hint">名前を入れると、テレビとスマホに「次のビッグレース」として出ます（金額は出ません）。空のときは「ビッグレース」と出ます。</p>' + body + '</div>';
  }
  function paintBig() {
    const box = $('bigbox'); if (!box || !tt) return;
    if (bigSigOf(bigList()) === bigSig) return; // 変わっていなければ作り直さない（名前の欄の入力中にフォーカスが外れないように）
    box.outerHTML = viewBig();
  }
  function paintRowChips(tr, r) {
    const all = !Array.isArray(r.s), ab = tr.querySelector('[data-act="row-all"]');
    if (ab) { ab.classList.toggle('on', all); ab.setAttribute('aria-pressed', String(all)); }
    tr.querySelectorAll('input[data-rs]').forEach((c) => { const on = all || r.s.indexOf(c.dataset.rs) >= 0; c.checked = on; c.parentNode.classList.toggle('on', on); });
  }
  function viewTT() {
    const g = minGapSec(), voteMin = secTxt(g.vote);
    const tplHtml = (t, i) => {
      const cond = t.kind === 'weekday' ? '<div class="wdays">' + [1, 2, 3, 4, 5, 6, 0].map((d) => '<label class="' + (t.weekdays.indexOf(d) >= 0 ? 'on' : '') + '"><input type="checkbox" data-wd="' + d + '"' + (t.weekdays.indexOf(d) >= 0 ? ' checked' : '') + '>' + WD[d] + '</label>').join('') + '</div>'
        : t.kind === 'date' ? '<input type="date" data-tf="date" value="' + esc(t.date) + '">'
        : t.kind === 'holiday' ? '<div class="hint holnote" style="margin:0;padding-top:18px">祝日は自動で判定します（振替休日・国民の休日を含む）</div>' /* 2026-10-27: 祝日は曜日・日付を選ばない */
        : '<div class="hint" style="margin:0;padding-top:18px">祝日・曜日・日付の予定がない日に使います</div>';
      const open = tplOpen.has(t.id);
      return '<div class="tpl' + (t.enabled ? '' : ' off') + (open ? ' open' : '') + '" data-tk="' + t.k + '">' +
        /* 閉じた札: 名前・いつ・件数・時間帯・目標・要確認。押すと開く */
        '<div class="tpl-top"><button type="button" class="open-btn" data-act="tpl-open" aria-expanded="' + open + '"><b data-tname>' + esc(tplName(t)) + '</b><span class="sum" data-sum>' + esc(tplSummary(t)) + '</span><span class="chip ng" data-terrn hidden></span><span class="ol"></span></button>' +
        '<button type="button" class="btn xs onoff' + (t.enabled ? ' on' : '') + '" data-act="tpl-on" title="押すと切り替え">' + (t.enabled ? 'ON 使用中' : 'OFF 停止中') + '</button></div>' +
        '<div class="tpl-body">' +
        '<div class="tpl-head"><input type="text" class="name" data-tf="name" value="' + esc(t.name) + '" placeholder="' + esc(tplName(Object.assign({}, t, { name: '' }))) + '" maxlength="30" aria-label="予定の名前">' +
        '<span class="chip info" data-cnt>' + t.rows.length + ' レース</span>' +
        '<button type="button" class="icon" data-act="tpl-up" aria-label="上へ"' + (i ? '' : ' disabled') + '>↑</button><button type="button" class="icon" data-act="tpl-down" aria-label="下へ"' + (i < tt.tpls.length - 1 ? '' : ' disabled') + '>↓</button>' +
        '<button type="button" class="btn xs ghost" data-act="tpl-dup">コピー</button><button type="button" class="icon del" data-act="tpl-del" aria-label="この予定を消す">×</button></div>' +
        (legacyTpl(t) ? '<div class="legacy"><span>以前の形の予定です（' + esc(t.storeId ? storeName(t.storeId) + 'だけ' : '当選額の目標が店舗ごと') + '）。v4 の時刻表は全店同じです。</span><button type="button" class="btn xs ghost" data-act="tpl-allstores">全店にそろえる</button></div>' : '') +
        '<div class="tpl-cond v4"><label class="f"><span>いつ</span><select data-tf="kind"><option value="daily"' + (t.kind === 'daily' ? ' selected' : '') + '>毎日</option><option value="weekday"' + (t.kind === 'weekday' ? ' selected' : '') + '>曜日を選ぶ</option><option value="date"' + (t.kind === 'date' ? ' selected' : '') + '>日付を選ぶ</option><option value="holiday"' + (t.kind === 'holiday' ? ' selected' : '') + '>祝日</option></select></label>' +
        '<div class="f">' + (t.kind === 'weekday' || t.kind === 'date' ? '<span class="hint" style="display:block;margin:0 0 4px">' + (t.kind === 'weekday' ? '曜日' : '日付') + '</span>' : '') + cond + '</div></div>' +
        '<div class="err" data-terr></div>' +
        '<div class="bulk"><b class="bt">まとめて作る</b>' +
        '<label class="f"><span>開始</span>' + timeInput('data-bf="from"', '19:00') + '</label><span class="t">〜</span>' +
        '<label class="f"><span>終了</span>' + timeInput('data-bf="to"', '23:00') + '</label>' +
        '<label class="f"><span>何分おき</span><input type="number" data-bf="every" value="10" min="1" max="180"></label>' +
        '<label class="f"><span>当選額の目標（pt）</span><input type="number" data-bf="pay" value="3000" min="1" max="' + PAY_MAX + '" step="100"></label>' +
        '<button type="button" class="btn sm ghost" data-act="bulk">まとめて作る</button></div>' +
        (t.rows.length > ROWS_SHOWN ? '<div class="acts l rowsbar"><label class="find"><span>時刻で探す</span>' + timeInput('data-find aria-label="この時刻のレースへ移る"', '') + '</label><small class="hint" style="margin:0">' + t.rows.length + ' レースのうち、入れた時刻の行へ移ります</small></div>' : '') +
        '<div class="tbl"><table class="tt-rows"><tr class="hd"><th class="no">#</th><th class="th-t">走り出す時刻</th><th class="th-p">当選額の目標（pt）</th><th class="th-s">投票できる店</th><th></th><th></th></tr>' +
        (t.rows.length ? t.rows.map((r, j) => '<tr data-rk="' + r.k + '"' + (j >= ROWS_SHOWN && !tplAll.has(t.id) ? ' class="more"' : '') + '><td class="no">' + (j + 1) + '</td><td class="tdt">' + timeInput('data-rf="t" aria-label="走り出す時刻"', r.t) + '</td>' +
          '<td class="tdp"><input type="number" class="pay" data-rf="p" value="' + esc(r.p) + '" min="1" max="' + PAY_MAX + '" step="1" inputmode="numeric" aria-label="当選額の目標"></td><td class="st">' + bigChip(r) + rowChips(r) + '</td><td class="msg"></td>' +
          '<td class="ops"><button type="button" class="icon" data-act="row-dup" aria-label="この行をコピー" title="この行をコピー（次の時刻に）">⧉</button><button type="button" class="icon del" data-act="row-del" aria-label="この行を消す" title="この行を消す">×</button></td></tr>').join('')
          : '<tr><td colspan="6" class="empty">まだレースがありません。上の「まとめて作る」で入れてください</td></tr>') +
        '</table></div>' +
        (t.rows.length > ROWS_SHOWN ? '<div class="acts l rowsbar" style="margin-top:6px"><button type="button" class="btn sm ghost" data-act="tpl-rows" data-rowsbtn>' + (tplAll.has(t.id) ? '最初の ' + ROWS_SHOWN + ' 件だけ表示' : '残り ' + (t.rows.length - ROWS_SHOWN) + ' 件を表示（' + t.rows[ROWS_SHOWN].t + '〜）') + '</button></div>' : '') +
        '<div class="acts l" style="margin-top:6px"><button type="button" class="btn sm ghost" data-act="row-add">＋ 1 行追加</button><button type="button" class="btn xs ghost" data-act="row-sort">時刻順に並べる</button><button type="button" class="btn xs ghost" data-act="row-payall">目標を全部そろえる</button><button type="button" class="btn xs ghost" data-act="row-clear"' + (t.rows.length ? '' : ' disabled') + '>全部消す</button></div>' +
        '</div></div>';
    };
    const side = '<div class="side"><div class="panel"><h3>この日の予定</h3>' +
      '<label class="f"><span>日付</span><input type="date" id="pvdate" value="' + esc(pvDate || todayStr()) + '"></label><span class="pvhol" id="pvhol"></span>' + /* 祝日なら「祝日・文化の日」の札（paintPreview で入れる。2026-10-27） */
      '<div class="seg pvseg"><button type="button" class="' + (pvSrc === 'local' ? 'on' : '') + '" aria-pressed="' + (pvSrc === 'local') + '" data-act="pv-local">変更後</button><button type="button" class="' + (pvSrc === 'server' ? 'on' : '') + '" aria-pressed="' + (pvSrc === 'server') + '" data-act="pv-server">保存済み</button></div>' +
      '<div id="pvbox"></div></div></div>';
    return viewBig() + '<div class="panel"><h3>時刻表を変える</h3>' +
      '<p class="hint">時刻は<b>レースが走り出す時刻</b>（投票はその ' + voteMin + '前から）。<b>全店同じ</b>時刻表です（レースごとに「投票できる店」をしぼれます）。レースとレースの間は <b>' + secTxt(g.sec) + ' 以上</b>あけてください。</p>' +
      '<p class="hint nightnote" style="margin-bottom:0">深夜は <b>24:00〜28:59</b> と書きます（25:00 ＝ 深夜 1 時。集計・受け取りはその日のぶんに入ります）。</p>' +
      '<details class="fold"><summary>くわしく</summary><div class="in">' +
      '<p class="hint">時刻は 05:00〜28:59。数字だけ打っても整えます（「1900」→ 19:00・「25」→ 25:00）。00:00〜04:59 は受け付けません（深夜は 24:00〜28:59 で）。</p>' +
      '<p class="hint">「投票できる店」のチェックを外した店では、そのレースに投票できません（テレビには見るだけで映ります）。全部 ON ＝ 全店。1 つは残してください。</p>' +
      '<p class="hint">' + voteExample(g.vote) + ' 21:00 に締め切って走り出します。</p>' +
      '<p class="hint">最短間隔 ' + secTxt(g.sec) + ' ＝ 投票 ' + g.vote + ' 秒＋ゲートイン ' + g.gate + ' 秒＋レース約 ' + RUN_SEC + ' 秒＋ゴール後 ' + g.post + ' 秒＋写真判定の余裕 ' + g.photo + ' 秒。投票の時間は「調整」で変えます。</p>' +
      '<p class="hint">当選額の目標＝そのレースで当たった人に渡す額の合計の目安（当たった人数 × 100pt × 倍率）。100 単位に丸めて保存します。勝ち馬はこの目標に近づくように決まります（「調整」の「勝ち馬の決まり方」）。</p>' +
      '<p class="hint">その日に<b>日付の予定があればそれだけ → なければ祝日 → なければ曜日 → なければ毎日</b>を使います。祝日は自動で判定します（振替休日・国民の休日を含む）。同じ時刻は下の予定が使われます。</p>' +
      '<p class="hint">近すぎる・重なる・過去の時刻・おかしな値があると保存できません。保存すると、まだ作られていないこれからのレースに反映されます。</p>' +
      '</div></details></div>' +
      '<div class="tt-layout"><div>' + (tt.tpls.length ? tt.tpls.map(tplHtml).join('') : '<div class="panel"><div class="empty">まだ予定がありません。下のボタンで作ってください。</div></div>') +
      '<div class="acts l"><button type="button" class="btn ghost" data-act="tpl-add" data-kind="daily">＋ 毎日の予定</button><button type="button" class="btn ghost" data-act="tpl-add" data-kind="weekday">＋ 曜日の予定</button><button type="button" class="btn ghost" data-act="tpl-add" data-kind="date">＋ 日付の予定</button><button type="button" class="btn ghost" data-act="tpl-add" data-kind="holiday">＋ 祝日の予定</button></div>' +
      '</div>' + side + '</div>' +
      '<div class="savebar"><div class="msg" id="ttmsg"></div><button type="button" class="btn ghost" data-act="tt-revert">元に戻す</button><button type="button" class="btn" data-act="tt-save" id="ttsave">保存</button></div>';
  }
  // 入力のたびに: 警告を出し直す（画面は作り直さない＝入力中の欄のフォーカスが外れない）
  function paintTT() {
    if (!tt || !$('ttmsg')) return;
    const v = validateTT();
    tt.tpls.forEach((t) => {
      const box = main.querySelector('[data-tk="' + t.k + '"]'); if (!box) return;
      const te = (v.tplErr.get(t.k) || []).filter(Boolean);
      box.querySelector('[data-terr]').innerHTML = te.map(esc).join('<br>');
      let bad = te.length > 0;
      t.rows.forEach((r) => {
        const tr = box.querySelector('[data-rk="' + r.k + '"]'); if (!tr) return;
        const es = v.rowErr.get(r.k) || [];
        const m = toMin(r.t), p = String(r.p).trim();
        tr.querySelector('[data-rf="t"]').classList.toggle('bad', es.length > 0 && (isNaN(m) || es.some((x) => !/当選額の目標|店を 1 つは/.test(x))));
        tr.querySelector('[data-rf="p"]').classList.toggle('bad', !/^\d+$/.test(p) || +p < 50 || +p > PAY_MAX); // 2026-12-26 総点検: 50 未満は赤（上の validateTT と同じ下限）
        { const sc = tr.querySelector('.stchips'); if (sc) sc.classList.toggle('bad', es.some((x) => /店を 1 つは/.test(x))); }
        tr.querySelector('.msg').innerHTML = es.length ? '<div class="err">' + es.map(esc).join('<br>') + '</div>' : ''; // 問題のない行は何も出さない（エラーだけ赤字）
        if (es.length) bad = true;
      });
      box.classList.toggle('has-err', bad);
      if (bad && !tplAll.has(t.id) && box.querySelector('tr.more .bad, tr.more .err')) { tplAll.add(t.id); box.querySelectorAll('tr.more').forEach((x) => x.classList.remove('more')); const rb = box.querySelector('[data-rowsbtn]'); if (rb) rb.textContent = '最初の ' + ROWS_SHOWN + ' 件だけ表示'; } // 隠れた行にエラーがあれば全部出す
      const cnt = box.querySelector('[data-cnt]'); if (cnt) cnt.textContent = t.rows.length + ' レース';
      const nErr = te.length + t.rows.filter((r) => (v.rowErr.get(r.k) || []).length).length, badge = box.querySelector('[data-terrn]');
      if (badge) { badge.hidden = !nErr; badge.textContent = '要確認 ' + nErr + ' 件'; }
      const sm = box.querySelector('[data-sum]'); if (sm) sm.textContent = tplSummary(t);
      const tn = box.querySelector('[data-tname]'); if (tn) tn.textContent = tplName(t);
      if (bad && !tplOpen.has(t.id)) { tplOpen.add(t.id); box.classList.add('open'); const ob = box.querySelector('[data-act="tpl-open"]'); if (ob) ob.setAttribute('aria-expanded', 'true'); } // エラーのある札は開く
    });
    const n = v.n;
    $('ttmsg').innerHTML = n ? '<div class="err">エラーが ' + n + ' 件あります（赤い欄）。直すと保存できます。' + (v.list[0] ? '<br><small>' + esc(v.list[0]) + (v.list.length > 1 ? ' ほか' : '') + '</small>' : '') + '</div>'
      : ttDirty ? '<div class="warnmsg">保存していない変更があります</div>' : '<div class="okmsg">保存済みです</div>';
    $('ttsave').disabled = n > 0 || !ttDirty;
    paintBig(); // ビッグレースの枠（2026-11-11）
    paintPreview();
  }
  // この日の予定（右の枠）: 走り出す時刻・投票の始まり・目標
  function paintPreview() {
    const box = $('pvbox'); if (!box) return;
    const d = pvDate || todayStr(), vs = (Number(cfg.tuning.voteSec) || 0) + (Number(cfg.tuning.closeLeadSec) || 0);
    /* 祝日（2026-10-27）: 日付の横に「祝日・文化の日」の金の札。名前はサーバーの答え（preview の holiday）か core.js。
       「変更後」はいま編集中の予定で、「保存済み」は保存済みの決まりで、その日に祝日の決まりを使うかを見て「祝日の決まりを使っています」 */
    let hol = holidayName(d), usedHol = false;
    if (pvSrc === 'server') { if (pvServer && !pvServer.err) { if (pvServer.holiday) hol = pvServer.holiday; usedHol = !!(hol || isHoliday(d)) && usesHoliday(tplsFromRules(cfg.rules), d); } }
    else if (isDate(d) && tt) usedHol = usesHoliday(tt.tpls, d);
    { const h = $('pvhol'); if (h) h.innerHTML = hol ? '<span class="chip holiday">祝日・' + esc(hol) + '</span>' : ''; }
    const holHint = usedHol ? '<p class="hint holhint">祝日の決まりを使っています</p>' : '';
    let items;
    if (pvSrc === 'server') {
      if (!pvServer) { box.innerHTML = '<div class="empty">読み込み中…</div>'; return; }
      if (pvServer.err) { box.innerHTML = '<div class="err">' + esc(pvServer.err) + '</div>'; return; }
      // サーバーの予定: time は「25:00」の形で届く（core.js の expandDate）。無ければ at から営業日の時計で出す。storeIds ＝ 投票できる店（null ＝ 全店）
      items = pvServer.races.map((r) => ({ t: r.time || bizHM(r.at), p: r.payout, store: r.storeId, s: r.storeIds, open: r.openAt != null ? bizHM(r.openAt) : r.at ? bizHM(r.at - vs * 1000) : '' }));
    } else {
      if (!isDate(d)) { box.innerHTML = '<div class="empty">日付を入れてください</div>'; return; }
      items = daySchedule(tt.tpls, d, null).map((x) => ({ t: x.t, p: x.p, store: x.group, s: x.s, name: tplName(x.tpl), open: fromMin(x.m - Math.ceil(vs / 60)) }));
    }
    const isToday = d === bizToday(), nm = bizMin(now()); // 営業日で見る（25:00 は「今日」の深夜）
    const total = items.reduce((a, x) => a + (Number(x.p) || 0), 0);
    const anyLim = items.some((x) => Array.isArray(x.s) && x.s.length); // 店を限定したレースがあるときだけ、時刻の下に店の札（全店／渋谷・札幌）。右の枠は細いので列は増やさない
    box.innerHTML = holHint + '<div class="summary" style="grid-template-columns:1fr 1fr"><div class="stat"><small>レース数</small><b>' + items.length + '</b></div><div class="stat"><small>当選額の目標の合計</small><b>' + ptN(total) + '</b></div></div>' +
      (items.length ? '<div class="pv-list"><table><tr><th>走り出す</th><th>投票</th><th class="n">目標</th><th>予定</th></tr>' + items.map((x) => '<tr class="' + (isToday && toMin(x.t) < nm ? 'past' : '') + '"><td class="pvt"><b>' + esc(x.t) + '</b>' + (x.store ? '<small class="hint"> ' + esc(storeName(x.store)) + 'だけ</small>' : '') + (anyLim ? '<span class="pvst">' + storesChip(x.s) + '</span>' : '') + '</td><td><small class="hint">' + esc(x.open || '') + '〜</small></td><td class="n">' + ptN(x.p) + '</td><td class="pvname"><small class="hint" title="' + esc(x.name || '') + '">' + esc(x.name || '') + '</small></td></tr>').join('') + '</table></div>'
        : '<div class="empty">この日はレースがありません</div>');
  }
  async function loadServerPreview() {
    pvServer = null; paintPreview();
    try { const r = await api('preview', pvDate || todayStr()); pvServer = { races: ((r && r.races) || []).filter((x) => !x.storeId), holiday: (r && r.holiday) || null }; } // holiday: 祝日の名前か null（2026-10-27）
    catch (e) { pvServer = { err: errText(e), races: [] }; }
    paintPreview();
  }
  function ttTouched() { ttDirty = true; paintTT(); }
  const tplOf = (el) => { const box = el.closest('[data-tk]'); return box && tt.tpls.find((t) => t.k === box.dataset.tk); };
  const rowOf = (t, el) => { const tr = el.closest('[data-rk]'); return tr && t.rows.find((r) => r.k === tr.dataset.rk); };
  function ttRerender() { keepScroll(() => { main.innerHTML = viewTT(); paintTT(); }); }
  function addTpl(kind) {
    const t = { k: nk(), id: 'tt' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), name: '', enabled: true, kind, weekdays: kind === 'weekday' ? [6, 0] : [], date: kind === 'date' ? addDays(todayStr(), 1) : '', storeId: null, scope: 'all', rows: [] };
    tt.tpls.push(t); tplOpen.add(t.id); ttDirty = true; ttRerender();
    const box = main.querySelector('[data-tk="' + t.k + '"]'); if (box) box.scrollIntoView({ block: 'center' });
  }
  function bulkCreate(t, box) {
    const q = (f) => box.querySelector('[data-bf="' + f + '"]');
    ['from', 'to'].forEach((f) => { q(f).value = normTime(q(f).value); }); // 「1900」→「19:00」
    const f = toMin(q('from').value), to = toMin(q('to').value), ev = Number(q('every').value), p = String(q('pay').value).trim();
    const bad = [];
    if (isNaN(f) || isNaN(to)) bad.push('開始と終了の時刻を入れてください'); else if (!timeOk(f) || !timeOk(to)) bad.push(TIME_MSG); else if (to < f) bad.push('終了は開始より後にしてください（深夜は 24:00〜28:59 と書きます）');
    if (!(ev >= 1 && ev <= 180 && Math.floor(ev) === ev)) bad.push('何分おきは 1〜180 の整数');
    if (!/^\d+$/.test(p) || +p < 50 || +p > PAY_MAX) bad.push('当選額の目標は 50〜' + ptT(PAY_MAX) + ' の整数'); // 2026-12-26 総点検: 下限を 50 に（validateTT と同じ。1〜49 は 0pt になる）
    if (bad.length) { toast(bad[0]); return; }
    const have = new Set(t.rows.map((r) => toMin(r.t)));
    let add = 0, skip = 0;
    for (let m = f; m <= to; m += ev) { if (have.has(m)) { skip++; continue; } t.rows.push({ k: nk(), t: fromMin(m), p, s: null }); add++; } // 新しい行は全店
    sortRows(t); ttDirty = true; ttRerender();
    toast(add + ' レースを追加しました' + (skip ? '（同じ時刻の ' + skip + ' 件は飛ばしました）' : ''));
  }
  async function saveTT() {
    const v = validateTT(); if (v.n) { paintTT(); return; }
    tt.tpls.forEach(sortRows);
    const rules = templatesToRules(tt.tpls);
    // 開いてから、ほかの画面（別のタブ・別の人）で時刻表が保存されていたら、上書きしてよいか聞く
    const loaded = JSON.stringify(cfg.rules), fresh = normCfg(await api('config'));
    if ((JSON.stringify(fresh.rules) !== loaded || JSON.stringify(fresh.bigNames) !== JSON.stringify(cfg.bigNames)) && !confirm('この画面を開いたあとに、ほかの画面で時刻表が保存されています。\nこの画面の内容で上書きしますか？（キャンセルすると保存しません。「元に戻す」で最新を読み込めます）')) { return; } // 2026-12-26 総点検: キャンセルのときは控え（cfg）を替えない。替えると次の保存が確認なしで上書きしていた（毎回聞く）
    await api('saveTimetable', rules, Object.assign({}, tt.bigNames || {})); // ビッグレースの名前も（2026-11-11）
    await reloadCfg();
    loadTT(); pvServer = null; ttRerender();
    if (pvSrc === 'server') loadServerPreview();
    toast('時刻表を保存しました（' + rules.length + ' 件の決まり）');
  }

  /* ======================================================================
     今日のレース（v4: 参加＝票の数・当選額と目標・勝ち（1着→2着 倍率）・テストレースの印）
     ====================================================================== */
  async function loadRaces(quiet) {
    const sig = () => JSON.stringify([racesData, racesErr, (racesData || []).map((r) => statusOf(r) + (r.endAt && r.endAt < now() ? 'p' : ''))]), before = sig();
    // 読んでいる間に日付を変えたら、古い日付の答えで上書きしない
    const d = raceDate, my = (loadRaces.seq = (loadRaces.seq || 0) + 1);
    if (d === bizToday()) loadHealth(); // 進行役のテレビが止まっていないか（2026-10-28。10 秒ごとの読み直しと一緒に）
    try { const r = await api('races', d); if (my !== loadRaces.seq || d !== raceDate) return; racesData = (r && r.races) || []; racesErr = ''; }
    catch (e) { if (my !== loadRaces.seq || d !== raceDate) return; racesErr = errText(e); if (!quiet) racesData = []; }
    if (quiet && sig() === before) return; // 10 秒ごとの読み直しで何も変わっていなければ描き直さない（日付の入力・ボタンを押している途中を消さない）
    if (tab === 'races') keepScroll(() => { main.innerHTML = viewRaces(); });
  }
  // 管理用の一覧は店舗を指定しないので、投票中かどうかは時刻で判定する（openAt〜closeAt）
  const statusOf = (r) => { if (r.refunded || r.status === 'void') return 'void'; const t = now(); if ((r.status === 'upcoming' || r.status === 'open') && r.openAt <= t && t < r.closeAt) return 'vote'; if ((r.status === 'upcoming' || r.status === 'open') && t >= r.closeAt) return 'closed'; /* 締切の時刻を過ぎて、サーバーが締めるまでの数秒 */ return r.status === 'open' ? 'vote' : r.status; };
  const votesOf = (r) => Number(r.votes != null ? r.votes : r.participants && r.participants.total) || 0;
  const finished = (r) => !r.refunded && (r.status === 'decided' || r.status === 'done');
  /* 勝ち馬の決まり方（decision.reason。v2/outcome.js）を 1 行で */
  const REASONS = { band: '目標の幅に入る組み合わせから抽選', target: '幅に入る組み合わせがなく、目標にいちばん近い組み合わせ（必ず誰かは当てる）', cap_nowin: '上限を超えるので当たりなし（票のない組み合わせ）', cap_conflict: '全部の組み合わせが上限超え。いちばん少ない組み合わせ', nobody: '投票なし（自然の結果）', out_nowin: '票は全部、脱落した馬（落馬・競走除外）を選んでいたので当たりなし',
    heavy_only: '1台で番号が多いスマホの票だけ（起きやすさで抽選）', norepeat: '票の組み合わせが全部、直近の当たり端末の票だったので、その票の無い組み合わせから抽選', norepeat_conflict: '30 通り全部に直近の当たり端末の票。いちばん少ない組み合わせ' }; // norepeat・norepeat_conflict: 2026-10-31
  function reasonTxt(r) {
    const d = r.decision; if (!d || !d.reason) return '';
    const n = d.band && Array.isArray(d.band.combos) ? d.band.combos.length : 0;
    const t = (REASONS[d.reason] || d.reason) + (d.reason === 'band' && n ? '（候補 ' + n + ' 組）' : '') + (d.target ? '・目標 ' + ptT(d.target) : '') + (d.target && d.targetEff != null && d.targetEff !== d.target ? '・このレースは ' + ptT(d.targetEff) + ' に寄せる（ぶれ ×' + (Number(d.spreadF) || 1).toFixed(2) + '）' : '') + /* 配当のぶれ（2026-10-29） */ (d.reason !== 'nobody' ? '・当選額 ' + ptT(d.paid != null ? d.paid : d.payout) : '') + (d.cap ? '・上限 ' + ptT(d.cap) : '') + extraRuleTxt(d);
    return '<small class="hint memo-reason" style="display:block;margin:0">' + nwJoin(t, '・') + '</small>';
  }
  /* 直近の当たり端末・参加の多い店（2026-10-31。decision.noRepeat・decision.bigStore。v2/core.js の decideRace）: 効いたときだけ 1 つずつ */
  function extraRuleTxt(d) {
    let t = '';
    const nr = d.noRepeat;
    if (nr && nr.error) t += '・直近の当たり端末は読めず使わなかった';
    else if (nr && nr.devices > 0) t += '・直近の当たり端末を外した（' + fmtN(nr.devices) + '台）' + (nr.won ? '・それでも ' + fmtN(nr.won) + ' 票当たり' : '');
    const bs = d.bigStore;
    if (bs && bs.store) t += bs.applied ? '・参加の多い店（' + storeName(bs.store) + '）を優先' : '・参加の多い店（' + storeName(bs.store) + '）の票は候補になし';
    return t;
  }
  // 区切り（・や /）ごとのかたまりを途中で折り返さない（「看/板の絵柄」のような切れ方をなくす。文字はそのまま）
  const nwJoin = (t, sep) => { const p = t.split(sep), tail = sep.replace(/\s+$/, ''), gap = sep.length > tail.length ? ' ' : '<wbr>'; return p.map((x, i) => '<span class="nw">' + esc(x + (i < p.length - 1 ? tail : '')) + '</span>').join(gap); }; // 区切りは前のかたまりの終わりに付ける（行の頭に「・」「/」が来ない）
  const leftTxt = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return s >= 60 ? Math.floor(s / 60) + '分' + pad(s % 60) + '秒' : s + '秒'; };
  function nowCard(list, isToday) {
    if (!isToday) return '';
    const t = now(), cur = list.find((r) => statusOf(r) === 'vote'), next = list.find((r) => r.status === 'upcoming' && r.openAt > t && r !== cur);
    const live = list.find((r) => !r.refunded && (r.status === 'closed' || r.status === 'decided'));
    // 時刻は営業日の時計（深夜 1 時 → 25:00）。店を限定したレースは店名の札（2026-10-26）
    const tag = (r) => (r.test ? ' <span class="chip test">テスト</span>' : '') + (Array.isArray(r.storeIds) && r.storeIds.length ? ' ' + storesChip(r.storeIds) : '');
    if (cur) {
      return '<div class="nowcard"><div class="big"><b class="mono">' + bizHM(cur.at) + '</b> <span class="status st-open">投票中</span>' + tag(cur) + '</div>' +
        '<div class="sub">締切まで <b data-until="' + cur.closeAt + '">' + leftTxt(cur.closeAt - t) + '</b>・参加 <b>' + fmtN(votesOf(cur)) + '人</b>' + (next ? '・次は ' + bizHM(next.at) : '') + '</div></div>';
    }
    if (live) return '<div class="nowcard"><div class="big"><b class="mono">' + bizHM(live.at) + '</b> <span class="status st-decided">レース中</span>' + tag(live) + '</div><div class="sub">参加 ' + fmtN(votesOf(live)) + '人' + (next ? '・次は ' + bizHM(next.at) : '') + '</div></div>';
    if (next) return '<div class="nowcard"><div class="big">次のレース <b class="mono">' + bizHM(next.at) + '</b>' + tag(next) + '</div><div class="sub">投票は ' + bizHM(next.openAt) + ' から（あと <b data-until="' + next.openAt + '">' + leftTxt(next.openAt - t) + '</b>）</div></div>';
    return '<div class="nowcard"><div class="big">今日のレースは終わりました</div></div>';
  }
  // 今日のいちばん上: 店のテレビの今のゲーム（切り替えは「テレビ」タブ）
  function tvStrip() {
    if (!cfg.stores.length) return '';
    return '<div class="tvstrip" id="tvStrip"><span class="lb">テレビ</span>' + cfg.stores.map((s) => { const g = sset(s).tvGame; return '<span class="chip' + (g === 'derby' ? ' on' : '') + '">' + esc(s.name) + ' ' + (g === 'derby' ? 'DERBY' : 'SLOT') + '</span>'; }).join('') +
      '<button type="button" class="btn xs ghost" data-act="go-tv">切り替え ›</button></div>';
  }
  // 勝ち（1着→2着 倍率）と当たった人数
  function resultHtml(r) {
    const res = r.result; if (!res || res.winner == null) return '';
    const odds = res.comboOdds != null ? res.comboOdds : res.finalExacta && res.combo ? res.finalExacta[res.combo] : null;
    const ws = (r.winners || []).filter((w) => r.test || !w.test), n = ws.length;
    return '<b class="combo">' + noOf(r, res.winner) + '番 → ' + noOf(r, res.second) + '番</b> <span class="hint">' + per1(odds) + '</span>' +
      (r.refunded ? ' <small class="hint">取り消し（受け取りなし）</small>' : r.status === 'done' || r.status === 'decided' ? ' <small class="hint">' + (n ? '当たり ' + n + '人' : '当たりなし') + '</small>' : '') +
      (res.incident ? ' <small class="hint" style="color:#d33">' + noOf(r, res.incident.horse) + '番 ' + (res.incident.type === 'fall' ? '落馬' : '競走除外') + '</small>' : ''); // 脱落（2026-11-04）
  }
  function viewRaces() {
    const list = racesData || [];
    const real = list.filter((r) => !r.test && !r.refunded);
    const sum = real.reduce((a, r) => { if (finished(r)) { a.paid += Number(r.paidTotal) || 0; a.target += Number(r.payoutTarget) || 0; a.unpaid += Number(r.unpaidTotal) || 0; a.done++; } a.votes += votesOf(r); return a; }, { paid: 0, target: 0, unpaid: 0, done: 0, votes: 0 });
    const isToday = raceDate === bizToday();
    /* これから（投票中を含む。近い順に 3 件）と、終わったレース（新しい順）。取り消したレースはいつも見せる */
    const coming = list.filter((r) => r.status === 'upcoming' && !r.refunded), done = list.filter((r) => r.status !== 'upcoming' || r.refunded).reverse();
    const shownDone = raceAll ? done : done.filter((r, i) => i < 5 || r.refunded || r.id === refundOpen);
    const hidden = done.length - shownDone.length + Math.max(0, coming.length - 3);
    const rows = coming.slice(0, raceAll ? coming.length : 3).concat(shownDone);
    /* 1 行（PC は表、スマホはカード。td の data-l がカードの見出し）。勝ち馬の決まり方・演出は「勝ち馬の決まり方を見る」のときだけ */
    const td = (l, html, cls) => '<td' + (cls ? ' class="' + cls + '"' : '') + (l ? ' data-l="' + l + '"' : '') + '>' + html + '</td>';
    const row = (r) => {
      const stK = statusOf(r), st = STATUS[stK] || [r.status, 'st-upcoming'];
      const canRefund = ['closed', 'decided', 'done'].indexOf(r.status) >= 0 && !r.refunded;
      const open = refundOpen === r.id && canRefund, before = r.status === 'upcoming' && stK === 'upcoming';
      const money = r.test ? '<small class="hint">テスト（払わない）</small>' : finished(r) ? ptN(r.paidTotal) + '<span class="hint tg"> / ' + ptN(r.payoutTarget) + '</span>' : '<span class="hint">目標 </span>' + ptN(r.payoutTarget);
      return '<tr class="' + (stK === 'vote' ? 'now' : r.status === 'upcoming' ? '' : 'past') + (r.refunded ? ' voided' : '') + (r.test ? ' testrace' : '') + (open ? ' rfopen' : '') + '" data-race="' + esc(r.id) + '">' +
        /* 時刻は営業日の時計（25:00）。店の札: 「全店」か「上野・札幌」（以前の形の storeId の「だけ」はそのまま） */
        td('', '<b class="mono" style="font-size:15px">' + bizHM(r.at) + '</b>' + (r.test ? ' <span class="chip test">テスト</span>' : '') + (r.storeId ? '<small class="hint"> ' + esc(storeName(r.storeId)) + 'だけ</small>' : ' ' + storesChip(r.storeIds)) + (before ? '<small class="hint vfrom"> 投票 ' + bizHM(r.openAt) + '〜</small>' : ''), 'head') +
        td('', '<span class="status ' + st[1] + '">' + st[0] + '</span>') +
        td(before && !votesOf(r) ? '' : '参加', before && !votesOf(r) ? '' : fmtN(votesOf(r)) + '人', 'n') +
        td(finished(r) && !r.test ? '当選額 / 目標' : '', money, 'n') +
        td(r.result ? '結果' : '', resultHtml(r) + (memoOn ? reasonTxt(r) + cueTxt(r) : ''), 'full') +
        td('', canRefund && !open ? '<button class="btn xs ghost" data-act="race-refund" data-id="' + esc(r.id) + '" aria-expanded="false">レース取消</button>' : '', 'right') + '</tr>' +
        (open ? '<tr class="rfrow"><td colspan="6">' + refundBox(r) + '</td></tr>' : '');
    };
    /* 祝日（2026-10-27）: 見出しの日付の横に「祝日・文化の日」の金の札。保存済みの決まりでその日に祝日の予定を使うなら一文 */
    const holUsed = isHoliday(raceDate) && usesHoliday(tplsFromRules(cfg.rules), raceDate);
    return '<div class="panel" id="racePanel"><h3>' + (isToday ? '今日のレース' : esc(fmtDay(raceDate)) + 'のレース') + holidayChip(raceDate, 'hd') + '<span class="sp"></span>' + (isToday ? '<button type="button" class="btn xs ghost" data-act="races-reload">最新にする</button>' : '') + '</h3>' +
      (isToday ? stallHtml() : '') + /* 進行役のテレビが止まっている（2026-10-28） */
      (holUsed ? '<p class="hint holhint">祝日の決まりを使っています</p>' : '') +
      (isToday ? tvStrip() : '') +
      nowCard(list, isToday) +
      '<div class="summary" id="raceSum"><div class="stat"><small>終わったレース</small><b>' + sum.done + ' / ' + real.length + '</b></div><div class="stat"><small>参加（票の数）</small><b>' + fmtN(sum.votes) + '人</b></div>' +
      '<div class="stat"><small>当選額 / 目標</small><b>' + ptN(sum.paid) + '<span class="of"> / ' + ptN(sum.target) + '</span></b></div><div class="stat' + (sum.unpaid ? ' ng' : '') + '"><small>まだ渡していない</small><b>' + ptN(sum.unpaid) + '</b></div></div>' +
      (list.some((r) => r.test) ? '<p class="hint" style="margin:2px 0 6px">テストのレースは数字に入れていません（当たっても払いません）。</p>' : '') +
      (racesErr ? '<div class="err">' + esc(racesErr) + '</div>' : '') +
      (racesData == null ? '<div class="empty">読み込み中…</div>' : !list.length ? '<div class="empty">この日のレースはありません</div>' :
        '<div class="tbl"><table class="cards rl"><tr class="hd"><th>走り出す</th><th>状態</th><th class="n">参加</th><th class="n">当選額 / 目標</th><th>結果（1着 → 2着）</th><th></th></tr>' +
        rows.map(row).join('') + '</table></div>' +
        (hidden || raceAll ? '<div class="acts l"><button class="btn sm ghost" data-act="race-all">' + (raceAll ? '少なく表示' : 'ほか ' + hidden + ' 件のレースを表示') + '</button></div>' : '')) +
      '<div class="datebar"><span class="hint" style="margin:0">ほかの日:</span><button class="btn sm ghost" data-act="rq" data-n="-1" aria-label="前の日">◀ 前の日</button><input type="date" id="rdate" value="' + esc(raceDate) + '" aria-label="日付"><button class="btn sm ghost" data-act="rq" data-n="1" aria-label="次の日">次の日 ▶</button>' + (isToday ? '' : '<button class="btn sm ghost" data-act="rq" data-n="0">今日へ</button>') + '</div>' +
      '<div class="acts l"><button class="btn link" data-act="memo" aria-pressed="' + memoOn + '">' + (memoOn ? '勝ち馬の決まり方を隠す' : '勝ち馬の決まり方を見る（オーナー用）') + '</button></div>' +
      (memoOn ? '<div class="explain" id="explainBox">' + explainHtml(cfg.tuning) + '</div>' : '') + '</div>';
  }
  /* 勝ち馬（1着→2着）の決まり方（オーナー用）。今の調整の値で書く。今日の「勝ち馬の決まり方を見る」と、調整の「くわしく」で同じ文 */
  function explainHtml(T) {
    const pc = (v) => Math.round((Number(v) || 0) * 100) + '%', tg = 30000;
    const lo = Math.ceil(tg * (1 - (Number(T.bandBelow) || 0)) - 1e-9), hi = Math.floor(tg * (1 + (Number(T.bandAbove) || 0)) + 1e-9);
    const cap = (v) => (Number(v) > 0 ? ptT(v) : 'なし'), sp = spreadOfT(T);
    return '<b class="exh">勝ち馬（1着 → 2着）の決まり方</b><ol class="exl">' +
      '<li>締切のあと、票の入った組み合わせごとに「当たったら渡す額の合計」（票の数 × 100pt × 倍率）を出します。倍率は見せていた値から<b>下げ ' + pc(T.shiftDown) + '〜上げ ' + pc(T.shiftUp) + '</b>の間で動かせます（1.0 倍より下げません）。</li>' +
      '<li>合計が<b>当選額の目標の幅</b>（目標の −' + pc(T.bandBelow) + '〜＋' + pc(T.bandAbove) + '。目標 ' + ptT(tg) + ' なら ' + fmtN(lo) + '〜' + ptT(hi) + '）に入る組み合わせがあれば、その中から起きやすさに合わせて抽選します。倍率は<b>見せていた倍率をなるべくそのまま</b>にし、幅に入れるのに要る分だけ動かします。</li>' +
      (sp > 0 ? '<li><b>配当のぶれ ' + pc(sp) + '</b>: レースごとに、寄せる額を目標の ' + spreadRange(sp) + ' の間でばらつかせます（幅はそのまわり）。毎レース目標ちょうどにはなりません。</li>' : '<li>配当のぶれは 0%（毎レース目標のまわりに寄せます）。</li>') +
      '<li>幅に入るものが無ければ、目標にいちばん近い組み合わせにします＝<b>必ず誰かは当てる</b>。</li>' +
      '<li>ただし<b>払い出しの上限</b>（1 レース ' + cap(T.payoutCap) + '・1 日 ' + cap(T.payoutCapDay) + '）を超える組み合わせは選びません。上限は「必ず誰かは当てる」より強い決まりです。票の入ったどの組み合わせも上限を超えるときは、票の入っていない組み合わせ＝<b>当たりなし</b>になります。</li>' +
      (T.noRepeatWin === true ? '<li><b>直近の当たり端末を当てない</b>: 直近 ' + nrRacesOf(T) + ' レース（テスト・取り消しは数えない）で当たったスマホの票が入った組み合わせは選びません。残りに票が無ければ、その票の無い組み合わせから起きやすさで抽選（当たりなしもある）。上限のほうが強い決まりです。</li>' : '') +
      (T.favorBigStore === true ? '<li><b>参加人数が多い店から当たりを出す</b>: 上の決まりで残った候補の中に、参加がいちばん多い店の票が入った組み合わせがあれば、その中から選びます（同じ人数・1 店だけのレースは何もしない）。</li>' : '') +
      '<li><b>誰も投票していない</b>レースは自然の結果のまま。テストの票しかないときは払わないので上限を見ません。</li>' +
      '<li>決めた 1着 → 2着 の順にゴールするように走りを作ります（人気の倍率の表示はそのまま）。</li></ol>';
  }
  /* その場のレース取消（v4: まだ渡していない当たりを取り消す。渡した分はそのまま。参加無料なので返すものはない） */
  function refundBox(r) {
    return '<div class="rfbox" id="refundPanel"><b>' + esc(fmtDay(bizYmd(r.at))) + ' ' + bizHM(r.at) + ' のレースを取り消しますか？</b><small>参加 ' + fmtN(votesOf(r)) + ' 人' + (r.test ? '・テストのレース' : '') + '</small>' +
      '<div class="rfnums"><div><small>取り消す当選額（まだ渡していない）</small><b>' + ptN(r.unpaidTotal) + '</b></div><div><small>もう渡した当選額（そのまま）</small><b>' + ptN(r.claimedTotal) + '</b></div></div>' +
      '<div class="rfwarn">元に戻せません</div>' +
      '<div class="rfacts"><button class="btn ghost" data-act="race-refund" data-id="' + esc(r.id) + '">やめる</button><button class="btn danger" data-act="refund" data-id="' + esc(r.id) + '">取り消す</button></div></div>';
  }

  /* ======================================================================
     調整（v4: 投票の秒数・元の額・倍率のずらし幅（上限なし）・当たりの幅・払い出しの上限・馬の見た目・そのほか・テスト用）
     ====================================================================== */
  const pct = (v) => Math.round((Number(v) || 0) * 100);
  function voteExample(sec) {
    if (!(sec > 0)) return '';
    const m = 21 * 60 * 60 - sec, h = Math.floor(m / 3600), mi = Math.floor((m % 3600) / 60), s = m % 60;
    return '例: 21:00 のレースは <b>' + pad(h) + ':' + pad(mi) + (s ? ':' + pad(s) : '') + '</b> から投票（' + secTxt(sec) + '）。テレビの QR はずっと出ています。';
  }
  /* ずらし幅の例（見せた倍率 10.0 倍のとき）。入力のたびに書き直す */
  function shiftExample(up, down) {
    const o = 10, lo = Math.max(1, Math.round(o * (1 - down) * 10) / 10), hi = Math.min(999.9, Math.round(o * (1 + up) * 10) / 10);
    return '見せた倍率が 10.0 倍なら、確定は <b>' + lo.toFixed(1) + '〜' + hi.toFixed(1) + ' 倍</b>の間（当たれば ' + fmtN(payFor(lo)) + '〜' + ptT(payFor(hi)) + '）。';
  }
  /* 当たりの幅の例（目標 30,000pt のとき）。入力のたびに書き直す */
  function bandExample(below, above) {
    if (!(below > 0) && !(above > 0)) return '幅が両方 0% なので、目標にいちばん近い組み合わせが勝ちます';
    const tg = 30000, lo = Math.ceil(tg * (1 - below) - 1e-9), hi = Math.floor(tg * (1 + above) + 1e-9);
    return '目標 ' + ptT(tg) + ' なら <b>' + fmtN(lo) + '〜' + ptT(hi) + '</b> に入る組み合わせから、起きやすさで抽選。無ければいちばん近い組み合わせ（必ず誰かは当てる）';
  }
  /* 配当のぶれ（2026-10-29）: 0〜0.8。レースごとに目標 ×（1 − ぶれ）〜 ×（1 + ぶれ ÷ 4）に寄せる。v2/outcome.js の spreadFactor と同じ範囲 */
  const spreadOfT = (T) => (T && T.payoutSpread != null ? Number(T.payoutSpread) || 0 : 0.3);
  const spreadRange = (s) => Math.round((1 - s) * 100) + '%〜' + Math.floor((1 + s / 4) * 1000 + 1e-6) / 10 + '%';
  function spreadExample(s) {
    if (!(s > 0)) return '0 なので今までどおり、毎レース目標ちょうどのまわりに寄せます。上限は必ず守ります';
    const tg = 30000;
    return 'レースごとに目標の <b>' + spreadRange(s) + '</b> の間でばらつきます（目標 ' + ptT(tg) + ' なら ' + fmtN(Math.round(tg * (1 - s))) + '〜' + ptT(Math.round(tg * (1 + s / 4))) + ' のどこかに寄せる）。上限は必ず守ります';
  }
  /* 1 台の会計番号の上限（2026-10-27）の例文。1 は使えない（全員の票が数えられなくなる） */
  function billsExample(n) {
    n = Math.round(Number(n) || 0);
    if (!n) return '使っていません（1台で何個の会計番号を使っても、決め方は同じ）。';
    if (n === 1) return '<span class="err" style="display:inline">1 は使えません（0 か 2〜99）</span>';
    return '友だちの分を1台で入れる（' + (n - 1) + ' 個まで）はふつうどおり。' + n + ' 個以上は、決め方に数えず、管理の「集計」の「注意」に出ます（お客さん・スタッフの画面は変わりません）。';
  }
  /* オン・オフの行（2026-10-31）: 右に「使う」のチェック。id は n-<key>（保存のときに DOM から読む） */
  const toggleRow = (label, hint, key, on) => '<div class="row tog" id="row-' + key + '"><div class="lbl">' + label + (hint ? '<small>' + hint + '</small>' : '') + '</div>' +
    '<label class="check tog"><input type="checkbox" id="n-' + key + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(label) + '"><span>' + (on ? '使う' : '使わない') + '</span></label></div>';
  /* スタンプラリー（2026-11-03）: 調整の stamp = { on, cost, vote, win, near }（v2/core.js の stampOf と同じ既定） */
  const stampOfT = (T) => { const s = (T && T.stamp && typeof T.stamp === 'object') ? T.stamp : {}, D = DEF_TUNING.stamp, n = (k) => (Number.isInteger(Number(s[k])) ? Number(s[k]) : D[k]); return { on: s.on === true, cost: Math.max(1, n('cost')), vote: n('vote'), win: n('win'), near: n('near') }; };
  const stampExample = (S) => (S.on
    ? 'いま: <b>使う</b>。投票で +' + S.vote + '・当たりで +' + S.win + '・1 頭からみで +' + S.near + '（1 レースで最大 ' + (S.vote + Math.max(S.win, S.near)) + ' 個）。<b>' + S.cost + ' 個</b>で そのレースの 2 票目。スタンプが付くのは結果の発表のとき。初参加ボーナスが使える人はそちらが先。スタッフが番号を空けて 2 票目が消えたら ' + S.cost + ' 個戻ります。スマホごと（匿名ログインの端末）にたまり、会計番号やニックネームにはひもづきません'
    : 'いま: <b>使わない</b>。スマホにスタンプのカードは出ず、たまりません（使うに戻すと、前にたまっていた分はそのまま残っています）');
  const stampForm = (T) => { const S = stampOfT(T), g = (k, key) => (numOk(key) ? Math.round(numOf(key)) : S[k]); return { on: ckOf('stampOn'), cost: g('cost', 'stampCost'), vote: g('vote', 'stampVote'), win: g('win', 'stampWin'), near: g('near', 'stampNear') }; };
  /* 入れてほしいドリンク（2026-12-07）: 調整の ask = { on, stores }（v2/core.js の askOf と同じ）。答えの一覧は api('asks') */
  const askOfT = (T) => { const a = (T && T.ask && typeof T.ask === 'object') ? T.ask : {}; return { on: a.on === true, stores: (Array.isArray(a.stores) ? a.stores : []).filter((x) => typeof x === 'string') }; };
  const askForm = (T) => { const A = askOfT(T); return { on: ckOf('askOn'), stores: cfg.stores.map((x) => x.id).filter((id) => { const el = $('n-askStore-' + id); return el ? !!el.checked : A.stores.indexOf(id) >= 0; }) }; };
  let askRows = null, askBusy = false;
  function askListHtml() {
    if (askBusy) return '<p class="hint">読み込み中…</p>';
    if (!askRows) return '<button type="button" class="btn sm" data-act="askLoad">答えを読み込む</button>';
    if (!askRows.length) return '<p class="hint">まだ答えはありません</p><button type="button" class="btn sm" data-act="askLoad">最新にする</button>';
    const by = {}; askRows.forEach((x) => { const k = x.text.trim(); by[k] = (by[k] || 0) + 1; });
    const top = Object.keys(by).sort((a, b) => by[b] - by[a] || a.localeCompare(b, 'ja'));
    return '<p class="hint">答えた人 <b>' + fmtN(askRows.length) + '</b> 人</p>' +
      '<div class="tbl"><table class="asktop"><tr><th>ドリンク</th><th class="n">人数</th></tr>' + top.map((k) => '<tr><td>' + esc(k) + '</td><td class="n">' + fmtN(by[k]) + '</td></tr>').join('') + '</table></div>' +
      '<details class="fold"><summary>1 人ずつ見る</summary><div class="in"><div class="tbl asktbl"><table><tr><th>日</th><th>店</th><th>名前</th><th>ドリンク</th></tr>' +
      askRows.map((x) => '<tr><td>' + esc(x.day ? fmtDay(x.day) : '') + '</td><td>' + esc(x.store) + '</td><td>' + esc(x.nick) + '</td><td>' + esc(x.text) + '</td></tr>').join('') + '</table></div></div></details>' +
      '<button type="button" class="btn sm" data-act="askLoad">最新にする</button>';
  }
  const ckOf = (key) => { const el = $('n-' + key); return el ? !!el.checked : !!(cfg.tuning && cfg.tuning[key] === true); };
  /* 直近の当たり端末を当てない（2026-10-31）: 数えるレースは 1〜50（v2/core.js の NOREPEAT_MAX）・初期 10 */
  const NOREPEAT_MAX = 50;
  const nrRacesOf = (T) => { const n = Math.floor(Number(T && T.noRepeatRaces)); return n >= 1 && n <= NOREPEAT_MAX ? n : 10; };
  function noRepeatExample(on, n) {
    return '直近 ' + n + ' レースで当たったスマホ（端末）は、次の当たりから外します。テストのレースは数えません。' + (on ? '' : '<b>いまは使っていません。</b>');
  }
  /* 参加人数が多い店から当たりを出す（2026-10-31） */
  function bigStoreExample(on) {
    return 'そのレースで参加（会計番号）がいちばん多い店の票が入った組み合わせを、当たりの候補の中から先に選びます。上限・直近の当たり端末・当選額の目標が先です。同じ人数の店があるとき・1 店だけのレースは何もしません。' + (on ? '' : '<b>いまは使っていません。</b>');
  }
  function viewTuning() {
    const T = cfg.tuning;
    const cur = TUNE_PRESETS.find((p) => Math.abs(p[2].volatility - T.volatility) < 1e-6 && Math.abs(p[2].shiftUp - T.shiftUp) < 1e-6 && Math.abs(p[2].shiftDown - T.shiftDown) < 1e-6);
    const up = pct(T.shiftUp), down = pct(T.shiftDown);
    return '<div class="panel" id="votePanel"><h3>投票と当選額</h3>' +
      stepRow('投票の時間', '走り出す時刻の何秒前から投票できるか。全店同じ', 'voteSec', T.voteSec, '秒', 10, 3600, 10) +
      '<p class="hint" id="voteEx">' + voteExample(T.voteSec) + '</p>' +
      fixedRow('テストレースの投票', 'スタッフのスマホの「テストレース」。当たっても払いません', TEST_VOTE_SEC + '秒', 'fixTest') +
      fixedRow('元の額', '当選額 ＝ 100pt × 2 連単の倍率（100pt 単位に切り上げ。12.4 倍 → 1,300pt）', STAKE + 'pt', 'fixStake') +
      '</div>' +
      '<div class="panel" id="oddsPanel"><h3>倍率と当たりの決め方 <small class="qsub">オーナー用・店舗には見せない</small></h3>' +
      stepRow('確定の倍率を上げる幅', '締切のあと、見せていた倍率より上げてよい幅。上限なし', 'shiftUp', up, '%', 0, 1000000, 1) +
      '<div class="warnmsg bigwarn" id="warnUp"' + (up > BIG_SHIFT ? '' : ' hidden') + '>見た倍率と大きく変わります（上げ ' + up + '%）</div>' +
      stepRow('確定の倍率を下げる幅', '0〜100%。倍率は 1.0 倍より下げません（当たった人は最低 100pt）', 'shiftDown', down, '%', 0, 100, 1) +
      '<div class="warnmsg bigwarn" id="warnDown"' + (down > BIG_SHIFT ? '' : ' hidden') + '>見た倍率と大きく変わります（下げ ' + down + '%）</div>' +
      '<p class="hint" id="shiftEx">' + shiftExample(T.shiftUp, T.shiftDown) + '</p>' +
      stepRow('当たりの幅（目標より少ない側）', '当選額の合計が目標より何%少なくてもよいか', 'bandBelow', pct(T.bandBelow), '%', 0, 50, 1) +
      stepRow('当たりの幅（目標より多い側）', '当選額の合計が目標より何%多くてもよいか', 'bandAbove', pct(T.bandAbove), '%', 0, 50, 1) +
      '<p class="hint" id="bandEx">' + bandExample(T.bandBelow, T.bandAbove) + '</p>' +
      stepRow('配当のぶれ', '0 で今までどおり目標ちょうどに寄せる。30% なら目標の 70%〜107% の間でレースごとにばらつく。上限は必ず守る', 'payoutSpread', pct(spreadOfT(T)), '%', 0, 80, 1) +
      '<p class="hint" id="spreadEx">' + spreadExample(spreadOfT(T)) + '</p>' +
      stepRow('払い出しの上限（1 レース）', '0 = なし。1 レースの当選額の合計', 'payoutCap', T.payoutCap || 0, 'pt', 0, 99999900, 100) +
      stepRow('払い出しの上限（1 日）', '0 = なし。全店の 1 日の当選額の合計', 'payoutCapDay', T.payoutCapDay || 0, 'pt', 0, 999999900, 100) +
      stepRow('ビッグレースの上限（1 レース）', '0 = なし。ビッグレースはふだんの上限（1 レース・1 日）の代わりにこれを使います', 'bigCap', T.bigCap == null ? 100000 : T.bigCap, 'pt', 0, 99999900, 100) + /* 2026-11-11 オーナー「ビッグレースだけ別の上限」 */
      '<p class="hint capnote">上限は「必ず誰かは当てる」より<b>強い</b>決まりです。上限を超える組み合わせしかないときは<b>当たりなし</b>になります。</p>' +
      stepRow('1台の会計番号の上限', '1台のスマホが1レースでこの数以上の会計番号を使うと、その票は「必ず誰かは当てる」に数えません（自然に当たれば払います）。0 = 使わない', 'maxBillsPerDevice', T.maxBillsPerDevice == null ? 4 : T.maxBillsPerDevice, '個', 0, 99, 1) +
      '<p class="hint" id="billsEx">' + billsExample(T.maxBillsPerDevice == null ? 4 : T.maxBillsPerDevice) + '</p>' +
      /* 直近の当たり端末を当てない・参加人数が多い店から当たりを出す（2026-10-31 オーナー）。どちらも初期は使わない。保存は下の「保存」 */
      toggleRow('直近の当たり端末を当てない', '同じスマホが続けて当たらないようにする', 'noRepeatWin', T.noRepeatWin === true) +
      stepRow('数えるレース', '直近の何レースで当たったスマホを外すか（1〜' + NOREPEAT_MAX + '）', 'noRepeatRaces', nrRacesOf(T), 'レース', 1, NOREPEAT_MAX, 1) +
      '<p class="hint" id="noRepeatEx">' + noRepeatExample(T.noRepeatWin === true, nrRacesOf(T)) + '</p>' +
      toggleRow('参加人数が多い店から当たりを出す', 'そのレースで参加がいちばん多い店の票を先に当てる', 'favorBigStore', T.favorBigStore === true) +
      '<p class="hint" id="bigStoreEx">' + bigStoreExample(T.favorBigStore === true) + '</p>' +
      /* スタンプラリー（2026-11-03 公開。オーナー 11/2「10 個で 2 票目、投票 1・当たり 3・1 頭からみ 1」）: 端末（スマホ）ごとにたまる。付くのは結果の発表のとき。保存は下の「保存」 */
      toggleRow('スタンプラリー', '投票するとスマホにスタンプがたまり、決めた数で そのレースの 2 票目を入れられる', 'stampOn', stampOfT(T).on) +
      stepRow('2 票目に使う数', '何個たまったら 2 票目を入れられるか', 'stampCost', stampOfT(T).cost, '個', 1, 100, 1) +
      stepRow('投票で付く数', '1 票ごと', 'stampVote', stampOfT(T).vote, '個', 0, 100, 1) +
      stepRow('当たりで付く数', '当たった票', 'stampWin', stampOfT(T).win, '個', 0, 100, 1) +
      stepRow('1 頭からみで付く数', 'はずれでも、選んだ 2 頭のどちらかが 1 着か 2 着', 'stampNear', stampOfT(T).near, '個', 0, 100, 1) +
      '<p class="hint" id="stampEx">' + stampExample(stampOfT(T)) + '</p>' +
      /* 入れてほしいドリンク（2026-12-07 オーナー「入れてほしいドリンクを入れてくれたら追加で競馬の投票」。上野だけで始める）: 保存は下の「保存」 */
      toggleRow('追加メニュー募集の回答で もう1票', '対象の店のお客さんが、スマホで「ソフトドリンク飲み放題に追加してほしい飲み物」を書いて送ると、もう 1 票（1 人 1 回）', 'askOn', askOfT(T).on) +
      '<div class="row" id="row-askStores"><div class="lbl">対象の店</div><div class="askstores">' + cfg.stores.map((x) => '<label class="check"><input type="checkbox" id="n-askStore-' + esc(x.id) + '"' + (askOfT(T).stores.indexOf(x.id) >= 0 ? ' checked' : '') + '><span>' + esc(x.name) + '</span></label>').join('') + '</div></div>' +
      '<details class="fold" id="askFold"' + (askRows ? ' open' : '') + '><summary>追加メニュー募集の答え</summary><div class="in" id="askList">' + askListHtml() + '</div></details>' +
      '<details class="fold" id="explainFold"><summary>勝ち馬の決まり方（くわしく）</summary><div class="in explain">' + explainHtml(T) + '</div></details>' +
      '</div>' +
      viewHorseLook(T) +
      '<div class="panel"><details class="fold" id="moreTune" style="border-top:0;margin:0"><summary>そのほかの調整 <small>倍率の作り方・演出・テレビの時間</small></summary><div class="in">' +
      '<h4 class="sumh">倍率の作り方</h4>' +
      '<div class="quick"><span class="hint" style="margin:0">まとめて:</span>' + TUNE_PRESETS.map((p) => '<button type="button" class="btn sm ghost" aria-pressed="' + !!(cur && cur[0] === p[0]) + '" data-act="tpreset" data-p="' + p[0] + '" title="' + esc(p[3]) + '">' + p[1] + '</button>').join('') + '</div>' +
      stepRow('払い戻し率', '見せる倍率の払い戻し率', 'payoutRate', pct(T.payoutRate), '%', 50, 99, 1) +
      stepRow('荒れやすさ', '1.0 がふつう。大きいほど人気薄が来る', 'volatility', T.volatility, '倍', 0.3, 2.5, 0.1) +
      viewCues(T) +
      /* 脱落（2026-11-04 オーナー「落馬とかゲートインできないみたいな演出」→「本当に脱落、票は外れ」「たまに」）: 裏の設定 tuning.incident = { rate, fall }（%） */
      '<h4 class="sumh">落馬・競走除外</h4><p class="hint">1 頭がレースから脱落します（落馬＝途中で騎手が落ちる／除外＝ゲートに入れない）。その馬を選んだ票は外れになります。決まるのは締切のあと。テストレースにも出ます。</p>' +
      stepRow('出す割合', '10 なら 10 レースに 1 回くらい。0 で出さない', 'incRate', incOfT(T).rate, '%', 0, 100, 1) +
      stepRow('そのうち落馬', '残りはゲートに入れず競走除外', 'incFall', incOfT(T).fall, '%', 0, 100, 1) +
      '<h4 class="sumh">テレビの時間</h4>' +
      stepRow('結果を見せる時間（初期値）', '店舗を追加したときの初期値（店ごとに変えられます）', 'resultSec', T.resultSec || 300, '秒', 10, 1800, 10) +
      stepRow('ゲートイン', '走り出す時刻からゲートが開くまで', 'gateSec', T.gateSec, '秒', 0, 60, 1) +
      stepRow('ゴール後', 'リプレイ・写真判定・勝ち馬（結果発表まで）', 'postSec', T.postSec, '秒', 0, 120, 1) +
      '</div></details></div>' +
      '<details class="panel" id="testPanel"><summary>テスト用（本番では使わない）</summary>' +
      '<p class="hint">時刻表とは別に、今すぐテストレースを作ります。投票 ' + TEST_VOTE_SEC + ' 秒・当たっても払わない・集計に入れない。</p>' +
      '<div class="range"><label class="f"><span>何秒後に走り出す</span><input type="number" id="trin" value="120" min="10" max="3600"></label><label class="f"><span>当選額の目標（pt）</span><input type="number" id="trpay" value="3000" min="1" max="' + PAY_MAX + '"></label>' +
      '<label class="f"><span>店舗</span><select id="trstore"><option value="">全店（同時）</option>' + cfg.stores.map((s) => '<option value="' + esc(s.id) + '">' + esc(s.name) + 'だけ</option>').join('') + '</select></label></div>' +
      '<div class="acts"><button class="btn ghost" data-act="test-race">テストレースを作る</button></div></details>' +
      '<div id="tuBoatErr"></div>' + // casa BOAT（2026-11-20）: この設定にすると競馬がボートと重なる、と断られた理由をここに赤字で出す（saveTuning）
      '<div class="savebar"><div class="msg" id="tumsg"></div><button type="button" class="btn ghost" data-act="tun-revert">元に戻す</button><button type="button" class="btn" data-act="tun-save" id="tusave">保存</button></div>';
  }
  /* 確定演出（店舗には見せない）: 演出ごとに「出す割合」と「当たる割合」を 1 行に。保存は下の「保存」ボタン（変えた演出だけ送る） */
  function stepMini(label, key, val, unit, min, max, step) {
    return '<div class="mini"><span>' + label + '</span><div class="stepper" data-k="' + key + '" data-min="' + min + '" data-max="' + max + '" data-step="' + step + '"><button type="button" data-act="st" data-d="-1" aria-label="減らす">◀</button>' +
      '<input class="pv" type="number" inputmode="decimal" id="n-' + key + '" value="' + val + '" min="' + min + '" max="' + max + '" step="' + step + '" style="--d:' + pvDigits(max, step) + '" aria-label="' + esc(label) + '"><i>' + unit + '</i><button type="button" data-act="st" data-d="1" aria-label="増やす">▶</button></div></div>';
  }
  function viewCues(T) {
    const cz = T.cues || DEF_CUES;
    return '<div id="cuesPanel"><h4 class="sumh">演出（1 着の馬のヒント）</h4>' +
      '<p class="hint"><b>出す</b>＝その演出が出る割合、<b>当たる</b>＝出たときに本当の 1 着の馬を指す割合。<b>100% ＝ 確定</b>。外れたときは別の馬を指します。</p>' +
      CUES.map(([k, name, how]) => { const c = cz[k] || DEF_CUES[k]; return '<div class="cue-row" data-cue="' + k + '"><div class="cn">' + esc(name) + '<small>' + esc(how) + '</small></div><div class="cs">' +
        stepMini('出す', 'cueShow_' + k, c.show, '%', 0, 100, 5) + stepMini('当たる', 'cueHit_' + k, c.hit, '%', 0, 100, 5) + '</div></div>'; }).join('') +
      '</div>';
  }
  /* 今日のレースの 1 行: 出た演出と、本当の 1 着を指していたか（○ / ×）。cues はサーバーが結果と一緒に決めたもの（管理と合言葉のあるテレビにだけ届く） */
  function cueTxt(r) {
    const cz = r.cues || (r.decision && r.decision.cues); if (!cz || !r.result) return '';
    const fired = CUES.filter(([k]) => cz[k] && cz[k].horse != null);
    const t = fired.length ? '演出: ' + fired.map(([k, name]) => { const h = cz[k].horse; return name + '→' + noOf(r, h) + '番 ' + (h === r.result.winner ? '○' : '×'); }).join(' / ') : '演出なし';
    return '<small class="hint cue-txt" style="display:block;margin:0">' + nwJoin(t, ' / ') + '</small>';
  }
  /* 馬の見た目（全店共通。v2/core.js の horseLook）: 押すとすぐ保存。全店のテレビが次のレースから同じ見た目にそろう */
  const HORSE_LOOKS = [['cute', 'かわいい（標準）'], ['real', '本物寄り']];
  function viewHorseLook(T) {
    const cur = T.horseLook === 'real' ? 'real' : 'cute';
    return '<div class="panel" id="hlookPanel"><h3>馬の見た目</h3><p class="hint">押すとすぐ保存。全店のテレビに次のレースから反映</p><div class="quick">' +
      HORSE_LOOKS.map(([v, l]) => '<button type="button" class="btn sm ' + (cur === v ? '' : 'ghost') + '" data-act="hlook" data-v="' + v + '" aria-pressed="' + (cur === v) + '">' + l + '</button>').join('') + '</div></div>';
  }
  async function saveHorseLook(v) {
    if (v !== 'cute' && v !== 'real') return;
    if ((cfg.tuning.horseLook || 'cute') === v) return;
    const btns = main.querySelectorAll('[data-act="hlook"]'); btns.forEach((x) => { x.disabled = true; });
    try {
      await api('saveTuning', { horseLook: v }); cfg.tuning.horseLook = v;
      btns.forEach((x) => { const on = x.dataset.v === v; x.classList.toggle('ghost', !on); x.setAttribute('aria-pressed', String(on)); }); // ほかの欄の書きかけを消さないよう、ボタンだけ直す
      toast('馬の見た目を「' + (v === 'real' ? '本物寄り' : 'かわいい') + '」にしました。全店のテレビに次のレースから反映されます');
    } catch (e) { toast(errText(e)); }
    finally { btns.forEach((x) => { if (document.contains(x)) x.disabled = false; }); }
  }
  const CUE_KEYS = [].concat.apply([], CUES.map(([k]) => ['cueShow_' + k, 'cueHit_' + k]));
  const TUN_KEYS = ['stampCost', 'stampVote', 'stampWin', 'stampNear', 'voteSec', 'shiftUp', 'shiftDown', 'bandBelow', 'bandAbove', 'payoutSpread', 'payoutCap', 'payoutCapDay', 'bigCap', 'maxBillsPerDevice', 'noRepeatRaces', 'payoutRate', 'volatility', 'resultSec', 'gateSec', 'postSec', 'incRate', 'incFall' /* 2026-12-26 総点検: 落馬・競走除外の 2 欄も範囲の外は赤に（入力チェックから漏れていた） */].concat(CUE_KEYS);
  function validateTuning() {
    if (!$('tumsg')) return 1;
    const badKeys = TUN_KEYS.filter((k) => !numOk(k) || (k === 'maxBillsPerDevice' && $('n-' + k) && Number($('n-' + k).value) === 1)), bad = badKeys.length;
    if ($('n-maxBillsPerDevice')) { const one = Number($('n-maxBillsPerDevice').value) === 1, inR = numOk('maxBillsPerDevice'); $('n-maxBillsPerDevice').classList.toggle('bad', one || !inR); if ($('billsEx') && inR) $('billsEx').innerHTML = billsExample(numOf('maxBillsPerDevice')); } // 1 は範囲の中でも赤（numOk は 1 回だけ。2 回目で赤が消えていた）
    if ($('voteEx') && numOk('voteSec')) $('voteEx').innerHTML = voteExample(numOf('voteSec'));
    if ($('bandEx') && numOk('bandBelow') && numOk('bandAbove')) $('bandEx').innerHTML = bandExample(numOf('bandBelow') / 100, numOf('bandAbove') / 100);
    if ($('spreadEx') && numOk('payoutSpread')) $('spreadEx').innerHTML = spreadExample(numOf('payoutSpread') / 100);
    { // 直近の当たり端末・参加の多い店（2026-10-31）: 「使う／使わない」の字と例文をその場で
      ['noRepeatWin', 'favorBigStore', 'stampOn'].forEach((k) => { const el = $('n-' + k), sp = el && el.parentNode.querySelector('span'); if (sp) sp.textContent = el.checked ? '使う' : '使わない'; });
      if ($('noRepeatEx')) $('noRepeatEx').innerHTML = noRepeatExample(ckOf('noRepeatWin'), numOk('noRepeatRaces') ? Math.round(numOf('noRepeatRaces')) : nrRacesOf(cfg.tuning));
      if ($('bigStoreEx')) $('bigStoreEx').innerHTML = bigStoreExample(ckOf('favorBigStore'));
      if ($('stampEx')) $('stampEx').innerHTML = stampExample(stampForm(cfg.tuning)); /* スタンプラリー（2026-11-03） */
    }
    if (numOk('shiftUp') && numOk('shiftDown')) {
      const up = numOf('shiftUp'), down = numOf('shiftDown');
      if ($('shiftEx')) $('shiftEx').innerHTML = shiftExample(up / 100, down / 100);
      if ($('warnUp')) { $('warnUp').hidden = !(up > BIG_SHIFT); $('warnUp').textContent = '見た倍率と大きく変わります（上げ ' + fmtN(up) + '%）'; }
      if ($('warnDown')) { $('warnDown').hidden = !(down > BIG_SHIFT); $('warnDown').textContent = '見た倍率と大きく変わります（下げ ' + down + '%）'; }
    }
    { const mt = $('moreTune'); if (mt && !mt.open && mt.querySelector('.bad')) mt.open = true; } // 畳んだ欄にエラーがあれば開く
    { // 勝ち馬の決まり方（くわしく）も、入れている値で書き直す（範囲の外の欄は保存済みの値）
      const ex = main.querySelector('#explainFold .explain'), T0 = cfg.tuning, v = (k, div) => (numOk(k) ? numOf(k) / (div || 1) : T0[k]);
      if (ex) ex.innerHTML = explainHtml(Object.assign({}, T0, { shiftUp: v('shiftUp', 100), shiftDown: v('shiftDown', 100), bandBelow: v('bandBelow', 100), bandAbove: v('bandAbove', 100), payoutSpread: v('payoutSpread', 100), payoutCap: v('payoutCap'), payoutCapDay: v('payoutCapDay'), noRepeatWin: ckOf('noRepeatWin'), noRepeatRaces: numOk('noRepeatRaces') ? numOf('noRepeatRaces') : T0.noRepeatRaces, favorBigStore: ckOf('favorBigStore') }));
    }
    $('tumsg').innerHTML = bad ? '<div class="err">数字の範囲を確かめてください（赤い欄）</div>' : tunDirty ? '<div class="warnmsg">保存していない変更があります</div>' : '<div class="okmsg">保存済みです</div>';
    $('tusave').disabled = bad > 0 || !tunDirty;
    return bad;
  }
  async function saveTuning() {
    if (validateTuning()) return;
    const t = {
      voteSec: Math.round(numOf('voteSec')),
      shiftUp: Math.round(numOf('shiftUp')) / 100, shiftDown: Math.round(numOf('shiftDown')) / 100,
      bandBelow: Math.round(numOf('bandBelow')) / 100, bandAbove: Math.round(numOf('bandAbove')) / 100, payoutSpread: Math.round(numOf('payoutSpread')) / 100,
      payoutCap: Math.round(numOf('payoutCap')), payoutCapDay: Math.round(numOf('payoutCapDay')), bigCap: Math.round(numOf('bigCap')), maxBillsPerDevice: Math.round(numOf('maxBillsPerDevice')),
      noRepeatWin: ckOf('noRepeatWin'), noRepeatRaces: Math.round(numOf('noRepeatRaces')), favorBigStore: ckOf('favorBigStore'), /* 2026-10-31 */
      payoutRate: Math.round(numOf('payoutRate')) / 100, volatility: Math.round(numOf('volatility') * 10) / 10,
      resultSec: Math.round(numOf('resultSec')), gateSec: Math.round(numOf('gateSec')), postSec: Math.round(numOf('postSec')),
    };
    // 変えた項目だけ送る（ほかの画面で変えた項目を、この画面の古い値で戻さない）
    const T0 = cfg.tuning, near = (a, b) => Math.abs(Number(a || 0) - Number(b || 0)) < 1e-9;
    Object.keys(t).forEach((k) => { if (typeof t[k] === 'boolean' ? t[k] === (T0[k] === true) : near(t[k], T0[k] != null ? T0[k] : DEF_TUNING[k])) delete t[k]; }); // オン・オフは true / false で比べる（保存していない古いデータは初期値と比べる）
    { const cz = {}; CUES.forEach(([k]) => { const cur = (T0.cues && T0.cues[k]) || DEF_CUES[k], sh = Math.round(numOf('cueShow_' + k)), hi = Math.round(numOf('cueHit_' + k)), d = {}; if (!near(sh, cur.show)) d.show = sh; if (!near(hi, cur.hit)) d.hit = hi; if (Object.keys(d).length) cz[k] = d; }); if (Object.keys(cz).length) t.cues = cz; } /* 演出: 変えた演出・項目だけ */
    { const S0 = stampOfT(T0), S1 = stampForm(T0), d = {}; ['on', 'cost', 'vote', 'win', 'near'].forEach((k) => { if (S1[k] !== S0[k]) d[k] = S1[k]; }); if (Object.keys(d).length) t.stamp = d; } /* スタンプラリー（2026-11-03）: 変えた項目だけ */
    { const A0 = askOfT(T0), A1 = askForm(T0), d = {}; if (A1.on !== A0.on) d.on = A1.on; if (A1.stores.join() !== cfg.stores.map((x) => x.id).filter((id) => A0.stores.indexOf(id) >= 0).join()) d.stores = A1.stores; if (Object.keys(d).length) t.ask = d; } /* 入れてほしいドリンク（2026-12-07）: 変えた所だけ */
    { const I0 = incOfT(T0), d = {}, r = Math.round(numOf('incRate')), f = Math.round(numOf('incFall')); if (r !== I0.rate) d.rate = r; if (f !== I0.fall) d.fall = f; if (Object.keys(d).length) t.incident = d; } /* 脱落（2026-11-04）: 変えた所だけ */
    if (!Object.keys(t).length) { tunDirty = false; toast('変更はありません'); return keepScroll(render); }
    if (t.voteSec != null || t.gateSec != null || t.postSec != null) { // 2026-12-26 総点検: 秒数を変えると、いまの時刻表でレースの間が足りなくなることがある（黙って保存していた）→ 時刻表と同じ判定（validateTT）で確かめ、増えるなら聞く
      const tt0 = tt, or0 = ttOrig, tu0 = cfg.tuning; let n0 = 0, n1 = 0;
      try { tt = { tpls: tplsFromRules(cfg.rules) }; ttOrig = new Set(); tt.tpls.forEach((x) => x.rows.forEach((r) => ttOrig.add(x.id + '|' + r.t))); n0 = validateTT().n; cfg.tuning = Object.assign({}, tu0, t); n1 = validateTT().n; } finally { tt = tt0; ttOrig = or0; cfg.tuning = tu0; }
      if (n1 > n0 && !confirm('この秒数にすると、いまの時刻表でレースとレースの間が足りなくなります（' + (n1 - n0) + ' 件）。\n保存したあと、「時刻表」で赤い欄を直してください。\n保存しますか？')) return;
    }
    const big = (t.shiftUp != null && t.shiftUp * 100 > BIG_SHIFT) || (t.shiftDown != null && t.shiftDown * 100 > BIG_SHIFT);
    if (big && !confirm('倍率のずらし幅が大きいので、お客さんが見た倍率と確定の倍率が大きく変わります。\n（上げ ' + fmtN(pct(t.shiftUp != null ? t.shiftUp : T0.shiftUp)) + '%・下げ ' + pct(t.shiftDown != null ? t.shiftDown : T0.shiftDown) + '%）\n保存しますか？')) return;
    try { await api('saveTuning', t); }
    catch (e) {
      /* casa BOAT（2026-11-20）: 競馬の設定（投票の長さなど）を変えるとボートの時刻と重なるときは保存が断られる（boat_conflict）。
         その理由を、消えてしまう下の知らせだけでなく、この画面に赤字で残す（入力した値はそのまま。画面は作り直さない） */
      const box = $('tuBoatErr'), cs = (e && ((e.body && e.body.conflicts) || e.conflicts)) || [];
      if (box && e && (e.code === 'boat_conflict' || (e.body && e.body.error === 'boat_conflict'))) {
        box.style.cssText = 'position:sticky;bottom:64px;z-index:2;background:#0b0b0d;border-radius:10px'; // 下の保存の帯のすぐ上に、いつも見える所に出す
        box.innerHTML = '<div class="err boatcs"><b>保存できませんでした: ' + esc(errText(e)) + '</b>' + (cs.length > 1 ? '<p class="hint">ほかの日も合わせて ' + cs.length + ' 件、同じように重なります</p>' : '') + '<p class="hint">ボートの時刻表（「ボート」タブ）か、この設定を直してから保存してください</p></div>';
        toast('保存できませんでした（ボートと重なります）'); return;
      }
      throw e;
    }
    await reloadCfg(); tunDirty = false; toast('保存しました（これから作るレースから使われます）'); keepScroll(render);
  }

  /* ======================================================================
     馬（2026-10-30 オーナー「マスター画面から馬の一覧を出して、修正できるように。追加も修正もできるように」）
     一覧は調整値の horses（v2/core.js の cleanHorses と同じ決まり。保存は saveTuning({ horses })＝裏の設定 derbyConfig/secret）。
     保存していなければ初期の 16 頭（js/engine.js の POOL。admin.html で読む）。初期と同じ一覧を保存したときは null（＝初期のまま）で送る。
     「出走」の馬からレースごとに 6 頭（出走は 6 頭以上）。「休み」は一覧に残して走らせない。保存は「これから作るレース」から（作ってあるレース＝15 分ほど先までは前の馬）。
     実況の声: art/voice/index.json に名前の声（nm.<馬名>）がある馬は「実況で名前を読む ✓」、無い馬は「実況は馬番で読む」（js/commentary.js は声の無い名前を言わない）。
     声を作るのは開発の手元（node tools/make-voice.js --names …）。「実況の声について」に、そのまま渡せる文を出す
     ====================================================================== */
  const H_TYPES = [['nige', '逃げ'], ['senko', '先行'], ['sashi', '差し'], ['oikomi', '追込']];
  const H_COATS = [['bay', '鹿毛'], ['chestnut', '栗毛'], ['black', '青毛'], ['gray', '芦毛'], ['white', '白毛'], ['palomino', '月毛']]; // js/engine.js の COATS と同じ
  const H_STATS = [['spd', 'スピード'], ['sta', 'スタミナ'], ['pow', 'パワー']];
  const H_LV = [1, 2, 3, 4, 5].map((n) => [n, String(n)]);
  const H_MIN = 6, H_MAX = 40, H_NAME_MAX = 9; // core.js の HORSES_MIN・HORSES_MAX・HORSE_NAME_MAX と同じ
  // 馬名の書き方と決まり（core.js の horseName / horseNameErr と同じ式。管理画面は core.js を後から読むので自分でも持つ）
  const hName = (s) => {
    let t = String(s == null ? '' : s); try { t = t.normalize('NFKC'); } catch (e) { /* そのまま */ }
    return t.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).replace(/[-‐‑–—―−─～〜~]/g, 'ー').replace(/\s+/g, '');
  };
  const hNameErr = (n) => (!n ? '名前を入れてください' : !/^[ァ-ヶー]+$/.test(n) ? 'カタカナと「ー」だけで書いてください' : n.length < 2 || n.length > H_NAME_MAX ? '2〜' + H_NAME_MAX + '文字にしてください（いま ' + n.length + ' 文字）' : /^[ーァィゥェォッャュョヮヵヶ]/.test(n) ? '「ー」や小さい字で始めないでください' : '');
  let hs = null, hsDirty = false, hsVoice = null, hsVoiceErr = '', hsFoldOpen = false; // hs: 編集中のコピー { list: [{ k, name, type, spd, sta, pow, coat, off }] }／hsVoice: 声のある馬名（Set）
  const hsDefault = () => (window.Engine && Array.isArray(Engine.POOL) ? Engine.POOL : []);
  const hsPlain = (h) => { const o = { name: h.name, type: h.type, spd: Number(h.spd), sta: Number(h.sta), pow: Number(h.pow), coat: h.coat }; if (h.off) o.off = true; return o; };
  const hsCustom = () => (cfg && Array.isArray(cfg.tuning.horses) && cfg.tuning.horses.length ? cfg.tuning.horses : null);
  const hsSaved = () => hsCustom() || hsDefault();
  const sameAsDefault = (list) => JSON.stringify(list.map(hsPlain)) === JSON.stringify(hsDefault().map(hsPlain));
  function hsLoad() { hs = { list: hsSaved().map((h) => Object.assign({ k: nk() }, hsPlain(h))) }; hsDirty = false; }
  // 声のある馬名: art/voice/index.json の nm.<馬名>（と、以前の素材の name.<番号> の文）
  async function loadVoiceNames() {
    try {
      const r = await fetch('../art/voice/index.json?nc=' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status);
      const ix = await r.json(), set = new Set();
      Object.keys(ix.clips || {}).forEach((id) => { const m = /^[cex]:nm\.(.+)$/.exec(id); if (m) set.add(m[1]); else if (/^[cex]:name\.\d+$/.test(id)) set.add(ix.clips[id][2]); });
      hsVoice = set; hsVoiceErr = '';
    } catch (e) { hsVoice = null; hsVoiceErr = '実況の声の一覧を読めませんでした'; }
    if (tab === 'horses') paintHorses();
  }
  const hasVoice = (name) => !!(hsVoice && hsVoice.has(name));
  const hOpts = (list, v) => list.map(([k, l]) => '<option value="' + k + '"' + (String(v) === String(k) ? ' selected' : '') + '>' + l + '</option>').join('');
  function viewHorses() {
    if (!hs) hsLoad();
    if (!hs.list.length && !hsDefault().length) return '<div class="panel"><h3>馬</h3><p class="err">馬の一覧（js/engine.js）を読めませんでした。画面を読み込み直してください。</p></div>';
    return '<div class="panel" id="horsePanel"><h3>出走する馬 <small class="qsub">全店共通</small></h3>' +
      '<p class="hint">レースごとに、<b>出走</b>の馬から 6 頭を選んで走らせます。名前・脚質・能力（1〜5）・毛色を直せます。<b>休み</b>にした馬は一覧に残して走らせません。' +
      '保存すると<b>これから作るレース</b>から使われます（作ってあるレース＝15 分ほど先までは前の馬のまま）。</p>' +
      '<div class="hrs-sum" id="hrsSum"></div>' +
      '<div class="hrs-list" id="hrsList">' + hs.list.map(hrsRow).join('') + '</div>' +
      '<div class="acts l"><button type="button" class="btn ghost" data-act="hs-add" id="hsadd">＋ 馬を追加</button>' +
      (hsCustom() || !sameAsDefault(hs.list) ? '<button type="button" class="btn link" data-act="hs-default">初期の 16 頭に戻す</button>' : '') + '</div>' +
      '<details class="fold" id="hrsVoiceFold"' + (hsFoldOpen ? ' open' : '') + '><summary>実況の声について <small>新しい名前は、声を作るまで馬番で読みます</small></summary><div class="in" id="hrsVoice"></div></details>' +
      '</div>' +
      '<div class="savebar"><div class="msg" id="hsmsg"></div><button type="button" class="btn ghost" data-act="hs-revert">元に戻す</button><button type="button" class="btn" data-act="hs-save" id="hssave">保存</button></div>';
  }
  function hrsRow(h, i) {
    return '<div class="hrs-row' + (h.off ? ' off' : '') + '" data-hk="' + h.k + '">' +
      '<div class="hrs-no" aria-hidden="true">' + (i + 1) + '</div>' +
      '<label class="hrs-f hrs-name"><span>名前</span><input type="text" data-hf="name" value="' + esc(h.name) + '" maxlength="14" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="カタカナ 2〜9 文字"></label>' +
      '<label class="hrs-f hrs-type"><span>脚質</span><select data-hf="type">' + hOpts(H_TYPES, h.type) + '</select></label>' +
      H_STATS.map(([k, l]) => '<label class="hrs-f hrs-st hrs-' + k + '"><span>' + l + '</span><select data-hf="' + k + '">' + hOpts(H_LV, h[k]) + '</select></label>').join('') +
      '<label class="hrs-f hrs-coat"><span>毛色</span><select data-hf="coat">' + hOpts(H_COATS, h.coat) + '</select></label>' +
      '<div class="hrs-voice" data-hv></div>' +
      '<div class="hrs-ops"><button type="button" class="btn xs onoff' + (h.off ? '' : ' on') + '" data-act="hs-on" title="押すと切り替え">' + (h.off ? '休み' : '出走') + '</button>' +
      '<button type="button" class="btn xs ghost" data-act="hs-del">削除</button></div>' +
      '<div class="hrs-err err" data-he hidden></div></div>';
  }
  // 確かめ（core.js の cleanHorses と同じ決まり）: { errs: { 行の k: 名前のまちがい }, on: 出走の頭数, bad: まちがいの数 }
  function hsCheck() {
    const errs = {}, cnt = {};
    hs.list.forEach((h) => { cnt[h.name] = (cnt[h.name] || 0) + 1; });
    hs.list.forEach((h) => { const e = hNameErr(h.name) || (cnt[h.name] > 1 ? '同じ名前の馬がいます' : ''); if (e) errs[h.k] = e; });
    const on = hs.list.filter((h) => !h.off).length;
    return { errs, on, bad: Object.keys(errs).length + (on < H_MIN ? 1 : 0) + (hs.list.length > H_MAX ? 1 : 0) };
  }
  function paintHorses() {
    if (tab !== 'horses' || !hs || !$('hrsList')) return 0;
    const c = hsCheck();
    main.querySelectorAll('[data-hk]').forEach((row) => {
      const h = hs.list.find((x) => x.k === row.dataset.hk); if (!h) return;
      const e = c.errs[h.k] || '', er = row.querySelector('[data-he]');
      row.querySelector('[data-hf="name"]').classList.toggle('bad', !!e); er.hidden = !e; er.textContent = e;
      row.querySelector('[data-hv]').innerHTML = e ? '' : !hsVoice ? '<span class="chip">' + (hsVoiceErr ? '声の一覧を読めません' : '声を確かめています…') + '</span>'
        : hasVoice(h.name) ? '<span class="chip ok">実況で名前を読む ✓</span>' : '<span class="chip warn" title="声を作るまで、実況は「3番」のように馬番で読みます">実況は馬番で読む</span>';
    });
    const voiced = hs.list.filter((h) => !h.off && hasVoice(h.name)).length;
    $('hrsSum').innerHTML = '<span class="chip ' + (c.on < H_MIN ? 'ng' : 'ok') + '">出走 ' + c.on + ' 頭</span><span class="chip">一覧 ' + hs.list.length + ' 頭</span>' +
      (hsVoice ? '<span class="chip">実況で名前を読む ' + voiced + ' / ' + c.on + ' 頭</span>' : '') + (hsCustom() ? '' : '<span class="chip info">初期の 16 頭</span>');
    $('hsadd').disabled = hs.list.length >= H_MAX;
    paintHorseVoice();
    const nErr = Object.keys(c.errs).length;
    $('hsmsg').innerHTML = c.bad ? '<div class="err">' + (nErr ? '赤い欄を直してください（' + nErr + ' 頭）' : c.on < H_MIN ? '出走は ' + H_MIN + ' 頭以上にしてください（いま ' + c.on + ' 頭）' : '馬は ' + H_MAX + ' 頭までです') + '</div>'
      : hsDirty ? '<div class="warnmsg">保存していない変更があります</div>' : '<div class="okmsg">保存済みです</div>';
    $('hssave').disabled = c.bad > 0 || !hsDirty;
    return c.bad;
  }
  // 「実況の声について」の中身: 声の無い馬（保存済み）と、声を作る文（開発用。初期の 16 頭に無い名前だけを渡す＝tools/make-voice.js が初期の 16 頭は必ず作る）
  function paintHorseVoice() {
    const box = $('hrsVoice'); if (!box) return;
    const saved = hsSaved().map((h) => h.name), pool = hsDefault().map((h) => h.name);
    const extra = saved.filter((n) => pool.indexOf(n) < 0), missing = hsVoice ? saved.filter((n) => !hasVoice(n)) : [];
    const cmd = 'node tools/make-voice.js --names ' + extra.join(',');
    box.innerHTML = '<p class="hint">実況の声は、前もって録音した言葉をつないでいます。この画面で<b>足した名前・変えた名前</b>は、声を作るまで実況では<b>馬番で読みます</b>（例「3番」。ほかの馬の名前を言うことはありません）。' +
      'テレビ・スマホの表示（出馬表・結果）には、保存したレースからすぐ新しい名前が出ます。</p>' +
      (!hsVoice ? '' : missing.length ? '<p class="hint">声がまだ無い馬（保存済み）: <b>' + missing.map(esc).join('・') + '</b></p>' : '<p class="hint">保存済みの馬は、全部声があります。</p>') +
      (extra.length && missing.length ? '<p class="hint">声を作るとき（開発用）: 下の文を開発担当に渡してください（声を作ってから公開すると、実況で名前を読むようになります）。</p>' +
        '<div class="onceRow hrs-cmd"><code>' + esc(cmd) + '</code><button type="button" class="btn xs ghost" data-act="copy" data-copy="' + esc(cmd) + '">コピー</button></div>' : '');
  }
  const hsOf = (el) => { const r = el && el.closest && el.closest('[data-hk]'); return r && hs ? hs.list.find((h) => h.k === r.dataset.hk) || null : null; };
  function hsInput(el) {
    const h = hsOf(el), f = el.dataset && el.dataset.hf; if (!h || !f) return;
    if (f === 'name') h.name = hName(el.value); // 打っている途中の欄は書き換えない（日本語入力の変換中）。欄を離れたら整えた名前を入れる（focusout）
    else if (f === 'type' || f === 'coat') h[f] = el.value;
    else h[f] = Number(el.value);
    hsDirty = true; paintHorses();
  }
  const hsRerender = () => keepScroll(() => { main.innerHTML = viewHorses(); paintHorses(); });
  async function saveHorses() {
    if (paintHorses()) return;
    const list = hs.list.map(hsPlain), horses = sameAsDefault(list) ? null : list; // 初期と同じなら null（＝初期のまま。あとで初期の一覧が変わっても付いていく）
    const cur = hsCustom();
    if (JSON.stringify(horses) === JSON.stringify(cur ? cur.map(hsPlain) : null)) { hsLoad(); toast('変更はありません'); return hsRerender(); }
    await api('saveTuning', { horses });
    await reloadCfg(); hsLoad(); toast('保存しました（これから作るレースから使われます。作ってあるレースは前の馬のまま）'); hsRerender();
  }

  /* ======================================================================
     集計（v4: 票の数（参加人数）・当選額と目標・渡した額・まだ渡していない額・期限切れ。日ごと・店舗ごと）と、会計番号で探す
     テストのレース・テストの店は入らない（サーバーの集計に入れていない）
     ====================================================================== */
  let abuseMemo = null;
  async function loadStats() {
    statsData = null; statsErr = ''; if (tab === 'stats') keepScroll(() => { main.innerHTML = viewStats(); });
    const my = (loadStats.seq = (loadStats.seq || 0) + 1); // 期間・店舗を続けて変えたとき、遅れて届いた前の答えで上書きしない
    abuseData = null; abuseErr = '';
    const abKey = stFrom + '|' + stTo + '|' + (stStore || ''); // 2026-12-12 読み取りの枠: 同じ期間・店の「注意」は覚えた物を使う（「渡した」を押すたびに読み直さない。タブを押し直すと読み直す）
    const ab = abuseOff ? Promise.resolve() : abuseMemo && abuseMemo.key === abKey ? Promise.resolve().then(() => { if (my === loadStats.seq) abuseData = abuseMemo.x; }) : api('abuse', stFrom, stTo, stStore || undefined).then((x) => { abuseMemo = { key: abKey, x }; if (my === loadStats.seq) abuseData = x; }, (e) => { if (my !== loadStats.seq) return; if (e && (e.code === 'not_supported' || e.status === 404)) abuseOff = true; else abuseErr = errText(e); }); // 注意（2026-10-27。古いサーバーなら出さない）
    winsData = null; winsErr = '';
    const wn = fetchLogs('').then(async (l) => { const rows = winRows(l), void0 = await voidRaces(rows); rows.forEach((x) => { if (void0[x.raceId] && x.st === 'unpaid') x.st = 'void'; }); if (my === loadStats.seq) winsData = rows; }, (e) => { if (my === loadStats.seq) winsErr = errText(e); });
    try { const x = await api('stats', stFrom, stTo, stStore || undefined); if (my !== loadStats.seq) return; statsData = x; }
    catch (e) { if (my !== loadStats.seq) return; statsErr = errText(e); }
    await ab; await wn; if (my !== loadStats.seq) return;
    if (tab === 'stats') keepScroll(() => { main.innerHTML = viewStats(); });
  }
  const SK = ['races', 'votes', 'players', 'target', 'paid', 'claimed', 'expired', 'unclaimed'];
  const statRow = (x) => { const o = {}; SK.forEach((k) => { o[k] = Number(x && x[k]) || 0; }); if (!(x && x.unclaimed != null)) o.unclaimed = Math.max(0, o.paid - o.claimed - o.expired); return o; };
  const statDays = () => (statsData && statsData.days ? statsData.days.map((x) => Object.assign({ date: x.date }, statRow(x))) : []);
  function statTotal() {
    if (statsData && statsData.totals) return statRow(statsData.totals);
    return statDays().reduce((a, x) => { SK.forEach((k) => { a[k] += x[k]; }); return a; }, statRow({}));
  }
  function byStoreRows() {
    const bs = statsData && statsData.totals && statsData.totals.byStore; if (!bs) return null;
    const ids = Object.keys(bs).filter((k) => !stStore || k === stStore); if (!ids.length) return null;
    const order = cfg.stores.map((s) => s.id);
    return ids.sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999)).map((k) => Object.assign({ storeId: k }, statRow(bs[k])));
  }
  const rateTxt = (paid, target) => (target ? '目標の ' + Math.round(paid / target * 100) + '%' : '');
  /* ======================================================================
     スタンプ（2026-11-05 オーナー「スタンプの貯めてる人の状況、誰がどれくらい 1 日で貯めたか、どれだけ使われたか、入れる前と比べたい」）
     api('stampStats', { to, before, day, store }) → Core.stampReport の形。入れる前と後の 1 日あたり・スタンプの動き・日ごと・この日に貯めた人・持っている人
     ====================================================================== */
  let sm = { to: '', before: 7, day: '', store: '', data: null, err: '', all: false, seq: 0 };
  /* fresh（2026-12-12）: 開いたとき・タブを押し直したときだけ true。日付・店・比べる日数の切り替えは、覚えた票とスタンプから出し直す（切り替えのたびに全期間を読み直して無料枠を使い切った） */
  async function loadStamps(fresh) {
    const my = ++sm.seq; sm.err = '';
    try { const x = await api('stampStats', { to: sm.to, before: sm.before, day: sm.day || undefined, store: sm.store || undefined, fresh: !!fresh }); if (my !== sm.seq) return; sm.data = x; if (!sm.day) sm.day = x.day; }
    catch (e) { if (my !== sm.seq) return; sm.err = e && e.code === 'not_supported' ? 'この画面の版ではまだ使えません。ページを読み込み直してください' : '読み込めませんでした（' + ((e && (e.message || e.code)) || e) + '）'; }
    if (tab === 'stamps') keepScroll(() => { main.innerHTML = viewStamps(); });
  }
  const pctTxt = (r) => Math.round((Number(r) || 0) * 100) + '%';
  const num1 = (v) => { const x = Math.round((Number(v) || 0) * 10) / 10; return x.toLocaleString('en-US', { maximumFractionDigits: 1 }); };
  // 前と後の差: 数は「何 % 増えた」、割合は「何ポイント」（ここでは「%」の差と書く）
  function deltaTag(b, a, isRate) {
    if (!(b > 0) && !isRate) return '<span class="dl nd">比べる前の記録なし</span>';
    const d = isRate ? Math.round((a - b) * 100) : Math.round((a / b - 1) * 100);
    const cls = d > 0 ? 'up' : d < 0 ? 'dn' : 'eq', ar = d > 0 ? '▲' : d < 0 ? '▼' : '±';
    return '<span class="dl ' + cls + '">' + ar + ' ' + Math.abs(d) + (isRate ? ' %' : '%') + (isRate ? '' : '') + '</span>';
  }
  function whoCell(w) {
    const nm = w.nick ? esc(w.nick) : '<span class="dim">名前なし</span>';
    return '<span class="who"><b>' + nm + '</b><small>' + esc(w.store ? storeName(w.store) : '') + (w.bill ? '・' + esc(w.bill) + '番' : '') + '<i>端末 …' + esc(String(w.id).slice(-4)) + '</i></small></span>';
  }
  function viewStamps() {
    const R = sm.data, T = (cfg && cfg.tuning) || {}, cost = (R && R.cost) || (T.stamp && T.stamp.cost) || 10, stores = (cfg && cfg.stores) || [];
    const head = '<div class="panel stp"><h3>スタンプ導入前後の比較<span class="sp"></span>' + (R ? '<span class="auto">導入日 ' + fmtDay(R.launch) + '</span>' : '') + '</h3>' +
      '<p class="hint">スタンプを入れる前と後で、1 日あたりの投票数や参加人数がどう変わったか。テストを除いた本物のレースだけを数えています。</p>' +
      '<div class="range"><label class="f"><span>最後の日</span><input type="date" id="smto" value="' + esc(sm.to) + '" max="' + esc(bizToday()) + '"></label>' +
      '<label class="f"><span>比較する導入前の期間</span><select id="smbefore">' + [3, 7, 14].map((n) => '<option value="' + n + '"' + (sm.before === n ? ' selected' : '') + '>導入前の ' + n + ' 日間</option>').join('') + '</select></label>' +
      '<label class="f"><span>店舗</span><select id="smstore"><option value="">全店舗</option>' + stores.map((s) => '<option value="' + esc(s.id) + '"' + (sm.store === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>').join('') + '</select></label></div>' +
      (sm.err ? '<div class="err">' + esc(sm.err) + '</div>' : '');
    if (!R) return head + (sm.err ? '' : '<div class="empty">読み込み中…（票を数えています）</div>') + '</div>';
    const B = R.before, A = R.after, preDays = R.days.filter((x) => !x.after), postDays = R.days.filter((x) => x.after);
    const span = (list) => (list.length ? fmtDay(list[0].date) + '〜' + fmtDay(list[list.length - 1].date) : '—');
    const card = (lb, key, fmt, isRate, sub) => '<div class="cmp"><small>' + lb + '</small><div class="nowv"><b>' + fmt(A[key]) + '</b>' + deltaTag(B[key], A[key], isRate) + '</div><div class="was">導入前 <b>' + fmt(B[key]) + '</b><span class="ar">→</span>導入後 <b class="af">' + fmt(A[key]) + '</b>' + (sub ? '<i>' + sub + '</i>' : '') + '</div></div>';
    const cmp = '<h4 class="sumh">導入前と導入後（1 日あたりの平均・参考の比較）</h4>' +
      '<p class="hint cmpnote"><span class="tag pre">導入前</span>' + span(preDays) + '（レースのあった ' + B.days + ' 日）<span class="tag post">導入後</span>' + span(postDays) + '（' + A.days + ' 日）</p>' +
      '<p class="hint cmpnote2">参加人数は 1 台のスマホを 1 人と数えます。レースの無い日は平均に入れていません。曜日やイベントでも変わるので、効果の目安として見てください。</p>' +
      '<div class="cmpgrid">' + card('投票数', 'votes', num1) + card('参加人数', 'people', num1) + card('1 人あたりの投票数', 'perPerson', num1) +
      card('2 レース以上 参加した人', 'multiRate', pctTxt, true) + card('以前も参加した人', 'backRate', pctTxt, true) + card('1 レースあたりの投票数', 'perRace', num1) + '</div>';
    const to = R.totals;
    const useRate = to.earned ? Math.round(to.spent / to.earned * 1000) / 10 : 0;
    const move = '<h4 class="sumh">スタンプの動き（導入日から ' + fmtDay(R.to) + ' まで）</h4><div class="summary stpmove">' +
      '<div class="stat"><small>獲得スタンプ</small><b>' + fmtN(to.earned) + '<span class="u">個</span></b><small>' + fmtN(to.people) + ' 人が獲得</small></div>' +
      '<div class="stat"><small>使用スタンプ</small><b>' + fmtN(to.spent) + '<span class="u">個</span></b><small class="use2">2 票目の利用 <b>' + fmtN(to.uses) + '</b> 回</small></div>' +
      '<div class="stat gold"><small>スタンプ使用率</small><b>' + useRate + '<span class="u">%</span></b><small>累計獲得に対する累計使用の割合</small></div>' +
      '<div class="stat ok"><small>2 票目を利用できる人</small><b>' + fmtN(to.canUse) + '<span class="u">人</span></b><small>いま ' + cost + ' 個以上</small></div>' +
      '<div class="stat"><small>' + fmtDay(R.day) + ' の獲得</small><b>' + fmtN(to.todayEarned) + '<span class="u">個</span></b><small>' + fmtN(to.todayPeople) + ' 人が獲得</small></div></div>';
    const maxV = Math.max(1, ...R.days.map((x) => x.votes));
    const cell = (l, v, cls) => '<td class="n' + (cls ? ' ' + cls : '') + '" data-l="' + l + '">' + v + '</td>';
    // 2026-12-02: レースも票もスタンプも無い日は箱にしない。続く空の日は「11/4(水)〜11/9(月) はレースなし」の 1 行にまとめる（数字のある日は今までどおり。数え方は変えない）
    const emptyDay = (x) => !x.races && !x.votes && !x.earned && !x.usedVotes;
    const dayRow = (x) => '<tr class="' + (x.after ? 'post' : 'pre') + (x.races ? '' : ' off') + '"><td class="head"><b>' + fmtDay(x.date) + '</b>' + (x.races ? '' : '<small class="dim"> レースなし</small>') + '</td>' +
      '<td class="n vbar k3" data-l="投票数"><span class="bar" style="width:' + Math.round(x.votes / maxV * 100) + '%"></span><b>' + fmtN(x.votes) + '</b></td>' +
      cell('参加人数', fmtN(x.people), 'k3') + cell('1 人あたり', num1(x.perPerson), 'k3') + cell('2 レース以上', x.people ? pctTxt(x.multiRate) : '—') + cell('以前も参加', x.people ? pctTxt(x.backRate) : '—') +
      cell('レース', fmtN(x.races), 'rc') + cell('獲得', x.after ? fmtN(x.earned) + '<small>個</small>' : '—') + cell('2 票目', x.after ? fmtN(x.usedVotes) + '<small>回</small>' : '—') + '</tr>';
    const groups = []; R.days.forEach((x) => { const g = groups[groups.length - 1]; if (emptyDay(x) && g && g.empty && g.after === !!x.after) g.list.push(x); else groups.push({ empty: emptyDay(x), after: !!x.after, list: [x] }); });
    const rows = groups.map((g, k) => (g.after && (k === 0 || !groups[k - 1].after) ? '<tr class="launch"><td colspan="9"><span>▼ ここからスタンプ導入後</span></td></tr>' : '') +
      (g.empty ? '<tr class="offnote"><td colspan="9"><nobr>' + fmtDay(g.list[0].date) + (g.list.length > 1 ? '〜' + fmtDay(g.list[g.list.length - 1].date) : '') + '</nobr> はレースなし</td></tr>' : dayRow(g.list[0]))).join('');
    const daysTbl = '<h4 class="sumh">日ごと</h4><div class="tbl"><table class="cards days stpdays"><tr class="hd"><th>日付</th><th class="n">投票数</th><th class="n">参加人数</th><th class="n">1 人あたり</th><th class="n">2 レース以上</th><th class="n">以前も参加</th><th class="n">レース</th><th class="n">獲得スタンプ</th><th class="n">使った 2 票目</th></tr>' + rows + '</table></div>';
    const dayOpts = postDays.slice().reverse().map((x) => '<option value="' + x.date + '"' + (x.date === R.day ? ' selected' : '') + '>' + fmtDay(x.date) + '</option>').join('');
    const got = R.people.filter((w) => w.today > 0).sort((a, b) => b.today - a.today || (a.id < b.id ? -1 : 1)), gotMax = Math.max(1, ...got.map((w) => w.today));
    const today = '<div class="panel sub stpday"><h3>この日のスタンプ獲得ランキング<span class="sp"></span><select id="smday" aria-label="日付">' + dayOpts + '</select></h3>' +
      (got.length ? '<ol class="gotlist">' + got.slice(0, sm.gotAll ? 200 : 10).map((w, k) => '<li><span class="rk">' + (k + 1) + '</span>' + whoCell(w) + '<span class="gbar"><span style="width:' + Math.round(w.today / gotMax * 100) + '%"></span></span><b class="gn">' + w.today + '<small>個 獲得</small></b></li>').join('') + '</ol>' + (got.length > 10 ? '<div class="acts l"><button class="btn sm ghost" data-act="sm-got">' + (sm.gotAll ? '上の 10 人だけ表示' : 'ほかの ' + (Math.min(got.length, 200) - 10) + ' 人も表示') + '</button></div>' : '')
        : '<div class="empty">この日にスタンプが付いた人はいません</div>') + '</div>';
    const tot = Math.max(1, R.dist.reduce((a, x) => a + x.n, 0));
    const dist = '<div class="distbar" role="img" aria-label="持っている数の分かれ方">' + R.dist.map((x, k) => (x.n ? '<span class="d' + k + '" style="flex:' + x.n + '"></span>' : '')).join('') + '</div>' +
      '<div class="distkey">' + R.dist.map((x, k) => '<span><i class="d' + k + '"></i>' + esc(x.k) + (/個/.test(x.k) ? '' : ' 個') + ' <b>' + fmtN(x.n) + '</b>人</span>').join('') + '</div>';
    const list = sm.all ? R.people : R.people.slice(0, 30);
    const ppl = '<div class="panel sub stpppl"><h3>スタンプ保有状況<span class="sp"></span><span class="auto">' + fmtN(R.people.length) + ' 人・累計獲得の多い順</span></h3>' + dist +
      (R.people.length ? '<div class="tbl"><table class="cards ppl"><tr class="hd"><th>名前</th><th class="n">いま持っている</th><th class="n">累計獲得</th><th class="n">累計使用</th><th class="n">参加日数</th><th class="n">累計投票数</th></tr>' +
        list.map((w) => '<tr><td class="head">' + whoCell(w) + '</td><td class="n bal" data-l="いま持っている"><span class="pbar' + (w.bal >= cost ? ' full' : '') + '"><span style="width:' + Math.min(100, Math.round(w.bal / cost * 100)) + '%"></span></span><b>' + fmtN(w.bal) + '</b><small>個</small><em class="left' + (w.bal >= cost ? ' ok' : '') + '">' + (w.bal >= cost ? '2 票目を利用できる' : 'あと ' + (cost - w.bal) + ' 個') + '</em></td>' +
          cell('累計獲得', fmtN(w.earned) + '<small>個</small>') + cell('累計使用', w.uses ? fmtN(w.uses) + '<small>回</small>' : '—') + cell('参加日数', fmtN(w.days) + '<small>日</small>') + cell('累計投票数', fmtN(w.votes)) + '</tr>').join('') + '</table></div>' +
        (R.people.length > 30 ? '<div class="acts l"><button class="btn sm ghost" data-act="sm-all">' + (sm.all ? '上の 30 人だけ表示' : 'ぜんぶ表示（' + fmtN(R.people.length) + ' 人）') + '</button><button class="btn sm ghost" data-act="sm-csv">CSV（Excel）に書き出す</button></div>' : '<div class="acts l"><button class="btn sm ghost" data-act="sm-csv">CSV（Excel）に書き出す</button></div>')
        : '<div class="empty">まだスタンプを持っている人はいません</div>') + '</div>';
    const words = '<details class="fold"><summary>言葉の意味</summary><div class="in"><p class="hint">参加人数＝その日に投票したスマホの数（同じスマホは 1 人。全店舗のときは 3 店を合わせて、同じスマホは 1 人）。1 人あたりの投票数＝投票数 ÷ 参加人数。2 レース以上 参加した人＝その日に 2 レース以上投票した人の割合。' +
      '以前も参加した人＝この表の期間で、その日より前の日にも投票していた人の割合（前の日だけではありません）。獲得スタンプ＝結果の発表で付いた数（投票 ' + ((T.stamp && T.stamp.vote) || 1) + '・当たり ' + ((T.stamp && T.stamp.win) || 3) + '・おしい ' + ((T.stamp && T.stamp.near) || 1) + '）。使った 2 票目＝スタンプ ' + cost + ' 個で入れた 2 票目の回数。使用率＝使用スタンプ ÷ 獲得スタンプ。' +
      '名前はその人の最後の票のニックネーム。端末の末尾 4 文字で同じ人か見分けられます。平均にはレースの無かった日は入れません。</p></div></details>';
    return head + cmp + move + daysTbl + words + '</div>' + today + ppl;
  }
  function stampsCsv() {
    const R = sm.data; if (!R) return;
    const lines = [['名前', '店舗', '会計番号', '端末', 'いま持っている', 'これまで貯めた', '使った回数', '来た日', '票', fmtDay(R.day) + 'に貯めた'].join(',')].concat(R.people.map((w) => [w.nick, storeName(w.store), w.bill, w.id, w.bal, w.earned, w.uses, w.days, w.votes, w.today].map((v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(',')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'casa-derby-stamps-' + R.to + '.csv'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function viewStats() {
    const quick = [['today', '今日'], ['yday', '昨日'], ['7', '7 日'], ['month', '今月'], ['31', '31 日']];
    const days = statDays(), tot = statTotal(), bs = byStoreRows(), L = logsData, oneStore = !!stStore;
    const qOn = (q) => { const r = quickRange(q); return r[0] === stFrom && r[1] === stTo; }; // 今選んでいる期間ボタンは銀
    /* 日ごと・店舗別の 1 行（PC は表、スマホはカード）。スマホは主な数字（票の数・当選額・まだ渡していない）を先に、残りは「くわしく」で開く */
    const cell = (l, v, more) => '<td class="n' + (more ? ' more' : '') + '" data-l="' + l + '">' + v + '</td>';
    const unc = (v) => (v ? '<b style="color:var(--unpaid)">' + ptN(v) + '</b>' : '0' + '<small class="pt">pt</small>');
    const moreBtn = '<button type="button" class="btn xs ghost daymore" data-act="day-more" aria-expanded="false">くわしく</button>';
    return '<div class="panel"><h3>集計を見る</h3>' +
      '<div class="quick">' + quick.map((q) => '<button class="btn sm ghost" data-act="stq" data-q="' + q[0] + '" aria-pressed="' + qOn(q[0]) + '">' + q[1] + '</button>').join('') + '</div>' +
      '<div class="range"><label class="f"><span>開始</span><input type="date" id="stfrom" value="' + esc(stFrom) + '" max="' + esc(stTo) + '"></label><label class="f"><span>終了</span><input type="date" id="stto" value="' + esc(stTo) + '" min="' + esc(stFrom) + '"></label>' +
      '<label class="f"><span>店舗</span><select id="ststore"><option value="">全店舗</option>' + cfg.stores.map((s) => '<option value="' + esc(s.id) + '"' + (stStore === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>').join('') + '</select></label></div>' +
      (statsErr ? '<div class="err">' + esc(statsErr) + '</div>' : '') +
      '<h4 class="sumh">票と当選額</h4><div class="summary" id="statVotes"><div class="stat"><small>票の数（参加人数）</small><b>' + fmtN(tot.votes) + '</b><small>会計番号 ' + fmtN(tot.players) + ' 個</small></div>' +
      '<div class="stat"><small>レース数</small><b>' + fmtN(tot.races) + '</b></div>' +
      (oneStore ? '' : '<div class="stat"><small>当選額の目標</small><b>' + ptN(tot.target) + '</b></div>') +
      '<div class="stat"><small>当選額</small><b>' + ptN(tot.paid) + '</b>' + (oneStore ? '' : '<small>' + rateTxt(tot.paid, tot.target) + '</small>') + '</div></div>' +
      '<h4 class="sumh">渡した額</h4><div class="summary" id="statMoney"><div class="stat"><small>渡した額</small><b>' + ptN(tot.claimed) + '</b></div>' +
      '<div class="stat ' + (tot.unclaimed ? 'ng' : '') + '"><small>まだ渡していない額</small><b>' + ptN(tot.unclaimed) + '</b></div>' +
      '<div class="stat"><small>期限切れ</small><b>' + ptN(tot.expired) + '</b><small>その日のうちに受け取られなかった</small></div></div>' +
      (statsData == null && !statsErr ? '<div class="empty">読み込み中…</div>' :
        '<h4 class="sumh">日ごと</h4><div class="tbl"><table class="cards days"><tr class="hd"><th>日付</th><th class="n">票の数</th><th class="n">当選額</th><th class="n">まだ渡していない</th><th class="n">レース</th>' + (oneStore ? '' : '<th class="n">目標</th>') + '<th class="n">渡した額</th><th class="n">期限切れ</th></tr>' +
        (days.length ? days.map((x) => '<tr><td class="head"><b>' + fmtDay(x.date) + '</b>' + moreBtn + '</td>' + cell('票', fmtN(x.votes)) + cell('当選額', ptN(x.paid)) + cell('まだ渡していない', unc(x.unclaimed)) +
          cell('レース', fmtN(x.races), 1) + (oneStore ? '' : cell('目標', ptN(x.target), 1)) + cell('渡した額', ptN(x.claimed), 1) + cell('期限切れ', ptN(x.expired), 1) + '</tr>').join('') : '<tr><td colspan="8" class="empty">この期間のデータはありません</td></tr>') + '</table></div>') +
      (bs ? '<h4 class="sumh">店舗ごと</h4><div class="tbl"><table class="cards days" id="statStores"><tr class="hd"><th>店舗</th><th class="n">票の数</th><th class="n">当選額</th><th class="n">まだ渡していない</th><th class="n">渡した額</th><th class="n">期限切れ</th></tr>' +
        bs.map((x) => '<tr><td class="head"><b>' + esc(storeName(x.storeId)) + '</b>' + moreBtn + '</td>' + cell('票', fmtN(x.votes)) + cell('当選額', ptN(x.paid)) + cell('まだ渡していない', unc(x.unclaimed)) +
          cell('渡した額', ptN(x.claimed), 1) + cell('期限切れ', ptN(x.expired), 1) + '</tr>').join('') + '</table></div>' : '') +
      '<div class="acts l"><button class="btn sm ghost" data-act="st-csv"' + (days.length ? '' : ' disabled') + '>CSV（Excel）に書き出す</button></div>' +
      '<details class="fold"><summary>言葉の意味</summary><div class="in"><p class="hint">票の数（参加人数）＝投票の数（1 人 1 レース 1 票なので参加人数と同じ）。会計番号＝その日に投票した会計番号の数。当選額の目標＝時刻表の目標の合計。当選額＝当たった人に渡す額の合計（100pt × 倍率を 100pt 単位に切り上げ）。渡した額＝お客さんのスマホのスライドかスタッフのスマホで「渡した」にした額。まだ渡していない額＝当たったのにまだ受け取っていない額（その日のうち）。期限切れ＝その日のうち（朝 5 時の区切りまで）に受け取られなかった額。テストのレースとテストモードの店舗の分は入りません。店舗ごとには目標を出しません（時刻表は全店同じ）。</p></div></details></div>' +
      viewWins() +
      viewAbuse() +
      '<div class="panel"><h3>会計番号で探す</h3><p class="hint">期間と店舗は上と同じ。空のまま探すと全部出ます。</p>' +
      '<div class="range"><label class="f"><span>会計番号（2 桁）</span><input type="text" id="lbill" value="' + esc(logBill) + '" maxlength="4" placeholder="例: 12" inputmode="numeric" autocapitalize="off"></label><div class="quick" style="align-items:end;padding-bottom:10px"><button class="btn sm" data-act="log-search">探す</button><button class="btn sm ghost" data-act="log-csv"' + (L && L.logs.length ? '' : ' disabled') + '>CSV に書き出す</button></div></div>' +
      (logsErr ? '<div class="err">' + esc(logsErr) + '</div>' : '') +
      (L ? viewLogs(L) : '') + '</div>';
  }
  /* 当たり一覧（2026-10-30）: 期間・店舗の当たりを新しい順に 1 件 1 行。レースの時刻・店舗・会計番号・ニックネーム・組み合わせ・額・受け取り（渡した時刻と誰が／期限切れ／まだ）。
     元は記録（derbyLogs）の win と、同じ当たり（pid）の paid・expired。テストのレースの当たりは記録に入らない */
  const raceHm = (id) => { const m = /-(\d{2})(\d{2})$/.exec(String(id || '')); return m ? m[1] + ':' + m[2] : ''; };
  const comboNo = (k) => { const m = /^(\d+)-(\d+)$/.exec(String(k || '')); return m ? (+m[1] + 1) + '→' + (+m[2] + 1) : ''; };
  function winRows(logs) {
    const by = {}; (logs || []).forEach((l) => { if (l.pid && (l.type === 'paid' || l.type === 'expired')) by[l.pid] = l; });
    return (logs || []).filter((l) => l.type === 'win').map((w) => { const e = by[w.pid]; return { raceId: w.raceId, at: w.at, date: w.date || ymd(w.at), race: raceHm(w.raceId) || hms(w.at).slice(0, 5), storeId: w.storeId, bill: w.bill, nick: w.nick || '', combo: comboNo(w.combo), amount: Number(w.amount) || 0, flag: w.flag || '', pid: w.pid || '', st: e ? e.type : 'unpaid', stAt: e ? e.at : 0, via: e ? e.via : '' }; });
  }
  // 取り消したレース（返還）の当たり: 記録には残るので、その日のレース一覧の refunded で「取消」にする（渡していない当たりは無効。渡した当たりはそのまま）
  /* 2026-12-12 読み取りの枠: 前の日までの分は 1 回読んだら覚える（voidMemo。期間・店の切り替えや「渡した」のたびに、当たりのあった日ごとにレース一覧を読み直していた＝ 1 日ぶん約 25 件 × 日数）。
     今日の分は毎回読む。レースを取り消したとき・集計のタブを押し直したときは忘れる */
  let voidMemo = {};
  async function voidRaces(rows) {
    const dates = Array.from(new Set(rows.map((x) => x.date))).slice(0, 62), out = {}, today = bizToday();
    await Promise.all(dates.map((d) => (voidMemo[d] ? Promise.resolve(voidMemo[d]) : api('races', d).then((r) => { const ids = ((r && r.races) || []).filter((x) => x.refunded).map((x) => x.id); if (d < today) voidMemo[d] = ids; return ids; }, () => [])).then((ids) => { ids.forEach((id) => { out[id] = 1; }); })));
    return out;
  }
  function viewWins() {
    const W = winsData, sum = W ? W.filter((x) => x.st !== 'void').reduce((a, x) => a + x.amount, 0) : 0, un = W ? W.filter((x) => x.st === 'unpaid').reduce((a, x) => a + x.amount, 0) : 0;
    const stTxt = (x) => (x.st === 'paid' ? '<span class="wst ok">渡した ' + esc(hms(x.stAt).slice(0, 5)) + (x.via === 'self' ? '（お客さん）' : x.via === 'admin' ? '（管理）' : '（スタッフ）') + '</span>' : x.st === 'expired' ? '<span class="wst">期限切れ</span>' : x.st === 'void' ? '<span class="wst">取消（レース取消）</span>' : '<b class="wst ng" style="color:var(--unpaid)">まだ</b>' + (x.pid ? ' <button type="button" class="btn xs" data-act="win-paid" data-pid="' + esc(x.pid) + '">渡した</button>' : '')); /* 管理画面から渡したにする（2026-11-26） */
    return '<div class="panel" id="winsPanel"><h3>当たり一覧 <small class="qsub">期間・店舗は上と同じ・新しい順</small></h3>' +
      (winsErr ? '<div class="err">' + esc(winsErr) + '</div>' : '') +
      (W == null && !winsErr ? '<div class="empty">読み込み中…</div>' : !W ? '' : !W.length ? '<div class="empty">この期間の当たりはありません</div>' :
        '<p class="hint">' + fmtN(W.length) + ' 件・合計 ' + ptT(sum) + (un ? '・まだ渡していない ' + ptT(un) : '') + '</p>' +
        '<div class="tbl"><table class="cards" id="winsTable"><tr class="hd"><th>日付・レース</th><th>店舗</th><th>会計番号</th><th>ニックネーム</th><th>当たり（1着→2着）</th><th class="n">額</th><th>受け取り</th></tr>' +
        W.slice(0, 500).map((x) => '<tr><td class="head"><b>' + esc(fmtDay(x.date)) + ' ' + esc(x.race) + '</b></td><td data-l="店舗">' + esc(storeName(x.storeId)) + '</td><td data-l="会計番号">' + esc(x.bill) + '番</td><td class="nick" data-l="ニックネーム">' + esc(x.nick) + '</td><td data-l="当たり">' + esc(x.combo) + (x.flag ? ' <small class="hint">（注意）</small>' : '') + '</td><td class="n" data-l="額">' + ptN(x.amount) + '</td><td data-l="受け取り">' + stTxt(x) + '</td></tr>').join('') +
        '</table></div>' + (W.length > 500 ? '<p class="hint">新しい 500 件を表示</p>' : '') +
        '<div class="acts l"><button class="btn sm ghost" data-act="wins-csv">CSV（Excel）に書き出す</button></div>') +
      '</div>';
  }
  /* 注意（2026-10-27。オーナー用。1 台のスマホ（端末）で番号・当たり・ボーナスが多いもの）: Core.abuseReport の答え（模擬クラウド GET /api/admin/abuse・Firestore 版 admin.abuse）。
     端末は末尾 6 文字だけ（…abc123）。お客さん・スタッフの画面には何も出さない（ここだけ） */
  const ABUSE_WHY = { bills: (x, n) => '1レースで番号 ' + x.bills + ' 個（' + n + ' 個以上）', wins: (x) => '当たり ' + x.wins + ' 回', bonus: (x) => 'ボーナス ' + x.bonus + ' 回', flag: () => '決め方に数えていない当たり' };
  function viewAbuse() {
    if (abuseOff) return '';
    const D = abuseData, n = (D && D.threshold) || 4, flags = (D && D.flags) || [];
    const top = (list) => (list || []).slice(0, 3).map((x) => '<span class="mono">' + esc(x.dev) + '</span> ' + x.bills + '個' + (x.wins ? '・当たり' + x.wins + '回 ' + esc(ptT(x.pt)) : '')).join('<br>') || '—';
    const dayRows = D ? [].concat.apply([], (D.days || []).map((d) => d.stores.map((s) => ({ date: d.date, s })))) : [];
    return '<div class="panel" id="abusePanel"><h3>注意 <small class="qsub">オーナー用・1台のスマホで番号や当たりが多いもの</small></h3>' +
      (abuseErr ? '<div class="err">' + esc(abuseErr) + '</div>' : '') +
      (D == null && !abuseErr ? '<div class="empty">読み込み中…</div>' : !D ? '' :
        (flags.length ? '<div class="tbl"><table class="cards" id="abuseFlags"><tr class="hd"><th>日付・端末</th><th>店舗</th><th class="n">番号（1レース）</th><th class="n">当たり</th><th class="n">額</th><th>気になる所</th></tr>' +
          flags.slice(0, 100).map((x) => '<tr class="flag"><td class="head"><b>' + fmtDay(x.date) + '</b> <span class="mono dev">' + esc(x.dev) + '</span></td><td data-l="店舗">' + esc(x.stores.map(storeName).join('・')) + '</td><td class="n" data-l="番号">' + fmtN(x.bills) + '個</td><td class="n" data-l="当たり">' + fmtN(x.wins) + '回</td><td class="n" data-l="額">' + ptN(x.pt) + '</td><td class="full why">' + x.reasons.map((r) => '<span class="chip kind warn">' + esc((ABUSE_WHY[r] || (() => r))(x, n)) + '</span>').join('') + '</td></tr>').join('') + '</table></div>'
          : '<div class="empty okline" id="abuseNone">気になる端末はありません</div>')) +
      '<p class="hint">端末 ＝ お客さんのスマホ（ブラウザ）。履歴を消すと別の端末に見えます。1レースで ' + n + ' 個以上の会計番号を使った端末の票は、当たりの決め方に数えません（自然に当たったときは、ふつうに払います）。ボーナスは 1 台 1 日 1 回です。お客さん・スタッフの画面は変わりません。</p>' +
      (dayRows.length ? '<details class="fold" id="abuseFold"><summary>日ごと・店舗ごとの端末</summary><div class="in"><div class="tbl"><table class="cards days" id="abuseDays"><tr class="hd"><th>日付・店舗</th><th class="n">ボーナス</th><th class="n">端末</th><th class="n">1台の番号（最大）</th><th>番号の多い端末</th></tr>' +
        dayRows.map((r) => '<tr><td class="head"><b>' + fmtDay(r.date) + ' ' + esc(storeName(r.s.storeId)) + '</b></td><td class="n" data-l="ボーナス">' + fmtN(r.s.bonus) + '</td><td class="n" data-l="端末">' + fmtN(r.s.devices) + '台</td><td class="n" data-l="1台の番号">' + fmtN(r.s.maxBills) + '個</td><td class="full tops" data-l="多い端末">' + top(r.s.top) + '</td></tr>').join('') + '</table></div></div></details>' : '') +
      '</div>';
  }
  const LOG_KIND = { vote: ['投票', 'info'], release: ['番号を空けた', ''], win: ['当たり', 'warn'], paid: ['受け取り', 'ok'], expired: ['期限切れ', ''] };
  const logKind = (x) => (x.type === 'paid' ? ['受け取り（' + (x.via === 'self' ? 'お客さんのスライド' : x.via === 'admin' ? '管理画面' : 'スタッフ') + '）', 'ok'] : LOG_KIND[x.type] || [x.type, '']);
  const logAmt = (x) => (x.type === 'win' || x.type === 'paid' || x.type === 'expired' ? Number(x.amount != null ? x.amount : x.count) || 0 : null);
  // 会計番号ごと（店＋番号）の集計（core.js の sumBill と同じ形）: 票・当選額・渡した・期限切れ
  function sumLogs(logs) {
    const by = {};
    logs.forEach((l) => {
      const k = (l.storeId ? l.storeId + ':' : '') + l.bill, x = (by[k] = by[k] || { storeId: l.storeId || null, bill: l.bill, nick: l.nick, votes: 0, win: 0, paid: 0, expired: 0 }), n = logAmt(l) || 0;
      if (l.type === 'win') x.win += n; else if (l.type === 'paid') x.paid += n; else if (l.type === 'expired') x.expired += n; else if (l.type === 'vote') x.votes++;
      if (l.nick) x.nick = l.nick;
    });
    return by;
  }
  function viewLogs(L) {
    const keys = Object.keys(L.byBill || {});
    return (keys.length ? '<div class="tbl"><table class="cards" id="billTable"><tr class="hd"><th>店舗・会計番号</th><th>ニックネーム</th><th class="n">票</th><th class="n">当選額</th><th class="n">渡した額</th><th class="n">まだ渡していない</th><th class="n">期限切れ</th></tr>' +
      keys.slice(0, 200).map((k) => { const x = L.byBill[k], un = Math.max(0, (x.win || 0) - (x.paid || 0) - (x.expired || 0)); return '<tr><td class="head"><b>' + esc(storeName(x.storeId)) + ' ' + esc(x.bill) + '番</b></td><td class="nick" data-l="ニックネーム">' + esc(x.nick || '') + '</td><td class="n" data-l="票">' + fmtN(x.votes) + '</td><td class="n" data-l="当選額">' + ptN(x.win) + '</td><td class="n" data-l="渡した額">' + ptN(x.paid) + '</td><td class="n" data-l="まだ渡していない">' + (un ? '<b style="color:var(--unpaid)">' + ptN(un) + '</b>' : '0<small class="pt">pt</small>') + '</td><td class="n" data-l="期限切れ">' + ptN(x.expired) + '</td></tr>'; }).join('') + '</table></div>' : '') +
      '<h3 style="margin-top:14px;font-size:14px">明細（' + fmtN(L.logs.length) + ' 件' + (L.logs.length > 500 ? '。新しい 500 件を表示' : '') + '）</h3>' +
      (L.logs.length ? '<div class="tbl"><table class="cards"><tr class="hd"><th>日時</th><th>店舗</th><th>会計番号</th><th>ニックネーム</th><th>種類</th><th>組み合わせ</th><th class="n">額</th></tr>' +
        L.logs.slice(0, 500).map((x) => { const k = logKind(x), a = logAmt(x); return '<tr><td class="mono dt">' + esc(x.date ? x.date.slice(5) : ymd(x.at).slice(5)) + ' ' + hms(x.at).slice(0, 5) + '</td><td>' + esc(storeName(x.storeId)) + '</td><td class="mono">' + esc(x.bill) + '</td><td class="nick">' + esc(x.nick || '') + '</td><td><span class="chip kind ' + k[1] + '">' + esc(k[0]) + '</span></td><td class="mono">' + esc(comboTxt(x.combo)) + '</td><td class="n">' + (a == null ? '' : esc(ptT(a))) + '</td></tr>'; }).join('') + '</table></div>'
        : '<div class="empty">記録はありません</div>');
  }
  // 会計番号の記録: 管理用の API（logs）があればそれ、なければ各店舗の PIN でスタッフ用の記録を日ごとに集める（期間・店舗は上と同じ。新しい順）
  async function fetchLogs(bill) {
    let logs, r = null;
    if (A && typeof A.logs === 'function') { try { r = await api('logs', { from: stFrom, to: stTo, bill: bill || undefined, store: stStore || undefined }); } catch (e) { if (e.status !== 404) throw e; } } // 404 = サーバーが古い → 下の集め方
    if (r) logs = (r.logs || []);
    else {
      const dates = []; for (let d = stFrom; d <= stTo && dates.length < 62; d = addDays(d, 1)) dates.push(d);
      const stores = cfg.stores.filter((s) => !stStore || s.id === stStore);
      const jobs = [];
      stores.forEach((s) => { const sc = DerbyCloud.create({ store: s.id, role: 'staff' }); dates.forEach((d) => jobs.push(sc.logs(s.pin, { date: d, bill: bill || undefined }).then((x) => (x && x.logs) || []))); });
      logs = [].concat.apply([], await Promise.all(jobs));
    }
    return logs.sort((a, b) => b.at - a.at);
  }
  async function searchLogs() {
    const raw = ($('lbill') ? $('lbill').value : logBill).trim();
    logBill = /^\d$/.test(raw) ? '0' + raw : raw; // 会計番号は 2 桁（「7」は「07」）
    logsData = null; logsErr = '';
    keepScroll(() => { main.innerHTML = viewStats(); });
    try { const logs = await fetchLogs(logBill); logsData = { logs, byBill: sumLogs(logs) }; } catch (e) { logsErr = errText(e); }
    if (tab === 'stats') keepScroll(() => { main.innerHTML = viewStats(); });
  }
  function quickRange(q) {
    const t = bizToday();
    if (q === 'today') return [t, t];
    if (q === 'yday') { const y = addDays(t, -1); return [y, y]; }
    if (q === 'month') return [t.slice(0, 8) + '01', t];
    return [addDays(t, -(+q - 1)), t];
  }

  /* ---------- 入力イベント ---------- */
  const TEST_INPUTS = ['trin', 'trpay', 'trstore'];
  const tunChanged = () => Array.prototype.some.call(main.querySelectorAll('[id^="n-"]'), (el) => (el.type === 'checkbox' ? el.checked !== el.defaultChecked : el.value !== el.defaultValue && !(el.value !== '' && Number(el.value) === Number(el.defaultValue)))); // 2026-12-26 総点検: 元の値に戻したら「保存していない変更」を消す（描いたときの値と比べる）
  main.addEventListener('input', (e) => {
    const el = e.target;
    if (tab === 'tv' && editStore) return validateStore();
    if (tab === 'tuning') { if (TEST_INPUTS.indexOf(el.id) >= 0) return; tunDirty = tunChanged(); return validateTuning(); } // 2026-12-26 総点検: 元の値に戻したら「変更あり」を消す
    if (tab === 'horses' && hs) return hsInput(el); // 馬の欄（名前・脚質・能力・毛色）
    if (tab === 'timetable' && tt) {
      const t = tplOf(el);
      if (t && el.dataset.rf) { const r = rowOf(t, el); if (r) r[el.dataset.rf] = el.value; return ttTouched(); }
      if (t && el.dataset.tf === 'name') { t.name = el.value; return ttTouched(); }
      if (t && el.dataset.tf === 'date') { t.date = el.value; return ttTouched(); }
      if (el.dataset.bn) { tt.bigNames = tt.bigNames || {}; tt.bigNames[el.dataset.bn] = el.value; return ttTouched(); } // ビッグレースの名前（2026-11-11）
    }
  });
  main.addEventListener('change', (e) => {
    const el = e.target;
    if (tab === 'tuning' && el.type === 'checkbox' && /^n-/.test(el.id)) { tunDirty = tunChanged(); return validateTuning(); } // 2026-12-26 総点検: 元の値に戻したら「変更あり」を消す // 調整のオン・オフ（2026-10-31）
    if (tab === 'timetable' && tt) {
      const t = tplOf(el);
      if (t && el.dataset.wd != null) { const d = +el.dataset.wd, i = t.weekdays.indexOf(d); if (el.checked && i < 0) t.weekdays.push(d); if (!el.checked && i >= 0) t.weekdays.splice(i, 1); el.parentNode.classList.toggle('on', el.checked); return ttTouched(); }
      if (t && el.dataset.tf === 'kind') {
        t.kind = el.value; if (t.kind === 'weekday' && !t.weekdays.length) t.weekdays = [6, 0]; if (t.kind === 'date' && !t.date) t.date = addDays(todayStr(), 1);
        ttDirty = true; return ttRerender();
      }
      if (t && el.dataset.rf === 't') { return; }
      if (t && el.dataset.rs) { // 行の「投票できる店」のチェック（2026-10-26）: 全部 ON なら全店（null）。全部 OFF は保存できないエラー（店を 1 つは選んでください）
        const r = rowOf(t, el); if (!r) return;
        const ids = cfg.stores.map((s) => s.id), cur = new Set(Array.isArray(r.s) ? r.s : ids);
        if (el.checked) cur.add(el.dataset.rs); else cur.delete(el.dataset.rs);
        const arr = ids.filter((id) => cur.has(id)); r.s = arr.length === ids.length ? null : arr;
        paintRowChips(el.closest('[data-rk]'), r); return ttTouched();
      }
      if (t && el.dataset.find != null) { // 時刻で探す: 全部の行を出して、その時刻（なければ次の時刻）の行へ移る
        el.value = normTime(el.value); const m = toMin(el.value); if (isNaN(m)) return;
        const hit = t.rows.find((r) => toMin(r.t) >= m) || t.rows[t.rows.length - 1]; if (!hit) return;
        tplAll.add(t.id); ttRerender();
        const tr = main.querySelector('[data-rk="' + hit.k + '"]'); if (tr) { tr.scrollIntoView({ block: 'center' }); tr.classList.add('hit'); setTimeout(() => tr.classList.remove('hit'), 2500); const ip = tr.querySelector('[data-rf="t"]'); if (ip) ip.focus({ preventScroll: true }); }
        return;
      }
      if (el.id === 'pvdate') { pvDate = el.value; pvServer = null; if (pvSrc === 'server') loadServerPreview(); return paintPreview(); }
    }
    if (el.id === 'stvgame') { paintTvSeg(); return; }
    if (el.id === 'stvq') { paintQSeg(); return; }
    if (el.dataset && el.dataset.stripCk) { const id = el.dataset.stripCk, o = {}; main.querySelectorAll('[data-strip-ck="' + id + '"]').forEach((c) => { o[c.dataset.k] = c.checked; }); quickTvStrip(id, o); return; }
    if (el.id && el.id.indexOf('sstrip-') === 0) { paintStripEdit(); return validateStore(); }
    if (el.id === 'rdate') { raceDate = el.value || bizToday(); racesData = null; refundOpen = null; raceAll = false; render(); return; }
    if (el.id === 'smto' || el.id === 'smbefore' || el.id === 'smstore' || el.id === 'smday') { // スタンプ（2026-11-05）: 変えたら読み直す（この日に貯めた人は読み直さずに出し直す）
      if (el.id === 'smday') { sm.day = el.value; sm.data = null; } else { sm.to = $('smto').value || sm.to; sm.before = Number($('smbefore').value) || 7; sm.store = $('smstore').value; sm.data = null; sm.day = ''; }
      keepScroll(() => { main.innerHTML = viewStamps(); }); loadStamps(); return;
    }
    if (el.id === 'stfrom' || el.id === 'stto' || el.id === 'ststore') {
      stFrom = $('stfrom').value || stFrom; stTo = $('stto').value || stTo; stStore = $('ststore').value;
      if (stFrom > stTo) { const x = stFrom; stFrom = stTo; stTo = x; }
      logsData = null; return loadStats();
    }
  });
  main.addEventListener('toggle', (e) => { if (e.target && e.target.id === 'connFold') connOpen = e.target.open; if (e.target && e.target.id === 'hrsVoiceFold') hsFoldOpen = e.target.open; }, true);
  main.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'lbill') { e.preventDefault(); searchLogs(); }
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.bf) { e.preventDefault(); const t = tplOf(e.target); if (t) bulkCreate(t, e.target.closest('[data-tk]')); }
  });
  // 時刻の欄を離れたら: 文字を整えて（「1900」→「19:00」）、行の時刻なら時刻順に並べ直す
  main.addEventListener('focusout', (e) => {
    const el = e.target;
    if (tab === 'horses' && hs && el.dataset && el.dataset.hf === 'name') { const h = hsOf(el); if (h && el.value !== h.name) el.value = h.name; return; } // 馬名: 「ぶらふ」→「ブラフ」など整えた形を見せる
    if (tab !== 'timetable' || !tt || !el.dataset || !el.classList || !el.classList.contains('tm')) return;
    const t = tplOf(el); if (!t) return;
    { const v = normTime(el.value); if (v !== el.value) el.value = v; }
    if (el.dataset.rf !== 't') return;
    { const r = rowOf(t, el); if (r && r.t !== el.value) { r.t = el.value; ttTouched(); } }
    const before = t.rows.map((r) => r.k).join();
    sortRows(t);
    if (t.rows.map((r) => r.k).join() !== before) setTimeout(() => { if (!main.contains(document.activeElement) || !document.activeElement.dataset.rf) ttRerender(); else { const k = document.activeElement.closest('[data-rk]'), f = document.activeElement.dataset.rf; ttRerender(); const el = k && main.querySelector('[data-rk="' + k.dataset.rk + '"] [data-rf="' + f + '"]'); if (el) el.focus(); } }, 0);
  });

  /* ---------- ボタン ---------- */
  main.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (tab === 'boat' && b.closest('.boatadm')) return; // 2026-12-26 総点検: ボートの画面のボタンは admin-boat.js だけが受ける（同じ名前 tpl-add・row-add などを競馬の処理も受けて「失敗しました: Cannot read properties of null」の知らせが出ていた）
    try {
      switch (act) {
        case 'st': return stepBy(b);
        /* テレビと店舗 */
        case 'go-tv': return switchTab('tv');
        case 'cfg-reload': await reloadCfg(); render(); toast('最新の情報にしました'); return;
        case 'tvacct-new': return createTvAccount(b);
        case 'pair-set': return pairStart(b);
        case 'bk-set': return bkSet(b);
        case 'bk-all': return bkAll(b);
        case 'tv-ok': return tvOkStart(b);
        case 'tv-unok': return tvUnok(b);
        case 'pair-stop': return pairStop();
        case 'pair-reload': pairData = null; { const box = $('pairBox'); if (box) box.outerHTML = viewPair(); } return loadPair();
        case 'tvkey-new': if (!confirm('テレビのリンクを作り直します（リンクが漏れたときに使います）。\n今のテレビは、新しいリンクで開き直すまで結果を受け取れなくなります。')) return; await api('tvKey', {}); await reloadCfg(); render(); toast('作り直しました。各店のテレビを新しいリンクで開き直してください'); return;
        case 'store-new': editStore = { isNew: true, id: '', name: '', pin: '', orig: {}, x: sset({ settings: {} }) }; window.scrollTo(0, 0); return render();
        case 'store-edit': { const s = cfg.stores.find((x) => x.id === b.dataset.id); if (!s) return; if (tab !== 'tv') { if (!leaveOk()) return; tab = 'tv'; markTab(); } editStore = { isNew: false, id: s.id, name: s.name, pin: s.pin, orig: s.settings, x: sset(s) }; window.scrollTo(0, 0); return render(); }
        case 'store-cancel': {
          if (editStore && !editStore.quick && $('smsg')) { // 2026-12-26 総点検: 変更があるときだけ聞く（「← 戻る」で黙って消えていた。タブを変えるときと同じ文）
            captureStore(); const s0 = editStore.isNew ? null : cfg.stores.find((y) => y.id === editStore.id), sig = (a) => JSON.stringify(a, (k, v) => (k === 'k' ? undefined : v));
            if (sig([editStore.isNew ? editStore.id : '', editStore.name, editStore.pin, editStore.x]) !== sig(['', s0 ? s0.name : '', s0 ? s0.pin : '', sset(s0 || { settings: {} })]) && !confirm('保存していない変更があります。破棄して移動しますか？')) return;
          }
          editStore = null; window.scrollTo(0, 0); return render();
        }
        case 'store-save': b.disabled = true; try { return await saveStore(); } finally { b.disabled = false; }
        case 'store-del': return await deleteStore();
        case 'mode-add': { captureStore(); const last = editStore.x.modes[editStore.x.modes.length - 1]; editStore.x.modes.push({ k: nk(), from: last ? last.to : '18:00', to: '', mode: 'bet' }); keepScroll(() => { main.innerHTML = viewStoreEdit(); }); return validateStore(); }
        case 'mode-del': { captureStore(); editStore.x.modes = editStore.x.modes.filter((m) => m.k !== b.dataset.k); keepScroll(() => { main.innerHTML = viewStoreEdit(); }); return validateStore(); }
        case 'tvgame-set': return await quickTvGame(b);
        case 'tvq-set': return await quickTvQuality(b);
        case 'strip-preset': return await quickTvStrip(b.dataset.id, Object.assign({}, b.dataset.p === 'b' ? STRIP_B : STRIP_A));
        case 'sstrip-preset': { const o = b.dataset.p === 'b' ? STRIP_B : STRIP_A; STRIPS.forEach(([k]) => { const c = $('sstrip-' + k); if (c) c.checked = o[k]; }); paintStripEdit(); return validateStore(); }
        case 'copy': { const v = b.dataset.copy || ''; try { await navigator.clipboard.writeText(v); b.textContent = 'コピーしました'; setTimeout(() => { if (document.contains(b)) b.textContent = 'コピー'; }, 1500); } catch (err) { toast('コピーできませんでした。リンクを長押ししてコピーしてください'); } return; }
        case 'sg-q': { const sel = $('stvq'); if (!sel) return; sel.value = qOf({ tvQuality: b.dataset.v }); paintQSeg(); return validateStore(); }
        case 'sg-tv': { const sel = $('stvgame'); if (!sel) return; sel.value = b.dataset.v === 'derby' ? 'derby' : 'slot'; paintTvSeg(); return validateStore(); }
        case 'tv-reload': {
          const sid = b.dataset.store || ''; // 店ごとのボタン／「全店舗のテレビを読み込み直す」（空＝全店舗）
          if (!confirm((sid ? '「' + storeName(sid) + '」' : '全店舗') + 'のテレビを今すぐ読み込み直します。\nレース中でも途中から追いつきます。')) return;
          const rr = await api('reload', sid || undefined);
          toast((sid ? storeName(sid) : '全店舗') + 'のテレビに再読み込みを指示しました（いまつながっているテレビ ' + ((rr && rr.sent) || 0) + ' 台）'); return;
        }
        /* 時刻表 */
        case 'tpl-add': return addTpl(b.dataset.kind);
        case 'tpl-open': { const t = tplOf(b), box = b.closest('[data-tk]'); if (!t) return; const op = !tplOpen.has(t.id); if (op) tplOpen.add(t.id); else tplOpen.delete(t.id); box.classList.toggle('open', op); b.setAttribute('aria-expanded', String(op)); return; }
        case 'tpl-on': { const t = tplOf(b); t.enabled = !t.enabled; ttDirty = true; return ttRerender(); }
        case 'tpl-allstores': { const t = tplOf(b); t.storeId = null; t.scope = 'all'; ttDirty = true; return ttRerender(); }
        case 'tpl-up': case 'tpl-down': { const t = tplOf(b), i = tt.tpls.indexOf(t), j = i + (act === 'tpl-up' ? -1 : 1); if (j < 0 || j >= tt.tpls.length) return; tt.tpls.splice(i, 1); tt.tpls.splice(j, 0, t); ttDirty = true; return ttRerender(); }
        case 'tpl-dup': { const t = tplOf(b), c = JSON.parse(JSON.stringify(t)); c.k = nk(); c.id = 'tt' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36); c.name = (t.name || tplName(t)) + ' のコピー'; c.rows.forEach((r) => { r.k = nk(); }); tplOpen.add(c.id); if (c.kind === 'date') c.date = addDays(isDate(t.date) ? t.date : todayStr(), 1); tt.tpls.splice(tt.tpls.indexOf(t) + 1, 0, c); ttDirty = true; return ttRerender(); }
        case 'tpl-del': { const t = tplOf(b); if (t.rows.length && !confirm('予定「' + tplName(t) + '」（' + t.rows.length + ' レース）を消します（保存するまでは元に戻せます）。')) return; tt.tpls.splice(tt.tpls.indexOf(t), 1); ttDirty = true; return ttRerender(); }
        case 'tpl-rows': { const t = tplOf(b); if (tplAll.has(t.id)) tplAll.delete(t.id); else tplAll.add(t.id); return ttRerender(); }
        case 'row-add': { const t = tplOf(b); tplAll.add(t.id); const last = t.rows[t.rows.length - 1], gap = Math.ceil(minGapSec().sec / 60); const m = last && !isNaN(toMin(last.t)) ? Math.min(TT_MAX, toMin(last.t) + Math.max(gap, 5)) : 19 * 60; t.rows.push({ k: nk(), t: fromMin(m), p: last ? last.p : '3000', s: null }); ttDirty = true; ttRerender(); const ins = main.querySelectorAll('[data-tk="' + t.k + '"] [data-rf="t"]'); if (ins.length) ins[ins.length - 1].focus(); return; } // 新しい行は全店
        case 'row-dup': { const t = tplOf(b), r = rowOf(t, b), gap = Math.ceil(minGapSec().sec / 60), m = toMin(r.t); const c = { k: nk(), t: isNaN(m) ? '' : fromMin(Math.min(TT_MAX, m + Math.max(gap, 5))), p: r.p, s: copyS(r.s), b: !!r.b }; t.rows.splice(t.rows.indexOf(r) + 1, 0, c); ttDirty = true; return ttRerender(); }
        case 'row-big': { const t = tplOf(b), r = rowOf(t, b); if (!r) return; r.b = !r.b; b.classList.toggle('on', r.b); b.setAttribute('aria-pressed', String(r.b)); return ttTouched(); } // ビッグレースの印（2026-11-11）
        case 'row-all': { const t = tplOf(b), r = rowOf(t, b); if (!r) return; r.s = null; paintRowChips(b.closest('[data-rk]'), r); return ttTouched(); } // 「全店」: 店のチェックを全部 ON に
        case 'row-del': { const t = tplOf(b), r = rowOf(t, b); t.rows.splice(t.rows.indexOf(r), 1); ttDirty = true; return ttRerender(); }
        case 'row-sort': { const t = tplOf(b); sortRows(t); return ttRerender(); }
        case 'row-clear': { const t = tplOf(b); if (!confirm('「' + tplName(t) + '」の ' + t.rows.length + ' レースを全部消します（保存するまでは元に戻せます）。')) return; t.rows = []; ttDirty = true; return ttRerender(); }
        case 'row-payall': { const t = tplOf(b); const v = prompt('この予定の当選額の目標を全部この額にします（50〜' + ptT(PAY_MAX) + '）', t.rows[0] ? t.rows[0].p : '3000'); if (v == null) return; if (!/^\d+$/.test(v.trim()) || +v < 50 || +v > PAY_MAX) { toast('50〜' + fmtN(PAY_MAX) + ' の整数を入れてください'); return; } /* 2026-12-26 総点検: 下限を 50 に（validateTT と同じ） */ t.rows.forEach((r) => { r.p = v.trim(); }); ttDirty = true; return ttRerender(); }
        case 'bulk': { const t = tplOf(b); return bulkCreate(t, b.closest('[data-tk]')); }
        case 'tt-revert': if (ttDirty && !confirm('保存していない変更を捨てて、保存済みの時刻表に戻します。')) return; loadTT(); return ttRerender();
        case 'tt-save': b.disabled = true; try { return await saveTT(); } finally { if (document.contains(b)) paintTT(); }
        case 'pv-local': pvSrc = 'local'; keepScroll(() => { main.innerHTML = viewTT(); paintTT(); }); return;
        case 'pv-server': pvSrc = 'server'; keepScroll(() => { main.innerHTML = viewTT(); paintTT(); }); return loadServerPreview();
        /* 今日のレース */
        case 'memo': memoOn = !memoOn; return keepScroll(() => { main.innerHTML = viewRaces(); });
        case 'rq': raceDate = +b.dataset.n === 0 ? bizToday() : addDays(raceDate || bizToday(), +b.dataset.n); racesData = null; refundOpen = null; raceAll = false; return render();
        case 'askLoad': { // 入れてほしいドリンクの答え（2026-12-07）
          if (askBusy) return; askBusy = true; const box = () => $('askList'); if (box()) box().innerHTML = askListHtml();
          try { const x = await api('asks'); askRows = (x && x.asks) || []; } catch (e) { askRows = askRows || null; toast('読み込めませんでした'); }
          askBusy = false; if (box()) box().innerHTML = askListHtml(); return;
        }
        case 'races-reload': return loadRaces();
        case 'race-refund': refundOpen = refundOpen === b.dataset.id ? null : b.dataset.id; return keepScroll(() => { main.innerHTML = viewRaces(); }); // その場で開く／閉じる（画面は移らない）
        case 'race-all': raceAll = !raceAll; return keepScroll(() => { main.innerHTML = viewRaces(); });
        case 'refund': {
          const r = (racesData || []).find((x) => x.id === b.dataset.id); if (!r) return;
          if (!confirm('レース取消\n\n日時: ' + bizYmd(r.at).replace(/-/g, '/') + '(' + WD[wdOf(bizYmd(r.at))] + ') ' + bizHM(r.at) + ' に走ったレース' + (r.test ? '（テスト）' : '') + '\n参加: ' + fmtN(votesOf(r)) + ' 人\n取り消す当選額（まだ渡していない）: ' + ptT(r.unpaidTotal) + '\nもう渡した当選額: ' + ptT(r.claimedTotal) + '（そのまま。取り戻さない）\n\nまだ受け取っていない人は受け取れなくなります。記録には「取り消し」として残ります。\n元に戻せません。取り消しますか？')) return;
          b.disabled = true;
          const rf = await api('refund', r.id); voidMemo = {}; abuseMemo = null; // 取り消したら、覚えた「取消」と「注意」を忘れる（2026-12-12）
          toast('取り消しました（取り消した当選額 ' + ptT(rf && rf.voided != null ? rf.voided : r.unpaidTotal) + '）'); refundOpen = null; return loadRaces();
        }
        /* 調整 */
        case 'tpreset': { const p = TUNE_PRESETS.find((x) => x[0] === b.dataset.p); $('n-volatility').value = p[2].volatility; $('n-shiftUp').value = Math.round(p[2].shiftUp * 100); $('n-shiftDown').value = Math.round(p[2].shiftDown * 100); tunDirty = true; main.querySelectorAll('[data-act="tpreset"]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); return validateTuning(); }
        case 'hlook': return saveHorseLook(b.dataset.v);
        case 'tun-revert': tunDirty = false; return keepScroll(render);
        case 'tun-save': if (b.dataset.busy) return; b.dataset.busy = '1'; /* 2026-12-26 総点検: 保存中は押しても送らない（入力チェックがボタンを押せる状態に戻すので、連打で 3 回送っていた） */ b.disabled = true; try { return await saveTuning(); } finally { delete b.dataset.busy; if (document.contains(b)) validateTuning(); }
        case 'test-race': {
          const inSec = Math.round(Number($('trin').value)), payout = Math.round(Number($('trpay').value)), sid = $('trstore').value || null; // 2026-12-26 総点検: 小数は整数にして送る
          if (!(inSec >= 10 && inSec <= 3600)) { toast('数字の範囲を確かめてください（何秒後は 10〜3600）'); return; }
          if (!(payout >= 1 && payout <= PAY_MAX)) { toast('数字の範囲を確かめてください（当選額の目標は 1〜' + fmtN(PAY_MAX) + '）'); return; } // 2026-12-26 総点検: 目標が範囲の外のときは、目標のことを言う（文を 2 つに分けた）
          if (!confirm('テストレースを始めますか？\n' + (sid ? '「' + storeName(sid) + '」' : '全店') + 'のテレビとスマホに出ます（当たっても払いません）。')) return; // 2026-12-26 総点検: 1 押しで店のテレビに出ていた → 確認を 1 つ（スタッフのテストレースと同じ言い方）
          b.disabled = true; // 2 度押しで同じ時刻のレースが 2 つできないように
          let r; try { r = await api('createRace', { inSec, voteSec: Math.min(TEST_VOTE_SEC, inSec), payout, scope: 'all', storeId: sid, test: true }); } finally { b.disabled = false; }
          const at = (r && (r.at || (r.race && r.race.at))) || now() + inSec * 1000;
          toast('テストレースを作りました（' + bizHM(at) + ' に走り出す・投票は ' + bizHM(at - Math.min(TEST_VOTE_SEC, inSec) * 1000) + ' から）'); racesData = null; return;
        }
        /* 馬（2026-10-30） */
        case 'hs-add': { if (!hs || hs.list.length >= H_MAX) return; const k = nk(); hs.list.push({ k, name: '', type: 'senko', spd: 3, sta: 3, pow: 3, coat: 'bay' }); hsDirty = true; hsRerender(); const ip = main.querySelector('[data-hk="' + k + '"] [data-hf="name"]'); if (ip) { ip.scrollIntoView({ block: 'center' }); ip.focus({ preventScroll: true }); } return; }
        case 'hs-del': { const h = hsOf(b); if (!h) return; hs.list.splice(hs.list.indexOf(h), 1); hsDirty = true; return hsRerender(); } // 保存するまでは「元に戻す」で戻せる
        case 'hs-on': { const h = hsOf(b); if (!h) return; h.off = !h.off; hsDirty = true; const row = b.closest('[data-hk]'); row.classList.toggle('off', !!h.off); b.classList.toggle('on', !h.off); b.textContent = h.off ? '休み' : '出走'; return paintHorses(); }
        case 'hs-default': hs = { list: hsDefault().map((h) => Object.assign({ k: nk() }, hsPlain(h))) }; hsDirty = true; return hsRerender();
        case 'hs-revert': hsLoad(); return hsRerender();
        case 'hs-save': if (b.dataset.busy) return; b.dataset.busy = '1'; /* 2026-12-26 総点検: 保存中は押しても送らない（調整の保存と同じ） */ b.disabled = true; try { return await saveHorses(); } finally { delete b.dataset.busy; if (document.contains(b)) paintHorses(); }
        /* 集計 */
        case 'day-more': { const tr = b.closest('tr'); const op = !tr.classList.contains('open'); tr.classList.toggle('open', op); b.setAttribute('aria-expanded', String(op)); b.textContent = op ? '閉じる' : 'くわしく'; return; }
        case 'stq': { const r = quickRange(b.dataset.q); stFrom = r[0]; stTo = r[1]; logsData = null; return loadStats(); }
        case 'win-paid': {
          const x = (winsData || []).find((w) => w.pid === b.dataset.pid); if (!x) return;
          if (!confirm('渡したことにします\n\n' + fmtDay(x.date) + ' ' + x.race + '・' + storeName(x.storeId) + ' ' + x.bill + '番 ' + x.nick + '\n額: ' + ptT(x.amount) + '\n\n元に戻せません。よいですか？')) return;
          b.disabled = true;
          try { await api('paid', x.pid); x.st = 'paid'; x.stAt = Date.now(); x.via = 'admin'; toast('渡したにしました'); } catch (e) { alert(errText(e)); }
          logsData = null; return loadStats();
        }
        case 'wins-csv': {
          if (!winsData || !winsData.length) return;
          const rows = [['日付', 'レース', '店舗', '会計番号', 'ニックネーム', '当たり（1着→2着）', '額(pt)', '受け取り', '受け取りの時刻']].concat(winsData.map((x) => [x.date, x.race, storeName(x.storeId), x.bill, x.nick, x.combo, x.amount, x.st === 'paid' ? '渡した' : x.st === 'expired' ? '期限切れ' : x.st === 'void' ? '取消' : 'まだ', x.stAt ? hms(x.stAt) : '']));
          return download('casaDERBY_当たり一覧_' + (stStore ? storeName(stStore) + '_' : '') + stFrom + '_' + stTo + '.csv', rows);
        }
        case 'sm-all': sm.all = !sm.all; return keepScroll(() => { main.innerHTML = viewStamps(); }); // スタンプ（2026-11-05）
        case 'sm-csv': return stampsCsv();
        case 'sm-got': sm.gotAll = !sm.gotAll; return keepScroll(() => { main.innerHTML = viewStamps(); });
        case 'st-csv': {
          const days = statDays();
          const rows = [['日付', 'レース数', '票の数（参加人数）', '会計番号の数', '当選額の目標(pt)', '当選額(pt)', '渡した額(pt)', 'まだ渡していない額(pt)', '期限切れ(pt)']].concat(days.map((x) => [x.date, x.races, x.votes, x.players, stStore ? '' : x.target, x.paid, x.claimed, x.unclaimed, x.expired]));
          const bs = byStoreRows(); if (bs) { rows.push([]); rows.push(['店舗', '', '票の数（参加人数）', '会計番号の数', '', '当選額(pt)', '渡した額(pt)', 'まだ渡していない額(pt)', '期限切れ(pt)']); bs.forEach((x) => rows.push([storeName(x.storeId), '', x.votes, x.players, '', x.paid, x.claimed, x.unclaimed, x.expired])); }
          return download('casaDERBY_集計_' + (stStore ? storeName(stStore) + '_' : '') + stFrom + '_' + stTo + '.csv', rows);
        }
        case 'log-search': return await searchLogs();
        case 'log-csv': {
          const rows = [['日時', '店舗', '会計番号', 'ニックネーム', '種類', '組み合わせ', '額(pt)', 'レース']].concat(logsData.logs.map((x) => [ymd(x.at) + ' ' + hms(x.at), storeName(x.storeId), x.bill, x.nick || '', logKind(x)[0], comboTxt(x.combo), logAmt(x) == null ? '' : logAmt(x), x.raceId || '']));
          return download('casaDERBY_会計番号_' + (logBill || '全部') + '_' + stFrom + '_' + stTo + '.csv', rows);
        }
      }
    } catch (err) { toast('失敗しました: ' + errText(err)); }
  });

  const TAB_ALIAS = { stores: 'tv', ops: 'tuning' }; // 以前のタブの名前（テスト・メモ用）
  window.DerbyAdmin = { // テスト用の入口（tests/v2-admin.plan.js）
    get tt() { return tt; }, get cfg() { return cfg; }, get horses() { return hs ? hs.list.map(hsPlain) : null; }, get hsDirty() { return hsDirty; }, get voiceNames() { return hsVoice ? Array.from(hsVoice) : null; }, get abuse() { return abuseData; }, get dirty() { return ttDirty; }, get tunDirty() { return tunDirty; }, get pair() { return pairData; }, get races() { return racesData; }, get stats() { return statsData; }, get tab() { return tab; }, loadPair, minGapSec: () => minGapSec().sec,
    validate: () => (tt ? validateTT() : null), templatesToRules: () => templatesToRules(tt.tpls), daySchedule: (d, s) => daySchedule(tt.tpls, d, s || null).map((x) => ({ t: x.t, p: x.p, store: x.group, stores: x.s })),
    bizHM, normTime, // 営業日の時計（25:00）と時刻の整え（テスト用）
    holidayName, isHoliday, // 祝日の判定（core.js。無ければ null / false。2026-10-27）
    go(name) { name = TAB_ALIAS[name] || name; const b = document.querySelector('#tabs [data-tab="' + name + '"]'); if (b) b.click(); return tab; },
  };
  start();
})();

/* 日本語を意味の切れ目（文節）で折る（2026-12-01 オーナー「日本語の意味が切り替わった所でちゃんと改行する」）。
   CSS は word-break: keep-all（字の途中では折れない）。ここで文節の切れ目に <wbr> を入れ、切れてはいけない空白（数字と単位・英字と助詞）を <nobr>（折らない）で包む。
   見える文字は 1 文字も変えない（<wbr> と span を足すだけ。textContent は同じ）。入力欄・リンク・コードの中は触らない。
   iPhone でも効くように word-break: auto-phrase には頼らない。window.AdminKugiri.points(文) で切れ目の位置を確かめられる。 */
(function () {
  'use strict';
  const HIRA = /[ぁ-ゖ]/, KANJI = /[一-龥々〆ヶ]/, KATA = /[ァ-ヺ]/, AN = /[A-Za-z0-9]/, OPEN = /[（「『【〔]/, JP = /[ぁ-ゖァ-ヺー一-龥々]/;
  const PART = 'はがをにでとのもへやか'; // 助詞（送りがなと見分ける）
  const STOP = /[\s、。）」』】〕・／：〜（「『【〔]/;
  // ひらがなで始まる言葉（前が助詞・「て」のときだけ、その前で折れる）
  const HWORDS = ['なめらか', 'きれい', 'ふだん', 'ふつう', 'いちばん', 'ちょうど', 'そのまま', 'ばらつ', 'つなが', 'たまり', 'はずれ', 'そろえ', 'まとめ', 'なければ', 'まだ', 'もう一度', 'ここに', 'ここから', 'それだけ', 'どのくらい', 'できる', 'できます', 'できません', 'しぼれ', 'ずらし', 'お客さん', 'あける', 'あけて', 'すぐ'];
  // 折ってはいけない つながり（左｜右）。左の終わりと右の始まりがこの形なら折らない
  const KEEP = [['当たり', '前'], ['決まり', '方'], ['やり', '方'], ['お', ''], ['ご', ''], ['その', '日'], ['この', '日'], ['どの', '店'], ['ほかの', '日'], ['同じ', '日'], ['当たった', '人'], ['渡して', 'いない']];
  const EXTRA = [['演出', 'なし']]; // この形はここで折ってよい
  function points(s) {
    const out = [];
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1], b = s[i], p = s[i - 2] || '', n = s[i + 1] || '';
      let ok = false;
      if (HIRA.test(a) && (KANJI.test(b) || KATA.test(b) || AN.test(b))) {
        ok = true;
        if (KANJI.test(p) && PART.indexOf(a) < 0 && KANJI.test(b)) ok = false; // 送りがなをはさんだ言葉（取り消す・切り上げ・読み込み直す）
        if (KANJI.test(b) && !KANJI.test(n) && (n === '' || STOP.test(n) || PART.indexOf(n) >= 0)) ok = false; // 1 字の言葉（〜側・〜方・〜分・その日の）を前から離さない
        if ('っゃゅょ'.indexOf(a) >= 0) ok = false;
      } else if (OPEN.test(b) && !OPEN.test(a) && !/\s/.test(a)) ok = true; // かっこの前
      else if (HIRA.test(b) && (PART.indexOf(a) >= 0 || a === 'て') && HIRA.test(p + a) && HWORDS.some((w) => s.startsWith(w, i))) ok = true;
      if (!ok && EXTRA.some(([l, r]) => s.slice(0, i).endsWith(l) && s.startsWith(r, i))) { out.push(i); continue; }
      if (ok && KEEP.some(([l, r]) => s.slice(0, i).endsWith(l) && s.startsWith(r, i))) ok = false;
      { const tail = s.slice(i).replace(/[\s。、）」]+$/, '').length; if (ok && (tail < 2 || (tail < 3 && s.length > 8))) ok = false; } // 終わりの 1〜2 文字だけを次の行に落とさない
      if (ok && s.slice(0, i).replace(/^[\s（「]+/, '').length < 2) ok = false;
      if (ok) out.push(i);
    }
    return out;
  }
  // 切れてはいけない所（[始まり, 終わり) の組）: 数字と単位の間の空白・英字と助詞の間の空白・英字どうしの空白・数字の範囲（24,000〜36,000pt）・矢印や記号の前の空白
  function glues(s, before, after, afterLast) {
    const out = []; let m; before = before || ''; after = after || '';
    const RANGE = /[−＋+\-]?[0-9][0-9,.:%]*[A-Za-z%]*[〜~][−＋+\-]?[0-9][0-9,.:]*[A-Za-z%]*/g;
    while ((m = RANGE.exec(s))) out.push([m.index, m.index + m[0].length]);
    for (let i = 0; i < s.length; i++) {
      const a = i ? s[i - 1] : before, b = i < s.length - 1 ? s[i + 1] : after;
      if (i && /[%％）」』]/.test(a) && PART.indexOf(s[i]) >= 0) out.push([i - 1, i + 1]); // 「）と」「% の」: 助詞を前から離さない
      if (s[i] !== ' ' && s[i] !== '\u00a0') continue;
      if (!a || !b) continue;
      if (i === s.length - 1 && JP.test(a) && /[0-9]/.test(b) && after.length <= 6 && afterLast) { out.push([Math.max(0, i - 1), i + 1]); continue; } // 「導入後 <b>0%</b>」で終わる文
      if (JP.test(a) && /[0-9]/.test(b) && (/^ [0-9][0-9,.]*[A-Za-z%]{0,3}[。、）」\s]*$/.test(s.slice(i)) || /^ [0-9][0-9分秒,.:]*[分秒] ?以[上下内]/.test(s.slice(i)))) { out.push([Math.max(0, i - 1), Math.min(s.length, i + 2)]); continue; } // 文の終わりの数字（導入後 0%）だけを次の行に落とさない
      if (/[0-9分秒]/.test(a) && /^ 以[上下内]/.test(s.slice(i))) { out.push([Math.max(0, i - 1), Math.min(s.length, i + 2)]); continue; }
      if ((/[A-Za-z0-9%]/.test(a) && JP.test(b)) || ((/[）」]/.test(a) || JP.test(a)) && HIRA.test(b)) || (/[A-Za-z]/.test(a) && /[A-Za-z]/.test(b)) || /[→＝=×\/／〜）」、。]/.test(b)) out.push([Math.max(0, i - 1), Math.min(s.length, i + 2)]);
    }
    out.sort((x, y) => x[0] - y[0]);
    const mg = []; out.forEach((g) => { const l = mg[mg.length - 1]; if (l && g[0] <= l[1]) l[1] = Math.max(l[1], g[1]); else mg.push(g.slice()); });
    return mg;
  }
  const SKIP = /^(SCRIPT|STYLE|INPUT|TEXTAREA|SELECT|OPTION|CODE|PRE|A|WBR|NOBR|svg|TITLE)$/;
  function fix(t) {
    const s = t.nodeValue; if (!s || s.length < 4 || !(JP.test(s) || /[A-Za-z] [A-Za-z]/.test(s) || /[0-9%][〜~][−＋+\-]?[0-9]/.test(s))) return;
    const pe = t.parentNode; if (!pe || pe.nodeType !== 1 || pe.closest('[data-nokugiri], nobr, a, code, pre, select, textarea, svg, script, style')) return;
    const sib = (n, dir) => { const x = dir < 0 ? n.previousSibling : n.nextSibling; if (!x) return ''; if (x.nodeType === 3) return dir < 0 ? x.nodeValue.slice(-1) : x.nodeValue.slice(0, 1); if (x.nodeType !== 1 || /^(BR|BUTTON|INPUT|SELECT|WBR)$/.test(x.nodeName) || getComputedStyle(x).display !== 'inline') return ''; const t = x.textContent || ''; return dir < 0 ? t.slice(-1) : t; };
    { // 「<b>下げ 10%〜上げ 10%</b>の間」: 前の短い太字と、続く助詞を 1 つにまとめて離さない
      const pv = t.previousSibling;
      if (pv && pv.nodeType === 1 && /^(B|STRONG)$/.test(pv.nodeName) && !pv.id && PART.indexOf(s[0]) >= 0 && /[%％）」』]$/.test(pv.textContent || '') && (pv.textContent || '').length <= 14 && !pe.closest('nobr') && !/flex|grid/.test(getComputedStyle(pe).display)) {
        const nb = document.createElement('nobr'); pe.insertBefore(nb, pv); nb.appendChild(pv); nb.appendChild(document.createTextNode(s[0]));
        const rest = document.createTextNode(s.slice(1)); pe.replaceChild(rest, t); fix(rest); return;
      }
    }
    const bf = sib(t, -1), afAll = sib(t, 1), af = afAll.slice(0, 1), nx = t.nextSibling, afLast = !!nx && nx.nodeType === 1 && (!nx.nextSibling || (nx.nextSibling.nodeType === 3 && !nx.nextSibling.nextSibling && nx.nextSibling.nodeValue.replace(/[\s。、）」]/g, '') === ''));
    const G = glues(s, bf, nx && nx.nodeType === 1 && afAll.length <= 6 ? afAll : af, afLast), P = points(s).filter((i) => !G.some((g) => i > g[0] && i < g[1]));
    // となりの太字などとの境目も切れ目にする（「見せていた値から｜<b>下げ…</b>」「<b>…</b>｜入る」）
    const START = /[一-龥々ァ-ヺA-Za-z0-9（「]/, oku = (p, a, b) => KANJI.test(p) && PART.indexOf(a) < 0 && KANJI.test(b), one = (b, n) => KANJI.test(b) && !KANJI.test(n) && (n === '' || STOP.test(n) || PART.indexOf(n) >= 0); // one ＝ 1 字の言葉（の間・その日）は前から離さない
    const wEnd = nx && nx.nodeType === 1 && HIRA.test(s.slice(-1)) && START.test(af) && !oku(s.slice(-2, -1), s.slice(-1), af) && !one(af, afAll.slice(1, 2)) && s.trim().length >= 2 && afAll.replace(/[\s。、）」]+$/, '').length >= 2 && !G.some((g) => g[1] === s.length);
    const pvE = t.previousSibling, wStart = !!pvE && pvE.nodeType === 1 && HIRA.test(bf) && START.test(s[0]) && !OPEN.test(s[0]) && !one(s[0], s[1] || '') && s.replace(/[\s。、）」]+$/, '').length >= 2 && !(G.length && G[0][0] === 0);
    if (!G.length && !P.length && !wEnd && !wStart) return;
    const boxed = /flex|grid/.test(getComputedStyle(pe).display); // 親がフレックス・グリッドのとき: 足した部品が別々の箱にならないよう、文を 1 つにまとめる
    if (boxed && s.trim().length < 10) return;
    let f = document.createDocumentFragment(), at = 0; const top = f;
    if (boxed) { f = document.createElement('kg-w'); top.appendChild(f); }
    if (wStart) f.appendChild(document.createElement('wbr'));
    const put = (to) => { if (to > at) { f.appendChild(document.createTextNode(s.slice(at, to))); at = to; } };
    const ev = P.map((i) => [i, 0]).concat(G.map((g) => [g[0], 1, g[1]])).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    ev.forEach((e) => {
      put(e[0]);
      if (e[1] === 0) f.appendChild(document.createElement('wbr'));
      else { const sp = document.createElement('nobr'); sp.textContent = s.slice(e[0], e[2]); f.appendChild(sp); at = e[2]; }
    });
    put(s.length); if (wEnd) f.appendChild(document.createElement('wbr')); pe.replaceChild(top, t);
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { fix(root); return; }
    if (root.nodeType !== 1 || SKIP.test(root.nodeName)) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), L = []; let n;
    while ((n = w.nextNode())) L.push(n);
    L.forEach(fix);
  }
  let mo = null;
  const run = (list) => { if (mo) mo.disconnect(); try { list.forEach(walk); } catch (e) { /* 折り方は見た目だけ。失敗しても画面は動かす */ } if (mo) { mo.takeRecords(); mo.observe(document.body, { childList: true, subtree: true, characterData: true }); } };
  window.AdminKugiri = { points, glues, apply: (el) => run([el || document.body]) };
  if (!window.MutationObserver || !document.body) return;
  mo = new MutationObserver((recs) => { const L = []; recs.forEach((r) => { if (r.type === 'characterData') L.push(r.target); else r.addedNodes.forEach((x) => L.push(x)); }); if (L.length) run(L.filter((x) => x.isConnected)); });
  run([document.body]);
})();
