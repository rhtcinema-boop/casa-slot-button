/* クラウド同期（店舗 ⇄ マスター）。
   window.CASA_CLOUD が Firebase の設定オブジェクトなら Firebase（Firestore + Auth）を使う。
   'local' なら同じブラウザの localStorage を疑似クラウドとして使う（動作確認用。別端末とは同期しない）。
   未設定なら無効（今までどおり端末内だけで動く1台運用）。

   データの形:
     stores/{storeId}   { name, pin:{salt,hash}, presetIds:[..], activePresetId, logoutAt, lastSeen, deviceVersion, updateAt }
                        … updateAt = マスターが「全店舗をいますぐアップデート」を押した時刻（端末はこれが新しくなったら、すぐ新しい版を確認する）
     presets/{presetId} { name, probs, limits, updatedAt, color }  … color = 端末に出すプリセット名の色
     stores/{storeId}/plays/{id} { ts, stage, value, key, playNo, presetId }
     stores/{storeId}/days/{yyyymmdd} { plays, awarded, wins }   … 営業日（リセット時刻区切り）ごとの集計
     feed/{id}          { ts, value, storeId, store }  … 配当履歴（全店舗）。当たりが出るたびに1件。どの店舗の端末も読める */
const Cloud = (function () {
  'use strict';
  const cfg = window.CASA_CLOUD || null;
  const enabled = !!cfg;
  const isLocal = cfg === 'local';
  let db = null, auth = null, readyP = null;

  /* ---------- Firebase SDK の読み込み（使うときだけ） ---------- */
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src)); document.head.appendChild(s); });
  }
  async function initFirebase() {
    for (const f of ['firebase-app-compat.js', 'firebase-auth-compat.js', 'firebase-firestore-compat.js']) await loadScript(SDK + f);
    /* global firebase */
    if (!firebase.apps.length) firebase.initializeApp(cfg);
    auth = firebase.auth();
    db = firebase.firestore();
    try { await db.enablePersistence({ synchronizeTabs: true }); } catch (e) { /* 複数タブなどで不可でも動く */ }
    if (!auth.currentUser) await auth.signInAnonymously();
    // ログイン直後は Firestore 側にトークンが渡る前に読みにいくと権限エラーになるので、トークンを取ってひと呼吸おく
    try { await auth.currentUser.getIdToken(); } catch (e) { /* noop */ }
    await new Promise((res) => setTimeout(res, 400));
  }
  /* 権限エラー（ログイン直後の取りこぼし）は1回だけやり直す */
  async function retry(fn) {
    try { return await fn(); }
    catch (e) { if (e && e.code === 'permission-denied') { await new Promise((res) => setTimeout(res, 1200)); return fn(); } throw e; }
  }
  function ready() {
    if (!enabled) return Promise.reject(new Error('cloud disabled'));
    if (!readyP) readyP = isLocal ? Promise.resolve() : initFirebase().catch((e) => { readyP = null; throw e; }); // b79: 失敗したら覚えない（次の ready() でやり直す）
    return readyP;
  }

  /* ---------- ローカル模擬（localStorage） ---------- */
  const LKEY = 'casa-cloud-local';
  function lread() { try { return JSON.parse(localStorage.getItem(LKEY)) || { stores: {}, presets: {}, plays: {}, days: {} }; } catch (e) { return { stores: {}, presets: {}, plays: {}, days: {} }; } }
  function lwrite(d) { localStorage.setItem(LKEY, JSON.stringify(d)); }
  const lid = () => Math.random().toString(36).slice(2, 10);
  function lwatch(getter, cb) { // 1秒ごとに見て、変わっていたら通知（別タブの更新も拾う）
    let last = null;
    const tick = () => { const v = JSON.stringify(getter()); if (v !== last) { last = v; cb(JSON.parse(v)); } };
    tick();
    const iv = setInterval(tick, 1000);
    return () => clearInterval(iv);
  }

  /* ---------- 共通 API ---------- */
  const now = () => Date.now();
  /* 2026-12-05 守り: 未来の時刻の書き込み（誰でも書ける所に入れられたもの）で「新しい順 n 件」が埋まり、本物が届かなくなるのを防ぐ。
     ふだんは今までと同じ問い合わせ。AHEAD_MS より先の時刻のものは呼ぶ側に渡さない（端末の時計が遅れていても本物を捨てないよう、幅は 60 分。2026-12-05 見直し 2 回目）。
     配当履歴（watchFeed）: 先の時刻の行が届いたら、それ以降は「いま＋余裕」までに区切った問い合わせに切り替え、6 時間ごとに付け直す。
     紙幣・指示（watchNewest）: ふだんの問い合わせはそのまま。届いた 5 件に「いま＋30 秒」より先のものがあるときだけ、「いま＋30 秒まで」の見張りを足して 30 秒ごとに付け直す */
  const AHEAD_MS = 60 * 60 * 1000;
  const tsOk = (t) => typeof t === 'number' && isFinite(t) && t <= now() + AHEAD_MS;
  const dayKey = (ts, resetHour) => { const d = new Date(Engine.windowStart(ts, resetHour)); return d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) + ('0' + d.getDate()).slice(-2); };

  async function listStores() {
    await ready();
    if (isLocal) { const d = lread(); return Object.keys(d.stores).map((id) => ({ id, name: d.stores[id].name })).sort((a, b) => a.name.localeCompare(b.name, 'ja')); }
    const q = await retry(() => db.collection('stores').get());
    return q.docs.map((x) => ({ id: x.id, name: x.data().name || '' })).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  }
  async function getStore(id) {
    await ready();
    if (isLocal) { const s = lread().stores[id]; return s ? Object.assign({ id }, s) : null; }
    const d = await retry(() => db.collection('stores').doc(id).get());
    return d.exists ? Object.assign({ id }, d.data()) : null;
  }
  /* 1 つのドキュメントの見張り（b75）。onSnapshot がエラーで止まったら（ログイン直後の権限エラー、決まりの変更など）、少し待って張り直す。
     エラーのときは cb を呼ばない（「店舗が消えた」扱いにしないため）。返り値を呼ぶと見張りをやめる */
  function watchDoc(ref, cb) {
    let un = null, dead = false, delay = 1500;
    const attach = () => {
      if (dead) return;
      try {
        un = ref.onSnapshot((d) => { delay = 1500; cb(d); }, () => { un = null; if (!dead) setTimeout(attach, delay); delay = Math.min(delay * 2, 30000); });
      } catch (e) { un = null; if (!dead) setTimeout(attach, delay); delay = Math.min(delay * 2, 30000); }
    };
    attach();
    return () => { dead = true; if (un) { try { un(); } catch (e) { /* noop */ } un = null; } };
  }
  /* 店舗ドキュメントの変更を監視。cb(store|null)。null は「店舗が消えた」ときだけ（接続の失敗では呼ばない） */
  function watchStore(id, cb) {
    let un = null, dead = false;
    ready().then(() => {
      if (dead) return;
      if (isLocal) { un = lwatch(() => { const s = lread().stores[id]; return s ? Object.assign({ id }, s) : null; }, cb); return; }
      un = watchDoc(db.collection('stores').doc(id), (d) => cb(d.exists ? Object.assign({ id }, d.data()) : null));
    }).catch(() => { /* 接続できない: 見張りなしで動く（店舗が消えた扱いにはしない） */ });
    return () => { dead = true; if (un) un(); };
  }
  async function getPreset(id) {
    await ready();
    if (isLocal) { const p = lread().presets[id]; return p ? Object.assign({ id }, p) : null; }
    const d = await retry(() => db.collection('presets').doc(id).get());
    return d.exists ? Object.assign({ id }, d.data()) : null;
  }
  /* プリセットの変更を監視（配布されたものだけ）。返り値を呼ぶと見張りをやめる。null は「プリセットが消えた」ときだけ */
  function watchPreset(id, cb) {
    let un = null, dead = false;
    ready().then(() => {
      if (dead) return;
      if (isLocal) { un = lwatch(() => { const p = lread().presets[id]; return p ? Object.assign({ id }, p) : null; }, cb); return; }
      un = watchDoc(db.collection('presets').doc(id), (d) => cb(d.exists ? Object.assign({ id }, d.data()) : null));
    }).catch(() => { /* 接続できない: 見張りなし */ });
    return () => { dead = true; if (un) un(); };
  }
  async function listPresets() {
    await ready();
    if (isLocal) { const d = lread(); return Object.keys(d.presets).map((id) => Object.assign({ id }, d.presets[id])); }
    const q = await retry(() => db.collection('presets').get());
    return q.docs.map((x) => Object.assign({ id: x.id }, x.data()));
  }
  /* 店舗側: いま使うプリセットを選ぶ／生存報告 */
  async function updateStoreFields(id, fields) {
    await ready();
    if (isLocal) { const d = lread(); if (d.stores[id]) Object.assign(d.stores[id], fields); lwrite(d); return; }
    await retry(() => db.collection('stores').doc(id).update(fields));
  }
  /* 店舗側: プレイ結果を送る（圏外なら SDK が溜めて後で送る） */
  async function pushPlay(storeId, play, resetHour) {
    await ready();
    const day = dayKey(play.ts, resetHour), win = play.value > 0 || (play.text && play.win) ? 1 : 0; // 文字の当たり（2026-10-31）: 金額は 0 のまま、当たりの数にだけ数える
    if (isLocal) {
      const d = lread();
      (d.plays[storeId] = d.plays[storeId] || []).push(play);
      if (d.plays[storeId].length > 500) d.plays[storeId].splice(0, d.plays[storeId].length - 500);
      const days = d.days[storeId] = d.days[storeId] || {};
      const x = days[day] = days[day] || { plays: 0, awarded: 0, wins: 0 };
      x.plays += 1; x.awarded += play.value; x.wins += win;
      lwrite(d);
      return;
    }
    const inc = firebase.firestore.FieldValue.increment;
    const ref = db.collection('stores').doc(storeId);
    ref.collection('plays').add(play).catch(() => {});
    ref.collection('days').doc(day).set({ plays: inc(1), awarded: inc(play.value), wins: inc(win) }, { merge: true }).catch(() => {});
  }

  /* 配当履歴（全店舗）: 当たりの結果が画面に出たときに1件足す。
     番号は「店舗＋時刻」で決める（同じ当たりをもう一度送っても増えない。すでにある番号への上書きは決まりで断られるだけ） */
  const feedId = (storeId, ts) => storeId + '_' + ts;
  const feedDoc = (storeId, storeName, win) => ({ ts: win.ts, value: win.value, storeId, store: String(storeName || '').slice(0, 30) });
  async function pushWin(storeId, storeName, win) {
    await ready();
    const doc = feedDoc(storeId, storeName, win);
    if (isLocal) { const d = lread(); d.feed = (d.feed || []).filter((x) => !(x.storeId === storeId && x.ts === doc.ts)); d.feed.push(doc); d.feed.sort((a, b) => a.ts - b.ts); if (d.feed.length > 600) d.feed.splice(0, d.feed.length - 600); lwrite(d); return; }
    db.collection('feed').doc(feedId(storeId, doc.ts)).set(doc).catch(() => {});
  }
  /* これまでの当たり（端末に残っている履歴）を、全店舗の配当履歴にまとめて入れる（端末ごとに1回）。送れた件数を返す */
  async function pushWins(storeId, storeName, wins) {
    await ready();
    let ok = 0;
    for (const w of wins) {
      if (isLocal) { await pushWin(storeId, storeName, w); ok++; continue; }
      const doc = feedDoc(storeId, storeName, w);
      try { await db.collection('feed').doc(feedId(storeId, doc.ts)).set(doc); ok++; } catch (e) { if (e && e.code !== 'permission-denied') throw e; /* すでに入っている当たり */ }
    }
    return ok;
  }
  /* 配当履歴（全店舗）を新しい順に n 件、見張る。cb(list)。読めないとき（データベースの決まりが古い・圏外など）は cb(null)
     → 呼ぶ側は端末内の履歴（自店ぶん）に戻す。返り値を呼ぶと見張りをやめる */
  const FEED_ROLL_MS = 6 * 60 * 60 * 1000; // 未来の時刻の行が見つかったあとの、区切りの付け直しの間隔（読み直しの回数を抑える。今日の当たりは 2,000 件読むので 6 時間に 1 回）
  function watchFeed(n, cb, since) { // since（ms）を渡すと、その時刻以降だけを取る（b105）。エラーのときは cb(null) を出して、待ってから張り直す
    let un = null, dead = false, delay = 2000, bounded = false, roll = 0;
    const handle = (list) => { // 2026-12-05: 未来の時刻の行は渡さない。見つかったら区切った問い合わせに切り替える
      if (!bounded && list.some((x) => x && !tsOk(x.ts))) { bounded = true; setTimeout(attach, 0); }
      cb(list.filter((x) => x && tsOk(x.ts)));
    };
    const attach = () => {
      if (dead) return;
      clearTimeout(roll);
      ready().then(() => {
        if (dead) return;
        const old = un, upper = bounded ? now() + AHEAD_MS + FEED_ROLL_MS : null;
        if (isLocal) un = lwatch(() => (lread().feed || []).filter((f) => (!since || f.ts >= since) && (upper === null || f.ts <= upper)).sort((a, b) => b.ts - a.ts).slice(0, n), handle);
        else {
          let q = db.collection('feed'); if (since) q = q.where('ts', '>=', since); if (upper !== null) q = q.where('ts', '<=', upper); q = q.orderBy('ts', 'desc').limit(n);
          const me = q.onSnapshot((s) => { delay = 2000; handle(s.docs.map((x) => x.data())); }, () => { if (un === me) un = null; cb(null); if (!dead) setTimeout(attach, delay); delay = Math.min(delay * 2, 30000); });
          un = me;
        }
        if (old) { try { old(); } catch (e) { /* noop */ } }
        if (bounded) roll = setTimeout(attach, FEED_ROLL_MS);
      }).catch(() => { cb(null); if (!dead) setTimeout(attach, delay); delay = Math.min(delay * 2, 30000); });
    };
    attach();
    return () => { dead = true; clearTimeout(roll); if (un) un(); };
  }
  /* 2026-12-05: 紙幣・指示の見張り（新しい順に最大 5 件。ふだんは今までと同じ問い合わせ・同じ読む量）。
     届いた 5 件に「いま＋30 秒」より先のものがあるとき（少し先の時刻の書き込みで 5 件を埋められたとき）だけ、「いま＋30 秒まで」に区切った見張りを足し、
     30 秒ごとに付け直す（先のものが 5 件から消えたらやめる）。2 つの見張りの結果は ID でまとめ、新しい順で渡す。AHEAD_MS より先のものは渡さない */
  const NEAR_MS = 30 * 1000;
  function watchNewest(coll, storeId, since, cb) {
    let unMain = null, unNear = null, dead = false, nearT = 0, mainList = [], nearList = [];
    const listen = (upper, fn) => {
      if (isLocal) return lwatch(() => ((lread()[coll] || {})[storeId] || []).filter((x) => x.ts > since && (upper === null || x.ts <= upper)).sort((a, b) => b.ts - a.ts).slice(0, 5), fn);
      let q = db.collection('stores').doc(storeId).collection(coll).where('ts', '>', since); if (upper !== null) q = q.where('ts', '<=', upper);
      return watchDoc(q.orderBy('ts', 'desc').limit(5), (s) => fn(s.docs.map((x) => Object.assign({ id: x.id }, x.data()))));
    };
    const emit = () => {
      const seen = {}, out = [];
      mainList.concat(nearList).forEach((x) => { if (x && tsOk(x.ts) && !seen[x.id]) { seen[x.id] = true; out.push(x); } });
      cb(out.sort((a, b) => b.ts - a.ts));
    };
    const ahead = () => mainList.some((x) => x && !(typeof x.ts === 'number' && x.ts <= now() + NEAR_MS));
    const near = () => {
      clearTimeout(nearT);
      if (dead) return;
      const old = unNear;
      if (!ahead()) { unNear = null; nearList = []; if (old) { try { old(); } catch (e) { /* noop */ } } return; }
      unNear = listen(now() + NEAR_MS, (l) => { nearList = l; emit(); });
      if (old) { try { old(); } catch (e) { /* noop */ } }
      nearT = setTimeout(near, NEAR_MS);
    };
    ready().then(() => { if (!dead) unMain = listen(null, (l) => { mainList = l; emit(); if (!unNear && ahead()) near(); }); }).catch(() => { /* 接続できない: 見張りなし */ });
    return () => { dead = true; clearTimeout(nearT); if (unMain) unMain(); if (unNear) unNear(); };
  }

  /* ---------- スマホの紙幣（b83） ----------
     stores/{storeId}/inserts/{id} { ts, phone, seq, state, ackAt, reason }
       … スマホが紙幣をスライドすると 1 件作る（state: 'new'）。端末が受け取ったら state を 'ok'（回す）か 'busy'（ゲーム中で受け付けない）にする */
  /* b105: 紙幣の 1 件を、ID を先に決めてから送る。戻り値 { id, sent }。sent は書き込みが終わったら解決する（圏外でも id はすぐ分かるので、返事を待ち続けられる） */
  async function pushInsertNow(storeId, data) {
    await ready();
    const doc = { ts: data.ts || now(), phone: String(data.phone || '').slice(0, 40), seq: Number(data.seq) || 0, state: 'new' };
    if (data.check) doc.check = String(data.check).slice(0, 20);
    if (data.stage) doc.stage = Math.max(1, Math.min(3, Math.round(Number(data.stage)) || 1)); // b107: 始めるステージ
    if (isLocal) { const id = await pushInsert(storeId, data); return { id, sent: Promise.resolve() }; }
    const ref = db.collection('stores').doc(storeId).collection('inserts').doc();
    return { id: ref.id, sent: ref.set(doc) };
  }
  async function pushInsert(storeId, data) {
    await ready();
    const doc = { ts: data.ts || now(), phone: String(data.phone || '').slice(0, 40), seq: Number(data.seq) || 0, state: 'new' };
    if (data.check) doc.check = String(data.check).slice(0, 20); // b97: 会計番号（スマホで入力）
    if (data.stage) doc.stage = Math.max(1, Math.min(3, Math.round(Number(data.stage)) || 1)); // b107
    if (isLocal) { const d = lread(); const id = lid(); (d.inserts = d.inserts || {}); (d.inserts[storeId] = d.inserts[storeId] || []).push(Object.assign({ id }, doc)); if (d.inserts[storeId].length > 50) d.inserts[storeId].splice(0, d.inserts[storeId].length - 50); lwrite(d); return id; }
    const r = await db.collection('stores').doc(storeId).collection('inserts').add(doc);
    return r.id;
  }
  /* 端末側: 新しい投入を見張る。cb(list)… ts が since より新しいもの、新しい順（最大 5 件） */
  function watchInserts(storeId, since, cb) { return watchNewest('inserts', storeId, since, cb); } // 2026-12-05: 未来の時刻のものを飛ばす（watchNewest）
  async function ackInsert(storeId, id, fields) {
    await ready();
    if (isLocal) { const d = lread(); const list = (d.inserts || {})[storeId] || []; const x = list.find((y) => y.id === id); if (x) Object.assign(x, fields); lwrite(d); return; }
    await db.collection('stores').doc(storeId).collection('inserts').doc(id).update(fields);
  }
  /* スマホ側: 自分の投入がどうなったかを見張る。cb(doc|null) */
  function watchInsert(storeId, id, cb) {
    let un = null, dead = false;
    ready().then(() => {
      if (dead) return;
      if (isLocal) { un = lwatch(() => (((lread().inserts || {})[storeId] || []).find((x) => x.id === id) || null), cb); return; }
      un = watchDoc(db.collection('stores').doc(storeId).collection('inserts').doc(id), (d) => cb(d.exists ? Object.assign({ id }, d.data()) : null));
    }).catch(() => cb(null));
    return () => { dead = true; if (un) un(); };
  }

  /* ---------- スマホからの指示（b91） ----------
     stores/{storeId}/cmds/{id} { ts, phone, type, data, state, ackAt, reason }
       … type: 'preset' {id} / 'statsReset' / 'volume' {v} / 'update' / 'logout'。端末が実行して state を 'ok' か 'error' にする */
  async function pushCmd(storeId, data) {
    await ready();
    const doc = { ts: data.ts || now(), phone: String(data.phone || '').slice(0, 40), type: String(data.type || '').slice(0, 20), data: data.data || {}, state: 'new' };
    if (isLocal) { const d = lread(); const id = lid(); (d.cmds = d.cmds || {}); (d.cmds[storeId] = d.cmds[storeId] || []).push(Object.assign({ id }, doc)); if (d.cmds[storeId].length > 50) d.cmds[storeId].splice(0, d.cmds[storeId].length - 50); lwrite(d); return id; }
    const r = await db.collection('stores').doc(storeId).collection('cmds').add(doc);
    return r.id;
  }
  function watchCmds(storeId, since, cb) { return watchNewest('cmds', storeId, since, cb); } // 2026-12-05: 未来の時刻のものを飛ばす（watchNewest）
  async function ackCmd(storeId, id, fields) {
    await ready();
    if (isLocal) { const d = lread(); const list = (d.cmds || {})[storeId] || []; const x = list.find((y) => y.id === id); if (x) Object.assign(x, fields); lwrite(d); return; }
    await db.collection('stores').doc(storeId).collection('cmds').doc(id).update(fields);
  }
  function watchCmd(storeId, id, cb) {
    let un = null, dead = false;
    ready().then(() => {
      if (dead) return;
      if (isLocal) { un = lwatch(() => (((lread().cmds || {})[storeId] || []).find((x) => x.id === id) || null), cb); return; }
      un = watchDoc(db.collection('stores').doc(storeId).collection('cmds').doc(id), (d) => cb(d.exists ? Object.assign({ id }, d.data()) : null));
    }).catch(() => cb(null));
    return () => { dead = true; if (un) un(); };
  }

  /* ---------- マスター用 ---------- */
  async function masterLogin(email, password) {
    await ready();
    if (isLocal) return { email: email || 'local@master' };
    const r = await auth.signInWithEmailAndPassword(email, password);
    return { email: r.user.email };
  }
  function masterUser() { if (isLocal) return { email: 'local@master' }; return auth && auth.currentUser && !auth.currentUser.isAnonymous ? { email: auth.currentUser.email } : null; }
  async function masterLogout() { if (!isLocal && auth) { await auth.signOut(); await auth.signInAnonymously(); } }
  async function saveStore(id, data) {
    await ready();
    if (isLocal) { const d = lread(); id = id || lid(); d.stores[id] = Object.assign({}, d.stores[id] || {}, data); lwrite(d); return id; }
    if (id) { await db.collection('stores').doc(id).update(data); return id; } // update: 渡した項目だけを丸ごと置き換える（set+merge だと中の項目が深く混ざり、消した項目が残る）
    const r = await db.collection('stores').add(Object.assign({ createdAt: now() }, data));
    return r.id;
  }
  async function deleteStore(id) {
    await ready();
    if (isLocal) { const d = lread(); delete d.stores[id]; delete d.plays[id]; delete d.days[id]; lwrite(d); return; }
    await db.collection('stores').doc(id).delete();
  }
  async function savePreset(id, data) {
    await ready();
    data = Object.assign({}, data, { updatedAt: now() });
    if (isLocal) { const d = lread(); id = id || lid(); d.presets[id] = Object.assign({}, d.presets[id] || {}, data); lwrite(d); return id; }
    // b73: set(data, {merge:true}) は中の項目を深く混ぜるので、配当表（probs）や金額ごとの上限（limits.max）で消した金額・書き換えた金額が
    // データベースに残り続けていた（本番の RING で STAGE 3 の合計が 185% になった原因）。update は渡した項目を丸ごと置き換える
    if (id) { await db.collection('presets').doc(id).update(data); return id; }
    const r = await db.collection('presets').add(data);
    return r.id;
  }
  async function deletePreset(id) {
    await ready();
    if (isLocal) { const d = lread(); delete d.presets[id]; lwrite(d); return; }
    await db.collection('presets').doc(id).delete();
  }
  async function listDays(storeId, n) {
    await ready();
    if (isLocal) { const days = lread().days[storeId] || {}; return Object.keys(days).sort().reverse().slice(0, n || 31).map((k) => Object.assign({ day: k }, days[k])); }
    const q = await retry(() => db.collection('stores').doc(storeId).collection('days').orderBy(firebase.firestore.FieldPath.documentId(), 'desc').limit(n || 31).get());
    return q.docs.map((x) => Object.assign({ day: x.id }, x.data()));
  }
  /* 営業日キー（yyyymmdd）の範囲で日別の集計を取る（両端を含む。新しい日が先） */
  async function listDaysRange(storeId, fromKey, toKey) {
    await ready();
    if (isLocal) { const days = lread().days[storeId] || {}; return Object.keys(days).filter((k) => k >= fromKey && k <= toKey).sort().reverse().map((k) => Object.assign({ day: k }, days[k])); }
    const q = await retry(() => db.collection('stores').doc(storeId).collection('days').orderBy(firebase.firestore.FieldPath.documentId()).startAt(fromKey).endAt(toKey).get());
    return q.docs.map((x) => Object.assign({ day: x.id }, x.data())).reverse();
  }
  /* 時刻の範囲（fromTs 以上 toTs 未満）のプレイを、新しい順に最大 n 件 */
  async function listPlaysRange(storeId, fromTs, toTs, n) {
    await ready();
    if (isLocal) { return (lread().plays[storeId] || []).filter((x) => x.ts >= fromTs && x.ts < toTs).reverse().slice(0, n || 200); }
    const q = await retry(() => db.collection('stores').doc(storeId).collection('plays').where('ts', '>=', fromTs).where('ts', '<', toTs).orderBy('ts', 'desc').limit(n || 200).get());
    return q.docs.map((x) => x.data());
  }
  async function listPlays(storeId, n) {
    await ready();
    if (isLocal) { return (lread().plays[storeId] || []).slice().reverse().slice(0, n || 50); }
    const q = await retry(() => db.collection('stores').doc(storeId).collection('plays').orderBy('ts', 'desc').limit(n || 50).get());
    return q.docs.map((x) => x.data());
  }

  /* ---------- ハズレメーター（b101、全店舗共有）: global/meter { enabled, target, superPlays, superPresetId, miss, superLeft, superAt }
     端末はハズレのたびに miss を +1、スーパーモード中のプレイで superLeft を -1。miss が target に届いたら（取引で 1 台だけが）miss=0, superLeft=superPlays にする */
  const METER_DEF = { enabled: false, target: 300, superPlays: 10, superPresetId: null, miss: 0, superLeft: 0, superAt: 0 };
  /* 2026-12-05 守り: global/meter の miss・superLeft・superAt は誰でも書ける。型のおかしい値・ありえない値は信じず、今までの範囲に丸める
     （数でない → 既定値、小数 → 整数、superLeft は 0〜superPlays、miss は 0〜target）。マスターの設定（target・superPlays）もマスター画面の入力の範囲に */
  function meterClean(raw) {
    const m = Object.assign({}, METER_DEF, raw || {});
    const int = (v, d, lo, hi) => (typeof v === 'number' && isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d);
    m.target = int(m.target, 300, 1, 100000);
    m.superPlays = int(m.superPlays, 10, 1, 1000);
    m.miss = int(m.miss, 0, 0, m.target);
    m.superLeft = int(m.superLeft, 0, 0, m.superPlays);
    m.superAt = int(m.superAt, 0, 0, 8640000000000000);
    m.superPresetId = typeof m.superPresetId === 'string' && m.superPresetId ? m.superPresetId : null;
    return m;
  }
  function watchMeter(cb) {
    let un = null, dead = false;
    ready().then(() => {
      if (dead) return;
      if (isLocal) { un = lwatch(() => meterClean(lread().meter), cb); return; }
      un = watchDoc(db.collection('global').doc('meter'), (d) => cb(meterClean(d.exists ? d.data() : {})));
    }).catch(() => { /* 見張りなし */ });
    return () => { dead = true; if (un) un(); };
  }
  async function getMeter() {
    await ready();
    if (isLocal) return meterClean(lread().meter);
    const d = await retry(() => db.collection('global').doc('meter').get());
    return meterClean(d.exists ? d.data() : {});
  }
  async function saveMeter(fields) { // マスター: 設定を書く（無ければ作る）
    await ready();
    if (isLocal) { const d = lread(); d.meter = Object.assign({}, METER_DEF, d.meter || {}, fields); lwrite(d); return; }
    await retry(() => db.collection('global').doc('meter').set(fields, { merge: true }));
  }
  async function bumpMeter(miss, superDelta) { // 端末: ハズレ +1 ／ スーパーモードの残り -1（まとめて 1 回で）
    await ready();
    if (isLocal) { const d = lread(); const m = d.meter = Object.assign({}, METER_DEF, d.meter || {}); m.miss = Math.max(0, (m.miss || 0) + (miss || 0)); m.superLeft = Math.max(0, (m.superLeft || 0) + (superDelta || 0)); lwrite(d); return; }
    const inc = firebase.firestore.FieldValue.increment, f = {};
    if (miss) f.miss = inc(miss);
    if (superDelta) f.superLeft = inc(superDelta);
    await db.collection('global').doc('meter').update(f);
  }
  async function startSuper() { // 端末: 満タンを見つけたら呼ぶ。取引で「まだ満タンのまま」なら 1 台だけが切り替える。戻り値: 切り替えた側なら true
    await ready();
    if (isLocal) { const d = lread(); const m = meterClean(d.meter); d.meter = Object.assign({}, METER_DEF, d.meter || {}); if (!m.enabled || m.superLeft > 0 || (m.miss || 0) < (m.target || 300)) return false; Object.assign(d.meter, { miss: 0, superLeft: m.superPlays || 10, superAt: now() }); lwrite(d); return true; }
    const ref = db.collection('global').doc('meter');
    return db.runTransaction(async (t) => {
      const d = await t.get(ref); const m = meterClean(d.exists ? d.data() : {}); // 2026-12-05: 数でない miss で満タン扱いにならないように
      if (!m.enabled || m.superLeft > 0 || (m.miss || 0) < (m.target || 300)) return false;
      t.update(ref, { miss: 0, superLeft: m.superPlays || 10, superAt: now() });
      return true;
    });
  }
  async function takeSuper() { // b105: 端末: スーパーモードの 1 回分を、抽選の前に取引で確保する（残りが 0 なら false）。全店舗で回数を超えない
    await ready();
    if (isLocal) { const d = lread(); const m = meterClean(d.meter); d.meter = Object.assign({}, METER_DEF, d.meter || {}); if (!m.enabled || !(m.superLeft > 0)) return false; d.meter.superLeft = m.superLeft - 1; lwrite(d); return true; }
    const ref = db.collection('global').doc('meter');
    return db.runTransaction(async (t) => {
      const d = await t.get(ref); const m = meterClean(d.exists ? d.data() : {}); // 2026-12-05: 残りは 0〜superPlays に丸めてから 1 つ使う（ありえない残り数は書き直される）
      if (!m.enabled || !(m.superLeft > 0)) return false;
      t.update(ref, { superLeft: m.superLeft - 1 });
      return true;
    });
  }
  return { enabled, isLocal, ready, pushInsertNow, takeSuper, watchMeter, getMeter, saveMeter, bumpMeter, startSuper, listStores, getStore, watchStore, getPreset, watchPreset, listPresets, updateStoreFields, pushPlay, pushWin, pushWins, watchFeed, pushInsert, watchInserts, ackInsert, watchInsert, pushCmd, watchCmds, ackCmd, watchCmd,
    masterLogin, masterUser, masterLogout, saveStore, deleteStore, savePreset, deletePreset, listDays, listPlays, listDaysRange, listPlaysRange, dayKey };
})();
window.Cloud = Cloud;
