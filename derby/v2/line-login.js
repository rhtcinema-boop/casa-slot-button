/* casa DERBY・casa BOAT のスマホの LINE ログイン（2026-11-26 オーナー決定「スマホは LINE ログイン必須」）: window.DerbyLine
   前は Firebase の匿名ログインで、ブラウザごと（LINE の中・Safari・プライベート）に番号が変わり、BPT が見えなくなっていた。
   LINE でログインすると、どのブラウザでも同じ番号（uid ＝ 'L' ＋ LINE の userId）になる。
   設定: v2/config.prod.js の window.DERBY_LINE = { liffId, loginUrl }（loginUrl ＝ ログイン係 gas/line-login/Code.gs のウェブアプリの URL）。
         未設定（null）なら何もしない（enabled() が false ＝ 今までどおり匿名ログイン）。
   流れ（v2/client-firestore.js の ready() が、スマホ・観戦で、まだ L のログインでないときに signIn を呼ぶ）:
     LIFF の SDK を読む → liff.init → 未ログインなら「LINEでログイン」の画面（ボタン 1 つ）→ 押すと liff.login（LINE へ移って、このページへ戻る）
     → liff.getIDToken() → ログイン係に POST（いま匿名ログインが残っていればその ID トークンも＝BPT の引き継ぎ）→ signInWithCustomToken → いつもの画面へ。
   会員 ID（例 C-4821）は、ログイン係の返事を端末に覚える（casa.derby.member）。無ければ v2/client-firestore.js の member() が derbyMembers を 1 回読む。
   2026-11-27 総点検（画面の試験 tests/line-login-phone.plan.js）で直した所:
     ・はじめての人に「ログイン中…」を一瞬出していた → ページの「読み込み中…」のまま待って、ボタンの画面だけ出す
     ・LINE へ移れなかった・LINE の画面から「戻る」で戻った → 「ログイン中…」のまま止まっていた → 8 秒／pageshow でボタンに戻す
     ・LINE を途中でやめて戻った（アドレスに error）→ LIFF の準備が失敗し続けてやり直せなかった → 印を消して、ボタンと「ログインが終わっていません」
     ・LINE のアプリの中でトークンが古い → 押しても何も起きなかった（アプリの中は liff.login が使えない）→ 読み直してやり直す（自動は 1 回）
     ・赤字は 2 行に決めて書く・「ログイン中…」の字を白のまま・ログイン係の中の失敗は「電波を確認」と書かない・LINE へ移る前に元のページの住所を覚える（戻り先のページが使う）
   試験: node tests/line-login.test.js（LIFF・ログイン係・Firebase はにせ物）・画面は tests/line-login-phone.plan.js */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DerbyLine = api.create({});
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const SDK = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
  const LS_MEMBER = 'casa.derby.member', LS_KEEP = 'casa.derby.line.ss', SS_RELOAD = 'casa.derby.line.rl', KEEP_MS = 15 * 60000;
  const LEAVE_MS = 8000, RELOAD_GAP_MS = 60000; // 2026-11-27 総点検: LINE へ移れないまま待つ長さ・LINE のアプリの中の自動の読み直しをくり返さない間
  const LIFF_PARAMS = ['code', 'state', 'liffClientId', 'liffRedirectUri', 'error', 'error_description'];
  /* 2026-11-27 総点検: 赤字は 2 行に決めて書く（\n で改行。幅のせまいスマホで文の途中で折れない・出たときに画面が動かない）。
     errSrv ＝ ログイン係の中の失敗（電波のせいではないので「電波を確認」と書かない）・errStop ＝ LINE を途中でやめて戻った */
  const TX = { title: 'ログイン', lead: 'LINEでログインしてください' /* 2026-11-28 オーナー「説明に余計な日本語は要らない。ふつうのでいい」 */, btn: 'LINEでログイン', busy: 'ログイン中…', again: 'もう一度',
    errNet: '通信できませんでした。\n電波を確認して、もう一度押してください', errLine: 'ログインできませんでした。\nもう一度押してください', errLoad: 'LINE の読み込みに失敗しました。\nWi-Fi を切って、もう一度押してください',
    /* 2026-12-04 渋谷で LINE へ移れない人が続いた（12/3 成功 0・店のネットが LINE を通さない見込み）: 8 秒たっても移れないときは、モバイル回線で試すよう赤字で出す */
    errMove: 'LINE を開けませんでした。\nWi-Fi を切って、もう一度押してください',
    errSrv: 'ログインできませんでした。\n少し待って、もう一度押してください', errStop: 'ログインが完了していません',
    /* 2026-11-28 オーナー「メール・パスワードを入れる画面は無し。LINE のアプリで許可するだけ」: LINE のアプリが自動で開かなかった人（シークレットモードなど）には、
       LINE 側のページにメール・パスワードの欄が出る（こちらからは消せない）。そのページのいちばん下に「LINEアプリでログイン」がある → LINE から戻ってきた人にだけ案内する */
    tip: 'メールアドレスの画面が出たら\n下の「LINEアプリでログイン」へ' };
  const isLineUid = (u) => typeof u === 'string' && /^LU[0-9a-f]{32}$/.test(u); // 2026-12-05: 「L で始まる」だけだと L で始まる匿名の番号（約 1/62）が LINE 済み扱いになっていた

  /* deps（試験で差し替える）: cfg（DERBY_LINE）・liff・loadScript・fetch・doc（document）・loc（location）・hist（history）・ls（localStorage）・setTimeout */
  function create(deps) {
    deps = deps || {};
    const W = typeof window !== 'undefined' ? window : {};
    const cfg = () => (deps.cfg !== undefined ? deps.cfg : W.DERBY_LINE) || null;
    const doc = deps.doc || (typeof document !== 'undefined' ? document : null);
    const loc = deps.loc || (typeof location !== 'undefined' ? location : null);
    const hist = deps.hist || (typeof history !== 'undefined' ? history : null);
    const ls = () => { if (deps.ls !== undefined) return deps.ls; try { return W.localStorage || null; } catch (e) { return null; } };
    const ss = () => { if (deps.ss !== undefined) return deps.ss; try { return W.sessionStorage || null; } catch (e) { return null; } };
    const doFetch = deps.fetch || (typeof fetch === 'function' ? fetch.bind(W) : null);
    const later = deps.setTimeout || setTimeout;
    const enabled = () => { const c = cfg(); return !!(c && typeof c.liffId === 'string' && c.liffId && typeof c.loginUrl === 'string' && /^https:\/\//.test(c.loginUrl)); };

    /* ---------- 会員 ID の覚え ---------- */
    function member(uid) { try { const s = ls(); const x = s ? JSON.parse(s.getItem(LS_MEMBER) || 'null') : null; return x && x.uid === uid && x.code ? { code: String(x.code), name: String(x.name || '') } : null; } catch (e) { return null; } }
    function remember(uid, m) { try { const s = ls(); if (s && m && m.code) s.setItem(LS_MEMBER, JSON.stringify({ uid, code: m.code, name: m.name || '' })); } catch (e) { /* 覚えられない端末は毎回読む */ } }

    /* ---------- LINE へ移る間の覚え ----------
       ボートの QR の合言葉などは、このタブの覚え（sessionStorage の casa.…）にある。LINE から戻ると別のタブになるブラウザもあるので、
       LINE へ移る前に端末の覚え（localStorage）へ写し、戻ったら（15 分以内なら）足りない分だけ戻す */
    function keepSession() { // 2026-11-27 総点検: 元のページの住所（from）も覚える（戻り先のページ v2/line-return.index.html が、ここへ戻す）
      try { const S = ss(), L = ls(); if (!L) return; const v = {}; if (S) for (let i = 0; i < S.length; i++) { const k = S.key(i); if (k && /^casa\./.test(k) && k !== SS_RELOAD) v[k] = S.getItem(k); } L.setItem(LS_KEEP, JSON.stringify({ at: Date.now(), v, from: here() })); } catch (e) { /* noop */ }
    }
    function restoreSession(drop) {
      try { const S = ss(), L = ls(); if (!L) return; const x = JSON.parse(L.getItem(LS_KEEP) || 'null'); if (drop) L.removeItem(LS_KEEP); if (!S || !x || !x.v || !(Date.now() - x.at < KEEP_MS)) return; Object.keys(x.v).forEach((k) => { if (S.getItem(k) == null) S.setItem(k, x.v[k]); }); } catch (e) { /* noop */ }
    }
    /* 2026-12-14: ボートの QR の合言葉を、LINE から戻る住所にも付ける（?bk=<レース id>.<合言葉>）。
       QR を読んだ場所（コードスキャナーやプライベートブラウズ＝覚えが毎回空）と、LINE から戻る場所（ふだんの Safari）が別だと、
       端末の覚え（keepSession）では届かず「QR を読んでください」に戻っていた（上野 12/14）。戻ったページ（v2/boat-bet.js）が読んで、すぐ住所から消す。新しい 2 つまで */
    function withKeys(href) {
      try {
        const S = ss(); if (!S) return href; const ks = [];
        for (let i = 0; i < S.length; i++) { const k = S.key(i); if (k && k.indexOf('casa.boat.key.') === 0) { const id = k.slice(14), c = S.getItem(k); if (/^b[0-9A-Za-z_-]{3,40}$/.test(id) && /^[A-Za-z0-9]{8}$/.test(c || '')) ks.push(id + '.' + c); } }
        if (!ks.length) return href;
        const u = new URL(href); u.searchParams.set('bk', ks.sort().slice(-2).join(',')); return u.href;
      } catch (e) { return href; }
    }
    function toLine(L) { keepSession(); L.login({ redirectUri: withKeys(here()) }); }
    /* 2026-11-27 総点検: LINE へ移っている途中か（15 分以内に LINE へ送り出した覚えがある）＝ 戻ってきたページは、すぐ「ログイン中…」を出す */
    function wentToLine() { try { const L = ls(), x = L ? JSON.parse(L.getItem(LS_KEEP) || 'null') : null; return !!(x && Date.now() - x.at < KEEP_MS); } catch (e) { return false; } }
    function dropKeep() { try { const L = ls(); if (L) L.removeItem(LS_KEEP); } catch (e) { /* noop */ } }
    const urlHas = (keys) => { try { const u = new URL(loc.href); return keys.some((k) => u.searchParams.has(k)); } catch (e) { return false; } };
    const inClient = (L) => { try { return typeof L.isInClient === 'function' && !!L.isInClient(); } catch (e) { return false; } }; // LINE のアプリの中（liff.login が使えない）
    /* LINE のアプリの中でトークンが古いとき: 読み直すと LINE が新しいトークンを出す。自動は 1 分に 1 回まで（このタブの覚えが使えないブラウザでは自動でしない＝くり返さない） */
    function reloadOnce() {
      try { const S = ss(); if (!S || !loc || typeof loc.reload !== 'function') return false; if (Date.now() - (Number(S.getItem(SS_RELOAD)) || 0) < RELOAD_GAP_MS) return false; S.setItem(SS_RELOAD, String(Date.now())); if (!S.getItem(SS_RELOAD)) return false; loc.reload(); return true; } catch (e) { return false; }
    }

    /* ---------- LIFF ---------- */
    let liffP = null;
    function loadScript(src) {
      if (deps.loadScript) return deps.loadScript(src);
      return new Promise((res, rej) => { const s = doc.createElement('script'); s.src = src; s.async = true; s.onload = () => res(); s.onerror = () => rej(new Error('load ' + src)); doc.head.appendChild(s); });
    }
    const timeout = (p, ms, what) => Promise.race([p, new Promise((res, rej) => later(() => rej(Object.assign(new Error('timeout ' + what), { code: 'timeout' })), ms))]);
    function liff() {
      if (!liffP) liffP = (async () => {
        let L = deps.liff || W.liff;
        if (!L) { await timeout(loadScript(SDK), 15000, 'liff sdk'); L = W.liff; }
        if (!L) throw Object.assign(new Error('no liff'), { code: 'load' });
        await timeout(L.init({ liffId: cfg().liffId }), 15000, 'liff init');
        cleanUrl();
        return L;
      })().catch((e) => { liffP = null; throw e; });
      return liffP;
    }
    /* LINE から戻ったときの印（code・state など）をアドレスから消す（店の印 store などはそのまま） */
    function cleanUrl() {
      try {
        if (!loc || !hist || !hist.replaceState) return;
        const u = new URL(loc.href); let ch = false;
        LIFF_PARAMS.forEach((k) => { if (u.searchParams.has(k)) { u.searchParams.delete(k); ch = true; } });
        if (ch) hist.replaceState(hist.state, '', u.pathname + (u.searchParams.toString() ? '?' + u.searchParams.toString() : '') + u.hash);
      } catch (e) { /* noop */ }
    }
    /* いまのページの住所（LINE から戻る先）。LINE の印は付けない */
    function here() { try { const u = new URL(loc.href); LIFF_PARAMS.forEach((k) => u.searchParams.delete(k)); u.searchParams.delete('bk'); return u.href; } catch (e) { return loc ? loc.href : ''; } }

    /* ---------- 画面（1 画面・ボタン 1 つ） ---------- */
    let ui = null;
    function css() {
      if (!doc || doc.getElementById('lnCss')) return;
      const st = doc.createElement('style'); st.id = 'lnCss';
      st.textContent = '#lnGate{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px 16px calc(24px + env(safe-area-inset-bottom));background:repeating-conic-gradient(from 0deg at 50% 30%,rgba(255,255,255,.11) 0deg 6deg,transparent 6deg 16deg),#fff8e6 radial-gradient(ellipse 130% 75% at 50% 24%,#b6ee88,#7ccc4c 55%,#5cb03a);color:#3b2a1e;font-family:"Noto Sans JP",system-ui,-apple-system,sans-serif;text-align:center}' + /* 2026-11-28 明るい見た目（オーナー「ダークモードいらない」）: 投票ページと同じ地（競馬 ＝ 緑・ボート ＝ 水色。bet.css・boat-bet.css の --st1〜3）＋クリームの板 */
        'body.boat #lnGate{background-image:repeating-conic-gradient(from 0deg at 50% 30%,rgba(255,255,255,.14) 0deg 6deg,transparent 6deg 16deg),radial-gradient(ellipse 130% 75% at 50% 14%,#b3e9ff,#62c4f7 50%,#35a2ea);color:#0b2f55}' +
        '#lnGate .in{width:100%;max-width:340px;display:flex;flex-direction:column;align-items:center;gap:14px;background:#fff8e6;border-radius:8px;box-shadow:0 0 0 12px #fff8e6,0 0 0 14px #8b5e34,0 18px 0 rgba(0,0,0,.16)}body.boat #lnGate .in{box-shadow:0 0 0 12px #fff8e6,0 0 0 14px #0e4f8f,0 18px 0 rgba(0,0,0,.16)}' + /* 板のふち・余白は box-shadow（場所を取らない＝ボタンの大きさ・位置は前のまま） */
        '#lnGate h1{margin:0;font-size:22px;font-weight:900;letter-spacing:.02em}#lnGate p{margin:0;font-size:14px;line-height:1.6;color:#6b4a2c;white-space:pre-line}body.boat #lnGate p{color:#3d5f86}' +
        '#lnGate button{width:100%;height:56px;margin-top:6px;border:0;border-radius:14px;background:#06c755;color:#fff;font:inherit;font-size:18px;font-weight:900;cursor:pointer;-webkit-tap-highlight-color:transparent}' +
        '#lnGate button:active{filter:brightness(.92)}#lnGate button[disabled]{background:#0b7a3b;color:#fff;cursor:default;filter:none}' + /* 2026-11-27 総点検: 「ログイン中…」は字を白のまま・地だけ暗く（前は全体を薄くして字が読みにくかった） */
        '#lnGate .tip{font-size:13px;line-height:1.6;white-space:pre-line}#lnGate .tip:empty{display:none}' + /* 案内の 2 行ぶんの場所を先に取る（出たときにボタンが動かない。2026-11-28 採点） */
        '' +
        '#lnGate .err,body.boat #lnGate .err{color:#a31515;font-size:13px;font-weight:700;white-space:pre-line}#lnGate .err:empty{display:none}'; /* 赤字は 2 行ぶんの場所を先に取る（出たときに画面が動かない） */
      doc.head.appendChild(st);
    }
    function show(o) {
      if (!doc || !doc.body) return null;
      css();
      if (!ui) {
        const el = doc.createElement('div'); el.id = 'lnGate'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'lnT');
        el.innerHTML = '<div class="in"><h1 id="lnT"></h1><p id="lnP"></p><button type="button" id="lnB"></button><p class="tip" id="lnH" data-wrap></p><p class="err" id="lnE" role="alert" data-wrap></p></div>';
        doc.body.appendChild(el); ui = el;
      }
      ui.querySelector('#lnT').textContent = TX.title; ui.querySelector('#lnP').textContent = TX.lead;
      const b = ui.querySelector('#lnB'); b.textContent = o.busy ? TX.busy : o.retry ? TX.again : TX.btn; b.disabled = !!o.busy; b.onclick = o.busy ? null : o.onTap;
      ui.querySelector('#lnE').textContent = o.err || '';
      const tipEl = ui.querySelector('#lnH'); if (tipEl) tipEl.textContent = o.tip && !o.busy ? TX.tip : '';
      return ui;
    }
    function hide() { if (ui && ui.parentNode) ui.parentNode.removeChild(ui); ui = null; }

    /* ---------- 止まった所の記録（2026-11-29 オーナー決定「入れなかったとき、どの画面で止まったかを自動で記録する」） ----------
       ログイン係（cfg().loginUrl）へ { diag: {...} } を送るだけ（返事は待たない・失敗しても何もしない＝画面の動きは変えない）。
       入れる物: 種類 k・ページ・店・端末の種類（iPhone / Android、LINE の中 / Safari / Chrome）・このブラウザの通し番号（でたらめな 8 字。人は分からない）・開いてからの秒数。
       名前・LINE の ID・会員 ID・合言葉は入れない。1 ページ 12 件まで・同じ中身は 1 回だけ */
    const dg = { n: 0, seen: {}, t0: Date.now() };
    function uaClass() {
      const u = String((W.navigator && W.navigator.userAgent) || ''), os = /iPhone|iPad|iPod/.test(u) ? 'ios' : /Android/.test(u) ? 'and' : 'pc';
      const br = /\bLine\//.test(u) ? 'line' : /CriOS|Chrome\//.test(u) && !/Edg|OPR|SamsungBrowser/.test(u) ? 'chrome' : /FxiOS|Firefox/.test(u) ? 'fx' : /Instagram|FBAN|FBAV|Twitter|GSA\//.test(u) ? 'app' : /Safari\//.test(u) ? 'safari' : 'other';
      const m = u.match(/(?:iPhone OS|CPU OS|Android) (\d+)/);
      return os + '/' + br + (m ? '/' + m[1] : '');
    }
    function devTag() {
      try { const s = ls(); if (!s) return ''; let t = s.getItem('casa.derby.dg'); if (!/^[a-z0-9]{8}$/.test(t || '')) { t = ''; for (let i = 0; i < 8; i++) t += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]; s.setItem('casa.derby.dg', t); } return t; } catch (e) { return ''; }
    }
    function diag(k, x) {
      try {
        if (!enabled() || !doFetch || dg.n >= 12) return false;
        const o = { k: String(k).slice(0, 16) }; Object.keys(x || {}).slice(0, 8).forEach((f) => { const v = x[f]; o[String(f).slice(0, 8)] = typeof v === 'number' || typeof v === 'boolean' ? v : String(v == null ? '' : v).slice(0, 40); });
        const sig = JSON.stringify(o); if (dg.seen[sig]) return false; dg.seen[sig] = 1; dg.n++;
        let pg = '', st = ''; try { pg = String(loc.pathname || '').split('/').pop().replace(/\.html$/, '').slice(0, 16); const q = new URLSearchParams(loc.search || ''); st = String(q.get('s') || q.get('store') || '').slice(0, 32); } catch (e) { /* noop */ }
        o.pg = pg; o.s = st; o.ua = uaClass(); o.d = devTag(); o.n = dg.n; o.sec = Math.round((Date.now() - dg.t0) / 1000);
        const p = doFetch(cfg().loginUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ diag: o }), redirect: 'follow', credentials: 'omit', keepalive: true });
        if (p && p.catch) p.catch(() => {});
        return true;
      } catch (e) { return false; }
    }

    /* ---------- ログイン係 ---------- */
    async function callServer(body) {
      if (!doFetch) throw Object.assign(new Error('no fetch'), { code: 'network' });
      let r;
      try { r = await timeout(doFetch(cfg().loginUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow', credentials: 'omit' }), 25000, 'login'); }
      catch (e) { throw Object.assign(new Error('network'), { code: 'network', cause: e }); }
      let j = null; try { j = await r.json(); } catch (e) { j = null; }
      if (!j) throw Object.assign(new Error('bad reply'), { code: 'network' });
      if (!j.ok || !j.token) throw Object.assign(new Error(j.message || 'login'), { code: j.error || 'server' });
      return j;
    }
    /* 保存領域が使えないブラウザ（アプリの中など）: このページの間だけ覚える形でもう一度（client-firestore.js の匿名ログインと同じ） */
    async function fbSignIn(auth, token) {
      try { return await auth.signInWithCustomToken(token); } catch (e) {
        const c = String((e && e.code) || '');
        if (/network|timeout|too-many|invalid-custom-token|custom-token-mismatch/.test(c) || typeof auth.setPersistence !== 'function') throw e;
        try { await auth.setPersistence('none'); } catch (e2) { /* noop */ }
        return auth.signInWithCustomToken(token);
      }
    }

    /* signIn({ auth, anon }): L のログインができたら { uid, code, name, moved } で終わる（それまでは画面を出して待つ。LINE へ移るときは戻らない）。
       anon: いまの匿名ログインのユーザー（あれば BPT を引き継ぐ） */
    let running = null;
    function signIn(o) {
      if (running) return running;
      const auth = o.auth;
      running = new Promise((resolve) => {
        let tries = 0, away = false, awayL = null, leaveT = null;
        const errKey = (msg) => Object.keys(TX).filter((k2) => /^err/.test(k2) && TX[k2] === msg)[0] || 'err';
        const fail = (msg) => { diag('ln_err', { e: errKey(msg), tries }); return show({ err: msg, retry: true, onTap: () => go(true) }); };
        /* LINE へ移る（2026-11-27 総点検）: 移れなかった（何も起きない・LINE の画面からブラウザの「戻る」で前の画面がそのまま戻った）ときに「ログイン中…」のまま止まらないよう、
           8 秒たっても同じページにいる・pageshow（persisted）が来た → ボタンを押せる形に戻す */
        const comeBack = (timer) => { if (!away) return; away = false; clearTimeout(leaveT); const L = awayL; diag('ln_stay', { tries, tm: !!timer }); show({ tip: true, err: timer ? TX.errMove : '', onTap: () => leave(L) }); }; // ln_stay: LINE へ移れなかった・戻るで戻った
        function leave(L) {
          show({ busy: true }); away = true; awayL = L; diag('ln_leave', { tries });
          try { toLine(L); } catch (e) { away = false; return fail(TX.errLine); }
          clearTimeout(leaveT); leaveT = later(() => comeBack(true), LEAVE_MS); if (leaveT && leaveT.unref) leaveT.unref();
        }
        try { if (W.addEventListener) W.addEventListener('pageshow', (ev) => { if (ev && ev.persisted) comeBack(); }); } catch (e) { /* noop */ }
        async function go(tapped) {
          tries++; restoreSession(false);
          /* 2026-11-27 総点検: LINE を途中でやめて戻った（アドレスに error）→ 印を先に消す（残したままだと LIFF の準備が失敗し続けて、やり直せない）。ボタンと「ログインが終わっていません」 */
          const stopped = urlHas(['error']); if (stopped) cleanUrl();
          const back = stopped || wentToLine(); // LINE へ行って戻ってきた（下でログインしていなければ、案内 tip を出す。2026-11-28）
          /* はじめての人には「ログイン中…」を出さない（ページの「読み込み中…」のまま待ち、LIFF の準備が済んだらボタン）。出すのは、押したあと・LINE から戻ったとき・LINE にログイン済みと分かったあと */
          if (tapped || (!stopped && (urlHas(['code', 'liffClientId']) || wentToLine()))) show({ busy: true });
          let L;
          try { L = await liff(); } catch (e) { cleanUrl(); return fail(TX.errLoad); } // LINE の印が残っていたら消す（「もう一度」は、まっさらな形でやり直す）
          if (!L.isLoggedIn()) {
            if (tapped) return leave(L);
            dropKeep(); // LINE から戻ったがログインしていない（やめた）: 送り出した覚えを消す（このタブの覚えは上でもう戻した）
            diag('ln_gate', { back: !!back, stop: !!stopped, inapp: !!inClient(L), tries }); // ログインの画面を出した（このあと ln_ok が無ければ、ここで止まった）
            return show({ err: stopped ? TX.errStop : '', tip: back, onTap: () => leave(L) });
          }
          show({ busy: true });
          const idToken = L.getIDToken && L.getIDToken();
          if (!idToken) { try { L.logout(); } catch (e) { /* noop */ } diag('ln_err', { e: 'no_idtoken', tries }); return show({ onTap: () => leave(L) }); }
          let anonToken = null;
          const cur = auth.currentUser;
          if (cur && cur.isAnonymous && !isLineUid(cur.uid)) { try { anonToken = await cur.getIdToken(); } catch (e) { anonToken = null; } }
          let j;
          try { j = await callServer({ idToken, anonToken }); }
          catch (e) {
            if (e.code === 'line_token') { // 期限切れなど: LINE でもう一度
              diag('ln_err', { e: 'line_token', inapp: !!inClient(L), tries });
              try { L.logout(); } catch (e2) { /* noop */ }
              if (inClient(L)) { // 2026-11-27 総点検: LINE のアプリの中では liff.login が使えない（押しても何も起きず止まっていた）→ 読み直す（自動は 1 回だけ・だめなら文と「もう一度」）
                if (reloadOnce()) return;
                return show({ err: TX.errLine, retry: true, onTap: () => { show({ busy: true }); try { loc.reload(); } catch (e3) { fail(TX.errLine); } } });
              }
              return show({ err: TX.errLine, onTap: () => leave(L) });
            }
            return fail(e.code === 'network' ? TX.errNet : TX.errSrv);
          }
          try { await fbSignIn(auth, j.token); } catch (e) { diag('ln_err', { e: 'fb_signin', c: String((e && e.code) || '').slice(0, 40), tries }); return fail(TX.errNet); }
          const uid = auth.currentUser ? auth.currentUser.uid : j.uid;
          remember(uid, { code: j.code, name: j.name }); restoreSession(true);
          away = false; clearTimeout(leaveT);
          hide(); running = null; diag('ln_ok', { tries });
          resolve({ uid, code: j.code || null, name: j.name || '', moved: Number(j.moved) || 0, tries });
        }
        go(false);
      });
      return running;
    }
    return { enabled, isLineUid, signIn, member, remember, hide, diag, TX, _here: here, _cleanUrl: cleanUrl, create };
  }
  return { create, isLineUid, TX };
});
