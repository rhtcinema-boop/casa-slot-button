/* 今日の当たりだけを見るページ（b99、オーナー指示「今日の当選結果だけわかるアプリ」）。
   データは全店舗の配当履歴（feed: ts / value / storeId / store）。「今日」は各店舗のリセット時刻（端末の設定。既定 19:00）からの営業日。
   会計番号は店舗ドキュメントの stat.checks（端末が書く直近 40 件）から、同じ時刻の当たりに付ける。 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtN = (n) => (Number(n) || 0).toLocaleString('ja-JP');
  const pad = (n) => ('0' + n).slice(-2);
  let stores = [];          // [{ id, name }]
  const docs = {};          // storeId → 店舗ドキュメント（stat を見る）
  let feed = null;          // 配当履歴（新しい順）または null（未取得）
  let sel = 'all', feedOk = true;
  const presets = {};       // presetId → プリセット（1日の区切り limits.resetHour を見る。b105）

  const resetHourOf = (id) => { // 店舗が使っているプリセットの区切り → 端末が送ってくる区切り → 19 時（b105: 紙幣モード OFF の店舗は stat が無いため）
    // 2026-12-05 見直し 2 回目: activePresetId は誰でも書き換えられるので、マスターが配ったもの（presetIds）の中のときだけ見る（端末 js/game.js の activeOf と同じ考え）
    //   入っていなければ、端末が使っている設定（stat.presetId。これも presetIds の中だけ）→ 配った最初の設定 の順。その設定に区切りが無いときは今までどおり端末が送る区切り（0〜23）
    const d = docs[id], ids = d && Array.isArray(d.presetIds) ? d.presetIds : [], hr = (v) => Number.isInteger(v) && v >= 0 && v <= 23;
    const sp = d && d.stat && d.stat.presetId, pid = [d && d.activePresetId, sp].concat(ids).find((x) => x && ids.indexOf(x) >= 0 && presets[x]);
    const p = pid && presets[pid];
    if (p && p.limits && hr(p.limits.resetHour)) return p.limits.resetHour;
    return d && d.stat && hr(d.stat.resetHour) ? d.stat.resetHour : 19;
  };
  // 店舗ごとの「今日」の始まり（リセット時刻を過ぎていれば今日のその時刻、まだなら昨日のその時刻）
  function dayStart(id, now) {
    const h = resetHourOf(id), d = new Date(now); d.setHours(h, 0, 0, 0);
    if (d.getTime() > now) d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  /* 2026-12-05 守り（5 回目）: stat は誰でも書ける。文字にして 60KB を超える stat は使わず、前の値のまま（重くならないように。スマホの紙幣ページ js/bill.js と同じ） */
  function keepStat(d, old) {
    let size = Infinity; try { size = JSON.stringify(d.stat || null).length; } catch (e) { /* 大きすぎる・読めない */ }
    return size > 60000 ? Object.assign({}, d, { stat: old ? old.stat : null }) : d;
  }
  function checkOf(storeId, ts, value) { // b105: 端末は結果を出した時刻（配当履歴と同じ ts）で会計番号を記録する。同じ時刻・同じ金額のものだけ
    const d = docs[storeId], list = d && d.stat && Array.isArray(d.stat.checks) ? d.stat.checks : [];
    const c = list.find((x) => x && typeof x === 'object' && Math.abs((x.ts || 0) - ts) <= 1500 && x.value === value); // 2026-12-05: 中身が物でない行は飛ばす
    return c && (typeof c.check === 'string' || typeof c.check === 'number') ? c.check : '';
  }
  function render() {
    const now = Date.now();
    const ids = sel === 'all' ? stores.map((s) => s.id) : [sel];
    const starts = {}; ids.forEach((id) => { starts[id] = dayStart(id, now); });
    // 2026-12-05 守り: 配当履歴（feed）は誰でも足せる。店舗 ID が本物の店舗（ids）・金額が 1〜1000 万の整数・時刻が未来（60 分を超えて先）でない行だけ（テレビ js/game.js の feedRowOk と同じ）。
    // 出す店名は店舗の一覧の今の名前（無ければ行の名前）。店名を変えても・31 字以上でも、その店の当たりは出る（見直し 2 回目）
    const nameOf = {}; stores.forEach((s) => { nameOf[s.id] = s.name; });
    const rows = (feed || []).filter((f) => f && f.value > 0 && ids.indexOf(f.storeId) >= 0 && f.ts >= starts[f.storeId]
      && Number.isInteger(f.value) && f.value <= 10000000 && typeof f.ts === 'number' && f.ts <= now + 60 * 60 * 1000)
      .map((f) => (nameOf[f.storeId] && nameOf[f.storeId] !== f.store ? Object.assign({}, f, { store: nameOf[f.storeId] }) : f));
    rows.sort((a, b) => b.ts - a.ts);
    const total = rows.reduce((a, r) => a + (Number(r.value) || 0), 0);
    $('n').textContent = feed ? rows.length + ' 本' : '—';
    $('total').textContent = feed ? fmtN(total) : '—';
    // 日付の表示: 選んだ店舗（全店舗なら最初の店舗）のリセット時刻を使う
    const refId = ids[0] || null, st = refId ? starts[refId] : now, sd = new Date(st);
    const hours = Array.from(new Set(ids.map((id) => resetHourOf(id))));
    const nowS = pad(new Date(now).getHours()) + ':' + pad(new Date(now).getMinutes());
    $('day').textContent = hours.length > 1 ? '店舗ごとのリセット時刻から いま（' + nowS + '）まで' : (sd.getMonth() + 1) + '/' + sd.getDate() + '（' + '日月火水木金土'[sd.getDay()] + '）' + pad(sd.getHours()) + ':00 から いま（' + nowS + '）まで';
    const list = $('list');
    if (!feed) list.innerHTML = '<div class="empty">' + (feedOk ? '読み込んでいます…' : 'クラウドに接続できません。通信を確認してください。') + '</div>';
    else if (!rows.length) list.innerHTML = '<div class="empty">今日の当たりはまだありません。<br>当たりが出ると、ここに自動で並びます。</div>';
    else list.innerHTML = rows.map((r) => {
      const d = new Date(r.ts), chk = checkOf(r.storeId, r.ts, r.value);
      const cls = r.value >= 50000 ? ' huge' : r.value >= 5000 ? ' big' : '';
      return '<div class="row"><small>' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + '</small><div class="st">' + esc(r.store || '') + (chk ? '<i>会計 No.' + esc(chk) + '</i>' : '') + '</div><b class="' + cls + '">' + fmtN(r.value) + '</b></div>';
    }).join('');
    const alive = stores.map((s) => { const d = docs[s.id]; const ok = d && d.lastSeen && now - d.lastSeen < 25 * 60 * 1000; return '<b class="' + (ok ? '' : 'off') + '">●</b> ' + esc(s.name); }).join('　');
    $('foot').innerHTML = (stores.length ? '端末: ' + alive + '<br>' : '') + (feedOk ? '自動で更新されます。' : '<b class="off">●</b> 通信が止まっています（自動で再接続します）。') + '会計番号は、スマホの紙幣で始めた当たりにだけ付きます。';
  }
  function renderChips() {
    const chips = [{ id: 'all', name: '全店舗' }].concat(stores);
    $('chips').innerHTML = chips.map((c) => '<button data-id="' + esc(c.id) + '" class="' + (sel === c.id ? 'on' : '') + '">' + esc(c.name) + '</button>').join('');
    $('chips').querySelectorAll('button').forEach((b) => { b.onclick = () => { sel = b.dataset.id; renderChips(); render(); }; });
  }
  async function init() {
    if (!Cloud.enabled) { $('list').innerHTML = '<div class="empty">この公開先は店舗モードではないため、このページは使えません。</div>'; $('day').textContent = ''; return; }
    try { stores = await Promise.race([Cloud.listStores(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]); }
    catch (e) { stores = []; feedOk = false; render(); setTimeout(init, 8000); return; }
    renderChips();
    try { (await Cloud.listPresets()).forEach((p) => { presets[p.id] = p; }); } catch (e) { /* 区切りは端末の値か 19 時で */ }
    stores.forEach((s) => Cloud.watchStore(s.id, (d) => { if (d) docs[s.id] = keepStat(d, docs[s.id]); render(); }));
    const since = Date.now() - 36 * 60 * 60 * 1000; // b105: 300 件の上限で今日の分が切れないよう、直近 36 時間だけを取る
    Cloud.watchFeed(2000, (list) => { if (list === null) { feedOk = false; render(); return; } feedOk = true; feed = list; render(); }, since);
    render();
    setInterval(render, 60000); // 「いま」の時刻と、日付をまたいだときの表示を進める
  }
  document.addEventListener('DOMContentLoaded', init);
})();
