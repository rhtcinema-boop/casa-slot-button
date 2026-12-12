/* casa DERBY v2 Firestore 版（本番用）: window.DerbyFirestore
   DerbyCloud（v2/client.js）と同じ関数・同じ返り値の形で、模擬クラウド（v2/server.js）の代わりに Firestore を使う。
   - サーバーはない。結果を決めるのは「決める係のテレビ」（方式 B・オーナー決定 2026-10-14）:
     テレビ用のアカウントでログインしたテレビが derbyLock/decider をトランザクションで取り合い（60 秒の期限を、残り 40 秒を切ったら延長。見回りは 2 秒ごと）、
     持っている 1 台だけが レースを作る・締切で決める・発表・期限切れ・参加人数 を書く。止まったら期限切れで別のテレビが引き継ぐ。
     2026-10-28: 進行役（primary）と予備（backup。derbyDeciders/<uid>.role）。予備は期限が切れて 60 秒たってから引き継ぎ、進行役が戻ると取り返す（heartbeat）。
     見回りに時間の上限・見張り番（watchdog: つなぎ直し・読み込み直し）・最後のエラーを鍵に（lastErr・lastTickAt）。
     決める処理は何度やっても同じ結果（seed・払い戻しの id は salt とレース id から決まる。状態はトランザクションで 1 回だけ進める）。
   - 結果（seed）は derbyResults に分けて置き、ルールでゲートが開く時刻（runAt）まで読めない。払い戻しの設定額は derbyRaceSecrets（マスターと決める係だけ）。
   - データの形・ルールは v2/FIRESTORE_PLAN.md と v2/firestore.rules。テストは tests/v2-firestore.test.js（にせ Firestore: v2/fake-firestore.js）。
   使い方: DerbyFirestore.create(opts, env)。env = { fb: { db, auth, FieldValue, Timestamp }, Engine, Outcome, Core, config, now? }
           ブラウザでは DerbyFirestore.connect(config) が SDK を読み込んで env を作る（v2/client.js が自動で使う）。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DerbyFirestore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/'; // casa SLOT と同じ版（compat）
  const COL = { live: 'derbyLive', counts: 'derbyCounts', stores: 'derbyStores', pins: 'derbyPins', staff: 'derbyStaff', staffTry: 'derbyStaffTry' /* PIN の試しの札（2026-12-05） */, config: 'derbyConfig', races: 'derbyRaces', results: 'derbyResults', secrets: 'derbyRaceSecrets', votes: 'derbyVotes', bpt: 'derbyBpt', payouts: 'derbyPayouts', logs: 'derbyLogs', stats: 'derbyStats', lock: 'derbyLock', clock: 'derbyClock', tvSwitch: 'derbySwitch', schedule: 'derbySchedule', tvs: 'derbyTvs', deciders: 'derbyDeciders', testReq: 'derbyTestReq', devices: 'derbyDevices', bonus: 'derbyBonus', bonusDev: 'derbyBonusDev', stamps: 'derbyStamps', ask: 'derbyAsk' /* 入れてほしいドリンク（2026-12-07） */, members: 'derbyMembers', memberCodes: 'derbyMemberCodes', grants: 'derbyBptGrants' }; /* tvs・deciders: 進行役のテレビ／testReq: この店だけテストレース（2026-10-19）／devices・bonus: 端末のリストと初参加ボーナスの印（2026-10-24）／bonusDev: 同じ端末のボーナスは 1 日 1 回（2026-10-27） */
  const LEASE_MS = 95000, RENEW_MS = 35000, /* 2026-11-25 読み取りの枠: 鍵の延長は 60 秒に 1 回（前は 20 秒。期限 60 秒→95 秒）。予備の引き継ぎは約 35 秒遅くなるだけ */ BEAT_MS = 2000, CLOSING_STALE_MS = 20000;
  /* 会員 ID の書き方をそろえる（2026-11-26）: 「4821」「c4821」「Ｃ－４８２１」→ 'C-4821'。数字 4〜6 桁でなければ null */
  const memberCode = (v) => { const s = String(v == null ? '' : v).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[Ｃｃ]/g, 'C').replace(/[－ー−‐-]/g, '').replace(/\s+/g, '').toUpperCase(); const m = /^C?([1-9]\d{3,5})$/.exec(s); return m ? 'C-' + m[1] : null; };
  /* 乱数の文字（salt・投票の合言葉など）。2026-12-05 セキュリティ: crypto.getRandomValues（推し量れない乱数）。使えない環境では今までどおり Math.random */
  /* 2026-12-05 見直し: 古い Fire TV（Chrome 70 前後）には globalThis が無い → self.crypto・window.crypto・globalThis.crypto の順に探す（無ければ null） */
  const cryptoOf = () => { try { const c = (typeof self !== 'undefined' && self.crypto) || (typeof window !== 'undefined' && window.crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto) || null; return c && typeof c.getRandomValues === 'function' ? c : null; } catch (e) { return null; } };
  const rand01 = () => { try { const c = cryptoOf(); if (c) { const a = new Uint32Array(1); c.getRandomValues(a); return a[0] / 4294967296; } } catch (e) { /* 下へ */ } return Math.random(); };
  const randId = (p, n) => { let s = ''; const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; for (let i = 0; i < n; i++) s += a[Math.floor(rand01() * a.length)]; return p + s; };

  /* ---------- 入れ子の配列の変換（2026-10-18 本番で発覚） ----------
     本物の Firestore は「配列の中に配列」を保存できない（例: derbyRaces・derbyLive の tenkai）。
     書くときに、配列の中の配列を { derbyNestedArray_v1: [...] } という地図に包み、読むときに元へ戻す。
     この層は db の一番外側（create の中）で全部の読み書きにかかるので、core.js・tv.js などには元の形のまま渡る。
     地図・数・文字・Timestamp・FieldValue はそのまま。印の名前は他のデータでは使わない。 */
  const NA = 'derbyNestedArray_v1';
  /* 2026-10-29 スマホの「レースを見る」: 投票ページ（親のページ）の SDK が作った地図は親のページの Object なので、Object.prototype とくらべると違って見える。
     どのページの Object でも「ふつうの地図」と分かるように見る（同じページの値の答えは今までと同じ。Timestamp などの作られた物は今までどおり地図ではない） */
  const isPlain = (v) => { if (v === null || typeof v !== 'object' || Array.isArray(v)) return false; const p = Object.getPrototypeOf(v); return p === null || p === Object.prototype || (Object.getPrototypeOf(p) === null && typeof p.constructor === 'function' && p.constructor.name === 'Object'); };
  function encodeFS(v, inArray) {
    if (Array.isArray(v)) { const a = v.map((x) => encodeFS(x, true)); if (!inArray) return a; const o = {}; o[NA] = a; return o; }
    if (isPlain(v)) { const o = {}; Object.keys(v).forEach((k) => (o[k] = encodeFS(v[k], false))); return o; }
    return v;
  }
  function decodeFS(v) {
    if (Array.isArray(v)) return v.map(decodeFS);
    if (isPlain(v)) {
      const ks = Object.keys(v);
      if (ks.length === 1 && ks[0] === NA && Array.isArray(v[NA])) return v[NA].map(decodeFS);
      const o = {}; ks.forEach((k) => (o[k] = decodeFS(v[k]))); return o;
    }
    return v;
  }
  const encodePatch = (p) => { const o = {}; Object.keys(p || {}).forEach((k) => (o[k] = encodeFS(p[k], false))); return o; };
  const rawOf = (r) => (r && r._derbyRaw) || r;
  /* ---------- 読み取りの枠（2026-11-25 ②③。オーナー決定「無料のまま。1 日 5 万回を絶対に超えない」） ----------
     ② 使った回数のメーター: 全部の端末が自分の Firestore の読み取りを課金と同じ数え方で数える（数えるのは下の wrapDb の入口だけ）:
          get ＝ 返った件数（1 件読み・0 件の問い合わせも 1）／見張り ＝ 最初はサーバーから届いた件数（0 件でも 1）、そのあとは変わった件数／手元の写し（fromCache・source 'cache'）は数えない。
        決まりの中の読み取り（ルールの get/exists）は端末では見えないので、1 回の頼み（読み・書き）ごとの見込み e を足す（RULE_EST。下の ruleEst）。
        たまった数は端末の中（localStorage 'casa.derby.usage.q'。使えなければこのページの間だけ）に貯め、100 回たまるか 10 分たったら（1 以上あれば）
        derbyUsage/<太平洋時間の日付> に increment で足す（r ＝ 読み取り・e ＝ 決まりの見込み・by ＝ 端末の種類ごと）。
        進行役のテレビが 5 分ごとに合計を読み、推定（usageEstimate）からモードを決めて、みんなが見張っている書類に載せる（変わったときだけ）:
          derbyLive/<店>.um（競馬のスマホ・観戦）・boatLive/all.um（ボートのスマホ・観戦・テレビ）・derbyCounts/live._um（テレビ・スタッフ）。ふつうのときは項目なし。
        normal（ふつう）／save（節約: 推定 3 万回以上）／min（最低限: 推定 4 万回以上）。
     ③ 1 台の 1 日の上限: 端末ごと・種類ごとに、その日（太平洋時間）の自分の読み取りを localStorage 'casa.derby.usage.dev' に覚え、CAPS を超えたら定期の読み直しと観戦を止める。
        進行役（見回りが動いているテレビ）と、お客さんが自分で押した操作（投票・受け取り）は止めない。localStorage が使えない端末は覚えない（＝止めない）。
     画面は usage.tick(key, 間隔)（定期の読み直しをしてよいか）・usage.watchOk()（観戦してよいか）だけを見る。 */
  const USAGE = { COL: 'derbyUsage', LIMIT: 50000, SAVE_AT: 30000, MIN_AT: 40000, FLUSH_N: 100, FLUSH_MS: 10 * 60000, POLL_MS: 5 * 60000, MAX_INC: 5000, SLOW: 4, TRUST_FIRST: 2500, TRUST_SLACK: 1500, TRUST_MUL: 3, TRUST_KMAX: 6 /* 2026-12-05: 進行役が信じる増え方（下の usageTrusted） */, OWN_MUL: 10 /* 2026-12-05 6 回目: 本番の記録（ut-2026-12-04）で進行役の分は全体の約 1/8（1,669 / 13,286）。5 だと最低限が 5 万を超えてからになり得る。この倍は進行役が自分で数えた分にだけ掛かる（外から足された分には効かない）ので、上げても守りは弱くならない */ /* 2026-12-05 3→4 回目: 最低限は「自分が数えた分 × 5」でも 4 万を超えるときだけ。5 の根拠: 下の CAPS の測定（1 台 1 時間）で観戦 46〜175・投票後のスマホ 64 に対し、進行役以外のテレビ 14〜74 ＝ 閲覧・観戦の多い日は進行役 1 台の読み取りの 5 倍前後が全体（3 では本当の合計 4.5〜6 万まで入らなかった） */,
    /* 1 台の 1 日の上限（測定 2026-11-25・1 台 1 時間: スマホ待ち 30・投票後 64・ボート 13〜38／観戦 46〜175・ボート観戦 36〜78／スタッフ 4〜20／ほかのテレビ 14〜74。店は最長 19 時間あく）:
       phone 1,000 ＝ 投票後の多い時間（64）でも 15 時間・ページを約 75 回開ける（2026-11-27 オーナー決定: 400 → 1,000。400 は約 30 回開くと当たった）／watch 300 ＝ 観戦 2〜6 時間／staff 600 ＝ 20 × 19 時間 ＋ 余り／tv 1,500 ＝ 74 × 19 時間 ＋ 余り。
       進行役・予備（見回りが動いているテレビ）と管理画面は上限なし */
    CAPS: { phone: 1000, watch: 300, staff: 600, tv: 1500 },
    KINDS: ['dec', 'tv', 'staff', 'phone', 'watch', 'admin'],
    /* ログインした人なら決まりが get を使わずに読める置き場（進行役のテレビがここを読むときは決まりの中の読み取りが無い） */
    PUB: { derbyLive: 1, derbyRaces: 1, derbyCounts: 1, derbyStores: 1, derbySchedule: 1, derbyLock: 1, derbyClock: 1, boatRaces: 1, boatLive: 1, boatCounts: 1 },
    TXT_WATCH: '混み合っているため、観戦は休止中です',
    TXT_HEAVY: '今日の読み取りが多いため、この集計は夕方まで読めません',
    /* 管理画面の 1 日の上限（2026-12-12 オーナー決定「管理 5,000」）: 超えたら集計など重い読み取りだけ断る（今日のレース・テレビの操作・設定の保存は続けられる）。ふだんの管理画面は 1 日 0〜1,100 回 */
    ADMIN_CAP: 5000, TXT_ADMIN: '管理画面の今日の読み取りが上限に達したため、この集計は夕方まで読めません' };
  /* 停止（2026-12-12 オーナー決定「合計 45,000 回で停止」）: 推定 4.5 万回以上 ＝ 'stop'。スマホ・観戦・スタッフ・ほかのテレビは読まない（下の gate ＝ 読む前に断る）・見張りも外す。投票も断る。
     進行役・予備（exempt）と管理画面（別の上限 ADMIN_CAP）は止めない ＝ 途中のレースの発表と当たりの片付けは進む。枠が戻る太平洋時間 0 時（日本時間 17:00）まで。
     止まった端末は、モードの載っている書類 1 件を 15 分に 1 回だけ読み（PROBE_MS）、停止でなくなったら・太平洋時間の日付が変わって 6 分たったら（DAY_WAIT_MS。進行役は 5 分ごとに決め直す）ページを読み込み直す。
     1 台の上限（CAPS）も同じ入口で読む前に断る。自分で押した操作（投票・受け取り など。下の act）とその直後 15 秒（ACT_GRACE_MS ＝ 投票のあとの見張りの付け直し）は通す。
     PASS ＝ テレビが「進行役に選ばれたか」を知るための置き場（止めると、停止中に読み込み直した進行役が戻れない） */
  USAGE.STOP_AT = 45000; USAGE.PROBE_MS = 15 * 60000; USAGE.DAY_WAIT_MS = 6 * 60000; USAGE.ACT_GRACE_MS = 15000; USAGE.CAP_SLACK_MS = 5000; /* 上限の前に読み始めた操作は、途中で上限を超えても終わりまで通す（最後に通した読み取りから 5 秒） */ /* 停止中の案内（2026-12-12。仮の文。文面と見た目はオーナーが写真で決める）: {t} ＝ 枠が戻る時刻（太平洋時間 0 時を日本時間で。冬 17:00・夏 16:00。下の usageResetAt）。2 つに分けてあるのはテレビの待ち画面（小さい行＋大きい行）のため。スマホは 1 行につなぐ */ USAGE.TXT_STOP = ['本日の受付は', '{t} に再開します']; USAGE.TXT_CAP = '混み合っているため、休止中です'; /* 1 台の上限で断ったとき */ USAGE.PASS = { derbyTvs: 1, derbyDeciders: 1 };
  const LSQ = 'casa.derby.usage.q', LSD = 'casa.derby.usage.dev';
  let ptFmt = null;
  /* 太平洋時間の日付 'YYYY-MM-DD'（無料枠は太平洋時間の 0 時＝日本時間 17:00（夏は 16:00）にリセット） */
  function ptDay(ms) {
    try { ptFmt = ptFmt || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }); const s = ptFmt.format(new Date(ms)); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; } catch (e) { /* 下へ */ }
    return new Date(ms - 8 * 3600000).toISOString().slice(0, 10); // Intl が無い: 冬の時刻で
  }
  /* 推定（報告の式）: 推定 ＝ ⌈(r ＋ e ＋ この端末のまだ送っていない分) × 1.03⌉ ＋ 300。
     r ＝ 端末が数えて送った読み取り・e ＝ 決まりの中の読み取りの見込み・3% と 300 ＝ ほかの端末のまだ送っていない分（1 台 100 回まで）と数えられない読み取りの余り */
  function usageEstimate(d, pend) { d = d || {}; const base = (Number(d.r) || 0) + (Number(d.e) || 0) + (Number(pend) || 0); return Math.ceil(base * 1.03) + 300; }
  const usageModeOf = (est) => (est >= USAGE.STOP_AT ? 'stop' : est >= USAGE.MIN_AT ? 'min' : est >= USAGE.SAVE_AT ? 'save' : 'normal');
  const modeNorm = (v) => (v === 'save' || v === 'min' || v === 'stop' ? v : 'normal');
  /* 決まりの中の読み取りの見込み（1 回の頼みごと。v2/firestore.prod.rules の get/exists の数から）:
     進行役のテレビ（dec）: 書き込み 1（isDecider の derbyDeciders）・決める係だけが読める置き場の読み 1。スマホ: 書き込み 4（票のレース・1 票目・端末・印）。スタッフ: 書き込み 2（derbyStaff・derbyPins）・当たりと記録の読み 2。
     時刻合わせ（derbyClock）・この合計の書類（derbyUsage）の書き込みは 0 */
  function ruleEst(kind, coll, write) {
    if (coll === 'derbyClock' || (write && coll === USAGE.COL)) return 0;
    if (write) return kind === 'dec' ? 1 : kind === 'phone' ? 4 : kind === 'staff' ? 2 : 0;
    if (kind === 'dec') return USAGE.PUB[coll] ? 0 : 1;
    if (kind === 'staff') return coll === 'derbyPayouts' || coll === 'derbyLogs' ? 2 : 0;
    return 0;
  }
  // ---- 端末の中の置き場（localStorage。使えなければ null） ----
  const UQ = { mem: {}, devMem: null, noLs: false, writer: null, busy: false, failAt: 0, timer: null, now: () => Date.now() };
  /* 読む前に断る（2026-12-12）: 既存の E(503, …) と同じ形。code ＝ 'usage_stop'（停止）／'usage_cap'（1 台の上限） */
  /* 次に枠が戻る時刻（太平洋時間の日付が変わる時）を日本時間の 'HH:MM' で（計算で出す。夏時間も合う） */
  let resetMemo = null;
  function usageResetAt(ms) {
    const d0 = ptDay(ms); if (resetMemo && resetMemo.day === d0) return resetMemo.hm;
    let lo = ms, hi = ms + 26 * 3600000; while (hi - lo > 60000) { const mid = Math.floor((lo + hi) / 2); if (ptDay(mid) === d0) lo = mid; else hi = mid; }
    const x = new Date(Math.round(hi / 3600000) * 3600000 + 9 * 3600000), hm = String(x.getUTCHours()).padStart(2, '0') + ':' + String(x.getUTCMinutes()).padStart(2, '0');
    resetMemo = { day: d0, hm }; return hm;
  }
  function usageStopNote(ms) { const at = usageResetAt(ms), lines = USAGE.TXT_STOP.map((x) => String(x).replace('{t}', at)); return { text: lines.join(' '), lines, at }; }
  function usageErr(code, ms) { const msg = code === 'usage_stop' ? usageStopNote(ms == null ? UQ.now() : ms).text : USAGE.TXT_CAP, e = new Error(msg); e.status = 503; e.code = code; e.body = { error: code, message: msg }; return e; }
  const uLater = (fn) => { Promise.resolve().then(() => { try { fn(); } catch (e) { /* noop */ } }); };
  UQ.reload = () => { try { if (typeof location !== 'undefined' && location && typeof location.reload === 'function') location.reload(); } catch (e) { /* noop */ } }; // 停止が明けた: ページを読み込み直して元に戻る
  UQ.chans = []; UQ.cutTimer = null;
  function usageCutTimer() { // 停止に入った端末だけ: 1 分ごとに「確かめる時刻か」を見る（読むのは 15 分に 1 回の 1 件だけ。ch.check）
    if (UQ.cutTimer || typeof setInterval === 'undefined') return;
    UQ.cutTimer = setInterval(() => { UQ.chans.forEach((c) => { c.check().catch(() => {}); }); }, 60000);
    if (UQ.cutTimer && UQ.cutTimer.unref) UQ.cutTimer.unref();
  }
  function uls() { if (UQ.noLs) return null; try { return typeof localStorage !== 'undefined' && localStorage ? localStorage : null; } catch (e) { return null; } }
  function uget(k) { const ls = uls(); if (!ls) return undefined; let v; try { v = ls.getItem(k); } catch (e) { UQ.noLs = true; return undefined; } try { return JSON.parse(v || 'null'); } catch (e) { return null; } } // 読めない端末: 以後は覚えない
  function uput(k, v) { const ls = uls(); if (!ls) return false; try { ls.setItem(k, JSON.stringify(v)); return true; } catch (e) { UQ.noLs = true; return false; } } // 書けない（容量・プライベート）: 以後は覚えない
  function uq() { const x = uget(LSQ); return x === undefined || UQ.noLs ? UQ.mem : x && typeof x === 'object' ? x : {}; }
  function uqSave(q) { if (!uput(LSQ, q)) UQ.mem = q; }
  /* 端末のその日の読み取り（種類ごと）。覚えられない端末は null（＝上限で止めない） */
  function devN(kind, t) { const d = uget(LSD); if (d === undefined || UQ.noLs) return null; return d && d.day === ptDay(t) && d.by ? Number(d.by[kind]) || 0 : 0; }
  function uAdd(kind, r, e, t) {
    const day = ptDay(t), q = uq(), x = q[day] || (q[day] = { r: 0, e: 0, by: {}, since: t });
    x.r += r; x.e += e; if (r) x.by[kind] = (x.by[kind] || 0) + r; if (!x.since) x.since = t;
    Object.keys(q).forEach((d) => { if (d < ptDay(t - 2 * 86400000)) delete q[d]; }); // 2 日より前の送れなかった分は捨てる
    uqSave(q);
    if (r) { const d = uget(LSD); if (d !== undefined && !UQ.noLs) { const dd = d && d.day === day && d.by ? d : { day, by: {} }; dd.by[kind] = (dd.by[kind] || 0) + r; uput(LSD, dd); } }
    if (x.r >= USAGE.FLUSH_N) usageFlush(false).catch(() => {});
  }
  const uPending = (day) => { const x = uq()[day]; return x ? x.r + x.e : 0; };
  /* 合計の書類へ足す。100 回たまった・10 分たった（force: 今すぐ）ものを、日ごとに 1 回の書き込みで（1 回 5,000 まで。決まりの上限）。送れたら送った分だけ引く（送っている間に増えた分は残る） */
  async function usageFlush(force) {
    if (UQ.busy || !UQ.writer) return false;
    const t = UQ.now(); if (!force && UQ.failAt && t - UQ.failAt < 60000) return false;
    UQ.busy = true; let sent = false, timedOut = false;
    try {
      const q = uq(), today = ptDay(t);
      for (const day of Object.keys(q).sort()) {
        const x = q[day]; if (!x || !(x.r + x.e > 0)) { delete q[day]; continue; }
        if (!force && day === today && x.r < USAGE.FLUSH_N && t - (x.since || t) < USAGE.FLUSH_MS) continue;
        const r = Math.min(x.r, USAGE.MAX_INC), e = Math.min(x.e, USAGE.MAX_INC), by = {}; let left = r;
        Object.keys(x.by || {}).forEach((k) => { const n = Math.min(Number(x.by[k]) || 0, left); if (n > 0 && USAGE.KINDS.indexOf(k) >= 0) { by[k] = n; left -= n; } });
        /* 2026-11-27 点検: 返事が来ないだけ（時間切れ）の書き込みは、あとで届くことがある。送り直すと同じ分を二重に数える（推定が大きくなり、早く節約に入る）。
           → 時間切れのときは送った分を引く（少なめに数える側へ倒す）。ほかの失敗（断られた など）は今までどおり次に送り直す */
        try { await UQ.writer(day, { r, e, by }); } catch (e) { if (!(e && e.code === 'deadline-exceeded')) throw e; timedOut = true; }
        sent = true;
        const q2 = uq(), y = q2[day];
        if (y) { y.r = Math.max(0, y.r - r); y.e = Math.max(0, y.e - e); Object.keys(by).forEach((k) => { y.by[k] = Math.max(0, (y.by[k] || 0) - by[k]); if (!y.by[k]) delete y.by[k]; }); if (!(y.r + y.e > 0)) delete q2[day]; else y.since = t; }
        uqSave(q2);
      }
      UQ.failAt = timedOut ? t : 0; // 時間切れのあとは 1 分あける
    } catch (e) { UQ.failAt = t; } finally { UQ.busy = false; }
    return sent;
  }
  function usageTimer() {
    if (UQ.timer || typeof setInterval === 'undefined') return;
    UQ.timer = setInterval(() => { usageFlush(false).catch(() => {}); }, 60000);
    if (UQ.timer && UQ.timer.unref) UQ.timer.unref(); // node の試験: これだけで終わりを待たせない
    if (typeof document !== 'undefined' && document.addEventListener) {
      const hide = () => { usageFlush(true).catch(() => {}); };
      document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
      if (typeof addEventListener === 'function') addEventListener('pagehide', hide);
    }
  }
  /* 数える係（1 つの create・またはページの直の読み取り）: kindOf() ＝ いまの種類・exemptOf() ＝ 止めない端末か（進行役） */
  function usageChannel(kindOf, nowOf, exemptOf) {
    const st = { r: 0, e: 0, mode: 'normal', cbs: [], last: {}, est: null, day: null, user: 0, userAt: -1e15, okAt: -1e15, refN: 0, pay: 0, cut: false, stopDay: null, probeAt: 0, dayAt: 0, probing: false, src: null, jit: typeof window !== 'undefined' ? Math.floor(Math.random() * 60000) : 0 /* 読み込み直しを端末ごとに 1 分までずらす */ };
    const ch = {
      read(n, coll) { n = Number(n) || 0; if (n <= 0) return; st.r += n; uAdd(kindOf(), n, 0, nowOf()); },
      req(coll, write) { const n = ruleEst(kindOf(), coll, write); if (n > 0) { st.e += n; uAdd(kindOf(), 0, n, nowOf()); } },
      see(v, src) { const m = modeNorm(v); if (m === 'stop' && src) st.src = String(src); /* src: モードの載っていた書類（停止中の確かめで読む 1 件） */ if (m === st.mode) return; const was = st.mode; st.mode = m; if (m === 'stop') ch.cut(); else if (was === 'stop') { st.cut = false; mirror(m); } st.cbs.slice().forEach((cb) => { try { cb(ch.view); } catch (e) { /* noop */ } }); },
      st,
    };
    const capOf = (k) => USAGE.CAPS[k] || 0;
    /* ---- 停止・読む前に断る（2026-12-12） ---- */
    ch.subs = []; ch.raw = null; ch.hold = null; ch.open = false; ch.slave = false;
    // 止めない端末: 進行役・予備（exempt）／管理画面／進行役かどうかがまだ分からないテレビ（hold）／テレビの切り替え（open）
    const free = () => { if (ch.open || exemptOf() || kindOf() === 'admin') return true; try { return !!(ch.hold && ch.hold()); } catch (e) { return false; } };
    const mirror = (m) => { if (ch.slave) return; Object.keys(countedCh).forEach((k) => { const c = countedCh[k]; if (c !== ch && !c.open) c.see(m, st.src); }); }; // ページが直に読む所（countedDb）にも同じ停止を伝える
    /* 入口（wrapDb の get・問い合わせの get・onSnapshot・取引の get）が読む前に聞く: 断るなら失敗の形・通すなら null */
    ch.gate = (coll) => {
      if (free()) return null;
      const k = kindOf(); if (k === 'tv' && USAGE.PASS[coll]) return null;
      if (st.mode === 'stop') { if (st.pay > 0) return null; /* スタッフの受け渡し（下の act の pay） */ st.refN++; return usageErr('usage_stop', nowOf()); }
      const t = nowOf();
      if (overOf(k)) { if (st.user > 0 || t - st.userAt < USAGE.ACT_GRACE_MS || t - st.okAt < USAGE.CAP_SLACK_MS) return null; st.refN++; return usageErr('usage_cap', t); }
      st.okAt = t; return null;
    };
    /* 書き込みの入口: 停止のときだけ断る（投票など。決まりの中の読み取りも使わない）。読み取りの合計への足し込み（derbyUsage）は通す。1 台の上限では書き込みは止めない */
    ch.gateW = (coll) => {
      if (st.mode !== 'stop' || coll === USAGE.COL || free()) return null;
      if (kindOf() === 'tv' && USAGE.PASS[coll]) return null;
      if (st.pay > 0) return null; // スタッフの受け渡し（「渡した」を付ける）
      st.refN++; return usageErr('usage_stop', nowOf());
    };
    /* 読むだけの操作（状態・自分の票 など）: 途中の読み取りが 1 つでも断られたら、その操作は usage_stop / usage_cap で失敗にする
       （中で失敗を飲み込んで「票が見つかりません」などの別の答えにしない ＝ スマホが覚えている票を消さない） */
    ch.guard = (fn) => {
      const n0 = st.refN, bad = () => st.refN !== n0 && !free(), why = () => usageErr(st.mode === 'stop' ? 'usage_stop' : 'usage_cap', nowOf());
      let p; try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
      return p.then((v) => { if (bad()) throw why(); return v; }, (e) => { if (bad() && !(e && (e.code === 'usage_stop' || e.code === 'usage_cap'))) throw why(); throw e; });
    };
    /* 自分で押した操作（投票・受け取り など）: 停止のときは始める前に断る。1 台の上限では止めない（動いている間と直後 15 秒は入口を通す） */
    /* pay（2026-12-12 オーナー決定）: スタッフの受け渡し（ログイン・当たり一覧を読む・「渡した」を付ける）は停止中も通す。スタッフが自分で開いた・押した操作の間だけ（直後の余りは付けない） */
    ch.act = (fn, pay) => {
      const payOk = !!pay && kindOf() === 'staff';
      if (!free() && st.mode === 'stop' && !payOk) return Promise.reject(usageErr('usage_stop', nowOf()));
      st.user++; if (payOk) st.pay++; let p; try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
      const done = () => { st.user--; if (payOk) st.pay--; st.userAt = nowOf(); };
      return p.then((v) => { done(); return v; }, (e) => { done(); throw e; });
    };
    /* 付けた見張りを覚える（停止に入ったら外すため）。返す関数 ＝ 今までどおりの「見張りをやめる」 */
    ch.track = (un, ecb, coll) => { const rec = { un, ecb, coll, off: false }; ch.subs.push(rec); return () => { if (rec.off) return undefined; rec.off = true; const i = ch.subs.indexOf(rec); if (i >= 0) ch.subs.splice(i, 1); return un(); }; };
    /* 停止に入った: この端末の見張りを全部外す（失敗の知らせ usage_stop を 1 回ずつ渡す ＝ Firestore が見張りを切ったときと同じ形）。止めない端末は何もしない */
    ch.cut = () => {
      if (st.mode !== 'stop' || free()) return false;
      if (!st.cut) { st.cut = true; st.stopDay = ptDay(nowOf()); st.probeAt = nowOf(); st.dayAt = 0; if (!ch.slave) { if (UQ.chans.indexOf(ch) < 0) UQ.chans.push(ch); usageCutTimer(); mirror('stop'); } }
      const tvK = kindOf() === 'tv', keep = [];
      ch.subs.splice(0).forEach((rec) => { if (tvK && USAGE.PASS[rec.coll]) { keep.push(rec); return; } rec.off = true; try { rec.un(); } catch (e) { /* noop */ } if (typeof rec.ecb === 'function') uLater(() => rec.ecb(usageErr('usage_stop', nowOf()))); });
      keep.forEach((rec) => ch.subs.push(rec));
      return true;
    };
    ch.settle = () => ch.cut(); // 止めない端末でなくなった（進行役でないと分かった・進行役を外された）: 停止中なら見張りを外す
    const probe = async () => { // モードの載っている書類 1 件だけ（入口を通さずに読む。数には入れる）
      if (!ch.raw || !st.src) return 'stop';
      const coll = st.src.split('/')[0]; ch.req(coll, false);
      let tm = null; const sn = await Promise.race([ch.raw.doc(st.src).get(), new Promise((res, rej) => { tm = setTimeout(() => rej(new Error('timeout')), 15000); if (tm && tm.unref) tm.unref(); })]).finally(() => clearTimeout(tm));
      if (!cacheSnap(sn)) ch.read(1, coll);
      const d = sn && sn.exists ? sn.data() || {} : {};
      return modeNorm(d.um !== undefined ? d.um : d._um);
    };
    const back = () => { st.cut = false; st.dayAt = 0; st.mode = 'normal'; mirror('normal'); st.cbs.slice().forEach((cb) => { try { cb(ch.view); } catch (e) { /* noop */ } }); UQ.reload(); };
    /* 停止中の確かめ（1 分ごとに呼ばれる。読むのは 15 分に 1 回の 1 件だけ）: 停止でなくなった・太平洋時間の日付が変わって 6 分たった → ページを読み込み直す */
    ch.check = async () => {
      if (!st.cut || ch.slave || st.probing) return false;
      if (free()) return false;
      const t = nowOf();
      if (ptDay(t) !== st.stopDay) { if (!st.dayAt) st.dayAt = t; if (t - st.dayAt >= USAGE.DAY_WAIT_MS + st.jit) { back(); return true; } return false; }
      if (t - st.probeAt < USAGE.PROBE_MS) return false;
      st.probeAt = t; st.probing = true;
      try { if ((await probe()) !== 'stop') { back(); return true; } } catch (e) { /* 次の回で */ } finally { st.probing = false; }
      return false;
    };
    const overOf = (k) => { if (exemptOf()) return false; const c = capOf(k), n = c ? devN(k, nowOf()) : null; return n != null && n >= c; };
    ch.view = {
      get mode() { return st.mode; }, get kind() { return kindOf(); }, get exempt() { return !!exemptOf(); },
      get n() { return devN(kindOf(), nowOf()); }, get cap() { return capOf(kindOf()) || null; }, get over() { return overOf(kindOf()); },
      get counted() { return { r: st.r, e: st.e }; }, get est() { return st.est; },
      /* 定期の読み直しをしてよいか（key ごとに前回からの間隔を見る）: 進行役 ＝ いつもの間隔／上限を超えた・最低限 ＝ しない／節約 ＝ 間隔 × 4 */
      tick(key, baseMs) {
        const t = nowOf(), ex = !!exemptOf();
        if (!ex && (st.mode === 'min' || st.mode === 'stop' || overOf(kindOf()))) return false;
        const f = !ex && st.mode === 'save' ? USAGE.SLOW : 1, l = st.last[key];
        if (l != null && t - l < (Number(baseMs) || 0) * f) return false;
        st.last[key] = t; return true;
      },
      // 観戦してよいか: ふつうのときだけ・この端末の観戦の上限（とこの端末の種類の上限）の前
      watchOk() { if (st.mode !== 'normal') return false; const w = devN('watch', nowOf()); if (w != null && w >= USAGE.CAPS.watch) return false; return !overOf(kindOf()); },
      on(cb) { if (typeof cb !== 'function') return () => {}; st.cbs.push(cb); return () => { const i = st.cbs.indexOf(cb); if (i >= 0) st.cbs.splice(i, 1); }; },
      flush: (force) => usageFlush(force !== false),
      get stopped() { return st.cut; },
      /* 停止中の案内（2026-12-12）: 停止のときだけ { text, lines, at }（文面は USAGE.TXT_STOP の 1 か所・at ＝ 再開の時刻）。画面はこれを見て、既にある表示の型に出す。管理画面には出さない */
      get stopNote() { return st.mode === 'stop' && kindOf() !== 'admin' && !ch.open ? usageStopNote(nowOf()) : null; }, check: () => ch.check(), // 停止（2026-12-12）: 見張りを外して休んでいるか・停止中の確かめを今すぐ（試験用。ふだんは 1 分ごとのタイマー）
    };
    return ch;
  }

  /* 読み取りの数え方（2026-11-25 ②）: m（usageChannel）を渡した wrapDb の読み書きは、ここで全部数える（画面ごとには数えない）。m が無ければ今までどおり */
  const collOf = (r) => { try { return String((r && r.path) || '').split('/')[0] || ''; } catch (e) { return ''; } };
  const cacheSnap = (s) => !!(s && s.metadata && s.metadata.fromCache);
  const metaOpt = (a) => !!(a && typeof a === 'object' && typeof a !== 'function');
  function wrapDocSnap(sn, m) {
    if (!sn) return sn;
    return { id: sn.id, exists: sn.exists, metadata: sn.metadata || null, get ref() { return wrapRef(sn.ref, m); }, data: () => decodeFS(sn.data()), get: (f) => decodeFS(sn.get(f)), _derbyRaw: sn }; // metadata: 手元の写しか（fromCache。2026-10-29 電波の悪い店）
  }
  function wrapQuerySnap(q, m) { const docs = q.docs.map((d) => wrapDocSnap(d, m)); return { docs, size: q.size, empty: q.empty, metadata: q.metadata || null, forEach: (fn) => docs.forEach(fn), _derbyRaw: q }; }
  /* onSnapshot(cb, ecb) と onSnapshot({ includeMetadataChanges: true }, cb, ecb) の両方（2026-10-29: つながっているかの見張りに使う） */
  const snapArgs = (a, b, c, wrap) => (metaOpt(a) ? [a, (x) => b(wrap(x)), c] : [(x) => a(wrap(x)), b]);
  /* 見張りの数え方: サーバーから届いた写しだけ。1 件の見張りは届くたびに 1。問い合わせの見張りは最初が件数（0 件でも 1）・あとは変わった件数（docChanges。無ければ中身を比べる）。
     includeMetadataChanges の見張りは数えない（同じ問い合わせをもう 1 本見張って「つながっているか」を見るだけ＝本物は 1 本ぶんしか数えない） */
  function docCounter(m, coll, a) { if (!m) return () => {}; m.req(coll, false); if (metaOpt(a)) return () => {}; return (x) => { if (!cacheSnap(x)) m.read(1, coll); }; }
  function queryCounter(m, coll, a) {
    if (!m) return () => {}; m.req(coll, false); if (metaOpt(a)) return () => {};
    let first = true, seen = null;
    const sig = (x) => { const o = {}; (x.docs || []).forEach((d) => { let v = ''; try { v = JSON.stringify(d.data()); } catch (e) { v = String(Math.random()); } o[d.id] = v; }); return o; };
    return (x) => {
      if (cacheSnap(x)) return;
      const dc = typeof x.docChanges === 'function';
      if (first) { first = false; m.read(Math.max(1, Number(x.size != null ? x.size : (x.docs || []).length) || 0), coll); if (!dc) seen = sig(x); return; }
      let n = 0;
      if (dc) { try { n = x.docChanges().filter((d) => d.type !== 'removed').length; } catch (e) { n = 0; } }
      else { const now2 = sig(x); Object.keys(now2).forEach((id) => { if (seen[id] !== now2[id]) n++; }); seen = now2; }
      if (n > 0) m.read(n, coll);
    };
  }
  function wrapRef(r, m) {
    if (!r || r._derbyRaw) return r;
    const coll = collOf(r);
    return {
      id: r.id, path: r.path, _derbyRaw: r,
      collection: (c) => wrapColl(r.collection(c), m),
      get: (o) => { if (m && m.gate && !(o && o.source === 'cache')) { const g = m.gate(coll); if (g) return Promise.reject(g); } /* 読む前に断る（2026-12-12） */ if (m) m.req(coll, false); return r.get(o).then((sn) => { if (m && !(o && o.source === 'cache') && !cacheSnap(sn)) m.read(1, coll); return wrapDocSnap(sn, m); }); },
      set: (d, o) => { if (m && m.gateW) { const g = m.gateW(coll); if (g) return Promise.reject(g); } if (m) m.req(coll, true); return o === undefined ? r.set(encodeFS(d, false)) : r.set(encodeFS(d, false), o); },
      update: (p) => { if (m && m.gateW) { const g = m.gateW(coll); if (g) return Promise.reject(g); } if (m) m.req(coll, true); return r.update(encodePatch(p)); },
      delete: () => { if (m && m.gateW) { const g = m.gateW(coll); if (g) return Promise.reject(g); } if (m) m.req(coll, true); return r.delete(); },
      onSnapshot: (a, b, c) => { const ecb = metaOpt(a) ? c : b, g = m && m.gate ? m.gate(coll) : null; if (g) { if (typeof ecb === 'function') uLater(() => ecb(g)); return () => {}; } /* 読む前に断る（2026-12-12）: 見張りを付けずに失敗を知らせる */ const cnt = docCounter(m, coll, a), un = r.onSnapshot(...snapArgs(a, b, c, (x) => { cnt(x); return wrapDocSnap(x, m); })); return m && m.track ? m.track(un, ecb, coll) : un; },
    };
  }
  function wrapQuery(q, m, coll) {
    return {
      _derbyRaw: q,
      where: (a, b, c) => wrapQuery(q.where(a, b, c), m, coll),
      orderBy: (a, b) => wrapQuery(b === undefined ? q.orderBy(a) : q.orderBy(a, b), m, coll),
      limit: (n) => wrapQuery(q.limit(n), m, coll),
      get: (o) => { if (m && m.gate && !(o && o.source === 'cache')) { const g = m.gate(coll); if (g) return Promise.reject(g); } /* 読む前に断る（2026-12-12） */ if (m) m.req(coll, false); return q.get(o).then((x) => { if (m && !(o && o.source === 'cache') && !cacheSnap(x)) m.read(Math.max(1, Number(x.size != null ? x.size : (x.docs || []).length) || 0), coll); return wrapQuerySnap(x, m); }); },
      onSnapshot: (a, b, c) => { const ecb = metaOpt(a) ? c : b, g = m && m.gate ? m.gate(coll) : null; if (g) { if (typeof ecb === 'function') uLater(() => ecb(g)); return () => {}; } /* 読む前に断る（2026-12-12） */ const cnt = queryCounter(m, coll, a), un = q.onSnapshot(...snapArgs(a, b, c, (x) => { cnt(x); return wrapQuerySnap(x, m); })); return m && m.track ? m.track(un, ecb, coll) : un; },
    };
  }
  function wrapColl(c, m) {
    return Object.assign(wrapQuery(c, m, c.id), { id: c.id, path: c.path, doc: (id) => wrapRef(id === undefined ? c.doc() : c.doc(id), m), add: (d) => { if (m && m.gateW) { const g = m.gateW(c.id); if (g) return Promise.reject(g); } if (m) m.req(c.id, true); return c.add(encodeFS(d, false)).then((r) => wrapRef(r, m)); } });
  }
  function wrapDb(db, m) {
    if (!db || db._derbyRaw) return db;
    if (m && 'raw' in m && !m.raw) m.raw = db; // 停止中の確かめ（1 件）を読む元
    const out = {
      _derbyRaw: db,
      collection: (c) => wrapColl(db.collection(c), m),
      doc: (p) => wrapRef(db.doc(p), m),
      runTransaction: (fn) => db.runTransaction((tx) => {
        let wc = null; // この回の書き込み（取引のまとめた書き込み 1 回 ＝ 頼み 1 回）
        const note = (ref) => { const cl = collOf(rawOf(ref)); if (m && m.gateW) { const g = m.gateW(cl); if (g) throw g; } /* 停止（2026-12-12）: 書く前に断る */ if (wc == null) wc = cl; };
        const w = {
          get: (ref) => { const coll = collOf(rawOf(ref)); if (m && m.gate) { const g = m.gate(coll); if (g) return Promise.reject(g); } /* 読む前に断る（2026-12-12） */ if (m) m.req(coll, false); return tx.get(rawOf(ref)).then((sn) => { if (m) m.read(1, coll); return wrapDocSnap(sn, m); }); },
          set: (ref, d, o) => { note(ref); if (o === undefined) tx.set(rawOf(ref), encodeFS(d, false)); else tx.set(rawOf(ref), encodeFS(d, false), o); return w; },
          update: (ref, p) => { note(ref); tx.update(rawOf(ref), encodePatch(p)); return w; },
          delete: (ref) => { note(ref); tx.delete(rawOf(ref)); return w; },
        };
        return Promise.resolve(fn(w)).then((v) => { if (m && wc != null) m.req(wc, true); return v; });
      }),
      batch: () => {
        const b = db.batch(); let wc = null;
        const note = (ref) => { if (wc == null) wc = collOf(rawOf(ref)); };
        const w = {
          set: (ref, d, o) => { note(ref); if (o === undefined) b.set(rawOf(ref), encodeFS(d, false)); else b.set(rawOf(ref), encodeFS(d, false), o); return w; },
          update: (ref, p) => { note(ref); b.update(rawOf(ref), encodePatch(p)); return w; },
          delete: (ref) => { note(ref); b.delete(rawOf(ref)); return w; },
          commit: () => { if (m && m.gateW && wc != null) { const g = m.gateW(wc); if (g) return Promise.reject(g); } if (m && wc != null) m.req(wc, true); return b.commit(); },
        };
        return w;
      },
    };
    if (db.enablePersistence) out.enablePersistence = (...a) => db.enablePersistence(...a);
    return out;
  }
  /* ページが Firebase を直に使う所（v2/bet-boat.js・v2/boat-watch.js・v2/tvswitch.js）も、これを通して同じ数え方で数える（kind: その端末の種類） */
  const countedCh = {};
  function countedDb(raw, kind) { const k = USAGE.KINDS.indexOf(kind) >= 0 ? kind : 'tv'; let ch = countedCh[k]; if (!ch) { ch = countedCh[k] = usageChannel(() => k, () => UQ.now(), () => false); ch.slave = true; /* 停止はページの本体（create）から伝わる。確かめ・読み込み直しも本体がする */ ch.open = k === 'tv'; /* テレビの切り替え（v2/tvswitch.js）は止めない ＝ 停止中もテレビを casa SLOT などへ切り替えられる */ } return wrapDb(raw && raw._derbyRaw ? raw._derbyRaw : raw, ch); }

  /* ---------- ブラウザ: SDK を読み込んでつなぐ（casa SLOT の js/cloud.js と同じやり方） ---------- */
  let connectP = null;
  /* スクリプトの読み込み（2026-10-28 速さの見直し）: 同じ URL は 1 回だけ（v2/client.js と同じ置き場所 window.__derbyScripts を使う）。
     async=false: いくつ同時に読んでも、入れた順に実行される（並べて読む＝順番待ちしない）。
     待つのは ms（既定 20 秒）まで。待ちきれなくても、読み込み中の要素は消さない（あとで届いて 2 回実行されると Firebase が壊れるため）。読めなかった（onerror）ときだけ忘れて、次に読み直せる */
  function loadScript(src, ms) {
    const M = window.__derbyScripts || (window.__derbyScripts = {});
    let p = M[src];
    if (!p) {
      p = M[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.async = false; s.onload = res; s.onerror = () => { delete M[src]; try { s.remove(); } catch (e) { /* noop */ } rej(new Error('load ' + src)); }; document.head.appendChild(s); });
      p.catch(() => {});
    }
    return Promise.race([p, new Promise((res, rej) => setTimeout(() => rej(new Error('timeout ' + src)), ms || 20000))]);
  }
  /* App Check の下準備（2026-10-27。まだ「強制」はしない＝v2/FIREBASE_SETUP.md の「App Check」）:
     window.DERBY_APPCHECK_KEY（v2/config.prod.js。いまは null）があるときだけ、同じ版の compat の SDK（firebase-app-check-compat.js）を読み、
     reCAPTCHA v3（window.DERBY_APPCHECK_PROVIDER が 'enterprise' なら reCAPTCHA Enterprise）で有効にする。
     鍵が無ければ何もしない。読めない・失敗した・3 秒かかったときは、そのまま続ける（画面を止めない。強制していないので Firestore はふつうに使える） */
  function appCheck(app) {
    const key = typeof window !== 'undefined' ? window.DERBY_APPCHECK_KEY : null;
    if (!key || typeof key !== 'string') return Promise.resolve(false);
    const go = (async () => {
      if (!(firebase.appCheck)) await loadScript(SDK + 'firebase-app-check-compat.js');
      const AC = firebase.appCheck, prov = window.DERBY_APPCHECK_PROVIDER === 'enterprise' ? new AC.ReCaptchaEnterpriseProvider(key) : new AC.ReCaptchaV3Provider(key);
      const ac = typeof app.appCheck === 'function' ? app.appCheck() : AC(app);
      ac.activate(prov, true); // true: 鍵の自動更新
      return true;
    })().catch(() => false);
    return Promise.race([go, new Promise((res) => setTimeout(() => res(false), 3000))]);
  }
  const SDK_FILES = ['firebase-app-compat.js', 'firebase-auth-compat.js', 'firebase-firestore-compat.js'];
  /* o.role === 'phone'（お客さんのスマホ。2026-10-28 速さの見直し）:
     - App Check（reCAPTCHA Enterprise。350KB ほど）を開くときに読まない。強制していないので、トークンなしでも読み書きできる。
       env.fb.appCheck() を呼んだとき（client.js: 画面に初めてさわったとき・投票を送るとき）に 1 回だけ有効にする
     - スマホのブラウザでは、Firebase のログインが最初に Google の別窓（apis.google.com の gapi と /__/auth/iframe）を読み終わるまで待つ（ポップアップ・転送ログインの準備）。
       スマホは匿名ログインだけでポップアップも転送も使わないので、その準備だけを止める（使うときに読む元の動きは残る） */
  function connect(config, o) {
    if (connectP) return connectP;
    const phone = !!(o && o.role === 'phone');
    connectP = (async () => {
      /* global firebase */
      const need = SDK_FILES.filter((f, i) => !(typeof firebase !== 'undefined' && (i === 0 || (i === 1 ? firebase.auth : firebase.firestore))));
      await Promise.all(need.map((f) => loadScript(SDK + f))); // 3 つを同時に読む（実行は app → auth → firestore の順）
      const app = firebase.apps.find((a) => a.name === 'derby') || firebase.initializeApp(config.firebase, 'derby'); // casa SLOT と同じページに入っても混ざらないよう名前つき
      let acP = null; const ac = () => acP || (acP = appCheck(app));
      if (!phone) await ac(); // App Check の下準備（2026-10-27。鍵があるときだけ・失敗しても止めない）。スマホはあとで（上）
      const db = app.firestore();
      const auth = app.auth();
      if (phone) { try { const rr = auth._delegate && auth._delegate._popupRedirectResolver; if (rr && rr._shouldInitProactively) Object.defineProperty(rr, '_shouldInitProactively', { value: false, configurable: true }); } catch (e) { /* noop: 版が変わって見つからなければ今までどおり */ } }
      const newApp = (name) => firebase.initializeApp(config.firebase, name); /* テレビ用アカウントを作るときの 2 つ目の app（マスターのログインを入れ替えない） */
      return { fb: { db, auth, FieldValue: firebase.firestore.FieldValue, Timestamp: firebase.firestore.Timestamp, newApp, appCheck: ac }, config };
    })().catch((e) => { connectP = null; throw e; });
    return connectP;
  }

  function create(opts, env) {
    opts = opts || {};
    const role = opts.role || 'tv', store = opts.store || null;
    /* 見るだけ（role 'watch'。2026-10-29 オーナー「投票終わった端末のみレースを観測できるように」。スマホの投票ページの「レースを見る」＝ index.html?store=…&watch=1）:
       テレビと同じ画面を出すが、読むだけ（何も書かない）。ログインは投票ページの匿名ログインをそのまま使う（新しくログインしない＝無ければ見られない）。
       名乗らない（derbyTvs）・進行役にならない・時刻合わせも書かない（opts.clock: 投票ページの時計。無ければページの返事の Date）・手元の写し（tvsnap）も持たない。
       いまの状態は投票ページと同じ derbyLive/<店> の 1 件、結果（seed）はテレビと同じく derbyResults（ゲートが開く 2 秒前から読める）、参加人数は derbyCounts/live を 20 秒に 1 回まで */
    const WATCH = role === 'watch', VIEW = WATCH ? 'tv' : role; // VIEW: 中身（Core.stateFor・publicRace）にはテレビとして渡す（結果・確定演出・人気の組み合わせ。読めたものだけ）
    const { fb, Engine, Outcome, Core } = env, cfg = env.config || {};
    const { auth, FieldValue, Timestamp } = fb;
    /* 読み取りの枠（2026-11-25 ②③）: この端末の数える係。種類 ＝ スマホ phone・観戦 watch・スタッフ staff・管理 admin・テレビ tv（見回りが動いている進行役・予備は dec ＝ 止めない）。
       合計の書類への足し込み（書き込み）と進行役の合計の読み取りは、ブラウザ（と opts.usage: true の試験）だけ。node の今までの試験では数えるだけで書かない */
    const USAGE_ON = opts.usage != null ? !!opts.usage : typeof window !== 'undefined';
    const decRun = () => { try { return !!(decider.running || decider.leader); } catch (e) { return false; } }; // 見回りが動いている（進行役・予備）か鍵を持っている。decider はこの下で作る（作る前に呼ばれても落ちない）
    const meter = usageChannel(() => (role === 'tv' ? (decRun() ? 'dec' : 'tv') : role === 'phone' ? 'phone' : WATCH ? 'watch' : role === 'staff' ? 'staff' : role === 'admin' ? 'admin' : 'tv'), () => now(), decRun);
    meter.hold = () => { try { return !!(pair.on && !pair.known); } catch (e) { return false; } }; // 名乗ったテレビ: 進行役に選ばれているかが届くまでは止めない（停止中に読み込み直した進行役が、見張りを外されて戻れなくなるのを防ぐ。2026-12-12）
    const db = wrapDb(fb.db, meter); /* 入れ子の配列を自動で包む・戻す（上の encodeFS / decodeFS）。読み取りを数える（上の usageChannel） */
    const E = Core.err;
    let offset = 0, synced = false;
    const local = env.now || (() => Date.now());
    const now = () => local() + offset;
    const Ts = (ms) => Timestamp.fromMillis(Math.round(ms));
    const doc = (c, id) => db.collection(c).doc(id);
    const data = (snap) => (snap && snap.exists ? Object.assign({ _id: snap.id }, snap.data()) : null);

    /* ---------- ログイン ---------- */
    let readyP = null, mode = 'anon', clockP = null;
    /* LINE ログイン（2026-11-26 オーナー決定「スマホは LINE ログイン必須」。v2/line-login.js）: お客さんのスマホ（phone）と観戦（watch）だけ。
       v2/config.prod.js の DERBY_LINE が未設定（null）なら LINE は null ＝ 今までどおり匿名ログイン。env.line で差し替えられる（試験） */
    const LINE = role === 'phone' || WATCH ? (env.line !== undefined ? env.line : (typeof self !== 'undefined' && self.DerbyLine && self.DerbyLine.enabled && self.DerbyLine.enabled() ? self.DerbyLine : null)) : null;
    const lineUid = (u) => !!u && typeof u.uid === 'string' && /^LU[0-9a-f]{32}$/.test(u.uid); // 2026-12-05: LINE の番号の形だけ（L で始まる別の番号を LINE と見なさない）
    /* 前のログイン（端末に保存）が戻るのを待ってから、L のログインでなければ LINE でログイン（いまの匿名ログインは BPT の引き継ぎに渡す） */
    async function lineSignIn() {
      if (!lineUid(auth.currentUser)) await authSettled(true);
      if (lineUid(auth.currentUser)) return;
      const cur = auth.currentUser;
      const r = await LINE.signIn({ auth, anon: cur && cur.isAnonymous ? cur : null });
      if (r && r.code && auth.currentUser) memberMemo = { uid: auth.currentUser.uid, m: { code: r.code, name: r.name || '' } };
    }
    let memberMemo = null;
    /* 匿名ログイン（2026-10-28）: LINE・Instagram などのアプリの中のブラウザで保存領域（IndexedDB・localStorage）が使えないと失敗することがある。
       そのときは「このページの間だけ覚える」（none）に切り替えてもう一度（SDK も中で LOCAL → SESSION → メモリーの順に試すが、念のため）。
       通信の失敗はそのまま投げる（呼ぶ側が自動でやり直す） */
    async function signInAnon() {
      try { return await auth.signInAnonymously(); } catch (e) {
        const c = String((e && e.code) || '');
        if (/network|timeout|too-many/.test(c) || typeof auth.setPersistence !== 'function') throw e;
        try { await auth.setPersistence('none'); } catch (e2) { /* noop */ }
        return auth.signInAnonymously();
      }
    }
    /* まとめた書き込みの大きさ（2026-10-19）: 進行役のテレビ（匿名ログイン＋derbyDeciders）は、ルールが 1 件ごとに derbyDeciders を 1 回読むので、
       1 回のまとめた書き込み（20 件まで読める）を 15 件以下に分ける。マスター・テレビ用アカウントはメールで決まる（読まない）ので今までどおり大きく */
    const cap = (big, small) => (mode === 'tv' || mode === 'master' ? big : small);
    /* 電波の悪い店のテレビ（2026-10-29 渋谷）: 起動・読み込み直しで画面を止めない。
       - 前のログイン（端末に保存）が戻るのを待ってから決める（最大 8 秒）。以前は戻る前に currentUser を見て、テレビ用アカウントは毎回ログインし直していた（通信が要る＝圏外だと起動できない）
       - 時刻合わせ（書いて読み戻す 3 往復）は 8 秒まで待って先へ進む（残りは裏で続ける）。以前は通信が切れていると書き込みの返事が来ず、テレビの画面が最初の状態を出せなかった。
         進行役（決める係）は今までどおり時刻合わせが終わってから見回りを始める（startDecider の中で待つ） */
    const TV_BOOT_WAIT_MS = opts.bootWaitMs || 8000;
    function authSettled(any) {
      if ((role !== 'tv' && !WATCH && !any) || typeof auth.onAuthStateChanged !== 'function') return Promise.resolve();
      return new Promise((res) => { let un = null, done = false; const fin = () => { if (done) return; done = true; clearTimeout(h); try { if (un) un(); } catch (e) { /* noop */ } res(); }; const h = setTimeout(fin, TV_BOOT_WAIT_MS); try { un = auth.onAuthStateChanged(() => { if (un) fin(); else setTimeout(fin, 0); }); } catch (e) { fin(); } });
    }
    async function ready() {
      if (WATCH) return readyWatch();
      if (!readyP) readyP = (async () => {
        if (LINE) { await lineSignIn(); mode = 'anon'; } // スマホ: LINE でログイン（2026-11-26）
        else if (!auth.currentUser) await authSettled(role === 'admin'); // 管理画面（2026-12-05）: 前のログイン（マスター）が戻るのを待つ（待たないと匿名で上書きしていた＝毎回パスワードが要った）
        if (LINE) { /* 上でログイン済み */ }
        else if (!auth.currentUser) {
          const tvPass = role === 'tv' && cfg.tvEmail ? (opts.tvPassword || readTvPass()) : null;
          if (tvPass) { try { await auth.signInWithEmailAndPassword(cfg.tvEmail, tvPass); mode = 'tv'; } catch (e) { await signInAnon(); } }
          else await signInAnon();
        } else mode = auth.currentUser.email && auth.currentUser.email === cfg.tvEmail ? 'tv' : auth.currentUser.email ? 'master' : 'anon';
        try { await auth.currentUser.getIdToken(); } catch (e) { /* noop */ }
        /* 2026-11-21 深夜（M2 オーナー決定）: 新しい決まりではテレビ用のメールアカウントに特別な権限が無い（許可したテレビだけが進行役・予備）。
           テレビ用アカウントで裏の設定が読めない（＝新しい決まり）と分かったら、匿名ログインに切り替えて名乗る（管理画面に出る→「許可する」→「進行役にする」か「予備にする」で動く）。
           今の本番の決まりでは読めるので今までどおり。読めない理由が電波（unavailable など）のときは切り替えない */
        if (mode === 'tv' && role === 'tv') {
          let denied = false; try { await doc(COL.config, 'secret').get(); } catch (e) { denied = !!(e && e.code === 'permission-denied'); }
          if (denied) { try { await auth.signOut(); } catch (e) { /* noop */ } await signInAnon(); mode = 'anon'; logD && logD([now(), 'tv account not approved → anon']); }
        }
        /* 時刻合わせ: スマホは待たない（2026-10-28。書いて読み戻す 2 往復ぶん画面が遅れていた）。合うまでは端末の時計。投票は合ってから（vote の clockP） */
        watchUser(); usageReady();
        clockP = syncClock(role === 'tv' ? 3 : 1).catch(() => {});
        if (role === 'tv') await Promise.race([clockP, new Promise((res) => setTimeout(res, TV_BOOT_WAIT_MS))]); // テレビ: 8 秒まで（上の説明）
        else if (role !== 'phone') await clockP;
        if (mode === 'tv' && opts.decider !== false) startDecider();
        else if (mode === 'anon' && role === 'tv') startPair(); // 進行役のテレビ（管理画面の 1 タップ）: パスワードのないテレビは名乗って、選ばれたら決める係になる
      })().catch((e) => { readyP = null; throw e; });
      return readyP;
    }
    /* 見るだけ（WATCH）: 前のログイン（投票ページの匿名ログイン）が戻るのを待つだけ。無ければ「投票した方だけ」（新しい匿名ログインは作らない）。時刻は書かずに合わせる */
    function readyWatch() {
      if (!readyP) readyP = (async () => {
        if (!auth.currentUser) await authSettled();
        if (LINE && !lineUid(auth.currentUser)) await lineSignIn(); // 観戦も LINE でログイン（2026-11-26）
        if (!auth.currentUser) throw E(401, 'no_login', '投票した方だけ見られます');
        mode = 'anon'; usageReady();
        clockP = syncClock().catch(() => {});
        await Promise.race([clockP, new Promise((res) => setTimeout(res, 3000))]);
      })().catch((e) => { readyP = null; throw e; });
      return readyP;
    }
    /* 読み取りの枠（2026-11-25 ②）: ログインできたら、たまった数を合計の書類 derbyUsage/<太平洋時間の日付> に足す係になる（ページで最後にログインした物。書き込みは 1 回 5,000 まで・項目は r・e・by・at だけ＝決まりの下書き usage-draft） */
    function usageReady() {
      if (!USAGE_ON) return;
      UQ.now = () => now();
      UQ.writer = (day, x) => { const by = {}; Object.keys(x.by || {}).forEach((k) => { by[k] = FieldValue.increment(x.by[k]); }); return withTimeout(db.collection(USAGE.COL).doc(day).set({ r: FieldValue.increment(x.r), e: FieldValue.increment(x.e), by, at: FieldValue.serverTimestamp() }, { merge: true }), 15000, 'usage'); };
      usageTimer();
    }
    function readTvPass() { // テレビ用のパスワード: ?tvkey=... で 1 回開くと、そのテレビに覚える（URL からは消す）
      try {
        if (typeof location !== 'undefined') { const m = /[?&]tvkey=([^&]+)/.exec(location.search); if (m) { localStorage.setItem('casa.derby.tvkey', decodeURIComponent(m[1])); history.replaceState(null, '', location.href.replace(/([?&])tvkey=[^&]*&?/, '$1').replace(/[?&]$/, '')); } }
        return localStorage.getItem('casa.derby.tvkey');
      } catch (e) { return null; }
    }
    const uid = () => (auth.currentUser ? auth.currentUser.uid : null);
    /* ログインが変わった（2026-10-28。ほかのタブでログアウト・保存領域が消えて匿名の uid が変わった など）: 票の持ち主は uid なので、
       覚えていた端末のリスト・ボーナスの判定を捨て、onUser(cb) に { from, to } を知らせる（スマホの画面は自分の票を読み直す）。ログアウトされたら次の操作でもう一度匿名ログイン */
    let lastUid = null, userWatch = false; const userCbs = [];
    function watchUser() {
      lastUid = uid();
      if (userWatch || typeof auth.onAuthStateChanged !== 'function') return; userWatch = true;
      auth.onAuthStateChanged((u) => {
        const now2 = u ? u.uid : null;
        if (!now2) { readyP = null; return; }
        if (lastUid && now2 !== lastUid) {
          const from = lastUid; lastUid = now2; devCache = undefined; askCache = undefined; Object.keys(bonusMemo).forEach((k) => { delete bonusMemo[k]; }); Object.keys(devDay).forEach((k) => { delete devDay[k]; }); Object.keys(live.votes).forEach((k) => { delete live.votes[k]; });
          userCbs.slice().forEach((cb) => { try { cb({ from, to: now2 }); } catch (e) { /* noop */ } });
        } else lastUid = now2;
      });
    }
    function onUser(cb) { if (typeof cb === 'function') userCbs.push(cb); return () => { const i = userCbs.indexOf(cb); if (i >= 0) userCbs.splice(i, 1); }; }
    // Firestore の失敗を DerbyCloud と同じ形のエラーに
    function mapErr(e, permCode, permMsg, status) {
      if (e && e.status) return e;
      if (e && e.code === 'permission-denied') { if (role === 'staff') staffOk = null; return E(status || 403, permCode || 'permission', permMsg || '権限がありません'); } // スタッフ: PIN が変わったなど → 次の操作で登録し直す（以前は覚えたままで、ずっと「権限がありません」）
      if (e && (e.code === 'unavailable' || e.code === 'deadline-exceeded')) return E(0, 'network', '通信できません。電波を確認してください');
      /* 2026-10-28 エラーの仕分け: 一時的なもの（503 busy＝画面が自動で送り直す）と、送り直しても変わらないもの（400・409＝送り直さない） */
      if (e && ['aborted', 'internal', 'resource-exhausted', 'cancelled', 'unknown', 'unauthenticated'].indexOf(e.code) >= 0) return E(503, 'busy', '混み合っています。もう一度お試しください');
      if (e && e.code === 'already-exists') return E(409, 'exists', 'もう登録されています');
      if (e && ['failed-precondition', 'invalid-argument', 'out-of-range', 'not-found'].indexOf(e.code) >= 0) return E(400, 'bad_request', 'エラー: ' + (e.message || e.code));
      return E(500, 'server', 'エラー: ' + ((e && e.message) || e));
    }

    /* ---------- 時刻合わせ（serverTimestamp を書いて読み戻す） ---------- */
    /* 2026-10-29 電波の悪い店: 1 回の測り方（書いて読み戻す）は 10 秒まで（以前は通信が切れると返事を待ち続けた）。
       往復が長い測り方は誤差（最大で往復の半分）が大きいので使わない: 一度合わせたあとは、往復が 2 秒かつ今までのいちばん短い往復の 3 倍を超えるものは捨てて前のずれのまま。
       まだ合わせていないときも 8 秒を超える往復は使わない（端末の時計のまま。次の時刻合わせで）。全店のレースの映像をそろえるため */
    let clockRtt = null;
    const CLOCK_OP_MS = opts.clockOpMs || 10000;
    function clockOp(p0) { let h = null; const p = timed(p0, 'clock'); return Promise.race([p, new Promise((res, rej) => { h = setTimeout(() => { const e = new Error('timeout clock'); e.code = 'deadline-exceeded'; rej(e); }, CLOCK_OP_MS); })]).finally(() => clearTimeout(h)); }
    /* 見るだけ（WATCH）の時刻合わせ: 書かない。opts.clock（投票ページのサーバーの時計 ms を返す関数）があればそれに合わせる（同じ端末なのでずれない）。
       無ければ、このページの返事の Date（秒まで）を往復の半分で直して使う（誤差 0.5 秒くらい）。どちらも無理なら端末の時計のまま */
    async function watchClock() {
      if (typeof opts.clock === 'function') { let v = NaN; try { v = Number(opts.clock()); } catch (e) { v = NaN; } if (Number.isFinite(v) && v > 0) { offset = v - local(); synced = true; return { offset, rtt: 0, used: true }; } }
      if (typeof fetch === 'function' && typeof location !== 'undefined' && location.protocol !== 'file:') {
        const t0 = local(), r = await withTimeout(fetch(location.href.replace(/#.*$/, ''), { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' }), 5000, 'wclock'), t1 = local();
        const d = Date.parse((r && r.headers && r.headers.get('date')) || ''); if (Number.isFinite(d)) { offset = d + 500 + (t1 - t0) / 2 - t1; synced = true; return { offset, rtt: t1 - t0, used: true }; }
      }
      return { offset, rtt: null, used: false };
    }
    async function syncClock(n) {
      if (WATCH) return watchClock();
      n = n || 3; let best = null, lastErr = null;
      for (let i = 0; i < n; i++) {
        try {
          const t0 = local(); const ref = doc(COL.clock, uid());
          await clockOp(ref.set({ t: FieldValue.serverTimestamp() })); const s = await clockOp(ref.get()); const t1 = local();
          const st = s.data().t, sv = st && st.toMillis ? st.toMillis() : null;
          if (sv != null && (!best || t1 - t0 < best.rtt)) best = { rtt: t1 - t0, off: sv + (t1 - t0) / 2 - t1 };
        } catch (e) { lastErr = e; if (e && e.code === 'deadline-exceeded') break; } // 返事が来ない: 残りの回は測らない
      }
      const good = best && (synced ? best.rtt <= Math.max(2000, 3 * (clockRtt != null ? clockRtt : best.rtt)) : best.rtt <= 8000);
      if (good) { offset = best.off; synced = true; clockRtt = clockRtt == null ? best.rtt : Math.min(clockRtt, best.rtt); }
      if (!best && lastErr) throw lastErr;
      return { offset, rtt: best ? best.rtt : null, used: !!good };
    }

    /* ---------- 読み込み（キャッシュつき） ---------- */
    let storesCache = null, storesAt = 0, pubCache = null, pubAt = 0;
    const live = { races: null, subs: 0, votes: {}, payouts: {}, watch2: {}, xs: {} }; // xs: 見張っている追加の券の写しを返す関数（1 票目の vid → () => [券]。2026-11-18） // 見張りで届いた写し（state・myVote は読み取りなしで答える）。watch2: 2 票目も見張っている 1 票目の vid
    async function getStores(force) {
      if (!force && storesCache && (local() - storesAt < 30000 || live.subs > 0)) return storesCache; // 見張り中は変わったときに届くので読み直さない
      const q = await db.collection(COL.stores).get();
      storesCache = q.docs.map((d) => Object.assign({ id: d.id }, d.data())).sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name), 'ja'));
      storesAt = local(); return storesCache;
    }
    const storeNameOf = (list) => (id) => { const s = (list || storesCache || []).find((x) => x.id === id); return s ? s.name : id; };
    async function getPublic(force) {
      if (!force && pubCache && (local() - pubAt < 30000 || live.subs > 0)) return pubCache;
      const s = await doc(COL.config, 'public').get(); pubCache = Object.assign({}, Core.DEFAULT_TUNING, s.exists ? s.data() : {}); pubAt = local(); return pubCache;
    }
    /* 公開の時刻表 derbySchedule/public（2026-10-27 本日の出走時間）: Core.stateFor に rules を渡して today（この営業日のこの店のレースの時刻）を付けるために読む。
       ログインなしでも読める（ルール read: if true）のでスマホも読む。管理画面が保存したときだけ変わるので 5 分は読み直さない。レースの一覧が変わったとき（見張りで届いたとき）は次に読み直す。
       読めなかったときは前の値（無ければ空の時刻表）で続ける＝today が空になるだけ */
    /* 2026-10-29 電波の悪い店: 読むのは 8 秒まで・同時に何回呼ばれても 1 回だけ読む。読めなかったら 30 秒あとにもう一度（以前は 5 分そのまま）。
       テレビは前の値があればそれで先に答える（読み終わりを待たない＝毎秒の画面の更新が止まらない）。スマホ・スタッフは今までどおり読み終わりを待つ */
    let schedCache = null, schedAt = 0, schedDirty = false, schedP = null;
    const SCHED_TTL = 30 * 60000, /* 2026-11-14 無料枠: 公開の時刻表 5 分 → 30 分（レースの一覧が変わったときは今までどおり読み直す） */ READ_MS = opts.readTimeoutMs || 8000;
    async function getSchedule(force) {
      if (!force && schedCache && !schedDirty && local() - schedAt < SCHED_TTL) return schedCache;
      if (!schedP) {
        schedP = (async () => {
          try { const s = await withTimeout(doc(COL.schedule, 'public').get(), READ_MS, 'schedule'); schedCache = Object.assign({ rules: [] }, s.exists ? s.data() : {}); schedAt = local(); schedDirty = false; }
          catch (e) { schedCache = schedCache || { rules: [] }; schedAt = local() - SCHED_TTL + 30000; schedDirty = false; }
          return schedCache;
        })();
        schedP.then(() => { schedP = null; }, () => { schedP = null; });
      }
      if ((role === 'tv' || WATCH) && schedCache && !force) return schedCache;
      return schedP;
    }
    const RACE_LIST_MAX = 300; // 2026-12-05 セキュリティ（無料枠）: 一覧で読むレースの上限（2 時間の範囲のレースはふだん数十本。今の動きは変わらない）
    const WINDOW = (role === 'tv' || WATCH ? 120 : role === 'staff' ? 60 : 30) * 60000; // 見るレースの範囲（テレビは前のレースのハイライトがあるので 2 時間、スタッフ 1 時間、スマホ 30 分）
    async function getRaces(fresh) { if (!fresh && live.subs > 0 && live.races) return live.races; const q = await db.collection(COL.races).where('at', '>=', now() - WINDOW).orderBy('at').limit(RACE_LIST_MAX).get(); return q.docs.map((d) => d.data()); }
    const resultCache = {}, resultTry = {}; // resultTry: レース id → { p（読んでいる途中）, next（次に読んでよい時刻）, n（続けて読めなかった回数） }
    const RESULT_WAIT_MS = opts.resultWaitMs || 2500, RESULT_RETRY_MS = [700, 1000, 1500, 2000, 3000, 4000];
    /* 結果（seed。決める係が決めた本物）を 1 件読む（2026-10-29 電波の悪い店）: 同じレースを同時に何回も読まない・1 回は 12 秒まで・読めなければ 0.7 → 1 → 1.5 … 4 秒あけて読み直す。
       読めたものは resultCache に覚える（このテレビの中で作ることはしない＝いつも本物の結果） */
    function fetchResult(id) {
      const st = resultTry[id] || (resultTry[id] = { p: null, next: 0, n: 0 });
      if (st.p) return st.p;
      if (local() < st.next) return Promise.resolve(null);
      const miss = () => { st.next = local() + RESULT_RETRY_MS[Math.min(st.n, RESULT_RETRY_MS.length - 1)]; st.n++; return null; };
      const keep = (sn) => { // 12 秒を過ぎてから届いた返事も使う（とても遅い電波でも、届いた本物の結果は捨てない）
        if (!sn || !sn.exists) return null;
        if (!resultCache[id]) { const x = sn.data(); resultCache[id] = { winner: x.winner, second: x.second, combo: x.combo, comboOdds: x.comboOdds, order: x.order, finalExacta: x.finalExacta, finalOdds: x.finalOdds, seed: x.seed, finishTimes: x.finishTimes, winTime: x.winTime, cues: x.cues || null, incident: x.incident || null }; } /* cues: 確定演出（derbyResults にだけ。derbyRaces・derbyLive には写さない）。natural（自然にその順になったか）は 2026-11-21 から derbyResults に書かない（決める係だけの derbyRaceSecrets の decision に） */
        delete resultTry[id]; return resultCache[id];
      };
      const g = doc(COL.results, id).get(); g.then(keep, () => {});
      st.p = withTimeout(g, 12000, 'result').then((sn) => keep(sn) || miss(), miss); // まだ読めない（ゲートが開く 2 秒前より前・通信の失敗・返事が来ない）
      st.p.then(() => { st.p = null; });
      return st.p;
    }
    async function resultsFor(races) { // テレビ: ゲートが開く 2 秒前から結果（seed）を読む（ルールで runAt まで読めない）
      if (role !== 'tv' && !WATCH) return {};
      const t = now(), out = {}, wait = [];
      for (const r of races) {
        if (resultCache[r.id]) continue;
        if ((r.status === 'decided' || r.status === 'done') && (t >= r.runAt - 2000 || canDecide())) wait.push(fetchResult(r.id)); /* テレビ用アカウント（ルールの isDecider）は決まった直後から読める＝確定演出（ゲートインの遅れ）をゲートインの前に渡せる */
      }
      /* 2026-10-29: 同時に読み、待つのは 2.5 秒まで（返事が遅いときも毎秒の画面の更新を止めない。読み終わったものは次の更新で渡す） */
      if (wait.length) await Promise.race([Promise.all(wait), new Promise((res) => setTimeout(res, RESULT_WAIT_MS))]);
      races.forEach((r) => { if (resultCache[r.id]) out[r.id] = resultCache[r.id]; });
      return out;
    }
    let countsCache = null, countsAt = 0;
    const withCounts = (races, counts) => (counts ? races.map((r) => (r.status === 'upcoming' && counts[r.id] ? Object.assign({}, r, { participants: counts[r.id] }) : r)) : races);
    async function compose(s, races, stores, pub) {
      s = s || store;
      if (WATCH) { if (!countsCache || local() - countsAt > 60000) /* 2026-11-25 読み取りの枠: 20 秒→60 秒 */ { countsAt = local(); try { const c = await withTimeout(doc(COL.counts, 'live').get(), READ_MS, 'counts'); countsCache = c.exists ? c.data() : {}; } catch (e) { countsCache = countsCache || {}; } } races = races.map((r) => (!(r.participants && r.participants.total) && countsCache[r.id] ? Object.assign({}, r, { participants: countsCache[r.id] }) : r)); } // 見るだけ: derbyLive には参加人数が無い → 20 秒に 1 回まで 1 件読む（締切のあとのレースにも付ける）
      else if (role !== 'phone') { if (!countsCache || live.subs === 0) { try { const c = await withTimeout(doc(COL.counts, 'live').get(), READ_MS, 'counts'); countsCache = c.exists ? c.data() : {}; meter.see(countsCache._um, COL.counts + '/live'); } catch (e) { countsCache = countsCache || {}; } } races = withCounts(races, countsCache); } // 2026-10-29: 8 秒まで・読めなければ前の値
      const sched = await getSchedule(); // 本日の出走時間（2026-10-27）: 公開の時刻表の決まり → state.today
      return Core.stateFor({ t: now(), store: s, role: VIEW, stores, races, tuning: pub, results: await resultsFor(races.filter((r) => Core.visibleTo(r, s))), rules: Array.isArray(sched.rules) ? sched.rules : [], bigNames: sched.bigNames || {} }); /* bigNames: 次のビッグレースの名前（2026-11-11。公開の時刻表にある） */
    }
    // スマホ: 見張っていなければ「いまの状態」1 件を読む（レースの一覧を問い合わせない）
    async function phoneLive(storeId) { if (role !== 'phone' && !WATCH) return null; try { const d = data(await doc(COL.live, storeId).get()); if (d) meter.see(d.um, COL.live + '/' + storeId); return d; } catch (e) { return null; } } // um: 読み取りの枠のモード（2026-11-25）
    async function openRace(storeId) {
      if ((role === 'phone' || WATCH) && !(live.subs > 0 && live.races)) { const d = await phoneLive(storeId); if (d) return Core.openRaceFor(d.races || [], storeId, now()); }
      return Core.openRaceFor(await getRaces(), storeId, now());
    }

    /* ---------- 共通 ---------- */
    const watchStop = () => { if (WATCH && !meter.view.watchOk()) throw E(503, 'usage_pause', USAGE.TXT_WATCH); }; // 観戦の休止（2026-11-25 読み取りの枠）: 見るだけは読まずに断る
    async function state(s) { watchStop(); await ready(); try {
      getSchedule().catch(() => {}); // 公開の時刻表を同時に読み始める（compose が待つ。順番に読むと 1 往復ぶん遅い。2026-10-28）
      if ((role === 'phone' || WATCH) && !(live.subs > 0 && live.races)) { const d = await phoneLive(s || store); if (d) return compose(s, d.races || [], d.stores || [], Object.assign({}, Core.DEFAULT_TUNING, d.pub || {})); } const [stores, races, pub] = await Promise.all([getStores(), getRaces(), getPublic()]); return compose(s, races, stores, pub); } catch (e) { throw mapErr(e); } }
    async function race(id) {
      watchStop(); await ready();
      const g = doc(COL.races, id).get(), r = data(await (role === 'tv' || WATCH ? withTimeout(g, READ_MS, 'race') : g)); if (!r) throw E(404, 'no_race', 'レースが見つかりません'); // テレビ: 8 秒まで（2026-10-29）
      const soft = (q, dflt) => (role === 'tv' || WATCH ? withTimeout(q, READ_MS, 'race').catch(() => dflt) : q); // テレビ: 店舗・一覧は読めなければ手元のもので（2026-10-29）
      const stores = (await soft(getStores(), storesCache)) || [], st = stores.find((x) => x.id === store);
      return Core.publicRace(r, { role: VIEW, store, storeSettings: st && st.settings, openId: (Core.openRaceFor((await soft(getRaces(), live.races)) || [], store, now()) || {}).id, result: (await resultsFor([r]))[r.id] });
    }

    /* ---------- スマホ（v4: 参加無料・1 票 ＝ 店＋会計番号 2 けた・2 連単） ----------
       票は derbyVotes/<レース id>~<店>~<会計番号>（Core.voteId）。持ち主（owner）は最初に投票したスマホの匿名ログインの uid。
       選び直しは持ち主だけ（ルール）。ほかのスマホが同じ番号で投票しようとすると読めない（ルールで拒否）→ 409 bill_taken。
       まだ誰も使っていない番号の票は「無い」と読める（ルール: resource == null）＝ 番号が空いているかが分かる */
    const effPay = (p) => (p && p.status === 'unpaid' && p.expireAt != null && now() >= p.expireAt ? Object.assign({}, p, { status: 'expired' }) : p);
    async function raceFor(id) { return (live.subs > 0 && live.races && live.races.find((x) => x.id === id)) || data(await doc(COL.races, id).get()); }
    /* ---------- 端末のリストと初参加ボーナス（2026-10-24。Core の「端末 ID と 初参加ボーナス」） ----------
       端末 ID ＝ 匿名ログインの uid。derbyDevices/<uid> はこのスマホだけが読み書きできる（ルール）。本物のレースの 1 票目を作ったあとに書く（失敗しても投票はそのまま）。
       2 票目（derbyVotes/<1 票目の id>~2）と使った印（derbyBonus/<営業日>~<店>~<会計番号>）は 1 回のまとめた書き込みで作る（ルールが印の有無・端末の初めてのレースを確かめる）。
       ルールを貼る前（古いルール）は端末のリストが読めない → ボーナスを出さない（投票はふつうにできる） */
    let devCache, devP = null; // undefined: まだ読んでいない / null: 無い / { ... } / 'err'（読めない＝古いルール）。devP: 読んでいる途中（同時に呼ばれても 1 回だけ読む。2026-10-28）
    async function myDevice() {
      if (devCache !== undefined) return devCache;
      if (!devP) devP = (async () => { let d; try { d = data(await doc(COL.devices, uid()).get()); } catch (e) { d = 'err'; } devP = null; if (devCache === undefined) devCache = d; return devCache; })();
      return devP;
    }
    async function touchDevice(r, sid, t) {
      const dev = await myDevice(); if (dev === 'err') return;
      const pl = Core.devicePlan(dev, r.id, sid, t); if (!pl) return;
      const ref = doc(COL.devices, uid());
      try { if (pl.create) { await ref.set(pl.create); devCache = pl.create; } else { await ref.update(pl.update); devCache = Object.assign({}, dev, pl.update); } } catch (e) { devCache = undefined; }
    }
    const raceDay = (r) => r.day || Core.bizDate(r.at, (pubCache || Core.DEFAULT_TUNING).dayStartHour);
    const bonusMemo = {}; // 1 票目の vid → いま 2 票目を入れられるか（端末と印を 1 回だけ読む。2 票目を作った・番号を空けられたら消す）
    /* 同じ端末のボーナスは 1 日 1 回まで（2026-10-27）: derbyBonusDev/<営業日>~<uid>（自分の印は読める・まだ無い印は「無い」と読める）。
       devDay[営業日]: true（もう使った）| false（まだ）| 'err'（読めない＝新しいルールを貼る前。印を作らずに今までどおり＝古いルールは印を見ない） */
    const devDay = {}, devDayP = {};
    async function bonusDevUsed(day) {
      if (devDay[day] !== undefined) return devDay[day];
      if (!devDayP[day]) devDayP[day] = (async () => { let x; try { x = (await doc(COL.bonusDev, Core.bonusDevKey(day, uid())).get()).exists; } catch (e) { x = 'err'; } delete devDayP[day]; if (devDay[day] === undefined) devDay[day] = x; return devDay[day]; })();
      return devDayP[day];
    }
    /* 印（derbyBonus/<営業日>~<店>~<会計番号>）が有るかを、1 票目の書き込みと同時に読み始める（2026-10-28。書き込みのあとに順に読むと 1〜2 往復ぶん「投票しました」が遅れた）。
       bonusCan が 1 回だけ使う（使ったら消す＝あとで確かめ直すときは今までどおり読み直す） */
    const bonusDocP = {};
    function bonusDocExists(key) { const x = bonusDocP[key]; delete bonusDocP[key]; if (x && local() - x.at < 30000) return x.p; return doc(COL.bonus, key).get().then((sn) => sn.exists); } // 30 秒より古い先読みは使わない
    function bonusPrefetch(r, sid, bill, test) {
      if (test) return Promise.resolve();
      const day = raceDay(r), key = Core.bonusKey(day, sid, bill);
      if (!bonusDocP[key] || local() - bonusDocP[key].at >= 30000) { const p = doc(COL.bonus, key).get().then((sn) => sn.exists); p.catch(() => {}); bonusDocP[key] = { p, at: local() }; }
      return Promise.all([bonusDevUsed(day), bonusDocP[key].p.catch(() => null)]).catch(() => {});
    }
    async function bonusCan(v1, r, v2) {
      if (!v1 || v2 || !r || !Core.votingOpen(r, now()) || !Core.secondOk(v1)) return false; // secondOk: 追加の券が 4 枚なら 2 票目は入れない（合計 5 枚まで。2026-11-18）
      if (bonusMemo[v1.vid] !== undefined) return bonusMemo[v1.vid];
      const dev = await myDevice(); let ok = false;
      if (dev !== 'err' && Core.bonusDeviceOk(dev, r.id)) {
        if (v1.test) ok = true; // テストの票は印を見ない（本物の印を使い切らない）
        else if ((await bonusDevUsed(raceDay(r))) === true) ok = false; // この端末はこの営業日にもう使った（ほかの番号・ほかの店でも）＝「もう1票」を出さない
        else { try { ok = !(await bonusDocExists(Core.bonusKey(raceDay(r), v1.storeId, v1.bill))); } catch (e) { ok = false; } } // 人の印は読めない（＝使われている）
      }
      bonusMemo[v1.vid] = ok; return ok;
    }
    /* スタンプラリー（2026-11-02。v2/core.js の「スタンプラリー」）: この端末のスタンプ（derbyStamps/<uid>。自分のだけ読める）。設定がオフのときは何も読まない（null） */
    async function stampConf() { try { const S = Core.stampOf(await getPublic(local() - pubAt > 10000)); return S.on ? S : null; } catch (e) { return null; } } // 公開の設定は 10 秒より古ければ読み直す（見張り中は読み直さない決まりだと、管理画面でオンにしても開きっぱなしのスマホに届かないので。2026-11-03）
    async function myStampDoc() { try { return data(await doc(COL.stamps, uid()).get()) || {}; } catch (e) { return null; } } // まだ無い ＝ 0 個（{}）・読めない ＝ null
    async function stamps() {
      await ready(); const S = await stampConf(); if (!S) return null;
      const d = await myStampDoc(); if (!d) return null;
      return { cost: S.cost, vote: S.vote, win: S.win, near: S.near, bal: Core.stampBalance(d), earned: Number(d.earned) || 0, spent: Number(d.spent) || 0, h: d.h || {} };
    }
    // いまスタンプで 2 票目を入れられるか: { cost, bal, can } | null（オフ・読めない）。初参加ボーナスが使えるときは出さない（そちらが先・無料）
    async function stampCan(v1, r, v2, bonus) {
      const S = await stampConf(); if (!S || !v1 || !r) return null;
      const d = await myStampDoc(); if (!d) return null; const bal = Core.stampBalance(d);
      return { cost: S.cost, bal, can: !v2 && !bonus && Core.secondOk(v1) && !v1.test && !r.test && Core.votingOpen(r, now()) && bal >= S.cost };
    }
    /* 入れてほしいドリンク（2026-12-07。v2/core.js の「入れてほしいドリンク」）: 自分の記録 derbyAsk/<uid>（自分のだけ読める）。
       対象の店でないときは何も読まない。読むのは 1 回（手元に覚える）。スタッフが番号を空けて 2 票目が消えたときだけ読み直す（30 秒に 1 回まで） */
    let askCache, askAt = 0; // undefined ＝ まだ読んでいない・null ＝ 記録なし
    async function myAsk(force) {
      if (!force && askCache !== undefined) return askCache;
      try { askCache = data(await doc(COL.ask, uid()).get()) || null; askAt = local(); } catch (e) { return 'err'; }
      return askCache;
    }
    // いまの様子: null（対象でない・もう使った・読めない）か { done（もう答えた）, can（いま 2 票目を入れられる） }
    async function askCan(v1, r, v2, bonus) {
      if (!v1 || !r) return null;
      let T; try { T = await getPublic(local() - pubAt > 10000); } catch (e) { return null; }
      if (!Core.askOn(T, v1.storeId) || v1.test || r.test) return null;
      let d = await myAsk(); if (d === 'err') return null;
      if (d && d.use && !v2 && d.use === v1.vid + '~2' && local() - askAt > 30000) { d = await myAsk(true); if (d === 'err') return null; } // 使った 2 票目が消えている（番号を空けられた）→ 読み直す
      return Core.askState(T, d, v1, r, v2, bonus, now());
    }
    // 答えを送る: { vid（自分の 1 票目）, text } → 票の組（ask.done が true になる）。1 人 1 回（もう答えていれば、前の答えのまま）
    async function ask(o) {
      await ready(); o = o || {};
      const text = Core.cleanAsk(o.text), base = Core.baseVid(String(o.vid || ''));
      let v1 = live.votes[base] || null;
      if (!v1) { try { v1 = data(await doc(COL.votes, base).get()); } catch (e) { v1 = null; } }
      if (!v1 || v1.owner !== uid()) throw E(404, 'no_vote', '票が見つかりません（番号を空けられたか、別のスマホの票です）');
      let T; try { T = await getPublic(true); } catch (e) { throw mapErr(e); }
      if (!Core.askOn(T, v1.storeId) || v1.test) throw E(409, 'no_ask', 'いまは受け付けていません');
      let d = await myAsk(true); if (d === 'err') throw E(503, 'offline', '通信できませんでした。もう一度お試しください');
      if (!d) {
        const t = now(); d = { text, storeId: v1.storeId, nick: v1.nick, bill: v1.bill, owner: uid(), at: t, day: Core.bizDate(t, T.dayStartHour) };
        try { await doc(COL.ask, uid()).set(d); }
        catch (e) { if (!(e && e.code === 'permission-denied')) throw mapErr(e); const cur = await myAsk(true); if (!cur || cur === 'err') throw E(409, 'no_ask', 'いまは受け付けていません'); d = cur; }
        askCache = d; askAt = local();
      }
      return myVote(base);
    }
    /* 発表のときに、そのレースの本物の票の持ち主へスタンプを付ける（進行役）。同じレースは h の印で 2 回付けない。返り値: 付けた端末の数 */
    async function awardStamps(race, tuning) {
      const S = Core.stampOf(tuning); if (!S.on || !race || race.test || race.refunded) return 0;
      const vq = await db.collection(COL.votes).where('raceId', '==', race.id).get();
      const by = Core.stampsForRace(race, vq.docs.map((d) => d.data()), S), owners = Object.keys(by), CH = cap(10, 5); let n = 0;
      for (let i = 0; i < owners.length; i += CH) {
        const part = owners.slice(i, i + CH);
        n += await db.runTransaction(async (tx) => {
          const cur = await Promise.all(part.map((o) => tx.get(doc(COL.stamps, o)).then(data)));
          let k = 0; part.forEach((o, j) => { const nx = Core.stampAward(cur[j], race.id, by[o]); if (nx) { tx.set(doc(COL.stamps, o), nx); k++; } });
          return k;
        });
      }
      return n;
    }
    async function readVote(vid) { if (live.votes[vid]) return live.votes[vid]; try { return data(await doc(COL.votes, vid).get()); } catch (e) { return null; } }
    // スマホに返す票の組: { vote（1 票目）, vote2（2 票目 | null）, bonus（いま 2 票目を入れられる）, stamp（スタンプラリー: { cost, bal, can } | null）, r（レース） }
    /* BPT（ボートレースポイント。2026-11-18。v2/core.js の「BPT と追加の券」）: この端末の derbyBpt/<uid>（自分のだけ読める）。
       読むのは投票の時間に 1 票目があるときだけ（60 秒は手元の写し。使ったら写しを直す）。まだ無い ＝ 0（{}）・読めない（決まりを入れ替える前）＝ null */
    let bptCache = null, bptAt = 0, bptP = null;
    async function myBpt(force) {
      if (!force && bptCache && local() - bptAt < 60000) return bptCache;
      if (!bptP) bptP = (async () => { let d; try { d = data(await doc(COL.bpt, uid()).get()) || {}; } catch (e) { d = null; } bptP = null; bptCache = d; bptAt = local(); return d; })();
      return bptP;
    }
    const bptNote = (d) => { bptCache = d || null; bptAt = d ? local() : 0; }; // casa BOAT（v2/boat-firestore.js）が自分で書いたあとの中身を写しに入れる（null ＝ 次は読み直す。2026-11-20）
    /* 会員 ID（2026-11-26 LINE ログイン）: { code: 'C-4821', name } | null（LINE でログインしていない＝匿名のまま）。
       ログイン係の返事を端末に覚えたもの（v2/line-login.js）を使い、無ければ derbyMembers/<uid> を 1 回だけ読む */
    async function member() {
      await ready(); const u = uid(); if (!u || !/^LU[0-9a-f]{32}$/.test(u)) return null; // 2026-12-05: LINE の番号の形だけ
      if (memberMemo && memberMemo.uid === u) return memberMemo.m;
      let m = LINE && LINE.member ? LINE.member(u) : null;
      if (!m) { try { const d = data(await doc(COL.members, u).get()); m = d && d.code ? { code: String(d.code), name: String(d.name || '') } : null; if (m && LINE && LINE.remember) LINE.remember(u, m); } catch (e) { return null; } }
      memberMemo = { uid: u, m }; return m;
    }
    async function bpt() { await ready(); const d = await myBpt(true); return d ? { bal: Core.bptBalance(d, now()), earned: Number(d.earned) || 0, spent: Number(d.spent) || 0, cost: Core.BPT_PER_TICKET } : null; }
    // いま追加の券を入れられるか: { bal, cost, have（もう足した枚数）, left（あと何枚） } | null（投票の時間でない・テスト・読めない）
    async function bptCan(v1, r, v2) { // v2: 2 票目（あれば合計 5 枚までの残りが 1 枚へる。2026-11-18）
      if (!v1 || v1.test || !r || r.test || !Core.votingOpen(r, now())) return null;
      const d = await myBpt(); if (!d) return null; const bal = Core.bptBalance(d, now()); // 週が変わったら 0（毎週月曜朝 5 時のリセット。2026-11-18）
      return { bal, cost: Core.BPT_PER_TICKET, have: Core.extraCount(v1), left: Core.extraLeft(v1, r, bal, now(), !!v2) };
    }
    // 追加の券（1 票目の xn 枚。~b1〜）: xs が無ければ読む（xn が 0 なら読まない）
    async function extrasFor(v1, xs) { if (xs) return xs.filter(Boolean); const n = Core.extraCount(v1), out = []; for (let k = 1; k <= n; k++) { const x = await readVote(Core.extraVid(v1.vid, k)); if (x && x.owner === uid()) out.push(x); } return out; }
    async function pairOf(v1, v2, rHint, xs) { // rHint: 手元にあるそのレース（投票の直後。読み直さない）。xs: 追加の券（見張っていればその写し）
      const b1 = await voteBundle(v1, rHint), b2 = v2 ? await voteBundle(v2, rHint) : null, bonus = await bonusCan(v1, b1.r, v2);
      const ex = await extrasFor(v1, xs), xv = []; for (const x of ex) { const bx = await voteBundle(x, rHint); xv.push(Core.voteView(x, bx.r, bx.p)); }
      return { vote: Core.voteView(v1, b1.r, b1.p), vote2: v2 ? Core.voteView(v2, b2.r, b2.p) : null, bonus, stamp: await stampCan(v1, b1.r, v2, bonus), ask: await askCan(v1, b1.r, v2, bonus), extra: xv, bpt: await bptCan(v1, b1.r, v2), r: b1.r };
    }
    async function vote(o) {
      await ready(); o = o || {};
      if (clockP) await Promise.race([clockP, new Promise((res) => setTimeout(res, 2000))]); // 時刻合わせ（スマホは裏で）を 2 秒まで待つ
      const sid = (o && o.store) || store, pl = role === 'phone' && !(live.subs > 0 && live.races) ? await phoneLive(sid) : null;
      const races = pl ? pl.races || [] : await getRaces(), stores = pl ? pl.stores || [] : await getStores(), st = stores.find((x) => x.id === sid);
      if (!st) throw E(404, 'no_store', '店舗が見つかりません');
      const openId = () => (Core.openRaceFor(races, sid, now()) || {}).id || null;
      const r = o.raceId ? races.find((x) => x.id === o.raceId) || data(await doc(COL.races, String(o.raceId)).get()) : Core.currentRaceFor(races, sid, now());
      if (!r || !Core.visibleTo(r, sid)) throw E(409, o.raceId ? 'closed' : 'no_open_race', o.raceId ? 'このレースは締め切りました' : 'いま投票できるレースがありません', { openId: openId() });
      if (!Core.canVote(r, sid)) throw Core.notMyStore(r, storeNameOf(stores)); // 2026-10-26「このレースはこの店だけ」: 見るだけの店からは投票できない（409 not_my_store。ルールの voteOpen も同じ）
      const c = Core.cleanVote(o, (r.horses || []).length || 6), t = now();
      if (r.status !== 'upcoming' || t >= r.closeAt) throw E(409, 'closed', '締め切りました', { openId: openId() });
      const ow = Core.voteWindow(r).openAt;
      if (t < ow) throw E(409, 'not_open', '投票はまだ始まっていません（' + Core.fmtTime(ow) + ' から）', { raceId: r.id, openAt: ow, at: r.at });
      const raceOut = () => Core.publicRace(r, { role: 'phone', store: sid, storeSettings: st.settings, openId: r.id });
      if (o.extra != null) { // 追加の券（2026-11-18）: BPT 100 で 1 枚（同じ組み合わせに o.extra 枚重ねる）。1 枚ずつ「券を作る・1 票目の xn を 1 増やす・BPT の spent を 100 増やす」を 1 回の書き込みで（置き場の決まりが 3 つを確かめる）
        const vid1 = Core.voteId(r.id, sid, c.bill), ref1 = doc(COL.votes, vid1);
        let v1 = null; try { v1 = live.votes[vid1] || data(await ref1.get()); } catch (e) { if (!(e && e.code === 'permission-denied')) throw mapErr(e); }
        if (!v1 || v1.owner !== uid()) throw E(409, 'bill_taken', 'この会計番号はもう投票に使われています。スタッフに伝えてください', { bill: c.bill });
        const v2x = await readVote(vid1 + '~2'), want = Math.floor(Number(o.extra)), w = await myBpt(true), left = w ? Core.extraLeft(v1, r, Core.bptBalance(w, now()), now(), !!(v2x && v2x.owner === uid())) : 0;
        if (!(want >= 1) || want > left) throw E(409, 'no_bpt', 'BPT が足りないか、このレースでは券を足せません', { left });
        try {
          for (let i = 0; i < want; i++) {
            const k = Core.extraCount(v1) + 1, xv = Core.extraVid(vid1, k), t2 = now();
            const x = { vid: xv, raceId: r.id, storeId: sid, bill: v1.bill, nick: v1.nick, first: c.first, second: c.second, owner: uid(), votedAt: t2, updatedAt: t2, test: false, bpt: true, k };
            const b = db.batch(); b.set(doc(COL.votes, xv), x); b.update(ref1, { xn: k }); b.update(doc(COL.bpt, uid()), { spent: FieldValue.increment(Core.BPT_PER_TICKET), use: xv });
            await b.commit();
            v1 = Object.assign({}, v1, { xn: k }); if (live.votes[vid1]) live.votes[vid1].xn = k;
            if (bptCache) bptCache = Object.assign({}, bptCache, { spent: (Number(bptCache.spent) || 0) + Core.BPT_PER_TICKET });
          }
        } catch (e) {
          if (e && e.status) throw e;
          if (e && e.code === 'permission-denied') { bptCache = null; const r2 = data(await doc(COL.races, r.id).get().catch(() => null)); if (r2 && r2.status === 'upcoming' && now() < r2.closeAt) throw E(409, 'no_bpt', 'BPT が足りないか、このレースでは券を足せません'); throw E(409, 'closed', '締め切りました', { openId: openId() }); }
          throw mapErr(e);
        }
        const pr = await pairOf(v1, v2x && v2x.owner === uid() ? v2x : null, r);
        return { vote: pr.vote, vote2: pr.vote2, bonus: pr.bonus, stamp: pr.stamp, ask: pr.ask, extra: pr.extra, bpt: pr.bpt, key: 'uid', race: raceOut() };
      }
      if (Number(o.n) === 2) { // 初参加ボーナスの 2 票目（初めて・選び直し）
        const vid1 = Core.voteId(r.id, sid, c.bill), vid2 = vid1 + '~2', ref2 = doc(COL.votes, vid2);
        let v1 = null; try { v1 = live.votes[vid1] || data(await doc(COL.votes, vid1).get()); } catch (e) { if (!(e && e.code === 'permission-denied')) throw mapErr(e); }
        if (!v1 || v1.owner !== uid()) throw E(409, 'bill_taken', 'この会計番号はもう投票に使われています。スタッフに伝えてください', { bill: c.bill });
        let v2 = await readVote(vid2), useStamp = false, useAsk = false;
        try {
          if (v2) { const patch = { nick: c.nick, first: c.first, second: c.second, updatedAt: t }; await ref2.update(patch); v2 = Object.assign(v2, patch); }
          else if (o.ask && !(await bonusCan(v1, r, null))) { // 入れてほしいドリンク（2026-12-07）: 答えた人の 2 票目（1 人 1 回）。票と「使った印」を同じ書き込みで（決まりが両方を確かめる）
            useAsk = true;
            const ac = await askCan(v1, r, null, false);
            if (!ac || !ac.done || !ac.can) throw E(409, 'no_ask', 'この 2 票目は使えません');
            v2 = { vid: vid2, raceId: r.id, storeId: sid, bill: v1.bill, nick: c.nick, first: c.first, second: c.second, owner: uid(), votedAt: t, updatedAt: t, test: false, n: 2, ask: true };
            const b = db.batch(); b.set(ref2, v2); b.update(doc(COL.ask, uid()), { use: vid2 });
            await b.commit();
            askCache = Object.assign({}, askCache || {}, { use: vid2 }); askAt = local(); bonusMemo[vid1] = false;
          }
          else if (o.stamp && !(await bonusCan(v1, r, null))) { // スタンプラリー（2026-11-02）: cost 個で 2 票目。票とスタンプの使った数を同じ書き込みで（ルールが両方を確かめる）
            useStamp = true;
            const sc2 = await stampCan(v1, r, null, false);
            if (!sc2 || !sc2.can) throw E(409, 'no_stamp', 'スタンプが足りないか、このレースでは使えません');
            v2 = { vid: vid2, raceId: r.id, storeId: sid, bill: v1.bill, nick: c.nick, first: c.first, second: c.second, owner: uid(), votedAt: t, updatedAt: t, test: false, n: 2, stamp: true };
            const b = db.batch(); b.set(ref2, v2); b.update(doc(COL.stamps, uid()), { spent: FieldValue.increment(sc2.cost), use: vid2 });
            await b.commit();
            bonusMemo[vid1] = false;
          }
          else {
            if (!(await bonusCan(v1, r, null))) throw E(409, 'no_bonus', '初参加ボーナスの 2 票目は使えません（このスマホの初めてのレースで、その日その番号で 1 回だけ）');
            v2 = { vid: vid2, raceId: r.id, storeId: sid, bill: v1.bill, nick: c.nick, first: c.first, second: c.second, owner: uid(), votedAt: t, updatedAt: t, test: !!v1.test, n: 2 };
            const b = db.batch(); b.set(ref2, v2); const day = raceDay(r), markDev = !v1.test && (await bonusDevUsed(day)) !== 'err';
            if (!v1.test) b.set(doc(COL.bonus, Core.bonusKey(day, sid, v1.bill)), { day, storeId: sid, bill: v1.bill, raceId: r.id, owner: uid(), at: t });
            if (markDev) b.set(doc(COL.bonusDev, Core.bonusDevKey(day, uid())), { day, owner: uid(), raceId: r.id, storeId: sid, bill: v1.bill, at: t }); // 端末の 1 日 1 回の印（ルール: 同じ書き込みで作る）
            await b.commit();
            if (!v1.test) { devDay[day] = markDev ? true : devDay[day]; Object.keys(bonusMemo).forEach((k) => { delete bonusMemo[k]; }); } // ほかの番号の「もう1票」も消す
            bonusMemo[vid1] = false;
          }
        } catch (e) {
          if (e && (e.code === 'no_bonus' || e.code === 'no_stamp' || e.code === 'no_ask')) throw e;
          if (e && e.code === 'permission-denied') { bonusMemo[vid1] = false; if (useAsk) askCache = undefined; const r2 = data(await doc(COL.races, r.id).get().catch(() => null)); if (r2 && r2.status === 'upcoming' && now() < r2.closeAt) throw useAsk ? E(409, 'no_ask', 'この 2 票目は使えません') : useStamp ? E(409, 'no_stamp', 'スタンプが足りないか、このレースでは使えません') : E(409, 'no_bonus', '初参加ボーナスの 2 票目は使えません'); throw E(409, 'closed', '締め切りました', { openId: openId() }); }
          throw mapErr(e);
        }
        if (live.votes[vid2]) live.votes[vid2] = v2;
        const pr = await pairOf(v1, v2);
        return { vote: pr.vote, vote2: pr.vote2, bonus: pr.bonus, stamp: pr.stamp, ask: pr.ask, extra: pr.extra, bpt: pr.bpt, key: 'uid', race: raceOut() };
      }
      const vid = Core.voteId(r.id, sid, c.bill), ref = doc(COL.votes, vid);
      const patch = { nick: c.nick, first: c.first, second: c.second, updatedAt: t };
      const takenErr = () => E(409, 'bill_taken', 'この会計番号はもう投票に使われています。スタッフに伝えてください', { bill: c.bill });
      /* 2026-10-28 速さの見直し: 先に票を読んで確かめるのをやめた（1 往復ぶん「投票しました」が遅れていた）。
         見張りで自分の票の写しがあれば選び直し、無ければ「新しい票」として書いてみて、ルールに断られたときだけ読んで確かめる:
           読めない → ほかのスマホの票（bill_taken。締切のあとなら closed）／自分の票がある → 前の送信が届いていた（送り直し・開き直し）→ 選び直しとして書く（票は増えない）／無い → 今までどおり票だけを書く */
      const lv = live.votes[vid];
      if (lv && lv.owner !== uid()) throw takenErr();
      let mine = lv && lv.owner === uid() ? lv : null, devSame = false, v;
      const deniedCheck = async () => { const r2 = data(await doc(COL.races, r.id).get().catch(() => null)); if (r2 && r2.status === 'upcoming' && now() < r2.closeAt) return takenErr(); return E(409, 'closed', '締め切りました', { openId: openId() }); };
      try {
        if (mine) { await ref.update(patch); v = Object.assign(mine, patch); }
        else {
          v = { vid, raceId: r.id, storeId: sid, bill: c.bill, nick: c.nick, first: c.first, second: c.second, owner: uid(), votedAt: t, updatedAt: t, test: !!(r.test || (st.settings && st.settings.test)) };
          const pre = bonusPrefetch(r, sid, c.bill, v.test); // 「もう1票」が出せるかの読み取りを、書き込みと同時に
          /* 本物のレースの 1 票目は、端末のリスト（derbyDevices/<uid>）も同じ書き込みで（2026-10-27。端末のリストを作らないまま「初めて」でいる道をふさぐ＝ルールは 2 票目のときに端末のリストがあることを見る）。
             端末のリストの書き方が合わなかった（ほかのタブで書いた・古いルール）ときは、票だけを書いて、あとで今までどおり書く */
          const dev = v.test ? 'err' : await myDevice(), pl = dev === 'err' ? null : Core.devicePlan(dev, r.id, sid, t);
          let denied = false;
          try {
            if (pl) {
              const dref = doc(COL.devices, uid()), b = db.batch(); b.set(ref, v); if (pl.create) b.set(dref, pl.create); else b.update(dref, pl.update);
              try { await b.commit(); devCache = pl.create ? pl.create : Object.assign({}, dev, pl.update); devSame = true; }
              catch (e1) { if (!(e1 && e1.code === 'permission-denied')) throw e1; devCache = undefined; await ref.set(v); }
            } else await ref.set(v);
          } catch (e2) { if (!(e2 && e2.code === 'permission-denied')) throw e2; denied = true; }
          if (denied) { // 断られた: 読んで確かめる
            let cur = null;
            try { cur = data(await ref.get()); } catch (e3) { if (e3 && e3.code === 'permission-denied') throw await deniedCheck(); throw mapErr(e3); }
            if (!cur || cur.owner !== uid()) throw await deniedCheck(); // 票が無いのに断られた（締切・投票の前など）
            mine = cur;
            try { await ref.update(patch); } catch (e4) { if (e4 && e4.code === 'permission-denied') throw await deniedCheck(); throw mapErr(e4); }
            v = Object.assign(mine, patch);
          } else await pre;
        }
      } catch (e) {
        if (e && e.status) throw e;
        if (e && e.code === 'permission-denied') throw await deniedCheck();
        throw mapErr(e);
      }
      if (live.votes[vid]) live.votes[vid] = v; // 見張り中の写しだけ直す（見張っていない票は写しを持たない＝決める係の書いた当たりの印を見落とさない）
      if (!mine && !v.test && !devSame) await touchDevice(r, sid, t); // 端末のリスト（本物のレースの 1 票目だけ。同じ書き込みで書けなかったときだけ）
      const pr = await pairOf(v, mine ? await readVote(vid + '~2') : null, r, mine ? undefined : []); // 新しい 1 票目に 2 票目・追加の券は無い（番号を空けると全部消える）
      return { vote: pr.vote, vote2: pr.vote2, bonus: pr.bonus, stamp: pr.stamp, ask: pr.ask, extra: pr.extra, bpt: pr.bpt, key: 'uid', race: raceOut() };
    }
    async function voteBundle(v, rHint) {
      const r = rHint && rHint.id === v.raceId && rHint.status === 'upcoming' ? rHint : await raceFor(v.raceId);
      let p = null;
      if (r && r.status === 'done' && v.payoutId) { p = live.payouts[v.payoutId] || null; if (!p) { try { p = data(await doc(COL.payouts, v.payoutId).get()); } catch (e) { p = null; } } }
      return { r, p: effPay(p) };
    }
    // 自分の票の組 → { vote（1 票目）, vote2（初参加ボーナスの 2 票目 | null）, bonus, race }。vid は 2 票目の id でもよい
    async function myVote(vid) {
      await ready();
      const base = Core.baseVid(vid);
      let v = live.votes[base] || null;
      if (!v) { try { v = data(await doc(COL.votes, base).get()); } catch (e) { v = null; } }
      if (!v || v.owner !== uid()) throw E(404, 'no_vote', '票が見つかりません（番号を空けられたか、別のスマホの票です）');
      const v2 = live.watch2[base] ? live.votes[base + '~2'] || null : await readVote(base + '~2'); // 見張っていれば写しが正しい（読まない）
      const xs = live.watch2[base] && live.xs[base] ? live.xs[base]() : undefined; // 見張っていれば追加の券の写しが正しい（読まない）
      const pr = await pairOf(v, v2 && v2.owner === uid() ? v2 : null, undefined, xs);
      return { vote: pr.vote, vote2: pr.vote2, bonus: pr.bonus, stamp: pr.stamp, ask: pr.ask, extra: pr.extra, bpt: pr.bpt, race: Core.publicRace(pr.r, { role: 'phone', store: v.storeId }) };
    }
    // 受け取りの確かめ（取引の中。スタッフ・お客さんのスライド共通）
    function claimCheck(s, rr, names) {
      if (!s) throw E(404, 'no_payout', '当たりが見つかりません');
      if (s.revealAt > now()) throw E(409, 'not_revealed', 'まだ結果の発表前です');
      if (s.status === 'void') throw E(409, 'void', 'このレースは取り消しになりました');
      if (s.status === 'expired' || (s.status === 'unpaid' && s.expireAt && now() >= s.expireAt)) throw E(409, 'expired', '受け取りの期限が切れています（営業日が変わったので無効）', { payout: Core.payoutView(s, names, true) });
      if (s.status === 'paid') throw E(409, 'already_paid', 'もう受け取り済みです（' + Core.fmtTime(s.paidAt) + '）', { payout: Core.payoutView(s, names, true) });
      if (rr && rr.refunded) throw E(409, 'void', 'このレースは取り消しになりました');
    }
    // お客さんのスマホのスライドで「受け取った」（持ち主だけ。ルール: owner == uid・発表のあと・期限の前・unpaid → paid・paidVia 'self'）
    async function claimSelf(vid) {
      await ready();
      const got = await myVote(vid), v = got.vote, race0 = got.race;
      if (!race0 || race0.status !== 'done') throw E(409, 'not_revealed', 'まだ結果の発表前です');
      if (v.test) throw E(409, 'test_race', 'テストなので受け取りはありません');
      const raw = live.votes[vid] || data(await doc(COL.votes, vid).get());
      if (!raw || !raw.payoutId) throw E(409, 'no_win', 'この票は当たりではありません');
      const ref = doc(COL.payouts, raw.payoutId), names = storeNameOf(await getStores().catch(() => null));
      try {
        const p = await db.runTransaction(async (tx) => {
          const s = data(await tx.get(ref)), rr = s ? data(await tx.get(doc(COL.races, s.raceId))) : null;
          claimCheck(s, rr, names);
          const patch = { status: 'paid', paidAt: now(), paidBy: uid(), paidVia: 'self' };
          tx.update(ref, patch); return Object.assign(s, patch);
        });
        live.payouts[p.pid] = p;
        return { payout: Core.payoutView(p, names, true), vote: Core.voteView(raw, race0, p) };
      } catch (e) { throw mapErr(e); }
    }

    /* ---------- スタッフ ---------- */
    let staffOk = null; // `${store}|${pin}`
    let staffTryMem = false; // この端末で試しの札が書けたことがあるか（localStorage が使えないとき。2026-12-05）
    const staffTryOkGet = () => { if (staffTryMem) return true; try { return typeof localStorage !== 'undefined' && localStorage && localStorage.getItem('casa.derbyStaffTryOk') === '1'; } catch (e) { return false; } };
    const staffTryOkSet = () => { staffTryMem = true; try { if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem('casa.derbyStaffTryOk', '1'); } catch (e) { /* このページの間だけ */ } };
    async function staffEnsure(pin) {
      await ready();
      const k = store + '|' + pin; if (staffOk === k) return;
      /* 2026-12-05 セキュリティ（PIN の総当たりよけ。見直し 2 回目で順番を変えた）:
         ① まず今までどおり登録（derbyStaff/<自分>）。今の決まりでも、決まりの下書き sec-draft3 でも、「店と PIN が今と同じ」登録し直しは札なしで通る
            （画面の見直し staff.js の wins・権限エラーのあとの登録し直しが、だれかが札を書き続けても止まらない）。
         ② 断られたら、店ごとの「試しの札」derbyStaffTry/<店>（自分の uid・打った PIN・サーバーの時刻）を書いてからもう一度（sec-draft3 を貼ったあとの新しい登録・PIN が変わったとき）。
            札は店ごとに 3 秒に 1 回＝1 店 1 時間 1,200 回まで。今の決まりでは札は断られる（無視）。
         ③ 札も登録も断られ、この端末で前に札が書けたことがあるときだけ、3.2 秒あけて札からもう 1 回（4 回目。下） */
      const tryTag = () => doc(COL.staffTry, store).set({ uid: uid(), pin: String(pin || ''), at: FieldValue.serverTimestamp() }).then(() => true, () => false);
      const enroll = () => doc(COL.staff, uid()).set({ storeId: store, pin: String(pin || ''), at: now() });
      const denied = (e) => { if (e && e.code === 'permission-denied') return true; throw mapErr(e); };
      try { await enroll(); staffOk = k; return; } catch (e) { denied(e); }
      /* 2026-12-05 4 回目（訂正後）: 札も登録も断られ、かつこの端末で前に札が書けたことがある（決まりを貼ったあと＝同じ店のだれかが 3 秒以内に試した）ときだけ、3.2 秒待って 1 回やり直す。
         今の本番の決まりでは札は一度も書けない＝印が付かない → 待たずにすぐ「ちがいます」（b266 と同じ速さ）。札が書けたのに登録が断られた＝番号まちがい → すぐ「ちがいます」。
         印は localStorage casa.derbyStaffTryOk（casa SLOT の js/phoneswitch.js と同じ名前。使えない端末はこのページの間だけ覚える） */
      for (let n = 0; ; n++) {
        const tagged = await tryTag(); if (tagged) staffTryOkSet();
        try { await enroll(); staffOk = k; return; }
        catch (e) {
          denied(e);
          if (tagged || n >= 2) throw E(401, 'bad_pin', '暗証番号がちがいます'); // 5 回目: 札が書けて登録が断られた＝PIN ちがい → すぐ。札が断られた（同じ店のだれかが 3 秒以内に試した）→ 初めての端末でも 3.2 秒あけて 2 回までやり直す（新しい決まりは 21:00 から本番）
          await new Promise((res) => setTimeout(res, 3200));
        }
      }
    }
    async function staffLogin(pin) { await staffEnsure(pin); const s = (await getStores()).find((x) => x.id === store); return { ok: true, id: store, name: s ? s.name : store }; }
    async function addLog(entry, tx) {
      const t = now(), pub = await getPublic();
      const ref = entry._id ? doc(COL.logs, entry._id) : db.collection(COL.logs).doc();
      const row = Object.assign({ at: t, date: Core.bizDate(t, pub.dayStartHour), cal: Core.dateStr(t) }, entry); delete row._id;
      Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);
      if (tx) tx.set(ref, row); else await ref.set(row);
    }
    async function readPayoutAsStaff(code) {
      const pid = Core.parseCode(code).id;
      let p; try { p = data(await doc(COL.payouts, String(pid || '')).get()); } catch (e) { if (e && e.code === 'permission-denied') { staffOk = null; throw E(403, 'wrong_store', 'ほかの店舗の当たりか、見つからないか、まだ結果の発表前です'); } throw mapErr(e); }
      if (!p) throw E(404, 'no_payout', '当たりが見つかりません');
      return p;
    }
    async function staffPayout(pin, code) { await staffEnsure(pin); const p = effPay(await readPayoutAsStaff(code)); return { payout: Core.payoutView(p, storeNameOf(await getStores()), p.revealAt <= now()) }; }
    // スタッフのスマホの「今日の当たり一覧」から「渡した」（ルール: その店のスタッフ・発表のあと・期限の前・unpaid → paid・paidVia 'staff'）
    async function claim(pin, code) {
      await staffEnsure(pin);
      const p0 = await readPayoutAsStaff(code), ref = doc(COL.payouts, p0.pid), names = storeNameOf(await getStores());
      if (p0.storeId !== store) throw E(403, 'wrong_store', 'ほかの店舗の当たりです（' + names(p0.storeId) + '）');
      try {
        const p = await db.runTransaction(async (tx) => {
          const s = data(await tx.get(ref)), rr = s ? data(await tx.get(doc(COL.races, s.raceId))) : null;
          claimCheck(s, rr, names);
          const patch = { status: 'paid', paidAt: now(), paidBy: uid(), paidVia: 'staff' };
          tx.update(ref, patch); const done = Object.assign(s, patch);
          await addLog(Object.assign({ _id: 'paid_' + s.pid }, { type: 'paid', via: 'staff', storeId: s.storeId, bill: s.bill, nick: s.nick, amount: s.amount, combo: s.combo || null, vid: s.vid || null, pid: s.pid, raceId: s.raceId }), tx);
          return done;
        });
        return { payout: Core.payoutView(p, names, true) };
      } catch (e) { throw mapErr(e); }
    }
    // 今日の当たり一覧（その店・営業日・発表済み）。まだ渡していない人が上
    async function wins(pin, o) {
      await staffEnsure(pin); o = o || {};
      const pub = await getPublic(), date = o.date || Core.bizDate(now(), pub.dayStartHour), names = storeNameOf(await getStores());
      try {
        const q = await db.collection(COL.payouts).where('storeId', '==', store).where('revealed', '==', true).where('day', '==', date).get();
        return { date, wins: Core.sortWins(q.docs.map((d) => Core.payoutView(effPay(d.data()), names, true))) };
      } catch (e) { throw mapErr(e); }
    }
    // 番号を空ける: いまのレース（投票中か投票前）のその会計番号の票を消す（ルール: その店のスタッフ・締切の前）
    async function release(pin, billIn, raceId) {
      await staffEnsure(pin);
      const bill = Core.cleanBill(billIn), t = now();
      const r = raceId ? data(await doc(COL.races, String(raceId)).get()) : Core.currentRaceFor(await getRaces(true), store, t);
      if (!r || !Core.visibleTo(r, store)) throw E(409, 'no_open_race', 'いま投票できるレースがありません');
      if (!Core.canVote(r, store)) throw Core.notMyStore(r, storeNameOf(await getStores())); // 見るだけの店に票は無い（2026-10-26）
      if (r.status !== 'upcoming' || t >= r.closeAt) throw E(409, 'closed', '締め切ったレースの票は消せません');
      const vid = Core.voteId(r.id, store, bill), ref = doc(COL.votes, vid), ref2 = doc(COL.votes, vid + '~2');
      try {
        const v1 = data(await ref.get()), v2 = data(await ref2.get()), v = v1 || v2; // 初参加ボーナスの 2 票目も一緒に消す（使った印 derbyBonus は残る）
        if (!v) return { ok: true, released: false, vid, raceId: r.id, bill };
        /* 追加の券（2026-11-18）: 1 枚ずつ「券を消す・持ち主の BPT の spent を 100 減らす（refund ＝ その券の id）」を 1 回の書き込みで（置き場の決まりが確かめる）。1 票目より先に消す */
        for (let k = Core.extraCount(v1); k >= 1; k--) {
          const xr = doc(COL.votes, Core.extraVid(vid, k)), x = data(await xr.get()); if (!x) continue;
          const wantBack = !!(x.owner && !x.test && x.bptBack !== true);
          const drop = (withBack) => { const bx = db.batch(); bx.delete(xr); if (withBack) bx.update(doc(COL.bpt, x.owner), { spent: FieldValue.increment(-Core.BPT_PER_TICKET), refund: x.vid }); return bx.commit(); };
          /* 持てる BPT の上限 3,000（2026-11-20 夜）: 戻すと残りが 3,000 を超える・もう戻す分が無い（週が変わった）ときは、置き場の決まりが BPT の戻しを断る。
             そのときは券だけ消す（番号を空けるのは止めない。スタッフはお客さんの BPT を読めないので、断られてから券だけ消す） */
          try { await drop(wantBack); } catch (e) { if (!(wantBack && e && e.code === 'permission-denied')) throw e; await drop(false); }
        }
        const b = db.batch(); if (v1) b.delete(ref); if (v2) b.delete(ref2);
        const SR = v2 && v2.stamp === true && v2.owner ? Core.stampOf(await getPublic()) : null;
        if (SR && SR.on) b.update(doc(COL.stamps, v2.owner), { spent: FieldValue.increment(-SR.cost), refund: vid + '~2' }); // スタンプラリー: スタンプで入れた 2 票目が消える → 使った数を戻す（2026-11-02。オフにしたあとは戻さない）
        b.set(doc(COL.logs, 'rel_' + vid.replace(/[^A-Za-z0-9_-]/g, '_') + '_' + t), { at: t, date: Core.bizDate(t, (await getPublic()).dayStartHour), cal: Core.dateStr(t), type: 'release', storeId: store, bill, nick: v.nick, combo: Core.comboOf(v), vid, raceId: r.id });
        await b.commit();
        if (v2 && v2.ask === true && v2.owner) { try { await doc(COL.ask, v2.owner).update({ use: FieldValue.delete() }); } catch (e) { /* 戻せなくても番号を空けるのは止めない */ } } // 入れてほしいドリンクの 2 票目が消えた → もう 1 回使える（2026-12-07）
        return { ok: true, released: true, vid, raceId: r.id, bill };
      } catch (e) { throw mapErr(e); }
    }
    async function next(pin) {
      await staffEnsure(pin);
      const ref = doc(COL.stores, store);
      try { const seq = await db.runTransaction(async (tx) => { const s = data(await tx.get(ref)); const n = (s.nextSeq || 0) + 1; tx.update(ref, { nextSeq: n }); return n; }); return { nextSeq: seq }; }
      catch (e) { throw mapErr(e); }
    }
    /* テレビのゲーム（2026-10-19）: その店のスタッフが自分の店の settings.tvGame と derbySwitch/tv.<店舗ID> だけを 1 回の書き込みで（ルール: staffOf・ほかの設定は書けない） */
    async function tvGame(pin, game) {
      await staffEnsure(pin);
      const g = game === 'derby' ? 'derby' : 'slot';
      const write = async () => { const b = db.batch(); b.update(doc(COL.stores, store), { 'settings.tvGame': g }); b.set(doc(COL.tvSwitch, 'tv'), { [store]: g }, { merge: true }); await b.commit(); return { store, tvGame: g }; };
      try { return await write(); }
      catch (e) {
        if (!(e && e.code === 'permission-denied')) throw mapErr(e);
        staffOk = null; await staffEnsure(pin); // 管理画面で PIN が変わった → ここで「PIN がちがう」（bad_pin）になる。登録し直せたら 1 回だけやり直す
        try { return await write(); } catch (e2) { throw mapErr(e2); }
      }
    }
    /* テレビの画質（2026-10-19）: その店のスタッフが自分の店の settings.tvQuality だけを書く（'' ＝標準・'auto' ＝なめらか優先・'max' ＝きれい優先。ルール: staffOf・tvQualityOnly）。
       テレビはいつもの状態（settings.tvQuality）で気づいて読み込み直す（v2/tvswitch.js） */
    async function tvQuality(pin, quality) {
      await staffEnsure(pin);
      const q = Core.tvQualityOf({ tvQuality: quality });
      if (quality !== q) throw E(400, 'bad_quality', 'さらになめらか・なめらか優先・標準・きれい優先から選んでください');
      const write = async () => { await doc(COL.stores, store).update({ 'settings.tvQuality': q }); storesCache = null; return { store, tvQuality: q }; };
      try { return await write(); }
      catch (e) {
        if (!(e && e.code === 'permission-denied')) throw mapErr(e);
        staffOk = null; await staffEnsure(pin); // 管理画面で PIN が変わった → bad_pin。登録し直せたら 1 回だけやり直す
        try { return await write(); } catch (e2) { throw mapErr(e2); }
      }
    }
    async function logs(pin, o) {
      await staffEnsure(pin); o = o || {};
      const pub = await getPublic(), date = o.date || Core.bizDate(now(), pub.dayStartHour);
      const q = await db.collection(COL.logs).where('storeId', '==', store).where('date', '==', date).get();
      const list = q.docs.map((d) => d.data()).filter((l) => !o.bill || l.bill === String(o.bill)).sort((a, b) => b.at - a.at);
      return { logs: list, byBill: Core.sumBill(list) }; // 額とリングバウンティを分けて集計（core.js）
    }

    /* ---------- 決める処理（決める係のテレビとマスターが使う。何度呼んでも同じ） ---------- */
    let secretCache = null, secretAt = 0, secretUn = null, secretLive = false;
    /* 2026-11-25 読み取りの枠: 進行役のテレビ（見回りが動いている間）は裏の設定を見張る＝変わった時だけ読む（前は 30 秒ごとに読み直し＝1 日約 2,900 回）。
       見張りが切れた・見回りの外（管理画面・試験の手回し）は今までどおり 30 秒おぼえる */
    const secretOf = (s) => ({ tuning: Core.tuningOf((s && s.tuning) || {}), /* 以前のデータ（shiftWidth だけ）も読める */ timetable: (s && s.timetable) || { rules: [] }, salt: (s && s.salt) || 'nosalt' });
    function secretListen() {
      let run = false; try { run = decider.running; } catch (e) { return; } // 作る途中（decider がまだ無い）に呼ばれても落ちない
      if (secretUn || !run) return;
      try { secretUn = doc(COL.config, 'secret').onSnapshot((sn) => { if (!decider.running) return; secretCache = secretOf(data(sn)); secretAt = local(); secretLive = true; }, () => { secretUn = null; secretLive = false; }); } catch (e) { secretUn = null; secretLive = false; }
    }
    function secretUnlisten() { if (secretUn) { try { secretUn(); } catch (e) { /* noop */ } } secretUn = null; secretLive = false; }
    async function secretConfig(force) {
      secretListen();
      if (!force && secretCache && ((secretLive && secretUn) || local() - secretAt < 30000)) return secretCache;
      const s = data(await doc(COL.config, 'secret').get());
      secretAt = local(); secretCache = secretOf(s);
      return secretCache;
    }
    // 管理画面で許可したテレビ（2026-11-21 G1。derbyConfig/secret の tvOk）: { <uid>: { store, at } }。読めなければ {}（＝どのテレビも自動では予備にしない）
    async function tvOkMap() { try { const s = data(await doc(COL.config, 'secret').get()) || {}; return s.tvOk && typeof s.tvOk === 'object' ? s.tvOk : {}; } catch (e) { return {}; } }
    /* 店ごとの「いまの状態」: その店に見えるレース（30 分前より後・まだ終わっていないもの）を、スマホに見せてよい項目だけで。
       結果（result）と当たった人（winners）は発表後（done）だけ。目標額・決定の中身は入れない。中身が変わったときだけ書く */
    const LIVE_KEYS = ['id', 'storeId', 'storeIds', 'at', 'openAt', 'voteSec', 'closeAt', 'runAt', 'revealAt', 'endAt', 'status', 'dist', 'weather', 'surface', 'horses', 'tune', 'odds', 'exacta', 'tenkai', 'refunded', 'refundedAt', 'day', 'gateSec', 'postSec', 'resultSec', 'test', 'photo', 'photo2', 'big', 'bigName']; /* big・bigName: ビッグレース（2026-11-11） */ /* storeIds: 投票できる店（null ＝ 全店。2026-10-26。スマホが canVote を見るのに要る） */
    function liteRace(r) { const o = {}; LIVE_KEYS.forEach((k) => { if (r[k] !== undefined) o[k] = r[k]; }); if (o.status === 'closing') o.status = 'closed'; if (!o.big) { delete o.big; delete o.bigName; } if (o.tune) o.tune = Core.publicTune(o.tune); if (r.status === 'done') { o.result = Core.publicResult(r.result) || null; o.winners = r.winners || []; o.photo = !!r.photo; o.photo2 = !!r.photo2; } return o; } /* 2026-11-21: 払い戻し率（tune.payoutRate）・自然にその順になったかの印（result.natural）は写さない（前の版で作ったレースの記録に残っていても） */
    const liveKeys = {};
    async function publishLive(races) {
      const stores = await getStores(), pub = await getPublic(), t = now(), from = t - 30 * 60000;
      if (!UP.mode && (!countsCache || (role !== 'tv' && !(live.subs > 0)))) /* 2026-12-12 停止: 管理画面の覚えが古いと、保存のたびに配られているモード（停止・最低限）を消していた → 見張っていない管理画面は書く前に毎回 1 件読み直す */ { try { const c = await withTimeout(doc(COL.counts, 'live').get(), READ_MS, 'counts'); countsCache = c.exists ? c.data() : {}; } catch (e) { /* 読めなければふつう */ } } // 管理画面から書くとき: 配られているモード（um）を消さない（2026-11-25）
      const sinfo = stores.map((x) => ({ id: x.id, name: x.name, settings: x.settings || {}, order: x.order || 0 }));
      const pubLite = Core.publicTuning(pub);
      for (const st of stores) {
        const list = races.filter((r) => Core.visibleTo(r, st.id) && (r.at >= from || r.status !== 'done')).sort((a, b) => a.at - b.at).map(liteRace);
        const um = usageMode(), body = Object.assign({ store: st.id, stores: sinfo, pub: pubLite, races: list }, um !== 'normal' ? { um } : {}), key = JSON.stringify(body); // um: 読み取りの枠のモード（2026-11-25。ふつうのときは項目なし）
        if (liveKeys[st.id] === key) continue;
        await doc(COL.live, st.id).set(Object.assign({ at: t }, body)); liveKeys[st.id] = key;
      }
    }
    async function publishWith(changed) {
      try { const base = live.races || await getRaces(true); await publishLive(base.filter((x) => x.id !== changed.id).concat([changed])); } catch (e) { /* 次の見回りで直る */ }
    }
    /* まんべんなく出走（2026-10-31。Core.freshPick）: このレースより前のレースを新しい順に読んで、本物のレースの馬名を返す。読めなければ null（＝今までどおりの抽選。レースは止めない） */
    async function recentHorsesFor(at) {
      try { const q = await db.collection(COL.races).where('at', '<', at).orderBy('at', 'desc').limit(Core.FRESH_RACES + 10).get(); return Core.recentHorseNames(q.docs.map((d) => d.data()), at); } catch (e) { return null; }
    }
    async function writeRace(entry, sc, opt) {
      opt = Object.assign({}, opt);
      if (opt.recent === undefined) opt.recent = await recentHorsesFor(entry.at);
      const built = Core.buildRace(Engine, Outcome, entry, sc.tuning, sc.salt, now(), Object.assign({ bigNames: sc.timetable && sc.timetable.bigNames }, opt)); /* bigNames: ビッグレースの名前（2026-11-11） */
      const r = built.race;
      const b = db.batch();
      b.set(doc(COL.races, r.id), Object.assign({}, r, { openAtTs: Ts(r.openAt), closeAtTs: Ts(r.closeAt), runAtTs: Ts(r.runAt), revealAtTs: Ts(r.revealAt) }));
      b.set(doc(COL.secrets, r.id), Object.assign({}, built.secret, { day: r.day }));
      await b.commit();
      await publishWith(r);
      return r;
    }
    const CHUNK = 150; // 1 回の取引で書くのは 500 件まで（Firestore の上限）。当たり 1 件 = 当たり・票の 2 件
    /* 直近の当たり端末（2026-10-31。Core.recentWinners。模擬クラウドの server.js の recentWinners と同じ答え）: 決める係だけが読める（ルールはもとのまま）。
       レース（derbyRaces）を at の新しい順に n＋10 件ずつ（6 日前まで・6 回まで。Core.NOREPEAT_PAGE_EXTRA・NOREPEAT_PAGES）読み、数えるレースが n 本そろったら、その当たり（derbyPayouts。raceId を 10 件ずつ）を読む。
       ページの境目は「at が同じかそれより前」で読み直す（同じ時刻のレースを落とさない。読んだものは id で 1 回だけ）。1 回の決め方の中だけで使う（覚えておかない） */
    async function recentWinnersFor(r, n) {
      const lo = r.at - Core.NOREPEAT_LOOKBACK_MS, L = n + Core.NOREPEAT_PAGE_EXTRA, seen = {}, list = [];
      let cur = r.at, strict = true;
      for (let page = 0; page < Core.NOREPEAT_PAGES; page++) {
        const docs = (await db.collection(COL.races).where('at', strict ? '<' : '<=', cur).where('at', '>=', lo).orderBy('at', 'desc').limit(L).get()).docs.map((d) => d.data());
        let added = 0; docs.forEach((x) => { if (x && x.id && !seen[x.id]) { seen[x.id] = 1; list.push(x); added++; } });
        if (Core.recentRaces(list, r, n).length >= n || docs.length < L || !added) break;
        cur = docs[docs.length - 1].at; strict = false;
      }
      const ids = Core.recentRaces(list, r, n).map((x) => x.id), pays = [];
      for (let i = 0; i < ids.length; i += 10) (await db.collection(COL.payouts).where('raceId', 'in', ids.slice(i, i + 10)).get()).docs.forEach((d) => pays.push(d.data()));
      return Core.recentWinners(list, pays, r, n);
    }
    /* 5 回目の穴探し（2026-12-05）: LINE ログインを使っているか（v2/config.js の DERBY_LINE。急いで匿名に戻す日は null ＝ false）。true のとき、LINE の形でない持ち主の票は
       当たりを選ぶときに数えない（Core.decideRace の capOpt.line。裏の設定 winCapLine: false でも止められる）。試験は env.lineGate で差し替える */
    const capLine = () => (env.lineGate !== undefined ? !!env.lineGate : !!(typeof self !== 'undefined' && self.DERBY_LINE && self.DERBY_LINE.liffId && self.DERBY_LINE.loginUrl));
    async function decideRace(raceId, actor) {
      const ref = doc(COL.races, raceId), t = now(), key = randId('k', 12);
      const claimed = await db.runTransaction(async (tx) => {
        const r = data(await tx.get(ref)); if (!r) return null;
        const can = (r.status === 'upcoming' && r.closeAt <= t) || (r.status === 'closing' && (r.closingAt || 0) < t - CLOSING_STALE_MS);
        if (!can) return null;
        tx.update(ref, { status: 'closing', closingBy: actor || uid(), closingAt: t, closingKey: key }); return r;
      });
      if (!claimed) return null;
      const r = claimed, sc = await secretConfig(), secret = data(await doc(COL.secrets, raceId).get()) || { payoutTarget: 0, scope: 'all', comboProb: null };
      // 直近の当たり端末（2026-10-31）: 調整がオンで本物のレースのときだけ、票と一緒に読む。読めなければ決まりを使わずに決める（レースは止めない。decision.noRepeat.error）
      const NR = Core.noRepeatOf(sc.tuning);
      const [vq, recent] = await Promise.all([db.collection(COL.votes).where('raceId', '==', raceId).get(), NR.on && !r.test ? recentWinnersFor(r, NR.races).catch((e) => ({ error: (e && (e.code || e.message)) || 'error' })) : null]);
      const votes = vq.docs.map((d) => d.data());
      const day = r.day || Core.bizDate(r.at, sc.tuning.dayStartHour), st = data(await doc(COL.stats, day).get());
      const d = Core.decideRace(Engine, Outcome, r, secret, votes, sc.tuning, sc.salt, now(), (st && st.committed) || 0, recent, (st && st.dw) || null, { line: capLine() }); /* dw: その営業日に当たったレースの数（持ち主ごと。案A 2026-12-05。もう読んでいる集計の書類＝読み取りは増えない） */ /* ビッグレース（2026-11-11）: 上限は bigCap（Core.effectiveCap）。committed は ふだんのレースの分だけ */
      if (d.decision.noRepeat) logD([now(), 'norepeat ' + raceId + ' ' + (d.decision.noRepeat.error ? 'error ' + d.decision.noRepeat.error : 'devices=' + d.decision.noRepeat.devices + ' recent=' + d.decision.noRepeat.recent)]); // 直近の当たり端末（記録は derbyRaceSecrets の decision）
      if (d.decision.manyBills) logD([now(), 'many_bills ' + raceId + ' ' + d.decision.manyBills.map((x) => x.dev + ':' + x.bills).join(',')]); // 1 台で番号が多いスマホ（2026-10-27。決め方に数えない。記録は derbyRaceSecrets の decision と当たりの flag）
      const exp = Core.expireAtFor(Math.max(r.at, d.revealAt), sc.tuning.dayStartHour);
      const mine = (x) => !!x && x.status === 'closing' && x.closingKey === key;
      /* 上限のため返還する追加の券（2026-11-20。Core.decideRace の bptBack）: 当たりを書く前に、券に bptBack の印を付けて BPT を戻す。
         取引の中で印を確かめるので、決め直し（止まって復帰）でも 2 回は戻さない。印の付いた券は決め方に数えない（Core.decideRace）。進行役のテレビは 3 枚ずつ（決まりの中の読み取りの上限） */
      if (d.bptBack && d.bptBack.length) {
        const BK = cap(100, 3);
        for (let i = 0; i < d.bptBack.length; i += BK) {
          const part = d.bptBack.slice(i, i + BK);
          const okb = await db.runTransaction(async (tx) => {
            const rc = data(await tx.get(ref)); if (!mine(rc)) return false;
            const vs = []; for (const x of part) vs.push(data(await tx.get(doc(COL.votes, x.vid))));
            const need = {}; vs.forEach((v) => { if (v && v.bptBack !== true && v.owner) need[v.owner] = (need[v.owner] || 0) + 1; });
            const owners = Object.keys(need), bds = []; for (const o of owners) bds.push(data(await tx.get(doc(COL.bpt, o))));
            const split = {}; owners.forEach((o, j) => { const ns = bds[j] ? Core.bptBackSpent(bds[j], need[o], rc && rc.at, now()) : 0; if (bds[j]) tx.update(doc(COL.bpt, o), { spent: ns }); split[o] = Core.bptBackSplit(bds[j] ? (Number(bds[j].spent) || 0) - ns : 0, need[o]); }); // 残りが 3,000 を超えるところまでは戻さない（Core.BPT_MAX）・週が違えば戻さない
            part.forEach((x, j) => { const v = vs[j]; if (v && v.bptBack !== true) tx.update(doc(COL.votes, x.vid), { bptBack: true, bptBackGot: (split[v.owner] || []).shift() || 0 }); }); // bptBackGot: その券で実際に戻った額（2026-11-21 J6）
            return true;
          });
          if (!okb) return null;
        }
        logD([now(), 'bpt back (cap) ' + raceId + ' tickets=' + d.bptBack.length]);
      }
      const list = d.payouts.map((p) => ({ p, pid: Core.pidFor(Outcome, sc.salt, raceId, p.vid, 'win') }));
      const CH = cap(CHUNK, 6); // 進行役のテレビは 1 回 15 件まで（当たり 1 件 = 2 件の書き込み＋確かめ）
      for (let i = 0; i < list.length; i += CH) { // 同じ id なので何度書いても同じ
        const part = list.slice(i, i + CH);
        const okp = await db.runTransaction(async (tx) => {
          if (!mine(data(await tx.get(ref)))) return false;
          part.forEach(({ p, pid }) => {
            tx.set(doc(COL.payouts, pid), Object.assign({}, p, { pid, day, createdAt: now(), revealed: false, revealAt: d.revealAt, revealAtTs: Ts(d.revealAt), expireAt: exp, expireAtTs: Ts(exp) }));
            /* 票の当たりの印（payoutId）はここでは書かない（2026-12-05 3 回目の点検: 持ち主のスマホ・店のスタッフが票を読むと、映像の前に当たり外れが分かった）。発表のとき（revealRace0 の markWins）に書く */
          });
          return true;
        });
        if (!okp) return null;
      }
      // 集計に使う本物の票（テストを除く）: 店ごとの数と会計番号（発表のときに集計へ足す。票を読み直さない）
      const real = votes.filter((v) => !v.test && !r.test && !Core.isExtra(v)), byStore = {}, bills = {}; // 追加の券（2026-11-18）は票の数（参加）に入れない
      real.forEach((v) => { byStore[v.storeId] = (byStore[v.storeId] || 0) + 1; bills[v.storeId + ':' + v.bill] = true; });
      /* 2026-12-05 セキュリティ（2026-11-21 の「見せない」）: スマホも読めるレース（derbyRaces）の participants.combos は人気の順番の印（Core.publicParticipants。並べ方は同じ）。
         本当の票の数は決める係だけの derbyRaceSecrets の decision.combos に（管理画面の「今日」が読む） */
      const decision = Object.assign({}, d.decision, { winnerList: d.winners, real: { total: real.length, byStore, bills }, natural: d.result.natural === true, combos: (d.participants && d.participants.combos) || {} }); // natural（自然にその順になったか）は決める係だけの所に（2026-11-21）
      const resultDoc = Object.assign({ raceId, runAt: d.runAt, runAtTs: Ts(d.runAt), revealAt: d.revealAt }, d.result); delete resultDoc.natural; // スマホも読める derbyResults には書かない。確定演出（cues）は残す（テレビがゲートインの前に読む）
      const pubPart = Core.publicParticipants ? Core.publicParticipants(d.participants) : d.participants;
      const fin = await db.runTransaction(async (tx) => {
        if (!mine(data(await tx.get(ref)))) return false;
        const cnt0 = data(await tx.get(doc(COL.counts, 'live'))) || {};
        tx.set(doc(COL.results, raceId), resultDoc);
        tx.set(doc(COL.secrets, raceId), { decision }, { merge: true });
        tx.update(ref, { status: 'decided', runAt: d.runAt, runAtTs: Ts(d.runAt), revealAt: d.revealAt, endAt: d.endAt, revealAtTs: Ts(d.revealAt), photo: d.photo, photo2: d.photo2, participants: pubPart, decidedAt: now(), wm: false /* 当たりの印はまだ（発表で true。2026-12-05 4 回目） */ });
        const dwInc = {}; if (!r.test && typeof Core.winOwners === 'function') Core.winOwners(d.payouts).forEach((o) => { dwInc[o] = FieldValue.increment(1); }); // 案A（2026-12-05）: このレースで当たった人をその日の数に 1 ずつ
        tx.set(doc(COL.stats, day), Object.assign({ date: day, [r.big ? 'committedBig' : 'committed']: FieldValue.increment(d.decision.paidReal || 0) }, Object.keys(dwInc).length ? { dw: dwInc } : {}), { merge: true }); /* ビッグレースの払い出しは committedBig に（1 日の上限に数えない。2026-11-11） */
        /* 参加人数（derbyCounts/live）: 締切のあとも観戦が出せるよう、決めたときの人数（順番の印つき）を残す。3 時間より前のレースの分は消す（2026-12-05 3 回目の点検）。
           前は消していたが、当たった票に印を書いた見張りの通知で直後に書き戻され（観戦はそれで人数を出していた）、書き戻しは消えずにたまっていた。印は発表のときに移したので、ここで書く */
        const cu = { [raceId]: pubPart }; Object.keys(cnt0).forEach((k) => { if (k === raceId || k.charAt(0) === '_') return; const at = typeof Outcome.raceTimeOf === 'function' ? Outcome.raceTimeOf(k) : null; if (at != null && at < now() - 3 * 3600000) cu[k] = FieldValue.delete(); });
        tx.set(doc(COL.counts, 'live'), cu, { merge: true });
        return true;
      });
      if (!fin) return null;
      const patch = { status: 'decided', runAt: d.runAt, revealAt: d.revealAt, endAt: d.endAt, photo: d.photo, photo2: d.photo2, participants: pubPart };
      await publishWith(Object.assign({}, r, patch));
      return Object.assign({}, r, patch, { result: d.result, decision: Object.assign({}, d.decision, { natural: decision.natural, combos: decision.combos }) });
    }
    async function commitChunks(writes) { // [ (b) => void ] を 400 件ずつ batch で（同じ id への書き込みなので、何度やっても同じ）。進行役のテレビは 15 件ずつ
      const n = cap(400, 15);
      for (let i = 0; i < writes.length; i += n) { const b = db.batch(); writes.slice(i, i + n).forEach((w) => w(b)); await b.commit(); }
    }
    /* 票の当たりの印（payoutId）を書く（2026-12-05 3 回目の点検で、決めたとき → 発表のときへ移した）。当たりの書類（derbyPayouts）の pid・vid をそのまま使う
       （計算し直さない＝古い版の決める係が作った当たりでも同じ id）。同じ値を何度書いても同じ。票が無い（消えた）ものは飛ばす。
       レースの目印 wm（2026-12-05 4 回目）: 新しい版が決めたレースは wm: false、発表で印を書いたら同じ取引で wm: true。
       古い版の決める係（印を書かない）が発表したレースは wm: false のまま残る → 見回り（markRecent）が「wm が false の発表済み」だけ印を書き足して wm: true に
       （時間の区切りなし。古い版が決めたレースは決めたときに印があるので wm が無い＝見ない。書き直しは 1 レース 1 回） */
    async function markWins(raceId, payouts) {
      const ps = (payouts || []).filter((p) => p && typeof p.vid === 'string' && p.vid && typeof p.pid === 'string' && p.pid);
      if (ps.length) {
        try { await commitChunks(ps.map((p) => (b) => b.update(doc(COL.votes, p.vid), { payoutId: p.pid }))); }
        catch (e) { for (const p of ps) { try { await doc(COL.votes, p.vid).update({ payoutId: p.pid }); } catch (e2) { if (!(e2 && e2.code === 'not-found')) throw e2; } } }
      }
    }
    /* 遅れて決まったレース（2026-12-07。11/25 の 14:00）: 進行役が見る一覧はレースの時刻から 2 時間（WINDOW）まで。決めたあと進行役が止まり、ページを開き直したのが 2 時間より後だと、
       「決まったまま」（decided）のレースは一覧に無く、発表されずに残った。下の 5 分に 1 回の問い合わせ（wm が false）にはそのレースも入っている（新しい版は決めたときに wm: false）ので、
       そこから拾う＝読み取りは増えない。オーナー決定: 2 時間以内に見つかった分は発表（今までどおり。一覧にあるので見回りが発表する。ここで一覧の外に見つかったときも発表）、
       2 時間を過ぎて見つかった分は発表せず取り消す（管理の「取り消し」と同じ voidRace）。1 レースにつきこのページで LATE_TRY 回まで（うまくいかないレースを 5 分ごとに読み続けない） */
    /* やり直しの歯止め（2026-12-12 読み取りの枠）: 同じ対象（レース × 処理）が続けて失敗したら、やり直しの間隔を空ける。最初の 3 回は今までどおり（次の見回り）、そのあと 10 秒 → 30 秒 → 60 秒（上限）。
       止めはしない（電波や枠が戻れば自分で立ち直る）。うまくいったら数え直し。前は 2 秒ごとの見回りのたびに同じ読み取りをくり返し、1 時間で 1〜2.5 万回読んでいた（無料枠は 1 日 5 万回。12/12 に枠切れ）。
       待っている対象は、その見回りでは読まずに飛ばす（ほかのレース・ボート・配る中身は進む）。時刻は端末の時計（local）。max: 待ちの上限を短くする対象（テスト依頼の待ち） */
    const RETRY_FREE = 3, RETRY_WAITS = [10000, 30000, 60000], retries = {};
    const retryHeld = (k) => !!retries[k] && local() < retries[k].until;
    const retryFail = (k, max) => { const n = ((retries[k] && retries[k].n) || 0) + 1, w = n < RETRY_FREE ? 0 : RETRY_WAITS[Math.min(n - RETRY_FREE, RETRY_WAITS.length - 1)]; retries[k] = { n, until: local() + (max ? Math.min(w, max) : w) }; const ks = Object.keys(retries); if (ks.length > 200) ks.slice(0, 100).forEach((x) => delete retries[x]); };
    const retryOk = (k) => { if (retries[k]) delete retries[k]; };
    const retrying = async (k, fn) => { let x; try { x = await fn(); } catch (e) { retryFail(k); throw e; } retryOk(k); return x; }; // 失敗は今までどおり投げる（数えるだけ）
    const LATE_VOID_MS = 120 * 60000, LATE_TRY = 3, lateTry = {};
    async function lateDecided(r, t) {
      if ((lateTry[r.id] || 0) >= LATE_TRY) return null;
      lateTry[r.id] = (lateTry[r.id] || 0) + 1;
      try {
        if (t - r.at <= LATE_VOID_MS) return (await revealRace0(r.id)) ? 'reveal-late ' + r.id : null;
        if (r.refunded) return (await revealRace(r.id, true)) ? 'void-late ' + r.id : null; // 取り消しの印は付いたが、そのあとの「発表済みにする」が途中で止まっていた
        await voidRace(r.id); logD([now(), 'void-late ' + r.id + ' at=' + r.at]); return 'void-late ' + r.id;
      } catch (e) { logD([now(), 'late ' + r.id + ' ' + ((e && (e.code || e.message)) || e)]); return null; } // 次の問い合わせ（5 分後）でもう一度
    }
    const WM_POLL_MS = 5 * 60000; let wmAt = 0;
    async function markRecent(races, t) {
      const late = [], inList = new Set(races.map((x) => x && x.id));
      let list = races.filter((x) => x && x.status === 'done' && x.wm === false); // 手元の一覧（読み取りは増えない）
      if (t - wmAt >= WM_POLL_MS) { // 5 分に 1 回だけ、一覧の外（2 時間より前・前の進行役の間に発表された）も探す。ふだんは 0 件＝1 読み取り
        wmAt = t;
        try { const q = await withTimeout(db.collection(COL.races).where('wm', '==', false).limit(50).get(), READ_MS, 'wm'); const have = new Set(list.map((x) => x.id)); q.docs.map((d) => d.data()).forEach((x) => { if (x && x.status === 'done' && !have.has(x.id)) list.push(x); else if (x && x.id && x.status === 'decided' && x.revealAt <= t && !inList.has(x.id)) late.push(x); /* 一覧の外の「決まったまま」（2026-12-07） */ }); } catch (e) { wmAt = t - WM_POLL_MS + 60000; }
      }
      for (const r of list) {
        if (retryHeld('wm ' + r.id)) continue; // 2026-12-12 やり直しの歯止め: 書けなかったレースは間隔を空けてやり直す（前は 2 秒ごとに当たりを読み直していた）
        try { const q = await db.collection(COL.payouts).where('raceId', '==', r.id).get(); await markWins(r.id, q.docs.map((d) => d.data())); await doc(COL.races, r.id).update({ wm: true }); r.wm = true; retryOk('wm ' + r.id); } catch (e) { retryFail('wm ' + r.id); /* 次の見回りで */ }
      }
      return late;
    }
    async function revealRace(raceId, force) { const out = await revealRace0(raceId, force); if (out) await publishWith(out); return out; }
    async function revealRace0(raceId, force) {
      const ref = doc(COL.races, raceId), t = now();
      const r0 = data(await ref.get()); if (!r0 || r0.status !== 'decided' || (!force && r0.revealAt > t)) return null;
      const sc = await secretConfig(), h = sc.tuning.dayStartHour;
      const res = data(await doc(COL.results, raceId).get()), sec = data(await doc(COL.secrets, raceId).get()) || {}, dc = sec.decision || {};
      const pq = await db.collection(COL.payouts).where('raceId', '==', raceId).get(), payouts = pq.docs.map((d) => d.data());
      await markWins(raceId, payouts); // 当たりの印は発表の直前に（レースが「発表」になる前に届く＝スマホに一瞬「はずれ」が出ない）。書けなければ発表しない（次の見回りでもう一度）
      const storesAll = await getStores(true), names = storeNameOf(storesAll), day = r0.day;
      const out = await db.runTransaction(async (tx) => {
        const r = data(await tx.get(ref)); if (!r || r.status !== 'decided' || !!r.refunded !== !!r0.refunded) return null;
        const revealAt = Math.min(r.revealAt, t);
        const patch = { status: 'done', revealAt, revealedAt: t, endAt: revealAt + (r.resultSec || 300) * 1000, revealAtTs: Ts(revealAt), wm: true /* 当たりの印を書いた（上の markWins） */,
          result: res ? { winner: res.winner, second: res.second, combo: res.combo, comboOdds: res.comboOdds, order: res.order, finalExacta: res.finalExacta, finalOdds: res.finalOdds, seed: res.seed, finishTimes: res.finishTimes, winTime: res.winTime, incident: res.incident || null } : null, /* natural は写さない（2026-11-21。前の版が書いた derbyResults に残っていても） */
          winners: r.refunded ? [] : Core.winnersView(dc.winnerList || [], names),
          unpaid: r.refunded || r.test ? {} : Core.unpaidByStore(payouts, null) }; // 受け取りがまだの人（2026-11-17。発表のときは当たり全部。あとは watchUnpaid が書き直す）
        tx.update(ref, patch);
        if (!r.test) { // テストのレースは集計に入れない
          const real = dc.real || { total: 0, byStore: {}, bills: {} }, inc = { date: day, races: FieldValue.increment(1), votes: FieldValue.increment(real.total || 0), target: FieldValue.increment(Core.raceTargetSum(sec.payoutTarget, sec.scope, real.byStore)), bills: real.bills || {}, byStore: {} };
          let paid = 0; const by = {};
          payouts.forEach((p) => { if (p.status === 'void') return; paid += p.amount; by[p.storeId] = (by[p.storeId] || 0) + p.amount; });
          inc.paid = FieldValue.increment(paid);
          const voters = storesAll.map((s) => s.id).filter((s) => Core.canVote(r, s)); // 店ごとのレース数は、その店が投票できたレースだけ（2026-10-26）
          const sids = new Set(Object.keys(real.byStore || {}).concat(Object.keys(by), voters));
          sids.forEach((s) => { const bb = {}; Object.keys(real.bills || {}).forEach((k) => { if (k.indexOf(s + ':') === 0) bb[k.slice(s.length + 1)] = true; }); inc.byStore[s] = { races: FieldValue.increment(voters.includes(s) ? 1 : 0), votes: FieldValue.increment((real.byStore || {})[s] || 0), paid: FieldValue.increment(by[s] || 0), target: FieldValue.increment(sec.scope === 'store' && (real.byStore || {})[s] ? sec.payoutTarget || 0 : 0), bills: bb }; });
          tx.set(doc(COL.stats, day), inc, { merge: true });
        }
        return Object.assign(r, patch);
      });
      if (!out) return null;
      // 当たりの記録・発表の印（スタッフの一覧は revealed で探す）・受け取りの期限の直し
      const exp = Core.expireAtFor(Math.max(r0.at, t), h), ws = [];
      payouts.forEach((p) => {
        if (p.status === 'void') return;
        const patch = { revealed: true };
        if (force && p.revealAt > out.revealAt) Object.assign(patch, { revealAt: out.revealAt, revealAtTs: Ts(out.revealAt) });
        if (p.status === 'unpaid' && p.expireAt != null && p.expireAt < exp) Object.assign(patch, { expireAt: exp, expireAtTs: Ts(exp) });
        ws.push((b) => b.update(doc(COL.payouts, p.pid), patch));
        ws.push((b) => b.set(doc(COL.logs, 'win_' + p.pid), Object.assign({ at: t, date: Core.bizDate(t, h), cal: Core.dateStr(t), type: 'win', storeId: p.storeId, bill: p.bill, nick: p.nick, amount: p.amount, combo: p.combo || null, vid: p.vid || null, pid: p.pid, raceId }, p.flag ? { flag: p.flag } : {}))); // flag: 1 台で番号が多いスマホの当たり（2026-10-27）
      });
      await commitChunks(ws);
      try { await awardStamps(Object.assign({}, out, { id: raceId }), sc.tuning); } catch (e) { logD([now(), 'stamps ' + raceId + ' ' + ((e && (e.code || e.message)) || e)]); } // スタンプラリー（2026-11-02）: 付けられなくても発表は止めない
      return out;
    }
    async function expirePayouts(o) {
      o = o || {};
      const sc = await secretConfig(), today = o.today || Core.bizDate(now(), sc.tuning.dayStartHour);
      const q = await db.collection(COL.payouts).where('status', '==', 'unpaid').get();
      let n = 0;
      for (const d of q.docs) {
        const p = d.data();
        const due = o.today || p.expireAt == null ? p.day < today : now() >= p.expireAt;
        if ((o.pid && p.pid !== o.pid) || !due) continue;
        const ok = await db.runTransaction(async (tx) => {
          const s = data(await tx.get(doc(COL.payouts, p.pid))); if (!s || s.status !== 'unpaid') return false;
          tx.update(doc(COL.payouts, p.pid), { status: 'expired', expiredAt: now() });
          tx.set(doc(COL.stats, s.day), { date: s.day, expired: FieldValue.increment(s.amount), byStore: { [s.storeId]: { expired: FieldValue.increment(s.amount) } } }, { merge: true });
          tx.set(doc(COL.logs, 'exp_' + s.pid), { at: now(), date: Core.bizDate(now(), sc.tuning.dayStartHour), cal: Core.dateStr(now()), type: 'expired', storeId: s.storeId, bill: s.bill, nick: s.nick, amount: s.amount, combo: s.combo || null, vid: s.vid || null, pid: s.pid, raceId: s.raceId, day: s.day });
          return true;
        });
        if (ok) n++;
      }
      return n;
    }
    /* 取り消し（成立しなかったレース。管理の「返還」の v4 版。参加無料なので返すものはない）:
       取引の中でレースに refunded の印（このあとは受け取れない＝ルールと受け取りの取引がレースを見る）・集計を直す → まだ渡していない当たりを void → 発表前なら発表 */
    async function voidRace(raceId) {
      const ref = doc(COL.races, raceId), r = data(await ref.get());
      if (!r) throw E(404, 'no_race', 'レースが見つかりません');
      if (r.refunded) throw E(409, 'already_refunded', 'もう取り消し済みです');
      if (!['closing', 'decided', 'done'].includes(r.status)) throw E(409, 'not_closed', '締切前のレースは取り消せません');
      if (r.status === 'closing') throw E(409, 'busy', 'いま結果を決めているところです。少し待ってからもう一度');
      const t = now(), day = r.day, payIds = (await db.collection(COL.payouts).where('raceId', '==', raceId).get()).docs.map((d) => d.id);
      const SR = Core.stampOf(await getPublic()), stampV2 = SR.on ? (await db.collection(COL.votes).where('raceId', '==', raceId).get()).docs.map((d) => d.data()).filter((v) => v && v.stamp === true && v.n === 2 && v.owner) : []; // スタンプラリー（2026-11-03）: 取り消すレースのスタンプの 2 票目 → 使った数を戻す（下の取引で）
      /* 追加の券（2026-11-18）: 取り消すレースの追加の券で使った BPT を戻す（下の取引で。券に bptBack: true の印＝2 回戻さない） */
      const bptPlan = Core.bptBackPlan((await db.collection(COL.votes).where('raceId', '==', raceId).where('bpt', '==', true).get()).docs.map((d) => d.data())), bptOwners = Object.keys(bptPlan);
      const got = await db.runTransaction(async (tx) => {
        const rr = data(await tx.get(ref));
        if (!rr) throw E(404, 'no_race', 'レースが見つかりません');
        if (rr.refunded) throw E(409, 'already_refunded', 'もう取り消し済みです');
        if (!['decided', 'done'].includes(rr.status)) throw E(409, 'busy', 'いま結果を決めているところです。少し待ってからもう一度');
        const pays = []; for (const id of payIds) { const p = data(await tx.get(doc(COL.payouts, id))); if (p) pays.push(p); }
        const stampDocs = []; for (const v of stampV2) stampDocs.push([v, data(await tx.get(doc(COL.stamps, v.owner)))]); // 読むのは書く前に（Firestore の取引の決まり）
        const bptDocs = []; for (const o of bptOwners) bptDocs.push([o, data(await tx.get(doc(COL.bpt, o)))]);
        const backVids = []; for (const o of bptOwners) for (const vid of bptPlan[o].vids) { const xv = data(await tx.get(doc(COL.votes, vid))); if (xv && xv.bptBack !== true) backVids.push(vid); }
        const pl = Core.voidPlan(pays), wd = rr.status === 'done';
        const inc = { date: day, [rr.big ? 'committedBig' : 'committed']: FieldValue.increment(-pl.voided), byStore: {} }; /* ビッグレースは committedBig から戻す（2026-11-11） */
        if (wd && !rr.test) { inc.paid = FieldValue.increment(-pl.voided); const by = {}; pl.voids.forEach((p) => { by[p.storeId] = (by[p.storeId] || 0) + p.amount; }); Object.keys(by).forEach((s) => { inc.byStore[s] = { paid: FieldValue.increment(-by[s]) }; }); }
        if (!rr.test && typeof Core.winOwners === 'function') { const dwDec = {}; Core.winOwners(pays).forEach((o) => { dwDec[o] = FieldValue.increment(-1); }); if (Object.keys(dwDec).length) inc.dw = dwDec; } // 案A: 取り消したレースの当たりは数えない（決めたときに足した分を戻す）
        tx.set(doc(COL.stats, day), inc, { merge: true });
        tx.update(ref, { refunded: true, refundedAt: t, voided: pl.voided, winners: [] });
        tx.set(doc(COL.secrets, raceId), { decision: { paid: pl.kept.reduce((a, p) => a + p.amount, 0), refunded: true } }, { merge: true });
        pl.voids.forEach((p) => tx.update(doc(COL.payouts, p.pid), { status: 'void', voidAt: t }));
        stampDocs.forEach(([v, sd]) => { if (sd && (Number(sd.spent) || 0) >= SR.cost && sd.refund !== v.vid) tx.update(doc(COL.stamps, v.owner), { spent: FieldValue.increment(-SR.cost), refund: v.vid }); }); // スタンプの 2 票目のぶんを戻す（無い・足りない・もう戻した人は何もしない。2026-11-03）
        const backGot = {}; bptDocs.forEach(([o, bd]) => { const vids = bptPlan[o].vids.filter((x) => backVids.indexOf(x) >= 0), n = vids.length; if (!n) return; const ns = bd ? Core.bptBackSpent(bd, n, rr.at, t) : 0; if (bd) tx.update(doc(COL.bpt, o), { spent: ns }); const sp = Core.bptBackSplit(bd ? (Number(bd.spent) || 0) - ns : 0, n); vids.forEach((vid, i) => { backGot[vid] = sp[i]; }); }); // 追加の券の BPT を戻す（2026-11-18）。残りが 3,000 を超えるところまでは戻さない（2026-11-20 夜）
        backVids.forEach((vid) => tx.update(doc(COL.votes, vid), { bptBack: true, bptBackGot: backGot[vid] || 0 })); // bptBackGot: 実際に戻った額（2026-11-21 J6）
        return { pl, wd };
      });
      if (!got.wd) await revealRace(raceId, true); else { const fresh = data(await ref.get()); if (fresh) await publishWith(fresh); }
      try { // 入れてほしいドリンク（2026-12-07）: 取り消したレースで使った 2 票目 → もう 1 回使える（戻せなくても取り消しは止めない）
        if (Core.askOf(await getPublic()).on) { const aq = await db.collection(COL.votes).where('raceId', '==', raceId).where('ask', '==', true).get(); for (const d of aq.docs) { const v = d.data(); if (v && v.owner) { const ar = doc(COL.ask, v.owner), ad = data(await ar.get()); if (ad && ad.use === v.vid) await ar.update({ use: FieldValue.delete() }); } } }
      } catch (e) { /* 戻せなかった */ }
      return { voided: got.pl.voided };
    }

    /* ---------- 読み取りの枠のモード（2026-11-25 ②。進行役が決めて配る） ----------
       5 分に 1 回 derbyUsage/<太平洋時間の日付> を読み（決まりの中の読み取りも 1）、推定（usageEstimate）で ふつう／節約（3 万）／最低限（4 万）を決める。
       合計は増えるだけなので、その日の中でモードが戻ることはない（太平洋時間の 0 時＝新しい書類でふつうに戻る）。読めなかったら 1 分あとにもう一度（それまで前のモード。まだ一度も読めていなければ配られているモード） */
    const UP = { at: 0, mode: null, um: undefined };
    const usageMode = () => (UP.mode || modeNorm(countsCache && countsCache._um));
    const usageSlow = (save, min) => { const m = usageMode(); return m === 'min' || m === 'stop' ? min : m === 'save' ? save : 1; }; // 停止（2026-12-12）のときも最低限と同じ間隔
    async function usagePoll() {
      if (!USAGE_ON) return false;
      const t = now(); if (UP.at && t - UP.at < USAGE.POLL_MS) return false; UP.at = t;
      const day = ptDay(t); let d = null;
      try { d = data(await withTimeout(doc(USAGE.COL, day).get(), READ_MS, 'usage')); } catch (e) { UP.at = t - USAGE.POLL_MS + 60000; return false; }
      const raw = (Number(d && d.r) || 0) + (Number(d && d.e) || 0), base = await usageTrusted(day, raw, t);
      const est = usageEstimate({ r: base, e: 0 }, uPending(day)), was = usageMode();
      /* 2026-12-05 3 回目の点検: ほかの端末の報告（derbyUsage）で入れるのは「節約」まで。「最低限」は、この進行役が自分で数えた分（その日の読み取り）× OWN_MUL でも
         4 万を超えるときだけ（5 分ごとに 5,000 × 3 回足されると、信じる上限の中でも 100 分で最低限にされた）。本物の読み取りが多い日は自分の読み取りも増えるので入る */
      let m = usageModeOf(est); const ownEst = usageEstimate({ r: ((UTm && UTm.day === day && UTm.base0) || 0) + ownToday(day) * USAGE.OWN_MUL, e: 0 }, 0); if (m === 'stop' && ownEst < USAGE.STOP_AT) m = 'min'; /* 停止（2026-12-12）も同じ考え方: 自分で数えた分 × OWN_MUL でも 4.5 万を超えるときだけ */ if (m === 'min' && ownEst < USAGE.MIN_AT) m = 'save'; // その日の最初に信じた合計（base0）＋ 自分の数 × 5
      /* 2026-12-05 4 回目: 一度最低限に入ったら、その日は戻さない（derbyStats/ut-<日> の min。進行役が替わっても・読み込み直しても続く） */
      if (UTm && UTm.day === day && (UTm.stop === true || m === 'stop')) { /* 停止（2026-12-12）: 一度入ったら、その日は戻さない（最低限と同じ。derbyStats/ut-<日> の stop） */ m = 'stop'; if (UTm.stop !== true) { UTm.stop = true; UTm.min = true; try { await withTimeout(doc(COL.stats, 'ut-' + day).set({ min: true, stop: true }, { merge: true }), READ_MS, 'usage-stop'); } catch (e) { /* 次の見回りで */ } } }
      else if (UTm && UTm.day === day) { if (UTm.min === true) m = 'min'; else if (m === 'min') { UTm.min = true; try { await withTimeout(doc(COL.stats, 'ut-' + day).set({ min: true }, { merge: true }), READ_MS, 'usage-min'); } catch (e) { /* 次の見回りで */ } } }
      meter.st.est = { day, est, r: Number(d && d.r) || 0, e: Number(d && d.e) || 0, mode: m, at: t, trusted: base, ownEst };
      UP.mode = m; meter.see(m);
      if (m !== was) logD([t, 'usage ' + m + ' est=' + est]);
      return m !== was;
    }
    /* 2026-12-05 セキュリティ（無料枠の連打よけ。見直し 2 回目で固くした）: 合計の書類 derbyUsage はログインした人ならだれでも足せる（決まりは 1 回 5,000 まで・回数は止めない）。
       大きく・ゆっくり足されると、進行役が「節約・最低限」と思い込み、テレビの見張り・観戦を止められた。→ 進行役は信じた合計（trust）を自分で持つ:
       - その日の最初（だれもまだ覚えていない）: 自分（この端末）がその日に数えた分 ＋ TRUST_FIRST（2,500）＋ 太平洋時間 0 時から 5 分ごとに 1,500 まで（4 回目）
       - 次から: 前の読みからの増え方のうち「自分が数えた分 × 3 ＋ 1,500 × 経った 5 分の数（最大 6）」までを信じる（ふだんの全部の端末の合計は多い時間でも 5 分に数百〜1 千。測定 2026-11-25）
       覚えた値は決める係だけが読み書きできる derbyStats/ut-<太平洋時間の日付> に書く（予備へ引き継いでも・電源を入れ直しても続きから。date の項目が無いので集計には入らない）。
       読めない・書けないときは、このページの覚えだけで続ける */
    let UTm = null;
    function ptMinutes(ms) { // 太平洋時間の 0 時からの分（無料枠の日の区切り）
      try { const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(ms)), g = (k) => Number((f.find((x) => x.type === k) || {}).value); const h = g('hour') % 24, mi = g('minute'); if (h >= 0 && mi >= 0) return h * 60 + mi; } catch (e) { /* 下へ */ }
      const x = new Date(ms - 8 * 3600000); return x.getUTCHours() * 60 + x.getUTCMinutes();
    }
    const ownToday = (day) => { const dv = uget(LSD); if (dv && dv.day === day && dv.by) return Object.keys(dv.by).reduce((a, k) => a + (Number(dv.by[k]) || 0), 0); return (Number(meter.st.r) || 0) + (Number(meter.st.e) || 0); };
    async function usageTrusted(day, raw, t) {
      const me = decider.me, own = ownToday(day), ref = doc(COL.stats, 'ut-' + day);
      let prev = UTm && UTm.day === day ? UTm : null;
      try { const sv = data(await withTimeout(ref.get(), READ_MS, 'usage-trust')); if (sv && sv.day === day && Number.isFinite(Number(sv.trust)) && (!prev || Number(sv.at) > Number(prev.at))) prev = sv; } catch (e) { /* このページの覚えで */ }
      let trust;
      /* 2026-12-05 5 回目: 前の版（b268・b269）が作ったその日の記録には base0 が無い（＝「その日の最初の読み」の見積もりをしていない）。
         その記録は 1 回だけ「その日の最初」と同じに扱い、太平洋時間 0 時から 5 分に 1,500 ずつ信じてきたことにして引き上げる（前の記録の trust より下げない）。
         base0 を書くので次からはふだんどおり（一気に足された分は 5 分に 1,500 ＋ 自分の数 × 3 まで）。時刻だけの下限をいつも当てると、午後に一気に 5 万足された分をそのまま信じてしまうため 1 回だけ */
      const legacy = !!prev && !(Number(prev.f) >= 2); // 2026-12-05 6 回目: b270 は前の版の記録に base0: 0 を書いてしまったので、base0 の有無ではなく「新しい形の印 f: 2」の有無で見分ける
      /* 5 回目の穴探し: その日の記録が無くても、前の日の記録（新しい形 f: 2）があれば「公開した日」ではない → その日の最初の読みで信じるのは 6 回分（9,000）＋自分の分まで */
      let firstCap = own + USAGE.TRUST_FIRST + USAGE.TRUST_SLACK * Math.ceil(ptMinutes(t) / 5);
      if (!prev) { try { const pd = data(await withTimeout(doc(COL.stats, 'ut-' + ptDay(t - 86400000)).get(), READ_MS, 'usage-trust')); if (pd && Number(pd.f) >= 2) firstCap = own + USAGE.TRUST_SLACK * 6; } catch (e) { /* 読めなければ今までどおり */ } }
      if (!prev || legacy) trust = Math.max(legacy ? Math.min(raw, Number(prev.trust) || 0) : 0, Math.min(raw, firstCap)); // その日の記録が無い（公開した日・その日の最初）: 太平洋時間 0 時から 5 分に 1,500 ずつ信じてきたことにする（2026-12-05 4 回目。前は自分の分＋2,500 だけ＝公開した日に本当 3.2 万を 3 千と見て節約に入らなかった）
      else {
        const k = Math.min(USAGE.TRUST_KMAX, Math.max(1, Math.round((t - (Number(prev.at) || t)) / USAGE.POLL_MS))), mine = prev.dev === me ? Math.max(0, own - (Number(prev.own) || 0)) : 0;
        const room = mine * USAGE.TRUST_MUL + USAGE.TRUST_SLACK * k;
        trust = Math.min(raw, Math.max(Number(prev.trust) || 0, (Number(prev.trust) || 0) + Math.min(Math.max(0, raw - (Number(prev.raw) || 0)), room)));
      }
      const base0 = prev && !legacy ? Math.max(0, Number(prev.base0) || 0) : trust; // base0: その日の最初の読みで信じた合計（公開した日は、それまでの本当の合計。最低限の見積もりにも入れる）
      UTm = { day, raw, trust, own, dev: me, at: t, min: !!(prev && prev.min === true), base0, f: 2 }; if (prev && prev.stop === true) UTm.stop = true; // min: その日はもう最低限（4 回目）。f: 2 ＝ 新しい形（b272〜）
      try { await withTimeout(ref.set(UTm), READ_MS, 'usage-trust'); } catch (e) { /* 次の見回りで */ }
      return trust;
    }
    async function usageCounts() {
      const m = usageMode(), want = m === 'normal' ? null : m, cur = UP.um !== undefined ? UP.um : (countsCache && countsCache._um) || null;
      if (want === cur) return;
      try { await doc(COL.counts, 'live').set({ _um: want || FieldValue.delete() }, { merge: true }); UP.um = want; } catch (e) { /* 次の見回りで */ }
    }

    /* ---------- 決める係のテレビ（方式 B） ---------- */
    const decider = { running: false, leader: false, until: 0, nextTry: 0, me: randId('tv-', 8), lastBeat: 0, timer: null, wdTimer: null, ticketUnsubs: {}, participantsAt: {}, pending: {}, flushT: {}, payUnsubs: {}, payPending: {}, payT: {}, lastExpire: 0, errors: 0, log: [],
      okAt: 0, startedAt: 0, tickSeq: 0, inTick: false, inTickAt: 0, lastErr: '', lastErrAt: 0, wdResetAt: 0, wdResets: 0, reloadAsked: 0 };
    const logD = (x) => { decider.log.push(x); if (decider.log.length > 200) decider.log.splice(0, decider.log.length - 200); }; // つけっぱなしのテレビで増え続けないように
    /* 止まらない決める係（2026-10-28 の事故: 進行役のテレビの画面は動いているのに、決める係が止まっていた＝鍵の延長も名乗りも来ない）:
       Firestore の書き込み・取引は、通信が切れていると返事が来ないまま待ち続ける（エラーにならない）。1 回の見回りの中で 1 つでも待ち続けると、次の見回りが二度と始まらなかった。
       → 1 回の見回りと鍵の取引に時間の上限をつける（上限を過ぎたら失敗として次へ）。見回りは必ず次を予約する（finally）。
       → 見張り番（watchdog）: うまくいった見回りが 60 秒ない → 見張り（onSnapshot）を作り直し、Firestore の通信を切ってつなぎ直す。3 分ない → レースの最中でなければページを読み込み直す。
       → 最後のエラーと最後にうまくいった時刻を鍵（derbyLock/decider の lastErr・lastErrAt・lastTickAt）に書く（管理画面で見える） */
    const TICK_TIMEOUT_MS = opts.tickTimeoutMs || 30000, OP_TIMEOUT_MS = opts.opTimeoutMs || 15000, WD_RESET_MS = opts.wdResetMs || 60000, WD_RELOAD_MS = opts.wdReloadMs || 180000;
    /* テレビの調子（2026-10-29。v2/tvhealth.js）: もうしている読み書き・時刻合わせ・名乗り・鍵の返事までの時間を数える（通信は増やさない）。
       返事なし・つながらない・手元の写し（fromCache）で返った ＝ 失敗。ルールで断られた（permission-denied など）は返事が来たので成功として時間だけ */
    const HEALTH = role === 'tv' && opts.health && typeof opts.health.note === 'function' ? opts.health : null, NET_LABELS = { schedule: 1, counts: 1, race: 1, hello: 1, lock: 1, clock: 1 };
    function timed(p, label) {
      if (!HEALTH || !NET_LABELS[label]) return p;
      const t0 = local(), bad = (e) => !!e && (e.code === 'deadline-exceeded' || e.code === 'unavailable');
      return Promise.resolve(p).then((v) => { try { HEALTH.note(label, local() - t0, !(v && v.metadata && v.metadata.fromCache)); } catch (e) { /* noop */ } return v; },
        (e) => { try { HEALTH.note(label, local() - t0, !bad(e)); } catch (x) { /* noop */ } throw e; });
    }
    function withTimeout(p0, ms, label) {
      let h = null; const p = timed(p0, label);
      const to = new Promise((res, rej) => { h = setTimeout(() => { const e = new Error('timeout ' + label); e.code = 'deadline-exceeded'; rej(e); }, ms); });
      return Promise.race([Promise.resolve(p), to]).then((v) => { clearTimeout(h); return v; }, (e) => { clearTimeout(h); throw e; });
    }
    function noteErr(e, where) {
      const c = e && e.code, msg = e && e.message, m = String((where ? where + ': ' : '') + (c && msg && msg !== c ? c + ' ' + msg : c || msg || e)).slice(0, 160);
      decider.lastErr = m; decider.lastErrAt = now(); logD([now(), 'error ' + m]);
    }
    /* 進行役と予備（2026-10-28 自動の引き継ぎ）: derbyDeciders/<uid>.role が 'backup' なら予備、それ以外（role なし＝前からの進行役）は進行役（primary）。
       進行役: 生きていればいつでも鍵を取る（予備が持っていても取り返す。取り返した見回りでは何もしない＝同じ見回りで 2 台が動かない）。
       予備: 鍵の期限が切れて 60 秒たってから取る（進行役が止まると 1〜2 分で引き継ぐ）。予備が鍵を持っている間は、見回りのたびに鍵を読み直す（取り返されたらすぐやめる）。
       テレビ用アカウント・マスター: 今までどおり（期限が切れたら取る） */
    const BACKUP_GRACE_MS = 60000;
    /* 2026-11-25 書き込みの枠: 予備の時計が進行役より約 2 分以上進んでいると、生きている進行役の鍵（進行役の時計で書いた until）を「切れて 60 秒たった」と見て毎回取り、
       進行役が毎回取り返していた（見回りのたびに 2 台とも鍵を書く＝1 時間に 3,000 回以上・読み取りも同じだけ。模擬で再現）。
       → 予備は、一度でも進行役に取り返されたら（＝時計がずれている）、1 時間は「鍵の中身（holder・at・until）が、この端末の時計で LEASE_MS 変わらない」ことも確かめてから取る
         （進行役は生きていれば 60 秒ごとに書き直すので、中身は 95 秒も同じままにならない）。ふだん（取り返されていない）は今までどおり＝引き継ぎの速さは変わらない。
       → どちらの場合も、鍵の中身が LEASE_MS + 60 秒変わらなければ取る（予備の時計が遅れていても、進行役が止まれば引き継ぐ） */
    const lockSeen = { key: null, since: 0 };
    const lockSameMs = (l) => { const k = l ? [l.holder, l.at, l.until].join('|') : ''; const L = local(); if (k !== lockSeen.key) { lockSeen.key = k; lockSeen.since = L; } return L - lockSeen.since; };
    const CLOCK_DISTRUST_MS = 3600000;
    function backupMayTake(l, t) {
      const same = lockSameMs(l);
      if (decider.leader && l.holder !== decider.me && l.role !== 'backup') { if (!decider.clockDistrustAt) logD([t, 'clock distrust']); decider.clockDistrustAt = local(); } // 持っていた鍵を進行役に取り返された
      if (same >= LEASE_MS + BACKUP_GRACE_MS) return true;
      if (!(l.until < t - BACKUP_GRACE_MS)) return false;
      return !(decider.clockDistrustAt && local() - decider.clockDistrustAt < CLOCK_DISTRUST_MS) || same >= LEASE_MS;
    }
    const myRole = () => (mode === 'tv' ? 'account' : mode === 'master' ? 'master' : pair.role === 'backup' ? 'backup' : 'primary');
    /* 2026-11-26 書き込みの枠: 予備が鍵を持って進めている間（進行役のテレビが止まった朝など）、見回りのたびに（2 秒ごと）鍵を取引で読み直していた
       （本番で 1 時間に約 1,700 回の書き込みと読み取り。11/25・11/26 の朝 5 時すぎから。進行役の上野のテレビが止まり、予備の渋谷が進めていた時間と一致）。
       → 予備が持っている間は鍵の書類を見張り（変わった時だけ 1 回読む）、自分が持っていると分かる間は取引をしない。取り返されたら見張りに届いてすぐやめる */
    let lockUn = null, lockLive = null;
    function lockListen() {
      if (lockUn) return;
      try { lockUn = doc(COL.lock, 'decider').onSnapshot((sn) => { lockLive = data(sn) || null; if (decider.leader && myRole() === 'backup' && (!lockLive || lockLive.holder !== decider.me)) { decider.leader = false; decider.until = 0; decider.nextTry = 0; } }, () => { lockUn = null; lockLive = null; }); } catch (e) { lockUn = null; lockLive = null; }
    }
    function lockUnlisten() { if (lockUn) { try { lockUn(); } catch (e) { /* noop */ } } lockUn = null; lockLive = null; }
    async function heartbeat(force) {
      const t = now(), role = myRole();
      if (!force && decider.leader && role !== 'backup' && decider.until - t > RENEW_MS) return true; // まだ期限に余裕がある（読み書きしない）
      if (!force && decider.leader && role === 'backup' && decider.until - t > RENEW_MS) { lockListen(); if (lockUn && lockLive && lockLive.holder === decider.me) return true; } // 予備が持っている間: 見張りで自分の鍵と分かれば読み書きしない（2026-11-26 書き込みの枠）
      if (!force && !decider.leader && t < decider.nextTry) return false;          // ほかのテレビが持っている: 期限が切れるころまで待つ
      const ref = doc(COL.lock, 'decider');
      const out = await withTimeout(db.runTransaction(async (tx) => {
        const l = data(await tx.get(ref)), mine = !!(l && l.holder === decider.me), expired = !l || l.until < t;
        const take = mine || (role === 'primary' ? expired || l.role === 'backup' : role === 'backup' ? !l || backupMayTake(l, t) : expired);
        if (!take) return { got: false, l };
        if (!mine || force || l.until - t <= RENEW_MS) {
          tx.set(ref, { holder: decider.me, until: t + LEASE_MS, at: t, store: store || null, uid: uid(), kind: mode === 'tv' ? 'account' : mode === 'master' ? 'master' : 'paired', role, // uid・kind: 管理画面の「いま進めているテレビ」と、進行役を替えたときに鍵を外すため（2026-10-19）。role: 進行役・予備（2026-10-28）
            lastTickAt: t, lastErr: decider.lastErr || null, lastErrAt: decider.lastErrAt || null });
          return { got: true, l, until: t + LEASE_MS, pre: !mine && !expired };
        }
        return { got: true, l, until: l.until, pre: false };
      }), OP_TIMEOUT_MS, 'lock');
      let got = out.got;
      if (got) { decider.until = out.until; decider.nextTry = 0; }
      else {
        const l = out.l;
        decider.nextTry = role === 'backup' ? t + Math.min(5 * 60000, Math.max(20000, l.until + BACKUP_GRACE_MS + 500 + Math.floor(Math.random() * 3000) - t)) // 予備: 引き継げる時刻まで読まない（同時に取り合わないように少しずらす）。2026-11-25 書き込みの枠: 時計がずれていても 20 秒より短い間隔では読まない（前は見回りのたびに読んでいた）
          : role === 'primary' && l.role === 'backup' ? 0 : Math.min(l.until + 500, t + 20000);
      }
      if (got && out.pre) { logD([t, 'reclaim']); got = false; decider.nextTry = 0; } // 予備から取り返した: この見回りでは何もしない（予備は次の見回りで鍵を読んでやめる）
      if (got !== decider.leader) logD([t, got ? 'leader' : 'follower']);
      decider.leader = got; decider.lastBeat = t;
      return got;
    }
    async function materialize(sc, races) {
      if (usageMode() === 'stop') return null; // 停止（2026-12-12 オーナー決定）: 新しいレースを作らない（途中のレースの進行・発表・当たりは今までどおり）。日付が変わってふつうに戻ったら、次に来る時刻から作る（過ぎた時刻は下の条件で作らない）
      const t = now(), horizon = Math.max(sc.tuning.voteSec * 1000 + 120000, (sc.tuning.horizonMin || 15) * 60000), have = new Set(races.map((r) => r.id));
      for (let e of Core.scheduleAround(t, sc.timetable.rules || [])) {
        if (e.at - t > horizon) break;
        if (e.at - sc.tuning.closeLeadSec * 1000 <= t + 1000 || have.has(e.id)) continue;
        if (retryHeld('create ' + e.id)) return null; // 2026-12-12 やり直しの歯止め: 作れなかったレースは間隔を空けてやり直す（前は見回りのたびに裏の設定・前のレースを読み直していた）
        try { // 失敗は数えて今までどおり投げる（下の catch）
        const exists = await doc(COL.races, e.id).get(); if (exists.exists) continue;
        // 作る前に裏の設定を読み直す（30 秒のキャッシュのままだと、管理画面で消した・額を変えたレースを古い時刻表で作り直していた。QA 2026-10-14）
        const fresh = await secretConfig(true), fe = Core.scheduleAround(t, fresh.timetable.rules || []).find((x) => x.id === e.id);
        if (!fe) return null;
        sc = fresh; e = fe;
        let odds = null; const recent = await recentHorsesFor(e.at); // 倍率の計算とレースの馬を同じにするため 1 回だけ読む
        if (env.oddsAsync) { try { const base = Core.raceBase(Engine, Outcome, sc.salt, e.id, sc.tuning, recent); odds = await withTimeout(env.oddsAsync(base, (Outcome.keyed || Outcome.hash)(sc.salt, e.id, 'odds') /* salt を使う種（2026-12-05。Core.oddsFor と同じ） */, sc.tuning.oddsSims), Math.max(TICK_TIMEOUT_MS / 2, Math.min(45000, TICK_TIMEOUT_MS - 5000)), 'odds'); } catch (err) { odds = null; } } // Worker が使えない・返事が来ない（2026-10-28 上限つき）ならその場で計算
        await writeRace(e, sc, { odds, recent });
        retryOk('create ' + e.id);
        return e.id; // 1 回に 1 レース（オッズの計算が重い）
        } catch (err) { retryFail('create ' + e.id); throw err; }
      }
      return null;
    }
    function watchParticipants(races) { // 投票中のレースの票を見張って、参加人数と人気（組み合わせごとの票の数）を derbyCounts/live に書く（見張りなので読み取りは変化の分だけ）
      const open = new Set(races.filter((r) => r.status === 'upcoming' && now() >= Core.voteWindow(r).openAt - 5000).map((r) => r.id));
      Object.keys(decider.ticketUnsubs).forEach((id) => { if (!open.has(id)) { decider.ticketUnsubs[id](); delete decider.ticketUnsubs[id]; clearTimeout(decider.flushT[id]); delete decider.flushT[id]; delete decider.pending[id]; delete decider.participantsAt[id]; } }); // 終わったレースの分は捨てる
      open.forEach((id) => {
        if (decider.ticketUnsubs[id]) return;
        decider.ticketUnsubs[id] = db.collection(COL.votes).where('raceId', '==', id).onSnapshot((q) => {
          const p = Core.countVotes(q.docs.map((d) => d.data()));
          if (!decider.leader) return;
          decider.pending[id] = p; // 参加人数は derbyCounts/live に（レースのドキュメントは決まったときの最終の人数だけ）
          if (decider.flushT[id]) return; // 5 秒に 1 回にまとめる（この 1 行がコメントの中に入っていて、票が入るたびに書いていた）
          const wait = Math.max(0, 5000 * usageSlow(3, 6) - (local() - (decider.participantsAt[id] || 0))); // 読み取りの枠（2026-11-25）: 節約 15 秒・最低限 30 秒に 1 回（書くたびに全部のテレビ・スタッフが 1 回読む）
          decider.flushT[id] = setTimeout(() => { decider.flushT[id] = null; decider.participantsAt[id] = local(); const v = decider.pending[id]; if (v && decider.leader) doc(COL.counts, 'live').set({ [id]: Core.publicParticipants ? Core.publicParticipants(v) : v }, { merge: true }).catch(() => {}); }, wait); /* 2026-12-05 セキュリティ: 組み合わせは人気の順番の印だけ（票の数は書かない。並べ方は同じ） */
        }, () => {});
      });
    }
    /* 受け取りがまだの人の見張り（2026-11-17 オーナー「当たりの受け取りが完了してない店舗は当たりの画面から移動しないように」）:
       テレビ用アカウントは当たり（derbyPayouts）を読めない（決まりは変えない）→ 進行役（決める係）が、発表したレースの当たりを見張って、
       店ごとの「まだの人」（Core.unpaidByStore）をレース（derbyRaces/<id>.unpaid）に書く。テレビは publicRace の unpaid（その店の分）を見て結果の画面を延ばす。
       見張るのは「まだの人がいる・本物（テスト・取り消しでない）・発表から UNPAID_HOLD_MAX_MS まで・まだの人がいる店のどれかで次のレースの投票が始まっていない」レースだけ。
       読み取り: 見張りを始めたとき そのレースの当たりの数＋受け取り・期限切れ 1 件ごとに 1。書くのは中身が変わったときだけ（3 秒にまとめる） */
    const unpaidKey = (u) => Object.keys(u || {}).filter((s) => (u[s] || []).length).sort().map((s) => s + ':' + u[s].map((x) => x.bill + '/' + x.nick).join(',')).join('|');
    function unpaidWatchOn(r, races, t) {
      if (!r || r.status !== 'done' || r.test || r.refunded || !r.unpaid || !unpaidKey(r.unpaid)) return false;
      if (!(t < (r.revealAt || 0) + Core.UNPAID_HOLD_MAX_MS)) return false;
      return Object.keys(r.unpaid).filter((s) => (r.unpaid[s] || []).length).some((s) => { // その店のテレビが次のレース（見えるもの全部。テレビの urgent と同じ）の投票で閉じるまで
        const nx = races.filter((x) => x && x.id !== r.id && x.at > r.at && x.status !== 'void' && Core.visibleTo(x, s)).map((x) => Core.voteWindow(x).openAt).filter(Number.isFinite);
        return !nx.length || t < Math.min.apply(null, nx) + 5000;
      });
    }
    function stopUnpaidWatch(id) { if (decider.payUnsubs[id]) { try { decider.payUnsubs[id](); } catch (e) { /* noop */ } } delete decider.payUnsubs[id]; clearTimeout(decider.payT[id]); delete decider.payT[id]; delete decider.payPending[id]; }
    function watchUnpaid(races) {
      const t = now(), want = new Set(races.filter((r) => unpaidWatchOn(r, races, t)).map((r) => r.id));
      Object.keys(decider.payUnsubs).forEach((id) => { if (!want.has(id)) stopUnpaidWatch(id); });
      want.forEach((id) => {
        if (decider.payUnsubs[id]) return;
        decider.payUnsubs[id] = db.collection(COL.payouts).where('raceId', '==', id).onSnapshot((q) => {
          decider.payPending[id] = Core.unpaidByStore(q.docs.map((d) => d.data()), now());
          if (decider.payT[id] || !decider.leader) return;
          decider.payT[id] = setTimeout(() => {
            decider.payT[id] = null; const v = decider.payPending[id]; if (!v || !decider.leader) return;
            const r = (live.races || races).find((x) => x.id === id);
            if (r && unpaidKey(r.unpaid) === unpaidKey(v)) return; // 同じなら書かない
            doc(COL.races, id).update({ unpaid: v }).then(() => { logD([now(), 'unpaid ' + id + ' ' + (unpaidKey(v) || '-')]); }, () => {});
          }, opts.unpaidFlushMs != null ? opts.unpaidFlushMs : 3000);
        }, () => { delete decider.payUnsubs[id]; });
      });
      return want.size;
    }
    let deciderWatch = null;
    function ensureRaceWatch() {
      if (deciderWatch) return;
      live.subs++;
      deciderWatch = db.collection(COL.races).where('at', '>=', now() - WINDOW).orderBy('at').onSnapshot((q) => { live.races = q.docs.map((d) => d.data()); }, () => { live.subs--; deciderWatch = null; });
    }
    /* 1 回の見回り（中身）。seq: この見回りの番号。時間切れで見捨てられた見回りが、あとで返事をもらって続きを走らないように、区切りごとに確かめる（live） */
    async function deciderTick0(seq) {
      const live0 = () => { if (seq != null && seq !== decider.tickSeq) { const e = new Error('stale tick'); e.code = 'stale'; throw e; } };
      if (typeof setTimeout !== 'undefined' && opts.deciderAuto !== false) { ensureRaceWatch(); ensureTestWatch(); }
      if (!(await heartbeat())) { if (boat) boat.stop(); Object.values(decider.ticketUnsubs).forEach((u) => u()); decider.ticketUnsubs = {}; Object.keys(decider.payUnsubs).forEach(stopUnpaidWatch); return { leader: false }; }
      live0();
      const sc = await secretConfig(), races = await getRaces(), t = now(), did = [];
      live0(); const uch = await usagePoll(); // 読み取りの枠（2026-11-25 ②）: 5 分に 1 回、合計を読んでモードを決める
      live0();
      for (const r of races.filter((x) => (x.status === 'upcoming' && x.closeAt <= t) || (x.status === 'closing' && (x.closingAt || 0) < t - CLOSING_STALE_MS)).sort((a, b) => a.closeAt - b.closeAt)) { live0(); if (retryHeld('decide ' + r.id)) continue; /* 2026-12-12 やり直しの歯止め（発表も同じ）: 続けて失敗したレースは間隔を空けてやり直す */ if (await retrying('decide ' + r.id, () => decideRace(r.id, decider.me))) did.push('decide ' + r.id); }
      for (const r of races.filter((x) => x.status === 'decided' && x.revealAt <= t)) { live0(); if (retryHeld('reveal ' + r.id)) continue; if (await retrying('reveal ' + r.id, () => revealRace(r.id))) did.push('reveal ' + r.id); }
      live0(); for (const r of await markRecent(races, t)) { live0(); const x = await lateDecided(r, t); if (x) did.push(x); } // 一覧の外の「決まったまま」: 2 時間以内は発表・過ぎていたら取り消し（2026-12-07）// 古い版の決める係が発表したレース: 当たりの印が無ければ書き足す（2026-12-05。このページで 1 レース 1 回）
      live0(); (await tvAuto(races)).forEach((x) => did.push(x)); // 投票が始まったら店のテレビを DERBY に（v4）
      live0(); (await processTestReqs(sc, races)).forEach((x) => did.push(x)); // この店だけテストレース（2026-10-19）
      live0(); const made = await materialize(sc, races); if (made) did.push('create ' + made);
      if (boat && role === 'tv') { live0(); try { (await boat.tick(sc, races)).forEach((x) => did.push(x)); } catch (e) { if (e && e.code === 'stale') throw e; noteErr(e, 'boat'); } } // casa BOAT（2026-11-19。v2/boat-firestore.js）: 同じ見回りで作る・決める・発表する（競馬の見回りは止めない）
      live0();
      watchParticipants(races);
      watchUnpaid(live.races || races); // 受け取りがまだの人（2026-11-17）
      if (!did.length || uch) await publishLive(live.races || races).catch(() => {}); // 何かした回は、その場でもう書いてある（はじめに読んだ古い一覧で上書きしない）。モードが変わった回は書く（um）
      await usageCounts(); // テレビ・スタッフに配るモード（derbyCounts/live._um。変わったときだけ書く）
      /* 期限切れの見回りは 15 分に 1 回と、営業日の区切り（5 時）を越えたとき */ const dayNow = Core.bizDate(t, sc.tuning.dayStartHour); if (t - decider.lastExpire > 15 * 60000 || decider.lastExpireDay !== dayNow) { decider.lastExpire = t; decider.lastExpireDay = dayNow; const n = await expirePayouts(); if (n) did.push('expire ' + n); }
      return { leader: true, did };
    }
    /* 1 回の見回り（外側）: 時間の上限・例外は中で受け止めて、いつも { leader, did?, error? } を返す（投げない）。
       前の見回りがまだ終わっていなければ重ねない（上限を過ぎたものは見捨てて次を始める） */
    async function deciderTick() {
      if (decider.inTick && local() - decider.inTickAt < TICK_TIMEOUT_MS) return { leader: decider.leader, busy: true };
      const seq = ++decider.tickSeq; decider.inTick = true; decider.inTickAt = local();
      try {
        const r = await withTimeout(deciderTick0(seq), TICK_TIMEOUT_MS, 'tick');
        if (seq === decider.tickSeq) { decider.okAt = local(); decider.errors = 0; decider.wdStreak = 0; /* 見張りの作り直しの数え直し（2026-12-12） */ if (!decider.wdCleared || local() - decider.wdCleared > 600000) { decider.wdCleared = local(); if (wdReloads().n) wdReloads(null); } }
        return r;
      } catch (e) {
        if (seq !== decider.tickSeq) return { leader: false, error: 'stale' };
        decider.errors++; noteErr(e, 'tick');
        if (e && e.code === 'deadline-exceeded') { decider.leader = false; decider.until = 0; decider.nextTry = 0; decider.tickSeq++; decider.inTick = false; } // 返事の来ない見回りは見捨てる（鍵は次の見回りで読み直す）
        return { leader: false, error: decider.lastErr };
      } finally { if (seq === decider.tickSeq) decider.inTick = false; }
    }
    /* 見張り番（2026-10-28）: 10 秒ごと（見回りとは別のタイマー）。うまくいった見回りが WD_RESET_MS（60 秒）ない → 見張りを作り直し、Firestore の通信を切ってつなぎ直す。
       WD_RELOAD_MS（3 分）ない → レースの最中（締切の 15 秒前〜結果の画面の終わり）でなければページを読み込み直す（テレビだけ。env.reload があればそれ） */
    function raceOnScreen() {
      const t = now();
      return (live.races || []).some((r) => r && r.status !== 'void' && !r.refunded && r.closeAt - 15000 <= t && t < (r.endAt || (r.revealAt || r.closeAt) + 60000));
    }
    /* 2026-12-12 やり直しの歯止め: 見張りの作り直しは、効かなければ間をあける: 1 分 → 5 分 → 15 分（上限。うまくいった見回りで数え直し。読み込み直しの 3 分 → 15 分 → 60 分と同じ考え）。
       前は 60 秒ごとに全部の見張りを作り直し、そのたびに一覧を読み直していた（回数の上限なし。1 時間 3,000〜6,000 回） */
    const wdResetGap = () => WD_RESET_MS * [1, 5, 15][Math.min(decider.wdStreak || 0, 2)];
    async function resetNet() {
      decider.wdResetAt = local(); decider.wdResets++; decider.wdStreak = (decider.wdStreak || 0) + 1; logD([now(), 'watchdog reset']);
      if (deciderWatch) { try { deciderWatch(); } catch (e) { /* noop */ } live.subs = Math.max(0, live.subs - 1); deciderWatch = null; }
      if (testWatch) { try { testWatch(); } catch (e) { /* noop */ } testWatch = null; }
      Object.values(decider.ticketUnsubs).forEach((u) => { try { u(); } catch (e) { /* noop */ } }); decider.ticketUnsubs = {};
      Object.keys(decider.payUnsubs).forEach(stopUnpaidWatch);
      storesCache = null; pubCache = null; secretCache = null;
      const raw = fb.db && fb.db._derbyRaw ? fb.db._derbyRaw : fb.db;
      try { if (raw && typeof raw.disableNetwork === 'function') { await withTimeout(raw.disableNetwork(), 10000, 'disableNetwork'); await withTimeout(raw.enableNetwork(), 10000, 'enableNetwork'); } } catch (e) { noteErr(e, 'reset'); }
      decider.inTick = false; decider.nextTry = 0;
      if (pair.on) pairHello().catch(() => {});
    }
    /* 読み込み直しの前に、インターネットに届くかを 1 回だけ確かめる（2026-10-29 電波の悪い店）: 届かない（Wi-Fi が切れている）ときは読み込み直しても直らないので、
       読み込み直さずに、つなぎ直し（resetNet）だけを続ける（Wi-Fi が切れている間に何度も読み込み直さない）。届く（SDK だけが止まっている）ときは今までどおり読み込み直す。
       確かめ方: Firestore のサーバーに中身を見ない問い合わせ（no-cors）を 1 回・5 秒まで。env.probe があればそれ（テスト） */
    async function netReachable() {
      if (env.probe) { try { return !!(await env.probe()); } catch (e) { return false; } }
      if (typeof fetch !== 'function' || typeof location === 'undefined') return true; // ブラウザの外（node のテスト）は確かめない
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
      try { await withTimeout(fetch('https://firestore.googleapis.com/', { mode: 'no-cors', cache: 'no-store', credentials: 'omit' }), 5000, 'probe'); return true; } catch (e) { return false; }
    }
    const WD_KEY = 'casa.derby.wdReloads';
    function wdReloads(v) { // 読み込み直しの回数と時刻（端末に覚える。6 時間たったら忘れる）。v を渡すと書く・null で消す
      try {
        if (typeof localStorage === 'undefined') return { n: 0, at: 0 };
        if (v === null) { localStorage.removeItem(WD_KEY); return { n: 0, at: 0 }; }
        if (v) { localStorage.setItem(WD_KEY, JSON.stringify(v)); return v; }
        const o = JSON.parse(localStorage.getItem(WD_KEY) || 'null');
        return o && Date.now() - o.at < 6 * 3600000 ? { n: Number(o.n) || 0, at: Number(o.at) || 0 } : { n: 0, at: 0 };
      } catch (e) { return { n: 0, at: 0 }; }
    }
    async function watchdog() {
      if (!decider.running) return 'off';
      const L = local(), since = L - (decider.okAt || decider.startedAt || L);
      if (since < WD_RESET_MS) return 'ok';
      if (since >= WD_RELOAD_MS) {
        const reload = env.reload || (role === 'tv' && typeof location !== 'undefined' && location.reload ? () => location.reload() : null);
        if (!reload) return 'stuck';
        if (raceOnScreen()) return 'wait';
        if (decider.reloadAsked && L - decider.reloadAsked < 60000) return 'reloading';
        if (!(await netReachable())) { logD([now(), 'watchdog offline']); if (!decider.wdResetAt || local() - decider.wdResetAt >= wdResetGap()) await resetNet(); return 'offline'; }
        if (!decider.running || decider.okAt > L - WD_RELOAD_MS) return 'ok'; // 確かめている間に直った
        /* 2026-11-14 オーナー「上野のテレビめっちゃ落ちる」: 読み込み直しても直らないとき（クラウドの上限・弱い Wi-Fi）に 3 分おきに読み込み直しをくり返していた（枠切れの 14:10〜17:00 は全店のテレビが 3 分おき）。
           ①クラウドの上限（resource-exhausted）が理由のときは読み込み直さない（直らないうえ、読み込み直しのたびに全部読み直して枠を減らす）
           ②読み込み直しは、効かなければ間をあける: 1 回目 3 分 → 2 回目は 15 分後 → 3 回目からは 60 分に 1 回（うまく進んだら数え直し。回数は端末に覚える） */
        if (/resource-exhausted|quota/i.test(String(decider.lastErr || '')) && decider.lastErrAt && now() - decider.lastErrAt < 10 * 60000) return 'quota';
        const wr = wdReloads();
        if (wr.n >= 1 && Date.now() - wr.at < (wr.n >= 2 ? 60 : 15) * 60000) return 'backoff';
        wdReloads({ n: wr.n + 1, at: Date.now() });
        decider.reloadAsked = L; logD([now(), 'watchdog reload']);
        try { reload(); } catch (e) { /* noop */ }
        return 'reload';
      }
      if (!decider.wdResetAt || L - decider.wdResetAt >= wdResetGap()) { await resetNet(); return 'reset'; }
      return 'waiting';
    }
    /* 投票が始まったら、そのレースが見える店のテレビのゲームを DERBY に（2026-10-20 オーナー決定。Core.tvAutoPlan。1 レース 1 回＝レースに tvAutoAt の印）。
       店の settings.tvGame と derbySwitch/tv を同じ書き込みで（casa SLOT のテレビは derbySwitch/tv を見て、遊んでいる途中なら終わってから移る）。
       ルール: 決める係は店の設定のうち tvGame を 'derby' にすることだけできる */
    async function tvAuto(races) {
      const stores = await getStores(), plan = Core.tvAutoPlan(races, stores, now()), did = [];
      for (const x of plan) {
        const b = db.batch();
        x.stores.forEach((sid) => b.update(doc(COL.stores, sid), { 'settings.tvGame': 'derby' }));
        if (x.stores.length) { const sw = {}; x.stores.forEach((sid) => { sw[sid] = 'derby'; }); b.set(doc(COL.tvSwitch, 'tv'), sw, { merge: true }); }
        b.update(doc(COL.races, x.raceId), { tvAutoAt: now() });
        try { await b.commit(); if (x.stores.length) { storesCache = null; did.push('tv ' + x.raceId + ' ' + x.stores.join(',')); } } catch (e) { logD([now(), 'tvauto ' + ((e && e.code) || e)]); }
      }
      return did;
    }
    /* ---------- この店だけテストレース（2026-10-19）: スタッフのお願い derbyTestReq/<店舗> を見て、決める係（の鍵を持つ 1 台）が作る ----------
       その 3（2026-10-19）: 店のテレビが casa SLOT のときは、スタッフが押すと同じ書き込みで店のテレビのゲームを casa DERBY にする（今のスタッフの決まり tvGameOnly のまま）。
       発走まで 90 秒（switchSec）のお願いは、テレビが切り替わってから受付を始める（30 秒あとから）。終わったあと SLOT に戻すことはしない（オーナー決定） */
    let testWatch = null, testReqs = {};
    function ensureTestWatch() {
      if (testWatch) return;
      testWatch = db.collection(COL.testReq).onSnapshot((q) => { const o = {}; q.docs.forEach((d) => (o[d.id] = d.data())); testReqs = o; }, () => { testWatch = null; });
    }
    async function testRequests() { if (testWatch) return testReqs; const q = await db.collection(COL.testReq).get(), o = {}; q.docs.forEach((d) => (o[d.id] = d.data())); return o; } // 見張っていないとき（テスト）は 1 回読む
    const msOf = (v) => (v && v.toMillis ? v.toMillis() : Number(v) || 0);
    async function processTestReqs(sc, races) {
      const reqs = await testRequests(), t = now(), did = [];
      for (const sid of Object.keys(reqs)) {
        const q = reqs[sid]; if (!q || q.raceId || q.err) continue;
        const at = msOf(q.at); if (!at || t - at > Core.TEST_RACE.staleSec * 1000) continue; // 10 分より前のお願いは捨てる（止まっていた間のものを今ごろ作らない）
        const ref = doc(COL.testReq, sid), id = Core.testRaceId(sid, at), startIn = Core.testStartIn(q.startIn);
        /* 2026-12-12 やり直しの歯止め: テレビが来るのを待っている依頼は、最初の 3 回は今までどおり、そのあとは 10 秒に 1 回だけ確かめる（前は 2 秒ごとに約 40 件読んでいた）。
           作る途中で失敗した依頼は、ほかと同じ 10 秒 → 30 秒 → 60 秒 */
        const rk = 'test ' + id; if (retryHeld(rk)) continue;
        try {
        const made = data(await doc(COL.races, id).get());
        if (made) { await ref.set({ raceId: id, raceAt: made.at, doneAt: t }, { merge: true }); continue; } // 作ったあとに止まっていた: 印だけ
        if (usageMode() === 'min' || usageMode() === 'stop') { await ref.set({ err: 'busy', doneAt: t }, { merge: true }); did.push('test usage ' + sid); continue; } // 読み取りの枠（2026-11-25）: 最低限のときはテストのレースを作らない（本物のレースの分を残す）
        if (t - at > Core.TEST_RACE.tvWaitSec * 1000) { await ref.set({ err: 'tv_wait', doneAt: t }, { merge: true }); did.push('test tv_wait ' + sid); continue; } // その 4: 5 分待っても作れなかった（テレビがゲーム中のまま・進行役が戻らない）→ 理由を出してやめる
        const stRow = (await getStores()).find((s) => s.id === sid);
        if (!stRow) { await ref.set({ err: 'no_store', doneAt: t }, { merge: true }); continue; }
        let sec = startIn;
        if (startIn === Core.TEST_RACE.switchSec) { // その 4: 店のテレビを切り替えたお願い → その店の Fire TV が casa DERBY に来てから作る（来た時刻から quickSec）
          const w = await tvArrival(sid, at, t);
          if (w === 'waiting') { if (!q.wait) { await ref.set({ wait: 'tv', waitAt: t }, { merge: true }); did.push('test wait-tv ' + sid); } retryFail(rk, RETRY_WAITS[0]); continue; }
          if (w === 'arrived') sec = Core.TEST_RACE.quickSec;
        }
        /* v4: 投票は 60 秒（Core.testStages）。発走の 60 秒前から投票（startIn が 120 なら 60 秒待ってから） */
        const sg = Core.testStages(sec, sc.tuning); sec = sg.startIn;
        if (Core.testRaceBusy(races, sid, t, sec, sc.tuning, sc.timetable.rules || [])) { await ref.set({ err: 'busy', doneAt: t }, { merge: true }); did.push('test busy ' + sid); continue; }
        if (boat) { const sp = Core.testRaceSpan(t, sec, sc.tuning); let hit = null; try { hit = await boat.testBusy(sp[0], sp[1]); } catch (e) { hit = null; } if (hit) { await ref.set({ err: 'busy', doneAt: t }, { merge: true }); did.push('test busy(boat) ' + sid); continue; } } // casa BOAT（全店同時）と被る時間には作らない（2026-11-20）
        const r = await writeRace({ id, at: t + sec * 1000, payout: Core.TEST_RACE.payout, scope: 'all', storeId: sid, test: true }, sc, sg); // 管理画面の「テストのレースを作る」と同じ形（その店だけ）＋ test。2 段は押した時刻から（Core.testStages。2026-10-19 その 2）
        await ref.set({ raceId: r.id, raceAt: r.at, doneAt: t }, { merge: true });
        did.push('test ' + r.id); retryOk(rk);
        } catch (e) { retryFail(rk); throw e; }
      }
      return did;
    }
    /* その 4（2026-10-20）: その店の Fire TV が casa DERBY に来たか（Core.testTvWait。derbyTvs の名乗りの時刻）。待っている間だけ、決める係の 1 回ごとに 1 回読む。
       derbyTvs を決める係が読めるのは新しいルールから（貼り直しの前は読めない → null ＝今までどおりすぐ作る。10 分ごとに読めるか確かめ直す） */
    let tvsDeniedAt = 0;
    async function tvArrival(sid, reqAt, t) {
      if (tvsDeniedAt && local() - tvsDeniedAt < 10 * 60000) return null;
      let q;
      try {
        /* 5 回目の穴探し: にせの名乗りを大量に作られても読み過ぎない（30 件まで）。許可したその店のテレビ（derbyConfig/secret の tvOk）は必ず入れる */
        q = await db.collection(COL.tvs).where('store', '==', sid).limit(30).get(); tvsDeniedAt = 0;
        const have = new Set(q.docs.map((d) => d.id)), okm = await tvOkMap(), add = Object.keys(okm).filter((id) => okm[id] && okm[id].store === sid && !have.has(id)).slice(0, 10);
        for (const id of add) { const sn = await doc(COL.tvs, id).get(); if (sn.exists) q.docs.push(sn); }
      }
      catch (e) { if (e && e.code === 'permission-denied') { tvsDeniedAt = local(); logD([now(), 'tvs denied']); } return null; }
      return Core.testTvWait(q.docs.map((d) => { const x = d.data() || {}; return { store: x.store, kind: x.kind, at: msOf(x.at) }; }), sid, reqAt, t);
    }
    // スタッフ: 進行役のテレビがいるか（決める係の鍵の期限。鍵は 20 秒ごとに延ばすので、止まると 60 秒以内に切れる）
    /* 進行役のテレビが止まっていないか（2026-10-28。スタッフの画面・管理画面の赤い知らせ。Core.deciderStall）: 鍵 1 件＋レース（見張りがあれば読まない）＋公開の時刻表（5 分のキャッシュ）。
       sid: この店（スタッフ）／null: 全店（管理画面） → { lock: { until, at, lastTickAt, store, kind, role, lastErr, lastErrAt } | null, stall: null | { reason, since, min, raceId }, text, now } */
    async function deciderHealth(sid) {
      await ready();
      const [l, races, sched, pub, stores] = await Promise.all([doc(COL.lock, 'decider').get().then(data).catch(() => null), getRaces().catch(() => []), getSchedule(), getPublic().catch(() => Core.DEFAULT_TUNING), sid ? Promise.resolve(null) : getStores().catch(() => [])]);
      const t = now(), rules = Array.isArray(sched.rules) ? sched.rules : [], ids = sid ? [sid] : (stores || []).map((s) => s.id), seen = {}, list = [];
      ids.forEach((s) => Core.todayRaces(rules, s, t, pub).forEach((e) => { if (!seen[e.id]) { seen[e.id] = 1; list.push(e); } }));
      const lock = l ? { until: l.until || 0, at: l.at || 0, lastTickAt: l.lastTickAt || null, store: l.store || null, kind: l.kind || 'account', role: l.role || null, uid: l.uid || null, lastErr: l.lastErr || null, lastErrAt: l.lastErrAt || null } : null;
      const stall = Core.deciderStall({ t, lock, schedule: list, raceIds: races.map((r) => r.id), tuning: pub });
      return { lock, stall, text: Core.deciderStallText(stall), now: t };
    }
    async function deciderAlive() { const l = data(await doc(COL.lock, 'decider').get()); return !!(l && l.until > now()); }
    /* スタッフ: テストレースの前の様子。鍵（derbyLock/decider）には最後の決める係の店 store が残る。進行役を替える・やめると管理画面が鍵を消すので、
       鍵が残っていて期限が切れている＝選ばれた進行役のテレビがいま DERBY を映していない（その店が SLOT になっているだけ） */
    async function testPre() {
      const [l, sw, q] = await Promise.all([doc(COL.lock, 'decider').get().then(data).catch(() => null), doc(COL.tvSwitch, 'tv').get().then(data).catch(() => null), doc(COL.testReq, store).get().then(data).catch(() => null)]);
      const alive = !!(l && l.until > now()), game = sw && sw[store] === 'derby' ? 'derby' : 'slot', dStore = (l && l.store) || null;
      return { alive, game, dStore, dGame: dStore ? (sw && sw[dStore] === 'derby' ? 'derby' : 'slot') : null, wake: !alive && dStore === store && game === 'slot', sw, q };
    }
    async function testRace(pin, startIn, o) {
      await staffEnsure(pin);
      o = o || {};
      const p = await testPre();
      if (!p.alive && !p.wake) throw p.dStore && p.dGame === 'slot' ? E(409, 'decider_slot', '進行役のテレビ（' + storeNameOf(await getStores().catch(() => null))(p.dStore) + '）が casa SLOT になっています') : E(409, 'no_decider', '進行役のテレビがありません');
      const switching = p.game === 'slot' && o.switchTv !== false;
      let sec = Core.testStartIn(startIn);
      if (switching && !p.wake) sec = Math.max(sec, Core.TEST_RACE.switchSec); // ほかの店の進行役がすぐ作る → テレビが切り替わって読み込む時間を足す
      const pubT = await getPublic();
      const runIn = Core.testStages(sec, pubT).startIn; // 実際の発走まで（投票 60 秒）
      if (Core.testRaceBusy(await getRaces(true), store, now(), runIn, pubT, [])) throw E(409, 'busy', 'いまはテストのレースを作れません（投票中・レース中か、もうすぐ次のレースです）');
      /* casa BOAT と被る時間（2026-11-20）: ボートの「いまの状態」の 1 件（boatLive/all）だけ読んで、いまのレース・次のレースと重なるなら断る。
         読めない（ボートの決まりを入れる前）ときは見ない。進行役も作る前にもう一度、時刻表まで見て確かめる（processTestReqs） */
      { const bl = await doc('boatLive', 'all').get().then(data).catch(() => null);
        if (bl) { const sp = Core.testRaceSpan(now(), runIn, pubT), hit = (a, b) => a < sp[1] && sp[0] < b, c = bl.race, n = bl.next;
          if ((c && c.status !== 'void' && c.refunded !== true && hit(c.openAt, c.endAt)) || (n && hit(n.openAt, n.at + 6 * 60000))) throw E(409, 'busy', 'いまはテストのレースを作れません（ボートレースの時間です）'); } }
      const write = async () => {
        const b = db.batch();
        b.set(doc(COL.testReq, store), { at: FieldValue.serverTimestamp(), by: uid(), startIn: sec });
        if (switching) { b.update(doc(COL.stores, store), { 'settings.tvGame': 'derby' }); b.set(doc(COL.tvSwitch, 'tv'), { [store]: 'derby' }, { merge: true }); }
        await b.commit();
      };
      try { await write(); }
      catch (e) {
        if (!(e && e.code === 'permission-denied')) throw mapErr(e);
        staffOk = null; await staffEnsure(pin); // PIN が変わっていた → bad_pin。登録し直せたら 1 回だけやり直す
        try { await write(); } catch (e2) { if (e2 && e2.code === 'permission-denied') throw E(429, 'too_soon', '少し待ってからもう一度押してください'); throw mapErr(e2); }
      }
      return { ok: true, pending: true, startIn: sec, runIn, switched: switching, wait: p.wake };
    }
    async function testRaceStatus(pin) {
      await staffEnsure(pin);
      const p = await testPre(), q = p.q;
      return { decider: p.alive, deciderStore: p.dStore, deciderGame: p.dGame, deciderName: p.dStore && !p.alive ? storeNameOf(await getStores().catch(() => null))(p.dStore) : null, game: p.game, wake: p.wake,
        req: q ? { at: msOf(q.at), startIn: q.startIn, raceId: q.raceId || null, raceAt: q.raceAt || null, err: q.err || null, wait: q.wait || null } : null }; // wait: その 4（テレビが casa DERBY に来るのを待っている）
    }

    /* ---------- 進行役のテレビ（2026-10-19: パスワードを打たずに管理画面の 1 タップで） ----------
       パスワードのないテレビ（匿名ログイン）は derbyTvs/<uid> に名乗る（店舗・端末の種類・連絡の時刻・画面に出す 4 けたの数字）。書くのは起動時と 5 分ごとだけ。
       自分の 2 件だけを見張る: derbyTvs/<uid> の ask（管理画面が「進行役にする」を押した＝数字を出す）と、derbyDeciders/<uid>（選ばれた＝決める係になる・消えたら止める） */
    const PAIR_BEAT_MS = 10 * 60000, /* 2026-11-14 無料枠: テレビの名乗り 5 分 → 10 分（管理画面の「連絡がありません」は 12 分から） */ PAIR_ASK_MS = 3 * 60000;
    const pair = { on: false, code: null, askAt: 0, decider: false, role: null, cbs: [], unsubs: [], timer: null, askT: null, err: '' }; // role: 'primary' | 'backup'（2026-10-28 予備）
    const canDecide = () => mode === 'tv' || pair.decider;
    function pairState() { const asking = !pair.decider && pair.askAt > 0 && now() - pair.askAt < PAIR_ASK_MS; return { on: pair.on, code: pair.code, asking, decider: pair.decider, role: pair.decider ? pair.role || 'primary' : null, account: mode === 'tv' }; }
    function pairEmit() {
      clearTimeout(pair.askT); const s = pairState();
      if (s.asking && typeof setTimeout !== 'undefined') pair.askT = setTimeout(pairEmit, Math.max(500, PAIR_ASK_MS - (now() - pair.askAt) + 200)); // 3 分たったら数字を消す
      pair.cbs.slice().forEach((cb) => { try { cb(s); } catch (e) { /* noop */ } });
    }
    function newCode() { let n; try { const c = cryptoOf(); if (!c) throw new Error('no crypto'); const a = new Uint32Array(1); c.getRandomValues(a); n = a[0] % 10000; } catch (e) { n = Math.floor(Math.random() * 10000); } return String(n).padStart(4, '0'); }
    const tvKind = () => (typeof navigator !== 'undefined' && /casaTV/.test(navigator.userAgent || '') ? 'casatv' : 'browser');
    /* 名乗り（derbyTvs.at）は決める係の見回りとは別のタイマー（5 分ごと）。返事が来なくても次の名乗りは止まらない（上限 15 秒。2026-10-28） */
    async function pairHello() { if (!pair.on) return; const d = { store, kind: tvKind(), at: FieldValue.serverTimestamp(), code: pair.code }; if (HEALTH && HEALTH.summary) { try { d.h = HEALTH.summary(); } catch (e) { /* 付けない */ } } await withTimeout(doc(COL.tvs, uid()).set(d, { merge: true }), OP_TIMEOUT_MS, 'hello'); } // h: テレビの調子（2026-10-29。v2/tvhealth.js・ルールの tvHealthOk）
    function startPair() {
      if (pair.on || role !== 'tv' || mode !== 'anon' || !store || !/^[a-z0-9_-]{1,32}$/.test(store) || opts.pair === false) return;
      pair.on = true; pair.code = opts.pairCode || newCode(); // 数字は起動のたびに作り直す（5 分ごとの連絡では変えない＝確認の途中で変わらない）
      pairHello().catch((e) => { pair.err = 'hello ' + ((e && e.code) || ''); });
      if (typeof setInterval !== 'undefined' && opts.deciderAuto !== false) pair.timer = setInterval(() => pairHello().catch(() => {}), PAIR_BEAT_MS);
      pair.unsubs.push(doc(COL.tvs, uid()).onSnapshot((s) => {
        const d = data(s), a = d && typeof d.ask === 'number' ? d.ask : 0; if (a === pair.askAt) return;
        pair.askAt = a;
        /* 2026-12-05 3 回目の点検: 管理画面がくじで作った確認の数字（ask の下 4 けた）を画面に出し、名乗り（code）にも書き戻す（管理画面はこの書き戻しを見て同じ数字を出す）。
           4 回目: 新しい管理画面は ask を小数つき（+0.5）で書く＝その印があるときだけ差し替える */
        if (a > 0 && a % 1 !== 0 && now() - a < PAIR_ASK_MS) { const c = String(Math.floor(a) % 10000).padStart(4, '0'); if (c !== pair.code) { pair.code = c; pairHello().catch(() => {}); } } // 小数つきの ask（新しい管理画面）だけ。古い管理画面（整数）は今までどおり自分の数字（2026-12-05 4 回目）
        pairEmit();
      }, () => {}));
      pair.unsubs.push(doc(COL.deciders, uid()).onSnapshot((s) => {
        if (!pair.known) { pair.known = true; uLater(() => meter.settle()); } // 進行役かどうかが分かった（2026-12-12 停止）: 進行役でなければ、停止中はここで見張りを外す
        const on = !!(s && s.exists), d = on && typeof s.data === 'function' ? s.data() || {} : {}, rl = on ? (d.role === 'backup' ? 'backup' : 'primary') : null;
        if (on === pair.decider) { if (rl !== pair.role) { pair.role = rl; logD([now(), 'role ' + rl]); decider.nextTry = 0; pairEmit(); } return; } // 進行役 ⇔ 予備が変わった: 次の見回りで鍵を読み直す
        pair.decider = on; pair.role = rl; logD([now(), on ? 'paired ' + rl : 'unpaired']);
        if (on) { if (opts.decider !== false) startDecider(); }
        else { stopDecider(); decider.leader = false; decider.until = 0; meter.settle(); }
        pairEmit();
      }, () => { if (!pair.known) { pair.known = true; meter.settle(); } }));
      pairEmit();
    }
    function onPair(cb) { if (typeof cb !== 'function') return () => {}; pair.cbs.push(cb); try { cb(pairState()); } catch (e) { /* noop */ } return () => { const i = pair.cbs.indexOf(cb); if (i >= 0) pair.cbs.splice(i, 1); }; }

    function startDecider() {
      if (decider.running || typeof setTimeout === 'undefined' || opts.deciderAuto === false) return;
      decider.running = true; decider.startedAt = local();
      /* 見回りは必ず次を予約する（2026-10-28: 中で待ち続けると次が始まらなかった。deciderTick は時間の上限つきで投げない。念のため finally でも）。
         2026-10-29: テレビの ready は時刻合わせを 8 秒までしか待たなくなった → 決める係の最初の見回りは今までどおり時刻合わせの終わりを待つ（clockLoop。待つ間も見張り番は動く） */
      let clockWaited = !clockP;
      const loop = async () => { if (!decider.running) return; if (!clockWaited) { clockWaited = true; try { await clockP; } catch (e) { /* noop */ } if (!decider.running) return; } try { await deciderTick(); } catch (e) { noteErr(e, 'loop'); } finally { if (decider.running) { clearTimeout(decider.timer); decider.timer = setTimeout(loop, BEAT_MS); } } };
      loop();
      clearInterval(decider.wdTimer); decider.wdTimer = setInterval(() => { watchdog().catch((e) => noteErr(e, 'watchdog')); }, 10000); // 見張り番は見回りとは別のタイマー
    }
    function stopDecider() { lockUnlisten(); secretUnlisten(); if (typeof boat !== 'undefined' && boat) boat.stop(); decider.running = false; clearTimeout(decider.timer); clearInterval(decider.wdTimer); decider.wdTimer = null; Object.values(decider.ticketUnsubs).forEach((u) => u()); decider.ticketUnsubs = {}; Object.keys(decider.payUnsubs).forEach(stopUnpaidWatch); }

    /* ---------- テレビの手元の写し（2026-10-29 電波の悪い店） ----------
       テレビは、見張りで届いたレース（このテレビに見えるもの・2 時間前から 12 件まで）・店舗・公開の設定・時刻表・参加人数と、もう読めた本物の結果（seed）を
       端末（localStorage 'casa.derby.tvsnap.<店>'）に 15 秒に 1 回（中身が変わったときだけ）覚える。
       読み込み直し・アプリの起動のときに通信がつながらなくても、覚えた写しで待ち時間・投票・前のレースの画面をすぐ出せる（12 時間より古い写しは使わない）。
       つながったら本物の中身に入れ替わる。結果をこのテレビで作ることはしない（覚えるのは決める係が決めて読めた本物だけ） */
    const SNAP_V = 1, SNAP_MAX_AGE = 12 * 3600e3, SNAP_EVERY_MS = opts.snapEveryMs != null ? opts.snapEveryMs : 15000;
    const snapKey = () => 'casa.derby.tvsnap.' + (store || '');
    const snapStore = () => { if (opts.snapStore) return opts.snapStore; try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } };
    function snapLoad() {
      if (role !== 'tv' || !store || opts.snap === false) return null;
      try { const ls = snapStore(), x = ls && JSON.parse(ls.getItem(snapKey()) || 'null'); if (!x || x.v !== SNAP_V || x.store !== store || !(local() - x.at < SNAP_MAX_AGE) || !Array.isArray(x.races) || !Array.isArray(x.stores) || !x.pub) return null; return x; } catch (e) { return null; }
    }
    let snapLast = '', snapAt = 0;
    function snapSave(races, stores, pub) {
      if (role !== 'tv' || !store || opts.snap === false || local() - snapAt < SNAP_EVERY_MS) return;
      snapAt = local();
      try {
        const ls = snapStore(); if (!ls) return;
        const lo = now() - WINDOW, rs = races.filter((r) => r && r.id && r.at >= lo && Core.visibleTo(r, store)).slice(-12), res = {};
        rs.forEach((r) => { if (resultCache[r.id]) res[r.id] = resultCache[r.id]; });
        const body = JSON.stringify({ races: rs, stores, pub, sched: schedCache, counts: countsCache, results: res });
        if (body === snapLast || body.length > 600000) return; // 大きすぎるときは覚えない（casa SLOT と同じ保存領域）
        snapLast = body;
        ls.setItem(snapKey(), '{"v":' + SNAP_V + ',"store":' + JSON.stringify(store) + ',"at":' + Math.round(local()) + ',' + body.slice(1));
      } catch (e) { /* 保存できない端末: 覚えないだけ */ }
    }
    /* つながっているか（テレビ。2026-10-29）: { up: true | false, at }。レースの一覧の見張りが「手元の写し（fromCache）」になったら false、サーバーから届いたら true。まだ分からなければ null */
    let linkState = null;

    /* ---------- リアルタイム（onSnapshot → state / race / vote / next / reload / payout） ---------- */
    function subscribe(handlers, o) {
      handlers = handlers || {}; o = o || {};
      const unsubs = [], raceHooks = []; let closed = false, races = [], stores = null, pub = null, lastStatus = {}, seq = null, rseq = null, timer = null, opened = false;
      /* テレビは止まらない見張り（2026-10-29 電波の悪い店）: ログインできない・見張りがエラーで止まった → 全部の見張りを作り直す（2 → 4 → 8 … 60 秒あけて。サーバーから届いたら元に戻す）。
         以前は 1 回止まると二度とつなぎ直さず、10 秒ごとの読み直しも見張りの古い写しを返していた（画面が古いまま）。スマホ・スタッフは今までどおり */
      const TV = role === 'tv';
      let healN = 0, healT = null, snapOnly = false;
      const fresh = (q) => !(q && q.metadata && q.metadata.fromCache);
      const emit = async () => {
        if (closed || !stores || !pub) return;
        try {
          const s = await compose(store, races, stores, pub);
          if (closed) return;
          for (const r of races) { if (!Core.visibleTo(r, store)) continue; const k = r.status + (r.revealAt || 0); if (lastStatus[r.id] !== k) { const first = lastStatus[r.id] === undefined; lastStatus[r.id] = k; if (!first && handlers.race) handlers.race(Core.publicRace(r, { role: VIEW, store, result: resultCache[r.id] })); } }
          if (snapOnly) s.fromSnap = true; // 手元の写しだけで出している（つながったら消える）
          if (handlers.state) handlers.state(s);
          if (TV && !snapOnly) snapSave(races, stores, pub);
        } catch (e) { if (handlers.error) handlers.error(e); }
      };
      const soon = () => { clearTimeout(timer); timer = setTimeout(emit, 150); };
      function teardown() { unsubs.splice(0).forEach((u) => { try { u(); } catch (e) { /* noop */ } }); }
      function heal() {
        if (closed || !TV || healT) return;
        teardown();
        const ms = Math.min(60000, 2000 * 2 ** Math.min(healN++, 5));
        healT = setTimeout(() => { healT = null; start(); }, ms);
      }
      const fail = (e) => { if (handlers.error) handlers.error(e); if (TV) heal(); };
      /* 観戦の休止（2026-11-25 読み取りの枠）: 見るだけ（WATCH）は、節約・最低限のとき・この端末の上限を超えたときに見張りを全部止めて error（503 usage_pause）を 1 回知らせる */
      const watchPaused = () => {
        if (!WATCH || meter.view.watchOk()) return false;
        if (!closed) { closed = true; clearTimeout(timer); teardown(); if (handlers.error) { try { handlers.error(E(503, 'usage_pause', USAGE.TXT_WATCH)); } catch (e) { /* noop */ } } }
        return true;
      };
      const setLink = (up) => { if (up) healN = 0; if (linkState && linkState.up === up) return; linkState = { up, at: local() }; if (handlers.link) { try { handlers.link(Object.assign({}, linkState)); } catch (e) { /* noop */ } } };
      if (TV) { // 手元の写し（上）: あればすぐ画面に出す（本物が届いたら入れ替わる）
        const sn = snapLoad();
        if (sn) {
          races = sn.races; stores = sn.stores; pub = Object.assign({}, Core.DEFAULT_TUNING, sn.pub || {}); snapOnly = true;
          if (!schedCache && sn.sched) { schedCache = Object.assign({ rules: [] }, sn.sched); schedAt = 0; }
          if (!countsCache && sn.counts) countsCache = sn.counts;
          Object.keys(sn.results || {}).forEach((id) => { if (!resultCache[id] && sn.results[id] && sn.results[id].seed != null) resultCache[id] = sn.results[id]; });
          setTimeout(emit, 0);
        }
      }
      const start = () => ready().then(() => {
        if (closed || watchPaused()) return;
        live.subs++; unsubs.push(() => { live.subs--; });
        const gotRaces = (list) => { races = list; live.races = races; snapOnly = false; schedDirty = true; /* レースの一覧が変わった → 公開の時刻表も次に読み直す（2026-10-27） */ raceHooks.forEach((f) => { try { f(); } catch (e) { /* noop */ } }); if (!opened) { opened = true; if (handlers.open) handlers.open(); if (handlers.hello) handlers.hello({ now: now(), store, role }); } soon(); };
        let full = false;
        const startFull = () => { // テレビ・スタッフ（とスマホの予備）: レースの一覧・店舗・設定を見張る
          if (full) return; full = true;
          const since = now() - WINDOW;
          /* テレビ: 手元に写しが無いときの空の写し（通信が切れたまま見張りを始めた）は使わない（前のレース・写しを空で消さない） */
          unsubs.push(db.collection(COL.races).where('at', '>=', since).orderBy('at').limit(RACE_LIST_MAX).onSnapshot((q) => { if (TV && !fresh(q) && q.empty && races.length) return; gotRaces(q.docs.map((d) => d.data())); }, fail));
          if (TV) unsubs.push(db.collection(COL.races).where('at', '>=', since).orderBy('at').limit(RACE_LIST_MAX).onSnapshot({ includeMetadataChanges: true }, (q) => setLink(fresh(q)), () => {})); // つながっているか（同じ問い合わせ＝読み取りは増えない）
        unsubs.push(db.collection(COL.stores).onSnapshot((q) => {
          if (TV && !fresh(q) && q.empty && stores && stores.length) return;
          stores = q.docs.map((d) => Object.assign({ id: d.id }, d.data())); storesCache = stores; storesAt = local();
          const st = stores.find((x) => x.id === store);
          if (st) { // 「次へ」・再読み込み: 最初の値を基準にして、増えたら知らせる
            if (seq != null && (st.nextSeq || 0) > seq && handlers.next) handlers.next({ store, nextSeq: st.nextSeq || 0 });
            if (rseq != null && (st.reloadSeq || 0) > rseq && handlers.reload && role === 'tv') handlers.reload({ store, at: now(), reloadSeq: st.reloadSeq || 0 });
            seq = st.nextSeq || 0; rseq = st.reloadSeq || 0;
          }
          soon();
        }, fail));
        if (role !== 'phone' && !WATCH) unsubs.push(doc(COL.counts, 'live').onSnapshot((s) => { if (TV && !fresh(s) && !s.exists && countsCache) return; countsCache = s.exists ? s.data() : {}; meter.see(countsCache._um, COL.counts + '/live'); /* 読み取りの枠のモード（2026-11-25） */ soon(); }, () => {}));
        unsubs.push(doc(COL.config, 'public').onSnapshot((s) => { if (TV && !fresh(s) && !s.exists && pub) return; pub = Object.assign({}, Core.DEFAULT_TUNING, s.exists ? s.data() : {}); pubCache = pub; pubAt = local(); soon(); }, fail));
        };
        if (role === 'phone' || WATCH) { // スマホ・見るだけ（WATCH）: 「いまの状態」1 件だけ（変わったときに 1 回読む）
          unsubs.push(doc(COL.live, store).onSnapshot((s) => {
            if (!s.exists) { startFull(); return; }
            const d = s.data(); meter.see(d.um, COL.live + '/' + store); /* 読み取りの枠のモード（2026-11-25） */ if (watchPaused()) return; stores = d.stores || []; storesCache = stores; storesAt = local(); pub = Object.assign({}, Core.DEFAULT_TUNING, d.pub || {}); pubCache = pub; pubAt = local();
            gotRaces(d.races || []);
          }, () => startFull()));
        } else startFull();
        if (o.vid) { // スマホ: 自分の票の組（1 票目と初参加ボーナスの 2 票目。消えた＝番号を空けられたら vote: null・released: true）と、発表のあとの当たり
          const vid1 = Core.baseVid(o.vid), vid2 = vid1 + '~2';
          let lastKey = '', v1L = null, v2L = null, got1 = false, got2 = false; const payW = {};
          /* 追加の券（2026-11-18）: 1 票目の xn が増えたら ~b1〜 を 1 枚ずつ見張る（当たりの印 payoutId も届く）。xn が 0 なら何も見張らない＝読み取りは増えない */
          const xW = {}, xL = {}, xGot = {};
          const xsNow = () => { const n = Core.extraCount(v1L), o = []; for (let k = 1; k <= n; k++) if (xL[k] && xL[k].owner === uid()) o.push(xL[k]); return o; };
          const watchExtras = () => {
            const n = Core.extraCount(v1L);
            for (let k = 1; k <= n; k++) {
              if (xW[k]) continue; const id = Core.extraVid(vid1, k);
              xW[k] = doc(COL.votes, id).onSnapshot((s) => { const v = data(s); xL[k] = v; xGot[k] = true; if (v) live.votes[id] = v; else delete live.votes[id]; pushVote(); watchPayout(v); }, () => { xGot[k] = true; pushVote(); });
            }
          };
          live.xs[vid1] = xsNow;
          const pushVote = async () => {
            if (!got1 || !got2) return; // 2 つとも最初の値が届いてから
            if (!v1L) { const k = 'released'; if (k !== lastKey) { lastKey = k; if (handlers.vote) handlers.vote({ vote: null, released: true, vid: vid1 }); } return; }
            for (let k = 1; k <= Core.extraCount(v1L); k++) if (!xGot[k]) return; // 追加の券も最初の値が届いてから
            const pr = await pairOf(v1L, v2L, undefined, xsNow()), view = { vote: pr.vote, vote2: pr.vote2, bonus: pr.bonus, stamp: pr.stamp, ask: pr.ask, extra: pr.extra, bpt: pr.bpt }, k = JSON.stringify(view);
            if (k !== lastKey) { lastKey = k; if (handlers.vote) handlers.vote(view); }
          };
          const watchPayout = (v) => {
            if (!v || !v.payoutId || payW[v.payoutId]) return;
            const r = races.find((x) => x.id === v.raceId); if (!r || r.status !== 'done') return;
            const pidW = v.payoutId;
            payW[pidW] = doc(COL.payouts, pidW).onSnapshot((ps) => { const pd = data(ps); if (pd) live.payouts[pidW] = pd; pushVote(); }, () => { delete payW[pidW]; });
          };
          live.watch2[vid1] = true;
          unsubs.push(() => { delete live.votes[vid1]; delete live.votes[vid2]; delete live.watch2[vid1]; delete live.xs[vid1]; Object.keys(payW).forEach((k) => payW[k]()); Object.keys(xW).forEach((k) => { xW[k](); delete live.votes[Core.extraVid(vid1, k)]; }); });
          const onVote = (which) => (s) => {
            const v = data(s), id = which === 1 ? vid1 : vid2;
            if (which === 1) { v1L = v; got1 = true; } else { v2L = v && v.owner === uid() ? v : null; got2 = true; }
            if (v) live.votes[id] = v; else delete live.votes[id];
            if (which === 1 && !v) delete bonusMemo[vid1]; // 番号を空けられた（もう一度投票したらボーナスを確かめ直す）
            if (which === 1 && v) watchExtras();
            pushVote(); watchPayout(v);
          };
          unsubs.push(doc(COL.votes, vid1).onSnapshot(onVote(1), fail));
          unsubs.push(doc(COL.votes, vid2).onSnapshot(onVote(2), () => { got2 = true; v2L = null; pushVote(); })); // 古いルール（2 票目が読めない）でも 1 票目は届く
          raceHooks.push(() => { if (v1L) { const r = races.find((x) => x.id === v1L.raceId); if (r && r.status === 'done') { pushVote(); watchPayout(v1L); watchPayout(v2L); xsNow().forEach(watchPayout); } } });
        }
        if (role === 'staff' && (handlers.payout || handlers.wins)) { // スタッフ: 今日の当たり一覧（発表済み）を見張る。新しい当たり・受け取り（スタッフ・お客さんのスライドのどちらでも）が届く
          const seen = {}; let un = null, dayT = null;
          const watchDay = () => {
            if (closed) return; const h = (pubCache || Core.DEFAULT_TUNING).dayStartHour, today = Core.bizDate(now(), h);
            if (un) un();
            un = db.collection(COL.payouts).where('storeId', '==', store).where('revealed', '==', true).where('day', '==', today).onSnapshot((q) => {
              const names = storeNameOf(stores), list = q.docs.map((d) => Core.payoutView(effPay(d.data()), names, true));
              list.forEach((p) => { const k = p.status + (p.paidAt || ''); if (seen[p.pid] !== undefined && seen[p.pid] !== k && p.status === 'paid' && handlers.payout) handlers.payout({ payout: p }); seen[p.pid] = k; });
              if (handlers.wins) handlers.wins({ date: today, wins: Core.sortWins(list) });
            }, () => {});
            dayT = setTimeout(watchDay, Math.max(1000, Math.min(2 ** 31 - 1, Core.expireAtFor(now(), h) - now() + 1000)));
          };
          watchDay(); unsubs.push(() => { clearTimeout(dayT); if (un) un(); });
        }
        const iv = setInterval(() => { if (!watchPaused()) emit(); }, 1000); unsubs.push(() => clearInterval(iv)); // 時刻で変わる場面（締切・ゲート）と、テレビの結果の読み込み
      }).catch(fail);
      if (TV) { const iv0 = setInterval(() => { if (!unsubs.length) emit(); }, 1000); start(); return function () { closed = true; clearTimeout(timer); clearTimeout(healT); clearInterval(iv0); teardown(); }; } // テレビ: つなぎ直しを待つ間も（手元の写しで）毎秒の更新を続ける
      start();
      return function () { closed = true; clearTimeout(timer); unsubs.forEach((u) => { try { u(); } catch (e) { /* noop */ } }); };
    }

    /* ---------- 管理（マスターのメールアドレスでログイン） ---------- */
    /* 5 回目の穴探し: 名乗り（derbyTvs）の一覧は新しい順に 100 件まで（にせの名乗りを大量に作られても読み過ぎない）。
       許可したテレビ・進行役・予備（多くて数台）は一覧から漏れても 1 件ずつ足す（本物は必ず入る） */
    const tvsRecent = async () => { const q = await db.collection(COL.tvs).where('at', '>=', Ts(now() - 14 * 86400000)).orderBy('at', 'desc').limit(100).get(); return { docs: q.docs.slice() }; };
    async function tvsAddKnown(q, okm, roleIds) {
      const have = new Set(q.docs.map((d) => d.id)), want = Object.keys(okm || {}).concat(roleIds || []).filter((id, i, a) => a.indexOf(id) === i && !have.has(id)).slice(0, 20);
      for (const id of want) { try { const sn = await doc(COL.tvs, id).get(); if (sn.exists && msOf((sn.data() || {}).at) >= now() - 14 * 86400000) q.docs.push(sn); } catch (e) { /* 飛ばす */ } }
    }
    const tvOkDoc = (id, tv) => Object.assign({ tvOk: { [id]: { store: (tv && tv.store) || null, at: now() } } }, tv && typeof tv.store === 'string' && /^[a-z0-9_-]{1,32}$/.test(tv.store) ? { tvByStore: { [tv.store]: id } } : {}); // 2026-12-05: 店ごとの許可したテレビも
    const isMasterNow = () => { const u = auth.currentUser; return !!(u && u.email && cfg.masterEmail && u.email === cfg.masterEmail); };
    // 管理画面を開いたとき（2026-12-05）: この端末にマスターのログインが残っているか（残っていれば admin(null) でパスワードなしに入れる）
    async function adminSession() { try { await ready(); } catch (e) { return false; } return isMasterNow(); }
    // ログアウト（2026-12-05）: Firebase のログインも消す（残すと次に開いたときそのまま入れてしまう）
    async function adminSignOut() { try { await auth.signOut(); } catch (e) { /* noop */ } readyP = null; mode = null; }
    function admin(password) {
      let signed = null;
      const login = async () => {
        if (!signed) signed = (async () => {
          /* password が null（2026-12-05）: パスワードを端末に覚えない代わりに、Firebase のログイン（この端末に保存されるマスターのログイン）が残っていればそのまま使う */
          if (password == null) { await ready(); if (!isMasterNow()) { signed = null; throw E(401, 'bad_password', 'ログインし直してください'); } mode = 'master'; }
          else try { await auth.signInWithEmailAndPassword(cfg.masterEmail, password); mode = 'master'; readyP = null; await ready(); }
          catch (e) { signed = null; if (e && e.status) throw e; throw E(401, 'bad_password', '管理パスワードがちがいます'); }
          // 最初の 1 回: 設定のドキュメントがなければ作る
          const sec = await doc(COL.config, 'secret').get();
          if (!sec.exists) { const salt = randId('', 16); await doc(COL.config, 'secret').set({ tuning: Core.DEFAULT_TUNING, timetable: { rules: [] }, salt, moneyUnit: Core.MONEY_PER_TICKET }); await doc(COL.config, 'public').set(Core.publicTuning(Core.DEFAULT_TUNING)); }
          else if (sec.data().moneyUnit !== Core.MONEY_PER_TICKET) { // お金の単位の移行（2026-10-16「払い戻しは額。1 枚 = 100」）: 時刻表の払い戻しの合計・上限・まだ決めていないレースの設定額を ×100（1 回だけ）
            const M = Core.MONEY_PER_TICKET, sd = sec.data(), tt = JSON.parse(JSON.stringify(sd.timetable || { rules: [] })), tu = Object.assign({}, sd.tuning || {});
            (tt.rules || []).forEach((r) => { if (typeof r.payout === 'number') r.payout *= M; (r.races || []).forEach((y) => { if (typeof y.payout === 'number') y.payout *= M; }); });
            ['payoutCap', 'payoutCapDay'].forEach((k) => { if (typeof tu[k] === 'number') tu[k] *= M; });
            const up = await db.collection(COL.races).where('status', '==', 'upcoming').get();
            for (const d of up.docs) { const x = data(await doc(COL.secrets, d.id).get()); if (x && typeof x.payoutTarget === 'number') await doc(COL.secrets, d.id).set({ payoutTarget: x.payoutTarget * M }, { merge: true }); }
            await doc(COL.config, 'secret').set({ timetable: tt, tuning: tu, moneyUnit: M }, { merge: true }); secretCache = null;
          }
          // v4: 公開の時刻表（derbySchedule/public）がまだ無ければ作る（v4 に切り替えた最初のログインで。以後は時刻表・調整の保存で書き直す）
          try { if (!(await doc(COL.schedule, 'public').get()).exists) { const s0 = (await doc(COL.config, 'secret').get()).data() || {}; await doc(COL.schedule, 'public').set(Core.publicSchedule((s0.timetable && s0.timetable.rules) || [], s0.tuning || {}, now(), s0.timetable && s0.timetable.bigNames)); } } catch (e) { /* 書けなくてもログインは続ける */ }
          /* 2026-11-21 オーナー「見せない」: 公開の設定（derbyConfig/public。スマホも読める）に前の版の「倍率を動かす幅の数」（shiftUp・shiftDown）が残っていたら、
             数の無い形（「動くか」の shiftOn だけ）に書き直す（残っているときだけ＝1 回。中身は調整の保存と同じ Core.publicTuning） */
          try { const pv = (await doc(COL.config, 'public').get()).data() || {}; if ('shiftUp' in pv || 'shiftDown' in pv) { const s1 = (await doc(COL.config, 'secret').get()).data() || {}; await doc(COL.config, 'public').set(Core.publicTuning(Core.tuningOf(s1.tuning || {}))); pubCache = null; } } catch (e) { /* 書けなくてもログインは続ける */ }
        })();
        return signed;
      };
      const wrap = (fn) => async (...a) => { await login(); try { return await fn(...a); } catch (e) { throw mapErr(e); } };
      /* 重い集計の読み直しを減らす（2026-12-12。12/12 00:36〜00:44 に「スタンプ」の切り替え約 9 回で 39,500 回読み、無料枠が切れて競馬・ボートが止まった）:
         ① 前の日までの終わったレース（done・void・取り消し）の票はもう変わらないので、この画面を開いている間は覚えて読み直さない（今日のレースは毎回読む）。
         ② スタンプの一覧（derbyStamps）とレースの一覧は、同じ期間なら覚えた物を使う（o.fresh のときだけ読み直す）。
         ③ 節約・最低限のとき（今日の読み取りが多い）は、票を読む集計（注意・スタンプ）を読まずに断る。読む前に今日の数を 1 件読んで確かめる */
      const voteMemo = {}; let stampMemo = null;
      async function votesOfRace(r, today) { if (voteMemo[r.id]) return voteMemo[r.id]; const list = (await db.collection(COL.votes).where('raceId', '==', r.id).get()).docs.map((d) => d.data()); if (r.day && r.day < today && (r.status === 'done' || r.status === 'void' || r.refunded)) voteMemo[r.id] = list; return list; }
      /* 管理画面の読み取りの数（今日）: この端末が数えた分と、合計の書類の by.admin（＋まだ送っていない分）の大きい方。d ＝ 合計の書類（読めなければ null） */
      const adminUsed = (d, t) => Math.max(Number(devN('admin', t)) || 0, d ? (Number((d.by || {}).admin) || 0) + (Number(uPending(ptDay(t))) || 0) : 0);
      async function usageDoc(t) { try { return data(await doc(USAGE.COL, ptDay(t)).get()) || {}; } catch (e) { return null; } } // 読めない（古い決まり・電波）ときは null
      /* capOk ＝ 管理画面の上限だけ見る（集計・記録・ドリンクの答え）。heavyOk ＝ それに加えて、節約・最低限のときも断る（票を読む「注意」「スタンプ」） */
      async function capOk() { const t = now(), d = await usageDoc(t); if (adminUsed(d, t) >= USAGE.ADMIN_CAP) throw E(503, 'usage_admin', USAGE.TXT_ADMIN); return d; }
      async function heavyOk() { const t = now(), d = await capOk(); if (!d) return; /* 今日の数が読めないときは、モードでは止めない */ const m = usageModeOf(usageEstimate(d, uPending(ptDay(t)))); meter.see(m); if (m !== 'normal') throw E(503, 'usage_save', USAGE.TXT_HEAVY); }
      return {
        config: wrap(async () => {
          const [stores, pins, sc] = await Promise.all([getStores(true), db.collection(COL.pins).get(), secretConfig()]);
          const pinOf = {}; pins.docs.forEach((d) => (pinOf[d.id] = d.data().pin));
          return { stores: stores.map((s) => ({ id: s.id, name: s.name, pin: pinOf[s.id] || '', settings: s.settings || {} })), timetable: sc.timetable, tuning: sc.tuning };
        }),
        saveStores: wrap(async (list) => {
          if (!Array.isArray(list) || !list.length) throw E(400, 'bad_stores', '店舗の一覧がありません');
          const old = await getStores(true), b = db.batch(), keep = new Set();
          list.forEach((s, i) => {
            const id = String(s.id || '').trim();
            if (!/^[a-z0-9_-]{1,32}$/.test(id)) throw E(400, 'bad_store_id', '店舗 ID は英小文字・数字で（' + id + '）');
            if (!/^\d{4,8}$/.test(String(s.pin || ''))) throw E(400, 'bad_pin', '暗証番号は数字 4〜8 桁です（' + id + '）');
            const o = old.find((x) => x.id === id) || {};
            keep.add(id);
            b.set(doc(COL.stores, id), { name: String(s.name || id).slice(0, 20), settings: s.settings || o.settings || {}, nextSeq: o.nextSeq || 0, reloadSeq: o.reloadSeq || 0, order: i });
            b.set(doc(COL.pins, id), { pin: String(s.pin) });
          });
          old.forEach((s) => { if (!keep.has(s.id)) { b.delete(doc(COL.stores, s.id)); b.delete(doc(COL.pins, s.id)); } });
          b.set(doc(COL.tvSwitch, 'tv'), Core.tvSwitchDoc(list.map((s) => ({ id: String(s.id || '').trim(), settings: s.settings || (old.find((x) => x.id === String(s.id || '').trim()) || {}).settings })))); /* テレビのゲーム（casa SLOT のテレビが読む）。店舗と同じ書き込みなので食いちがわない */
          await b.commit(); storesCache = null;
          await publishLive(await getRaces(true)).catch(() => {});
          return { ok: true, stores: list };
        }),
        saveTimetable: wrap(async (rulesIn, bigNamesIn) => {
          const stores = await getStores(true), sc0 = await secretConfig(true), rules = Core.normalizeRules(rulesIn, stores.map((s) => s.id), storeNameOf(stores), Core.tuningOf(sc0.tuning).dayStartHour); /* 時刻は 05:00〜28:59（25 時表記。2026-10-26） */
          /* ビッグレースの名前（2026-11-11 オーナー「日付ごとに名前」）: 送ってきたときだけ入れ替える（送らない呼び方は今の名前のまま）。きのうより前の日は捨てる。
             merge の set は入れ子の項目を足すだけ（消した日が残る）ので、名前は update の 'timetable.bigNames' で丸ごと書き換える（同じ取引の set のあと＝文書はある） */
          const bigNames = Core.saveBigNames(bigNamesIn !== undefined ? bigNamesIn : sc0.timetable.bigNames, now(), sc0.tuning);
          if (boat) await boat.checkDerbyRules(rules, sc0.tuning); // casa BOAT と被る時刻は保存しない（2026-11-19。全店共通で判定）
          const tb = db.batch(); tb.set(doc(COL.config, 'secret'), { timetable: { rules } }, { merge: true }); tb.update(doc(COL.config, 'secret'), { 'timetable.bigNames': bigNames }); tb.set(doc(COL.schedule, 'public'), Core.publicSchedule(rules, sc0.tuning, now(), bigNames)); await tb.commit(); /* derbySchedule/public: 時刻だけの公開の時刻表（casa SLOT のテレビが読む）。ビッグレースの印と名前も（2026-11-11） */
          const sched = Core.scheduleAround(now(), rules), keep = new Map(sched.map((e) => [e.id, e]));
          for (const r of await getRaces()) {
            if (r.status !== 'upcoming' || r.id.startsWith('x-')) continue;
            const e = keep.get(r.id);
            if (e) {
              await doc(COL.secrets, r.id).set({ payoutTarget: e.payout, scope: e.scope }, { merge: true });
              if (JSON.stringify(Core.storeIdsOf(r.storeIds)) !== JSON.stringify(e.storeIds || null)) { await doc(COL.races, r.id).set({ storeIds: e.storeIds || null }, { merge: true }); await publishWith(Object.assign({}, r, { storeIds: e.storeIds || null })); } /* 投票できる店の変更も、作ってあるレースに写す（2026-10-26） */
              { const bp = Core.bigPatch(r, e, bigNames); if (bp) { await doc(COL.races, r.id).set(bp, { merge: true }); await publishWith(Object.assign({}, r, { storeIds: e.storeIds || null }, bp)); } } /* ビッグレースの印・名前の変更も、作ってあるレースに写す（2026-11-11） */
              continue;
            }
            if (now() >= (r.openAt || r.closeAt) - 5000) continue; // 受付中のレースは消さない（票を確かめてから消すまでの間に投票が入ると、票だけ残ってレースが消えた。模擬サーバーは 1 本で動くので起きない）
            const t = await db.collection(COL.votes).where('raceId', '==', r.id).limit(1).get(); if (!t.empty) continue; // 票のあるレースは消さない
            const b = db.batch(); b.delete(doc(COL.races, r.id)); b.delete(doc(COL.secrets, r.id)); await b.commit();
          }
          secretCache = null; await publishLive(await getRaces(true)).catch(() => {});
          return { ok: true, timetable: { rules, bigNames } };
        }),
        /* テレビ用アカウントを作る（管理画面の「テレビ用アカウントを作る」）。パスワードは管理画面がブラウザの中で作って渡す（ここでは保存も記録もしない）。
           2 つ目の app（tvcreator）で作るので、マスターのログインはそのまま。作ったら 2 つ目の app はログアウトして消す */
        createTvAccount: wrap(async (pw) => {
          if (!cfg.tvEmail) throw E(400, 'no_tv_email', 'テレビ用のメールアドレス（config.js の tvEmail）がありません');
          if (typeof pw !== 'string' || pw.length < 16) throw E(400, 'bad_tv_password', 'パスワードが短すぎます');
          if (!fb.newApp) throw E(500, 'no_app', 'この環境では作れません');
          const app2 = fb.newApp('tvcreator');
          try { await app2.auth().createUserWithEmailAndPassword(cfg.tvEmail, pw); return { ok: true, email: cfg.tvEmail }; }
          catch (e) { if (e && e.code === 'auth/email-already-in-use') throw E(409, 'tv_exists', 'テレビ用アカウントはもうあります。パスワードを忘れた場合は Firebase の Authentication で再設定してください'); throw E(500, 'tv_create', 'テレビ用アカウントを作れませんでした（' + ((e && e.code) || 'error') + '）'); }
          finally { try { await app2.auth().signOut(); } catch (e) { /* noop */ } try { await app2.delete(); } catch (e) { /* noop */ } }
        }),
        /* 進行役のテレビ（2026-10-19）: 名乗っているテレビ（7 日以内に連絡）・いまの進行役・いま進めているテレビ（決める係の鍵） */
        tvs: wrap(async () => {
          /* 2026-10-28: 予備（derbyDeciders の role 'backup'）も。一覧は 7 日以内に連絡のあったテレビ（予備にしたテレビは 14 日まで）。fireTvs: 「全店の Fire TV を予備にする」の候補（14 日以内の Fire TV） */
          const [q, dq, lk, okm] = await Promise.all([tvsRecent(), db.collection(COL.deciders).get(), doc(COL.lock, 'decider').get(), tvOkMap()]);
          await tvsAddKnown(q, okm, dq.docs.map((d) => d.id));
          /* 2026-12-05 5 回目: 名乗りの調子（h）は誰でも書ける。形の合わない物は管理画面に渡さない（v2/tvhealth.js の clean。無ければ今までどおり） */ const tvhClean = (h) => { if (!h || typeof h !== 'object') return null; try { const T = (typeof window !== 'undefined' && window.DerbyTvHealth) || (typeof DerbyTvHealth !== 'undefined' ? DerbyTvHealth : null); return T && T.clean ? T.clean(h) : h; } catch (e) { return null; } };
          const all = q.docs.map((d) => { const x = d.data(); return { id: d.id, store: x.store, kind: x.kind, at: msOf(x.at), code: x.code, ask: Number(x.ask) || 0, h: tvhClean(x.h), ok: !!okm[d.id] /* 2026-11-21 管理画面で許可したテレビ */ }; }).sort((a, b) => b.at - a.at);
          /* 2026-11-21 深夜（M1）: 許可ずみ（tvOk にある）なのに印 ok の無い進行役・予備の書類（印を足す前に作ったもの）は、ここで ok を付ける（新しい決まりでも働くように）。許可の無いものはそのまま＝新しい決まりでは働かない */
          try { const fix = dq.docs.filter((d) => okm[d.id] && (d.data() || {}).ok !== true); if (fix.length) { const fb = db.batch(); fix.forEach((d) => fb.update(doc(COL.deciders, d.id), { ok: true })); await fb.commit(); } } catch (e) { /* 次に開いたとき */ }
          const ds = dq.docs.map((d) => Object.assign({ id: d.id }, d.data())), bset = new Set(ds.filter((d) => d.role === 'backup').map((d) => d.id));
          const tvs = all.filter((x) => x.ok || now() - x.at < 7 * 86400000 || bset.has(x.id) || ds.some((d) => d.id === x.id)); // 7 日より古い未許可の名乗りは出さない（許可したテレビ・進行役・予備は出す）
          const dd = ds.filter((d) => d.role !== 'backup').sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null, l = data(lk);
          const backups = ds.filter((d) => d.role === 'backup').map((d) => ({ id: d.id, store: d.store || null, at: d.setAt || d.at || null, seen: (all.find((x) => x.id === d.id) || {}).at || null }));
          backups.forEach((b) => { b.ok = !!okm[b.id]; });
          return { tvs, approvals: true, decider: dd ? { id: dd.id, store: dd.store || null, at: dd.at || null, seen: (all.find((x) => x.id === dd.id) || {}).at || null, ok: !!okm[dd.id] } : null, backups, fireTvs: all.filter((x) => x.kind === 'casatv' && okm[x.id]).map((x) => x.id) /* 許可したテレビだけ（2026-11-21） */,
            lock: l && l.until > now() ? { store: l.store || null, kind: l.kind || 'account', role: l.role || null, uid: l.uid || null, at: l.at || null } : null,
            lockInfo: l ? { store: l.store || null, kind: l.kind || 'account', role: l.role || null, uid: l.uid || null, at: l.at || null, until: l.until || 0, lastTickAt: l.lastTickAt || null, lastErr: l.lastErr || null, lastErrAt: l.lastErrAt || null } : null, now: now() };
        }),
        /* テレビの許可（2026-11-21 G1 オーナー決定）: 進行役・予備・QR の合言葉読み・裏の設定読みは、ここで手で「許可する」を押したテレビだけ。
           許可の印は derbyConfig/secret の tvOk（{ <uid>: { store, at } }。マスターだけが書ける）。今の本番の決まりのままでも書ける（裏の設定はマスターが書ける）。
           on=false（許可を外す）: 印を消し、そのテレビの進行役・予備（derbyDeciders）と QR の印（boatTvs）も外す */
        /* 許可の印（tvOk）と、店ごとの「許可したテレビ」（tvByStore。2026-12-05 3 回目の点検。決まりの下書き sec-draft4 が「同じ店で許可ずみのテレビが連絡している間は、新しい名乗りを作れない」に使う） */
        tvApprove: wrap(async (id, on) => {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(id || ''))) throw E(400, 'bad_tv', 'テレビの指定がちがいます');
          if (on) {
            const tv = data(await doc(COL.tvs, id).get()); if (!tv) throw E(404, 'no_tv', 'テレビが見つかりません');
            /* 2026-11-21 深夜（M1）: 新しい決まりでは、進行役・予備の書類は印 ok == true のものだけが働く。もう進行役・予備の書類があれば同じ書き込みで ok を付ける（古い決まりのころに作った書類も、許可すれば働く） */
            const b = db.batch(); b.set(doc(COL.config, 'secret'), tvOkDoc(id, tv), { merge: true });
            if ((await doc(COL.deciders, id).get()).exists) b.update(doc(COL.deciders, id), { ok: true });
            await b.commit(); secretCache = null;
            return { ok: true, id, approved: true };
          }
          /* 2026-11-21 深夜（M1）: 許可を外すときは、同じ書き込みでそのテレビの進行役・予備（derbyDeciders）と QR の印（boatTvs）も消す（新しい決まりは tvOff と一緒でないと許可を外せない＝権限が残らない）。
             ボートの決まりを入れる前（boatTvs を消せない）は boatTvs を除いてもう一度 */
          let unmap = {}; try { const tv0 = data(await doc(COL.tvs, id).get()) || {}, sd = data(await doc(COL.config, 'secret').get()) || {}; if (tv0.store && sd.tvByStore && sd.tvByStore[tv0.store] === id) unmap = { ['tvByStore.' + tv0.store]: FieldValue.delete() }; } catch (e) { /* 消せなくても許可は外す */ }
          const off = (withBoat) => { const b = db.batch(); b.update(doc(COL.config, 'secret'), Object.assign({ ['tvOk.' + id]: FieldValue.delete(), tvOff: id }, unmap)); b.delete(doc(COL.deciders, id)); if (withBoat) b.delete(doc('boatTvs', id)); return b.commit(); };
          try { await off(true); } catch (e) { if (!(e && e.code === 'permission-denied')) throw e; await off(false); }
          secretCache = null;
          return { ok: true, id, approved: false };
        }),
        // 「進行役にする」を押した: そのテレビに数字を出してもらう（on=false で消す）。答えはそのテレビの数字（管理画面の確認に出す）
        /* 2026-12-05 3 回目の点検: 確認の 4 けたを管理画面がくじで作る（前はテレビが書いた数字＝だれでも作れるにせのテレビの数字をそのまま出していた）。
           数字は ask（頼んだ時刻）の下 4 けたに入れる（ask ＝ 下 4 けたが数字になるよう、頼んだ時刻から 10 秒以内だけ前にずらした時刻＝古い版のテレビもほぼいつもどおり 3 分出す。決まりも今のまま）。
           新しい版のテレビは ask の下 4 けたを自分の数字にして画面に出し、名乗り（code）にも書き戻す → 書き戻しが来たら管理画面はくじの数字を出す。
           6 秒待っても来なければ古い版のテレビ（ask の数字を映さない）→ 今までどおりテレビが書いた数字を出す（移る間に許可できなくならない） */
        tvAsk: wrap(async (id, on) => {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(id || ''))) throw E(400, 'bad_tv', 'テレビの指定がちがいます');
          const code = on ? newCode() : null, t0 = Math.floor(now()), ask = on ? t0 - ((((t0 - Number(code)) % 10000) + 10000) % 10000) + 0.5 : null; // 下 4 けたが数字・頼んだ時刻より前の 10 秒以内。+0.5（小数）＝新しい管理画面の印（2026-12-05 4 回目）
          try { await doc(COL.tvs, id).update({ ask: on ? ask : FieldValue.delete() }); } catch (e) { if (e && e.code === 'not-found') throw E(404, 'no_tv', 'テレビが見つかりません'); throw e; }
          let x = data(await doc(COL.tvs, id).get()) || {};
          if (!on) return { ok: true, id, code: x.code || null, store: x.store || null, at: msOf(x.at) };
          const waitMs = opts.askWaitMs != null ? opts.askWaitMs : 6000;
          for (let w = 0; x.code !== code && w < waitMs; w += 500) { await new Promise((res) => setTimeout(res, 500)); x = data(await doc(COL.tvs, id).get()) || {}; }
          const echo = x.code === code;
          return { ok: true, id, code: echo ? code : x.code || null, askCode: code, echo, store: x.store || null, at: msOf(x.at) };
        }),
        /* 確認の窓を開いている間の読み直し（2026-12-05 4 回目）: テレビの書き戻しが遅れて届いたら、くじの数字に差し替える（届かなければテレビが書いた数字のまま＝古い版のテレビ） */
        tvAskCode: wrap(async (id, askCode) => {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(id || ''))) throw E(400, 'bad_tv', 'テレビの指定がちがいます');
          const x = data(await doc(COL.tvs, id).get()) || {}, echo = !!askCode && x.code === askCode;
          return { ok: true, id, code: echo ? askCode : x.code || null, echo };
        }),
        // 進行役を決める（id）・やめる（null）。1 台だけ: ほかは消す。前の進行役のテレビが鍵を持っていたら外す（新しいテレビがすぐ続ける）
        setDecider: wrap(async (id) => {
          // 2026-10-28: 進行役（primary）は 1 台。前の進行役は外す。予備（role 'backup'）はそのまま（選んだテレビが予備だったら進行役になる）
          const [dq, l] = await Promise.all([db.collection(COL.deciders).get(), doc(COL.lock, 'decider').get().then(data)]);
          const tv = id ? data(await doc(COL.tvs, id).get()) : null;
          if (id && !tv) throw E(404, 'no_tv', 'テレビが見つかりません');
          const b = db.batch(), keep = new Set();
          dq.docs.forEach((d) => { const x = d.data() || {}; if (d.id === id) return; if (x.role === 'backup') keep.add(d.id); else b.delete(doc(COL.deciders, d.id)); });
          if (id) { b.set(doc(COL.config, 'secret'), tvOkDoc(id, tv), { merge: true }); /* 数字を確かめて進行役にした＝許可（2026-11-21） */ b.set(doc(COL.deciders, id), { role: 'primary', store: tv.store || null, setAt: now(), at: now(), ok: true /* 許可ずみの印（2026-11-21 深夜 M1） */ }); b.update(doc(COL.tvs, id), { ask: FieldValue.delete() }); }
          if (l && l.kind === 'paired' && l.uid !== id && !keep.has(l.uid)) b.delete(doc(COL.lock, 'decider'));
          await b.commit(); if (id) secretCache = null;
          return { ok: true, decider: id ? { id, store: tv.store || null, at: now() } : null };
        }),
        // 予備にする（on）・予備をやめる（2026-10-28）。進行役のテレビは予備にしない（先に別のテレビを進行役に）
        setBackup: wrap(async (id, on) => {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(id || ''))) throw E(400, 'bad_tv', 'テレビの指定がちがいます');
          const cur = data(await doc(COL.deciders, id).get());
          if (cur && cur.role !== 'backup') throw E(409, 'is_primary', 'このテレビは進行役です');
          if (!on) { if (cur) await doc(COL.deciders, id).delete(); return { ok: true, id, backup: false }; }
          const tv = data(await doc(COL.tvs, id).get()); if (!tv) throw E(404, 'no_tv', 'テレビが見つかりません');
          const b = db.batch(); b.set(doc(COL.config, 'secret'), tvOkDoc(id, tv), { merge: true }); /* 手で「予備にする」を押した＝許可（2026-11-21） */ b.set(doc(COL.deciders, id), { role: 'backup', store: tv.store || null, setAt: now(), at: now(), ok: true }); await b.commit(); secretCache = null;
          return { ok: true, id, backup: true };
        }),
        // 全店の Fire TV（14 日以内に連絡）を予備にする。進行役・もう予備のテレビはそのまま → { ok, added: [id] }
        setBackupsAll: wrap(async () => {
          const [q, dq, okm] = await Promise.all([tvsRecent(), db.collection(COL.deciders).get(), tvOkMap()]); await tvsAddKnown(q, okm, []);
          const have = new Set(dq.docs.map((d) => d.id)), b = db.batch(), added = [];
          q.docs.forEach((d) => { const x = d.data() || {}; if (x.kind !== 'casatv' || have.has(d.id) || !okm[d.id]) return; /* 許可したテレビだけ（2026-11-21 G1） */ b.set(doc(COL.deciders, d.id), { role: 'backup', store: x.store || null, setAt: now(), at: now(), ok: true }); added.push(d.id); });
          if (added.length) await b.commit();
          /* casa BOAT（2026-11-20）: 進行役でも予備でもないテレビ（パソコンのブラウザのテレビなど）は QR の合言葉（boatKeys）を読めず QR を出せなかった。
             14 日以内に連絡のあったテレビのうち、進行役・予備でないものに印（boatTvs/<uid>）を付ける（マスターだけが書ける。ボートの決まりを入れる前は書けないので何もしない） */
          try { const bb = db.batch(); let n = 0; q.docs.forEach((d) => { const x = d.data() || {}; if (have.has(d.id) || added.indexOf(d.id) >= 0 || !okm[d.id]) return; bb.set(doc('boatTvs', d.id), { store: x.store || null, kind: x.kind || null, at: now() }); n++; }); if (n) await bb.commit(); } catch (e) { /* 決まりを入れる前 */ }
          return { ok: true, added };
        }),
        health: wrap(async () => deciderHealth(null)),
        preview: wrap(async (date, s) => { const sc = await secretConfig(), ds = date || Core.dateStr(now()); return { date: ds, holiday: Core.holidayName(ds), weekday: Core.weekday(ds), /* holiday: 祝日の名前 | null（模擬クラウドの GET /api/admin/timetable/preview と同じ。2026-10-27） */ races: Core.expandDate(ds, sc.timetable.rules || []).filter((e) => !s || !e.storeId || e.storeId === s) }; }),
        saveTuning: wrap(async (t) => {
          const sc = await secretConfig(true), merged = Core.mergeTuning(sc.tuning, t || {}, now()); // 読み直す（30 秒おぼえた設定のままだと、直前にほかの端末で変えた時刻表を見逃す。2026-11-20）
          if (boat) await boat.checkDerbyTuning(sc.tuning, merged, sc.timetable.rules || []); // casa BOAT（2026-11-20）: 競馬がテレビをふさぐ長さ（投票の秒数など）・朝の区切りを変える保存は、ボートと被るなら保存しない
          const b = db.batch(); b.set(doc(COL.config, 'secret'), { tuning: merged }, { merge: true }); b.set(doc(COL.config, 'public'), Core.publicTuning(merged)); b.set(doc(COL.schedule, 'public'), Core.publicSchedule(sc.timetable.rules || [], merged, now(), sc.timetable.bigNames)); /* bigNames（2026-11-11）: 調整の保存で名前が消えないように */ for (const x of Core.revoteRaces(await getRaces(true), merged, now())) b.set(doc(COL.races, x.id), { openAt: x.openAt, openAtTs: Ts(x.openAt), voteSec: x.voteSec }, { merge: true }); /* まだ投票が始まっていないレースも新しい投票の秒数に */ await b.commit(); pubCache = null; secretCache = null;
          await publishLive(await getRaces(true)).catch(() => {});
          return { ok: true, tuning: merged };
        }),
        races: wrap(async (date) => {
          const sc = await secretConfig(), ds = date || Core.bizDate(now(), sc.tuning.dayStartHour), names = storeNameOf(await getStores());
          const q = await db.collection(COL.races).where('day', '==', ds).get(), list = q.docs.map((d) => d.data()).sort((a, b) => a.at - b.at);
          const out = [];
          for (const r of list) {
            const secret = data(await doc(COL.secrets, r.id).get()) || {}, res = r.result || data(await doc(COL.results, r.id).get());
            const ps = (await db.collection(COL.payouts).where('raceId', '==', r.id).get()).docs.map((d) => d.data()), sum = (st) => ps.filter((p) => p.status === st).reduce((a, p) => a + p.amount, 0);
            const dc = secret.decision || {};
            out.push(Object.assign(Core.publicRace(r, { role: 'admin', secret, result: res, winners: r.winners || Core.winnersView(dc.winnerList || [], names) }), { votes: (r.participants || {}).total || 0, paidTotal: dc.paid || 0, claimedTotal: sum('paid'), unpaidTotal: sum('unpaid'), expiredTotal: sum('expired'), refunded: !!r.refunded, tvAutoAt: r.tvAutoAt || null }));
          }
          return { races: out };
        }),
        /* 集計（v4）: 票の数（参加人数）・会計番号の数・当選額の目標・当選額・渡した額・期限切れ・まだ渡していない額（Core.statRow。server.js と同じ形）。
           渡した額は当たりのドキュメント（スタッフ・お客さんのスライドの両方）から数える */
        stats: wrap(async (from, to, s) => {
          await capOk();
          const sc = await secretConfig(); to = to || Core.bizDate(now(), sc.tuning.dayStartHour); from = from || to;
          const q = await db.collection(COL.stats).where('date', '>=', from).where('date', '<=', to).get();
          const pq = await db.collection(COL.payouts).where('day', '>=', from).where('day', '<=', to).get();
          const claimed = {}; pq.docs.forEach((d) => { const p = d.data(); if (p.status !== 'paid') return; const c = (claimed[p.day] = claimed[p.day] || { all: 0 }); c.all += p.amount; c[p.storeId] = (c[p.storeId] || 0) + p.amount; });
          const K = ['races', 'votes', 'players', 'target', 'paid', 'claimed', 'expired', 'unclaimed'];
          const zero = () => { const o = {}; K.forEach((k) => (o[k] = 0)); return o; };
          const tot = Object.assign(zero(), { byStore: {} }), days = [];
          q.docs.map((d) => d.data()).sort((a, b) => (a.date < b.date ? -1 : 1)).forEach((x) => {
            const cl = claimed[x.date] || {}, byStore = {};
            // 店ごとのレース数（2026-10-26）: 新しい記録は店ごとに数えてある（その店が投票できたレースだけ）。無い（以前の記録）ときはその日のレース数
            const perStore = Object.values(x.byStore || {}).some((b) => b && b.races != null), racesOf = (b) => (b && b.races != null ? b.races : perStore ? 0 : x.races || 0);
            Object.keys(x.byStore || {}).forEach((sid) => { byStore[sid] = Core.statRow(Object.assign({}, x.byStore[sid], { races: racesOf(x.byStore[sid]) }), cl[sid] || 0); });
            const src = s ? Object.assign(zero(), byStore[s] || { races: racesOf(null) }) : Core.statRow(x, cl.all || 0);
            const row = Object.assign({ date: x.date }, src, { byStore }); days.push(row);
            K.forEach((k) => (tot[k] += row[k] || 0));
            Object.keys(byStore).forEach((sid) => { if (s && sid !== s) return; const a = (tot.byStore[sid] = tot.byStore[sid] || zero()); K.forEach((k) => (a[k] += byStore[sid][k] || 0)); });
          });
          const rate = (x) => (x.target ? Math.round(x.paid / x.target * 1000) / 1000 : 0);
          tot.payRate = rate(tot); Object.values(tot.byStore).forEach((b) => { b.payRate = rate(b); });
          return { from, to, store: s || null, days, totals: tot };
        }),
        /* 見える化（2026-10-27。管理の集計タブの「注意」。模擬クラウドの GET /api/admin/abuse と同じ形 ＝ Core.abuseReport）。
           読むのはマスターが今までも読めるものだけ: その期間のレース（day）→ 本物のレースの票（raceId ごと）・当たり（day）・ボーナスの印 derbyBonus（day）。
           端末 ID ＝ 票・当たり・印の owner（匿名ログインの uid）。画面には末尾 6 文字だけ */
        abuse: wrap(async (from, to, s) => {
          await heavyOk();
          const sc = await secretConfig(), today = Core.bizDate(now(), sc.tuning.dayStartHour); to = to || today; from = from || to;
          const rq = await db.collection(COL.races).where('day', '>=', from).where('day', '<=', to).get(), races = rq.docs.map((d) => d.data()).filter((r) => r && r.id);
          const votes = [];
          for (const r of races) { if (r.test) continue; (await votesOfRace(r, today)).forEach((v) => votes.push(v)); }
          const pq = await db.collection(COL.payouts).where('day', '>=', from).where('day', '<=', to).get();
          let bonus = []; try { bonus = (await db.collection(COL.bonus).where('day', '>=', from).where('day', '<=', to).get()).docs.map((d) => d.data()); } catch (e) { bonus = []; } // 印が読めない（古いルール）ときは数えない
          return Core.abuseReport({ races: races.map((r) => ({ id: r.id, day: r.day, at: r.at, test: !!r.test })), votes, payouts: pq.docs.map((d) => d.data()), bonus, tuning: sc.tuning, from, to, store: s || null });
        }),
        /* スタンプラリーの効果（2026-11-05。管理の「スタンプ」タブ。模擬クラウドの GET /api/admin/stamp-stats と同じ形 ＝ Core.stampReport）。
           読むのはマスターが今までも読めるものだけ: 比べる期間のレース（day）→ 本物のレースの票（raceId ごと。10 本ずつ同時に）・derbyStamps（全部。id ＝ 端末） */
        /* 入れてほしいドリンクの答えの一覧（2026-12-07。管理の「集計」）: derbyAsk を全部（1 人 1 件）。新しい順 */
        asks: wrap(async () => {
          await capOk();
          const names = storeNameOf(await getStores()), q = await db.collection(COL.ask).get();
          const list = q.docs.map((d) => { const x = d.data() || {}; return { id: d.id, text: String(x.text || ''), storeId: x.storeId || '', store: names(x.storeId) || x.storeId || '', nick: String(x.nick || ''), bill: x.bill != null ? String(x.bill) : '', at: Number(x.at) || 0, day: x.day || '', used: !!x.use }; });
          list.sort((a, b) => b.at - a.at); return { asks: list };
        }),
        stampStats: wrap(async (o) => {
          await heavyOk();
          o = o || {}; const sc = await secretConfig(), T = sc.tuning, today = Core.bizDate(now(), T.dayStartHour), to = o.to || today;
          const launch = o.launch || T.stampSince || Core.STAMP_LAUNCH, before = Math.max(1, Math.min(31, Number(o.before) || 7));
          const from = Core.bizDate(Date.parse(launch + 'T12:00:00+09:00') - before * Core.DAY, 0);
          const key = from + '|' + to, memo = !o.fresh && stampMemo && stampMemo.key === key ? stampMemo : null;
          const races = memo ? memo.races : (await db.collection(COL.races).where('day', '>=', from).where('day', '<=', to).get()).docs.map((d) => d.data()).filter((r) => r && r.id && !r.test);
          const votes = [];
          for (let i = 0; i < races.length; i += 10) { const qs = await Promise.all(races.slice(i, i + 10).map((r) => votesOfRace(r, today))); qs.forEach((list) => list.forEach((v) => votes.push(v))); }
          let stamps = []; if (memo) stamps = memo.stamps; else { try { stamps = (await db.collection(COL.stamps).get()).docs.map((d) => Object.assign({ id: d.id }, d.data())); } catch (e) { stamps = []; } }
          stampMemo = { key, races, stamps };
          return Core.stampReport({ races: races.map((r) => ({ id: r.id, day: r.day, at: r.at, test: !!r.test, refunded: !!r.refunded, status: r.status, result: r.result || null })), votes, stamps, tuning: T, launch, before, to, day: o.day || to, store: o.store || null });
        }),
        logs: wrap(async (o) => {
          await capOk();
          o = o || {}; const sc = await secretConfig(), to = o.to || Core.bizDate(now(), sc.tuning.dayStartHour), from = o.from || to;
          const q = await db.collection(COL.logs).where('date', '>=', from).where('date', '<=', to).get();
          /* 2026-11-26: お客さんがスマホのスライドで受け取った分（paidVia 'self'）は記録（derbyLogs）に残らない（お客さんは記録を書けない決まり）ので、
             管理画面の当たり一覧で「まだ」に見えていた。その期間の当たり（derbyPayouts の day）を読み、受け取り済みで記録の無い物を「渡した（お客さん）」の行として足す */
          const rows = q.docs.map((d) => d.data());
          try {
            const have = new Set(rows.filter((l) => l.type === 'paid' && l.pid).map((l) => l.pid));
            const pq = await db.collection(COL.payouts).where('day', '>=', from).where('day', '<=', to).get();
            pq.docs.forEach((d) => { const p = d.data() || {}; if (p.status !== 'paid' || !p.pid || have.has(p.pid)) return; const t = Number(p.paidAt) || 0;
              rows.push({ at: t, date: p.day, cal: Core.dateStr(t), type: 'paid', via: p.paidVia || 'self', storeId: p.storeId, bill: p.bill, nick: p.nick, amount: p.amount, combo: p.combo || null, vid: p.vid || null, pid: p.pid, raceId: p.raceId }); });
          } catch (e) { /* 読めなければ記録だけ（今までどおり） */ }
          const list = rows.filter((l) => (!o.store || l.storeId === o.store) && (!o.bill || l.bill === String(o.bill)) && (!l.test || o.test === '1' || o.test === true)).sort((a, b) => b.at - a.at).slice(0, 5000);
          return { from, to, logs: list, byBill: Core.sumBill(list) };
        }),
        createRace: wrap(async (o) => {
          o = o || {}; const sc = await secretConfig(), t = now(), sid = o.storeId || null;
          const storeIds = sid ? null : Core.cleanStoreIds(o.storeIds, (await getStores(true)).map((s) => s.id)); /* 投票できる店（省くと全店。2026-10-26） */
          /* 2026-11-21 深夜（K1）: casa BOAT（全店同時）の投票・映像・結果の時間と重なる手動の競馬は作らない（同じ BPT を両方に使う道をふさぐ・テレビの流れが崩れる） */
          if (boat && BoatC) { const at0 = t + Math.max(0, Number(o.inSec) || 0) * 1000, sp = BoatC.derbySpan(at0, sc.tuning), hit = await boat.derbyBusy(Math.min(t, sp[0]), sp[1]); if (hit) throw E(409, 'boat_busy', 'ボートレース（' + Core.fmtBizTime(hit.at, sc.tuning.dayStartHour) + ' 締切）の投票・映像・結果の時間と重なります。終わってから作ってください'); }
          const r = await writeRace({ id: 'x-' + t.toString(36) + randId('', 4).toLowerCase() + (sid ? '-' + sid : ''), /* 乱数つき: 同じミリ秒に 2 つ作ると前のレースを上書きしていた（RED TEAM） */ at: t + Math.max(0, Number(o.inSec) || 0) * 1000, payout: Math.max(0, Math.floor(Number(o.payout) || 0)), scope: o.scope === 'store' ? 'store' : 'all', storeId: sid, storeIds, test: !!o.test }, sc, Core.manualStages(o, Number(o.inSec) || 0, sc.tuning));
          const secret = data(await doc(COL.secrets, r.id).get());
          return { race: Core.publicRace(r, { role: 'admin', secret }) };
        }),
        close: wrap(async (raceId) => {
          const ref = doc(COL.races, raceId), r = data(await ref.get()); if (!r) throw E(404, 'no_race', 'レースが見つかりません');
          if (r.status !== 'upcoming') throw E(409, 'already_closed', 'もう締め切っています');
          const sc = await secretConfig(), t = now(), at = t + sc.tuning.closeLeadSec * 1000, runAt = at + (r.gateSec || 0) * 1000;
          await db.runTransaction(async (tx) => { const x = data(await tx.get(ref)); if (!x || x.status !== 'upcoming') throw E(409, 'already_closed', 'もう締め切っています'); const oa = Math.min(x.openAt != null ? x.openAt : t, t); tx.update(ref, { closeAt: t, at, runAt, openAt: oa, openAtTs: Ts(oa), closeAtTs: Ts(t), runAtTs: Ts(runAt) }); }); // 決める係が同時に締め切っていたら時刻を書きかえない
          const d = await decideRace(raceId, 'master'); const secret = data(await doc(COL.secrets, raceId).get());
          return { race: Core.publicRace(d || data(await ref.get()), { role: 'admin', secret, result: d && d.result }) };
        }),
        reveal: wrap(async (raceId) => { const r = await revealRace(raceId, true); if (!r) throw E(409, 'not_decided', 'まだ結果が決まっていません'); return { race: Core.publicRace(r, { role: 'admin', secret: data(await doc(COL.secrets, raceId).get()) }) }; }),
        /* 管理画面から「渡した」（2026-11-26 オーナー「管理画面から渡したって押せるように」）: スタッフの受け渡し（claim）と同じ確かめ（発表のあと・期限の前・まだ渡していない・取り消しでない）。
           印は paidVia 'admin'・記録（derbyLogs）も同じ形で via 'admin'。店は問わない（マスターだけ） */
        paid: wrap(async (pid) => {
          const id = String(pid || ''); if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw E(400, 'bad_pid', '当たりの指定がちがいます');
          const ref = doc(COL.payouts, id), names = storeNameOf(await getStores());
          const p = await db.runTransaction(async (tx) => {
            const s = data(await tx.get(ref)), rr = s ? data(await tx.get(doc(COL.races, s.raceId))) : null;
            claimCheck(s, rr, names);
            const patch = { status: 'paid', paidAt: now(), paidBy: uid(), paidVia: 'admin' };
            tx.update(ref, patch); const done = Object.assign(s, patch);
            await addLog(Object.assign({ _id: 'paid_' + s.pid }, { type: 'paid', via: 'admin', storeId: s.storeId, bill: s.bill, nick: s.nick, amount: s.amount, combo: s.combo || null, vid: s.vid || null, pid: s.pid, raceId: s.raceId }), tx);
            return done;
          });
          return { payout: Core.payoutView(p, names, true) };
        }),
        refund: wrap(async (raceId) => { const x = await voidRace(raceId); const r = data(await doc(COL.races, raceId).get()); return { ok: true, voided: x.voided, race: Core.publicRace(r, { role: 'admin', secret: data(await doc(COL.secrets, raceId).get()) }) }; }), // 取り消し（v4。以前の返還）
        reload: wrap(async (sid) => { const stores = await getStores(true); let n = 0; for (const s of stores) { if (sid && s.id !== sid) continue; await doc(COL.stores, s.id).update({ reloadSeq: FieldValue.increment(1) }); n++; } return { ok: true, sent: n }; }),
        expire: wrap(async (o) => { o = o || {}; if (o.pid) { const sc = await secretConfig(); return { ok: true, expired: await expirePayouts({ pid: o.pid, today: Core.bizDate(now() + 2 * 86400000, sc.tuning.dayStartHour) }) }; } return { ok: true, expired: await expirePayouts() }; }),
        setPassword: async () => { throw E(400, 'use_console', '管理パスワードは Firebase のコンソール（Authentication）で変えてください'); },
        /* 今日の読み取り（2026-11-25 ②。管理画面の上に小さく出す）: derbyUsage/<太平洋時間の日付> を 1 件読み、進行役と同じ式で推定とモードを出す。開いたとき・押したときだけ（自動では読み直さない） */
        usage: wrap(async () => {
          const t = now(), day = ptDay(t), d = data(await doc(USAGE.COL, day).get()) || {}, est = usageEstimate(d, uPending(day)), m = usageModeOf(est);
          meter.see(m);
          return { day, r: Number(d.r) || 0, e: Number(d.e) || 0, by: d.by || {}, est, mode: m, limit: USAGE.LIMIT, saveAt: USAGE.SAVE_AT, minAt: USAGE.MIN_AT, now: t };
        }),
        /* BPT を付ける（2026-11-26 オーナー決定。管理画面のボートの「集計」）: 会員 ID（LINE でログインした人。例 C-4821）に BPT を遠隔で付ける。
           bptMember(code) ＝ { code, uid, name, bal }（付ける前に名前と今の残りを確かめる）。
           bptGrant({ code, n, note }) ＝ derbyBpt/<uid> の earned に足す（今週の分として。足したあとの残りは 3,000 まで＝v2/boat-core.js の creditPlan と同じ）＋ derbyBptGrants に記録（誰に・いくつ・理由・いつ）。
           取引で読んで書く（ボートの当たりと同時でも数が消えない）。返り値 { code, name, gain: 実際に増えた分, bal: 付けたあとの残り, capped: 上限で減った } */
        bptMember: wrap(async (code) => {
          const c = memberCode(code); if (!c) throw E(400, 'bad_code', '会員 ID は「C-」と数字です（例 C-4821）');
          const x = data(await doc(COL.memberCodes, c).get()); if (!x || !x.uid) throw E(404, 'no_member', c + ' の人は見つかりません');
          const m = data(await doc(COL.members, x.uid).get()) || {}, b = data(await doc(COL.bpt, x.uid).get());
          return { code: c, uid: x.uid, name: String(m.name || ''), bal: Core.bptBalance(b, now()) };
        }),
        bptGrant: wrap(async (o) => {
          o = o || {}; const c = memberCode(o.code), n = Number(o.n), note = String(o.note == null ? '' : o.note).trim();
          if (!c) throw E(400, 'bad_code', '会員 ID は「C-」と数字です（例 C-4821）');
          if (!Number.isInteger(n) || n < 1 || n > Core.BPT_MAX) throw E(400, 'bad_n', '付ける BPT は 1〜' + Core.BPT_MAX.toLocaleString('ja-JP') + ' の整数で');
          if (!note || note.length > 100) throw E(400, 'bad_note', '理由を 100 文字までで入れてください');
          const gref = db.collection(COL.grants).doc();
          return db.runTransaction(async (tx) => {
            const x = data(await tx.get(doc(COL.memberCodes, c))); if (!x || !x.uid) throw E(404, 'no_member', c + ' の人は見つかりません');
            const m = data(await tx.get(doc(COL.members, x.uid))) || {}, cur = data(await tx.get(doc(COL.bpt, x.uid)));
            const t = now(), wk = Core.bptWeek(t), same = !!cur && cur.wk != null && Number(cur.wk) === wk;
            const e = same ? Math.max(0, Number(cur.earned) || 0) : 0, sp = same ? Math.max(0, Number(cur.spent) || 0) : 0, bal0 = Math.max(0, e - sp);
            const gain = Math.min(n, Math.max(0, Core.BPT_MAX - bal0));
            if (gain <= 0) throw E(409, 'bpt_full', 'この人の BPT は上限（' + Core.BPT_MAX.toLocaleString('ja-JP') + '）です。付けられません');
            tx.set(doc(COL.bpt, x.uid), { earned: e + gain, spent: sp, wk }, { merge: true });
            tx.set(gref, { uid: x.uid, code: c, name: String(m.name || '').slice(0, 40), n, gain, bal: bal0 + gain, note: note.slice(0, 100), by: (auth.currentUser && auth.currentUser.email) || '', at: FieldValue.serverTimestamp(), atMs: t });
            return { code: c, name: String(m.name || ''), gain, bal: bal0 + gain, capped: gain < n, id: gref.id };
          });
        }),
        ...(boat ? boat.admin(wrap) : {}), // casa BOAT の設定・すぐ始めるレース・取り消し（2026-11-19）
      };
    }

    /* casa BOAT（2026-11-19）: v2/boat-firestore.js を同じログイン・同じ見回りにつなぐ（部品が無いページ＝競馬のスマホでは何もしない） */
    const BoatFS = env.BoatFS || (typeof self !== 'undefined' && self.DerbyBoatFS) || null, /* capLine: 5 回目の穴探し（下） */ BoatC = env.Boat || (typeof self !== 'undefined' && self.BoatCore) || null, BoatM = env.BoatModel || (typeof self !== 'undefined' && self.BoatModel) || null;
    const boat = BoatFS && BoatC ? BoatFS.attach({ db, doc, data, now, uid, ready, role, store, Ts, Core, Boat: BoatC, Engine, Outcome, BoatModel: BoatM, E, oddsAsync: env.oddsAsync || null, getStores, auto: opts.deciderAuto !== false && typeof setTimeout !== 'undefined', cap, myBpt, bptNote, usage: meter, usageMode, usageSlow, capLine /* 読み取りの枠（2026-11-25）: 数える係・進行役が決めたモード・間隔の倍率 */ /* 2026-11-20: 取引を分ける大きさ（競馬と同じ）・自分の BPT の手元の写し（競馬と同じもの） */ }) : null;
    /* 自分で押した操作（2026-12-12 読む前に断る）: 停止のときは始める前に断る・1 台の上限では止めない（meter.act） */
    const act = (fn) => (...a) => meter.act(() => fn(...a));
    const pay = (fn) => (...a) => meter.act(() => fn(...a), true); // スタッフの受け渡し: 停止中も通す（meter.act の pay）
    const rd = (fn) => (...a) => meter.guard(() => fn(...a)); // 読むだけの操作: 途中で断られたら usage_stop / usage_cap で失敗（meter.guard）
    return {
      store, role, serverNow: now, syncClock, get offset() { return offset; }, get synced() { return synced; }, backend: 'firestore',
      get link() { return linkState ? Object.assign({}, linkState) : null; }, // テレビ: つながっているか（2026-10-29。{ up, at } | null）
      stores: async () => { await ready(); return (await getStores()).map((s) => ({ id: s.id, name: s.name })); },
      state: rd(state), race: rd(race), vote: act(vote), myVote: rd(myVote), claimSelf: act(claimSelf), ask: act(ask), stamps: rd(stamps), // ask: 入れてほしいドリンク（2026-12-07）／stamps: スタンプラリー（2026-11-02。オフなら null）
      bpt: rd(bpt), // BPT（2026-11-18）: { bal, earned, spent, cost } | null
      member: rd(member), // 会員 ID（2026-11-26 LINE ログイン）: { code, name } | null
      staffLogin: pay(staffLogin), release: act(release), wins: pay(wins), staffPayout: pay(staffPayout), claim: pay(claim), next: act(next), logs: rd(logs), tvGame: act(tvGame), tvQuality: act(tvQuality), testRace: act(testRace), testRaceStatus: rd(testRaceStatus),
      deciderHealth: (sid) => deciderHealth(sid === undefined ? store : sid), // 進行役のテレビが止まっていないか（2026-10-28）
      admin, subscribe,
      ...(boat ? boat.api : {}), ...(boat ? { boatVote: act(boat.api.boatVote), boatState: rd(boat.api.boatState), boatRace: rd(boat.api.boatRace), boatKey: rd(boat.api.boatKey), myBoatVote: rd(boat.api.myBoatVote) } : {}), boat, // casa BOAT（2026-11-19）: boatState・boatWatch・boatRace・boatKey・boatVote・myBoatVote
      // 進行役のテレビ（2026-10-19）: state = { on, code, asking, decider, account }・on(cb) で変わるたびに
      pair: { get state() { return pairState(); }, on: onPair, hello: pairHello, get uid() { return uid(); } },
      // 決める係（テストと確認用）
      decider: { tick: deciderTick, start: startDecider, stop: stopDecider, heartbeat, watchdog, resetNet, get paired() { return pair.decider; }, get role() { return pair.decider ? pair.role || 'primary' : myRole(); }, get leader() { return decider.leader; }, get me() { return decider.me; }, get log() { return decider.log; }, get state() { return { okAt: decider.okAt, errors: decider.errors, lastErr: decider.lastErr, lastErrAt: decider.lastErrAt, wdResets: decider.wdResets, running: decider.running, tickSeq: decider.tickSeq }; }, decideRace, revealRace, expirePayouts, voidRace, watchUnpaid, get unpaidWatches() { return Object.keys(decider.payUnsubs); } },
      ready, onUser, adminSession, adminSignOut, // 管理画面のログインの続き・ログアウト（2026-12-05）
      usage: meter.view, // 読み取りの枠（2026-11-25 ②③）: { mode, over, n, cap, tick(key, ms), watchOk(), on(cb) }
      /* スマホ（2026-10-28）: 画面に初めてさわったとき（client.js）に、投票で使う端末のリストを先に読み、App Check を有効にする。見るだけの人は読まない（読み取りの数を増やさない） */
      warm: () => ready().then(() => { if (role === 'phone' && mode === 'anon') myDevice().catch(() => {}); if (fb.appCheck) fb.appCheck(); }).catch(() => {}),
    };
  }

  return { create, connect, COL, SDK, memberCode, encodeFS, decodeFS, wrapDb, NESTED_ARRAY_MARK: NA,
    countedDb, // 読み取りの枠（2026-11-25）: ページが Firebase を直に使う所も同じ数え方で数える
    usage: { USAGE, ptDay, estimate: usageEstimate, modeOf: usageModeOf, stopNote: usageStopNote /* 停止中の案内の文と再開の時刻 */, flush: usageFlush, pending: uPending, _reset: () => { UQ.mem = {}; UQ.writer = null; UQ.busy = false; UQ.failAt = 0; UQ.noLs = false; }, _reload: (fn) => { UQ.reload = fn; } /* 試験用: 停止が明けたときの読み込み直しを差し替える */ } };
});
