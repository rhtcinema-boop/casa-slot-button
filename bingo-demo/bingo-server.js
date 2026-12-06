/* casa BINGO の模擬クラウド（本番につながない。ブラウザの中だけ・node の試験でも動く）: window.BingoServer
   約束は bingo/ref/CONTRACT.md。計算は bingo-core.js。画面は bingo-client.js 経由で使う（ここを直接さわらない）。
   - カードは 3×3・数字は 1〜99（BingoCore.MAXN。2026-12-06 朝オーナー決定）
   - 店ごと・営業日ごとに: 参加した人（カードは本人と進行役と管理だけ）・出た数字・ビンゴの人・受け取り
   - 進行役はこの中の見回り（tick）: 時刻が来たら、その瞬間に次の数字を決める（先に決めない・どこにも書かない）
     決めた数字は、発表の演出の間（announceSec 秒）はテレビにだけ渡す。お客さん・スタッフには演出が終わってから出す
   - 役ごとの見え方は view() で分ける（お客さんに他人のカード・裏の設定・ビンゴになる人を渡さない）
   - デモ用: 早送りできる時計（発表の間は自動で等倍）・にせのお客さん
   - 同じページの中の画面（iframe）や別のタブから使える: window.__bingoHub（直接）・postMessage・BroadcastChannel
   模擬なので、役と名乗り（uid）は自己申告。本番では LINE ログインと Firestore の決まりで分ける */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bingo-core.js'));
  else root.BingoServer = factory(root.BingoCore);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';
  var err = Core.err;
  var STORES = [{ id: 'shibuya', name: '渋谷' }, { id: 'ueno', name: '上野' }, { id: 'sapporo', name: '札幌' }];
  var BOT_NICKS = ['ゆうき', 'さくら', 'たけし', 'みほ', 'けんた', 'あやか', 'しょう', 'まどか', 'りく', 'なつみ', 'だいち', 'はるか', 'こうへい', 'ゆい', 'そうた', 'まい', 'れん', 'ひな', 'かいと', 'あおい', 'じゅん', 'みさき', 'とも', 'えり', 'しん', 'のぞみ', 'たく', 'ちか', 'ごう', 'りさ'];
  var KEEP_DAYS = 45, UID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  function clone(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }

  function create(opt) {
    opt = opt || {};
    var realNow = opt.now || function () { return Date.now(); };
    var rand = opt.rand || Core.cryptoRand;
    var room = String(opt.room || 'main');
    var storage = opt.storage || null, KEY = 'casa.bingo.mock.' + room;
    var subs = [], stopped = false, timer = null, saveTimer = null, bc = null, wins = [], born = realNow(), sid = born + '-' + Core.newId(rand, 6), onResign = null;
    var db = null;
    if (storage && !opt.fresh) { try { var raw = storage.getItem(KEY); if (raw) { var d0 = JSON.parse(raw); if (d0 && d0.v === 1) db = d0; } } catch (e) { db = null; } }
    if (!db) {
      db = { v: 1, stores: clone(opt.stores || STORES), cfg: {}, days: {}, clock: { speed: 1, real: realNow(), virt: realNow(), eff: 1 } };
      db.stores.forEach(function (s) { db.cfg[s.id] = Core.configOf(Object.assign({ on: true }, opt.config || {})); });
    }
    if (!db.clock.adj) { db.clock.virt = realNow(); db.clock.eff = 1; db.clock.speed = 1; } // 時計をいじっていない部屋は、いつも本当の時刻
    db.clock.real = realNow(); // いじった部屋を開き直したときは、止まっていた間を進めない（保存した時刻から続ける。?fresh=1 で作り直し）

    /* ---------- 時計（デモの早送り） ---------- */
    function now() { var c = db.clock; return Math.floor(c.virt + (realNow() - c.real) * c.eff); }
    function rebase(virt, eff) { var c = db.clock, v = virt == null ? now() : virt; c.virt = v; c.real = realNow(); if (eff != null) c.eff = eff; }

    /* ---------- 置き場 ---------- */
    function storeOf(id) { for (var i = 0; i < db.stores.length; i++) if (db.stores[i].id === id) return db.stores[i]; throw err(404, 'no_store', '店が見つかりません'); }
    function cfgOf(id) { return Core.configOf(db.cfg[id]); }
    function dayOf(id, day) {
      storeOf(id); day = day || Core.bizDate(now());
      var S = (db.days[id] = db.days[id] || {});
      if (!S[day]) S[day] = { day: day, code: Core.newId(rand, 8), draws: [], sched: passed(id, day), players: {}, winner: null, stopped: false, stoppedAt: null }; // 途中から立ち上げた日は、過ぎた回を飛ばす
      return S[day];
    }
    function passed(id, day, slack) { var t = now() - (slack == null ? 60000 : slack); return Core.drawTimes(day, cfgOf(id)).filter(function (x) { return x < t; }).length; }
    function numbersOf(D) { return D.draws.map(function (d) { return d.n; }); } // 発表中の物も入れる（進行役用）
    function shownOf(D, t) { return D.draws.filter(function (d) { return d.showAt <= t; }); }
    function cardsOf(D) { var L = []; Object.keys(D.players).forEach(function (u) { var p = D.players[u]; if (p.cells) L.push({ id: u, cells: p.cells }); }); return L; }
    function pendingOf(D, t) { var d = D.draws[D.draws.length - 1]; return d && d.showAt > t ? d : null; }
    function changed() { save(); var L = subs.slice(); for (var i = 0; i < L.length; i++) { try { L[i](); } catch (e) { /* 聞き手の失敗は無視 */ } } }
    function save() {
      if (!storage || stopped) return;
      if (saveTimer) return;
      saveTimer = setTimeout(function () { saveTimer = null; if (stopped) return; try { rebase(); storage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* 入らなくても動く */ } }, 300);
    }

    /* ---------- 進行役: 数字を出す ---------- */
    function draw(id, D, at, manual) {
      var cfg = cfgOf(id), t = now(), cards = cardsOf(D);
      var p = Core.pickNext(cards, numbersOf(D), { inWindow: Core.inBingoWindow(at, D.day, cfg), bingoDone: !!D.winner, spread: cfg.bingoSpread, windowLeft: Core.windowLeft(at, D.day, cfg), rand: rand });
      if (!manual) D.sched++;
      if (p.kind === 'stop') { D.stopped = true; D.stoppedAt = t; return null; }
      var rec = { seq: D.draws.length + 1, n: p.n, col: Core.colOf(p.n), at: t, showAt: t + cfg.announceSec * 1000, kind: p.kind, opened: p.opened, reach: p.reach, reachAdd: p.reachAdd, players: cards.length, fx: Core.fxFor(cfg, D.draws.length ? D.draws[D.draws.length - 1].fx : null, rand), heat: p.kind === 'bingo' ? 'bingo' : p.reachAdd > 0 ? 'reach' : 'normal', manual: !!manual };
      if (p.kind === 'bingo') { rec.early = !!p.early; D.winner = { uid: p.winner, nick: (D.players[p.winner] || {}).nick || '', seq: rec.seq, at: rec.showAt, claimedAt: null, by: null }; }
      D.draws.push(rec);
      return rec;
    }
    var lastSig = '';
    function tick() {
      if (stopped) return;
      var dirty = false, t = now(), busy = false, soon = null;
      db.stores.forEach(function (s) {
        var cfg = cfgOf(s.id); if (!cfg.on) return;
        var D = dayOf(s.id), sc = Core.scheduleOf(t, cfg, D.sched);
        if (pendingOf(D, t)) { busy = true; return; }
        if (D.stopped || sc.nextAt == null) return;
        if (t >= sc.nextAt) {
          if (db.clock.eff > 1 && t > sc.nextAt + 1000 && t - sc.nextAt < 6 * 3600000) { rebase(sc.nextAt, 1); t = sc.nextAt; } // 早送りで通り過ぎた分を戻す（発表を最初から見せる）
          else if (t - sc.nextAt > 60000) { D.sched = passed(s.id, D.day, 60000); dirty = true; return; } // 止まっていた・時計を先へ飛ばした: 1 分より前に過ぎた回は出さない（まとめて出さない）
          draw(s.id, D, sc.nextAt, false); dirty = true; busy = true;
        } else if (soon == null || sc.nextAt < soon) soon = sc.nextAt;
      });
      // 発表の間は等倍。終わったら元の速さ
      var want = busy ? 1 : db.clock.speed;
      if (want !== db.clock.eff) rebase(null, want);
      // 見え方が変わる節目（発表が終わった・開始・終了・日付）を知らせる
      var sig = db.stores.map(function (s) { var D = dayOf(s.id), c = cfgOf(s.id); return D.day + ':' + shownOf(D, t).length + ':' + Core.scheduleOf(t, c, D.sched).phase + ':' + (D.stopped ? 1 : 0); }).join('|');
      if (sig !== lastSig) { lastSig = sig; dirty = true; }
      if (dirty) changed();
    }
    /* 時計を動かした（戻した・飛んだ）あと: 全店の今日を今の時刻に合わせ直す。
       - 今より先の時刻になってしまった発表・数字は「もう出た」ことにする（発表中のまま止まらない）
       - 次の数字は、今より後の最初の回（過ぎた回はまとめて出さない・戻した分をもう一度は数えない） */
    function resync() {
      var t = now();
      db.stores.forEach(function (s) {
        var D = dayOf(s.id);
        D.draws.forEach(function (d) { if (d.at > t) d.at = t; if (d.showAt > t) d.showAt = t; });
        if (D.winner && D.winner.at > t) D.winner.at = t;
        if (D.winner && D.winner.claimedAt && D.winner.claimedAt > t) D.winner.claimedAt = t;
        D.sched = passed(s.id, D.day, -1);
      });
      lastSig = '';
    }
    function prune() { var lim = Core.bizDate(now() - KEEP_DAYS * 86400000); Object.keys(db.days).forEach(function (s) { Object.keys(db.days[s]).forEach(function (d) { if (d < lim) delete db.days[s][d]; }); }); }

    /* ---------- 見え方 ---------- */
    function reachList(D, shownNums) {
      var out = []; Object.keys(D.players).forEach(function (u) { var p = D.players[u]; if (!p.cells) return; var st = Core.cardState(p.cells, shownNums); if (!st.bingo && st.reach.length) out.push({ uid: u, nick: p.nick, at: p.pickedAt }); });
      out.sort(function (a, b) { return a.at - b.at; }); return out;
    }
    function claimOf(D, t) { var w = D.winner; if (!w) return 'none'; if (w.claimedAt) return 'done'; return t >= Core.dayEnd(D.day) ? 'expired' : 'wait'; }
    function pubOf(id, t) {
      var s = storeOf(id), cfg = cfgOf(id), D = dayOf(id), sc = Core.scheduleOf(t, cfg, D.sched), shown = shownOf(D, t), nums = shown.map(function (d) { return d.n; }), pend = pendingOf(D, t);
      var last = shown.length ? shown[shown.length - 1] : null, rl = reachList(D, nums), wShown = D.winner && D.winner.at <= t;
      var over = D.stopped && !pend;
      return {
        now: t, store: { id: s.id, name: s.name }, day: D.day, on: cfg.on, phase: sc.phase, startAt: sc.startAt, endAt: sc.endAt,
        nextAt: over || pend ? null : sc.nextAt, stopped: over, total: sc.total, everyMin: cfg.everyMin, announceSec: cfg.announceSec, fx: cfg.fx, prize: Core.prizeLabel(cfg),
        numbers: nums, last: last ? { seq: last.seq, n: last.n, col: last.col, at: last.showAt, opened: last.opened, reach: last.reach, reachAdd: last.reachAdd, heat: last.heat } : null,
        announcing: pend ? { seq: pend.seq, at: pend.at, showAt: pend.showAt } : null,
        players: cardsOf(D).length, reach: rl.length, reachNicks: rl.map(function (r) { return r.nick; }),
        winner: wShown ? { nick: D.winner.nick, at: D.winner.at, seq: D.winner.seq, claim: claimOf(D, t) } : null,
        joinOpen: cfg.on && sc.phase === 'open'
      };
    }
    function meOf(D, uid, t) {
      var p = D.players[uid]; if (!p) return null;
      var me = { uid: uid, nick: p.nick || '', stage: !p.nick ? 'nick' : !p.cells ? 'pick' : 'card', joinedAt: p.joinedAt };
      if (me.stage === 'pick') me.offer = clone(p.offer);
      if (p.cells) {
        var st = Core.cardState(p.cells, shownOf(D, t).map(function (d) { return d.n; }));
        me.card = { design: p.design, cells: p.cells.slice() }; me.open = st.open; me.holes = st.holes; me.lines = st.lines; me.reachCells = st.reachCells; me.reach = st.reach.length > 0; me.bingo = st.bingo;
        me.claim = st.bingo && D.winner && D.winner.uid === uid ? claimOf(D, t) : null;
        me.claimedAt = me.claim === 'done' ? D.winner.claimedAt : null; // 受け取った時刻（自分の分だけ）
      }
      return me;
    }
    function tvPending(D, t) {
      var d = pendingOf(D, t); if (!d) return null;
      var before = {}, nums = numbersOf(D), prev = nums.slice(0, nums.length - 1);
      reachList(D, prev).forEach(function (r) { before[r.uid] = true; });
      var fresh = reachList(D, nums).filter(function (r) { return !before[r.uid]; }).map(function (r) { return r.nick; });
      return { seq: d.seq, n: d.n, col: d.col, at: d.at, showAt: d.showAt, fx: d.fx, heat: d.heat, opened: d.opened, reach: d.reach, reachAdd: d.reachAdd, players: d.players, reachNew: fresh, bingo: d.kind === 'bingo' && D.winner ? { nick: D.winner.nick } : null };
    }
    function winnersOf(id, t) {
      var out = []; Object.keys(db.days[id] || {}).forEach(function (day) { var D = db.days[id][day], w = D.winner; if (!w || w.at > t) return; out.push({ day: day, uid: w.uid, nick: w.nick, seq: w.seq, at: w.at, claim: claimOf(D, t), claimedAt: w.claimedAt, by: w.by }); });
      out.sort(function (a, b) { return b.at - a.at; }); return out;
    }
    function adminStore(id, t) {
      var D = dayOf(id), pub = pubOf(id, t), w = D.winner, pend = pendingOf(D, t);
      return { store: pub.store, cfg: cfgOf(id), day: D.day, phase: pub.phase, nextAt: pub.nextAt, stopped: D.stopped, total: pub.total, joined: Object.keys(D.players).length, players: pub.players, numbers: numbersOf(D), shown: pub.numbers.length, reach: pub.reach, reachNicks: pub.reachNicks,
        announcing: pend ? { seq: pend.seq, n: pend.n, at: pend.at, showAt: pend.showAt } : null,
        winner: w ? { nick: w.nick, seq: w.seq, at: w.at, claim: claimOf(D, t), claimedAt: w.claimedAt, by: w.by } : null };
    }

    /* ---------- 窓口（役ごと） ---------- */
    // 演出の一覧: テレビの係の定義（tv/fx/fx-core.js の BingoFX.list()）が同じページに読み込まれていればそこから。無ければ BingoCore.FX・FX_NAMES
    function fxInfo() {
      var ids = Core.FX.slice(), names = {}, k; for (k in Core.FX_NAMES) names[k] = Core.FX_NAMES[k];
      try { var F = typeof window !== 'undefined' && window.BingoFX; if (F && F.list) { var L = F.list(); if (L && L.length) { var ax = F.AUTO || 'X'; ids = [ax]; names = {}; names[ax] = String(F.AUTO_NAME || Core.FX_NAMES.X); L.forEach(function (x) { if (/^[A-Z]$/.test(x.id)) { ids.push(x.id); names[x.id] = String(x.name || x.id); } }); } } } catch (e) { /* 無ければ初期の一覧 */ }
      return { ids: ids, names: names };
    }
    function needRole(who, list) { if (list.indexOf(who.role) < 0) throw err(403, 'forbidden', 'この画面からはできません'); }
    function customer(who) { needRole(who, ['customer']); if (!UID_RE.test(String(who.uid || ''))) throw err(401, 'no_login', 'ログインしてください'); return String(who.uid); }
    function mustPlayer(who) { var uid = customer(who), D = dayOf(who.store), p = D.players[uid]; if (!p) throw err(409, 'need_qr', 'テレビの QR を読んでください'); return { uid: uid, D: D, p: p }; }
    function freshOffer(D) { var cards = Core.makeCards(rand, numbersOf(D)); if (!cards) throw err(409, 'full', '本日の受付は終了しました'); return cards; }
    var api = {
      view: function (who) {
        var t = now();
        if (who.role === 'admin') return { now: t, clock: { speed: db.clock.speed, running: db.clock.eff }, fxList: fxInfo().ids, fxNames: fxInfo().names, stores: db.stores.map(function (s) { return adminStore(s.id, t); }) };
        var D = dayOf(who.store), v = pubOf(who.store, t);
        if (who.role === 'customer') { v.me = UID_RE.test(String(who.uid || '')) ? meOf(D, String(who.uid), t) : null; return v; }
        if (who.role === 'tv') { v.pending = tvPending(D, t); v.code = D.code; return v; }
        if (who.role === 'staff') { v.winners = winnersOf(who.store, t); return v; }
        throw err(403, 'forbidden', '役が違います');
      },
      /* お客さん */
      enter: function (who, a) {
        var uid = customer(who), D = dayOf(who.store), cfg = cfgOf(who.store), t = now(), sc = Core.scheduleOf(t, cfg, D.sched), p = D.players[uid];
        if (!p) {
          if (!cfg.on || sc.phase === 'off') throw err(409, 'off', '本日は開催していません');
          if (sc.phase === 'before') throw err(409, 'not_open', 'まだ始まっていません');
          if (sc.phase === 'closed') throw err(409, 'closed', '本日の受付は終了しました');
          if (String((a && a.code) || '') !== D.code) throw err(403, 'need_qr', 'テレビの QR を読んでください');
          p = D.players[uid] = { uid: uid, nick: '', joinedAt: t, offer: freshOffer(D), design: null, cells: null, pickedAt: null };
        }
        if (a && a.nick != null && a.nick !== '') p.nick = Core.cleanNick(a.nick);
        changed(); return api.view(who);
      },
      setNick: function (who, a) { var m = mustPlayer(who); m.p.nick = Core.cleanNick(a && a.nick); if (m.D.winner && m.D.winner.uid === m.uid) m.D.winner.nick = m.p.nick; changed(); return api.view(who); },
      choose: function (who, a) {
        var m = mustPlayer(who), p = m.p, d = String((a && a.design) || '');
        if (!p.nick) throw err(409, 'need_nick', 'ニックネームを入れてください');
        if (p.cells) return api.view(who); // 1 人 1 日 1 枚（選んだあとは変えられない）
        var c = null; (p.offer || []).forEach(function (x) { if (x.design === d) c = x; });
        if (!c) throw err(400, 'bad_design', 'カードを選んでください');
        if (Core.isBingoMask(Core.maskOf(c.cells, numbersOf(m.D)))) { p.offer = freshOffer(m.D); changed(); throw err(409, 'offer_changed', 'カードを選び直してください'); } // 待っている間に数字が進んだ
        p.design = c.design; p.cells = c.cells.slice(); p.pickedAt = now(); p.offer = null;
        changed(); return api.view(who);
      },
      receive: function (who) { // お客さんのスマホの画面をスタッフがスライド
        var m = mustPlayer(who), w = m.D.winner, t = now();
        if (!w || w.uid !== m.uid || w.at > t) throw err(409, 'no_win', '受け取れる当たりがありません');
        if (claimOf(m.D, t) === 'expired') throw err(409, 'expired', '受け取りの期限が過ぎました');
        if (!w.claimedAt) { w.claimedAt = t; w.by = 'phone'; changed(); }
        return api.view(who);
      },
      /* スタッフ */
      give: function (who, a) {
        needRole(who, ['staff', 'admin']);
        var id = who.role === 'admin' ? String((a && a.store) || '') : who.store, day = String((a && a.day) || Core.bizDate(now())), D = (db.days[id] || {})[day], t = now();
        if (!D || !D.winner || D.winner.at > t || (a && a.uid && a.uid !== D.winner.uid)) throw err(404, 'no_win', '当たりが見つかりません');
        if (claimOf(D, t) === 'expired') throw err(409, 'expired', '受け取りの期限が過ぎました');
        if (!D.winner.claimedAt) { D.winner.claimedAt = t; D.winner.by = 'staff'; changed(); }
        return api.view(who);
      },
      /* 管理 */
      saveConfig: function (who, a) {
        needRole(who, ['admin']); var id = String((a && a.store) || ''); storeOf(id);
        db.cfg[id] = Core.checkConfig(Object.assign({}, cfgOf(id), (a && a.cfg) || {}));
        var D = dayOf(id); D.sched = passed(id, D.day, -1); lastSig = ''; // 時刻を変えたら、過ぎた回は出さない（次の回から）
        changed(); return api.view(who);
      },
      drawNow: function (who, a) { // いま数字を 1 つ出す（テスト用。時刻表の数には数えない）
        needRole(who, ['admin']); var id = String((a && a.store) || ''), D = dayOf(id), t = now();
        if (pendingOf(D, t)) throw err(409, 'announcing', '発表が終わってから押してください');
        if (D.stopped) throw err(409, 'stopped', '本日はもう出せる数字がありません');
        var rec = draw(id, D, t, true); changed();
        if (!rec) throw err(409, 'stopped', '本日はもう出せる数字がありません');
        return api.view(who);
      },
      resetDay: function (who, a) { needRole(who, ['admin']); var id = String((a && a.store) || ''); storeOf(id); if (db.days[id]) delete db.days[id][Core.bizDate(now())]; lastSig = ''; changed(); return api.view(who); },
      stats: function (who) {
        needRole(who, ['admin']); var t = now(), rows = [];
        db.stores.forEach(function (s) { Object.keys(db.days[s.id] || {}).forEach(function (day) { var D = db.days[s.id][day], w = D.winner && D.winner.at <= t ? D.winner : null;
          rows.push({ day: day, store: s.id, storeName: s.name, joined: Object.keys(D.players).length, players: cardsOf(D).length, drawn: shownOf(D, t).length, winner: w ? w.nick : null, bingoAt: w ? w.at : null, claim: w ? claimOf(D, t) : 'none', claimedAt: w ? w.claimedAt : null, by: w ? w.by : null, stopped: !!D.stopped }); }); });
        rows.sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : a.store < b.store ? -1 : 1; });
        return { now: t, rows: rows };
      },
      /* デモ用（管理の役から） */
      addBots: function (who, a) {
        needRole(who, ['admin']); var id = String((a && a.store) || ''), D = dayOf(id), n = Math.max(1, Math.min(60, Math.round(Number(a && a.n) || 1))), t = now(), made = 0;
        for (var i = 0; i < n; i++) {
          var cards = Core.makeCards(rand, numbersOf(D)); if (!cards) break;
          var c = Core.pickOne(rand, cards), uid = 'bot-' + Core.newId(rand, 8);
          D.players[uid] = { uid: uid, nick: Core.pickOne(rand, BOT_NICKS), joinedAt: t, offer: null, design: c.design, cells: c.cells, pickedAt: t, bot: true }; made++;
        }
        changed(); return { added: made, players: cardsOf(D).length };
      },
      clock: function (who, a) {
        needRole(who, ['admin']); a = a || {};
        var moved = false;
        if (a.reset) { db.clock.speed = 1; rebase(realNow(), 1); db.clock.adj = false; moved = true; } else db.clock.adj = true;
        if (a.speed != null) { db.clock.speed = Math.max(1, Math.min(3600, Number(a.speed) || 1)); }
        if (a.setHM != null) { var m = Core.parseHM(a.setHM); if (m == null) throw err(400, 'bad_time', '時刻は 05:00〜28:59 で入れてください'); rebase(Core.atOf(Core.bizDate(now()), m)); moved = true; }
        if (a.jumpMs != null) { rebase(now() + Math.max(0, Number(a.jumpMs) || 0)); moved = true; } // 早送り中でも飛べる（合わせ直すので、次の回へ戻されない）
        if (a.toNextDraw != null) { var id = String(a.toNextDraw), D = dayOf(id), sc = Core.scheduleOf(now(), cfgOf(id), D.sched), lead = Math.max(1, Math.min(600, Number(a.leadSec) || 5)) * 1000; if (sc.nextAt != null && !D.stopped && sc.nextAt - lead > now()) rebase(sc.nextAt - lead); }
        if (moved) resync();
        lastSig = ''; tick(); changed();
        return { now: now(), speed: db.clock.speed };
      },
      /* デモの「QR を読む」ボタン用（カメラの代わり。本番には無い） */
      demoCode: function (who) { return { code: dayOf(who.store).code }; }
    };

    function call(who, fn, args) {
      who = who || {};
      if (stopped) throw err(503, 'stopped', '模擬クラウドが止まっています');
      if (!Object.prototype.hasOwnProperty.call(api, fn)) throw err(404, 'no_fn', 'その操作はありません: ' + fn);
      if (who.role !== 'admin') storeOf(String(who.store || ''));
      tick();
      return clone(api[fn]({ role: String(who.role || ''), store: String(who.store || ''), uid: who.uid == null ? '' : String(who.uid) }, args || {}));
    }
    function safeCall(who, fn, args) { try { return { ok: true, value: call(who, fn, args) }; } catch (e) { return { ok: false, error: { status: e.status || 500, code: e.code || 'error', message: e.message || 'エラー' } }; } }
    function sub(cb) { subs.push(cb); return function () { var i = subs.indexOf(cb); if (i >= 0) subs.splice(i, 1); }; }

    /* ---------- ほかの画面とつなぐ（ブラウザだけ） ---------- */
    function onMsg(m, reply) {
      if (!m || m.bingo !== 1 || m.room !== room || stopped) return;
      if (m.t === 'ping') reply({ bingo: 1, room: room, t: 'pong', sid: sid, born: born, to: m.cid });
      else if (m.t === 'req') { var r = safeCall(m.who, m.fn, m.args); reply({ bingo: 1, room: room, t: 'res', id: m.id, to: m.cid, ok: r.ok, value: r.value, error: r.error }); }
      else if ((m.t === 'hello' || m.t === 'pong') && m.sid && m.sid !== sid && m.born != null) {
        if (m.t === 'hello') reply({ bingo: 1, room: room, t: 'hello', sid: sid, born: born });
        if (m.born < born || (m.born === born && m.sid < sid)) { var f = onResign; stop(); if (f) f(); } // 先に立っていた方に任せる
      }
    }
    function listen() {
      if (typeof window === 'undefined') return;
      try { window.__bingoHub = hub; } catch (e) { /* なし */ }
      window.addEventListener('message', function (ev) { var src = ev.source; if (!src || !ev.data || ev.data.bingo !== 1) return; if (wins.indexOf(src) < 0 && ev.data.t === 'ping') wins.push(src); onMsg(ev.data, function (r) { try { src.postMessage(r, '*'); } catch (e) { /* 閉じた窓 */ } }); });
      try { if (typeof BroadcastChannel !== 'undefined') { bc = new BroadcastChannel('casa-bingo-' + room); bc.onmessage = function (ev) { onMsg(ev.data, function (r) { try { bc.postMessage(r); } catch (e) { /* なし */ } }); }; bc.postMessage({ bingo: 1, room: room, t: 'hello', sid: sid, born: born }); } } catch (e) { bc = null; }
      sub(function () { var m = { bingo: 1, room: room, t: 'chg' }; try { if (bc) bc.postMessage(m); } catch (e) { /* なし */ } wins = wins.filter(function (w) { try { if (w.closed) return false; w.postMessage(m, '*'); return true; } catch (e) { return false; } }); });
    }
    function stop() { stopped = true; if (timer) clearInterval(timer); timer = null; if (saveTimer) clearTimeout(saveTimer); saveTimer = null; try { if (bc) bc.close(); } catch (e) { /* なし */ } bc = null; try { if (typeof window !== 'undefined' && window.__bingoHub === hub) window.__bingoHub = null; } catch (e) { /* なし */ } }
    var hub = { room: room, sid: sid, call: safeCall, sub: sub, now: now };
    var srv = { room: room, sid: sid, call: call, safeCall: safeCall, sub: sub, tick: tick, now: now, stop: stop, hub: hub, _db: db, set onResign(f) { onResign = f; }, isStopped: function () { return stopped; } };
    if (opt.autoTick !== false && typeof setInterval === 'function') { timer = setInterval(function () { tick(); }, opt.tickMs || 200); if (timer && timer.unref) timer.unref(); }
    if (opt.listen !== false) listen();
    prune(); tick();
    return srv;
  }

  return { create: create, STORES: STORES };
});
