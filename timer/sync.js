/* casa TIMER の同期
   2つの形がある。どちらも使い方は同じ:
     TimerSync.watch(id か () => id, state => {...})   … 変わるたびに呼ばれる
     await TimerSync.update(id, (state, now) => {...}) … 最新を読み → 変える → 保存（false を返すと保存しない）
   - Firebase（ふだん）: Firestore casa-derby の casaTimers/<id> = { s: 状態の JSON, at }。店をまたいで同期。
       書けるのは、その店のスタッフ（競馬と同じ「店舗と PIN」の登録 derbyStaff/<uid>）とマスターだけ。
       Fans から取り込んだ今日の大会は casaTimerFans/<店舗> = { s: JSON, at }（Mac の Brave の拡張機能が書く）。
   - この端末だけ（?local=1 か、file: で開いたとき）: localStorage＋BroadcastChannel。確かめ用。
   通信が切れても止まらない仕組み（2026-12-10 オーナー「オフラインでも設定を保存してタイマーだけは回る」）:
     1) 最後に受け取った大会の状態を端末に控える（casaTimerCache:<id>）。開き直しても、通信が無くても、控えから表示して時計は回り続ける
        （時計は「段が始まった時刻」から毎回計算するので、通信が無くても正しく進む）
     2) 通信が無い間の操作は、その画面を開いている間 Firestore がためておき、つながったら送る（端末保存 persistence は画面どうしで取り合うので使わない）
     3) 画面と部品は sw.js が端末に控える（通信が無くても開き直せる）
     4) サーバーとの時刻のずれも控えておき、開き直したときに使う */
(function(){
  const S = {};
  const q = new URLSearchParams(location.search);
  S.local = q.get('local') === '1' || location.protocol === 'file:';
  S.offset = 0;
  S.now = () => Date.now() + S.offset;
  S.storeOf = id => String(id).split('-')[0];

  const cache = {};          // id → 最新の状態
  const CK = id => 'casaTimerCache:' + id;
  const keep = (id, st) => { try { if (st) localStorage.setItem(CK(id), JSON.stringify(st)); } catch (e) {} };
  const kept = id => { try { return JSON.parse(localStorage.getItem(CK(id))); } catch (e) { return null; } };
  try { const o = +localStorage.getItem('casaTimerOffset'); if (isFinite(o) && Math.abs(o) < 864e5) S.offset = o; } catch (e) {}
  // つながっているか（画面の印に使う）
  S.online = navigator.onLine;
  const onl = []; S.onOnline = cb => { onl.push(cb); cb(S.online); };
  const setOn = v => { if (S.online === v) return; S.online = v; onl.forEach(cb => cb(v)); };
  addEventListener('online', () => setOn(true)); addEventListener('offline', () => setOn(false));
  const listeners = [];      // {cur, cb}
  const fire = id => listeners.forEach(l => { if (l.cur() === id) l.cb(cache[id] ? S.load(id) : null); });
  S.load = id => cache[id] ? JSON.parse(JSON.stringify(cache[id])) : null;

  /* ===== この端末だけ ===== */
  if (S.local) {
    const KEY = id => 'casaTimer:' + id;
    const ch = ('BroadcastChannel' in window) ? new BroadcastChannel('casaTimer') : null;
    const read = id => { try { return JSON.parse(localStorage.getItem(KEY(id))); } catch(e){ return null; } };
    const refresh = id => { cache[id] = read(id); fire(id); };
    window.addEventListener('storage', e => { if (e.key && e.key.indexOf('casaTimer:') === 0) refresh(e.key.slice(10)); });
    if (ch) ch.addEventListener('message', e => { if (e.data && e.data.id) refresh(e.data.id); });
    S.ready = Promise.resolve();
    S.watch = function(id, cb){
      const cur = typeof id === 'function' ? id : () => id;
      listeners.push({cur, cb});
      let last = null;
      const follow = () => { const w = cur(); if (w === last) return; last = w; cache[w] = read(w); cb(S.load(w)); };
      follow(); setInterval(follow, 500);
      return () => {};
    };
    S.update = async function(id, fn){
      const st = read(id); const now = S.now();
      if (!st || fn(st, now) === false) return null;
      st.updatedAt = Date.now();
      localStorage.setItem(KEY(id), JSON.stringify(st));
      cache[id] = st; if (ch) ch.postMessage({id}); fire(id);
      return S.load(id);
    };
    S.create = async function(id, st){ st.updatedAt = Date.now(); localStorage.setItem(KEY(id), JSON.stringify(st)); cache[id] = st; if (ch) ch.postMessage({id}); fire(id); };
    S.fans = (store, cb) => { let d = null; try { d = JSON.parse(localStorage.getItem('casaTimerFans:' + store)); } catch(e){} cb(d); return () => {}; };
    S.staff = { check: async () => true, login: async () => true };
    window.TimerSync = S;
    return;
  }

  /* ===== Firebase ===== */
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const CFG = { apiKey: 'AIzaSyDuElvskkcKBs4XisXjTe7-mSxjq3KuswA', authDomain: 'casa-derby.firebaseapp.com', projectId: 'casa-derby', storageBucket: 'casa-derby.firebasestorage.app', messagingSenderId: '431109044793', appId: '1:431109044793:web:dd4a929a82e9603717ebe8' };
  const COL = 'casaTimers', FANS = 'casaTimerFans';
  const loadJs = src => new Promise((ok, ng) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = ng; document.head.appendChild(s); });
  let db = null, auth = null, FV = null;

  S.ready = (async () => {
    if (!window.firebase) { await loadJs(SDK + 'firebase-app-compat.js'); await Promise.all([loadJs(SDK + 'firebase-auth-compat.js'), loadJs(SDK + 'firebase-firestore-compat.js')]); }
    const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(CFG);
    auth = app.auth(); db = app.firestore(); FV = firebase.firestore.FieldValue;
    // Firestore の端末保存（enablePersistence）は使わない: 管理画面は中にテレビの見本を持ち、同じ住所の競馬の画面もあるため、
    // 画面どうしで保存を取り合い「通信できない」扱いになった（2026-12-10 公開先で確認）。通信が無い間の表示は下の控え（casaTimerCache）、
    // 操作は Firestore がその画面を開いている間ためておき、つながったら送る
    await new Promise(r => { const off = auth.onAuthStateChanged(u => { off(); r(u); }); });
    if (!auth.currentUser) await auth.signInAnonymously();
    // サーバーとの時刻のずれ（競馬と同じ: 自分の derbyClock/<uid> に書いて読み戻す）
    try {
      const ref = db.collection('derbyClock').doc(auth.currentUser.uid);
      const t0 = Date.now(); await ref.set({ t: FV.serverTimestamp() }); const s = await ref.get({ source: 'server' }); const t1 = Date.now();
      const st = s.get('t'); if (st) { S.offset = st.toMillis() - (t0 + t1) / 2; try { localStorage.setItem('casaTimerOffset', String(Math.round(S.offset))); } catch (e) {} }
    } catch (e) { /* ずれ 0 のまま */ }
  })();
  // 部品が読めなかった（通信なしで開いた）ら、つながった時に開き直す。それまでは控えで回る
  S.ready.catch(() => { setOn(false); addEventListener('online', () => location.reload()); setTimeout(function again(){ navigator.onLine ? location.reload() : setTimeout(again, 30e3); }, 30e3); });

  const parse = snap => { if (!snap.exists) return null; try { return JSON.parse(snap.get('s')); } catch (e) { return null; } };

  // 見る（大会を切り替えたら見る先も替える）
  S.watch = function(id, cb){
    const cur = typeof id === 'function' ? id : () => id;
    let off = null, watching = null, shown = null;
    const fromKept = () => { const w = cur(); if (w === shown) return; shown = w; if (!cache[w]) { const k = kept(w); if (k) { cache[w] = k; cb(S.load(w)); } } };
    fromKept(); setInterval(fromKept, 500);
    const follow = () => {
      const want = cur(); if (want === watching) return; watching = want;
      if (off) off();
      off = db.collection(COL).doc(want).onSnapshot({ includeMetadataChanges: true }, s => {
        if (!s.metadata.hasPendingWrites) setOn(!s.metadata.fromCache);
        const st = parse(s); if (!st && s.metadata.fromCache) return; // 控えが無いだけなら、手元の控えのまま
        cache[want] = st; keep(want, st); if (cur() === want) cb(S.load(want));
      }, e => console.warn('timer watch', e.code));
    };
    S.ready.then(() => { follow(); setInterval(follow, 500); }, () => {});
    return () => { if (off) off(); };
  };

  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, ng) => setTimeout(() => ng({ timeout: true }), ms))]);
  // 変える（取り合いを避けるため、Firestore の取引で読む→変える→書く）
  S.update = async function(id, fn){
    await S.ready;
    const ref = db.collection(COL).doc(id); let out = null;
    // 通信が無い時：手元の最新に当てて書く（Firestore が端末に溜め、つながったら送る）。取引は通信が要るので使わない
    if (!navigator.onLine || !S.online) {
      const st = S.load(id) || kept(id); if (!st) return null;
      const now = S.now(); if (fn(st, now) === false) return null;
      st.updatedAt = now; cache[id] = st; keep(id, st); fire(id);
      ref.set({ s: JSON.stringify(st), at: FV.serverTimestamp() }).catch(e => console.warn('queued write', e.code));
      return S.load(id);
    }
    await withTimeout(db.runTransaction(async tx => {
      out = null;
      const st = parse(await tx.get(ref)); if (!st) return;
      const now = S.now();
      if (fn(st, now) === false) return;
      st.updatedAt = now; out = st;
      tx.set(ref, { s: JSON.stringify(st), at: FV.serverTimestamp() });
    }), 8000).catch(e => {
      // 8 秒で返事が無い＝通信が細い。二重に当てないよう、ここでは何もしない（取引があとで通れば、見張りで画面に届く）
      if (e && e.timeout) { setOn(false); const er = new Error('通信が遅いので、画面が変わるのを待ってから押し直してください'); er.code = 'slow'; throw er; }
      throw e;
    });
    if (out) { cache[id] = out; keep(id, out); fire(id); }
    return out ? S.load(id) : null;
  };
  S.create = async function(id, st){
    await S.ready; st.updatedAt = S.now();
    await db.collection(COL).doc(id).set({ s: JSON.stringify(st), at: FV.serverTimestamp() });
  };

  // Fans から取り込んだ今日の大会
  S.fans = function(store, cb){
    let off = null;
    S.ready.then(() => { off = db.collection(FANS).doc(store).onSnapshot(s => cb(parse(s)), () => cb(null)); });
    return () => { if (off) off(); };
  };

  // スタッフの登録（競馬と同じ。店舗と PIN が合うときだけ通る）
  S.staff = {
    async check(store){
      await S.ready;
      try { const s = await db.collection('derbyStaff').doc(auth.currentUser.uid).get(); return s.exists && s.get('storeId') === store; } catch (e) { return false; }
    },
    async login(store, pin){
      await S.ready;
      // 競馬と同じ手順: 先に札（derbyStaffTry/<店舗>。PIN の総当たりよけ・30 秒有効）を書いてから登録する
      const uid = auth.currentUser.uid;
      try { await db.collection('derbyStaffTry').doc(store).set({ uid, pin: String(pin), at: FV.serverTimestamp() }); } catch (e) { /* 3 秒以内の書き直しは断られる。登録し直しなら札は要らない */ }
      try { await db.collection('derbyStaff').doc(uid).set({ storeId: store, pin: String(pin), at: Date.now() }); return true; } catch (e) { return false; }
    }
  };

  window.TimerSync = S;
})();
