/* casa TIMER の計算（モニターと管理画面で共通）
   ストラクチャーは Poker Fans と同じ持ち方:
   1段 = [ブレイク, チップアップ, SB, BB, アンティ種類, アンティ, 分, ゲーム, リミット]
   1段目がブレイクなら、それが開始前の待ち時間（WAITING）。
   時刻は「今の段が始まった時刻 slotStartedAt」で持ち、表示のたびに残りを計算する。
   一時停止中は残り時間 pausedLeft を持つ。 */
(function(){
  const M = 60e3;
  const C = {};

  C.blank = function(){
    return {
      title:'', fee:'', prizes:['','',''], pool:'', news:'',
      structureId:null, structureName:'', levels:[],
      startStack:0, reentryStack:0, addonChips:0, lateLevel:0,
      slot:0, slotStartedAt:0, paused:true, pausedLeft:0,
      players:0, entries:0, reentries:0, rebuys:0, stack:0, addons:0,
      roster:[], adj:null, rules:null, tables:1, seatsPerTable:10, payout:{mode:'manual',ratios:[50,30,20],unit:'pt',reserve:0},
      log:[], nextPid:1, updatedAt:0
    };
  };

  C.isBrk = (st,i) => !!(st.levels[i] && st.levels[i][0]);
  C.dur = (st,i) => (st.levels[i] ? st.levels[i][6] : 0) * M;
  C.waiting = st => C.isBrk(st,0) && st.slot === 0;

  C.left = function(st, now){
    if (!st.levels.length) return 0;
    return st.paused ? st.pausedLeft : st.slotStartedAt + C.dur(st, st.slot) - now;
  };

  // 段の終わりを過ぎていたら次の段へ進める（端末がしばらく止まっていても追いつく）
  C.settle = function(st, now){
    let moved = false;
    while (!st.paused && st.levels.length && C.left(st, now) <= 0 && st.slot < st.levels.length - 1){
      st.slotStartedAt += C.dur(st, st.slot); st.slot++; moved = true;
    }
    return moved;
  };

  // ブレイクを数えないレベル番号（1段目の待ちブレイクは Level 0）
  C.levelNo = function(st, i){ let n=0; for (let j=0;j<=i;j++) if (!C.isBrk(st,j)) n++; return n; };

  C.msUntilEndOf = function(st, j, now){
    let ms = C.left(st, now);
    for (let k=st.slot+1; k<=j; k++) ms += C.dur(st,k);
    return ms;
  };
  C.nextBreakIn = function(st, now){
    for (let k=st.slot+1; k<st.levels.length; k++) if (C.isBrk(st,k)) return C.msUntilEndOf(st, k-1, now);
    return null;
  };
  // レイト締切 = レベル lateLevel の終わり＋直後のブレイクまで（Fans の画面の数字と一致を確認済み）
  C.lateRegLeft = function(st, now){
    if (!st.lateLevel) return null;
    let j=-1, n=0;
    for (let k=0;k<st.levels.length;k++){ if (!C.isBrk(st,k) && ++n === st.lateLevel){ j=k; break; } }
    if (j < 0) return null;
    while (C.isBrk(st, j+1)) j++;
    return j < st.slot ? 0 : C.msUntilEndOf(st, j, now);
  };
  C.nextPlay = function(st, i){
    for (let k=i+1;k<st.levels.length;k++) if (!C.isBrk(st,k)) return st.levels[k];
    return null;
  };

  /* ===== 操作（state を書き換える。now は端末の時刻を補正したもの） ===== */
  C.loadStructure = function(st, s){
    st.structureId = s.id; st.structureName = s.name;
    st.levels = s.levels.map(r => r.slice());   // 写しを持つ（元の表には波及しない）
    if (!st.startStack) st.startStack = s.stack;
    if (!st.reentryStack) st.reentryStack = st.startStack;
    if (!st.addonChips) st.addonChips = st.startStack;
    st.slot = 0; st.paused = true; st.pausedLeft = C.dur(st,0);
  };

  // 開始時刻を決める：1段目の待ちブレイクがその時刻に終わるようにする
  C.setStartAt = function(st, startAt, now){
    if (!C.isBrk(st,0)) st.levels.unshift([1,0,1,1,'NORMAL',0,0,'','']);
    const ms = Math.max(0, startAt - now);
    st.levels[0][6] = Math.ceil(ms / M) || 1;
    st.slot = 0;
    st.slotStartedAt = startAt - C.dur(st,0);
    st.paused = false;
  };

  // 今すぐ開始（待ちを飛ばして最初のレベルへ）
  C.startNow = function(st, now){
    st.slot = C.isBrk(st,0) ? 1 : 0;
    st.slotStartedAt = now; st.paused = false;
  };

  C.pause = function(st, now){
    if (st.paused) return;
    st.pausedLeft = Math.max(0, C.left(st, now)); st.paused = true;
  };
  C.resume = function(st, now){
    if (!st.paused) return;
    st.slotStartedAt = now - (C.dur(st, st.slot) - st.pausedLeft); st.paused = false;
  };

  C.goto = function(st, i, now){
    i = Math.max(0, Math.min(st.levels.length-1, i));
    st.slot = i;
    if (st.paused) st.pausedLeft = C.dur(st,i); else st.slotStartedAt = now;
  };

  // 残り時間を ms だけ増減（その段の長さは超えてよい）
  C.addTime = function(st, ms, now){
    if (st.paused) st.pausedLeft = Math.max(0, st.pausedLeft + ms);
    else st.slotStartedAt += ms;
    C.settle(st, now);
  };
  C.setLeft = function(st, ms, now){
    ms = Math.max(0, ms);
    if (st.paused) st.pausedLeft = ms;
    else st.slotStartedAt = now - C.dur(st, st.slot) + ms;
  };

  // 進行中にストラクチャーを替える：今の段はそのまま、次の段から新しい表（Fans と同じ）
  C.changeStructure = function(st, s){
    const cur = st.levels[st.slot];
    st.structureId = s.id; st.structureName = s.name;
    st.levels = s.levels.map(r => r.slice());
    if (cur && st.slot < st.levels.length) st.levels[st.slot] = cur;
  };

  /* ===== プレイヤー（一人ずつ管理。Poker Club と同じ操作） =====
     roster: [{id, name, t:卓番号(0=A), s:席番号(1〜), alive, buyins:エントリー回数, rebuys, addons, at:追加時刻}]
     画面の数字（players/entries/…/stack）は roster ＋ 手直し adj から毎回計算して入れる。
     ルール rules: {reentry:{on,max,level,chips,fee}, rebuy:{…}, addon:{…}}（Fans の大会設定と同じ項目） */
  C.OPS = {
    add:{label:'エントリー'}, bust:{label:'バースト'}, rebuy:{label:'リバイ'}, addon:{label:'アドオン'},
    reentry:{label:'リエントリー'}, move:{label:'席の移動'}, rename:{label:'名前の変更'},
    del:{label:'プレイヤーの削除'}, revive:{label:'バーストの取り消し'}, adj:{label:'人数の手直し'}
  };
  const TBL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  C.tableName = t => TBL[t] || ('T'+(t+1));
  C.seatName = p => C.tableName(p.t) + '-' + p.s;

  C.ensure = function(st){
    st.roster = st.roster || [];
    st.adj = st.adj || {players:0, entries:0, rebuys:0, addons:0, stack:0};
    st.rules = st.rules || {reentry:{on:true,max:0,level:0,chips:0,fee:0}, rebuy:{on:false,max:0,level:0,chips:0,fee:0}, addon:{on:true,max:1,level:0,chips:0,fee:0}};
    st.tables = st.tables || 1; st.seatsPerTable = st.seatsPerTable || 10;
    st.log = st.log || []; st.nextPid = st.nextPid || 1;
    return st;
  };

  // 画面の数字を roster から計算し直す
  C.recount = function(st){
    C.ensure(st);
    const R = st.roster, a = st.adj, r = st.rules;
    const start = +st.startStack||0, re = +(st.reentryStack||st.startStack)||0;
    const rb = +(r.rebuy.chips||st.startStack)||0, ad = +(st.addonChips||r.addon.chips)||0;
    let alive=0, buy=0, rebuys=0, addons=0, stack=0;
    R.forEach(p => {
      if (p.alive) alive++;
      buy += p.buyins; rebuys += p.rebuys; addons += p.addons;
      stack += start + (p.buyins-1)*re + p.rebuys*rb + p.addons*ad;
    });
    st.players = Math.max(0, alive + (+a.players||0));
    st.entries = Math.max(0, buy + (+a.entries||0));
    st.reentries = Math.max(0, buy - R.length);
    st.rebuys = Math.max(0, rebuys + (+a.rebuys||0));
    st.addons = Math.max(0, addons + (+a.addons||0));
    st.stack = Math.max(0, stack + (+a.stack||0));
    return st;
  };

  // 空いている席：人の少ない卓から、空いている席をランダムに
  C.freeSeat = function(st){
    C.ensure(st);
    const used = new Set(st.roster.filter(p=>p.alive).map(p=>p.t+':'+p.s));
    let best=null;
    for (let t=0;t<st.tables;t++){
      const free=[]; for (let s=1;s<=st.seatsPerTable;s++) if(!used.has(t+':'+s)) free.push(s);
      const n = st.seatsPerTable - free.length;
      if (free.length && (!best || n < best.n)) best={t, n, free};
    }
    if (!best) return null;
    return {t:best.t, s:best.free[Math.floor(Math.random()*best.free.length)]};
  };

  // 今のレベル番号（受付の締切に使う。0=開始前）
  const playLv = st => C.isBrk(st, st.slot) ? C.levelNo(st, st.slot) : C.levelNo(st, st.slot);
  // 回数と締切のチェック。だめなら理由の文字を返す
  C.canDo = function(st, op, p){
    C.ensure(st); const r = st.rules[op];
    if (op==='reentry'){ if (p.alive) return '生きているプレイヤーです'; }
    if (op==='rebuy' || op==='addon'){ if (!p.alive) return 'バーストしています'; }
    if (!r) return '';
    if (!r.on) return C.OPS[op].label+'はこの大会にありません';
    const used = op==='reentry' ? p.buyins-1 : p[op+'s'];
    if (r.max && used >= r.max) return C.OPS[op].label+'の回数（'+r.max+'回）を使い切っています';
    if (r.level && playLv(st) > r.level) return C.OPS[op].label+'はレベル'+r.level+'まで';
    return '';
  };

  function logIt(st, op, p, prev, now, note){
    st.log.push({op, t:now, pid:p?p.id:null, name:p?p.name:'', seat:p?C.seatName(p):'', note:note||'', prev});
    if (st.log.length > 300) st.log.shift();
  }
  const copy = p => p ? JSON.parse(JSON.stringify(p)) : null;
  const find = (st,id) => st.roster.find(p=>p.id===id);

  // プレイヤー追加（名前なしなら Player 番号）
  C.addPlayer = function(st, name, now, seat){
    C.ensure(st);
    const sp = seat || C.freeSeat(st);
    if (!sp) return {err:'空いている席がありません（卓を増やしてください）'};
    const p = {id:st.nextPid++, name:(name||'').trim() || ('Player '+(st.roster.length+1)), t:sp.t, s:sp.s, alive:true, buyins:1, rebuys:0, addons:0, at:now};
    st.roster.push(p);
    logIt(st,'add',p,null,now); C.recount(st);
    return {p};
  };

  // 一人への操作
  C.playerOp = function(st, op, id, now, arg){
    C.ensure(st);
    const p = find(st,id); if (!p) return {err:'見つかりません'};
    const prev = copy(p);
    if (op==='bust'){ if(!p.alive) return {err:'すでにバーストしています'}; p.alive=false; p.bustAt=now; p.place=st.roster.filter(x=>x.alive).length+1; }
    else if (op==='revive'){ if(p.alive) return {err:'生きています'}; p.alive=true; delete p.bustAt; delete p.place; }
    else if (op==='rebuy' || op==='addon' || op==='reentry'){
      const why = C.canDo(st,op,p); if (why && !(arg&&arg.force)) return {err:why, canForce:true};
      if (op==='rebuy') p.rebuys++;
      if (op==='addon') p.addons++;
      if (op==='reentry'){
        const sp = (arg&&arg.seat) || C.freeSeat(st); if(!sp) return {err:'空いている席がありません'};
        p.buyins++; p.alive=true; p.t=sp.t; p.s=sp.s; delete p.bustAt; delete p.place;
      }
    }
    else if (op==='move'){
      const to = arg; const other = st.roster.find(x=>x.alive && x.id!==p.id && x.t===to.t && x.s===to.s);
      if (other){ // 入れ替え
        const op2 = copy(other); other.t=p.t; other.s=p.s;
        logIt(st,'move',other,op2,now,'入れ替え');
      }
      p.t=to.t; p.s=to.s;
    }
    else if (op==='rename'){ p.name = String(arg||'').trim() || p.name; }
    else if (op==='del'){ st.roster = st.roster.filter(x=>x.id!==id); }
    else return {err:'不明な操作'};
    logIt(st, op, p, prev, now); C.recount(st);
    return {p};
  };

  // 人数の手直し（Poker Club の「各人数の手動調整」）
  C.setAdj = function(st, adj, now){
    C.ensure(st); const prev = copy(st.adj);
    Object.assign(st.adj, adj);
    logIt(st,'adj',null,prev,now); C.recount(st);
  };

  // 直前の操作を取り消す（その操作の前の状態に戻す）
  C.undo = function(st){
    C.ensure(st);
    const e = st.log.pop(); if (!e) return null;
    if (e.op==='add') st.roster = st.roster.filter(x=>x.id!==e.pid);
    else if (e.op==='adj') st.adj = e.prev;
    else if (e.op==='del') st.roster.push(e.prev);
    else { const i = st.roster.findIndex(x=>x.id===e.pid); if (i>=0) st.roster[i]=e.prev; }
    // 入れ替えの相手も一緒に戻す
    if (e.op==='move'){ const l=st.log[st.log.length-1]; if (l && l.op==='move' && l.note==='入れ替え' && l.t===e.t){ st.log.pop(); const j=st.roster.findIndex(x=>x.id===l.pid); if(j>=0) st.roster[j]=l.prev; } }
    C.recount(st);
    return e;
  };

  // リセット：進行とプレイヤーを初めに戻す（大会名・プライズ・ルールは残す）
  C.reset = function(st){
    C.ensure(st);
    st.slot=0; st.paused=true; st.pausedLeft=C.dur(st,0);
    st.roster=[]; st.adj={players:0,entries:0,rebuys:0,addons:0,stack:0}; st.log=[]; st.nextPid=1;
    C.recount(st);
  };

  /* ===== 賞金（払出表）=====
     payout: {mode:'manual'|'auto'|'fixed', buyin, fee, reserve(%), fixed, unit, ratios:[%…]}
     auto: 総額 = (参加費 − 手数料) × 累計エントリー × (1 − 保留率) */
  C.prizePool = function(st){
    const P = st.payout; if (!P || P.mode==='manual') return null;
    let total = P.mode==='fixed' ? +P.fixed||0 : ((+P.buyin||0) - (+P.fee||0)) * (st.entries||0) * (1 - (+P.reserve||0)/100);
    return Math.max(0, Math.floor(total/100)*100);
  };
  C.prizeLines = function(st){
    const P = st.payout, total = C.prizePool(st);
    if (total == null) return (st.prizes||[]).filter(Boolean);
    const u = P.unit || '';
    return (P.ratios||[]).filter(x=>+x>0).map(r => {
      const v = Math.floor(total * r / 100 / 100) * 100;
      return u==='¥' ? '¥'+C.num(v) : C.num(v)+(u||'');
    });
  };
  C.poolText = function(st){
    if (st.pool && String(st.pool).trim()) return String(st.pool).trim();   // 手入力があれば、いつもそれを出す
    const total = C.prizePool(st);
    if (total == null) return st.pool || '';
    const u = st.payout.unit || '';
    return u==='¥' ? '¥'+C.num(total) : C.num(total)+u;
  };


  /* ===== Poker Fans の大会を入れる（拡張機能が送る形: fans-link/content.js の readEvent） ===== */
  C.applyFans = function(st, ev, now){
    C.ensure(st);
    st.fansEid = ev.eid;
    st.title = ev.name || st.title;
    const yen = n => '￥' + C.num(n);
    st.fee = 'エントリー' + yen(ev.fee) + (ev.addon && ev.addon.on && ev.addon.fee ? ' アドオン' + yen(ev.addon.fee) : '');
    st.startStack = +ev.stack || st.startStack;
    const rule = r => ({ on: !!(r && r.on), max: +(r && r.number) || 0, level: +(r && r.level) || 0, chips: +(r && r.chips) || 0, fee: +(r && r.fee) || 0 });
    st.rules = { reentry: rule(ev.reentry), rebuy: rule(ev.rebuy), addon: rule(ev.addon) };
    st.reentryStack = st.rules.reentry.chips || st.startStack;
    st.addonChips = st.rules.addon.chips || st.startStack;
    st.lateLevel = st.rules.reentry.level || st.rules.addon.level || st.lateLevel;
    if (+ev.seats) st.seatsPerTable = Math.min(12, Math.max(2, +ev.seats));
    // 卓の数は店で決める（Fans の最大人数で卓を開くと、少人数でも散らばるため）
    // ストラクチャー：始まる前なら入れ替え、始まっていれば次のレベルから
    if (ev.levels && ev.levels.length) {
      const s = { id: ev.structureId, name: ev.structureName || '', stack: st.startStack, levels: ev.levels };
      const before = (st.slot === 0 && (st.paused || C.waiting(st)));
      if (before) { const keep = { r: st.reentryStack, a: st.addonChips }; C.loadStructure(st, s); st.reentryStack = keep.r; st.addonChips = keep.a; }
      else C.changeStructure(st, s);
    }
    // 開始時刻：まだ始まっていなくて、これからの時刻なら、その時刻まで WAITING
    if (ev.date && ev.start && st.slot === 0) {
      const [y, mo, d] = ev.date.split('/').map(Number), [h, mi] = ev.start.split(':').map(Number);
      const at = new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
      if (at > now) C.setStartAt(st, at, now);
    }
    C.recount(st);
  };

  /* ===== 表示用の文字 ===== */
  const pad = n => String(n).padStart(2,'0');
  C.hms = ms => { ms=Math.max(0,ms); const s=Math.ceil(ms/1000); return pad(Math.floor(s/3600))+':'+pad(Math.floor(s%3600/60))+':'+pad(s%60); };
  C.num = n => Number(n||0).toLocaleString('en-US');
  C.anteTxt = r => r[5] ? C.num(r[5]) : '--';
  C.blindTxt = r => `${C.num(r[2])}/${C.num(r[3])} (${C.anteTxt(r)})`;
  C.statusTxt = st => C.waiting(st) ? 'WAITING' : C.isBrk(st,st.slot) ? 'BREAK' : 'LEVEL ' + C.levelNo(st, st.slot);
  C.M = M;

  window.TimerCore = C;
})();
