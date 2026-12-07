/* casa DERBY の決まりごと（DOM・通信なし。node とブラウザの両方で動く）: window.DerbyCore
   v2/server.js（模擬クラウド）と同じ計算を、データを引数で受け取る形にしたもの。Firestore 版（v2/client-firestore.js）と
   「結果を決めるテレビ」はこれを使う。
   v4（2026-10-21・仕様書_v4_大改修.md。設計のまとめは v2/V4_CORE_NOTES.md）:
   - 参加無料。1 票 ＝「店＋会計番号（2 桁 01〜99）」ごとに 1 レース 1 票。ニックネームは必ず（8 文字まで）。リングバウンティの交換・認証・返却はなくした。
   - 投票は 2 連単だけ（1 着・2 着を順番どおり。30 通り）。締切までは選び直せる（最後の選択が 1 票）。選び直せるのは最初に投票したスマホだけ。
   - 当選額 ＝ 100pt × 2 連単の倍率 を 100pt 単位に切り上げ（v2/outcome.js の payFor）。受け取りは投票した店で、その営業日のうち（朝 5 時の区切り）。
   - 時刻表の時刻 ＝ レースが走り出す時刻（at）。投票は at の voteSec 秒前（初期 180 秒）から at まで。テストレースは投票 60 秒。
   - 投票が始まった時刻に、そのレースが見える店のテレビのゲームを DERBY にする（tvAutoPlan。レースのあとも DERBY のまま）。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DerbyCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const JST = 9 * 3600 * 1000, DAY = 86400000;
  /* お金: 1 票 ＝ 100pt（STAKE）。当選額 ＝ 100pt × 倍率 の 100pt 切り上げ。時刻表の「当選額の目標」・上限も pt（100 単位に丸めて保存） */
  const STAKE = 100, MONEY_PER_TICKET = STAKE; // MONEY_PER_TICKET は以前の名前（同じ 100）
  const roundAmount = (v) => Math.max(0, Math.round((Number(v) || 0) / STAKE) * STAKE); // 管理画面で入れた額は 100 単位に丸める
  /* 会計番号ごとの集計（記録 API の byBill）: win＝当選額・paid＝渡した額・expired＝期限切れ（どれも pt） */
  function sumBill(logs) {
    const by = {};
    (logs || []).forEach((l) => {
      const k = (l.storeId ? l.storeId + ':' : '') + l.bill, x = (by[k] = by[k] || { storeId: l.storeId || null, bill: l.bill, nick: l.nick, votes: 0, win: 0, paid: 0, expired: 0 }), n = Number(l.amount != null ? l.amount : l.count) || 0;
      if (l.type === 'win') x.win += n; else if (l.type === 'paid') x.paid += n; else if (l.type === 'expired') x.expired += n; else if (l.type === 'vote') x.votes++;
      if (l.nick) x.nick = l.nick;
    });
    return by;
  }
  const RUN_LEAD_MS = 2000, LATE_CAP_MS = 60000; // 遅れて決めたとき: ゲートは「決めた 2 秒後」より前に開けない／60 秒より大きく遅れたらすぐ発表
  /* 確定演出（2026-10-16 オーナー決定。v4 でも「1 着の馬だけ教える」のまま）: 6 つの演出 CUE_KEYS。show＝出す割合（%）・hit＝出たとき本当の 1 着を指す割合（%） */
  const CUE_KEYS = ['fruit', 'crowd', 'sign', 'cloud', 'gateLate', 'eye'];
  const DEFAULT_CUES = { fruit: { show: 30, hit: 100 }, crowd: { show: 40, hit: 70 }, sign: { show: 30, hit: 100 }, cloud: { show: 30, hit: 100 }, gateLate: { show: 25, hit: 70 }, eye: { show: 20, hit: 100 } };
  /* 調整の初期値（ver: 4 ＝ v4 の形。ver のない以前の保存データは、投票の秒数の意味が違う＝2 段の 2 段目だったので初期値 180 秒に読み替える） */
  const DEFAULT_TUNING = { ver: 4, payoutRate: 0.85, volatility: 1.0, payoutCap: 0, payoutCapDay: 0, bigCap: 100000, shiftUp: 0.1, shiftDown: 0.1, bandBelow: 0.2, bandAbove: 0.2, payoutSpread: 0.3, voteSec: 180, resultSec: 300, gateSec: 8, postSec: 28, photoExtraSec: 6, closeLeadSec: 0, scenes: { paddock: true, gate: true, replay: true, winner: true }, oddsSims: 1500, horizonMin: 15, dayStartHour: 5, horseLook: 'cute', horseLookPrev: 'cute', horseLookAt: 0, cues: DEFAULT_CUES, incident: { rate: 0, fall: 50 }, maxBillsPerDevice: 4, noRepeatWin: false, noRepeatRaces: 10, favorBigStore: false, stamp: { on: false, cost: 10, vote: 1, win: 3, near: 1 }, ask: { on: false, stores: [] } }; /* ask（2026-12-07 オーナー「入れてほしいドリンクを書いたら もう 1 票」）: 下の「入れてほしいドリンク」 */ /* noRepeatWin・noRepeatRaces（直近の当たり端末を当てない）・favorBigStore（参加人数が多い店から当たりを出す）。2026-10-31: どちらも初期は使わない（オーナーが管理画面で入れる）・裏の設定＝public に入れない。下の「直近の当たり端末」「参加の多い店」 */ /* payoutSpread（配当のぶれ。2026-10-29）: レースごとに目標を ×（1 − ぶれ）〜 ×（1 + ぶれ ÷ 4）でばらつかせる（0 ＝ 目標ちょうどのまわり・0〜0.8。裏の設定）。v2/outcome.js の spreadFactor */ /* maxBillsPerDevice（2026-10-27）: 1 台のスマホが 1 レースでこの数以上の会計番号を使うと、その票は決め方に数えない（0 ＝ 使わない。裏の設定＝public に入れない） */
  /* bigCap（2026-11-11 オーナー「ビッグレースだけ別の上限」）: ビッグレース 1 レースの払い出しの上限（pt。0 ＝ なし）。裏の設定だけ（PUBLIC_TUNING_KEYS に入れない） */
  /* ---------- スマホが読める所に置かない数（2026-11-21 オーナー「見せない」。2026-12-05 セキュリティで公開） ----------
     comboRanks: 組み合わせごとの票の数 → 人気の順番の印（いちばん票の多い組み合わせがいちばん大きい数・同じ票の数は同じ印・票の無い組み合わせは入れない）。
       数の大きい順は票の多い順と同じなので、並べ方（popularCombos・テレビの Race3D.Exacta.top・ボートのテレビの人気の組番）は票の数のときと 1 つも変わらない（古いテレビも同じ順に並ぶ）。何度かけても同じ。
       票の数そのものは決める係だけの所（derbyRaceSecrets・boatSecrets の decision）に。前は誰でも読め、決め方（必ず誰かは当てる・幅）と合わせて締切直前に当たりやすい組み合わせを選べた。
     publicParticipants: 参加人数の中の combos を順番の印にした写し（参加人数 total・店ごと byStore はそのまま） */
  function comboRanks(combos) {
    const src = combos && typeof combos === 'object' ? combos : {}, ks = Object.keys(src).filter((k) => Number(src[k]) > 0), out = {};
    const lv = Array.from(new Set(ks.map((k) => Number(src[k])))).sort((a, b) => a - b);
    ks.forEach((k) => { out[k] = lv.indexOf(Number(src[k])) + 1; });
    return out;
  }
  const publicParticipants = (p) => { if (!p || typeof p !== 'object' || !p.combos) return p; return Object.assign({}, p, { combos: comboRanks(p.combos) }); };
  const PUBLIC_TUNING_KEYS = ['ver', 'stamp', 'ask', 'voteSec', 'resultSec', 'gateSec', 'postSec', 'photoExtraSec', 'closeLeadSec', 'scenes', 'dayStartHour', 'horizonMin', 'horseLook', 'horseLookPrev', 'horseLookAt']; /* cues（演出の割合）・当たりの幅・上限・払い戻し率は裏＝入れない */
  const LEGACY_TUNING_KEYS = ['exchangeSec', 'betSec', 'bountyPerTicket', 'shiftWidth']; // 以前の形の項目（読むときに捨てる）
  const SHIFT_UP_MAX = 10000, SHIFT_DOWN_MAX = 1; // 締切のあとの倍率のずらし幅（2026-10-20「上限なしで管理画面から全部決められる」）: 上げ幅は事実上上限なし・下げ幅は 100% まで（倍率は 1.0 倍より下げない）
  const pct = (v, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : d; };
  function cuesOf(stored) {
    const src = stored && typeof stored === 'object' ? stored : {}, out = {};
    CUE_KEYS.forEach((k) => { const s = src[k] && typeof src[k] === 'object' ? src[k] : {}, d = DEFAULT_CUES[k]; out[k] = { show: pct(s.show, d.show), hit: pct(s.hit, d.hit) }; });
    return out;
  }
  function mulberry(seed) { let a = (seed >>> 0) || 0x9e3779b9; return function () { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /* salt を使う種（2026-12-05 セキュリティ）: Outcome.keyed（v2/outcome.js。新しいレースは HMAC-SHA256・前のレースは今までの hash）。
     古い outcome.js（keyed が無い）と組み合わさったときは今までの hash（版のずれでも止まらない） */
  const keyedOf = (Outcome) => (Outcome && typeof Outcome.keyed === 'function' ? Outcome.keyed : Outcome.hash);
  /* 演出を決める。winner: 1 着の馬（0〜5）。返り値 { fruit: { horse: 2 } | null, crowd, sign, cloud, gateLate, eye } */
  function cuesFor(Outcome, salt, raceId, winner, tuning, n) {
    const C = cuesOf(tuning && tuning.cues), out = {}, N = n || 6, w = Number(winner);
    CUE_KEYS.forEach((k) => {
      const rnd = mulberry(keyedOf(Outcome)(salt, raceId, 'cues', k)), c = C[k];
      if (!(rnd() * 100 < c.show) || !(w >= 0 && w < N)) { out[k] = null; return; }
      if (rnd() * 100 < c.hit) { out[k] = { horse: w }; return; }
      const others = []; for (let i = 0; i < N; i++) if (i !== w) others.push(i);
      out[k] = { horse: others[Math.min(others.length - 1, Math.floor(rnd() * others.length))] };
    });
    return out;
  }
  /* 脱落（2026-11-04 オーナー「落馬とかゲートインできないみたいな演出いれたい」→「本当に脱落、票は外れ」「たまに＝10 レースに 1 回くらい」）
     調整 tuning.incident = { rate: 出す割合 %, fall: そのうち落馬の割合 %（残りは競走除外＝ゲートに入れない） }。
     incidentFor: レースごとに seed から決める（同じなら必ず同じ）。馬は 6 頭から同じ割合で。落馬の場所は進み具合 0.3〜0.75。
     返り値 { type: 'scratch' | 'fall', horse, at } か null。決めた馬が入った組み合わせは当たりにしない（v2/outcome.js の input.out） */
  const SCRATCH_EXTRA_SEC = 14; // 競走除外のレースはゲートが開くのを 14 秒遅らせる（2026-11-04 オーナー「ゲートイン嫌がるやつは 20 秒使って」。js/race3d.js の GI_SCR_EXTRA と同じ数）
  const DEFAULT_INCIDENT = { rate: 0, fall: 50 }; // 初期は出さない（管理画面の「調整」で割合を入れる。2026-11-04 公開時に 10% にした）
  function incidentTuning(x) { const s = x && typeof x === 'object' ? x : {}; return { rate: pct(s.rate, DEFAULT_INCIDENT.rate), fall: pct(s.fall, DEFAULT_INCIDENT.fall) }; }
  function incidentFor(Outcome, salt, raceId, tuning, n, horses) {
    const I = incidentTuning(tuning && tuning.incident), N = n || 6, rnd = mulberry(keyedOf(Outcome)(salt, raceId, 'incident'));
    if (!(rnd() * 100 < I.rate) || N < 4) return null;
    const type = rnd() * 100 < I.fall ? 'fall' : 'scratch', at = Math.round((0.3 + rnd() * 0.2) * 1000) / 1000;
    /* 落馬は前を走る馬（逃げ・先行）から選ぶ（2026-11-04 オーナー「カメラワークを変えずに」: いつものカメラは先頭の集団を映すので、後ろの馬だと映らない）。いなければ 6 頭から */
    const front = type === 'fall' && Array.isArray(horses) ? horses.map((h, i) => (h && (h.type === 'nige' || h.type === 'senko') ? i : -1)).filter((i) => i >= 0 && i < N) : [];
    const pool = front.length ? front : Array.from({ length: N }, (_, i) => i), horse = pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))];
    return type === 'fall' ? { type, horse, at } : { type, horse };
  }
  const withoutCues = (result) => { if (!result || result.cues === undefined) return result; const o = Object.assign({}, result); delete o.cues; return o; };
  /* 2026-11-21 オーナー「見せない」（2026-12-07 公開の用意）: publicResult ＝ 結果から確定演出（cues）と「自然にその順になったか」（natural）を外す／publicTune ＝ レースの調整値から払い戻し率（payoutRate）を外す（倍率の計算はレースを作るときに済んでいる。走りには使わない） */
  const publicResult = (result) => { if (!result || typeof result !== 'object' || (result.cues === undefined && result.natural === undefined)) return result; const o = Object.assign({}, result); delete o.cues; delete o.natural; return o; };
  const publicTune = (tune) => { if (!tune || typeof tune !== 'object' || tune.payoutRate === undefined) return tune; const o = Object.assign({}, tune); delete o.payoutRate; return o; };
  /* 2026-11-21 オーナー「見せない」: 倍率を動かす幅（shiftUp・shiftDown）の数は公開しない（以前は PUBLIC_TUNING_KEYS に入っていた）。
     スマホの「倍率は締切で変わります」に要るのは「動くかどうか」だけ → 公開の設定には shiftOn（true / false）だけを入れる（publicTuning・settingsFor）。
     shiftOnOf: shiftOn があればそれ（公開の設定を読んだとき）、無ければ数から（裏の設定・模擬クラウド）。どちらも無い（前の形の公開の設定でもない）ときは「動く」 */
  const shiftOnOf = (t) => { t = t || {}; if (typeof t.shiftOn === 'boolean') return t.shiftOn; if (t.shiftUp == null && t.shiftDown == null) return true; return (Number(t.shiftUp) || 0) > 0 || (Number(t.shiftDown) || 0) > 0; };
  /* 馬の見た目（全店共通。'cute' | 'real'）: 変えた時刻 horseLookAt から HORSE_LOOK_GRACE_MS 後より後に投票が始まる（openAt）レースから新しい見た目 */
  const HORSE_LOOKS = ['cute', 'real'], HORSE_LOOK_GRACE_MS = 30000;
  function horseLookFor(s, race) {
    s = s || {}; const cur = HORSE_LOOKS.indexOf(s.horseLook) >= 0 ? s.horseLook : 'cute', prev = HORSE_LOOKS.indexOf(s.horseLookPrev) >= 0 ? s.horseLookPrev : 'cute', at = Number(s.horseLookAt) || 0;
    if (!at || !race) return cur;
    const open = Number(race.openAt != null ? race.openAt : race.at) || 0;
    return open >= at + HORSE_LOOK_GRACE_MS ? cur : prev;
  }
  /* 馬の一覧（2026-10-30 オーナー「マスター画面から馬の一覧を出して、修正できるように。追加も修正もできるように」）
     tuning.horses: [{ name, type, spd, sta, pow, coat, off? }]（裏の設定 derbyConfig/secret。public には写さない）。無い・null ＝ js/engine.js の POOL（初期の 16 頭）。
     off: true は「出走させない」（一覧には残す）。出走する馬は 6 頭以上。レースを作るとき（raceBase）に出走する馬だけを Engine.makeRace に渡す
     ＝もう作ってあるレースの馬（race.horses）はそのまま。管理画面の確かめ（v2/admin.js の hsCheck・hName・hNameErr）も同じ決まり */
  const HORSE_TYPES = ['nige', 'senko', 'sashi', 'oikomi'], HORSE_COATS = ['bay', 'chestnut', 'black', 'gray', 'white', 'palomino'];
  const HORSES_MIN = 6, HORSES_MAX = 40, HORSE_NAME_MAX = 9, HORSE_STATS = [['spd', 'スピード'], ['sta', 'スタミナ'], ['pow', 'パワー']];
  // 馬名の書き方をそろえる: 全角・半角のゆれ（NFKC。ｶﾀｶﾅ → カタカナ）→ ひらがなはカタカナに → 「-」「－」などは「ー」に → 空白は取る
  function horseName(s) {
    let t = String(s == null ? '' : s); try { t = t.normalize('NFKC'); } catch (e) { /* 古い端末はそのまま */ }
    return t.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).replace(/[-‐‑–—―−─～〜~]/g, 'ー').replace(/\s+/g, '');
  }
  // 馬名の決まり（JRA の馬名と同じ 2〜9 文字・カタカナと「ー」だけ）。よければ ''、だめならその理由
  function horseNameErr(name) {
    if (!name) return '名前を入れてください';
    if (!/^[ァ-ヶー]+$/.test(name)) return 'カタカナと「ー」だけで書いてください';
    if (name.length < 2 || name.length > HORSE_NAME_MAX) return '2〜' + HORSE_NAME_MAX + '文字にしてください（いま ' + name.length + ' 文字）';
    if (/^[ーァィゥェォッャュョヮヵヶ]/.test(name)) return '「ー」や小さい字で始めないでください';
    return '';
  }
  /* 管理画面の保存（mergeTuning の horses）: 確かめて整えた一覧を返す。null・空 ＝ 初期の一覧に戻す。
     まちがいは 400 bad_horses（「3頭目「…」: スピード は 1〜5 です」のように。index・field も付ける） */
  function cleanHorses(list) {
    if (list == null) return null;
    if (!Array.isArray(list)) throw err(400, 'bad_horses', 'horses は馬の一覧（配列）です');
    if (!list.length) return null;
    if (list.length > HORSES_MAX) throw err(400, 'bad_horses', '馬は ' + HORSES_MAX + ' 頭までです');
    const seen = {};
    const out = list.map((h, i) => {
      h = h && typeof h === 'object' ? h : {};
      const name = horseName(h.name), no = (i + 1) + '頭目「' + (name || '名前なし') + '」: ', bad = (field, m) => err(400, 'bad_horses', no + m, { index: i, field });
      const ne = horseNameErr(name); if (ne) throw bad('name', ne);
      if (seen[name]) throw bad('name', '同じ名前の馬がいます'); seen[name] = 1;
      if (HORSE_TYPES.indexOf(h.type) < 0) throw bad('type', '脚質は 逃げ・先行・差し・追込 のどれかです');
      const o = { name, type: h.type };
      HORSE_STATS.forEach(([k, label]) => { const v = Number(h[k]); if (!Number.isInteger(v) || v < 1 || v > 5) throw bad(k, label + ' は 1〜5 です'); o[k] = v; });
      if (HORSE_COATS.indexOf(h.coat) < 0) throw bad('coat', '毛色が選べる色ではありません');
      o.coat = h.coat;
      if (h.off) o.off = true;
      return o;
    });
    const on = out.filter((h) => !h.off).length;
    if (on < HORSES_MIN) throw err(400, 'bad_horses', '出走する馬は ' + HORSES_MIN + ' 頭以上にしてください（いま ' + on + ' 頭）', { field: 'off' });
    return out;
  }
  // 保存されている一覧を読むとき（tuningOf）: まちがいがあれば null（＝初期の一覧）。壊れたデータでレースが作れなくならないように
  function horsesOf(list) { try { return cleanHorses(list); } catch (e) { return null; } }
  // レースを作るときの馬（出走する馬だけ。null ＝ Engine.POOL）
  function horsePool(tuning) { const hs = horsesOf(tuning && tuning.horses); return hs ? hs.filter((h) => !h.off).map((h) => ({ name: h.name, type: h.type, spd: h.spd, sta: h.sta, pow: h.pow, coat: h.coat })) : null; }
  /* まんべんなく出走（2026-10-31 オーナー「登録してる馬がまんべんなく出るように」）: 出走する馬のうち、しばらく出ていない馬から 6 頭（何番かは今までどおり抽選）。
     recent: このレースより前の本物のレースの馬名（新しい順。recentHorseNames）。休み ＝ 最後に出たのが何レース前か（FRESH_RACES 本の中に無ければいちばん長い）。
     休みが長い順・同じなら直近に出た回数が少ない順・それも同じなら seed の抽選。16 頭なら 3 レースで全頭が 1 回ずつ出る。recent が無い（読めなかった）ときは今までどおり一覧全部から抽選。
     テストのレースは数えない（その店だけなので）。取り消したレースは数える（テレビには出たので） */
  const FRESH_RACES = 12;
  function recentHorseNames(races, at) {
    return (races || []).filter((r) => r && !r.test && Number(r.at) < Number(at) && Array.isArray(r.horses)).sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, FRESH_RACES).map((r) => r.horses.map((h) => h && h.name).filter(Boolean));
  }
  function freshPick(pool, recent, r) {
    if (!Array.isArray(pool) || pool.length <= 6 || !Array.isArray(recent)) return pool;
    const rest = Object.create(null), runs = Object.create(null); recent.forEach((names, i) => (names || []).forEach((nm) => { if (!(nm in rest)) rest[nm] = i; runs[nm] = (runs[nm] || 0) + 1; }));
    return pool.map((h) => ({ h, rest: h.name in rest ? rest[h.name] : FRESH_RACES, runs: runs[h.name] || 0, k: r() })).sort((a, b) => b.rest - a.rest || a.runs - b.runs || a.k - b.k).slice(0, 6).map((x) => x.h);
  }

  /* ---------- 投票の時間（v4: 1 段だけ） ----------
     closeAt（締切）＝ at（発走）− closeLeadSec（初期 0）。openAt（投票の始まり）＝ closeAt − voteSec。全店同じ（店ごとの上書きはしない）。
     テレビの QR はいつも出す。openAt より前に読んだスマホは「次のレースは 21:00、投票は 20:57 から」で待つ */
  const VOTE_SEC_MIN = 10, VOTE_SEC_MAX = 3600;
  const secOf = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v)));
  function voteWindow(r) { if (!r) return null; const close = Number(r.closeAt) || 0, open = r.openAt != null ? Number(r.openAt) : close - (Number(r.voteSec) || 0) * 1000; return { openAt: open, closeAt: close, voteSec: Math.max(0, Math.round((close - open) / 1000)) }; }
  // いま投票できるか（締切前の upcoming で、投票の始まりを過ぎた）
  const votingOpen = (r, t) => !!r && r.status === 'upcoming' && t >= voteWindow(r).openAt && t < Number(r.closeAt);
  /* 手動のレース（管理のテスト用 createRace）: voteSec を渡せる。渡さないときは min(全体の voteSec, inSec)（作ってすぐ投票できる） */
  function manualStages(b, inSec, tuning) {
    b = b || {}; const T = tuningOf(tuning), v = secOf(b.voteSec), i = Math.max(0, Number(inSec) || 0);
    return { voteSec: v != null ? v : Math.min(T.voteSec, i), sims: b.sims };
  }

  /* ---------- エラー（DerbyCloud と同じ形: err.code / err.status / err.body） ---------- */
  function err(status, code, message, extra) { const e = new Error(message || code); e.status = status; e.code = code; e.body = Object.assign({ error: code, message: message || code }, extra || {}); return e; }

  /* ---------- 日付（日本時間・営業日） ---------- */
  const dateStr = (ms) => new Date(ms + JST).toISOString().slice(0, 10);
  const dayStart = (ds) => { const p = ds.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]) - JST; };
  const weekday = (ds) => { const p = ds.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); };
  const hhmm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const fmtTime = (ms) => new Date(ms + JST).toISOString().slice(11, 16);
  /* 営業日の時刻（2026-10-26 25 時表記。オーナー「営業が 25 時まである」）: 朝の区切り h 時（dayStartHour。初期 5）より前の時刻は 24 を足す → "25:00"・"28:59"。
     テレビ・スマホ・スタッフ・管理画面の時刻の表示はこれを使う（fmtTime はカレンダーの時刻。id・記録の日付など中の処理用） */
  const fmtBizTime = (ms, h) => { h = h == null ? 5 : Number(h) || 0; const d = new Date(Number(ms) + JST); let hr = d.getUTCHours(); if (hr < h) hr += 24; return String(hr).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
  const compact = (ds) => ds.replace(/-/g, '');
  const bizDate = (ms, h) => dateStr(ms - (h == null ? 5 : h) * 3600000);
  const bizDay = (ms, h) => compact(bizDate(ms, h));
  // 受け取りの期限: 時刻 ms（発表した時刻とレースの時刻の遅いほう）が入る営業日の終わり（次の区切り h 時）
  const expireAtFor = (ms, h) => { h = h == null ? 5 : h; return dayStart(bizDate(ms, h)) + DAY + h * 3600000; };

  /* ---------- 祝日（2026-10-27 オーナー「時刻表に『祝日』の決まり。祝日かどうかは自動で」） ----------
     日本の国民の祝日を計算で求める（表は持たない。2020〜2099 年で正しい。オリンピックの年だけの特別な移動（2019〜2021）は見ない＝今の決まりだけ）。
     固定: 1/1 元日・2/11 建国記念の日・2/23 天皇誕生日・4/29 昭和の日・5/3 憲法記念日・5/4 みどりの日・5/5 こどもの日・8/11 山の日・11/3 文化の日・11/23 勤労感謝の日
     月曜: 成人の日（1 月の第 2）・海の日（7 月の第 3）・敬老の日（9 月の第 3）・スポーツの日（10 月の第 2）。春分の日・秋分の日は近似式（1980〜2099 年で正しい）。
     振替休日: 祝日が日曜なら、そのあと最初の祝日でない日（5/3 が日曜なら 5/6）。国民の休日: 前の日も次の日も祝日で、日曜でも祝日でもない日（9 月の敬老の日と秋分の日の間。2026-09-22）。
     ds は 'YYYY-MM-DD'（日本時間のカレンダーの日付。営業日ではない）。形がちがえば null。
     v2/next-open.js（Core なしで動く casa SLOT のテレビ用）にも同じものを置いてある。直すときは両方を同じに（tests/v4-holiday.test.js が 2025〜2030 の毎日と中身の文字列を比べる） */
  /* 祝日の計算ここから（v2/core.js と v2/next-open.js で同じ文字列） */
  const HOLIDAY_FIXED = { '01-01': '元日', '02-11': '建国記念の日', '02-23': '天皇誕生日', '04-29': '昭和の日', '05-03': '憲法記念日', '05-04': 'みどりの日', '05-05': 'こどもの日', '08-11': '山の日', '11-03': '文化の日', '11-23': '勤労感謝の日' };
  const HOLIDAY_MONDAY = [[1, 2, '成人の日'], [7, 3, '海の日'], [9, 3, '敬老の日'], [10, 2, 'スポーツの日']]; // [月, 第 n 月曜, 名前]
  const ymd = (ds) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ds == null ? '' : ds)); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
  const shiftDs = (ds, n) => { const p = ymd(ds); return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10); }; // n 日あと（負なら前）
  const dowOf = (p) => new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); // 0 ＝ 日曜
  const nthMonday = (y, mo, n) => 1 + ((8 - dowOf([y, mo, 1])) % 7) + (n - 1) * 7; // その月の第 n 月曜の日
  const equinox = (y, base) => Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4)); // 春分 base 20.8431・秋分 base 23.2488
  // 法で日が決まっている祝日（振替休日・国民の休日は含まない）の名前。祝日でなければ null
  function baseHoliday(ds) {
    const p = ymd(ds); if (!p) return null;
    const y = p[0], mo = p[1], d = p[2], fixed = HOLIDAY_FIXED[ds.slice(5)];
    if (fixed) return fixed;
    for (let i = 0; i < HOLIDAY_MONDAY.length; i++) { const h = HOLIDAY_MONDAY[i]; if (mo === h[0] && d === nthMonday(y, h[0], h[1])) return h[2]; }
    if (mo === 3 && d === equinox(y, 20.8431)) return '春分の日';
    if (mo === 9 && d === equinox(y, 23.2488)) return '秋分の日';
    return null;
  }
  // 祝日の名前（振替休日・国民の休日も）。祝日でなければ null
  function holidayName(ds) {
    const p = ymd(ds); if (!p) return null;
    const base = baseHoliday(ds); if (base) return base;
    for (let b = shiftDs(ds, -1); baseHoliday(b); b = shiftDs(b, -1)) if (dowOf(ymd(b)) === 0) return '振替休日'; // 前へ祝日が続く限りさかのぼり、日曜の祝日に届けば振替休日
    if (dowOf(p) !== 0 && baseHoliday(shiftDs(ds, -1)) && baseHoliday(shiftDs(ds, 1))) return '国民の休日';
    return null;
  }
  const isHoliday = (ds) => holidayName(ds) != null;
  /* 祝日の計算ここまで */
  // その日の種類（管理画面の予定の見出し「祝日（スポーツの日）」用）: { holiday: 名前 | null, weekday: 0（日）〜6（土） }
  const dayKind = (ds) => ({ holiday: holidayName(ds), weekday: weekday(ds) });

  /* ---------- 時刻表（時刻 ＝ レースが走り出す時刻。全店同じ） ----------
     決まりの種類 kind: 'daily'（毎日）・'weekday'（曜日）・'holiday'（祝日。2026-10-27）・'date'（日付）。
     同じ日に重なるときは店ごとのまとまりの中で 日付 > 祝日 > 曜日 > 毎日 の順に強い（月曜が祝日なら祝日の決まり。オーナー決定） */
  const RULE_KINDS = ['daily', 'weekday', 'holiday', 'date'], RULE_PRIORITY = ['date', 'holiday', 'weekday'];
  function ruleTimes(rule) {
    if (Array.isArray(rule.times)) return rule.times.map(hhmm).filter((x) => x != null);
    const from = hhmm(rule.from), to = hhmm(rule.to), ev = Math.max(1, Number(rule.everyMin) || 0);
    if (from == null || to == null || !ev) return [];
    const out = []; for (let m = from; m <= to && out.length < 2000; m += ev) out.push(m);
    return out;
  }
  function ruleSlots(rule) {
    const pay = Math.max(0, Math.floor(Number(rule.payout) || 0));
    if (Array.isArray(rule.races)) return rule.races.map((x) => ({ min: hhmm(x.time), payout: x.payout != null ? Math.max(0, Math.floor(Number(x.payout) || 0)) : pay })).filter((x) => x.min != null);
    return ruleTimes(rule).map((min) => ({ min, payout: pay }));
  }
  function ruleMatches(rule, ds) {
    if (rule.enabled === false) return false;
    if (rule.kind === 'date') return rule.date === ds;
    if (rule.kind === 'weekday') return Array.isArray(rule.weekdays) && rule.weekdays.map(Number).includes(weekday(ds));
    if (rule.kind === 'holiday') return isHoliday(ds);
    return rule.kind === 'daily' || !rule.kind;
  }
  function expandDate(ds, rules) {
    const groups = {};
    (rules || []).forEach((r, idx) => { const g = r.storeId || ''; (groups[g] = groups[g] || []).push(Object.assign({ _idx: idx }, r)); });
    const out = {};
    Object.keys(groups).forEach((g) => {
      const rs = groups[g].filter((r) => ruleMatches(r, ds));
      const pri = RULE_PRIORITY.find((k) => rs.some((r) => r.kind === k)) || 'daily'; // 日付 > 祝日 > 曜日 > 毎日
      rs.filter((r) => (r.kind || 'daily') === pri).forEach((r) => {
        ruleSlots(r).forEach(({ min, payout }) => {
          const at = dayStart(ds) + min * 60000, h = Math.floor(min / 60), mm = min % 60;
          const id = compact(ds) + '-' + String(h).padStart(2, '0') + String(mm).padStart(2, '0') + (g ? '-' + g : '');
          out[id] = { id, at, time: String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0'), payout, scope: r.scope === 'store' ? 'store' : 'all', storeId: g || null, storeIds: storeIdsOf(r.storeIds), ruleId: r.id || String(r._idx), tpl: r.tpl || null };
          if (r.big === true) out[id].big = true; // ビッグレース（2026-11-11 オーナー「金・土の 22:30 はビッグレース」）: 印のある行の決まりだけ。無いレースには項目を付けない
        });
      });
    });
    return Object.values(out).sort((a, b) => a.at - b.at);
  }
  function scheduleAround(t, rules) {
    const all = [].concat(expandDate(dateStr(t - DAY), rules), expandDate(dateStr(t), rules), expandDate(dateStr(t + DAY), rules)), seen = {};
    return all.filter((e) => { const k = (e.storeId || '') + '|' + e.at; if (seen[k]) return false; seen[k] = 1; return true; }).sort((a, b) => a.at - b.at);
  }
  /* 投票できる店（2026-10-26 オーナー「レースごとに投票できる店をチェックで選べる」）: rule.storeIds・race.storeIds。null ＝ 全店。
     選ばれていない店はテレビで「見るだけ」（visibleTo は true・canVote は false）。storeIdsOf: 形をそろえる（空・配列でない → null。重複は 1 つに） */
  function storeIdsOf(v) { if (!Array.isArray(v)) return null; const out = []; v.forEach((x) => { const s = String(x == null ? '' : x).trim(); if (s && !out.includes(s)) out.push(s); }); return out.length ? out : null; }
  // 管理画面から来た storeIds の確かめ: 無い・null ＝ 全店。あるなら店を 1 つ以上・知っている店だけ。全店をえらんだら null（全店）に
  function cleanStoreIds(v, known, where) {
    if (v == null) return null;
    if (!Array.isArray(v)) throw err(400, 'bad_rule', '店の選び方の形がちがいます' + (where || ''));
    const ids = storeIdsOf(v);
    if (!ids) throw err(400, 'bad_rule', '店を 1 つは選んでください' + (where || ''));
    if (Array.isArray(known)) { const bad = ids.find((s) => !known.includes(s)); if (bad) throw err(400, 'bad_rule', '店舗がありません: ' + bad); if (known.every((s) => ids.includes(s))) return null; }
    return ids;
  }
  /* 時刻表の時刻の範囲（2026-10-26 25 時表記）: 朝の区切り h 時（dayStartHour。初期 5）から 24 時間 ＝ "05:00"〜"28:59"（深夜は 24:00〜28:59 と書く。00:00〜04:59 は受け付けない） */
  const bizMinOk = (min, h) => min >= h * 60 && min < (24 + h) * 60;
  const bizRangeText = (h) => String(h).padStart(2, '0') + ':00〜' + String(23 + h).padStart(2, '0') + ':59';
  /* storeIds: 知っている店の id の一覧（決まりの storeId・storeIds の確かめ）。storeName: 店名（重なりのエラー文）。dayStartHour: 時刻の範囲の確かめ（初期 5）。
     決まりに storeId（その店だけ別のレース。以前からの形）があるときは storeIds は見ない（その店だけのレースなので） */
  function normalizeRules(input, storeIds, storeName, dayStartHour) {
    if (!Array.isArray(input)) throw err(400, 'bad_rules', '時刻表の決まりがありません');
    const h = dayStartHour == null ? 5 : Math.max(0, Math.min(12, Number(dayStartHour) || 0));
    const rules = input.map((r, i) => {
      const kind = RULE_KINDS.includes(r.kind) ? r.kind : 'daily'; // 'holiday'（祝日）は曜日も日付もいらない
      if (kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) throw err(400, 'bad_rule', '日付の形がちがいます（' + (i + 1) + ' 行目）');
      const rule = { id: String(r.id || 'r' + (i + 1)), enabled: r.enabled !== false, kind, payout: roundAmount(r.payout), scope: r.scope === 'store' ? 'store' : 'all', storeId: r.storeId || null, storeIds: null };
      if (!rule.storeId) rule.storeIds = cleanStoreIds(r.storeIds, Array.isArray(storeIds) ? storeIds : null, '（' + (i + 1) + ' 行目）');
      if (kind === 'weekday') rule.weekdays = (r.weekdays || []).map(Number).filter((d) => d >= 0 && d <= 6);
      if (kind === 'date') rule.date = r.date;
      if (r.tpl != null) rule.tpl = String(r.tpl).slice(0, 64);
      if (r.name != null) rule.name = String(r.name).slice(0, 40);
      if (r.big === true) rule.big = true; // ビッグレースの印（2026-11-11。管理画面の行の「★ビッグ」）
      if (Array.isArray(r.races)) {
        rule.races = r.races.map((x) => ({ time: String(x.time), payout: roundAmount(x.payout != null ? x.payout : r.payout) }));
        if (rule.races.some((x) => hhmm(x.time) == null)) throw err(400, 'bad_rule', '時刻は HH:MM で（' + (i + 1) + ' 行目）');
      } else if (Array.isArray(r.times)) { rule.times = r.times.map(String); if (rule.times.some((x) => hhmm(x) == null)) throw err(400, 'bad_rule', '時刻は HH:MM で（' + (i + 1) + ' 行目）'); }
      else { rule.from = r.from; rule.to = r.to; rule.everyMin = Number(r.everyMin); if (hhmm(r.from) == null || hhmm(r.to) == null || !(rule.everyMin >= 1)) throw err(400, 'bad_rule', '開始・終了・間隔を入れてください（' + (i + 1) + ' 行目）'); }
      // 時刻の範囲（25 時表記）: 時刻の一覧・開始・終了のどれも h:00〜(23+h):59 の中
      const mins = ruleSlots(rule).map((x) => x.min).concat(rule.from != null ? [hhmm(rule.from), hhmm(rule.to)] : []);
      if (mins.some((m) => m != null && !bizMinOk(m, h))) throw err(400, 'bad_rule', '時刻は ' + bizRangeText(h) + ' で（深夜は 24:00〜' + String(23 + h).padStart(2, '0') + ':59。' + (i + 1) + ' 行目）');
      if (rule.storeId && storeIds && !storeIds.includes(rule.storeId)) throw err(400, 'bad_rule', '店舗がありません: ' + rule.storeId);
      return rule;
    });
    const seen = {};
    rules.forEach((r) => {
      if (!r.enabled) return;
      const days = r.kind === 'date' ? ['D' + r.date] : r.kind === 'weekday' ? (r.weekdays || []).map((d) => 'W' + d) : r.kind === 'holiday' ? ['H'] : ['daily']; // 祝日の決まり同士の同じ時刻だけ重なりと見る（毎日・曜日との重なりは祝日が勝つので可）
      ruleSlots(r).forEach(({ min }) => days.forEach((d) => {
        const k = (r.storeId || '') + '|' + d + '|' + min;
        if (seen[k] && seen[k] !== r.id) throw err(400, 'duplicate_time', '同じ時刻のレースが 2 つあります（' + String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0') + (r.storeId ? '・' + (storeName ? storeName(r.storeId) : r.storeId) : '') + '・' + (r.name || r.id) + ' と ' + seen[k] + '）');
        seen[k] = r.id;
      }));
    });
    return rules;
  }
  /* 時刻表の間隔の目安（管理画面の確かめ用）: 投票＋ゲートイン＋走り（約 60 秒）＋リプレイ（postSec）。これより短い間隔だと前のレースの結果発表と次の投票が重なる */
  /* 公開の時刻表（Firestore derbySchedule/public・模擬クラウド GET /api/schedule）: 時刻と秒数だけ。目標額 payout・名前・型の印は入れない。
     casa SLOT のテレビが v2/next-open.js（DerbyNextOpen.next）で投票の始まりを求めて DERBY へ移るために読む（ログインなしで読める）。
     管理画面で時刻表・調整（投票の秒数など）を保存したときに書き直す */
  function publicRules(rules) {
    return (Array.isArray(rules) ? rules : []).map((r) => {
      const o = { id: String(r.id || ''), enabled: r.enabled !== false, kind: RULE_KINDS.includes(r.kind) ? r.kind : 'daily', storeId: r.storeId || null, storeIds: storeIdsOf(r.storeIds) }; /* kind 'holiday'（祝日）もそのまま（casa SLOT のテレビは next-open.js で祝日を同じ計算で判定） */ /* storeIds: 投票できる店（null ＝ 全店。2026-10-26）。casa SLOT のテレビは見ない（見るだけの店もレースの時刻に DERBY へ移る） */
      if (o.kind === 'weekday') o.weekdays = (r.weekdays || []).map(Number);
      if (o.kind === 'date') o.date = String(r.date || '');
      if (r.big === true) o.big = true; // ビッグレースの印（2026-11-11）: テレビ・スマホの「次のビッグレース」に使う（目標額は出さない）
      if (Array.isArray(r.races)) o.races = r.races.map((x) => ({ time: String((x && x.time) || '') }));
      else if (Array.isArray(r.times)) o.times = r.times.map(String);
      else { o.from = String(r.from || ''); o.to = String(r.to || ''); o.everyMin = Number(r.everyMin) || 0; }
      return o;
    });
  }
  /* 投票の秒数（voteSec）を変えたとき、もう作ってあるがまだ投票が始まっていない時刻表のレースも新しい秒数に合わせる（2026-10-21）。
     そうしないと、作ってある 15 分先までのレースは前の秒数のまま＝公開の時刻表（casa SLOT のテレビが読む）と投票の始まりがずれる。
     手動・テストのレース（id が x- / t-）・投票が 5 秒以内に始まるもの・新しい始まりが 5 秒以内になるものは変えない。返り値 [{ id, openAt, voteSec }] */
  function revoteRaces(races, tuning, t) {
    const T = tuningOf(tuning), out = [];
    (races || []).forEach((r) => {
      if (!r || r.status !== 'upcoming' || r.test || /^[xt]-/.test(r.id) || !(r.closeAt > 0)) return;
      const cur = voteWindow(r), openAt = r.closeAt - T.voteSec * 1000;
      if (cur.voteSec === T.voteSec || cur.openAt <= t + 5000 || openAt <= t + 5000) return;
      out.push({ id: r.id, openAt, voteSec: T.voteSec });
    });
    return out;
  }
  /* bigNames（2026-11-11 オーナー「日付ごとにビッグレースの名前を付ける」）: { 'YYYY-MM-DD'（営業日）: 名前 } も公開する（名前はテレビ・スマホに出すもの。目標額は出さない） */
  function publicSchedule(rules, tuning, t, bigNames) { const T = tuningOf(tuning); return { rules: publicRules(rules), bigNames: cleanBigNames(bigNames), voteSec: T.voteSec, closeLeadSec: T.closeLeadSec, dayStartHour: T.dayStartHour, updatedAt: Number(t) || 0 }; }
  /* ---------- ビッグレース（2026-11-11 オーナー「金・土の 22:30 の全店レースをビッグレースに。名前は管理画面で日付ごとに。金額はお客さんに出さない」） ----------
     時刻表の行の印 rule.big ＝ true → expandDate の entry.big → buildRace で race.big・race.bigName・horses[i].special。
     名前は時刻表の bigNames { 'YYYY-MM-DD'（その時刻表の日＝営業日。25:00 は前の日）: 名前 }。空 ＝ 「ビッグレース」と出す（画面の側で）。
     cleanBigNames: 形をそろえる（日付の形の鍵だけ・前後の空白を取る・20 文字まで・空は捨てる・200 件まで）。minDate（'YYYY-MM-DD'）を渡すとそれより前の日は捨てる（保存のとき＝きのうより前） */
  const BIG_NAME_MAX = 20, BIG_LOOK_DAYS = 8;
  function cleanBigNames(v, minDate) {
    const out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    Object.keys(v).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && ymd(d) && (!minDate || d >= minDate)).sort().slice(-200).forEach((d) => {
      const name = Array.from(String(v[d] == null ? '' : v[d]).replace(/\s+/g, ' ').trim()).slice(0, BIG_NAME_MAX).join('').trim();
      if (name) out[d] = name;
    });
    return out;
  }
  // 保存のとき: きのう（営業日）より前の日の名前は捨てる
  const saveBigNames = (v, nowMs, tuning) => cleanBigNames(v, shiftDs(bizDate(Number(nowMs) || 0, tuningOf(tuning).dayStartHour), -1));
  // レース（か時刻表の entry）の id の頭の日付（'20261113-2230' → '2026-11-13'。時刻表の日＝営業日）
  const raceDs = (id) => { const m = /^(\d{4})(\d{2})(\d{2})-/.exec(String(id || '')); return m ? m[1] + '-' + m[2] + '-' + m[3] : ''; };
  const bigNameOf = (bigNames, id) => { const d = raceDs(id); return (d && bigNames && typeof bigNames[d] === 'string') ? cleanBigNames({ [d]: bigNames[d] })[d] || '' : ''; };
  /* 時刻表を保存したとき、もう作ってあるレース（15 分先まで）にビッグレースの印・名前を写す（2026-11-11）。変わらなければ null。
     ビッグでなくなったら { big: false, bigName: '' }（Firestore は merge で書くので false で消す。publicRace・derbyLive は big が true のときだけ出す）。馬の special も付け外し */
  function bigPatch(race, entry, bigNames) {
    if (!race) return null;
    const big = !!(entry && entry.big), name = big ? bigNameOf(bigNames, race.id) : '';
    if (!!race.big === big && (race.bigName || '') === name) return null;
    const horses = Array.isArray(race.horses) ? race.horses.map((h) => { const o = Object.assign({}, h); if (big) o.special = true; else delete o.special; return o; }) : race.horses;
    return { big, bigName: name, horses };
  }
  /* 次のビッグレース（テレビ・スマホの「次のビッグレース」。平日も出す）: 発走（at）が いま より後のビッグレースのうち一番早いもの。8 日先まで探す（next-open.js の LOOK_DAYS と同じ）。
     日付 > 祝日 > 曜日 > 毎日 の決まりは expandDate のまま。前の日の 25:00 もいまの深夜として見る（d = -1 から）。
     store を渡すとその店に見えるもの（以前の形の storeId）だけ。votableOnly（スマホ）はその店が投票できるもの（storeIds）だけ。
     返り値 { at, name（'' ＝ 名前なし）, id, day（'YYYY-MM-DD'）, time（25 時表記）} | null */
  function nextBigRace(rules, bigNames, nowMs, tuning, store, votableOnly) {
    const t = Number(nowMs); if (!Number.isFinite(t) || !Array.isArray(rules) || !rules.some((r) => r && r.big === true)) return null;
    const H = tuningOf(tuning).dayStartHour;
    for (let d = -1; d <= BIG_LOOK_DAYS; d++) {
      const hit = expandDate(dateStr(t + d * DAY), rules).find((e) => e.big && e.at > t && (!e.storeId || e.storeId === store) && (!votableOnly || !store || !e.storeIds || e.storeIds.includes(store)));
      if (hit) return { at: hit.at, name: bigNameOf(bigNames, hit.id), id: hit.id, day: raceDs(hit.id), time: fmtBizTime(hit.at, H) };
    }
    return null;
  }
  function minGapSec(tuning) { const T = tuningOf(tuning), gate = T.scenes && T.scenes.gate === false ? 0 : T.gateSec; return T.voteSec + gate + 60 + T.postSec + 2 * T.photoExtraSec; }

  /* 保存されている調整値 → 初期値で埋めた調整値。以前の形の項目（交換の割合・参加受付の秒数など）は捨てる。
     ver のない以前のデータの voteSec（2 段の 2 段目＝30 秒など）は v4 の初期値 180 秒に読み替える。以前の shiftWidth（±1 つ）は上げ・下げの両方に */
  function tuningOf(stored) {
    const src = stored || {}, t = Object.assign(JSON.parse(JSON.stringify(DEFAULT_TUNING)), src);
    if (src.shiftWidth != null) { const w = Math.min(0.5, Math.max(0, Number(src.shiftWidth) || 0)); if (src.shiftUp == null) t.shiftUp = w; if (src.shiftDown == null) t.shiftDown = w; }
    if (src.ver !== 4) t.voteSec = DEFAULT_TUNING.voteSec;
    t.ver = 4;
    LEGACY_TUNING_KEYS.forEach((k) => { delete t[k]; });
    t.cues = cuesOf(src.cues);
    t.incident = incidentTuning(src.incident); // 脱落（落馬・競走除外。2026-11-04）: 裏の設定＝public に入れない
    t.stamp = stampOf(src); // スタンプラリー（2026-11-02）: 無い・まちがい ＝ 使わない
    t.ask = askOf(src); // 入れてほしいドリンク（2026-12-07）: 無い・まちがい ＝ 使わない
    { const hs = horsesOf(src.horses); if (hs) t.horses = hs; else delete t.horses; } // 馬の一覧（2026-10-30）: 無い・まちがい ＝ 初期の一覧（項目なし）
    return t;
  }
  // 調整値の確かめ（管理画面の保存。範囲の外は 400 bad_tuning。以前の画面が送る交換の割合などは黙って捨てる）
  function mergeTuning(cur, b, now) {
    const t = tuningOf(cur);
    b = b || {};
    const num = (k, lo, hi) => { if (b[k] == null || b[k] === '') return; const v = Number(b[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw err(400, 'bad_tuning', k + ' は ' + lo + '〜' + hi + ' です'); t[k] = v; };
    num('payoutRate', 0.3, 1.2); num('volatility', 0.2, 3); num('payoutCap', 0, 1e11); num('payoutCapDay', 0, 1e12); num('bigCap', 0, 1e11); /* ビッグレースの上限（2026-11-11） */
    if (b.shiftWidth != null && b.shiftUp == null && b.shiftDown == null) { const w = Number(b.shiftWidth); if (!Number.isFinite(w) || w < 0 || w > SHIFT_DOWN_MAX) throw err(400, 'bad_tuning', 'shiftWidth は 0〜' + SHIFT_DOWN_MAX + ' です'); t.shiftUp = w; t.shiftDown = w; }
    num('shiftUp', 0, SHIFT_UP_MAX); num('shiftDown', 0, SHIFT_DOWN_MAX);
    num('bandBelow', 0, 0.5); num('bandAbove', 0, 0.5); num('payoutSpread', 0, 0.8); // 配当のぶれ（2026-10-29）
    num('maxBillsPerDevice', 0, 99); if (b.maxBillsPerDevice != null && b.maxBillsPerDevice !== '' && (Number(b.maxBillsPerDevice) === 1 || !Number.isInteger(Number(b.maxBillsPerDevice)))) throw err(400, 'bad_tuning', 'maxBillsPerDevice は 0（使わない）か 2〜99 です'); // 1 台の番号の上限（2026-10-27）
    // 直近の当たり端末を当てない・参加人数が多い店から当たりを出す（2026-10-31）: オン・オフは true / false だけ。数えるレースは 1〜NOREPEAT_MAX の整数
    ['noRepeatWin', 'favorBigStore', 'winCapLine' /* 2026-12-05 5 回目の穴探し（下の lineGateOf）。管理画面には出さない */].forEach((k) => { if (b[k] == null) return; if (typeof b[k] !== 'boolean') throw err(400, 'bad_tuning', k + ' は true か false です'); t[k] = b[k]; });
    num('noRepeatRaces', 1, NOREPEAT_MAX); if (b.noRepeatRaces != null && b.noRepeatRaces !== '' && !Number.isInteger(Number(b.noRepeatRaces))) throw err(400, 'bad_tuning', 'noRepeatRaces は 1〜' + NOREPEAT_MAX + ' の整数です');
    num('voteSec', VOTE_SEC_MIN, VOTE_SEC_MAX); num('resultSec', 0, 3600); num('gateSec', 0, 60); num('postSec', 0, 120); num('photoExtraSec', 0, 60); num('closeLeadSec', 0, 600); num('oddsSims', 100, 10000); num('horizonMin', 1, 120); num('dayStartHour', 0, 12);
    if (b.scenes && typeof b.scenes === 'object') t.scenes = Object.assign({}, t.scenes, b.scenes);
    if (b.horses !== undefined) t.horses = cleanHorses(b.horses); // 馬の一覧（2026-10-30）。null ＝ 初期の一覧に戻す（Firestore の merge で消えるよう null のまま書く）
    if (b.horseLook != null) {
      if (HORSE_LOOKS.indexOf(b.horseLook) < 0) throw err(400, 'bad_tuning', 'horseLook は cute か real です');
      const old = HORSE_LOOKS.indexOf(t.horseLook) >= 0 ? t.horseLook : 'cute';
      if (b.horseLook !== old) { t.horseLookPrev = horseLookFor(t, { openAt: Number(now) || Date.now() }); t.horseLook = b.horseLook; t.horseLookAt = Number(now) || Date.now(); }
    }
    if (b.cues != null) {
      if (typeof b.cues !== 'object' || Array.isArray(b.cues)) throw err(400, 'bad_tuning', 'cues は { fruit: { show, hit }, ... } です');
      const next = cuesOf(t.cues);
      CUE_KEYS.forEach((k) => {
        const c = b.cues[k]; if (c == null) return;
        if (typeof c !== 'object') throw err(400, 'bad_tuning', 'cues.' + k + ' は { show, hit } です');
        ['show', 'hit'].forEach((f) => { if (c[f] == null) return; const v = Number(c[f]); if (!Number.isFinite(v) || v < 0 || v > 100) throw err(400, 'bad_tuning', 'cues.' + k + '.' + f + ' は 0〜100 です'); next[k][f] = Math.round(v); });
      });
      t.cues = next;
    }
    if (b.incident != null) { // 脱落（2026-11-04）: { rate: 0〜100（出す割合 %）, fall: 0〜100（そのうち落馬の割合 %。残りは競走除外） }
      if (typeof b.incident !== 'object' || Array.isArray(b.incident)) throw err(400, 'bad_tuning', 'incident は { rate, fall } です');
      const nx = incidentTuning(t.incident);
      ['rate', 'fall'].forEach((k) => { if (b.incident[k] == null || b.incident[k] === '') return; const v = Number(b.incident[k]); if (!Number.isFinite(v) || v < 0 || v > 100) throw err(400, 'bad_tuning', 'incident.' + k + ' は 0〜100 です'); nx[k] = Math.round(v); });
      t.incident = nx;
    }
    if (b.stamp != null) { // スタンプラリー（2026-11-02）: { on, cost, vote, win, near } の変えたい所だけ
      if (typeof b.stamp !== 'object' || Array.isArray(b.stamp)) throw err(400, 'bad_tuning', 'stamp は { on, cost, vote, win, near } です');
      if (b.stamp.on != null && typeof b.stamp.on !== 'boolean') throw err(400, 'bad_tuning', 'stamp.on は true か false です');
      ['cost', 'vote', 'win', 'near'].forEach((k) => { const v = b.stamp[k]; if (v == null) return; if (!Number.isInteger(Number(v)) || Number(v) < (k === 'cost' ? 1 : 0) || Number(v) > 100) throw err(400, 'bad_tuning', 'stamp.' + k + ' は ' + (k === 'cost' ? 1 : 0) + '〜100 の整数です'); });
      t.stamp = stampOf({ stamp: Object.assign({}, t.stamp, b.stamp) });
    }
    if (b.ask != null) { // 入れてほしいドリンク（2026-12-07）: { on, stores } の変えたい所だけ
      if (typeof b.ask !== 'object' || Array.isArray(b.ask)) throw err(400, 'bad_tuning', 'ask は { on, stores } です');
      if (b.ask.on != null && typeof b.ask.on !== 'boolean') throw err(400, 'bad_tuning', 'ask.on は true か false です');
      if (b.ask.stores != null && (!Array.isArray(b.ask.stores) || b.ask.stores.some((x) => typeof x !== 'string'))) throw err(400, 'bad_tuning', 'ask.stores は店の id の並びです');
      t.ask = askOf({ ask: Object.assign({}, t.ask, b.ask) });
    }
    delete t.shiftOn; // 「倍率が動くか」の印は公開の設定だけのもの（裏の設定には数 shiftUp・shiftDown。2026-11-21）
    t.ver = 4;
    return t;
  }
  /* ---------- スタンプラリー（2026-11-02 オーナー「10 個で 2 票目」。まず Web デモで確かめる仮の形） ----------
     端末 ID ごとにスタンプをためる: 1 票ごとに vote（1）、当たったら win（3）、当たらなくても選んだ 2 頭のどちらかが 1・2 着なら near（1）。
     2 票目（初参加ボーナス・スタンプの 2 票目）も 1 票として数える。テストのレース・テストの票・返金のレースは付かない。
     cost（10）個で、そのレースの 2 票目（初参加ボーナスと同じ ~2 の票に stamp: true）を入れられる。スタッフが番号を空けて 2 票目が消えたら cost を戻す。
     付けるのは発表のとき（進行役のテレビ）。発表の前に付けると、スマホから結果が先に分かってしまうため。
     記録: derbyStamps/<端末 ID> = { earned（付いた合計）, spent（使った合計）, h: { <レース id>: そのレースで付いた数 }（2 回付けない印・新しい STAMP_HIST 件）, use（最後に使った 2 票目）, refund（最後に戻した 2 票目） } */
  const STAMP_HIST = 30;
  function stampOf(t) {
    const s = (t && t.stamp && typeof t.stamp === 'object') ? t.stamp : {}, D = DEFAULT_TUNING.stamp;
    const n = (v, d, lo) => { const x = Number(v); return v != null && v !== '' && Number.isInteger(x) && x >= lo && x <= 100 ? x : d; };
    return { on: s.on === true, cost: n(s.cost, D.cost, 1), vote: n(s.vote, D.vote, 0), win: n(s.win, D.win, 0), near: n(s.near, D.near, 0) };
  }
  /* ---------- 入れてほしいドリンク（2026-12-07 オーナー「入れてほしいドリンクを入れてくれたら追加で競馬の投票ができるように」） ----------
     決めた店（上野）のお客さんが、スマホで「セルフ飲み放題に入れてほしいドリンク」を書いて送ると、もう 1 票（初参加ボーナス・スタンプと同じ ~2 の票に ask: true）。
     1 人 1 回だけ（端末＝uid ごと。LINE でログインしていれば人ごと）。お金は関係ない（書くだけ）。答えは管理画面に一覧。
     設定: 調整の ask = { on, stores: [店の id] }（公開の設定に入る＝スマホが読む）。
     記録: derbyAsk/<端末 ID> = { text（1〜20 文字）, storeId, nick, bill, at, day, use（使った 2 票目の id。まだなら無い） }。答えは 1 回書いたら直せない。
     2 票目は「票」と「use」を同じ書き込みで作る（決まりが両方を確かめる）。スタッフが番号を空けた・レースを取り消したときは use を消す（もう 1 回使える）。 */
  const ASK_MAX = 20;
  function askOf(t) {
    const a = (t && t.ask && typeof t.ask === 'object') ? t.ask : {}, seen = {};
    const stores = (Array.isArray(a.stores) ? a.stores : []).filter((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x) && !seen[x] && (seen[x] = 1)).slice(0, 20);
    return { on: a.on === true, stores };
  }
  const askOn = (t, storeId) => { const A = askOf(t); return A.on && A.stores.indexOf(String(storeId)) >= 0; };
  // 答えの文字: 見えない字・改行を消して 1〜20 文字（ニックネームと同じ消し方。言葉の規制は入れない）
  function cleanAsk(v) { const s = String(v == null ? '' : v).replace(NICK_HIDDEN, '').replace(/\s+/g, ' ').trim(); if (!s || Array.from(s).length > ASK_MAX) throw err(400, 'bad_ask', '1〜' + ASK_MAX + ' 文字で書いてください'); return s; }
  /* いまの様子（スマホの票の組に付ける）: d ＝ 自分の記録（無ければ null）。
     返り値 null（この店は対象でない・もう使った・テスト）か { done: もう答えた（券を持っている）, can: いま 2 票目を入れられる } */
  function askState(tuning, d, v1, race, v2, bonus, t) {
    if (!v1 || !race || !askOn(tuning, v1.storeId) || v1.test || race.test) return null;
    if (d && d.use) return null;
    return { done: !!(d && d.text), can: !v2 && !bonus && secondOk(v1) && votingOpen(race, t) };
  }
  // レースの 1・2 着（馬番）。result: レースの result（combo「3-5」か order）
  function stampResult(result) {
    const R = result || {}, c = R.combo || (R.order ? R.order[0] + '-' + R.order[1] : ''), m = /^(\d+)-(\d+)$/.exec(String(c));
    return m ? { first: Number(m[1]), second: Number(m[2]) } : null;
  }
  // 1 票で付く数と内わけ: { n, vote, win, near }。res: stampResult の形
  function stampGain(v, res, S) {
    S = S || DEFAULT_TUNING.stamp;
    if (!v || v.test || v.first == null || v.second == null || !res) return { n: 0, vote: 0, win: 0, near: 0 };
    const a = Number(v.first), b = Number(v.second), win = a === res.first && b === res.second;
    const near = !win && [a, b].some((h) => h === res.first || h === res.second);
    const o = { vote: S.vote, win: win ? S.win : 0, near: near ? S.near : 0 }; o.n = o.vote + o.win + o.near;
    return o;
  }
  // 1 レースぶんを端末ごとに: { <owner>: 付く数 }（テストのレース・返金・結果なしは空）
  function stampsForRace(race, votes, S) {
    const out = {}, res = race && !race.test && !race.refunded ? stampResult(race.result) : null; if (!res) return out;
    (votes || []).forEach((v) => { if (!v || !v.owner || v.test || isExtra(v)) return; const g = stampGain(v, res, S).n; if (g > 0) out[v.owner] = (out[v.owner] || 0) + g; });
    return out;
  }
  const stampBalance = (d) => Math.max(0, (Number(d && d.earned) || 0) - (Number(d && d.spent) || 0));
  // 付けたあとの記録（同じレースは 2 回付けない＝null）。h は新しい STAMP_HIST 件だけ残す（レース id は時刻の順）
  function stampAward(d, raceId, g) {
    d = d || {}; const h = Object.assign({}, d.h || {}); if (h[raceId] != null || !(g > 0)) return null;
    h[raceId] = g; Object.keys(h).sort().slice(0, Math.max(0, Object.keys(h).length - STAMP_HIST)).forEach((k) => { delete h[k]; });
    return Object.assign({}, d, { earned: (Number(d.earned) || 0) + g, spent: Number(d.spent) || 0, h }); // use・refund（最後に使った・戻した 2 票目の id）はそのまま（2026-11-03）
  }
  const publicTuning = (t) => { const o = {}; PUBLIC_TUNING_KEYS.forEach((k) => { if (t[k] !== undefined) o[k] = t[k]; }); o.shiftOn = shiftOnOf(t); return o; }; // shiftOn: 倍率が締切で動くか（幅の数は入れない。2026-11-21）

  /* ---------- 店舗の設定 ---------- */
  function modeNow(s, t) {
    const m = new Date(t + JST), min = m.getUTCHours() * 60 + m.getUTCMinutes();
    for (const x of Array.isArray(s.modes) ? s.modes : []) {
      const a = hhmm(x.from), b = hhmm(x.to); if (a == null || b == null) continue;
      const am = a % 1440, bm = b % 1440;
      if (am <= bm ? min >= am && min < bm : min >= am || min < bm) return x.mode || 'auto';
    }
    return s.modeDefault || 'auto';
  }
  // テレビ・スマホ・スタッフに配る設定（/api/state の settings）。当たりの幅・上限・払い戻し率・演出の割合は入れない
  const stampTv = (x) => { if (!x || x.on !== true) return null; const n = (v, d) => (Number.isInteger(v) && v >= 0 ? v : d); const c = n(x.cost, 10); return c > 0 ? { cost: c, vote: n(x.vote, 1), win: n(x.win, 3), near: n(x.near, 1) } : null; };
  function settingsFor(tuning, storeSettings, t) {
    const T = tuningOf(tuning), s = storeSettings || {};
    return { voteSec: T.voteSec, testVoteSec: TEST_RACE.voteSec, stake: STAKE, resultSec: s.resultSec != null ? s.resultSec : T.resultSec, gateSec: T.gateSec, postSec: T.postSec, photoExtraSec: T.photoExtraSec, closeLeadSec: T.closeLeadSec,
      scenes: Object.assign({}, T.scenes, s.scenes || {}), sceneSec: Object.assign({ gate: T.gateSec, replay: T.postSec }, s.sceneSec || {}),
      modes: Array.isArray(s.modes) ? s.modes : [], modeDefault: s.modeDefault || 'auto', mode: modeNow(s, t), test: !!s.test, dayStartHour: T.dayStartHour,
      horseLook: T.horseLook || 'cute', horseLookPrev: T.horseLookPrev || 'cute', horseLookAt: Number(T.horseLookAt) || 0, horseLookFrom: (Number(T.horseLookAt) || 0) ? Number(T.horseLookAt) + HORSE_LOOK_GRACE_MS : 0,
      shiftOn: shiftOnOf(T), tvQuality: tvQualityOf(s), tvStrip: tvStripOf(s), tvGame: tvGameOf(s),
      stamp: stampTv(T.stamp) }; // stamp: スタンプラリーがオンなら { cost, vote, win, near }（テレビの待ち時間に説明の枠を出す。2026-11-04）
  }

  /* ---------- レースを作る ---------- */
  function tuneOf(Engine, t) {
    const vol = Math.max(0.2, Math.min(3, Number(t.volatility) || 1)), r3 = (x) => Math.round(x * 1000) / 1000, payoutRate = Math.max(0.3, Math.min(1.2, Number(t.payoutRate) || 0.85)), M = Engine.MODEL2;
    if (!M) return { sigmaMul: r3(Engine.TUNE.sigmaMul * vol), payoutRate }; // 古いエンジン（作り 1）
    return Object.assign({ model: 2, theta: M.theta, sigmaMul: r3(M.sigmaMul * vol), formSigma: Math.round(M.formSigma * vol * 10000) / 10000, payoutRate }, M.lead ? { lead: M.lead, typeBias: M.typeBias } : {}, M.top2 ? { top2: M.top2 } : {}); // top2: 上の 2 頭の逃げすぎ止め（2026-11-12） // 走りの作り 2・先頭の逃げすぎ止め（2026-11-08）（2026-11-04 入れ替わりを減らしてリアルに。js/engine.js の createRun）
  }
  const engineRace = (r) => Object.assign({ dist: r.dist, weather: r.weather, surface: r.surface, horses: r.horses, tune: r.tune, odds: r.odds, exacta: r.exacta }, (r.incident || (r.result && r.result.incident)) ? { incident: r.incident || r.result.incident } : {}); // incident: 脱落（2026-11-04）
  function raceBase(Engine, Outcome, salt, id, tuning, recent) {
    const pool = horsePool(tuning), src = Array.isArray(recent) ? freshPick(pool || Engine.POOL, recent, Engine.rng(keyedOf(Outcome)(salt, id, 'fresh'))) : pool; // まんべんなく出走（2026-10-31）
    const base = Engine.makeRace(Engine.rng(keyedOf(Outcome)(salt, id, 'horses')), src); // 馬は管理画面の一覧（無ければ Engine.POOL。2026-10-30）
    return Object.assign(base, { tune: tuneOf(Engine, tuning) });
  }
  /* 倍率（重い。テレビは Worker で計算してよい＝v2/client.js の oddsWorker も同じ形を返す）: { tansho（参考の単勝）, winProb, tenkai, exacta（2 連単 30 通り）, exactaProb } */
  function oddsFor(Engine, Outcome, salt, id, base, sims) { const o = Engine.calcOdds(base, Engine.rng(keyedOf(Outcome)(salt, id, 'odds')), sims || 1500); return { tansho: o.tansho, winProb: o.winProb, tenkai: o.tenkai, exacta: o.exacta, exactaProb: o.exactaProb }; }
  /* entry: { id, at, payout, scope, storeId, ruleId, test? }。opt: { odds?, sims?, voteSec? }。返り値 { race（公開してよい部分）, secret（目標額など。マスターと決める係だけ） } */
  function buildRace(Engine, Outcome, entry, tuning, salt, t, opt) {
    opt = opt || {};
    const T = tuningOf(tuning);
    const base = raceBase(Engine, Outcome, salt, entry.id, T, opt.recent); // opt.recent: まんべんなく出走（倍率を先に計算したときと同じものを渡す）
    const odds = opt.odds && opt.odds.exacta ? opt.odds : oddsFor(Engine, Outcome, salt, entry.id, base, opt.sims || T.oddsSims);
    const vs = secOf(opt.voteSec) != null ? secOf(opt.voteSec) : T.voteSec, gateSec = T.scenes && T.scenes.gate === false ? 0 : T.gateSec;
    const closeAt = entry.at - T.closeLeadSec * 1000;
    const race = {
      id: entry.id, storeId: entry.storeId || null, storeIds: storeIdsOf(entry.storeIds), at: entry.at, openAt: closeAt - vs * 1000, voteSec: vs, closeAt, runAt: entry.at + gateSec * 1000, revealAt: 0, endAt: 0, /* storeIds: 投票できる店（null ＝ 全店。2026-10-26） */
      gateSec, postSec: T.postSec, resultSec: T.resultSec, status: 'upcoming', createdAt: t,
      dist: base.dist, weather: base.weather, surface: base.surface, horses: base.horses, tune: publicTune(base.tune), /* 払い戻し率は書かない（倍率はここまでに base で計算済み。2026-11-21） */
      odds: odds.tansho, exacta: odds.exacta, tenkai: odds.tenkai, participants: { total: 0, byStore: {}, combos: {} }, refunded: false, day: bizDate(entry.at, T.dayStartHour),
    };
    if (entry.big) { race.big = true; race.bigName = entry.bigName != null ? String(entry.bigName) : bigNameOf(opt.bigNames, entry.id); race.horses = race.horses.map((h) => Object.assign({}, h, { special: true })); } // ビッグレース（2026-11-11）: 名前は entry.bigName か opt.bigNames（時刻表の日付ごとの名前）。馬は全部 special
    if (entry.test) race.test = true; // テストレース（スタッフの「この店だけテストレース」）: 当たりは払わない・集計に入れない
    race.revealAt = race.runAt + 60000 + race.postSec * 1000;
    race.endAt = race.revealAt + race.resultSec * 1000;
    const secret = { payoutTarget: entry.payout || 0, scope: entry.scope === 'store' ? 'store' : 'all', ruleId: entry.ruleId || null, winProb: odds.winProb, comboProb: odds.exactaProb };
    return { race, secret };
  }

  /* ---------- 誰に見せるか ---------- */
  const visibleTo = (race, store) => !race.storeId || race.storeId === store;
  /* その店が投票できるレースか（2026-10-26「このレースはこの店だけ」）: 見えていて、storeIds が無い（全店）か その店が入っている。
     見えるが投票できないレース（canVote が false）はテレビで「見るだけ」（stateFor の watch）。スマホは次に投票できるレースを出す */
  const canVote = (race, store) => visibleTo(race, store) && (!Array.isArray(race.storeIds) || !race.storeIds.length || race.storeIds.includes(store));
  // 投票できない店からの投票・番号を空ける → 409 not_my_store「このレースは 渋谷・上野 だけの開催です」（模擬クラウドと Firestore 版で同じ文）。storeName: 店の id → 名前
  function notMyStore(race, storeName) { const ids = storeIdsOf(race && race.storeIds) || []; return err(409, 'not_my_store', 'このレースは ' + ids.map((s) => (storeName ? storeName(s) : s) || s).join('・') + ' だけの開催です', { raceId: race && race.id, storeIds: ids }); }
  // いまのレース: その店が投票できる、締切前の upcoming のうち一番早いもの（投票の前で待っているときも。見るだけのレースは入らない）
  function currentRaceFor(races, store, t) { return races.filter((r) => canVote(r, store)).sort((a, b) => a.at - b.at).find((r) => r.status === 'upcoming' && r.closeAt > t) || null; }
  // いま投票できるレース（いまのレースが投票の時間に入っていれば）
  function openRaceFor(races, store, t) { const r = currentRaceFor(races, store, t); return r && t >= voteWindow(r).openAt ? r : null; }
  /* 2 連単の人気の上位（テレビの「人気の組み合わせ上位 6」・レース中の右側）: 実際の票が多い順。票が 0・同じ数のときは倍率の低い順で補う。
     odds は使う倍率（締切前は race.exacta、レース中は result.finalExacta）。返り値 [{ combo, first, second, odds, votes }]（テレビには順番と倍率だけ出す） */
  function popularCombos(race, n, odds) {
    if (!race) return [];
    const ex = odds || (race.result && race.result.finalExacta) || race.exacta || {}, cnt = (race.participants && race.participants.combos) || {};
    return Object.keys(ex).map((k) => { const m = /^(\d+)-(\d+)$/.exec(k); return { combo: k, first: Number(m[1]), second: Number(m[2]), odds: Number(ex[k]), votes: Number(cnt[k]) || 0 }; })
      .sort((a, b) => b.votes - a.votes || a.odds - b.odds || (a.combo < b.combo ? -1 : 1)).slice(0, n || 6);
  }
  /* r: レース。o: { role, store, storeSettings, openId, result（TV・done 後）, winners, secret（管理） } */
  function publicRace(r, o) {
    if (!r) return null;
    o = o || {};
    const revealed = r.status === 'done';
    let status = r.status;
    if (status === 'closing') status = 'closed';
    if (status === 'upcoming' && o.openId === r.id) status = 'open';
    const ss = o.storeSettings || {};
    const rs = ss.resultSec != null && ss.resultSec !== '' ? Number(ss.resultSec) : NaN;
    const vw = voteWindow(r);
    const out = {
      id: r.id, storeId: r.storeId || null, storeIds: storeIdsOf(r.storeIds), at: r.at, openAt: vw.openAt, voteSec: vw.voteSec, closeAt: r.closeAt, runAt: r.runAt, revealAt: r.revealAt, endAt: r.revealAt && Number.isFinite(rs) && rs >= 0 ? r.revealAt + rs * 1000 : r.endAt, status,
      dist: r.dist, weather: r.weather, surface: r.surface, horses: r.horses, tune: publicTune(r.tune), odds: r.odds, exacta: r.exacta || null, tenkai: r.tenkai,
      participants: Object.assign({ total: 0, byStore: {}, combos: {} }, r.participants || {}), result: null, winners: null, refunded: !!r.refunded, refundedAt: r.refundedAt || null,
    };
    /* 組み合わせごとの票の数（2026-12-05 セキュリティ・2026-11-21 の「見せない」）: 管理のほかは順番の印だけ（comboRanks。並べ方は同じ＝テレビの人気の上位は同じ）。
       管理は数（模擬クラウドはレースに数がある。Firestore 版は決める係だけの所 derbyRaceSecrets の decision.combos があればそれ） */
    if (o.role === 'admin') { const dc = o.secret && o.secret.decision && o.secret.decision.combos; if (dc && typeof dc === 'object') out.participants.combos = dc; }
    else out.participants = publicParticipants(out.participants);
    if (r.test) out.test = true;
    if (r.big) { out.big = true; out.bigName = typeof r.bigName === 'string' ? r.bigName : ''; } // ビッグレース（2026-11-11）。ビッグでないレースには付けない
    const result = r.result || o.result || null, priv = o.role === 'tv' || o.role === 'admin';
    if (result && (revealed || priv)) {
      out.result = o.role === 'admin' ? withoutCues(result) : publicResult(result); out.photo = !!r.photo; out.photo2 = !!r.photo2; // 「自然にその順になったか」（natural）は管理だけ（2026-11-21）
      if (o.role === 'admin' && out.result.natural === undefined && o.secret && o.secret.decision && typeof o.secret.decision.natural === 'boolean') out.result = Object.assign({}, out.result, { natural: o.secret.decision.natural }); // Firestore 版: natural は derbyRaceSecrets の decision にだけある
    }
    // 2 連単の人気の上位 6（テレビの右の列・投票中の「人気の組み合わせ上位 6」。V4_RACE_NOTES.md 5 章の形 { first, second, odds }。倍率は見せてよい結果があれば確定倍率）
    out.exactaTop = popularCombos(out, 6, out.result && out.result.finalExacta).map((x) => ({ first: x.first, second: x.second, odds: x.odds, combo: x.combo }));
    if (priv) { const cues = r.cues || (r.result && r.result.cues) || (o.result && o.result.cues) || (o.secret && o.secret.decision && o.secret.decision.cues) || null; if (cues) out.cues = cues; }
    // テストのレース・テストの店の当たりは、その店（と管理）にだけ見せる
    if (revealed || o.role === 'admin') out.winners = (r.winners || o.winners || []).filter((w) => !w.test || o.role === 'admin' || !o.store || w.storeId === o.store);
    // 受け取りがまだの人（2026-11-17。unpaidByStore）: 発表後・その店の分だけ（スマホには出さない）。取り消し・テストのレースは無し
    if (revealed && o.store && o.role !== 'phone' && !r.refunded && !r.test && r.unpaid && typeof r.unpaid === 'object') out.unpaid = (Array.isArray(r.unpaid[o.store]) ? r.unpaid[o.store] : []).map((x) => ({ bill: String(x.bill), nick: x.nick == null ? '' : String(x.nick) }));
    if (o.role === 'admin' && o.secret) { out.payoutTarget = o.secret.payoutTarget; out.scope = o.secret.scope; out.decision = o.secret.decision || null; out.winProb = o.secret.winProb; out.comboProb = o.secret.comboProb; }
    return out;
  }
  /* 今の状態（GET /api/state と同じ形）。
     open: いま投票できるレース | null。next: open 以外で一番早い締切前のレース（open がなければ「投票の始まりを待っている」レース。待ち画面の「次のレースは 21:00、投票は 20:57 から」）。
     current: open || next。live: 締切後〜発表前。last: 一番新しい発表済み。upcoming: この先 5 レースの時刻（作る前の時刻表の分も。openAt つき）。
     2026-10-26「このレースはこの店だけ」: open・next・current はその店が投票できるレースだけ。watch: この店は投票できないが見えるレースで、投票が始まっている（openAt〜closeAt）もの（テレビの「見るだけ」。QR の所に「このレースは ○○店のみ投票」）| null。
     upcoming の 1 件は { id, at, time（25 時表記）, storeId, storeIds（null ＝ 全店）, canVote（この店が投票できるか）, openAt }。スマホ（role phone）は投票できる分だけ、テレビ・スタッフ・管理は見える分ぜんぶ。
     time の文字はどれも fmtBizTime（営業日の時刻。深夜は 25:00）
     2026-10-27「本日の出走時間」: p.rules（公開の時刻表の決まり）を渡すと today ＝ todayRaces(...)（この営業日のこの店が投票できるレースの時刻。済み・次の印つき）を足す。渡さなければ today は付かない */
  /* 本日の出走時間（2026-10-27 オーナー「本日の出走時間を店ごとにテレビとスマホへ」。テレビの待ち時間・結果、スマホの待ち・投票済み・結果の「本日のレース 13:00 ✓ 16:00 ✓ 19:00 ◀次 22:00 25:00」）
     rules: 時刻表の決まり（公開の publicRules でも管理の決まりでもよい）。store: この店。nowMs: いま。tuning: dayStartHour（営業日の区切り）を見る。
     営業日 ＝ bizDate(nowMs, dayStartHour)。その日の決まりを expandDate で広げ（日付 > 祝日 > 曜日 > 毎日 は expandDate のまま）、
     区切り h 時〜翌日 h 時の間に走り出すもの（25:00 の決まりは同じ営業日。深夜 1:30 に見れば「きょう」は前の日の営業日で、25:00 は済み）。
     古い形の決まりで 00:00〜04:59 の時刻（次のカレンダーの日の深夜）も同じ営業日に入れる（翌日の決まりも広げて、営業日の中の分だけ取る）。
     この店が投票できるものだけ（storeIds が無い＝全店、またはこの店が入っている。以前の形の storeId はその店だけ）。テストレース・手で作ったレースは時刻表に無いので入らない。
     返り値（発走の早い順）: [{ id, at, time（25 時表記）, storeIds（null ＝ 全店）, done（at <= now）, next（まだ来ていない最初の 1 つ） }]。時刻表が空ならば [] */
  function todayRaces(rules, store, nowMs, tuning) {
    const T = tuningOf(tuning), H = T.dayStartHour, t = Number(nowMs);
    if (!Number.isFinite(t)) return [];
    const ds = bizDate(t, H), from = dayStart(ds) + H * 3600000, to = from + DAY, seen = {}, out = [];
    [].concat(expandDate(ds, rules || []), expandDate(dateStr(dayStart(ds) + DAY), rules || [])).forEach((e) => {
      if (e.at < from || e.at >= to) return;
      if (e.storeId && e.storeId !== store) return;
      if (Array.isArray(e.storeIds) && e.storeIds.length && !e.storeIds.includes(store)) return;
      const k = (e.storeId || '') + '|' + e.at; if (seen[k]) return; seen[k] = 1;
      out.push({ id: e.id, at: e.at, time: fmtBizTime(e.at, H), storeIds: storeIdsOf(e.storeIds), done: e.at <= t, next: false });
    });
    out.sort((a, b) => a.at - b.at);
    const nx = out.find((e) => !e.done); if (nx) nx.next = true;
    return out;
  }
  /* 進行役のテレビが止まっている（2026-10-28 の事故: 進行役のテレビが止まり、その日のレースが 1 つも作られなかった）。スタッフの画面・管理画面の赤い知らせ。
     p = { t: いま, lock: derbyLock/decider の中身（until・at・lastTickAt）| null, schedule: [{ id, at, openAt? }]（この営業日の時刻表のレース）, raceIds: [作ってあるレースの id], tuning }
     止まっている ＝ ①鍵の期限（until）が 2 分より前に切れている（営業の時間＝最初のレースの投票の 10 分前〜最後のレースの発走のあいだ）
                    ②時刻表のレースの投票の始まり（openAt）を 60 秒すぎても、そのレースがまだ無い（締切の前のあいだ）
     返り値: null | { reason: 'lease' | 'missing', since（止まったころの時刻）, min（何分前から。1 以上）, raceId } */
  const DECIDER_STALE_MS = 120000, DECIDER_MISS_MS = 60000;
  function deciderStall(p) {
    p = p || {}; const t = Number(p.t), T = tuningOf(p.tuning), lead = (T.closeLeadSec + T.voteSec) * 1000;
    if (!Number.isFinite(t)) return null;
    const sched = (p.schedule || []).filter((e) => e && Number.isFinite(Number(e.at))).map((e) => ({ id: e.id, at: Number(e.at), openAt: e.openAt != null ? Number(e.openAt) : Number(e.at) - lead, closeAt: Number(e.at) - T.closeLeadSec * 1000 })).sort((a, b) => a.at - b.at);
    if (!sched.length) return null;
    const have = new Set(p.raceIds || []);
    let out = null;
    const miss = sched.find((e) => !have.has(e.id) && t > e.openAt + DECIDER_MISS_MS && t < e.closeAt);
    if (miss) out = { reason: 'missing', since: miss.openAt, raceId: miss.id };
    const l = p.lock, until = l ? Number(l.until) || 0 : 0;
    const active = t >= sched[0].openAt - 10 * 60000 && t < sched[sched.length - 1].at;
    if (until && active && t - until > DECIDER_STALE_MS) {
      const since = Number(l.lastTickAt) || Number(l.at) || until - 60000;
      if (!out || since < out.since) out = { reason: 'lease', since, raceId: out ? out.raceId : null };
    }
    if (out) out.min = Math.max(1, Math.floor((t - out.since) / 60000));
    return out;
  }
  const deciderStallText = (s) => (s ? '進行役のテレビが止まっています（' + s.min + '分前から）。テレビの電源と DERBY の画面を確認してください' : '');
  function stateFor(p) {
    const t = p.t, store = p.store, st = p.stores.find((s) => s.id === store);
    if (!st) throw err(404, 'no_store', '店舗が見つかりません');
    const T = tuningOf(p.tuning), H = T.dayStartHour;
    const list = p.races.filter((r) => visibleTo(r, store)).sort((a, b) => a.at - b.at), cur = currentRaceFor(list, store, t), open = cur && t >= voteWindow(cur).openAt ? cur : null;
    const live = list.filter((r) => (r.status === 'closing' || r.status === 'closed' || r.status === 'decided') && t < r.revealAt).pop() || null;
    const last = list.filter((r) => r.status === 'done').pop() || null;
    const next = list.find((r) => canVote(r, store) && r.status === 'upcoming' && r.closeAt > t && (!open || r.id !== open.id)) || null;
    // 見るだけのレース: この店は投票できないが、投票が始まっていて締切前（他店の投票中）。テレビはこれを映す
    const watch = list.find((r) => !canVote(r, store) && r.status === 'upcoming' && t >= voteWindow(r).openAt && t < r.closeAt) || null;
    let up0 = p.upcoming || list.filter((r) => r.status === 'upcoming').map((r) => ({ id: r.id, at: r.at, storeId: r.storeId || null, storeIds: storeIdsOf(r.storeIds), openAt: voteWindow(r).openAt }));
    /* 2026-10-27: 時刻表（p.rules）を渡されたら、まだ作られていないレース（進行役のテレビは 15 分先までしか作らない）も予定に足す。
       これが無いと、スマホ・スタッフが「本日のレースは終わりました」と出し、下の「本日のレース」の帯（22:00 次）と食い違っていた */
    if (p.rules && !p.upcoming) {
      const have = new Set(up0.map((e) => e.id));
      scheduleAround(t, p.rules).forEach((e) => { if (e.at > t && !have.has(e.id)) up0.push({ id: e.id, at: e.at, storeId: e.storeId || null, storeIds: storeIdsOf(e.storeIds) }); });
      up0 = up0.sort((a, b) => a.at - b.at);
    }
    const upcoming = up0.filter((e) => e.at > t && (!e.storeId || e.storeId === store))
      .map((e) => Object.assign({}, e, { time: fmtBizTime(e.at, H), storeIds: storeIdsOf(e.storeIds), canVote: canVote({ storeId: e.storeId || null, storeIds: e.storeIds }, store), openAt: e.openAt != null ? e.openAt : e.at - T.closeLeadSec * 1000 - T.voteSec * 1000 }))
      .filter((e) => p.role !== 'phone' || e.canVote).slice(0, 5);
    const ss = st.settings || {}, res = p.results || {};
    const pr = (r) => { const o = publicRace(r, { role: p.role, store, storeSettings: ss, openId: open && open.id, result: r && res[r.id] }); if (o) o.horseLook = horseLookFor(p.tuning, r); return o; };
    const out = {
      now: t, day: bizDay(t, H), store: { id: st.id, name: st.name, nextSeq: st.nextSeq || 0, reloadSeq: st.reloadSeq || 0 },
      stores: p.stores.map((s) => ({ id: s.id, name: s.name })), settings: settingsFor(p.tuning, ss, t),
      open: pr(open), next: pr(next), live: pr(live), last: pr(last), watch: pr(watch), upcoming,
    };
    out.current = out.open || out.next;
    if (p.rules) out.today = todayRaces(p.rules, store, t, p.tuning); // 本日の出走時間（2026-10-27）。公開の時刻表を渡した呼び方だけ
    if (p.rules) { const bg = nextBigRace(p.rules, p.bigNames, t, p.tuning, store, p.role === 'phone'); if (bg) out.big = bg; } // 次のビッグレース（2026-11-11 オーナー「平日もテレビとスマホに次のビッグレース」）。p.bigNames: 時刻表の日付ごとの名前
    return out;
  }

  /* ---------- 票（v4） ----------
     1 票 ＝ レース × 店 × 会計番号（2 桁）。id は voteId（レース id ~ 店 ~ 会計番号）。
     持ち主: 最初に投票したスマホ。模擬クラウドは秘密のキー（key。スマホがそのレースの間だけ覚える）、Firestore 版は匿名ログインの uid（owner）。 */
  const BILL_RE = /^(0[1-9]|[1-9][0-9])$/;
  function cleanBill(v) {
    const s = String(v == null ? '' : v).trim();
    if (!/^\d{1,2}$/.test(s) || Number(s) < 1 || Number(s) > 99) throw err(400, 'bad_bill', '会計番号は 2 けた（01〜99）で入れてください');
    return s.padStart(2, '0');
  }
  /* 2026-11-21（H10）: 見えない字・向きを変える印・制御文字を取りのぞく（取りのぞいて空なら通さない） */
  const NICK_HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8]/g;
  // 2026-11-21 深夜（L6）: 結合文字（濁点・囲みの印など）と空白だけの名前は断る（スマホの整え方と同じ。見えない制御文字は上で取りのぞくので、それだけの名前は空になって断る）
  const NICK_VISIBLE = (() => { try { return new RegExp('[^\\s\\p{M}\\u200d]', 'u'); } catch (e) { return /[^\s\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\u3099\u309a\ufe20-\ufe2f\u200d]/; } })();
  function cleanNick(v) { const nick = String(v == null ? '' : v).replace(NICK_HIDDEN, '').trim(); if (!nick || Array.from(nick).length > 8 || !NICK_VISIBLE.test(nick)) throw err(400, 'bad_nick', 'ニックネームは 1〜8 文字です'); return nick; }
  function cleanPair(b, n) {
    n = n || 6; const num = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim())) ? Number(v) : NaN), a = num(b.first), c = num(b.second);
    if (!Number.isInteger(a) || !Number.isInteger(c) || a < 0 || c < 0 || a >= n || c >= n) throw err(400, 'bad_pick', '1 着と 2 着の馬をえらんでください');
    if (a === c) throw err(400, 'bad_pick', '1 着と 2 着は別の馬にしてください');
    return { first: a, second: c };
  }
  function cleanVote(b, n) { b = b || {}; return Object.assign({ bill: cleanBill(b.bill), nick: cleanNick(b.nick) }, cleanPair(b, n)); }
  /* 票の id: レース~店~会計番号。初参加ボーナスの 2 票目（2026-10-24）は後ろに ~2（n = 2） */
  const voteId = (raceId, store, bill, n) => String(raceId) + '~' + String(store) + '~' + String(bill) + (Number(n) === 2 ? '~2' : '');
  function parseVoteId(vid) { const m = /^(.+)~([a-z0-9_-]{1,32})~(\d{2})(~2|~b[1-4])?$/.exec(String(vid || '')); return m ? Object.assign({ raceId: m[1], storeId: m[2], bill: m[3], n: m[4] === '~2' ? 2 : 1 }, m[4] && m[4] !== '~2' ? { k: Number(m[4].slice(2)) } : {}) : null; }
  const baseVid = (vid) => String(vid || '').replace(/~(2|b[1-4])$/, ''); // 2 票目・追加の券の id → 1 票目の id
  /* ---------- BPT（ボートレースポイント）と追加の券（2026-11-18 オーナー決定。ref/boat/投票ルール_2026-11-18.md） ----------
     無料の 100pt の券（1 票目）1 枚＋BPT 100 ごとに追加の券 1 枚、合わせて 1 レース最大 5 枚（TICKETS_MAX）。追加の券は同じ組み合わせに重ねてもよい。
     追加の券は 1 枚 ＝ 1 つの票（derbyVotes/<1 票目の id>~b1〜~b4。bpt: true・k: 何枚目か）。だから結果の決め方・上限・払う額・当たりの一覧は、
     今までの「票 1 つ ＝ 100pt の券 1 枚」の計算のまま、券の枚数どおりに数える（当選額は券ごとに 100pt × 倍率 を 100pt 単位に切り上げ × 枚数）。
     1 票目に xn（追加の券の枚数 0〜4）を持たせる（置き場の決まりで 1 枚ずつ・最大 4 枚に止める。スマホは xn が 0 なら追加の券を読まない）。
     2 票目（初参加ボーナス・スタンプ）には付けない（未決のため。足せない形）。テストのレース・テストの店では使えない。
     BPT の置き場: derbyBpt/<端末 ID> ＝ { earned（もらった合計）, spent（使った合計）, use（最後に使った券の id）, refund（最後に戻した券の id） }。残り ＝ earned − spent。
     増やすのは決める係だけ（ボートの結果。v2/boat-core.js）。お客さんのスマホは「使う」（spent を BPT_PER_TICKET 増やす＋同じ書き込みで券を作る）だけ。持てるのは 3,000 まで（BPT_MAX。2026-11-20）・毎週月曜の朝 5 時にリセット。
     戻す: 取り消したレース（決める係が spent を減らし、券に bptBack: true）・スタッフが番号を空けたとき（券ごとに spent を減らす）。
     スタンプは追加の券には付かない（stampsForRace。BPT でスタンプを買えないように）。参加人数（countVotes の total）にも数えない（人気の combos には数える） */
  const BPT_PER_TICKET = 100, TICKETS_MAX = 5, EXTRA_MAX = TICKETS_MAX - 1;
  const extraVid = (vid1, k) => String(vid1) + '~b' + Number(k);
  const isExtra = (v) => !!v && (v.bpt === true || /~b[1-4]$/.test(String(v.vid || '')));
  /* 毎週月曜の朝 5 時（日本時間）に BPT をリセット（2026-11-18 オーナー決定）: 置き場に週の番号 wk（bptWeek）を持ち、いまの週と違えば残りは 0。
     wk の無い書類は使えない（残り 0。2026-11-20: 印が無いと永久にリセットされないため。BPT を増やす所＝v2/boat-core.js の creditDoc は必ず wk を書く）。
     t を渡さなければ週は見ない。BPT_WEEK0 ＝ 1970-01-05（月）05:00 日本時間（決まりの下書きも同じ数） */
  const BPT_WEEK0 = 331200000, BPT_WEEK_MS = 7 * 86400000;
  const bptWeek = (t) => Math.floor((Number(t) - BPT_WEEK0) / BPT_WEEK_MS);
  /* 持てる BPT の上限（2026-11-20 夜 オーナー決定「3,000 を絶対に超えて貯められない」。「持ち上限なし」を改めた）: 残り ＝ もらった合計 − 使った合計 は BPT_MAX まで。
     増やす所（ボートの当たり・返還・取り消しの戻し＝v2/boat-core.js の creditPlan、競馬の追加の券の戻し＝下の bptBackSpent）が書くときに止め、置き場の決まり（bptCapOk）も断る。
     ここ（残りの計算）でも BPT_MAX で止める（二重の守り） */
  const BPT_MAX = 3000;
  const bptBalance = (d, t) => (d && t != null && (d.wk == null || Number(d.wk) !== bptWeek(t)) ? 0 : Math.min(BPT_MAX, Math.max(0, (Number(d && d.earned) || 0) - (Number(d && d.spent) || 0))));
  /* 競馬の追加の券 n 枚ぶんの BPT を戻したあとの「使った合計」（spent）: 0 より下げない・残りが BPT_MAX を超えるところまでは戻さない
     （使ってから戻すまでの間にボートの当たりで 3,000 まで増えていたとき。ふつうは起きない＝ボートの発表は競馬の投票の時間と重ならない） */
  /* 2026-11-21: raceAt・t（どちらもあるとき）: レースの週・BPT の書類の週がいまの週と違えば戻さない（先週の競馬レースを今週取り消しても、今週使った BPT は戻さない） */
  const bptBackSpent = (d, n, raceAt, t) => {
    if (raceAt != null && t != null && (bptWeek(raceAt) !== bptWeek(t) || d == null || d.wk == null || Number(d.wk) !== bptWeek(t))) return Number(d && d.spent) || 0;
    return Math.max(0, (Number(d && d.spent) || 0) - Math.max(0, Number(n) || 0) * BPT_PER_TICKET, (Number(d && d.earned) || 0) - BPT_MAX);
  };
  /* 戻した額を券ごとに分ける（2026-11-21 J6）: got ＝ 実際に戻った合計 → 券 1 枚ずつ 100 まで（前から順に）。[券 1 枚目の額, …] */
  const bptBackSplit = (got, n) => { const out = []; let left = Math.max(0, Number(got) || 0); for (let i = 0; i < n; i++) { const g = Math.min(BPT_PER_TICKET, left); out.push(g); left -= g; } return out; };
  const extraCount = (v1) => Math.max(0, Math.min(EXTRA_MAX, Math.floor(Number(v1 && v1.xn) || 0)));
  /* いま追加の券を入れられる枚数（0 ＝ 出さない）。v1: 自分の 1 票目、race: レース、bal: BPT の残り（null ＝ 読めない）、t: いま */
  /* 2026-11-18 オーナー決定: 2 票目（初参加ボーナス・スタンプ）にも BPT の券を足せる。ただし 1 レースで 1 票目・2 票目・追加の券を合わせて最大 TICKETS_MAX（5）枚。
     追加の券はどれも 1 票目の xn で数える（~b1〜）。2 票目があれば追加は 3 枚まで。追加の券が 4 枚あれば 2 票目は入れられない（secondOk）。has2: 2 票目がある */
  const ticketsOf = (v1, has2) => 1 + (has2 ? 1 : 0) + extraCount(v1);
  const secondOk = (v1) => ticketsOf(v1, false) < TICKETS_MAX;
  function extraLeft(v1, race, bal, t, has2) {
    if (!v1 || v1.test || !race || race.test || !votingOpen(race, t) || !(bal >= BPT_PER_TICKET)) return 0;
    return Math.max(0, Math.min(TICKETS_MAX - ticketsOf(v1, has2), Math.floor(bal / BPT_PER_TICKET)));
  }
  /* 取り消したレースで戻す BPT: { <持ち主>: { n: 券の数, vids: [券の id] } }（テストの券・もう戻した券 bptBack は入れない） */
  function bptBackPlan(votes) {
    const by = {};
    (votes || []).forEach((v) => { if (!isExtra(v) || v.test || v.bptBack === true) return; const o = ownerOf(v); if (!o) return; const x = (by[o] = by[o] || { n: 0, vids: [] }); x.n++; x.vids.push(v.vid); });
    return by;
  }
  const comboOf = (v) => (v && v.first != null && v.second != null ? v.first + '-' + v.second : null);
  /* 投票した組み合わせの数（参加人数と人気）: { total, byStore, combos, bonus }。
     total・byStore は人数（初参加ボーナスの 2 票目・追加の券は数えない）、combos は券の数（2 票目・追加の券も 1 枚）、bonus は 2 票目の数、extra は追加の券の数（2026-11-18。無ければ付けない） */
  function countVotes(votes) {
    const p = { total: 0, byStore: {}, combos: {}, bonus: 0 };
    (votes || []).forEach((v) => { if (!v || v.first == null) return; const k = comboOf(v); p.combos[k] = (p.combos[k] || 0) + 1; if (isExtra(v)) { p.extra = (p.extra || 0) + 1; return; } if (v.n === 2) { p.bonus++; return; } p.total++; p.byStore[v.storeId] = (p.byStore[v.storeId] || 0) + 1; });
    return p;
  }
  /* ---------- 端末 ID と 初参加ボーナス（2026-10-24 オーナー決定。仕様書_v4_大改修.md の最後） ----------
     端末 ID: Firestore 版は匿名ログインの uid、模擬クラウドはスマホが覚える番号（client.js の deviceId）。
     端末のリスト（derbyDevices/<端末 ID>）: { firstAt, firstRaceId, firstStore, lastAt, lastRaceId, lastStore, races }。本物のレースの 1 票目を作ったときだけ書く（テストレース・テストの店の票は数えない）。
     ボーナス: その端末で初めて投票するレース（端末のリストが無い・firstRaceId がこのレース）で、その日・その店・その会計番号でまだ使っていなければ 2 票目を入れられる。
     使った印（derbyBonus/<営業日>~<店>~<会計番号>）は 2 票目と一緒に作る（消さない）。テストの票は印を見ない・作らない（テストで本物の印を使い切らない）。 */
  const bonusKey = (day, store, bill) => String(day) + '~' + String(store) + '~' + String(bill);
  /* 同じ端末のボーナスは 1 日 1 回まで（2026-10-27）: derbyBonusDev/<営業日>~<端末 ID>（Firestore 版は uid）。2 票目・derbyBonus と同じ書き込みで作る（消さない）。模擬クラウドは db.bonusDev */
  const bonusDevKey = (day, dev) => String(day) + '~' + String(dev);
  // dev: 端末のリストの 1 件（無ければ null）、marked: その日・店・番号の印があるか、test: 1 票目がテスト
  const bonusDeviceOk = (dev, raceId) => !dev || !dev.firstRaceId || dev.firstRaceId === raceId;
  const bonusOk = (dev, raceId, marked, test) => bonusDeviceOk(dev, raceId) && (!!test || !marked);
  // 1 票目を作ったときの端末のリストの書き方: null（書かない）| { create: {...} } | { update: {...} }
  function devicePlan(dev, raceId, store, t) {
    if (!dev) return { create: { firstAt: t, firstRaceId: raceId, firstStore: store, lastAt: t, lastRaceId: raceId, lastStore: store, races: 1 } };
    if (dev.lastRaceId === raceId) return null;
    return { update: { lastAt: t, lastRaceId: raceId, lastStore: store, races: (Number(dev.races) || 0) + 1 } };
  }
  // QR の文字列（derby:pay:<pid>）・id
  function parseCode(code) { const raw = String(code || '').trim(), m = /^derby:(auth|pay):(.+)$/.exec(raw); if (m && m[1] !== 'pay') throw err(400, 'wrong_code', 'これは受け取りの QR ではありません'); return { id: m ? m[2] : raw }; }
  /* 持ち主に見せる票（スマホ）。race: レース（公開部分でよい）、payout: その票の当たり（なければ null）。
     result は発表のあと（done）だけ: { combo（レースの 1 着-2 着）, first, second, odds（確定倍率）, win, amount（当選額。テストでも計算した額）, test（テストなので受け取りなし）, payout } */
  function voteView(v, race, payout) {
    if (!v) return null;
    const out = { vid: v.vid, raceId: v.raceId, storeId: v.storeId, bill: v.bill, nick: v.nick, first: v.first, second: v.second, combo: comboOf(v), votedAt: v.votedAt || null, updatedAt: v.updatedAt || null, test: !!v.test, n: v.n === 2 ? 2 : 1, stamp: v.stamp === true, ask: v.ask === true, result: null }; // stamp: スタンプで入れた 2 票目（2026-11-02）・ask: 入れてほしいドリンクの 2 票目（2026-12-07）
    if (isExtra(v)) { out.bpt = true; out.k = Number(v.k) || (parseVoteId(v.vid) || {}).k || 0; if (v.bptBack === true) { out.bptBack = true; out.bptBackGot = v.bptBackGot != null ? Math.max(0, Math.min(BPT_PER_TICKET, Number(v.bptBackGot) || 0)) : BPT_PER_TICKET; } /* bptBackGot: その券で実際に戻った額（2026-11-21。上限 3,000 で減る） */ /* 返還（BPT を戻した券。取り消したレース・上限のための返還 2026-11-20） */ } else if (v.n !== 2) out.xn = extraCount(v); // 追加の券（2026-11-18）: bpt・k（何枚目）。1 票目は xn（追加の券の枚数）
    if (race && race.status === 'done' && race.result) {
      const R = race.result, combo = R.combo || (R.order ? R.order[0] + '-' + R.order[1] : null), win = combo === out.combo && !race.refunded && v.bptBack !== true; // bptBack: 返還した追加の券は当たりにしない
      const odds = R.finalExacta && combo ? Number(R.finalExacta[combo]) : null, p = payout && payout.status !== 'void' ? payout : null;
      out.result = { raceId: race.id, combo, first: R.first != null ? R.first : R.winner, second: R.second != null ? R.second : (R.order ? R.order[1] : null), odds, win, refunded: !!race.refunded,
        amount: win ? (p ? p.amount : odds ? payFor(odds) : 0) : 0, test: !!(v.test || race.test),
        payout: win && p ? { pid: p.pid, code: 'derby:pay:' + p.pid, status: p.status, paidAt: p.paidAt || null, paidVia: p.paidVia || null, expireAt: p.expireAt || null } : null };
    }
    return out;
  }
  // 1 票の当選額（outcome.js と同じ: 100pt × 倍率 の 100pt 切り上げ）。core.js は Outcome を持たないので写し
  function payFor(odds) { const t = Math.max(10, Math.round(Number(odds) * 10)); return Math.ceil(t * 10 / STAKE - 1e-9) * STAKE; }
  /* 当たりの見せ方（スタッフの「今日の当たり一覧」・管理）。paidVia: 'staff'（スタッフのスマホ）| 'self'（お客さんのスマホのスライド） */
  const payoutView = (p, storeName, revealed) => Object.assign({ pid: p.pid, code: 'derby:pay:' + p.pid, vid: p.vid || null, test: !!p.test, kind: 'win', n: p.n === 2 ? 2 : 1, raceId: p.raceId, raceAt: p.raceAt || null, storeId: p.storeId, storeName: storeName ? storeName(p.storeId) : p.storeId, bill: p.bill, nick: p.nick,
    first: p.first != null ? p.first : null, second: p.second != null ? p.second : null, combo: p.combo || null, odds: p.odds != null ? p.odds : null, amount: p.amount, status: p.status, createdAt: p.createdAt, paidAt: p.paidAt || null, paidBy: p.paidBy || null, paidVia: p.paidVia || null, expireAt: p.expireAt || null, revealed: !!revealed }, p.bpt ? { bpt: true } : {}); // bpt: 追加の券の当たり（2026-11-18。スタッフの一覧に「BPT の券」）
  // スタッフの一覧の並び: まだ渡していない（unpaid）を上（新しい順）、渡した（paid）は下（渡した時刻の新しい順）、期限切れ・取り消しは最後
  function sortWins(list) {
    const rank = (p) => (p.status === 'unpaid' ? 0 : p.status === 'paid' ? 1 : 2);
    return list.slice().sort((a, b) => rank(a) - rank(b) || (a.status === 'paid' ? (b.paidAt || 0) - (a.paidAt || 0) : (b.raceAt || b.createdAt || 0) - (a.raceAt || a.createdAt || 0)) || (a.bill < b.bill ? -1 : 1));
  }

  /* ---------- 結果の決定 ---------- */
  /* big（2026-11-11 オーナー「ビッグレースだけ別の上限」）: ビッグレースは 1 レース ＝ bigCap（0 ＝ なし）で、1 日の上限（payoutCapDay）は見ない。
     ビッグレースの払い出しは usedToday（ふだんのレースの 1 日の使った額）に数えない（呼ぶ側: 模擬クラウドの usedToday・Firestore 版の derbyStats の committedBig） */
  function effectiveCap(tuning, usedToday, big) {
    if (big) { const bc = tuning.bigCap != null && tuning.bigCap !== '' ? Number(tuning.bigCap) : DEFAULT_TUNING.bigCap; return Math.max(0, Math.floor(Number.isFinite(bc) ? bc : 0)); }
    const perRace = Math.max(0, Math.floor(tuning.payoutCap || 0)), perDay = Math.max(0, Math.floor(tuning.payoutCapDay || 0));
    if (!perDay) return perRace;
    const left = Math.max(1, perDay - (usedToday || 0)); // 1 日の上限を使い切ったら 1（＝どの当たりも超える → 当たりなし）
    return perRace ? Math.min(perRace, left) : left;
  }
  /* ---------- 1 台で番号が多いスマホ（2026-10-27。P1: 1 台で会計番号をたくさん入れて全部の組み合わせを買う） ----------
     ownerOf: 票の持ち主（Firestore 版は owner＝匿名ログインの uid、模擬クラウドは device＝スマホが覚える番号。無い古い画面の票は null＝数えない）。
     manyBillOwners(votes, n): 持ち主ごとの会計番号の数（店~番号。2 票目は同じ番号）が n 以上の持ち主 → { 持ち主: 番号の数 }。n が 0 なら {}（使わない）。
     2〜3 個（友だちの分を 1 台で）は n（初期 4）より少ないので何も変わらない */
  const ownerOf = (v) => (v && (v.owner || v.device)) || null;
  const shortDev = (id) => (id ? '…' + String(id).slice(-6) : '?');
  const maxBillsOf = (n) => { const x = Math.floor(Number(n)); return Number.isFinite(x) && x >= 2 ? x : 0; };
  function billsByOwner(votes) { const by = {}; (votes || []).forEach((v) => { const o = ownerOf(v); if (!o) return; (by[o] = by[o] || {})[v.storeId + '~' + v.bill] = 1; }); const out = {}; Object.keys(by).forEach((o) => { out[o] = Object.keys(by[o]).length; }); return out; }
  function manyBillOwners(votes, n) { const N = maxBillsOf(n), out = {}; if (!N) return out; const by = billsByOwner(votes); Object.keys(by).forEach((o) => { if (by[o] >= N) out[o] = by[o]; }); return out; }
  /* ---------- 直近の当たり端末を当てない（2026-10-31 オーナー「端末 ID 取って、直近 10 レースで当たった人が重複しないようにしてほしい。これはオンオフ機能つけておいて」） ----------
     調整の noRepeatWin（初期 false ＝ 使わない）・noRepeatRaces（1〜50。初期 10）。裏の設定（public に入れない＝スマホ・テレビ・スタッフの画面には出さない）。
     オンのとき: このレースより前（時刻 at の順。全店。同じ時刻のレースは数えない＝同時のレースどうしは外さない）の、結果が決まった（decided・done）本物のレース N 本で
     当たった端末の票は、このレースでは当てない（v2/outcome.js の input.block。その票が入った組み合わせは選ばない。残りで今までどおり。上限はいちばん強いまま）。
     - 数えないレース（N 本にも入れない）: テストのレース（test）・取り消したレース（refunded）・決めている途中（closing・closed）・締切前・void。
     - さかのぼるのは NOREPEAT_LOOKBACK_MS（6 日）まで（模擬クラウドは 7 日より前のデータを消すので、どちらも同じ答えになるように）。
     - 端末 ID ＝ ownerOf（初参加ボーナス・注意と同じ。Firestore 版は匿名ログインの uid＝票・当たりの owner、模擬クラウドは device＝スマホが覚える番号）。
       無い票（端末 ID を送らない古い画面の模擬クラウドの票）は数えない・外さない。初参加ボーナスの 2 票目も同じ端末。取り消し（void）の当たりは数えない。
     - 当たりを読むのは決める係だけ（Firestore 版は derbyRaces を at の新しい順に少しずつ＋その当たり derbyPayouts。v2/client-firestore.js の recentWinnersFor。模擬クラウドは db から）。
     - テストのレース・テストの票はこの決まりを使わない（払わないので）。 */
  const NOREPEAT_MAX = 50, NOREPEAT_DEFAULT = 10, NOREPEAT_LOOKBACK_MS = 6 * DAY, NOREPEAT_PAGE_EXTRA = 10, NOREPEAT_PAGES = 6; // Firestore 版はレースを 1 回に n＋10 件・6 回まで読む
  function noRepeatOf(T) { const n = Math.floor(Number(T && T.noRepeatRaces)); return { on: !!T && T.noRepeatWin === true, races: Number.isFinite(n) && n >= 1 ? Math.min(NOREPEAT_MAX, n) : NOREPEAT_DEFAULT }; }
  const recentCounts = (r) => !!r && !r.test && !r.refunded && (r.status === 'decided' || r.status === 'done');
  // このレースの前の、数えるレース n 本（新しい順。同じ時刻は id の大きい順）。races は多めに渡してよい（このレース・あとのレースは入れない）
  function recentRaces(races, race, n) {
    const at = Number(race && race.at), lo = at - NOREPEAT_LOOKBACK_MS, N = Math.max(0, Math.floor(Number(n) || 0));
    return (races || []).filter((r) => recentCounts(r) && r.id !== race.id && Number(r.at) < at && Number(r.at) >= lo).sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, N);
  }
  /* 直近 n 本で当たった端末: { races: [レース id（新しい順）], devices: { 端末 ID: 当たりの数 } }。payouts: 当たり（raceId・status・owner か device） */
  function recentWinners(races, payouts, race, n) {
    const list = recentRaces(races, race, n), ids = {}, devices = Object.create(null);
    list.forEach((r) => { ids[r.id] = 1; });
    (payouts || []).forEach((p) => { if (!p || !ids[p.raceId] || p.status === 'void' || p.test) return; const o = ownerOf(p); if (o) devices[o] = (devices[o] || 0) + 1; });
    return { races: list.map((r) => r.id), devices };
  }
  /* ---------- 参加の多い店から当たりを出す（2026-10-31 オーナー「参加人数が多い店舗から当たりを出す」。オンオフあり） ----------
     調整の favorBigStore（初期 false）。裏の設定。オンのとき、このレースで参加（会計番号の数。本物の票・1 台で番号が多いスマホは数えない。2 票目は同じ番号）が
     いちばん多い店を 1 つ決め、ほかの決まり（上限 > 直近の当たり端末 > 目標の幅・目標）で残った候補の中から、その店のふつうの票が入った組み合わせを先に選ぶ（v2/outcome.js の input.favor）。
     いちばん多い店が 2 つ以上（同じ人数）・票のある店が 1 つだけ・1 店だけのレース（storeId・storeIds が 1 店）は何もしない。 */
  function bigStoreOf(race, votes) {
    if (race && (race.storeId || (Array.isArray(race.storeIds) && race.storeIds.length === 1))) return { store: null, why: 'one_store' };
    const by = {}; (votes || []).forEach((v) => { (by[v.storeId] = by[v.storeId] || {})[v.bill] = 1; });
    const cnt = Object.keys(by).map((s) => [s, Object.keys(by[s]).length]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    if (cnt.length < 2) return { store: null, why: cnt.length ? 'one_store' : 'no_votes', count: cnt.length ? cnt[0][1] : 0 };
    if (cnt[0][1] === cnt[1][1]) return { store: null, why: 'tie', count: cnt[0][1] };
    return { store: cnt[0][0], count: cnt[0][1], next: cnt[1][1] };
  }
  /* 見える化（管理の集計タブの「注意」。2026-10-27）: マスターが読めるデータ（票・当たり・ボーナスの印・レース）から、営業日 × 店ごとの
     ボーナスの数・端末の数（持ち主の数）・1 台あたりの番号の数（1 レースでの最大・多い端末）・端末ごとの当たりの回数と額、と気になる端末（注意）を出す。
     p: { races: [{ id, day, test }], votes: [票（owner か device）], payouts: [当たり（owner か device・flag）], bonus: [ボーナスの印（day・storeId・owner か device）], tuning, from?, to?, store? }
     注意の決まり: 1 レースで maxBillsPerDevice（初期 4）個以上の番号・1 営業日に 3 回以上の当たり・1 営業日に 2 回以上のボーナス（1 日 1 回にしたので起きないはず）・当たりに many_bills の印。
     テストのレース・テストの票は入れない。返り値 { from, to, threshold, days: [{ date, stores: [{ storeId, votes, bonus, devices, maxBills, top: [{ dev, bills, billsDay, races, wins, pt }] }] }], flags: [{ date, dev, stores, bills, wins, pt, bonus, reasons }] } */
  /* ---------- スタンプラリーの効果（2026-11-05 オーナー「スタンプの貯めてる人の状況、誰がどれくらい 1 日で貯めたか、どれだけ使われたか、入れる前と比べたい」） ----------
     管理画面「スタンプ」のタブ。読むのはマスターが今までも読めるものだけ（その期間のレース・票・derbyStamps）。決め方・票には何も書かない。
     p = { races: [{ id, day, at, test, refunded, status, result }], votes, stamps: [{ id（端末＝uid）, earned, spent }], tuning, launch（スタンプを始めた営業日 'YYYY-MM-DD'）,
           before（前と比べる日数）, to（最後の営業日）, day（「この日に貯めた人」の日）, store（店。省くと全店） }
     返り値 { launch, from, to, day, days: [{ date, after, races, votes, people, perPerson, multi, multiRate, back, backRate, perRace, earned, used, usedVotes, bonusVotes }],
              before: 前の平均, after: 後の平均（どちらも 1 日あたり）, people: [{ id, nick, store, bill, earned, spent, bal, uses, days, votes, today }], dist: [{ k, n }], totals }
     付いた数は票と結果から計算し直す（stampsForRace と同じ決まり＝発表で実際に付いた数と同じ）。使った数＝スタンプの 2 票目（stamp: true）× cost */
  const STAMP_LAUNCH = '2026-11-04'; // 本番で始めた日（2026-11-04 06:33）。裏の設定 tuning.stampSince（'YYYY-MM-DD'）があればそちら
  function stampReport(p) {
    p = p || {}; if (Array.isArray(p.votes) && p.votes.some(isExtra)) p = Object.assign({}, p, { votes: p.votes.filter((v) => !isExtra(v)) }); /* 追加の券（2026-11-18）は人の数・票の数に入れない */ const T = tuningOf(p.tuning), S = stampOf(T), launch = p.launch || T.stampSince || STAMP_LAUNCH;
    const H = T.dayStartHour, to = p.to || launch, before = Math.max(1, Math.min(31, Math.floor(Number(p.before) || 7)));
    const addD = (d, n) => dateStr(Date.parse(d + 'T00:00:00Z') + n * DAY), from = addD(launch, -before);
    const store = p.store || null, dayOf = (r) => r.day || bizDate(r.at, H);
    const races = {}; (p.races || []).forEach((r) => { if (r && r.id && !r.test && !r.refunded) races[r.id] = r; });
    const D = {}, dd = (d) => (D[d] = D[d] || { date: d, after: d >= launch, races: {}, votes: 0, own: {}, earned: 0, used: 0, usedVotes: 0, bonusVotes: 0 });
    for (let d = from; d <= to; d = addD(d, 1)) dd(d);
    const byRace = {}, who = {}, W = (o) => (who[o] = who[o] || { id: o, nick: '', store: '', bill: '', at: 0, earned: 0, spent: 0, uses: 0, days: {}, votes: 0, today: 0 });
    (p.votes || []).forEach((v) => {
      const r = races[v && v.raceId]; if (!r || v.test) return;
      (byRace[r.id] = byRace[r.id] || []).push(v.owner ? v : Object.assign({}, v, { owner: ownerOf(v) })); // 付いた数は店で絞らずに（その人の数）。模擬クラウドの票は device が持ち主
      const d = dayOf(r); if (d < from || d > to) return;
      if (store && v.storeId !== store) return;
      const x = dd(d), o = ownerOf(v); x.races[r.id] = 1; x.votes++;
      if (v.stamp === true) { x.usedVotes++; x.used += S.cost; } else if (v.n === 2) x.bonusVotes++;
      if (!o) return; const c = (x.own[o] = x.own[o] || { races: {} }); c.races[r.id] = 1;
      const w = W(o); if ((v.votedAt || r.at || 0) >= w.at) { w.at = v.votedAt || r.at || 0; w.nick = v.nick || w.nick; w.store = v.storeId || w.store; w.bill = v.bill || w.bill; }
      if (d >= launch) { w.days[d] = 1; w.votes++; if (v.stamp === true) w.uses++; }
    });
    Object.keys(byRace).forEach((id) => {
      const r = races[id], d = dayOf(r); if (d < launch || d > to || !r.result) return;
      const g = stampsForRace(r, byRace[id], S);
      Object.keys(g).forEach((o) => { const w = store ? who[o] : W(o); if (!w) return; w.earned += g[o]; if (d === (p.day || to)) w.today += g[o]; if (!store || w.store === store || byRace[id].some((v) => ownerOf(v) === o && v.storeId === store)) dd(d).earned += g[o]; });
    });
    (p.stamps || []).forEach((s) => { if (!s || !s.id) return; const w = who[s.id] || (store ? null : W(s.id)); if (!w) return; w.docEarned = Number(s.earned) || 0; w.spent = Number(s.spent) || 0; });
    const seen = {}, days = Object.keys(D).sort().map((d) => {
      const x = D[d], own = Object.keys(x.own), people = own.length, races = Object.keys(x.races).length, multi = own.filter((o) => Object.keys(x.own[o].races).length >= 2).length;
      const back = own.filter((o) => seen[o]).length; own.forEach((o) => { seen[o] = 1; });
      const r1 = (a, b) => (b ? Math.round(a / b * 100) / 100 : 0);
      return { date: d, after: x.after, races, votes: x.votes, people, perPerson: r1(x.votes, people), multi, multiRate: r1(multi, people), back, backRate: r1(back, people), perRace: r1(x.votes, races), earned: x.earned, used: x.used, usedVotes: x.usedVotes, bonusVotes: x.bonusVotes };
    });
    const K = ['races', 'votes', 'people', 'perPerson', 'multiRate', 'backRate', 'perRace', 'earned', 'used', 'usedVotes'];
    const avg = (list) => { const o = { days: list.length }; K.forEach((k) => { o[k] = list.length ? Math.round(list.reduce((a, x) => a + x[k], 0) / list.length * 100) / 100 : 0; }); return o; };
    const active = (x) => x.races > 0; // レースの無かった日（休み）は平均に入れない
    const people = Object.values(who).map((w) => { const earned = w.docEarned != null ? Math.max(w.docEarned, 0) : w.earned; return { id: w.id, nick: w.nick, store: w.store, bill: w.bill, earned, spent: w.spent || w.uses * S.cost, bal: Math.max(0, earned - (w.spent || w.uses * S.cost)), uses: w.uses, days: Object.keys(w.days).length, votes: w.votes, today: w.today }; })
      .filter((w) => w.earned > 0 || w.votes > 0).sort((a, b) => b.earned - a.earned || b.votes - a.votes || (a.id < b.id ? -1 : 1));
    const c = S.cost, dist = [['0', (w) => w.bal === 0], ['1〜' + Math.max(1, Math.floor(c / 2) - 1), (w) => w.bal >= 1 && w.bal < Math.floor(c / 2)], [Math.floor(c / 2) + '〜' + (c - 1), (w) => w.bal >= Math.floor(c / 2) && w.bal < c], [c + '個以上（使える）', (w) => w.bal >= c]].map(([k, f]) => ({ k, n: people.filter(f).length }));
    const totals = { people: people.length, earned: people.reduce((a, w) => a + w.earned, 0), spent: people.reduce((a, w) => a + w.spent, 0), uses: people.reduce((a, w) => a + w.uses, 0), canUse: people.filter((w) => w.bal >= c).length, todayEarned: people.reduce((a, w) => a + w.today, 0), todayPeople: people.filter((w) => w.today > 0).length };
    return { launch, from, to, day: p.day || to, store, cost: c, on: S.on, days, before: avg(days.filter((x) => !x.after && active(x))), after: avg(days.filter((x) => x.after && active(x))), people, dist, totals };
  }
  function abuseReport(p) {
    p = p || {}; if (Array.isArray(p.votes) && p.votes.some(isExtra)) p = Object.assign({}, p, { votes: p.votes.filter((v) => !isExtra(v)) }); /* 追加の券（2026-11-18）は人の数・票の数に入れない */ const T = tuningOf(p.tuning), N = maxBillsOf(T.maxBillsPerDevice) || 4, from = p.from || '', to = p.to || '\uffff';
    const raceDay = {}; (p.races || []).forEach((r) => { if (r && r.id && !r.test) raceDay[r.id] = r.day || bizDate(r.at, T.dayStartHour); });
    const inRange = (d) => !!d && d >= from && d <= to && true;
    const days = {}, cell = (d, s) => { const D = (days[d] = days[d] || {}); return (D[s] = D[s] || { storeId: s, votes: 0, bonus: 0, own: {} }); };
    const devOf = (c, o) => (c.own[o] = c.own[o] || { races: {}, bills: {}, wins: 0, pt: 0 });
    const dayDev = {}, dd = (d, o) => { const k = d + '|' + o; return (dayDev[k] = dayDev[k] || { date: d, id: o, stores: {}, bills: 0, wins: 0, pt: 0, bonus: 0, flagged: 0 }); };
    (p.votes || []).forEach((v) => {
      const d = raceDay[v.raceId]; if (!d || v.test || !inRange(d) || (p.store && v.storeId !== p.store)) return;
      const c = cell(d, v.storeId); c.votes++; const o = ownerOf(v); if (!o) return;
      const x = devOf(c, o); (x.races[v.raceId] = x.races[v.raceId] || {})[v.bill] = 1; x.bills[v.bill] = 1; dd(d, o).stores[v.storeId] = 1;
    });
    (p.payouts || []).forEach((q) => {
      if (!q || q.status === 'void' || q.test) return; const d = q.day || raceDay[q.raceId]; if (!inRange(d) || (p.store && q.storeId !== p.store)) return;
      const o = ownerOf(q), c = cell(d, q.storeId); if (!o) return;
      const x = devOf(c, o); x.wins++; x.pt += Number(q.amount) || 0; const y = dd(d, o); y.wins++; y.pt += Number(q.amount) || 0; y.stores[q.storeId] = 1; if (q.flag) y.flagged++;
    });
    (p.bonus || []).forEach((b) => { if (!b || !inRange(b.day) || (p.store && b.storeId !== p.store)) return; cell(b.day, b.storeId).bonus++; const o = ownerOf(b); if (o) { const y = dd(b.day, o); y.bonus++; y.stores[b.storeId] = 1; } });
    const outDays = Object.keys(days).sort().reverse().map((d) => ({ date: d, stores: Object.keys(days[d]).sort().map((s) => {
      const c = days[d][s], own = Object.keys(c.own).map((o) => { const x = c.own[o], br = Object.keys(x.races).map((r) => Object.keys(x.races[r]).length); const row = { dev: shortDev(o), bills: br.length ? Math.max.apply(null, br) : 0, billsDay: Object.keys(x.bills).length, races: br.length, wins: x.wins, pt: x.pt };
        const m = dd(d, o); m.bills = Math.max(m.bills, row.bills); return row; });
      own.sort((a, b) => b.bills - a.bills || b.wins - a.wins || b.pt - a.pt || (a.dev < b.dev ? -1 : 1));
      return { storeId: s, votes: c.votes, bonus: c.bonus, devices: own.filter((x) => x.races > 0).length, maxBills: own.length ? Math.max.apply(null, own.map((x) => x.bills)) : 0, top: own.slice(0, 5) };
    }) }));
    const flags = [];
    Object.keys(dayDev).forEach((k) => {
      const y = dayDev[k], reasons = [];
      if (y.bills >= N) reasons.push('bills'); if (y.wins >= 3) reasons.push('wins'); if (y.bonus >= 2) reasons.push('bonus'); if (y.flagged) reasons.push('flag');
      if (reasons.length) flags.push({ date: y.date, dev: shortDev(y.id), stores: Object.keys(y.stores).sort(), bills: y.bills, wins: y.wins, pt: y.pt, bonus: y.bonus, reasons });
    });
    flags.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) || b.reasons.length - a.reasons.length || b.pt - a.pt || (a.dev < b.dev ? -1 : 1));
    return { from: p.from || null, to: p.to || null, threshold: N, days: outDays, flags };
  }
  /* race（公開部分）, secret（payoutTarget, scope, comboProb）, votes（このレースの票）→ 結果・当たり（id は呼ぶ側で付ける）。
     テストのレース・テストの店の票: 本物の票があるときは決め方に入れない。当たりは作らない（winners には test つきで出す。スマホは「テストなので受け取りはありません」）
     recent（2026-10-31。直近の当たり端末）: recentWinners の答え { races, devices }（調整の noRepeatWin がオンで本物のレースのときに呼ぶ側が読んで渡す）。
       読めなかったときは { error: '…' }（決まりを使わずに決める＝レースは止めない。decision.noRepeat.error に残す）。null・省略 ＝ 使わない */
  /* ---------- 1 人の 1 営業日の当たりは WIN_CAP_DAY 回まで（2026-12-05 オーナー決定「案A」。締切直前に票の並びを見て選ぶ攻めへの対策） ----------
     dayWins: { 持ち主（ownerOf ＝ LINE の番号 LU… か端末の uid）: その営業日（朝 5 時の区切り）に当たったレースの数 }（競馬とボートは別。呼ぶ側がその日の集計の書類から渡す）。
     上限に達した人の本物の票は、当たりを選ぶとき（決め方の重み・候補）に数えない＝1 台で番号が多いスマホの票（extra）と同じ扱い（上限にだけ数える・自然にその組み合わせが選ばれたら払う）。
     テストのレース・テストの票は数えない。noRepeatWin（直近の当たり端末）のオン・オフとは別で、いつも効く。上限に達した人がいなければ今までとまったく同じ入力＝同じ結果 */
  const WIN_CAP_DAY = 5;
  function winCapped(dayWins, owner) { return !!dayWins && owner != null && (Number(dayWins[owner]) || 0) >= WIN_CAP_DAY; }
  /* 2026-12-05 5 回目の穴探し（オーナー「全部塞ぐ」）:
     ・会計番号でも数える（店~会計番号 ＝ billKey）。同じ番号で WIN_CAP_DAY 回当たったら、その番号の票も上限の人と同じ扱い（匿名の番号を作り直しても同じ会計番号なら止まる）
     ・LINE の形（LU＋32 桁の 16 進）でない持ち主の票も、上限の人と同じ扱い（匿名の番号は作り直せるため）。LINE ログインを使っているとき（呼ぶ側の capOpt.line）で、
       裏の設定 winCapLine が false でないときだけ（急いで匿名に戻す日は DERBY_LINE = null → 呼ぶ側が line: false。設定でも止められる。初期はオン） */
  const billKey = (v) => (v && v.storeId != null && v.bill != null ? 'bill:' + v.storeId + '~' + v.bill : null);
  const isLineUid = (u) => typeof u === 'string' && /^LU[0-9a-f]{32}$/.test(u);
  const lineGateOf = (T, capOpt) => !!(capOpt && capOpt.line) && !(T && T.winCapLine === false);
  // 1 レースの当たりで、その日の数に足す持ち主と会計番号（テストでない当たり。同じ人・同じ番号の 2 票目・追加の券は 1 回）
  function winOwners(payouts) { const o = {}; (payouts || []).forEach((p) => { if (!p || p.test || p.status === 'void') return; const k = ownerOf(p); if (k) o[k] = 1; const b = billKey(p); if (b) o[b] = 1; }); return Object.keys(o).sort(); }
  function decideRace(Engine, Outcome, race, secret, votes, tuning, salt, t, usedToday, recent, dayWins, capOpt) { // capOpt（5 回目）: { line: LINE ログインを使っているか }
    const T = tuningOf(tuning);
    const list = (votes || []).filter((v) => v && v.first != null && v.second != null && v.bptBack !== true).sort((a, b) => (a.vid < b.vid ? -1 : 1)); // 順番で結果が変わらないように。bptBack: もう BPT を戻した追加の券（2026-11-20。追加の券が無ければ今までと同じ）
    const isT = (v) => !!v.test || !!race.test;
    const real = list.filter((v) => !isT(v)), basis = real.length ? real : list;
    /* 1 台で番号が多いスマホ（2026-10-27）: 本物の票で、同じ持ち主（owner＝uid・模擬クラウドは device）が maxBillsPerDevice 個以上の会計番号を使ったら、その票は
       決め方（目標の幅・必ず誰かは当てる・倍率のずらし）に数えない（上限にだけ数える）。自然に当たったら払う（当たりに flag: 'many_bills'。管理の「注意」にだけ出る） */
    const heavy = manyBillOwners(real, T.maxBillsPerDevice), isHeavy = (v) => !isT(v) && heavy[ownerOf(v)] != null;
    /* 直近の当たり端末（2026-10-31）: その端末の本物の票は当てない（input.block。多いスマホの票でもこちらが先） */
    const NR = noRepeatOf(T), useNR = NR.on && !race.test && !!recent && !recent.error, recentDev = useNR && recent.devices ? recent.devices : null;
    const isBlocked = (v) => { if (!recentDev || isT(v)) return false; const o = ownerOf(v); return o != null && Object.prototype.hasOwnProperty.call(recentDev, o); };
    const lineGate = lineGateOf(T, capOpt);
    const isCapped = (v) => !isT(v) && !race.test && (winCapped(dayWins, ownerOf(v)) || winCapped(dayWins, billKey(v)) || (lineGate && !isLineUid(v.owner))); // 1 日の当たりが上限の人・番号（案A）／LINE でない持ち主（5 回目）
    let honest = basis.filter((v) => !isHeavy(v) && !isCapped(v) && !isBlocked(v)), extra = basis.filter((v) => (isHeavy(v) || isCapped(v)) && !isBlocked(v)); const block = basis.filter(isBlocked); // 外す票が無ければ今までと同じ honest・extra
    /* 5 回目の穴探し: 上限の人（LINE でない人を含む）が多いレースで、残りの人がほぼ必ず当たるのを防ぐ。候補に残る本物の票の人数が、本物の票の人数の半分より少なければ、
       「必ず誰かを当てる」をやめて自然の抽選（票をすべて決め方に数えない＝起きやすさで決める。当たりなしもある。上限はいちばん強いまま）。上限の人が 0 人なら何もしない＝今までと同じ */
    const who = (v) => ownerOf(v) || billKey(v) || v.vid, people = (L) => new Set(L.map(who)).size;
    const realNT = real.filter((v) => !isT(v)), cappedN = people(realNT.filter(isCapped));
    let natural = false;
    if (cappedN > 0 && people(honest.filter((v) => !isT(v))) * 2 < people(realNT)) { natural = true; extra = extra.concat(honest); honest = []; }
    const t0 = Date.now(), cap = real.length ? effectiveCap(T, usedToday, !!race.big) : 0, er = engineRace(race); // テストの票だけのときは払わないので上限は見ない
    const incident = incidentFor(Outcome, salt, race.id, T, (race.horses || []).length || 6, race.horses); // 脱落（2026-11-04）: 走りにも入れる（その馬は最後）
    if (incident) er.incident = incident;
    const vin = (v) => ({ first: v.first, second: v.second, group: v.storeId });
    const input = { exacta: race.exacta, comboProb: secret.comboProb, n: (race.horses || []).length || 6, votes: honest.map(vin), target: secret.payoutTarget, scope: secret.scope, up: T.shiftUp, down: T.shiftDown, bandBelow: T.bandBelow, bandAbove: T.bandAbove, cap, seed: keyedOf(Outcome)(salt, race.id, 'decide') };
    const spread = Number(T.payoutSpread) || 0; if (spread > 0) input.spread = spread; // 配当のぶれ（2026-10-29）。0 なら入れない＝目標ちょうどのまわり
    if (extra.length) input.extra = extra.map(vin); // 多いスマホが無いレースは今までとまったく同じ入力
    if (block.length) input.block = block.map(vin); // 直近の当たり端末の票（2026-10-31）。無ければ今までとまったく同じ入力
    if (incident) input.out = [incident.horse]; // 脱落した馬が入った組み合わせは選ばない（その馬を選んだ票は外れ）
    /* 参加の多い店（2026-10-31）: 本物の票（多いスマホの票は数えない）で参加がいちばん多い店。テストのレースは使わない */
    const big = T.favorBigStore === true && !race.test ? bigStoreOf(race, real.filter((v) => !isHeavy(v))) : null;
    if (big && big.store) input.favor = big.store;
    /* BPT の追加の券で払い出しの上限を超えない（2026-11-20 オーナー「競馬の予算は絶対に変えない」）: 追加の券があるレースだけ、先に決め方の中心（chooseCombo）で選ばれる組み合わせを見る。
       その組み合わせで払う額（本物の券の枚数 × 当選額）が上限（1 レース・1 日の残り）を超えるなら、追加の券を全部「返還」（BPT を戻す・払わない）にして、
       無料の券だけで今までどおりに決め直す（＝追加の券が無かったときとまったく同じ結果）。返り値に bptBack: [{ vid, owner }]（呼ぶ側が券に bptBack: true を付けて BPT を戻す）。
       追加の券が 1 枚も無いレースはここを通らない＝今までとまったく同じ */
    if (cap > 0 && real.some(isExtra)) {
      const ch0 = Outcome.chooseCombo(input), n0 = ch0.combo == null ? 0 : real.filter((v) => comboOf(v) === ch0.combo).length, would = n0 ? n0 * payFor(ch0.comboOdds) : 0;
      if (would > cap) {
        const backs = real.filter(isExtra), out = decideRace(Engine, Outcome, race, secret, (votes || []).filter((v) => !isExtra(v)), tuning, salt, t, usedToday, recent, dayWins, capOpt);
        out.bptBack = backs.map((v) => ({ vid: v.vid, owner: ownerOf(v) }));
        out.decision.bptBack = { tickets: backs.length, why: 'cap', combo: ch0.combo, would, cap };
        out.participants = countVotes(list); // 人気の数は投票のときのまま（返還した券も入れる）
        return out;
      }
    }
    const res = Outcome.resolveExacta(Engine, er, input);
    const run = Engine.replayRun(er, res.seed, { order: res.order });
    const cues = cuesFor(Outcome, salt, race.id, res.first, T, (race.horses || []).length || 6);
    if (incident) ['gateLate', 'eye', 'fruit', 'crowd', 'sign', 'cloud'].forEach((k) => { if (cues[k] && cues[k].horse === incident.horse) cues[k] = null; }); // 脱落する馬を指す演出は出さない
    const result = { winner: res.first, second: res.second, combo: res.combo, comboOdds: res.comboOdds, order: res.order, finalExacta: res.finalExacta, finalOdds: race.odds, seed: res.seed, finishTimes: run.finishTimes.map((x) => Math.round(x * 1000) / 1000), winTime: Math.round(run.winTime * 1000) / 1000, natural: res.natural, cues };
    if (incident) result.incident = incident;
    const decision = { target: res.target, targetEff: res.targetEff != null ? res.targetEff : res.target, spreadF: res.spreadF != null ? res.spreadF : 1, scope: res.scope, /* target: 時刻表の目標（集計はこれ）・targetEff: このレースで寄せた額（目標 × spreadF。2026-10-29） */ payout: res.payout, perGroup: res.perGroup, reason: res.reason, band: res.band || null, tries: res.tries, swapsNeeded: res.swapsNeeded, swaps: run.swaps || null, noWinner: res.noWinner, ms: Date.now() - t0, cap, cues, combo: res.combo, comboOdds: res.comboOdds,
      cands: res.cands.map((c) => ({ combo: c.combo, votes: c.votes, odds: c.odds, payout: c.payout, dist: c.dist, inBand: !!c.inBand })) };
    let runAt = race.runAt, revealAt, shift = Math.max(0, t + RUN_LEAD_MS - race.runAt), late = false;
    if (shift > LATE_CAP_MS) { shift = 0; late = true; } else runAt = race.runAt + shift + (incident && incident.type === 'scratch' ? SCRATCH_EXTRA_SEC * 1000 : 0); // 競走除外: ゲートインを長く
    // 写真判定: 1 着争い（photo）と 2 着争い（photo2。2026-10-20「2 着争いが接戦のときも写真判定とスロー」）。どちらも 0.05 秒以内。発表はそれぞれ photoExtraSec ずつ遅らせる
    const ft = result.finishTimes.slice().sort((a, b) => a - b); // テレビ（Race3D.photoOf）と同じ値（ミリ秒に丸めた result.finishTimes）で判定
    let photo = ft.length > 1 && ft[1] - ft[0] <= 0.05, photo2 = ft.length > 2 && ft[2] - ft[1] <= 0.05;
    revealAt = runAt + Math.ceil(run.winTime * 1000) + ((race.postSec != null ? race.postSec : T.postSec) + (photo ? (T.photoExtraSec || 0) : 0) + (photo2 ? (T.photoExtraSec || 0) : 0)) * 1000;
    if (late) { revealAt = t; photo = false; photo2 = false; }
    const endAt = revealAt + (race.resultSec != null ? race.resultSec : T.resultSec) * 1000;
    const odds = res.finalExacta[res.combo], amount = payFor(odds), payouts = [], winners = [];
    let paid = 0;
    list.forEach((v) => {
      if (comboOf(v) !== res.combo) return;
      const test = isT(v);
      winners.push(Object.assign({ storeId: v.storeId, bill: v.bill, nick: v.nick, amount, combo: res.combo }, test ? { test: true } : {}));
      if (test) return; // テストの当たりは払わない（当たりを作らない）
      const po = { kind: 'win', vid: v.vid, owner: v.owner || null, raceId: race.id, raceAt: race.at, storeId: v.storeId, bill: v.bill, nick: v.nick, first: res.first, second: res.second, combo: res.combo, odds, amount, status: 'unpaid' };
      if (v.n === 2) po.n = 2; // 初参加ボーナスの 2 票目（当たればそれぞれ払う）。undefined は Firestore に書けないので付けるときだけ
      if (isExtra(v)) po.bpt = true; // 追加の券（2026-11-18）: 券ごとに 1 枚分を払う（同じ人の券は一覧で 1 行にまとまる＝mergeWinners）
      if (isHeavy(v)) { po.flag = 'many_bills'; po.bills = heavy[ownerOf(v)]; } // 1 台で番号が多いスマホの当たり（払うのはふつうどおり。スタッフの一覧には出さない＝管理の「注意」だけ）
      payouts.push(po);
      paid += amount;
    });
    mergeWinners(winners); // 同じ人の 2 票（同じ組み合わせ）はテレビでは 1 行（額は 2 票分）
    winners.sort((a, b) => b.amount - a.amount || (a.storeId < b.storeId ? -1 : a.storeId > b.storeId ? 1 : a.bill < b.bill ? -1 : 1));
    decision.paid = paid; decision.paidReal = paid; decision.winners = winners.length; decision.votes = real.length; decision.testVotes = list.length - real.length;
    const xv = real.filter(isExtra).length; if (xv) decision.extraTickets = xv; // 追加の券の数（2026-11-18。votes は券の数＝追加の券も入る）
    { const capV = basis.filter(isCapped), capVid = new Set(capV.map((v) => v.vid)); if (capV.length) decision.winCap = Object.assign({ cap: WIN_CAP_DAY, owners: people(capV), votes: capV.length, won: payouts.filter((x) => capVid.has(x.vid)).length }, lineGate ? { line: true } : {}, natural ? { natural: true } : {}); } // 案A・5 回目（記録。持ち主の番号は書かない）
    if (extra.some(isHeavy)) { // 1 台で番号が多いスマホ（管理のオーナー用・記録）
      decision.manyBills = Object.keys(heavy).sort().map((o) => ({ dev: shortDev(o), bills: heavy[o] })); decision.manyBillVotes = extra.filter(isHeavy).length;
      decision.manyBillPaid = payouts.filter((x) => x.flag === 'many_bills').reduce((a, x) => a + x.amount, 0); decision.maxBills = T.maxBillsPerDevice;
    }
    /* 直近の当たり端末（2026-10-31。管理のオーナー用・記録）: races＝数えるレースの数（調整）・counted＝実際に見たレース・recent＝その中で当たった端末の数・
       devices＝このレースで外した端末の数（○台）・votes＝外した票・excludedCombos＝外した組み合わせ・won＝それでも当たった票（30 通り全部にあるときだけ。ふつうは 0）。端末 ID は書かない */
    if (NR.on && recent && !race.test) {
      if (recent.error) decision.noRepeat = { races: NR.races, error: String(recent.error).slice(0, 200) };
      else { const devs = {}; block.forEach((v) => { devs[ownerOf(v)] = 1; }); decision.noRepeat = { races: NR.races, counted: (recent.races || []).length, recent: Object.keys(recent.devices || {}).length, devices: Object.keys(devs).length, votes: block.length, excludedCombos: res.blocked || [], won: block.filter((v) => comboOf(v) === res.combo).length }; }
    }
    /* 参加の多い店（2026-10-31）: store＝いちばん多い店（同じ人数・1 店だけなら null）・count＝その店の参加・applied＝その店の票が入った組み合わせから選んだ */
    if (big) decision.bigStore = Object.assign({ store: big.store, count: big.count || 0, applied: !!(res.favor && res.favor.applied) }, big.why ? { why: big.why } : {});
    const participants = countVotes(list);
    decision.runShift = shift; decision.lateReveal = late;
    if (incident) decision.incident = incident;
    return { result, decision, cues, runAt, revealAt, endAt, photo, photo2, payouts, winners, participants, runShift: shift, lateReveal: late };
  }
  /* 同じ人（店・会計番号）の当たりは 1 行にまとめる（初参加ボーナスの 2 票が同じ組み合わせで当たったとき。額は 2 票分・votes: 2）。list をその場で書き換えて返す */
  function mergeWinners(list) {
    if (!list) return list;
    const seen = {}, out = [];
    list.forEach((w) => { const k = w.storeId + '~' + w.bill + (w.test ? '~t' : ''), x = seen[k]; if (x) { x.amount += w.amount; x.votes = (x.votes || 1) + 1; } else { seen[k] = w; out.push(w); } });
    list.length = 0; out.forEach((w) => list.push(w)); return list;
  }
  // 当たった人の一覧（テレビの結果画面「上野 12番 たろう 1,300pt」。全店。金額の大きい順。最大 300 件）。storeName で店名を付ける
  function winnersView(winners, storeName) { return (winners || []).slice(0, 300).map((w) => Object.assign({}, w, { storeName: storeName ? storeName(w.storeId) : w.storeId })); }
  // 当たり（payouts）から一覧を作る（以前の形の呼び方。取り消し済みは除く。同じ人の 2 票は 1 行）
  function winnersFrom(payouts, storeName) {
    return winnersView(mergeWinners((payouts || []).filter((p) => p.status !== 'void').sort((a, b) => b.amount - a.amount || (a.createdAt || 0) - (b.createdAt || 0)).map((p) => Object.assign({ storeId: p.storeId, bill: p.bill, nick: p.nick, amount: p.amount, combo: p.combo || null }, p.test ? { test: true } : {}))).sort((a, b) => b.amount - a.amount), storeName);
  }
  /* 受け取りがまだの当たり（2026-11-17 オーナー「当たりの受け取りが完了してない店舗は、当たりの画面から移動しないように。5 分おきにモニターが喋るように」）:
     当たり（payouts）から店ごとの「まだの人」{ <店>: [{ bill, nick }] }（会計番号の順・同じ番号の 2 票は 1 人）。
     入れないもの: テストの当たり・取り消し（void）・受け取り済み（paid）・期限切れ（expired と、期限 expireAt を過ぎた unpaid）。まだの人がいない店は入れない。
     レースの記録の unpaid に入れる（模擬クラウドは server.js、Firestore 版は進行役のテレビが derbyRaces に書く）。テレビは publicRace の unpaid（その店の分だけ）を見る */
  function unpaidByStore(payouts, t) {
    const by = {}, seen = {};
    (payouts || []).forEach((p) => {
      if (!p || p.test || p.status !== 'unpaid' || (p.expireAt != null && t != null && t >= p.expireAt)) return;
      const s = p.storeId, b = String(p.bill == null ? '' : p.bill); if (!s || !b) return;
      if (seen[s + '~' + b]) return; seen[s + '~' + b] = 1;
      (by[s] = by[s] || []).push({ bill: b, nick: p.nick == null ? '' : String(p.nick) });
    });
    Object.keys(by).forEach((s) => by[s].sort((a, b) => (a.bill < b.bill ? -1 : a.bill > b.bill ? 1 : 0)));
    return by;
  }
  /* 受け取り待ちで結果の画面を延ばすのは、発表から最大この長さまで（進行役が止まって記録が古いままでも、夜通し出しっぱなしにしない） */
  const UNPAID_HOLD_MAX_MS = 6 * 3600 * 1000;
  // 取り消し（成立しなかったレース。管理の「返還」の v4 版）: まだ渡していない当たりは void。渡した当たりはそのまま（参加無料なので返すものはない）
  function voidPlan(payouts) { const voids = [], kept = []; (payouts || []).forEach((p) => { if (p.status === 'unpaid') voids.push(p); else if (p.status === 'paid') kept.push(p); }); return { voids, kept, voided: voids.reduce((a, p) => a + p.amount, 0) }; }
  /* 集計の 1 行（営業日・店ごと）: races（テストを除くレース数）・votes（票の数＝参加人数）・players（会計番号の数）・target（当選額の目標）・paid（当選額）・
     claimed（渡した額）・expired（期限切れ）・unclaimed（まだ渡していない額）・payRate（当選額 ÷ 目標） */
  function statRow(x, claimed) {
    x = x || {}; const n = (k) => Number(x[k]) || 0;
    const row = { races: n('races'), votes: n('votes'), players: x.bills ? Object.keys(x.bills).length : n('players'), target: n('target'), paid: n('paid'), claimed: claimed != null ? claimed : n('claimed'), expired: n('expired') };
    row.unclaimed = Math.max(0, row.paid - row.claimed - row.expired);
    row.payRate = row.target ? Math.round(row.paid / row.target * 1000) / 1000 : 0;
    return row;
  }
  // 1 レースの目標（集計用）: 全店の合計なら目標そのまま、店ごとなら目標 × 票のあった店の数
  const raceTargetSum = (target, scope, byStore) => (scope === 'store' ? (Number(target) || 0) * Math.max(1, Object.keys(byStore || {}).length) : Number(target) || 0);

  /* ---------- 投票が始まったら、テレビのゲームを DERBY に（2026-10-20 オーナー決定） ----------
     「レースの時刻にテレビが SLOT なら自動で DERBY にする（投票が始まる時刻。SLOT で遊んでいる途中なら終わってから）。レースのあとも DERBY のまま」。
     races: レースの一覧、stores: [{ id, settings }]、t: 今。返り値 [{ raceId, stores: [SLOT から DERBY に変える店] }]（まだ印 tvAutoAt のないレースだけ）。
     決める係（模擬クラウドはサーバー、Firestore 版は進行役のテレビ）が、店の settings.tvGame と derbySwitch/tv を 'derby' にして、レースに tvAutoAt を書く。
     1 レースにつき 1 回だけ（投票の途中でスタッフが SLOT にしたら、そのレースの間はそのまま。次のレースの投票の始まりでまた DERBY）。
     SLOT で遊んでいる途中かどうかは、casa SLOT のテレビ（js/tvswitch.js）が見て、終わってから移る（回転中・CREDIT 残り・設定画面の間は移らない） */
  function tvAutoPlan(races, stores, t) {
    const out = [];
    (races || []).forEach((r) => {
      if (!r || r.tvAutoAt || r.status !== 'upcoming' || !(t >= voteWindow(r).openAt && t < r.closeAt)) return;
      out.push({ raceId: r.id, stores: (stores || []).filter((s) => s && s.id && visibleTo(r, s.id) && tvGameOf(s.settings) !== 'derby').map((s) => s.id) });
    });
    return out;
  }

  /* ---------- スタッフの「この店だけテストレース」 ----------
     v4: 投票は 60 秒（TEST_RACE.voteSec）。押した時刻から startIn 秒後に発走（60〜600。決まりの範囲）。投票の始まりは発走の 60 秒前（startIn が 60 なら押してすぐ）。
     店のテレビが SLOT のときは、切り替えのお願い（switchSec 120 秒）＝テレビが来るのを待ってから作る（来た時刻から quickSec）。当たりは払わない・集計に入れない */
  /* waitSec 8: 連打よけだけ（2026-10-25 オーナー「テストレースは何度でも走らせられるように」。以前は 180 秒。v2/firestore.rules の derbyTestReq と同じ数） */
  const TEST_RACE = { startIn: 120, quickSec: 60, switchSec: 120, minSec: 60, maxSec: 600, voteSec: 60, payout: 30000, waitSec: 8, staleSec: 600, deciderWaitSec: 300, tvWaitSec: 300, tvGraceSec: 20, tvSeenDays: 14 };
  function testTvWait(tvs, store, reqAt, t) {
    const mine = (tvs || []).filter((x) => x && x.store === store && x.kind === 'casatv' && Number(x.at) > t - TEST_RACE.tvSeenDays * DAY);
    if (!mine.length) return null;
    return mine.some((x) => Number(x.at) >= reqAt) ? 'arrived' : 'waiting';
  }
  const testRaceId = (store, reqAtMs) => 'x-' + Math.round(reqAtMs).toString(36) + 'test-' + store;
  const testStartIn = (v) => Math.max(TEST_RACE.minSec, Math.min(TEST_RACE.maxSec, Math.round(Number(v) || TEST_RACE.startIn)));
  // テストのレースの時間: { voteSec: 60（発走までが短ければその秒数）, startIn }。closeLeadSec のぶん発走を後ろへ
  function testStages(startIn, tuning) {
    const T = tuningOf(tuning), lead = Math.max(0, Number(T.closeLeadSec) || 0), sec = Math.min(TEST_RACE.maxSec, Math.max(testStartIn(startIn), Math.ceil(lead + 10)));
    return { voteSec: Math.min(TEST_RACE.voteSec, Math.max(10, sec - lead)), startIn: sec };
  }
  /* レースが「ふさいでいる」時間 ＝ 投票の始まり〜結果の発表（revealAt）まで。結果の画面（resultSec。既定 5 分）はふさがない
     （2026-10-25 オーナー「テストレースは何度でも走らせられるように。今、終わると押せなくなっている」。テレビは投票が始まれば結果の画面を閉じて投票の画面にする＝tv.js の decide） */
  function raceSpan(r, T) {
    const start = r.openAt != null ? r.openAt : r.at - T.voteSec * 1000;
    const end = r.revealAt || (r.runAt || r.at) + 60000 + T.postSec * 1000;
    return [start, end];
  }
  // 新しいテストレースがふさぐ時間: 今〜（発走 sec 秒後 ＋ ゲート ＋ 走り 60 秒 ＋ 結果まで postSec）
  // テストレースがテレビをふさぐ時間 [始まり, 終わり]（testRaceBusy と同じ式。casa BOAT との被りの確かめ用 2026-11-20）
  function testRaceSpan(t, startIn, tuning) { const T = tuningOf(tuning), gate = T.scenes && T.scenes.gate === false ? 0 : T.gateSec; return [t, t + (testStartIn(startIn) + gate + 60 + T.postSec) * 1000]; }
  function testRaceBusy(races, store, t, startIn, tuning, rules) {
    const T = tuningOf(tuning), sec = testStartIn(startIn);
    const gate = T.scenes && T.scenes.gate === false ? 0 : T.gateSec, end = t + (sec + gate + 60 + T.postSec) * 1000;
    const hit = (s, e) => s < end && e > t;
    for (const r of races || []) { if (!visibleTo(r, store) || r.status === 'void') continue; const [s, e] = raceSpan(r, T); if (hit(s, e)) return { reason: 'busy', raceId: r.id, at: r.at }; }
    const have = new Set((races || []).map((r) => r.id));
    for (const e of scheduleAround(t, rules || [])) {
      if (have.has(e.id) || (e.storeId && e.storeId !== store)) continue;
      const s = e.at - T.voteSec * 1000, en = e.at + (gate + 60 + T.postSec) * 1000;
      if (hit(s, en)) return { reason: 'busy', at: e.at };
    }
    return null;
  }

  /* テレビのゲームの切り替え: 店の設定 settings.tvGame（'slot' | 'derby'、既定 'slot'）。Firestore 版は derbySwitch/tv（誰でも読める 1 件）にも写す */
  const TV_GAMES = ['slot', 'derby'];
  const tvGameOf = (settings) => (settings && settings.tvGame === 'derby' ? 'derby' : 'slot');
  function tvSwitchDoc(stores) { const o = {}; (stores || []).forEach((s) => { if (s && s.id) o[s.id] = tvGameOf(s.settings); }); return o; }
  /* テレビの画質: 'min' ＝最もなめらか（演出なし。2026-10-28 さらになめらかでもカクカクするテレビ向け）・'lite' ＝さらになめらか（最軽量。2026-10-28 動きが重いテレビ向け）・'auto' ＝なめらか優先・'' ＝標準・'max' ＝きれい優先 */
  const TV_QUALITIES = ['min', 'lite', 'auto', '', 'max'];
  function tvQualityOf(settings) { const q = settings && settings.tvQuality; return q === 'min' || q === 'lite' || q === 'auto' || q === 'max' ? q : ''; }
  /* 最もなめらか（'min'）のときに会場から削るもの（2026-10-29 オーナー: 店ごとに管理画面で選ぶ）: settings.tvStrip = { crowd, signs, props, trees, buildings, backdrop }（true ＝削る）。
     無い・形がちがうときは A 案（観客・看板・小物を削る。木・建物・背景は残す）。テレビへは 1 文字ずつの記号で渡す（c s p t b k。何も削らないときは '-'） */
  const TV_STRIP_KEYS = ['crowd', 'signs', 'props', 'trees', 'buildings', 'backdrop'], TV_STRIP_CH = { crowd: 'c', signs: 's', props: 'p', trees: 't', buildings: 'b', backdrop: 'k' };
  const TV_STRIP_A = { crowd: true, signs: true, props: true, trees: false, buildings: false, backdrop: false };
  const TV_STRIP_B = { crowd: true, signs: true, props: true, trees: true, buildings: true, backdrop: true };
  function tvStripOf(settings) { const v = settings && settings.tvStrip, o = {}; TV_STRIP_KEYS.forEach((k) => { o[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof v[k] === 'boolean' ? v[k] : TV_STRIP_A[k]; }); return o; }
  function tvStripCode(strip) { const o = tvStripOf({ tvStrip: strip }); return TV_STRIP_KEYS.filter((k) => o[k]).map((k) => TV_STRIP_CH[k]).join('') || '-'; }
  const PW_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  function genTvPassword(rand, len) {
    len = len || 20; const lim = 256 - (256 % PW_CHARS.length); let s = '';
    while (s.length < len) { const b = rand(len * 2); for (let i = 0; i < b.length && s.length < len; i++) if (b[i] < lim) s += PW_CHARS[b[i] % PW_CHARS.length]; }
    return s;
  }
  // 決まった id（同じレース・同じ票ならいつも同じ。決める係がやり直しても二重にならない）
  /* 当たりの id（derbyPayouts の id・受け取りの QR）。2026-12-05 セキュリティ: 新しい計算のレース（Outcome.keyedFor）は HMAC-SHA256(鍵 salt) の 64 ビット。
     前は FNV の 32 ビット 2 つで、自分の当たりの id から salt を読み終えた所の中身を逆にたどれた（→ 先のレースの種が分かった）。前のレースは今までどおり（同じ id になる） */
  function pidFor(Outcome, salt, raceId, vid, kind) {
    const k = kind || 'win';
    if (Outcome && typeof Outcome.keyedWords === 'function' && typeof Outcome.keyedFor === 'function' && Outcome.keyedFor(raceId)) { const w = Outcome.keyedWords(salt, [raceId, vid, k, 'pid'], 2); return 'p' + w[0].toString(36) + w[1].toString(36); }
    return 'p' + Outcome.hash(salt, raceId, vid, k).toString(36) + Outcome.hash(k, vid, raceId, salt).toString(36);
  }

  return { askOf, askOn, cleanAsk, askState, ASK_MAX, stampReport, STAMP_LAUNCH, TEST_RACE, testRaceId, testStartIn, testStages, testRaceBusy, testRaceSpan, testTvWait, STAKE, MONEY_PER_TICKET, roundAmount, sumBill, statRow, raceTargetSum, JST, DAY, RUN_LEAD_MS, LATE_CAP_MS, DEFAULT_TUNING, PUBLIC_TUNING_KEYS, LEGACY_TUNING_KEYS, SHIFT_UP_MAX, SHIFT_DOWN_MAX, VOTE_SEC_MIN, VOTE_SEC_MAX,
    err, dateStr, dayStart, weekday, hhmm, fmtTime, fmtBizTime, compact, bizDate, bizDay, expireAtFor,
    isHoliday, holidayName, dayKind, RULE_KINDS, RULE_PRIORITY,
    ruleTimes, ruleSlots, ruleMatches, expandDate, scheduleAround, normalizeRules, cleanBigNames, saveBigNames, bigNameOf, bigPatch, nextBigRace, BIG_NAME_MAX, BIG_LOOK_DAYS, storeIdsOf, cleanStoreIds, notMyStore, publicRules, publicSchedule, revoteRaces, minGapSec, tuningOf, mergeTuning, publicTuning, modeNow, settingsFor, HORSE_LOOKS, HORSE_LOOK_GRACE_MS, horseLookFor,
    HORSE_TYPES, HORSE_COATS, HORSES_MIN, HORSES_MAX, horseName, horseNameErr, cleanHorses, horsesOf, horsePool, FRESH_RACES, recentHorseNames, freshPick,
    tuneOf, engineRace, raceBase, oddsFor, buildRace, visibleTo, canVote, currentRaceFor, openRaceFor, popularCombos, publicRace, stateFor, todayRaces, voteWindow, votingOpen, manualStages,
    BILL_RE, cleanBill, cleanNick, cleanPair, cleanVote, voteId, parseVoteId, baseVid, comboOf, countVotes, BPT_PER_TICKET, TICKETS_MAX, EXTRA_MAX, BPT_MAX, bptBackSpent, bptBackSplit, extraVid, isExtra, bptBalance, bptWeek, BPT_WEEK0, extraCount, extraLeft, bptBackPlan, ticketsOf, secondOk, bonusKey, bonusDevKey, bonusDeviceOk, bonusOk, devicePlan, stampOf, stampResult, stampGain, stampsForRace, stampBalance, stampAward, STAMP_HIST, mergeWinners, parseCode, voteView, payFor, payoutView, sortWins,
    effectiveCap, decideRace, ownerOf, shortDev, maxBillsOf, billsByOwner, manyBillOwners, NOREPEAT_MAX, NOREPEAT_DEFAULT, NOREPEAT_LOOKBACK_MS, NOREPEAT_PAGE_EXTRA, NOREPEAT_PAGES, noRepeatOf, recentRaces, recentWinners, bigStoreOf, abuseReport, winnersView, winnersFrom, unpaidByStore, UNPAID_HOLD_MAX_MS, voidPlan, pidFor, tvAutoPlan, deciderStall, deciderStallText, DECIDER_STALE_MS, DECIDER_MISS_MS,
    CUE_KEYS, DEFAULT_CUES, cuesOf, cuesFor, withoutCues, publicResult, publicTune, shiftOnOf, comboRanks, publicParticipants, WIN_CAP_DAY, winCapped, winOwners, billKey, isLineUid, lineGateOf, DEFAULT_INCIDENT, SCRATCH_EXTRA_SEC, incidentTuning, incidentFor,
    TV_GAMES, tvGameOf, tvSwitchDoc, TV_QUALITIES, tvQualityOf, TV_STRIP_KEYS, TV_STRIP_A, TV_STRIP_B, tvStripOf, tvStripCode, PW_CHARS, genTvPassword };
});
