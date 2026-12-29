/* casa DERBY v2 テレビ（index.html?store=<id>）。js/game.js の代わりに動く。v4（2026-10-21・2 連単・参加無料・会計番号で 1 人 1 票）の画面。
   全店同じレースを同じ瞬間に流す: サーバーの時刻（DerbyCloud.serverNow）と /api/state・SSE に従って場面を進める。
   メモ: v2/V4_UI_TV_NOTES.md（場面ごとの見せ方・決まり）。中身の項目は v2/V4_CORE_NOTES.md、レースの映像は V4_RACE_NOTES.md。
   場面（#stage のクラス）:
     m-wait   レースとレースの間: 下に大きな時計「次のレース 21:00／投票は 20:57 から／あと m:ss」、右下に大きな QR「アプリ不要 スマホで参加・参加無料」。
              上の大きな枠は順に回す（data-wp）: 遊び方（how）→ 前のレースの結果と全店の当たった人（win）→ 前のレースのリプレイ（m-hl）→ 次のレースのパドック（pad）
     m-hl     前のレースのリプレイ（ゴール前〜リプレイ〜勝ち馬を seed から再現。帯に「1着 3番 → 2着 5番 12.4倍」）＋右に前のレースの結果＋下に次のレースの時計
     m-open   投票（投票の始まり openAt 〜 締切 closeAt。初めは 3 分）: パドック＋出馬表（脚質・調子・近 3 走）＋人気の組み合わせ上位 6（順番と倍率だけ）＋
              「全店で 42 人参加」＋大きな「締切まで あと m:ss」＋大きな QR
     m-live   締切 → ゲートイン → レース（右に 2 連単の人気上位 6 の確定倍率）→ ゴール → リプレイ・写真判定 → 勝ち馬 → 着順掲示板
     m-result 結果: 着順・「1着 3番 → 2着 5番 12.4倍」・全店の当たった人「上野 12番 たろう 1,300pt」。resultSec（既定 300 秒）か、スタッフの「次へ」で待ち時間へ
   走りはサーバーが決めた seed を Engine.replayRun で再現し、ゲートが開いてからの時間（serverNow − runAt）に合わせて進める
   （js/race3d.js の start({ run, clock })。途中から見始めたテレビは絵を描かずに追いつく。ゴール後なら結果へ）。
   一人用（?store= なし）は今までどおり js/game.js（index.html がどちらを読むか決める）。 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const QS = location.search;
  const STORE = decodeURIComponent((QS.match(/[?&]store=([^&#]+)/) || [])[1] || '');
  const MUTE = /[?&]mute=1/.test(QS);
  /* 見るだけ（?watch=1。2026-10-29 オーナー「投票終わった端末のみレースを観測できるように」）: スマホの投票ページの「レースを見る」で開く。テレビと同じ画面を同じ時刻で出すが、
     テレビとして名乗らない・進行役にならない・調子を数えない・読み込み直しの合図を受けない・SLOT へ切り替えない（index.html が tvhealth.js・tvswitch.js を読まない）・何も書かない。
     音は最初は消す（v2/watch.js の 🔇 を押すと出る）。画面の合わせ方・自分の予想・見られるかの確かめは v2/watch.js */
  const WATCH = /[?&]watch=1\b/.test(QS);
  const stageEl = $('stage');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  if (MUTE) Sfx.mute(true);
  /* 2026-10-20 オーナー「テレビから音を出すのはデフォルトでいい。音量調整は全部テレビのリモコンでやる」: 店のテレビ（Web デモ以外）は最初から音を出す。
     画面の「音ON/音OFF」のボタン・「決定ボタン（OK）を押すと音が出ます」の案内は出さない。前に保存された 'off'（casaDerby.sound）は使わずに消す。
     鳴るのは今までどおりレースの場面だけ（下の scene）。?mute=1 はテスト専用の無音（そのまま）。
     Fire TV のアプリ（casa SLOT の APK）は setMediaPlaybackRequiresUserGesture(false) なので、触らなくても音を作って鳴らせる。
     ふつうのブラウザは人が触るまで音を止めることがある → 何か押されたとき・レースの場面に入るたびに鳴らし直す（unlockAudio） */
  const AUTO_SOUND = !(window.DERBY_FIREBASE && window.DERBY_FIREBASE.demo) && !window.__derbyDemoPage && !WATCH;
  if (WATCH) Sfx.mute(true); // 見るだけ: 最初は音なし（押すと出る）
  if (AUTO_SOUND) { try { document.documentElement.classList.add('tv-autosnd'); } catch (e) { } }
  let audioOn = false; // 音を鳴らせる状態になったか（下の unlockAudio）
  /* 2026-10-19 オーナー「レース中以外は音を出さない」: 音の出口（js/audio.js の scene）は場面が「レース」（m-live）のときだけ開ける（setMode）。
     レース＝締切（「締切ました」）→ ファンファーレ → ゲートイン → 発走 → レース → ゴール → リプレイ・写真判定 → 勝ち馬のアップ → 着順掲示板（確定）まで。
     待ち受け・前のレースのハイライト・参加受付・投票・結果発表の画面は無音（パドックの蹄・結果の音・音ボタンの「ピッ」も鳴らさない） */
  if (Sfx.scene) Sfx.scene(false);
  stageEl.classList.add('v2');

  // ---------- 音のオン・オフ（game.js と同じ。状態は端末に保存） ----------
  (function soundButton() {
    const KEY = 'casaDerby.sound', btns = Array.from(document.querySelectorAll('.soundbtn'));
    if (AUTO_SOUND) { try { if (localStorage.getItem(KEY) != null) localStorage.removeItem(KEY); } catch (e) { } btns.forEach((b) => { b.hidden = true; b.tabIndex = -1; }); return; } // 店のテレビ: ボタンなし・S キーもなし・保存の 'off' は消す
    if (!btns.length) return;
    let saved = null; try { saved = localStorage.getItem(KEY); } catch (e) { }
    if (saved === 'off' || WATCH) Sfx.mute(true); // 見るだけ: 前に「音ON」にしていても最初は消す（保存もしない＝下の toggle）
    const show = () => { const off = Sfx.isMuted(); btns.forEach((btn) => { btn.classList.toggle('off', off); btn.setAttribute('aria-label', off ? '音を出す' : '音を消す'); btn.querySelector('small').textContent = off ? '音OFF' : '音ON'; }); };
    const toggle = () => { const off = !Sfx.isMuted(); Sfx.mute(off); if (!off) { unlockAudio(); Sfx.play('button'); } if (!WATCH) { try { localStorage.setItem(KEY, off ? 'off' : 'on'); } catch (e) { } } show(); };
    btns.forEach((btn) => { btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); btn.blur(); }); btn.addEventListener('keydown', (e) => e.stopPropagation()); });
    document.addEventListener('keydown', (e) => { if ((e.key === 's' || e.key === 'S') && !e.repeat && !e.ctrlKey && !e.metaKey) toggle(); });
    show();
  })();

  // ---------- 拡縮（game.js と同じ。2026-10-18: casa SLOT の「画面サイズ調整」をそのまま使う） ----------
  // SLOT はこのテレビで調整した枠を localStorage 'casa-slot-button.state.v1' の settings.screen（画面に対する割合 0〜1 の { x0, y0, x1, y1 }）に保存している。
  // Fire TV のアプリでは SLOT と DERBY が同じ場所から開くので、同じ値を読める。DERBY は読むだけで、書き換えない。
  // Web デモ（demo-config.js が先に読まれる）では使わない。枠があるときは SLOT と同じ計算（枠の左上へ動かし、縦と横を別々に伸縮して枠にぴったり合わせる）。枠が無い・小さすぎる・全画面なら今までどおり。
  const SLOT_KEY = 'casa-slot-button.state.v1';
  const IS_DEMO = !!(window.DERBY_FIREBASE && window.DERBY_FIREBASE.demo) || !!window.__derbyDemoPage;
  function slotScreen() {
    if (IS_DEMO) return null;
    let s = null;
    try { const raw = localStorage.getItem(SLOT_KEY); const st = raw ? JSON.parse(raw) : null; s = st && st.settings && st.settings.screen; } catch (e) { s = null; }
    if (!s || !(s.x1 - s.x0 >= 0.3 && s.y1 - s.y0 >= 0.3)) return null;
    if (s.x0 <= 0 && s.y0 <= 0 && s.x1 >= 1 && s.y1 >= 1) return null;
    return s;
  }
  function layout() {
    const vw = window.innerWidth, vh = window.innerHeight, sr = WATCH ? null : slotScreen();
    if (WATCH) { // 見るだけ（スマホ）: 大きさと位置は v2/watch.js（DerbyWatch.fit。横向き＝画面に収める・縦向き＝横いっぱい）。まだ読めていなければ横いっぱい
      const f = (window.DerbyWatch && DerbyWatch.fit && DerbyWatch.fit(vw, vh)) || { s: vw / 1600, x: 0, y: 0 };
      stageEl.style.transform = 'translate(' + f.x + 'px,' + f.y + 'px) scale(' + f.s + ')'; delete stageEl.dataset.calib;
      $('rotate').style.display = 'none';
      return;
    }
    if (sr) {
      const w = Math.max(1, (sr.x1 - sr.x0) * vw), h = Math.max(1, (sr.y1 - sr.y0) * vh);
      stageEl.style.transform = 'translate(' + sr.x0 * vw + 'px,' + sr.y0 * vh + 'px) scale(' + w / 1600 + ',' + h / 900 + ')';
      stageEl.dataset.calib = '1';
    } else {
      const s = Math.min(vw / 1600, vh / 900);
      stageEl.style.transform = 'translate(' + (vw - 1600 * s) / 2 + 'px,' + (vh - 900 * s) / 2 + 'px) scale(' + s + ')';
      delete stageEl.dataset.calib;
    }
    $('rotate').style.display = vh > vw && vw < 700 ? 'grid' : 'none';
  }
  window.addEventListener('storage', (e) => { if (!e.key || e.key === SLOT_KEY) layout(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) layout(); });
  window.addEventListener('resize', layout);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', layout);
  layout();

  // ---------- 画面の部品（v2 だけのもの）を足す ----------
  function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  const top = stageEl.querySelector('.top'), sndBtn = top.querySelector('.soundbtn');
  // 状態の札（2026-10-19 店内モニターの見やすさ）: どの場面も左上の同じ位置・同じ形で「いま何の時間か」を出す。色は 5 つ（緑＝受付・青＝投票・赤＝締切・紺＝レース・金＝結果）
  top.insertBefore(el('<div class="v2st" id="v2st"><i></i><b id="v2stT"></b></div>'), top.firstChild);
  top.insertBefore(el('<div class="v2clock" id="v2clock"><small id="v2clockLbl">発走まで</small><b id="v2clockNum">--:--</b></div>'), sndBtn);
  top.insertBefore(el('<div class="v2ppl" id="v2ppl"><small>全店で</small><b id="v2pplNum">0</b><small>人参加</small></div>'), sndBtn);
  top.insertBefore(el('<span class="v2store" id="v2store"></span>'), sndBtn);
  // テストレース（スタッフの「この店だけテストレース」）: 投票・レース・結果のあいだ、上の帯に赤い札（当たっても受け取りはない）
  top.insertBefore(el('<span class="v2testtag" id="v2testTag" hidden>テストレース</span>'), top.querySelector('.raceinfo') ? top.querySelector('.raceinfo').nextSibling : sndBtn);
  // 初参加ボーナス（2026-10-24 オーナー決定: そのスマホで初めて投票するレースは 2 票）: 投票のあいだ上の帯に「初参加は 2票！」（tv.css で m-open のときだけ見せる）
  top.insertBefore(el('<span class="v2bonus" id="v2bonus">初参加は<b>2票！</b></span>'), top.querySelector('#v2testTag').nextSibling);
  /* レースとレースの間（m-wait）: 上の大きな枠（遊び方・前のレースの結果）と、下の大きな時計（次のレース）。リプレイは m-hl・パドックは映像をそのまま見せる */
  stageEl.appendChild(el('<div class="v2wait" id="v2wait">' +
    '<div class="wpg how" id="v2wpHow"><h3>あそびかた</h3><div class="bn" id="v2howBonus"><b>初参加は 2票！</b><span>初めて投票するスマホは もう1票</span></div><ol>' + /* 初参加ボーナス（2026-10-24） */
      '<li><b>QR をスマホで読む</b><span>アプリは要りません</span></li>' +
      '<li><b>会計番号と ニックネームを入れる</b></li>' /* 2026-10-24 文字帳 w0217: 「会計番号は 2 けた」を消す */ +
      '<li><b>1着と2着を 順番どおりに当てる</b><span>締切までは 選び直せます</span></li>' +
    '</ol><p class="pay">当たれば <b>100<small class="pt">pt</small> × 倍率</b><span>リングチップでお渡し</span></p></div>' +
    /* スタンプラリーの説明（2026-11-04。デザインは deploy/promo/stamp-tv/final.html を枠の大きさに縮めたもの・ChatGPT 97 点）。数は管理画面の設定から renderStamp が入れる */
    '<div class="wpg stamp" id="v2wpStamp"><div class="st-hd"><small>スマホで投票するたびに</small><h3>スタンプが <em>たまる</em></h3></div>' +
      '<div class="st-row"><div class="st-box"><b class="lb">投票する</b><div class="nm">+<span id="v2stV">1</span><i>個</i></div><span class="sb">投票するだけでもらえる</span></div>' +
      '<div class="st-box win"><b class="lb">当たり</b><div class="nm">+<span id="v2stW">3</span><i>個</i></div><span class="sb">1着・2着を順番どおりに的中</span></div>' +
      '<div class="st-box"><b class="lb">おしい</b><div class="nm">+<span id="v2stN">1</span><i>個</i></div><span class="sb">選んだ2頭のどちらかが<br>1着か2着なら</span></div></div>' +
      '<div class="st-band"><div class="bg"><em id="v2stC">10</em>個で 2票目</div><div class="rt">同じレースにもう1票入れられます<br>使うとスタンプが<span id="v2stC2">10</span>個減ります</div></div>' +
      '<div class="st-ft"><span>テレビに結果が出たときに付きます</span><span>スマホのブラウザごとにたまります</span></div></div>' +
    /* 演出のヒント（2026-11-05 オーナー「演出あるかものやつってモニターに流した方がいい」）: 文は deploy/演出ほのめかし告知文_2026-11-04.txt の案 3。どれが・どう は言わず、場面だけ */
    '<div class="wpg hint" id="v2wpHint"><small class="hk">ご存じですか？</small><h3>このレースには <em>1着のヒント</em>が<br>隠れていることがあります</h3>' +
      '<div class="hs"><span>パドック</span><span>ゲートイン</span><span>レース中の景色</span><span>最後のコーナー</span></div>' +
      '<p class="hw">見てる人だけ、当たる。</p><small class="hn">出ない回もあります</small></div>' +
    /* 次のレースの出馬表（2026-11-05 オーナー「投票前でも次のレースの出走表ぐらいは流してもいい」）: 投票中の出馬表と同じ中身（脚質・調子・近 3 走）を大きく。renderWaitCard */
    '<div class="wpg ecard" id="v2wpCard"><div class="hd"><h3>次のレースの出馬表<small id="v2wpCardT"></small></h3><span class="cl"><i>脚質</i><i>調子</i><i>近3走</i></span></div><div class="rows" id="v2wpCardRows"></div></div>' +
    /* 次の大きいレース（2026-11-11 オーナー「金土だけ大きいレース」「管理画面で名前を決めて、モニターに次回の大きいレースがいつかを出す」「当選額の目標は書かない」「余計なことは書かないで、お客さんがワクワクするような感じで」）: 試作。データは S.big（無ければ TV.demoBig＝確認用） */
    '<div class="wpg big" id="v2wpBig"><i class="rays"></i><i class="tw t1"></i><i class="tw t2"></i><i class="tw t3"></i><i class="tw t4"></i><i class="tw t5"></i>' +
      '<i class="cf c1"></i><i class="cf c2"></i><i class="cf c3"></i><i class="cf c4"></i><i class="cf c5"></i><i class="cf c6"></i><i class="cf c7"></i><i class="cf c8"></i><i class="cf c9"></i><i class="cf c10"></i><i class="cf c11"></i><i class="cf c12"></i><i class="cf c13"></i><i class="cf c14"></i><i class="cf c15"></i><i class="cf c16"></i>' + /* 紙吹雪（2026-11-11「もっと派手に」） */
      '<small class="bk">次のビッグレース</small><h3 id="v2bigName"></h3>' +
      '<div class="bw"><span class="bd" id="v2bigDay"></span><b id="v2bigAt"></b><span class="bl" id="v2bigLeft"></span></div></div>' +
    '<div class="wpg win" id="v2wpWin"><div class="hd"><h3>前のレースの結果<small id="v2wpWinT"></small></h3><span class="cnt" id="v2wpWinCnt"></span><span class="pg"></span></div>' +
      '<div class="cmb" id="v2wpCombo"></div><div class="v2wl" id="v2wpList"><div class="inner"></div></div></div>' +
    '</div>'));
  // 次のレースの時計（待ち時間・リプレイ・結果の画面と同じ言葉: 「次のレース 21:00 発走」「投票は 20:57 から」「あと m:ss」）
  stageEl.appendChild(el('<div class="v2nx" id="v2nx"><div class="at"><small id="v2nxL">次のレース</small><b id="v2nxAt">--:--</b><em id="v2nxAtU">発走</em></div>' +
    '<div class="cd"><span id="v2nxOpen"></span><div class="left"><small id="v2nxLeftL">あと</small><b id="v2nxLeft">--:--</b></div><small class="nv" id="v2nxNv"></small></div><small class="mh" id="v2nxMh"></small>' +
    '<div class="today" id="v2nxToday" hidden></div></div>')); // v2nxNv: 次のレースがこの店で投票できないとき「（渋谷・上野 のみ投票）」（2026-10-26）／v2nxToday: 本日のレースの時刻の帯「13:00 ✓ 16:00 ✓ 19:00 次 22:00」（2026-10-27。待ち時間だけ。renderToday）
  /* 投票（m-open）の下の段: 締切までの大きな残り時間（1 つだけ）＋人気の組み合わせ上位 6（順番と倍率だけ。票の数は出さない） */
  stageEl.appendChild(el('<div class="v2info" id="v2info"><div class="cd" id="v2cd"><small id="v2cdLbl">締切まで あと</small><b id="v2cdNum">--:--</b><div class="cdl"><span id="v2cdSub"></span></div></div>' +
    '<div class="x6" id="v2x6"><h4>人気の組み合わせ<small>2連単</small></h4><ol id="v2x6List"></ol></div></div>'));
  // QR: 上の札「アプリ不要 スマホで参加」＋下に「参加無料」。QR の下の URL は出さない（テレビでは途中で折り返して読めない。2026-10-14 見た目の講評）。#v2qrUrl は中身だけ持つ（確認用）
  stageEl.appendChild(el('<div class="v2qr" id="v2qr"><div class="code" id="v2qrCode"></div><div class="tx" id="v2qrTx"><b><span>アプリ不要</span> <span>スマホで参加</span></b><small id="v2qrUrl" hidden></small></div><div class="free" id="v2qrFree"><span class="f1">参加無料</span><span class="f2">1人1票まで</span></div><div class="nv" id="v2qrWatch" hidden></div></div>')); // v2qrWatch: 他店だけのレースのとき QR の代わり「このレースは ○○ のみ投票」（2026-10-26。renderWatch）
  stageEl.appendChild(el('<div class="v2odds" id="v2odds"><h5><small>2連単</small>人気上位</h5><ol id="v2oddsList"></ol></div>')); // 中身は Race3D.Exacta（js/race3d.js）が描く
  stageEl.appendChild(el('<div class="v2strip" id="v2strip"><div class="ttl" id="v2stripTtl"></div><div class="crs" id="v2stripCrs"></div><div class="sep"></div><div class="ppl">全店で<b id="v2stripPpl">0</b>人参加</div><div class="stores" id="v2stripStores"></div><div class="soon">結果はまもなく</div></div>'));
  // リプレイ（m-hl）の右の列: 前のレースの結果（1着・2着・2 連単の倍率）と全店の当たった人の数
  stageEl.appendChild(el('<div class="v2hlw" id="v2hlw"><h5>前のレース<small id="v2hlwSub"></small></h5><div class="hlres" id="v2hlwRes"></div><div class="hlcnt" id="v2hlwCnt"></div></div>'));
  stageEl.appendChild(el('<div class="v2closed" id="v2closed">締切ました</div>'));
  /* ビッグレース（2026-11-11 試作）: 投票中・レース中の上の金の札（名前）／走る前の大きな名前／ゴールの金の紙吹雪 */
  stageEl.appendChild(el('<div class="v2bigBan" id="v2bigBan"><i>★</i><b id="v2bigBanN"></b><i>★</i></div>'));
  stageEl.appendChild(el('<div class="v2bigT" id="v2bigT"><small>ビッグレース</small><b id="v2bigTN"></b></div>'));
  stageEl.appendChild(el('<div class="v2bigConf" id="v2bigConf"><i class="g1"></i><i class="g2"></i><i class="g3"></i><i class="g4"></i><i class="g5"></i><i class="g6"></i><i class="g7"></i><i class="g8"></i><i class="g9"></i><i class="g10"></i><i class="g11"></i><i class="g12"></i><i class="g13"></i><i class="g14"></i><i class="g15"></i><i class="g16"></i><i class="g17"></i><i class="g18"></i><i class="g19"></i><i class="g20"></i><i class="g21"></i><i class="g22"></i><i class="g23"></i><i class="g24"></i><i class="g25"></i><i class="g26"></i><i class="g27"></i><i class="g28"></i></div>'));
  stageEl.appendChild(el('<div class="v2res" id="v2res"><div class="col l"><div class="rhd"><div class="v2st" id="v2st2"><i></i><b id="v2st2T"></b></div><h2 id="v2resTtl">レース結果</h2><span class="v2testtag" id="v2resTest" hidden>テストレース</span></div><div class="ord" id="v2resOrd"></div><div class="pay" id="v2resPay"></div><div class="foot" id="v2resFoot"><div class="nx" id="v2resNx"></div><div class="cdn"><small id="v2resNxL"></small><b id="v2resNxN"></b></div><div class="rest"><span id="v2resRestL"></span><span class="bar"><i id="v2resBar"></i></span><b id="v2resRestN"></b></div><div class="today" id="v2resToday" hidden></div></div></div>' + /* v2resToday: 下の帯の 2 行目「本日のレース 13:00 ✓ …」（2026-10-27） */
    '<div class="col r"><div class="head"><h3>全店の当たった人<small>当たり</small></h3><span id="v2resCnt"></span><span class="pg"></span></div><div class="v2wl" id="v2resList"><div class="inner"></div></div><div class="ract" id="v2resAct"><i class="phone" aria-hidden="true"><s></s></i><div><b id="v2resActB">当たった方は</b><span id="v2resAct1">スマホの画面を</span><span id="v2resAct2">スタッフへ見せてください</span></div></div><div class="rnote" id="v2resNote">本日中に リングチップでお渡し</div><div class="rhold" id="v2resHold" hidden></div><div class="rsub" id="v2resSub"></div></div>' +
    /* この店の当たった人を先に大きく（2026-11-07 オーナー）: 結果の画面の上に 8 秒だけ重ねる。v2/tv.js の localWin */
    '<div class="lw" id="v2resLw" hidden><div class="lw-in"><div class="lw-hd"><small>casa DERBY</small><h3 id="v2lwTtl"></h3><span class="lw-sub" id="v2lwSub"></span></div><div class="lw-cards" id="v2lwCards"></div><div class="lw-more" id="v2lwMore"></div><div class="lw-ft">スマホの画面を スタッフへ見せてください</div></div></div></div>'));
  // 通信が 15 秒以上切れたとき: 上に大きな帯（レース映像の真ん中は覆わない。QR はそのまま＝お客さんのスマホはテレビと別に通信している）
  // 2026-10-29 電波の悪い店: 大きな帯は「まだ何も映せない」ときだけ（起動・読み込み直しで通信がつながらず、手元の写しも無い）。映せている間は右上の小さな「通信中…」だけ。文言もおだやかに
  stageEl.appendChild(el('<div class="v2down" id="v2down"><b>まもなく始まります</b><span>通信をつないでいます</span></div>'));
  // 発走の時刻を過ぎても結果（seed）がまだ届かないとき（電波が悪い）: 映像の上に小さく。届いたら消えて、その時刻のところから走りを見せる（結果はいつも本物）
  stageEl.appendChild(el('<div class="v2hold" id="v2hold"><b>まもなく スタート</b><span>そのまま お待ちください</span></div>'));
  stageEl.appendChild(el('<div class="v2net" id="v2net">通信中…</div>'));
  stageEl.appendChild(el('<div class="v2net v2key" id="v2key"><b>このテレビは設定が必要です</b><span>スタッフにお知らせください</span><small>（スタッフの方へ）テレビの合言葉がありません\n管理画面のテレビの URL で開き直すか、管理画面の「進行役にする」で選んでください</small></div>'));
  stageEl.appendChild(el('<div class="v2snd" id="v2snd">決定ボタン（OK）を押すと音が出ます</div>'));
  // 進行役のテレビ（2026-10-19）: 管理画面で「進行役にする」を押されている間だけ、上の帯のまん中に確認の 4 けたの数字（オーナーが管理画面の数字と見くらべる）
  stageEl.appendChild(el('<div class="v2pair" id="v2pair" aria-live="polite"><small id="v2pairLbl">進行役の確認</small><b id="v2pairCode"></b></div>'));

  // ---------- クラウド ----------
  if (!window.DerbyCloud || !DerbyCloud.create) { console.error('casa DERBY v2: v2/client.js が読めません'); }
  // テレビの合言葉（RED TEAM 2026-10-14）: 発表前の結果（seed）はこれを持つテレビにだけ届く（スマホがテレビを名乗っても読めない）。
  // Firestore 版のテレビ用パスワードと同じく ?tvkey=...（別名 tv=）で 1 回開くと、そのテレビに覚えてアドレスから消す（管理画面の「店舗」のテレビの URL に入っている）。
  // 無い・違うと、結果はスマホと同じく発表のときにしか届かない（画面の隅に注意を出す）
  const TVKEY = WATCH ? null : (function () { // 見るだけ: 合言葉は使わない（読まない・覚えない）
    const K = 'casa.derby.tvkey', m = QS.match(/[?&](?:tvkey|tv)=([^&#]+)/);
    let v = null; try { v = m ? decodeURIComponent(m[1]) : null; } catch (e) { v = null; }
    // アドレスから消したあとも、ページの履歴（history.state）にも持っておく: 端末の保存（localStorage）が消えても、読み込み直し（reload）で合言葉を失わない
    //（2026-10-14 回帰: 通しテストが保存を消して読み込み直すと、最初からいたテレビ 3 台が合言葉を失い、発表まで結果（seed）が届かずレースを描けなかった）
    let hs = null; try { hs = history.state && history.state.tvkey ? String(history.state.tvkey) : null; } catch (e) { hs = null; }
    try {
      if (v) {
        localStorage.setItem(K, v);
        if (localStorage.getItem(K) === v) history.replaceState(Object.assign({}, history.state || {}, { tvkey: v }), '', location.href.replace(/([?&])(?:tvkey|tv)=[^&#]*&?/g, '$1').replace(/[?&](#|$)/, '$1')); // 覚えられたときだけ消す（覚えられない端末では URL に残す）
      } else {
        v = localStorage.getItem(K) || hs;
        if (v && !localStorage.getItem(K)) localStorage.setItem(K, v); // 履歴から戻せたら保存し直す
        if (v && !hs) history.replaceState(Object.assign({}, history.state || {}, { tvkey: v }), '', location.href);
      }
    } catch (e) { v = v || hs; }
    return v || null;
  })();
  let tvAuth = null; // サーバーの答え: true（合言葉 OK）/ false（無い・違う）/ null（Firestore 版など、使わない）
  /* テレビの調子（2026-10-29 オーナー「現場が電波悪いんだって気づければいい」。v2/tvhealth.js）: 数えるだけ。画面・レース・通信は変えない（5 分ごとの名乗りに h を付けるだけ）。
     ?health=0 で止める（比べるテスト用）。何が起きてもテレビは止めない（全部 try） */
  const HM = (() => { try { return !WATCH && !/[?&]health=0\b/.test(QS) && window.DerbyTvHealth ? DerbyTvHealth.create() : null; } catch (e) { return null; } })();
  const hmDo = (f) => { if (!HM) return; try { f(HM); } catch (e) { /* 数えられなくてもテレビは続ける */ } };
  const C = window.DerbyCloud && DerbyCloud.create ? DerbyCloud.create(WATCH ? { store: STORE, role: 'watch' } : { store: STORE, role: 'tv', tvKey: TVKEY, health: HM }) : null; // 見るだけ: テレビとして名乗らない（v2/client.js・client-firestore.js の role watch）
  const now = () => (C && C.serverNow ? C.serverNow() : Date.now());
  /* 進行役のテレビ（2026-10-19）: 数字は「確認中」の間だけ（最長 3 分）。選ばれた・外れたときは 8 秒だけ知らせる（ふだんは何も出さない） */
  {
    let was = null, msgT = 0; window.__derbyPair = null;
    // 置き場所: 上の帯の「発走の時刻」の札のすぐ右（左の状態の札の長さで動くので、出すたびと 1 秒ごとに合わせる）。ロゴには重ねない
    const place = () => {
      const b = $('v2pair'); if (!b.classList.contains('show')) return;
      const sr = stageEl.getBoundingClientRect(), k = sr.width / 1600 || 1, ri = stageEl.querySelector('.top .raceinfo'), lg = stageEl.querySelector('.top .logo');
      const r = ri && ri.getBoundingClientRect(), lr = lg && lg.getBoundingClientRect(), w = b.offsetWidth || 170;
      let x = r && r.width ? (r.right - sr.left) / k + 14 : 700; if (lr && lr.width) x = Math.min(x, (lr.left - sr.left) / k - 14 - w);
      b.style.left = Math.max(20, Math.round(x)) + 'px';
    };
    setInterval(place, 1000);
    const show = (lbl, code, cls) => { const b = $('v2pair'); $('v2pairLbl').textContent = lbl; $('v2pairCode').textContent = code || ''; b.className = 'v2pair show' + (cls ? ' ' + cls : ''); place(); };
    const hide = () => { $('v2pair').className = 'v2pair'; };
    if (C && C.onPair && !WATCH) C.onPair((p) => {
      window.__derbyPair = p; // テスト用（window.DERBY.pair）
      clearTimeout(msgT);
      if (p.asking && p.code) show('進行役の確認', p.code);
      else if (was !== null && p.decider !== was) { show(p.decider ? (p.role === 'backup' ? '予備の進行役になりました' : '進行役になりました') : '進行役を外れました', '', 'msg'); msgT = setTimeout(hide, 8000); }
      else hide();
      was = !!p.decider;
    });
  }
  let S = null;                    // いちばん新しい /api/state
  // 店ごとの設定（/api/state の settings）: 場面の有無と長さ・回し方・テストモード
  const ST = () => (S && S.settings) || {};
  const scene = (k) => !(ST().scenes && ST().scenes[k] === false);
  const sceneSec = (k) => { const v = ST().sceneSec && Number(ST().sceneSec[k]); return v > 0 ? v : null; };
  const runMode = () => ST().mode || 'auto';
  const cache = {};                // レース id → Race（state・race イベントで更新）
  let lastOk = performance.now(), sseErr = false;
  let link = null;                 // Firestore 版: つながっているか（{ up, at }。2026-10-29 下の「通信の印」）
  let seenSeq = null;              // store.nextSeq（スタッフの「次へ」）
  let seenReload = null;           // store.reloadSeq（管理画面の「テレビを読み込み直す」）
  // 管理画面からの読み込み直し: アドレスに _r=（時刻）を付けて開き直す（index.html が v2 のファイルの版にも使う＝古いファイルを使わない）
  // 合図（reloadSeq・reload）は reloadWithUpdate へ: Fire TV のアプリの中なら、先に新しい版を取り込んでから開き直す（下の「自動アップデート」）
  function doReload() { if (TV.reloading) return; TV.reloading = true; try { const u = new URL(location.href); u.searchParams.set('_r', Date.now().toString(36)); let kept = null; try { kept = localStorage.getItem('casa.derby.tvkey'); } catch (e) { } if (TVKEY && kept !== TVKEY) u.searchParams.set('tvkey', TVKEY); location.replace(u.toString()); } catch (e) { location.reload(); } } // 保存に合言葉が無い端末は URL で渡す（開いたらまた消える）
  function keepRace(r) { if (!r || !r.id) return r; const o = cache[r.id]; cache[r.id] = o ? Object.assign(o, r) : r; if (view && view.id === r.id && cache[r.id].cues) applyCues(cache[r.id]); /* 結果と一緒に演出が届いた: 映しているレースならすぐ渡す（ゲートインの前） */ return cache[r.id]; }
  function applyState(s) {
    if (!s || typeof s !== 'object') return;
    S = s; lastOk = performance.now(); sseErr = false;
    // 馬の見た目（全店共通の設定）: 本物寄りを使うかもしれないなら、レースの区切りより前に部品を読み込んでおく（v2/core.js の horseLookFor）
    { const hs = s.settings || {}; if ((hs.horseLook === 'real' || hs.horseLookPrev === 'real' || /[?&]horse=real\b/.test(QS)) && window.Race3D && Race3D.loadHorseReal) Race3D.loadHorseReal(); }
    if (typeof s.tvAuth === 'boolean') tvAuth = s.tvAuth;
    ['open', 'live', 'last', 'next', 'watch'].forEach((k) => { if (s[k]) s[k] = keepRace(s[k]); }); // watch: 他店だけのレース（2026-10-26）も覚えておく（締切のあと同じように流す）
    const seq = s.store && s.store.nextSeq;
    if (seq != null) { if (seenSeq != null && seq > seenSeq) onNext(); seenSeq = seq; }
    const rs = s.store && s.store.reloadSeq;
    if (rs != null) { if (seenReload != null && rs > seenReload && !WATCH) reloadWithUpdate(); seenReload = rs; } // 見るだけ: 店のテレビの読み込み直しの合図では読み込み直さない
    if (s.store && s.store.name) { $('v2store').textContent = s.store.name + (/店$/.test(s.store.name) ? '' : '店') + (ST().test || (s.open && s.open.test) || (s.live && s.live.test) ? '（テスト）' : ''); $('v2store').classList.toggle('test', !!(ST().test || (s.open && s.open.test) || (s.live && s.live.test))); } /* テストのレース（2026-10-19。スタッフの「この店だけテストレース」）もテストモードの店と同じ印 */
    renderQR();
  }
  function onNext() { // スタッフの「次へ」: いま出している結果画面を閉じる。回し方が「スタッフが開始」の店では、次のレース（走っていれば今のレース）を流す合図
    if (TV.resultRace) { TV.dismissed[TV.resultRace.id] = true; }
    TV.armed = true;
    TV.nextAt = performance.now();
  }
  let badStore = false; // URL の store= が登録にない（打ちまちがい・削除した店舗）: 「通信中…」のままにせず、直し方を出す
  let refreshing = 0; // 読み直しの途中（2026-10-29: 返事が遅いときに 10 秒ごとの読み直しを重ねない。30 秒たったら次を始める）
  async function refresh() {
    if (!C) return;
    if (refreshing && performance.now() - refreshing < 30000) return;
    refreshing = performance.now();
    try { applyState(await C.state()); badStore = false; }
    catch (e) { sseErr = true; badStore = !!(e && e.code === 'no_store'); if (badStore) { const n = $('v2net'); n.classList.add('show', 'full'); n.innerHTML = '<b>このテレビは設定が必要です</b><span>スタッフにお知らせください</span><small>（スタッフの方へ）店舗「' + esc(STORE) + '」が見つかりません<br>管理画面のテレビの URL で開き直してください</small>'; } } // 画面全体を覆う（ふつうの画面や QR を出さない）
    finally { refreshing = 0; }
  }
  // 古いレースは捨てる（何日もつけっぱなしのテレビでメモリが増え続けないように）
  function pruneCache() {
    const lim = now() - 2 * 3600e3, keep = {};
    ['open', 'live', 'last', 'next', 'watch'].forEach((k) => { if (S && S[k]) keep[S[k].id] = 1; });
    if (view) keep[view.id] = 1; if (TV.resultRace) keep[TV.resultRace.id] = 1; if (TV.playing) keep[TV.playing] = 1;
    Object.keys(cache).forEach((id) => { const r = cache[id]; if (!keep[id] && r && (r.endAt || r.at || 0) < lim) { delete cache[id]; delete TV.done[id]; delete TV.dismissed[id]; delete TV.skipped[id]; delete missing[id]; } });
  }
  const missing = {};
  async function getRace(id) { if (!C || !id || missing[id] > performance.now()) return null; const q = C.race(id); q.then(keepRace, () => {}); /* 10 秒を過ぎてから届いた返事も覚える */ try { const r = await Promise.race([q, sleep(10000).then(() => null)]); return r ? cache[r.id] || r : null; } catch (e) { if (e && e.status === 404) missing[id] = performance.now() + 60000; return null; } } // 2026-10-29: 返事が来なくても 10 秒で戻る（結果を待つ間に止まらない）
  let subStop = null; // 見張りを止める関数（見るだけ: 窓を閉じるときに止める。投票ページの Firebase の見張りを残さない）
  if (C) {
    (async () => { try { await C.syncClock(); } catch (e) { } await refresh(); })();
    setInterval(() => { if (C.syncClock && !TV.playing && (!C.usage || C.usage.tick('tv.clock', 29 * 60000))) C.syncClock().catch(() => {}); }, 30 * 60 * 1000); /* 読み取りの枠（2026-11-25）: 進行役はいつもどおり・ほかのテレビは節約で 4 倍・最低限と上限でしない */ /* 2026-11-14 無料枠: 時刻合わせ 5 分 → 30 分（1 回で 3 回読み書きする） */ // b203: レースを流している間は時刻合わせをしない（合わせ直しで馬が飛ぶ）
    setInterval(() => { if (!C.usage || C.usage.tick('tv.refresh', 29000)) refresh(); }, 30000); /* 読み取りの枠（2026-11-25）: 同上（見張りで届くので止めても画面は進む） */ // SSE が黙って止まっていても取り直す（2026-11-14 無料枠: 10 秒 → 30 秒）
    setInterval(() => { try { pruneCache(); } catch (e) { console.error(e); } }, 10 * 60 * 1000);
    try {
      subStop = C.subscribe({
        hello(h) { lastOk = performance.now(); sseErr = false; if (h && typeof h.tvAuth === 'boolean') tvAuth = h.tvAuth; hmMock(true); },
        open() { lastOk = performance.now(); sseErr = false; hmMock(true); },
        state(s) { applyState(s); hmMock(true); },
        race(r) { keepRace(r); lastOk = performance.now(); },
        next(n) { lastOk = performance.now(); if (!n || !n.store || n.store === STORE) { if (n && n.nextSeq != null) seenSeq = n.nextSeq; onNext(); } },
        reload(x) { lastOk = performance.now(); if (WATCH) return; if (!x || !x.store || x.store === STORE) reloadWithUpdate(); },
        error() { sseErr = true; hmMock(false); },
        link(l) { link = l; hmDo((H) => H.link(!(l && l.up === false))); }, // Firestore 版: つながっているか（2026-10-29）。テレビの調子の「切れた回数・秒」もこれで
      });
    } catch (e) { console.error(e); }
  }
  if (WATCH) { const stop = () => { const f = subStop; subStop = null; if (f) { try { f(); } catch (e) { } } try { const rr = raceView && raceView.renderer; if (rr) { rr.dispose(); if (rr.forceContextLoss) rr.forceContextLoss(); } } catch (e) { } }; /* 閉じるとき: 見張りを止め、3D の絵の記憶（WebGL）もすぐ手放す */ window.__derbyWatchStop = stop; window.addEventListener('pagehide', stop); }
  // テレビの調子: 模擬クラウドは見張り（SSE）のエラー・届いたで切れた／つながった。Firestore 版は上の link だけ（手元の写しでも state が届くので）
  function hmMock(up) { if (!(C && C.backend === 'firestore')) hmDo((H) => H.link(up)); }
  try { window.addEventListener('offline', () => hmDo((H) => H.link(false))); window.addEventListener('online', () => hmDo((H) => { if (!(C && C.backend === 'firestore')) H.link(true); })); } catch (e) { /* noop */ }
  // 通信の印: 15 秒以上なにも届かない、または接続が切れている
  // 2026-10-19: 段階的に。切れてすぐ〜15 秒は右下の小さな「通信中…」、15 秒以上なにも届かなければ上に大きな帯（#v2down）
  /* 2026-10-29 電波の悪い店（オーナー「電波が悪くても行けるようにしといて」）: お客さんに怖い表示を見せない。
     - 小さな「通信中…」（右上）: 模擬クラウドは今までどおり（つながりのエラー・15 秒なにも届かない）。Firestore 版は SDK が「手元の写し」になった（link.up === false）・端末がオフライン。
       Firestore 版は毎秒の画面の更新が手元の写しでも続くので「なにも届かない」では分からない → 見張りの知らせ（client-firestore.js の link）で見る
     - 大きな帯（#v2down）: まだ何も映せない（最初の状態が無い）まま 15 秒たったときだけ。レース・投票・待ち時間を映している間は出さない */
  setInterval(() => {
    const quiet = performance.now() - lastOk, fs = !!(C && C.backend === 'firestore'), lk = fs ? link || C.link : null;
    const off = (typeof navigator !== 'undefined' && navigator.onLine === false) || (lk && lk.up === false) || !!(S && S.fromSnap); // fromSnap: 手元の写しだけで映している（まだつながっていない）
    const bad = !C || badStore || off || (fs ? !S && quiet > 5000 : sseErr || quiet > 15000);
    $('v2net').classList.toggle('show', bad); if (!badStore && $('v2net').textContent !== '通信中…') { $('v2net').textContent = '通信中…'; $('v2net').classList.remove('full'); }
    $('v2down').classList.toggle('show', !badStore && (!C || (!S && quiet > 15000))); stageEl.classList.toggle('v2bad', badStore || tvAuth === false); $('v2key').classList.toggle('show', tvAuth === false && !badStore);
  }, 1000);

  // ---------- レース映像 ----------
  // 見るだけ（スマホ）: 画質の指定（?q= ?lite= ?hd=）が無ければ Fire TV と同じ軽い描き方（ふつうのスマホでもなめらかに。js/race3d.js の 'tv'）
  if (WATCH && window.R3D && !R3D.quality && !/[?&](q|lite|hd)=/.test(QS)) R3D.quality = 'tv';
  const raceView = new Race($('race'));
  raceView.timeScale = 1;
  raceView.no800 = true; // 2026-10-20 オーナー「消して」: 残り 800m の縦の札（js/race3d.js）は店内モニターでは出さない
  raceView.tvHud = true; // 2026-10-23 デザイン見直し: 映像の上の小さな文字（TIME・残り・パドックの字幕）を大きく、飾りの文字（距離・速さ・コース名）は出さない。結果の組み合わせの帯の馬番は角丸の四角（js/race3d.js）
  raceView.ordBig = true; // 2026-10-20 オーナー「画面中央にもっと大きく」: レース中の通過順の丸（js/race3d.js）を大きく・横だけまん中に（一人用のゲームは今まで通り）
  const T = Engine.TYPES;
  let view = null;                 // いま映像に入っているレース（Race オブジェクト）
  let viewOdds = null;             // 参考の単勝倍率（v4 の画面では出さない。実況の声が使うだけ）
  // パドックの字幕（映像の左下）: 脚質・能力・調子／近 5 走（出馬表と同じ成績＝v2/form.js）。v4: 単勝の倍率は出さない（投票は 2 連単だけ）
  raceView.info = (i) => { const h = view.horses[i], t = T[h.type] || { label: '' }; return { line1: t.label + '　' + '★'.repeat(h.stars) + '☆'.repeat(Math.max(0, 5 - h.stars)) + '　調子 ' + h.cond.mark + h.cond.label, line2: '近走 ' + formOf(h, view).past.join('-') + ' 着' }; };
  const is3D = () => !!(raceView.glcv && window.Race3D && Race3D.timeline);
  function giEnd() { return (raceView.giPlan && raceView.giPlan.end) || 8; }   // ゲートインの長さ（js/race3d.js の台本。2026-10-14 に約 13 秒 → 約 8 秒）
  // 映像にレース R を入れる（同じなら何もしない）。パドックは受付の間ずっと（paddockSec を大きく）
  /* レース R の馬の見た目（'cute' | 'real'）: サーバーがレースごとに決めた R.horseLook。無ければ設定から同じ決まりで
     （受付の始まり openAt が「変えた時刻＋猶予」horseLookFrom より後なら新しい見た目、前なら前の見た目＝全店そろう・途中で変わらない） */
  function lookOf(R) {
    if (R && (R.horseLook === 'cute' || R.horseLook === 'real')) return R.horseLook;
    const hs = ST(), from = Number(hs.horseLookFrom) || 0, open = R ? Number(R.openAt != null ? R.openAt : R.at) || 0 : 0;
    return (!from || open >= from ? hs.horseLook : hs.horseLookPrev) === 'real' ? 'real' : 'cute';
  }
  /* 確定演出（2026-10-16 オーナー決定。木の実・観客の服・看板・雲・ゲートインの遅れ・最終コーナーの目の光で勝ち馬をほのめかす）:
     サーバー／決める係が結果と一緒に決めた R.cues（合言葉のあるテレビにだけ届く）を、映像に渡す（js/race3d.js の setCues。無い版は何もしない）。
     形は { fruit: { horse: 2 } | null, crowd, sign, cloud, gateLate, eye }（horse は 0 始まり）。結果がまだ無いレース・リセットは null。
     確認用の上書き ?cues=fruit:2,eye:2（0 始まりの馬の添字。結果が無いときだけ＝写真を撮るため） */
  const CUE_Q = (() => { const m = QS.match(/[?&]cues=([^&#]*)/); if (!m) return null; const o = {}; decodeURIComponent(m[1]).split(',').forEach((p) => { const kv = /^([A-Za-z]+):(\d)$/.exec(p.trim()); if (kv) o[kv[1]] = { horse: Number(kv[2]) }; }); return Object.keys(o).length ? o : null; })();
  const cuesOf = (R) => (R && R.cues) || (R && R.result && R.result.cues) || null;
  function applyCues(R) {
    const c = cuesOf(R) || (R && R.result ? null : CUE_Q) || null, inc = (R && R.result && R.result.incident) || null, key = JSON.stringify([c, inc]);
    if (TV.cuesKey === key && TV.cuesId === (R && R.id)) return;
    TV.cues = c; TV.incident = inc; TV.cuesKey = key; TV.cuesId = R && R.id;
    if (raceView.setCues) { try { raceView.setCues(c); } catch (e) { console.error(e); } }
    if (raceView.setIncident) { try { raceView.setIncident(inc); } catch (e) { console.error(e); } } // 脱落（落馬・競走除外。2026-11-04）: ゲートインの前に渡す
  }
  function useRace(R, odds, force) {
    viewOdds = odds || R.odds || null;
    // 同じレースでも、まだ走り出す前（パドック）で馬の見た目の決まりが変わった・本物寄りの部品が読み終わったときは作り直す（待ち時間のパドックで先に作ったレースを、設定が届いたあと全店そろえるため）
    const want = lookOf(R), lookStale = raceView.setHorseLook && raceView.phase === 'idle' && (want !== (raceView.horseLookReq || 'cute') || (want === 'real' && raceView.horseLook !== 'real' && window.R3D && R3D.HorseReal));
    if (!force && view && view.id === R.id && !lookStale) { applyCues(R); renderHorses(); return; }
    if (isBig(R) && Array.isArray(R.horses)) R.horses.forEach((h) => { h.special = true; }); // ビッグレースの特別な馬（金のふちと星のゼッケン。js/r3d/horse3d.js）
    view = R; raceView.paddockSec = 1e9; raceView.gateShot = false;
    if (raceView.setHorseLook) raceView.setHorseLook(lookOf(R)); // 馬の見た目はレースを入れるときだけ決める（走っている途中では変えない）
    applyCues(R); // 映像を作る前に渡す（結果がまだなら null か ?cues= の上書き。結果が届いたら keepRace・playRace でもう一度）
    raceView.setRace(R);
    bcPhase('reset');
    renderHeader(R); renderHorses();
  }
  // 文字が枠に入りきらないときだけ小さくする（途中で切らない・折り返さない。2026-10-14 見た目の講評: 9 文字の馬名が「…」で切れていた）
  function fitText(e, max, min) {
    if (!e) return; e.style.fontSize = max + 'px'; if (!e.clientWidth) return;
    let f = max; while (f > min && e.scrollWidth > e.clientWidth + 1) { f -= 1; e.style.fontSize = f + 'px'; }
  }
  /* 2026-12-02: fitText は幅を整数に丸めて 1px の余りを許すので、1px 足らずのはみ出しを見逃すことがある。「…」で切る枠ではそれだけで 1 文字まるごと欠ける
     （受け取り待ちの枠で 7 文字の名前が「ポーカーキ…」）→ 字の幅を小数まで測り、入るまでもう少しだけ小さく */
  function overBy(e) { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width - e.getBoundingClientRect().width; }
  function fitTight(e, min) { if (!e || !e.clientWidth) return; let f = parseFloat(getComputedStyle(e).fontSize) || min; while (f > min && (overBy(e) > 0.05 || e.scrollWidth > e.clientWidth)) { f -= 1; e.style.fontSize = f + 'px'; } }
  function fitNames() { document.querySelectorAll('#horses .horse .l1 b').forEach((b) => fitText(b, 38, 22)); } // 2026-10-19: 店内モニター向けに大きく。v4: 倍率の列がないぶん 38px まで
  /* 2026-10-23 見直し（オーナー「レイアウトからはみ出てる」）: CSS の大きさのまま入らないときだけ小さくする（最小は 6 割）。
     大きな数字（残り時間が 10 分以上・1 時間以上の「1:59:59」）と、当たった人のニックネーム（8 文字・当選額 100,000pt でも「…」で切らない） */
  function fitCss(e, minK, box) { // box: はみ出しを測る枠（無ければ自分）。枠に入るまで 1px ずつ小さく
    if (!e) return; e.style.fontSize = ''; box = box || e;
    const over = () => {
      if (!box.clientWidth) return false;
      if (box.scrollWidth > box.clientWidth + 1) return true;
      if (box === e) return false;
      // 枠の内側の余白（padding）にはみ出していても scrollWidth では分からない → 自分と親の左右の端を枠の中身の端とくらべる
      const br = box.getBoundingClientRect(), k = br.width / (box.offsetWidth || 1), cs = getComputedStyle(box);
      const lo = br.left + ((parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.borderLeftWidth) || 0)) * k - 1, hi = br.right - ((parseFloat(cs.paddingRight) || 0) + (parseFloat(cs.borderRightWidth) || 0)) * k + 1;
      for (let x = e; x && x !== box; x = x.parentElement) { const r = x.getBoundingClientRect(); if (r.left < lo || r.right > hi) return true; }
      return false;
    };
    if (!over()) return;
    const max = Math.floor(parseFloat(getComputedStyle(e).fontSize) || 30), min = Math.max(12, Math.round(max * (minK || 0.6)));
    let f = max; while (f > min && over()) { f -= 2; e.style.fontSize = f + 'px'; }
  }
  const fitLen = new WeakMap(); // 文字数が変わったときだけ測り直す（4 回/秒の書き換えで毎回測らない。要素ごと＝作り直した要素は測り直す）
  function setFit(id, text, boxSel, minK) { const e = $(id); if (!e) return; if (e.textContent !== text) e.textContent = text; const k = text.length + '|' + TV.mode + '|' + innerWidth + '|' + stageEl.className; if (fitLen.get(e) !== k) { fitLen.set(e, k); fitCss(e, minK, boxSel ? e.closest(boxSel) : null); } }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitNames()).catch(() => {});
  function horsePic(i, kind) { try { return raceView.portrait ? raceView.portrait(i, kind) : null; } catch (e) { return null; } }
  /* 出馬表（2026-10-19 オーナー「出走表には直近の成績と、逃げとかの特徴は書いていいよ」。2026-10-20「馬の調子を出馬表にも」）:
     番号・馬名（主役）｜脚質（色の札）｜調子｜近 3 走の着順（左が前走。1〜3 着は金・銀・銅の四角）。
     v4（2026-10-21）: 単勝の倍率の列はなくした（投票は 2 連単だけ。倍率は下の「人気の組み合わせ」とスマホで見る） */
  function cardHead() {
    const h4 = stageEl.querySelector('.side .card h4'); if (!h4 || h4.dataset.v4) return;
    h4.dataset.v3 = '1'; h4.dataset.v4 = '1'; h4.innerHTML = '<span class="t">出馬表</span><span class="c">脚質</span><span class="c">調子</span><span class="c">近3走</span>';
  }
  function renderHorses() {
    const box = $('horses'); if (!view) return; box.innerHTML = ''; cardHead();
    view.horses.forEach((h, i) => {
      const t = T[h.type] || { label: '?', color: '#ccc' }, d = document.createElement('div'), fm = formOf(h, view);
      d.className = 'horse v3 v4'; d.style.setProperty('--fc', h.color);
      d.innerHTML =
        '<div class="main"><div class="l1"><span class="no" style="background:' + h.color + ';color:' + h.ink + '">' + h.no + '</span><b>' + esc(h.name) + '</b></div></div>' +
        '<i class="v3ty" style="background:' + t.color + '">' + t.label + '</i>' +
        /* 調子（2026-10-20）: パドックの字幕と同じ h.cond（js/engine.js の CONDS）。大きな印＋下に小さく言葉。色は 良い＝赤・普通＝茶・悪い＝青 */
        (h.cond ? '<span class="v3cd c' + (h.cond.mul > 1 ? 'u' : h.cond.mul < 1 ? 'w' : 'n') + '" aria-label="調子 ' + esc(h.cond.mark + h.cond.label) + '"><b>' + esc(h.cond.mark) + '</b><small>' + esc(h.cond.label) + '</small></span>' : '<span class="v3cd"></span>') +
        '<span class="v3fm" aria-label="近3走 ' + fm.recent.join('・') + '着">' + fm.recent.map((p) => '<i class="p' + p + '">' + p + '</i>').join('') + '</span>';
      box.appendChild(d);
    });
    fitNames();
  }
  /* 金額は「pt」（2026-10-20 オーナー決定）: 数字のすぐ後ろに小さく。3 桁ごとのカンマ */
  const amt = (n) => Math.round(Number(n) || 0).toLocaleString('ja-JP');
  const ptH = (n) => amt(n) + '<small class="pt">pt</small>';
  /* オッズは倍率（2026-10-19）: いつも小数 1 桁（1.0〜999.9）。ox＝数字だけ、oxH＝数字＋小さな「倍」。
     v4: 当選額 ＝ 100pt × 2 連単の倍率 を 100pt 単位に切り上げ（DerbyForm.payFor。12.4 倍 → 1,300pt） */
  const FORM = window.DerbyForm || { odds: (o) => (Number(o) > 0 ? (Math.round(Number(o) * 10) / 10).toFixed(1) : '—'), formOf: (h) => ({ past: h.past || [], recent: (h.past || []).slice(0, 3) }), payFor: (o) => { const t = Math.max(10, Math.round(Number(o) * 10)); return Number.isFinite(t) ? Math.ceil(t / 10 - 1e-9) * 100 : 0; } };
  const ox = (o) => FORM.odds(o);
  const oxH = (o) => (Number(o) > 0 ? ox(o) + '<small class="bai">倍</small>' : '—');
  /* 流れる数字（2026-12-29）: 倍率は今までと同じ「小数 1 桁」（ox と同じ丸め）。部品（js/vendor/number-flow.min.js の CasaFlow）が無い・倍率が無いときは oxH と同じ字を返す */
  const FLOW = () => (window.CasaFlow && window.CasaFlow.ok() ? window.CasaFlow : null);
  const oxFlowH = (o) => { const F = FLOW(), h = F && Number(o) > 0 ? F.h(o, { d: 1 }) : ''; return h ? h.replace('></number-flow>', '>' + ox(o) + '</number-flow>') + '<small class="bai">倍</small>' : oxH(o); }; // 入れ物の中にも今までと同じ字を入れておく（画面には出ない。textContent で倍率を読む試験・道具がそのまま読める）
  const flowInit = (root) => { const F = FLOW(); if (F) F.init(root); };
  const payFor = (o) => (FORM.payFor ? FORM.payFor(o) : 0);
  // 馬番の四角（色つき）。i は 0 始まりの添字
  const chipH = (R, i) => { const h = R && R.horses && R.horses[i]; return h ? '<i class="hc" style="background:' + h.color + ';color:' + h.ink + '">' + h.no + '</i>' : '<i class="hc">' + (i + 1) + '</i>'; };
  /* 2 連単の組み合わせ（結果・リプレイ・前のレース）: 「1着 [3]番 → 2着 [5]番 12.4倍」。odds が無ければ倍率なし */
  function comboH(R, first, second, odds) {
    return '<span class="c1"><small>1着</small>' + chipH(R, first) + '<small>番</small></span><span class="ar">→</span><span class="c2"><small>2着</small>' + chipH(R, second) + '<small>番</small></span>' + (Number(odds) > 0 ? '<b class="co">' + oxH(odds) + '</b>' : '');
  }
  const comboOf = (R) => { const rs = R && R.result; if (!rs) return null; const o = rs.order || [], a = Number.isInteger(rs.winner) ? rs.winner : o[0], b = Number.isInteger(rs.second) ? rs.second : o[1]; const odds = rs.comboOdds != null ? rs.comboOdds : rs.finalExacta && rs.finalExacta[a + '-' + b]; return Number.isInteger(a) && Number.isInteger(b) ? { first: a, second: b, odds: Number(odds) || 0 } : null; };
  // 当たった人の 1 行の名前: 「上野 12番 たろう」（会計番号は 2 けた。無ければ番号なし）
  const billH = (w) => '<span class="bl">' + (w && w.bill != null && w.bill !== '' ? esc(w.bill) + '<small>番</small>' : '') + '</span>'; // 列をそろえるため、番号が無くても空の枠
  // 近走の着順（v2/form.js。馬名＋営業日の種。営業日の区切りは設定の dayStartHour）
  const formOf = (h, R) => FORM.formOf(h, (R && R.at) || now(), ST().dayStartHour, (R && R.horses && R.horses.length) || 6);
  /* いつも日本時間（Fire TV の時間帯の設定がずれていても）。2026-10-26 オーナー「25 時表記」: 営業日の時計（区切り dayStartHour＝ふだん 5 時より前は +24。深夜 1:00 → 25:00）。
     時は 0 を付けない（9:05・25:00）。中身の Core.fmtBizTime（0 付きの HH:MM）があればそれを使って先頭の 0 だけ取る */
  const dayStartHour = () => { const x = S && ((S.tuning && S.tuning.dayStartHour) != null ? S.tuning.dayStartHour : ST().dayStartHour); const h = Number(x); return Number.isFinite(h) ? h : 5; };
  const hhmm = (ms) => {
    const h = dayStartHour(), CORE = window.DerbyCore || window.Core;
    if (CORE && CORE.fmtBizTime) return String(CORE.fmtBizTime(ms, h)).replace(/^0(\d:)/, '$1');
    const d = new Date(ms + 9 * 3600e3), hr = d.getUTCHours(); return (hr < h ? hr + 24 : hr) + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  };
  /* レースごとに投票できる店（2026-10-26 オーナー。race.storeIds: 店の id の並び。null＝全店）。この店が入っていないレースは「見るだけ」（state.watch） */
  const canVote = (r) => !r || r.canVote === true || (r.canVote !== false && (!Array.isArray(r.storeIds) || r.storeIds.indexOf(STORE) >= 0));
  const storeNames = (ids) => (ids || []).map(storeName).join('・');
  const watchRace = () => { const w = S && S.watch; return w && w.closeAt && now() < w.closeAt && !canVote(w) ? w : null; }; // 投票が始まっている他店だけのレース
  const openRace = () => (S && S.open) || watchRace() || null; // 投票の画面に映すレース（この店で投票できるものが先）
  const raceTitle = (R) => (R.no ? '第' + R.no + 'レース' : hhmm(R.at) + ' 発走');
  function renderHeader(R) {
    $('raceNo').textContent = raceTitle(R);
    $('raceDist').textContent = R.dist + 'm';
    $('raceSurf').textContent = R.surface === 'turf' ? '芝' : 'ダート'; $('raceSurf').className = 'chip ' + R.surface;
    $('raceWeather').textContent = { sunny: '☀ 晴れ', cloudy: '☁ くもり', rain: '☂ 雨' }[R.weather] || '';
  }
  function fmtLeft(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(ss).padStart(2, '0');
  }
  function storeName(id) { const L = (S && S.stores) || []; const s = L.find((x) => x.id === id); return s ? s.name : id || ''; }
  function ppl(R) { const p = R && R.participants; return p ? p.total || 0 : 0; }

  // ---------- QR（店ごとの参加 URL） ----------
  let qrFor = '';
  function renderQR() {
    if (!window.DerbyQR || !STORE) return;
    const url = DerbyQR.joinURL(STORE); if (url === qrFor) return; qrFor = url;
    $('v2qrUrl').textContent = url.replace(/^https?:\/\//, '');
    Promise.resolve(DerbyQR.render($('v2qrCode'), url, { size: 236, margin: 3, ecl: 'M' })).then(sizeQR).catch((e) => { qrFor = ''; console.warn('QR', e); });
  }
  renderQR();
  /* QR の大きさ（オーナー 2026-10-14「QRはかなり大きくしていいかも」）: 1 マスが整数の画素になる大きさを場面ごとに選ぶ（にじまない）。
     受付・待ち時間 340〜360px、ハイライト 260〜280、結果 240〜260 をねらう（その範囲に整数のマスが無ければいちばん近いもの）。
     SVG の中の白い余白は 3 マス。まわりの白い枠（10px 以上）と合わせて 4 マス以上の余白になる。CSS の --qo / --qh / --qr で使う */
  const QR_RANGE = { qw: [340, 360], qo: [256, 271], qh: [260, 280], qr: [198, 214] }; // 2026-10-23 デザイン見直し: 投票・結果の QR は見出しの帯と「参加無料・1人1票まで」を枠の中に入れたので、枠の高さ（投票 371px）に収まる大きさ。上限を超えない（qo・qr） // v4: qw＝待ち時間（右の列いっぱい）・qo＝投票（下に「参加無料」の札があるぶん少し小さく）
  function qrPx(w, lo, hi) { const a = Math.floor(hi / w), b = Math.ceil(lo / w); if (a >= b) return a * w; const lo2 = Math.max(1, a) * w, hi2 = b * w; return lo - lo2 <= hi2 - hi ? lo2 : hi2; }
  function sizeQR() { const sv = $('v2qrCode').querySelector('svg'), vb = sv && sv.viewBox && sv.viewBox.baseVal, w = vb ? vb.width : 0; if (!w) return; const q = $('v2qr'); Object.keys(QR_RANGE).forEach((k) => q.style.setProperty('--' + k, Math.min(k === 'qo' || k === 'qr' ? QR_RANGE[k][1] : 1e9, qrPx(w, QR_RANGE[k][0], QR_RANGE[k][1])) + 'px')); q.dataset.modules = w; }

  // ---------- 場面の切り替え ----------
  let holdKey = ''; // 受け取り待ちの枠の中身の印（resHold。2026-11-17）
  const TV = { mode: '', playing: null, done: {}, dismissed: {}, skipped: {}, armed: false, resultRace: null, resultFrom: 0, hl: null, waitSince: 0, nextAt: 0, log: [], wp: { page: '', since: 0, n: 0, key: '' } };
  function setMode(m) {
    if (TV.mode === m) return;
    TV.mode = m; TV.log.push([Math.round(now()), m]); if (TV.log.length > 50) TV.log.shift();
    if (Sfx.scene) Sfx.scene(m === 'live'); // 音はレースの場面だけ（上の説明）
    if (m === 'live' && AUTO_SOUND && !audioOn) unlockAudio(); // 店のテレビ: 音が止められていたら、レースに入るときにもう一度鳴らし直す
    if ((m === 'open' || m === 'live') && raceView && raceView.boatHold === true) { raceView.boatHold = false; raceView.offWas = true; } // 競馬の投票・本番に入るときは、casa BOAT の「描かない」を必ず外す（念のため。ふつうは v2/tv-boat.js が先に外す。2026-11-20）
    ['m-wait', 'm-hl', 'm-open', 'm-live', 'm-result'].forEach((c) => stageEl.classList.toggle(c, c === 'm-' + m));
    { const b = (m === 'open' || m === 'live') && isBig(view); stageEl.classList.toggle('bigrace', b); if (b) $('v2bigBanN').textContent = bigName(view); } // ビッグレース（2026-11-11 試作）
    if (m !== 'wait') { delete stageEl.dataset.wp; TV.wp.page = ''; }
    if (m !== 'result' && stageEl.dataset.hold) { $('v2res').classList.remove('hold'); stageEl.dataset.hold = ''; holdKey = ''; } // 受け取り待ちの印は結果の画面を出ている間だけ（2026-11-17）
    if (m !== 'open') { stageEl.classList.remove('v2-watch'); $('v2qr').classList.remove('watch'); $('v2qrWatch').hidden = true; watchKey = ''; } // 他店だけのレースの印は投票の画面だけ（2026-10-26）
  }
  // 時刻からいまの場面を決める（4 回/秒）。レースの再生（playRace）・ハイライトは自分で続きを進める
  function decide() {
    if (!S) return;
    if (raceView.boatHold === true && !(window.BOATTV && BOATTV.active)) boatHold(false); // 念のため: casa BOAT の画面が出ていないのに「描かない」が残っていたら外す（2026-11-20）
    const t = now();
    const races = Object.keys(cache).map((k) => cache[k]).filter((r) => r && r.closeAt && (!r.storeId || r.storeId === STORE));
    // 1) 走っているレース（締切〜結果発表）。ハイライト中なら止めて切り替える
    let live = (S.live && !TV.done[S.live.id]) ? S.live : races.find((r) => !TV.done[r.id] && r.closeAt <= t && r.revealAt && t < r.revealAt && r.status !== 'upcoming' && r.status !== 'open');
    // 投票の締切の瞬間: 次の状態（締切後＝live）が届くまでの 1〜2 秒、投票の画面から待ち時間の画面に一瞬もどっていた → 映していた投票のレースをそのまま流し始める（結果は playRace が待つ）
    { const O = S.open || S.watch; if (!live && TV.mode === 'open' && view && O && view.id === O.id && !TV.done[O.id] && t >= O.closeAt && t < O.closeAt + 20000) live = O; } // 他店だけのレース（watch）も同じ
    if (TV.playing) { TV.hold = null; return; }
    if (C && C.usage && C.usage.stopped && C.usage.stopNote) { TV.hold = null; showWait(t); return; } // 停止（2026-12-12）: 読むのを止めたテレビ（進行役でない）は待ち画面にして案内を出す（下の tickLabels）
    if (live && t >= live.closeAt) { const sk = skipLive(live, t); if (sk === 'hold') return; if (!sk) { stopHighlight(); playRace(live); return; } } // hold: 参加人数が決まるまで今の画面のまま
    // 投票の画面に映すレース: この店で投票できるレース（S.open）。無ければ他店だけのレース（S.watch。2026-10-26。QR の所に「このレースは ○○ のみ投票」）
    const O = S.open && t < S.open.closeAt ? S.open : watchRace(), open = O && t >= (O.openAt || 0) ? O : null;
    // 2) 結果画面（終わったばかりのレース。途中から見始めたテレビは結果発表〜endAt の間なら最後の結果）
    let R = TV.resultRace;
    //    受け取りがまだの人がこの店にいる間は endAt を過ぎても結果画面のまま（2026-11-17。unpaidOf）。読み込み直したテレビもその間は結果を出す
    if (!R && S.last && S.last.result && S.last.revealAt <= t && (t < S.last.endAt || unpaidOf(cache[S.last.id] || S.last, t).length) && !TV.dismissed[S.last.id] && !TV.skipped[S.last.id] && TV.resultShownFor !== S.last.id) { R = TV.resultRace = S.last; TV.resultFrom = performance.now(); }
    if (R) {
      const cur = cache[R.id] || R, urgent = !!open; // 次のレースの投票が始まったら投票の画面を優先（結果画面で時刻表を止めない。2026-10-14 リーダーの決め）。受け取り待ちの延長もここで終わる
      const endAt = cur.endAt || Infinity, wait = t >= endAt ? unpaidOf(cur, t) : [];
      TV.hold = !TV.dismissed[R.id] && !urgent && wait.length ? { id: cur.id, since: endAt, list: wait.slice() } : null; // 受け取り待ちで延ばしている（v2/announce.js が 5 分おきに声で知らせる）
      if (!TV.dismissed[R.id] && (t < endAt || wait.length) && !urgent) { showResult(cur); return; }
      TV.resultShownFor = R.id; TV.resultRace = null; stageEl.dataset.lw = ''; // 一度閉じた結果は出し直さない（レースごと。映像を見逃したレース＝結果が遅れて届いた等も結果画面は出す。QA3）
    } else TV.hold = null;
    // 3) 投票（openAt〜closeAt。v4 の S.open は投票の時間の中だけ。それより前は待ち時間＝S.next）
    if (open) { stopHighlight(); showOpen(open); return; }
    // 4) 待ち時間: 次のレースのパドック と 前のレースのハイライト を交互に
    showWait(t);
  }
  /* 回し方（settings.mode）: レースの時刻は全店共通のまま、この店のテレビで流すかどうかだけ決める。
     bet＝この店の参加が 0 人なら流さず待ち時間（結果も出さない）、staff＝スタッフの「次へ」があるまで待ち時間（押されたら今のレースから流す。1 レースごと）。auto＝いつも流す */
  function skipLive(R, t) {
    if (WATCH) return false; // 見るだけ: 投票した人だけが見る＝流す（店の回し方「スタッフが開始」の合図はスマホには届かない）
    const m = runMode(); let skip = false;
    // bet: 締切直後（closed＝結果を決めている途中）は参加人数がまだ 0 のことがある（Firestore 版は決まるまでレースの participants が空）→ 最大 15 秒は決めずに待つ
    //（以前は一瞬「待ち時間」に切り替わってから流れ始めた。コードレビュー 2026-10-14）
    if (m === 'bet' && R.status === 'closed' && !(R.participants && R.participants.total > 0) && (t || now()) < R.closeAt + 15000) return 'hold';
    if (m === 'bet') { const by = R.participants && R.participants.byStore; skip = !!by && !(by[STORE] > 0); }
    else if (m === 'staff') skip = !TV.armed;
    if (skip) TV.skipped[R.id] = true; else delete TV.skipped[R.id];
    return skip;
  }
  /* 2026-10-28 lite2（テレビの画質「さらになめらか（最軽量）」のときだけ）: 映像が画面に出ていない間（結果の画面・待ち時間の遊び方／前のレースの当たった人のページ）は 3D を描かない。
     消えていく 0.6 秒は描き続け、映像が出る場面になったらすぐ描き直す（js/race3d.js の startIdle が offscreen を見る） */
  let offSince = 0;
  function liteOffscreen() {
    if (!window.R3D || !R3D.xlite || !raceView) return;
    const hid = TV.mode === 'result' || (TV.mode === 'wait' && stageEl.dataset.wp && stageEl.dataset.wp !== 'pad');
    if (!hid) { offSince = 0; raceView.offscreen = false; return; }
    if (!offSince) offSince = performance.now();
    raceView.offscreen = performance.now() - offSince > 600;
  }
  setInterval(() => { try { decide(); tickLabels(); liteOffscreen(); } catch (e) { console.error(e); } }, 250);
  /* テレビの調子（2026-10-29）: 映像のなめらかさ。
     - 1 秒ごと: 3D が動いている間（画面に出ていて、0.5 秒以内に描いた）のコマの数（js/race3d.js の perf.frames を読むだけ）
     - 0.1 秒以上かかった重い処理（ブラウザの longtask の知らせ。毎コマの仕事なし）を、3D が動いている間だけ数える
     - レースの間だけ（ゲートインから勝ち馬のアップまで）: 毎コマ、3D が描いた時刻（lastDrawAt）の差を 1 つ足すだけ（下の raceMeter）。2D の映像はコマの間 */
  const animOn = () => !!(raceView && raceView.perf && is3D() && document.visibilityState === 'visible' && !raceView.offscreen && performance.now() - (raceView.lastDrawAt || 0) < 500);
  if (HM) {
    setInterval(() => hmDo((H) => H.fpsTick(raceView.perf ? raceView.perf.frames : 0, animOn())), 1000);
    try { if (typeof PerformanceObserver !== 'undefined' && (PerformanceObserver.supportedEntryTypes || []).indexOf('longtask') >= 0) new PerformanceObserver((l) => hmDo((H) => { if (!animOn()) return; l.getEntries().forEach((e) => { if (e.duration >= 100) H.longFrame(); }); })).observe({ entryTypes: ['longtask'] }); } catch (e) { /* 無い端末は数えない */ }
    HM.extra = () => { let q = ''; try { q = localStorage.getItem('casa.derby.q') || ''; } catch (e) { /* noop */ } const p = window.__derbyPair; return { ver: UPD.pageV || '', q, r: p && p.decider ? (p.role === 'backup' ? 'b' : 'p') : '' }; };
  }
  let raceStop = null; // レースの間の見張り（DerbyTvHealth.meter。tools/smooth-bench.html と同じもの）
  function raceMeterStart(id) { if (!HM || raceStop) return; hmDo(() => { raceStop = DerbyTvHealth.meter(HM, id, is3D() ? () => raceView.lastDrawAt : null); }); }
  function raceMeterEnd() { const s = raceStop; raceStop = null; if (s) hmDo(() => s()); }

  // ---------- 投票（openAt 〜 closeAt） ----------
  function showOpen(R) {
    if (TV.mode !== 'open' || !view || view.id !== R.id) { useRace(R, R.odds); }
    setMode('open');
    renderWatch(R); // 他店だけのレース（2026-10-26）: QR の枠を「このレースは ○○ のみ投票」に
    renderTop6(R);
    // 締切の 8 秒前からは発走地点へ（「まもなく発走」）。パドックを切った店はずっと発走地点、長さの設定があれば投票の始まりからその秒数だけ
    const t = now(), left = R.closeAt - t, ps = sceneSec('paddock');
    const fullGate = scene('gate') && (sceneSec('gate') || 99) >= giEnd() - 0.5; // ゲートインを切った・短くした店は締切のあともパドックのまま
    if (raceView.paddockSec > 1e8 && raceView.phase === 'idle' && ((left < 8000 && fullGate) || !scene('paddock') || (ps && t > (R.openAt || 0) + ps * 1000))) raceView.paddockSec = Math.max(0, raceView.t);
  }
  /* 人気の組み合わせ上位 6（2026-10-20 オーナー: 実際の票が多い順。票が 0・同じなら倍率の低い順。テレビには順番と倍率だけ＝票の数は出さない）。
     サーバー／決める係が並べた R.exactaTop を使う（無い古い版は Race3D.Exacta.top で同じ決まり） */
  function top6Of(R) {
    if (!R) return [];
    const XA = window.Race3D && Race3D.Exacta, n = (R.horses || []).length;
    let L = Array.isArray(R.exactaTop) && R.exactaTop.length ? R.exactaTop : XA && XA.top ? XA.top(R.exacta, R.participants && R.participants.combos, 6) : [];
    L = (L || []).filter((x) => x && Number.isInteger(+x.first) && Number.isInteger(+x.second) && +x.first !== +x.second && +x.first >= 0 && +x.second >= 0 && +x.first < n && +x.second < n).slice(0, 6);
    return L.map((x) => ({ first: +x.first, second: +x.second, odds: Number(x.odds) || 0 }));
  }
  /* 2026-10-26 オーナー「選ばれていない店はテレビに他店のレースを見るだけで映す」: 投票の画面（倍率の表・人気の組み合わせ・締切まで）はそのまま、
     QR の枠（アプリ不要 スマホで参加／参加無料・1人1票まで）の代わりに同じ枠の中へ 大きく「このレースは 渋谷・上野 のみ投票」、小さく「この店は 21:30 のレースから参加できます」
     （この店の次に投票できるレースが無ければ「本日のこの店のレースは終了しました」）。枠の大きさは QR のときと同じ（tv.css の .v2qr .nv） */
  let watchKey = '';
  function nextVotable(t) { // この店が次に投票できるレース（投票中のものは除く）
    const L = [S && S.open, S && S.next].concat((S && S.upcoming) || []).filter((r) => r && r.at > t && canVote(r) && !(S.open && r.id === S.open.id && t >= (r.openAt || 0)));
    return L.sort((a, b) => a.at - b.at)[0] || null;
  }
  function renderWatch(R) {
    const w = !canVote(R), q = $('v2qr'), nv = $('v2qrWatch');
    stageEl.classList.toggle('v2-watch', w); q.classList.toggle('watch', w);
    if (!w) { watchKey = ''; nv.hidden = true; return; }
    const nx = nextVotable(now()), key = R.id + '|' + (R.storeIds || []).join(',') + '|' + (nx ? nx.id + nx.at : '-') + '|' + ((S && S.stores) || []).length;
    if (key === watchKey) return; watchKey = key;
    nv.hidden = false;
    nv.innerHTML = '<div class="nv1"><small>このレースは</small><b id="v2qrWatchS">' + esc(storeNames(R.storeIds)) + '</b><small>のみ投票</small></div>' +
      '<div class="nv2">' + (nx ? 'この店は<br><b>' + hhmm(nx.at) + '</b> のレースから<br>参加できます' : '本日のこの店のレースは<br>終了しました') + '</div>'; // 3 行（枠の幅 ≈ 265px に「この店は 21:35 のレースから」は入らない）
    fitCss($('v2qrWatchS'), 0.6, nv); // 店の名前が多いときは小さく（枠からはみ出さない）
  }
  let top6Key = '';
  function renderTop6(R) {
    const L = top6Of(R), key = R.id + '|' + L.map((x) => x.first + '-' + x.second + ':' + x.odds).join(',');
    if (key === top6Key) return; top6Key = key;
    /* 2026-12-29 オーナー「数字の動きを競馬・競艇に入れる」: 倍率が変わったら、数字が 1 桁ずつ流れて切り替わる（js/vendor/number-flow.min.js）。
       行の数が同じ間は行を作り直さず、組み合わせと数字だけ入れ替える（作り直すと動かない）。部品が無い・古いブラウザは今までどおりの字 */
    const ol = $('v2x6List'), pr = (x) => chipH(R, x.first) + '<s></s>' + chipH(R, x.second);
    const rows = ol.querySelectorAll('li:not(.none)');
    if (L.length && rows.length === L.length && rows[0].querySelector('number-flow')) {
      L.forEach((x, k) => { rows[k].querySelector('.pr').innerHTML = pr(x); const f = rows[k].querySelector('number-flow'); if (f) { window.CasaFlow.set(f, x.odds); f.textContent = ox(x.odds); } });
      return;
    }
    ol.innerHTML = L.length ? L.map((x, k) => '<li><em>' + (k + 1) + '</em><span class="pr">' + pr(x) + '</span><b>' + oxFlowH(x.odds) + '</b></li>').join('') : '<li class="none">倍率を計算しています</li>';
    flowInit(ol);
  }
  // ---------- 次のレース ----------
  // 次のレース（時計に出す）: いま投票中のレース → 投票の始まりを待っているレース → 時刻表のこの先の 1 つ（まだ作られていなければ時刻だけ）
  /* 2026-10-26: このテレビの時刻表は「見えるレース全部」（他店だけのレースも）。投票中（open・watch）→ そのあとは発走の早い順（next・時刻表の upcoming のいちばん近いもの） */
  /* casa BOAT とつなぐ（2026-11-23 オーナー「次は競馬なんだ、次はボートのレースなんだ、が全部分かるように」）: ボートのこのあとの時刻は、同じページの v2/tv-boat.js（window.BOATTV.nexts）から読む（読み取りは増えない）。
     ボートの情報が無い（ボートを始めていない店・古い部品・まだ届いていない）ときは空の並び・boatLinked は false ＝ 下の所は今までと 1 画素も変わらない:
       ① 待ち時間・結果の画面の「本日のレース」の帯（renderToday）に、ボートの時刻を時刻順にまぜる（水色の札「ボート」）。「次」の印は、競馬とボートを合わせていちばん近い 1 つに
       ② 結果の画面の下の帯（次のレース）: 次に来るのがボートなら「このあと ボート ○:○○ 締切・投票は ○:○○ から」と受付開始までの残り時間
       ③ 待ち時間の時計: 残り時間の言い方をボートとそろえる（「投票開始まで あと」→「受付開始まで あと」。ボートの情報が届いている店だけ）＋次に来るのがボートなら小さく「その前に ボートレース ○:○○ 締切」 */
  function boatNexts() { try { const B = window.BOATTV, L = B && typeof B.nexts === 'function' ? B.nexts(now()) : null; return Array.isArray(L) ? L.filter((x) => x && x.at > 0) : []; } catch (e) { return []; } }
  const boatLinked = () => { try { return !!(window.BOATTV && BOATTV.linked === true); } catch (e) { return false; } };
  function nextInfo() {
    if (!S) return null;
    const t = now(), O = S.open || watchRace(); if (O) return O;
    const L = [S.next].concat((S.upcoming || []).filter((x) => x && (!x.storeId || x.storeId === STORE) && x.at > t)).filter((x) => x && x.at > t);
    return L.sort((a, b) => a.at - b.at)[0] || null;
  }
  /* ---------- 本日の出走時間（2026-10-27 オーナー「本日の出走時間を店ごとにテレビとスマホへ」） ----------
     state.today（Core.todayRaces: 時刻表からこの営業日の、この店が投票できるレースだけ。テストレース・手で作ったレースは入らない）を
     待ち時間の時計（.v2nx）のいちばん下と、結果の画面の下の帯（.foot）の 2 行目に「本日のレース 13:00 ✓ 16:00 ✓ 19:00 次 22:00 25:00」。
     済み（発走の時刻を過ぎた）は薄く ✓、次は金で「次」、そのあとはふつう。済み・次はテレビの時計で見る（状態が古くても時刻が来れば ✓ に）。
     時刻表にこの店のレースが無い日は小さく「本日のこの店のレースはありません」。state に today が無い（古い中身）なら帯を出さない。
     帯に入りきらないときは、済みのものを古い順に「…」にまとめる（文字は小さくしない＝22px 以上を守る） */
  const todayKey = {};
  function renderToday(id) {
    const e = $(id); if (!e) return;
    const L = S && Array.isArray(S.today) ? S.today : null, t = now();
    if (!L) { if (!e.hidden) { e.hidden = true; e.innerHTML = ''; todayKey[id] = ''; } return; }
    const all = L.map((x) => ({ time: hhmm(x.at), done: x.at <= t, at: x.at }));
    { const BL = boatNexts(); if (BL.length) { BL.forEach((x) => all.push({ time: hhmm(x.at), done: false, at: x.at, bt: true })); all.sort((a, b) => a.at - b.at); } } // casa BOAT のこのあとの時刻を時刻順にまぜる（2026-11-23。無ければ今までどおり）
    const ni0 = all.findIndex((x) => !x.done);
    const items = all.slice(0, (ni0 < 0 ? all.length : ni0) + 12), ni = ni0 < 0 ? -1 : ni0; // 次のあとは 12 個まで（1 日に何本もある店。それより先は帯に入らない）
    const key = items.map((x) => x.time + (x.done ? 'd' : '') + (x.bt ? 'b' : '')).join(',') + '|' + ni + '|' + innerWidth + '|' + TV.mode;
    if (todayKey[id] === key && !e.hidden) return; todayKey[id] = key;
    e.hidden = false;
    if (!items.length) { e.innerHTML = '<span class="tl">本日のレース</span><span class="none">本日のこの店のレースはありません</span>'; return; }
    const chip = (x, i) => '<span class="rc' + (x.bt ? ' bt' : '') + (x.done ? ' done' : i === ni ? ' nx' : '') + '">' + (x.bt ? '<s>ボート</s>' : '') + '<b>' + esc(x.time) + '</b>' + (x.done ? '<i>✓</i>' : i === ni ? '<i>次</i>' : '') + '</span>'; // bt: casa BOAT のレース（水色の札。2026-11-23）
    const draw = (from) => { e.innerHTML = '<span class="tl">本日のレース</span>' + (from ? '<span class="more">…</span>' : '') + items.slice(from).map((x, k) => chip(x, k + from)).join(''); };
    draw(0);
    const keep = ni < 0 ? items.length - 1 : ni; // 次のレース（無ければ最後の 1 つ）は必ず残す
    for (let from = 1; from <= keep && e.scrollWidth > e.clientWidth + 1; from++) draw(from);
  }
  function nextRaceOf() { // 映像（パドック）に入れられる次のレース（馬のいるもの）
    const N = nextInfo(); if (!N) return null;
    if (N.horses) return N;
    const r = cache[N.id]; if (r && r.horses) return r;
    if (!TV.fetching) { TV.fetching = true; getRace(N.id).finally(() => { TV.fetching = false; }); }
    return null;
  }
  /* ---------- レースとレースの間（m-wait）: 上の大きな枠を順に回す ----------
     how（遊び方）→ win（前のレースの結果・全店の当たった人）→ replay（前のレースのリプレイ＝m-hl）→ pad（次のレースのパドック）→ how …
     前のレースが無い（今日の 1 レース目の前）・取り消しのレースは win・replay を飛ばす。3D が無いときは replay を飛ばす。
     投票の始まりの 45 秒前からは pad のまま（投票の画面と同じ映像につなぐ）。1 枠の秒数は ?wpsec=秒（テスト用）で変えられる */
  const WP_SEC = Number((QS.match(/[?&]wpsec=(\d+)/) || [])[1] || 0);
  const WP_LEN = { big: 12, how: 12, stamp: 14, hint: 11, win: 15, card: 15, pad: 14 };
  function prevRace() { const P = S && S.last; return P && P.result && !P.refunded ? P : null; }
  function wpPages(N, P) {
    const L = ['how'];
    if (bigNext()) L.push('big'); // 次の大きいレース（2026-11-11 試作）
    if (ST().stamp) L.push('stamp'); // スタンプラリーがオンのときだけ（2026-11-04）
    L.push('hint'); // 演出のヒント（2026-11-05）
    if (P) L.push('win');
    if (P && is3D()) L.push('replay');
    if (N && N.horses) L.push('card', 'pad'); // 次のレースの出馬表 → パドック（2026-11-05）
    return L;
  }
  function wpLen(page) {
    if (WP_SEC) return WP_SEC;
    if (page === 'win') { const ctl = pagerCtl.get($('v2wpList')); return Math.min(36, Math.max(WP_LEN.win, ctl && ctl.pages > 1 ? ctl.pages * 6 + 2 : 0)); }
    return WP_LEN[page] || 12;
  }
  const BIGDEMO = /[?&]bigdemo=1/.test(QS);
  function isBig(R) { return !!(R && (R.big || BIGDEMO)); }
  function bigName(R) { return (R && R.bigName) || (BIGDEMO && TV.demoBig && TV.demoBig.name) || (BIGDEMO ? '金曜グランプリ' : 'ビッグレース'); }
  function flash(id) { const e = $(id); e.classList.remove('show'); void e.offsetWidth; e.classList.add('show'); }
  function bigNext() { const B = (S && S.big) || TV.demoBig; return B && B.at > now() ? B : null; }
  function renderBig() {
    const B = bigNext(); if (!B) return;
    const d = new Date(B.at), t = new Date(now()), WDJ = '日月火水木金土';
    const day0 = (x) => { const y = new Date(x); y.setHours(y.getHours() - 6); y.setHours(0, 0, 0, 0); return y.getTime(); }; // 営業日（朝 6 時で日付を切る）
    const dd = Math.round((day0(d) - day0(t)) / 86400000);
    $('v2bigName').textContent = B.name || '大きいレース';
    $('v2bigDay').textContent = (d.getMonth() + 1) + '月' + d.getDate() + '日（' + WDJ[d.getDay()] + '）';
    $('v2bigAt').textContent = hhmm(B.at);
    $('v2bigLeft').textContent = dd <= 0 ? '今夜！' : dd === 1 ? 'あした' : 'あと ' + dd + ' 日';
  }
  function setWp(page, P) {
    const W = TV.wp; W.page = page; W.since = performance.now(); W.n++;
    stageEl.dataset.wp = page;
    if (page === 'win' && P) renderWaitWin(P);
    if (page === 'stamp') renderStamp();
    if (page === 'card') renderWaitCard();
    if (page === 'big') renderBig();
  }
  function renderWaitCard() { // 次のレースの出馬表（映像に入れた次のレース view の馬。投票中の出馬表 renderHorses と同じ中身）
    const box = $('v2wpCardRows'); if (!view || !view.horses) { box.innerHTML = ''; return; }
    $('v2wpCardT').textContent = view.at ? hhmm(view.at) + ' 発走' : '';
    box.innerHTML = view.horses.map((h) => {
      const t = T[h.type] || { label: '?', color: '#ccc' }, fm = formOf(h, view), c = h.cond;
      return '<div class="r"><span class="no" style="background:' + h.color + ';color:' + h.ink + '">' + h.no + '</span><b class="nm">' + esc(h.name) + '</b>' +
        '<i class="ty" style="background:' + t.color + '">' + t.label + '</i>' +
        (c ? '<span class="cd c' + (c.mul > 1 ? 'u' : c.mul < 1 ? 'w' : 'n') + '"><b>' + esc(c.mark) + '</b><small>' + esc(c.label) + '</small></span>' : '<span class="cd"></span>') +
        '<span class="fm">' + fm.recent.map((p) => '<i class="p' + p + '">' + p + '</i>').join('') + '</span></div>';
    }).join('');
  }
  function renderStamp() { // スタンプの数（管理画面の「調整」の値。1 レースで最大 vote+win+near 個）
    const x = ST().stamp; if (!x) return;
    $('v2stV').textContent = x.vote; $('v2stW').textContent = x.win; $('v2stN').textContent = x.near; $('v2stC').textContent = x.cost; $('v2stC2').textContent = x.cost;
  }
  function showWait(t) {
    if (raceView.boatHold === true) return; // casa BOAT の画面の間（2026-11-20 D1）: 待ち時間の映像（パドックの作り直し・リプレイ）を始めない。ボートが終わったら続きから
    if (TV.hl) return; // リプレイ中（終わったら自分で戻る）
    const N = nextRaceOf(), NI = nextInfo(), P = prevRace();
    const soon = NI && NI.openAt && NI.openAt - t < 45000; // 投票の始まりがもうすぐならパドックのまま
    // 映像: 次のレースのパドック（無ければ今日の最後のレースのパドック）
    if (N && N.horses) { if (!view || view.id !== N.id || raceView.phase !== 'idle') useRace(N, N.odds, true); }
    else if (S.last && S.last.horses && (!view || raceView.phase !== 'idle')) useRace(S.last, S.last.odds, true);
    const fresh = TV.mode !== 'wait';
    setMode('wait');
    const W = TV.wp, pages = wpPages(N, P);
    if (soon && pages.indexOf('pad') >= 0) { if (W.page !== 'pad') setWp('pad', P); return; }
    if (fresh || !W.page || pages.indexOf(W.page) < 0) { // 待ち時間に入ったとき: 前のレースがあればその結果から（結果の画面のすぐあとなら遊び方から）
      const start = TV.wpNext && pages.indexOf(TV.wpNext) >= 0 ? TV.wpNext : pages[0]; TV.wpNext = null;
      if (start === 'replay') { TV.wpNext = pages[(pages.indexOf('replay') + 1) % pages.length]; playHighlight(P); return; }
      setWp(start, P); return;
    }
    if (performance.now() - W.since < wpLen(W.page) * 1000) { if (W.page === 'win' && P && TV.wpWinFor !== P.id + '|' + (P.winners ? P.winners.length : 'x')) renderWaitWin(P); return; }
    const nx = pages[(pages.indexOf(W.page) + 1) % pages.length];
    if (nx === 'replay') { TV.wpNext = pages[(pages.indexOf('replay') + 1) % pages.length]; playHighlight(P); return; }
    setWp(nx, P);
  }
  // 前のレースの結果（待ち時間の win の枠）: 「1着 [3]番 → 2着 [5]番 12.4倍」＋全店の当たった人「上野 12番 たろう 1,300pt」
  function renderWaitWin(P) {
    TV.wpWinFor = P.id + '|' + (P.winners ? P.winners.length : 'x');
    const c = comboOf(P), list = P.winners || [];
    $('v2wpWinT').textContent = hhmm(P.at) + ' 発走';
    $('v2wpCombo').innerHTML = c ? comboH(P, c.first, c.second, c.odds) : '';
    $('v2wpWinCnt').innerHTML = P.winners ? '全店の当たった人<b>' + list.length + '</b>人' : '集計中…';
    $('v2wait').classList.toggle('has-test', list.some((w) => w.test));
    fillWinners($('v2wpList'), list, { max: 86, normal: 62, dense: 50 }); // 2026-10-23 デザイン見直し: 当選額 36〜40px（1920）に合わせて行を低く
  }
  // ---------- 前のレースのリプレイ（ゴール前 9 秒から。リプレイ・勝ち馬のアップまで） ----------
  function stopHighlight() { const h = TV.hl; if (!h) return; TV.hl = null; h.abort(); }
  /* casa BOAT の画面を出す・しまう（v2/tv-boat.js が呼ぶ。2026-11-20 D1）: 出している間は競馬の 3D を一切描かない。
     待機（パドック）は js/race3d.js の startIdle が boatHold を見て描かない。リプレイ（m-hl）は走り・再生・勝ち馬のアップのループごと止める（ボートが終わったら待ち時間の次の枠から。映像は showWait が作り直す）。
     競馬のレース（投票・本番）はボートより先（ボートの側が引っ込む）なので、ここでは止めない */
  function boatHold(on) {
    if (!on) { raceView.boatHold = false; raceView.offWas = true; return; }
    if (TV.playing || TV.mode === 'live' || TV.mode === 'open') return; // 競馬の投票・本番の間は止めない（映像を描き続ける）
    raceView.boatHold = true;
    if (TV.hl) { stopHighlight(); view = null; }
    if (raceView.phase !== 'idle' && raceView.stopRun) raceView.stopRun();
  }
  // 映像の「1着 3番 → 2着 5番 12.4倍」の帯（js/race3d.js の comboBar）と右の列（Race3D.Exacta）に渡す 2 連単の倍率
  function exactaView(R) {
    const XA = window.Race3D && Race3D.Exacta, rs = R.result || null;
    /* 2026-11-07 オーナー「レース中の右の列は確定の倍率を出して」: 結果（finalExacta）があるときは、古い R.exactaTop（締切前に計算したもの）より finalExacta から並べ直したものを使う */
    const fin = rs && rs.finalExacta && XA && XA.top ? XA.top(rs.finalExacta, R.participants && R.participants.combos) : null;
    const xt = (rs && rs.exactaTop) || (fin && fin.length ? fin : null) || R.exactaTop || (XA && XA.top(R.exacta, R.participants && R.participants.combos)) || null;
    const c = comboOf(R);
    raceView.exacta = xt; raceView.exactaResult = c ? { first: c.first, second: c.second, odds: c.odds } : null;
    return xt;
  }
  async function playHighlight(P) {
    const H = TV.hl = { id: P.id }; let abort; const abortP = new Promise((r) => (abort = r)); H.abort = abort;
    try {
      view = null; useRace(P, P.result.finalOdds); raceView.gateShot = true; // 枠の中から（ゲートインはしない）
      exactaView(P); // v4: リプレイの帯にも倍率（「1着 3番 → 2着 5番 12.4倍」）
      renderHlWinners(P); renderStrip(P, '前のレース');
      setMode('hl');
      const tl = Race3D.timeline(P, Engine.replayRun(P, P.result.seed, { order: P.result.order }));
      const base = Math.max(0, tl.finishWall - 9), t0 = performance.now();
      const run = Engine.replayRun(P, P.result.seed, { order: P.result.order });
      raceView.gateShot = false;
      const res = await Promise.race([raceView.start({ run, clock: () => base + (performance.now() - t0) / 1000, onEvent: () => {}, onPhase: bcPhase, onTick: () => {} }), abortP]);
      if (TV.hl !== H) return;
      bcPhase('done');
      if (res) await Promise.race([sleep(5000), abortP]);
    } catch (e) { console.error(e); }
    if (TV.hl === H) { TV.hl = null; view = null; TV.waitSince = performance.now(); setMode('wait'); }
  }
  // リプレイの右の列: 前のレースの 1 着・2 着と 2 連単の倍率、全店の当たった人の数
  function renderHlWinners(P) {
    const c = comboOf(P), list = P.winners || [];
    $('v2hlwSub').textContent = hhmm(P.at) + ' 発走';
    const line = (k, i) => { const h = P.horses[i]; return h ? '<div class="hr r' + k + '"><small>' + k + '着</small>' + chipH(P, i) + '<span>' + esc(h.name) + '</span></div>' : ''; };
    $('v2hlwRes').innerHTML = c ? line(1, c.first) + line(2, c.second) + '<div class="ho"><small>2連単</small><b>' + oxH(c.odds) + '</b></div>' : '';
    $('v2hlwRes').querySelectorAll('.hr span').forEach((e) => fitText(e, 32, 20));
    $('v2hlwCnt').innerHTML = P.winners ? '当たった人<span>全店で<b>' + list.length + '</b>人</span>' : '';
  }
  /* 当たった人の一覧。行の高さを人数に合わせて決める（2026-10-14 見た目の講評: 流していると 10 人目が見えない時間が長かった）
     o = { max: いちばん高い行, normal: ふつうの行, dense: 詰めた行 }。normal で入る → そのまま、dense までに詰めれば入る（12 人くらい）→ 詰めて全員、
     それより多い → normal の行で何人かずつのページにして 6 秒ごとにめくる（行は全員ぶん並べたまま＝どのテレビも中身は同じ。見せる位置だけ動かす） */
  const pagers = new Map(), pagerCtl = new Map(); // pagerCtl: 一覧ごとの { per: 1 ページの人数, goto(ページ), hold: 自動でめくらない }（結果画面で 1 人ずつ見せるとき、その人のページへ）
  function fillWinners(box, list, o) {
    const inner = box.querySelector('.inner'), pg = box.parentNode.querySelector('.pg');
    clearInterval(pagers.get(box)); pagers.delete(box); pagerCtl.delete(box); box.classList.remove('scroll', 'dense', 'paged', 'big'); inner.style.transform = ''; if (pg) pg.textContent = '';
    if (!list.length) { inner.innerHTML = '<div class="none">当たった人は<br>いませんでした</div>'; return; }
    // v4（2026-10-21 オーナー）: 「上野 12番 たろう 1,300pt」（全店。会計番号は 2 けた）。テストの当たりは額の代わりに「テスト」（払わない）
    const row = (w) => '<div class="row' + (w.test ? ' test' : '') + '" data-st="' + esc(w.storeId || '') + '" data-bill="' + esc(String(w.bill == null ? '' : w.bill).padStart(2, '0')) + '"><span class="st' + (w.storeId === STORE ? ' me' : '') + '">' + esc(w.storeName || storeName(w.storeId)) + '</span>' + billH(w) + '<span class="nk">' + esc(w.nick) + '</span><b>' + ptH(w.amount) + (w.test ? '<small class="tst">テスト</small>' : '') + '</b></div>';
    inner.innerHTML = list.map(row).join('');
    const n = list.length, avail = box.clientHeight || 500;
    let rh = Math.min(o.max, Math.floor(avail / n));
    if (rh >= o.dense) { box.style.setProperty('--rh', rh + 'px'); box.classList.toggle('dense', rh < o.normal); box.classList.toggle('big', rh >= o.max - 4); /* 2026-10-19: 当たった人が少ないときは行も文字も大きく（遠くから読める） */ pagerCtl.set(box, { per: n, pages: 1, hold: false, goto() {} }); fitNicks(box); return; }
    const per = Math.max(1, Math.floor(avail / o.normal)), pages = Math.ceil(n / per); rh = Math.floor(avail / per);
    box.style.setProperty('--rh', rh + 'px'); box.classList.add('paged'); fitNicks(box);
    const ctl = { per, pages, p: 0, hold: false, goto(q) { q = ((q % pages) + pages) % pages; if (q !== ctl.p) { ctl.p = q; show(); } } };
    const show = () => { inner.style.transform = 'translateY(' + (-ctl.p * per * rh) + 'px)'; if (pg) pg.textContent = (ctl.p + 1) + ' / ' + pages; };
    show(); pagerCtl.set(box, ctl); pagers.set(box, setInterval(() => { if (!box.isConnected || ctl.hold) return; ctl.p = (ctl.p + 1) % pages; show(); }, 6000));
  }

  /* 2026-10-23 見直し: 8 文字のニックネーム＋当選額 100,000pt で名前が「…」で切れていた → 入りきらない行だけ文字を小さく（最小 6 割。それでも入らなければ「…」）。
     見えていないページの行も同じ（ページをめくったときに変わらない） */
  function fitNicks(box) { const L = Array.from(box.querySelectorAll('.row .nk')); L.forEach((e) => { e.style.fontSize = ''; }); L.forEach((e) => { e.classList.remove('w2'); }); L.filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).forEach((e) => { fitCss(e, 0.6); if (e.scrollWidth > e.clientWidth + 1) e.classList.add('w2'); }); } /* 2026-11-15 オーナー「名前は長くても全部」: 6 割まで小さくしても入らない行は「…」にせず 2 行に折る（.w2） */ // 先に全部を元の大きさに戻してから測る（300 行でも測るのは 1 回＋入らない行だけ）
  // ---------- レース（締切 → ゲートイン → レース → ゴール → リプレイ → 勝ち馬 → 掲示板 → 結果） ----------
  async function until(cond, every) { while (!cond()) await sleep(every || 100); }
  async function playRace(R0) {
    const id = R0.id; if (TV.playing) return; TV.playing = id;
    let R = cache[id] || R0;
    try {
      const t = now();
      useRace(R, R.result ? R.result.finalOdds : R.odds);
      setMode('live'); stageEl.classList.remove('bc-final', 'bc-clean');
      renderStrip(R); renderOddsCol(R); oddsState('');
      // ゲートイン: 全店共通の時刻（runAt にゲートが開く）のまま、この店で見せる長さだけ変える。切った店・短くした店は、それまでパドック（または発走地点）を見せる
      const gate = scene('gate') && (R.runAt - R.at) > 1000 && raceView.gateIn;
      const gateStart = R.runAt - giEnd() * 1000, gSec = Math.min(giEnd(), sceneSec('gate') || giEnd()), showFrom = R.runAt - gSec * 1000;
      if (raceView.phase === 'idle' && raceView.paddockSec > 1e8 && (gate && gSec >= giEnd() - 0.5 || !scene('paddock'))) raceView.paddockSec = Math.max(0, raceView.t); // パドックから発走地点へ
      if (t < R.closeAt + 2500) { const c = $('v2closed'); c.classList.remove('show'); void c.offsetWidth; c.classList.add('show'); Sfx.play('bell'); }
      if (t < R.runAt - 3000) Sfx.play(isBig(R) ? 'bigFanfare' : 'fanfare');
      if (isBig(R) && t < R.runAt - 6000) { $('v2bigTN').textContent = bigName(R); setTimeout(() => { if (TV.playing === id) flash('v2bigT'); }, t < R.closeAt + 2500 ? 1700 : 0); } // 走る前に名前を大きく（2026-11-11 試作。「締切ました」が消えてから）
      // 結果（seed）を待つ（ふつうは締切の直後に決まる）
      // 結果が来ないまま返還された・決定が止まった（結果なしで発表）レースで、ここを回り続けて次のレースに進めなかった → 発表＋30 秒で諦める（コードレビュー 2026-10-14）
      const giveUp = () => { const c = cache[id] || R0; return !!c && ((c.status === 'done' || c.refunded) && !c.result || now() > (c.revealAt || c.runAt + 120000) + 30000); };
      /* 2026-10-29 電波の悪い店: 読み直しは返事が来なくても 10 秒で戻り（getRace）、間は 0.7 秒から少しずつ 2 秒まで広げる。結果はいつも本物（決める係が決めたもの）を待つ */
      const haveRes = () => !!(cache[id] && cache[id].result && cache[id].result.seed != null);
      const needResult = async () => { let n = 0; while (!haveRes()) { await getRace(id); if (haveRes()) break; if (giveUp()) throw new Error('casa DERBY v2: 結果が届かない ' + id); await sleep(Math.min(2000, 700 + 150 * n++)); } return cache[id]; };
      const resP = needResult();
      const prepP = resP.then((r) => { applyCues(r); /* 確定演出（ふつうは keepRace で渡し済み。ここは念のため） */ const rs = r.result, run = Engine.replayRun(r, rs.seed, { order: rs.order }); const tl = is3D() ? Race3D.timeline(r, Engine.replayRun(r, rs.seed, { order: rs.order })) : null; return { run, tl }; });
      resP.catch(() => {}); prepP.catch(() => {}); // 諦めたときの失敗は下の await で受ける（ここでは「受け手なし」の警告を出さない）
      // 映像の上の文字（Noto Sans JP。2026-10-21）の読み込みを待つ（ふつうはページを開いたときに読めている。最大 1.5 秒・読めなくても進む＝端末の文字）
      if (window.Race3D && Race3D.fontsReady) await Promise.race([Race3D.fontsReady.catch(() => false), sleep(1500)]);
      // ゲートイン（ゲートが開く時刻 runAt にちょうど終わるように始める。遅れて見始めたらその分進んだところから）
      if (gate && now() < R.runAt - 500) {
        await until(() => now() >= Math.max(R.closeAt, showFrom) - 50);
        if (now() < R.runAt - 500) {
          raceMeterStart(id); // テレビの調子: ゲートインから数える
          await raceView.gateIn({ onEvent: () => {}, clock: () => (now() - ((cache[id] || R).runAt - giEnd() * 1000)) / 1000 }); /* 2026-11-04: 競走除外で runAt と台本の長さが両方 14 秒のびても、始まりの時刻は同じ（結果があとから届いても続きから） */ void gateStart;
        }
      } else { await until(() => now() >= R.runAt - 1200); raceView.gateShot = true; } // ゲートインなし: 発走の直前まで今の絵のまま → 枠の中
      // 発走の時刻を 1.5 秒過ぎても結果が届かない（電波が悪い）: 映像の上に小さく「まもなく スタート」（届いたら消す）
      const holdT = setInterval(() => { $('v2hold').classList.toggle('show', !haveRes() && now() >= R.runAt + 1500 && TV.playing === id); }, 250);
      try { R = await resP; } finally { clearInterval(holdT); $('v2hold').classList.remove('show'); }
      const res = R.result;
      viewOdds = res.finalOdds; renderHorses(); renderOddsCol(R);
      const { run, tl } = await prepP;
      await until(() => now() >= R.runAt - 30, 30);
      renderOddsCol(R); // 発走の瞬間: 右の列を確定の倍率で描き直す（2026-11-07）
      if (tl) {
        TV.timeline = tl;
        if (now() > (cache[id].revealAt || R.runAt + tl.totalSec * 1000) - 3000) { // 結果発表の直前・あとに見始めた → 結果へ（ゴール後〜発表の間なら、追いついてリプレイ・勝ち馬から見せる）
          finishRace(R); return;
        }
      } else { // 2D（WebGL なし）: ゴール近くまで遅れて見始めたら結果へ。ただし発表（revealAt）までは今の絵のまま
        // （以前はすぐ結果画面になり、サーバーの再起動などで結果が遅れて届いた店のテレビだけ、発表の 20〜35 秒前に勝ち馬・払戻金を出していた。負荷テスト 2026-10-14）
        const el0 = (now() - R.runAt) / 1000;
        if (el0 > 40) { await until(() => now() >= ((cache[id] && cache[id].revealAt) || R.revealAt || 0) - 900); finishRace(R); return; }
        if (el0 > 0.5) run.seek(el0);
      }
      const late = (now() - R.runAt) / 1000;
      if (late < 1.5) Sfx.play('gate');
      raceView.gateShot = false;
      raceMeterStart(id); // テレビの調子: ゲートインを見せなかった店は走り出しから（数えている途中なら何もしない）
      if (window.Commentary && late < 20) Commentary.begin(raceView, R, { tansho: res.finalOdds }); // 実況（途中から見始めたときは 20 秒まで）
      let hoof = 0, saidGoal = false, uiAt = -1; const liteUi = !!(window.R3D && R3D.xlite);
      const rsec = sceneSec('replay');
      // 結果発表（revealAt。スマホに結果が出る時刻）にちょうど着順掲示板が出るよう、勝ち馬のアップをそれまで続ける
      const revealMs = () => (cache[id] && cache[id].revealAt) || R.revealAt || 0;
      const out = await raceView.start({
        hold: () => (revealMs() - 900 - now()) / 1000,
        replay: scene('replay') ? (rsec && rsec < 8 ? 'short' : true) : false, winner: scene('winner'),
        run, clock: is3D() ? () => (now() - R.runAt) / 1000 : null,
        onEvent: (text) => announce(text),
        onPhase: bcPhase,
        onTick: (st) => {
          // lite2: さらになめらか のときは順位の札・倍率の列の見た目の更新を 1 秒に 10 回まで（毎コマ DOM を触らない）。ゴール・字幕・音は毎コマ
          const uiNow = st.t - uiAt >= 0.1 || st.t < uiAt || st.finish.some((f) => f > 0); if (uiNow) uiAt = st.t; // b203: 画質によらず 1 秒 10 回まで（毎コマの DOM 更新がコマ落ちのもと） void liteUi;
          if (uiNow) renderRank(st);
          // 右の確定オッズ: 発走から 5 秒はそのまま → 道中は小さく → ゴール前（.bc-final）は薄く → 1 着が決まったら戻す（REVIEW_TODO 3）
          if (uiNow && !$('v2odds').classList.contains('won')) oddsState(stageEl.classList.contains('bc-final') ? 'fade' : st.t > 5 ? 'cmp' : '');
          if (!stageEl.classList.contains('bc-final') && raceView.glcv && (Math.max.apply(null, st.pos) > 1 - 70 / R.dist || st.finish.some((f) => f > 0))) { stageEl.classList.add('bc-final'); $('rankPanel').classList.remove('show'); }
          if (st.t - hoof > 0.18 && !st.finish[st.leader]) { hoof = st.t; Sfx.play('hoof'); }
          if (!saidGoal && st.finish.some((x) => x > 0)) {
            saidGoal = true; let w = -1; st.finish.forEach((f, i) => { if (f > 0 && (w < 0 || f < st.finish[w])) w = i; });
            announce('ゴール！　1着は ' + (w + 1) + '番 ' + R.horses[w].name + '！'); Sfx.play('goal'); if (isBig(R)) flash('v2bigConf'); // ゴールで金の紙吹雪（2026-11-11 試作）
            markWinnerOdds(w);
          }
        },
      });
      raceMeterEnd(); // テレビの調子: ゴール・勝ち馬のアップまで
      await until(() => now() >= revealMs() - 900); // 勝ち馬のアップを切った店など: 発表まで今の絵のまま
      bcPhase('done');
      if (out && out.order && out.order[0] !== res.winner) console.warn('casa DERBY v2: 映像の 1 着がサーバーと違う', out.order[0], res.winner);
      announce('勝ったのは ' + (res.winner + 1) + '番 ' + R.horses[res.winner].name);
      if (window.Commentary) Commentary.finish({ order: res.order, finish: res.finishTimes || run.finishTimes || out.finish });
      await sleep(900);
      await showBoard(R, out && out.finish ? out.finish : run.finishTimes);
      finishRace(R);
    } catch (e) { console.error(e); TV.done[id] = true; TV.playing = null; }
    finally { raceMeterEnd(); } // 途中で結果へ・失敗したとき（30 コマ未満は残さない）
  }
  function finishRace(R) {
    TV.done[R.id] = true; TV.playing = null; TV.armed = false;
    stageEl.classList.remove('bc-final', 'bc-clean');
    TV.resultRace = R; TV.resultFrom = performance.now();
    decide();
  }
  // 右の列: 2 連単の人気上位 6 の確定倍率（Race3D.Exacta が描く。V4_RACE_NOTES.md 5 章）。データが無いときは列を空のまま（単勝の列は出さない）
  function renderOddsCol(R) {
    const XA = window.Race3D && Race3D.Exacta, xt = exactaView(R);
    if (XA && XA.render($('v2odds'), R.horses, xt, R.id /* 同じレースの間は、倍率が変わると数字が流れる（2026-12-29。js/race3d.js の Exacta.render） */)) { const h5 = $('v2odds').querySelector('h5'); if (h5 && R.result && R.result.finalExacta) h5.innerHTML = '<small>2連単<em class="fix">確定</em></small>人気上位'; return; } // 確定の倍率のときは「確定」の札（2026-11-07）
    $('v2oddsList').innerHTML = '';
    $('v2odds').querySelector('h5').innerHTML = '<small>2連単</small>人気上位';
  }
  function markWinnerOdds(w, w2) { if ($('v2odds').classList.contains('xo') && window.Race3D && Race3D.Exacta) Race3D.Exacta.mark($('v2odds'), w, w2 == null ? -1 : w2); oddsState('won'); }
  function oddsState(s) { const o = $('v2odds'); ['cmp', 'fade', 'won'].forEach((c) => o.classList.toggle(c, c === s)); }
  function renderStrip(R, head) {
    // 2026-10-19: 短く（距離・馬場は映像の左下に出ている）
    $('v2stripTtl').innerHTML = head ? '<small class="pre">前のレース</small>' + esc(raceTitle(R)) : esc(raceTitle(R)); // 2026-10-19: 補足を減らす。ハイライトは「前のレース」と分かるように上に小さく
    $('v2stripPpl').textContent = ppl(R);
    $('v2stripCrs').textContent = (R.surface === 'dirt' ? 'ダート' : '芝') + R.dist + 'm' + ({ sunny: ' 晴', cloudy: ' 曇', rain: ' 雨' }[R.weather] || ''); // 2026-10-23: 映像の左下の小さな「casa競馬場 芝1000m 晴」の代わりに帯に大きく
    const by = (R.participants && R.participants.byStore) || {};
    $('v2stripStores').innerHTML = ((S && S.stores) || []).map((s) => '<span class="' + (s.id === STORE ? 'me' : '') + '">' + esc(s.name) + '<b>' + (by[s.id] || 0) + '</b></span>').join('');
  }

  // ---------- テロップ・中継のグラフィックス（game.js と同じ） ----------
  let announceId = 0;
  function announce(text) {
    if (window.Commentary && Commentary.active) Commentary.caption(text); else if (window.Voice && !MUTE && !WATCH) Voice.say(text, { urgent: /ゴール|残り 200m|写真判定|大接戦/.test(text) });
    // 実況テロップ（REVIEW_TODO 5）: 1 文 3 秒。ゴール前（.bc-final）は「ゴール」以外は出さない。残り 200m などの節目は黄色で 1.4 秒
    const goal = /ゴール！|勝ったのは/.test(text), mark = /残り\s*\d+\s*m|残り\s*\d+メートル/.test(text);
    if (stageEl.classList.contains('bc-final') && !goal) return;
    const a = $('announce'); a.style.fontSize = ''; a.textContent = text; a.classList.toggle('mark', mark); a.classList.add('show');
    const max = 493, w = a.scrollWidth; if (w > max) a.style.fontSize = Math.max(14, 20 * (max - 40) / (w - 40)).toFixed(1) + 'px';
    clearTimeout(announceId); announceId = setTimeout(() => a.classList.remove('show'), mark ? 1400 : 3000);
  }
  let rankKey = '', rankCand = '', rankSince = 0;
  function renderRank(st) {
    const el2 = $('rankPanel'); if (!el2 || !view || !raceView.glcv) return;
    if (!(st.t > 11)) return;
    const n = st.pos.length, idx = []; for (let i = 0; i < n; i++) idx.push(i);
    idx.sort((a, b) => { const fa = st.finish[a] > 0, fb = st.finish[b] > 0; if (fa && fb) return st.finish[a] - st.finish[b]; if (fa !== fb) return fa ? -1 : 1; return st.pos[b] - st.pos[a]; });
    const top3 = idx.slice(0, 3), key = top3.join(',');
    if (key !== rankCand) { rankCand = key; rankSince = st.t; }
    const can = () => !stageEl.classList.contains('bc-clean') && !stageEl.classList.contains('bc-final') && !$('tagPhoto').classList.contains('show');
    if (key === rankKey || (rankKey && st.t - rankSince < 0.3 && !st.finish.some((f) => f > 0))) { if (!el2.classList.contains('show') && can()) el2.classList.add('show'); return; }
    const prev = rankKey ? rankKey.split(',').map(Number) : [];
    rankKey = key;
    if (el2.children.length !== 3) el2.innerHTML = [1, 2, 3].map((k) => '<div class="rr"><b>' + k + '<small>位</small></b><i></i></div>').join('');
    top3.forEach((i, k) => {
      const row = el2.children[k], h = view.horses[i], c = row.querySelector('i');
      if (prev[k] === i) return;
      c.textContent = h.no; c.style.background = h.color; c.style.color = h.ink;
      if (prev.length) { c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop'); }
    });
    if (can()) el2.classList.add('show');
  }
  function bcPhase(ph, info) {
    const show = (id, on) => { const e = $(id); if (e) e.classList.toggle('show', !!on); };
    info = info || {};
    const photoTag = () => { const t = $('tagPhoto'); if (t && t.firstChild) t.firstChild.textContent = info.pair === 'second' ? '2着 写真判定' : '写真判定'; }; // v4: 2 着争いの写真判定は札に「2着」
    if (ph === 'photo') { show('rankPanel', false); photoTag(); show('tagPhoto', true); return; }
    if (ph === 'winback') { stageEl.classList.add('bc-clean'); ['rankPanel', 'tagReplay', 'tagPhoto', 'winCard'].forEach((id) => show(id, false)); return; }
    if (ph === 'replay') { stageEl.classList.add('bc-clean'); show('rankPanel', false); show('tagReplay', true); photoTag(); show('tagPhoto', !!info.photo); show('winCard', false); return; }
    /* 勝ち馬の場面（v4・2 連単。2026-10-21 オーナー「1着 → 2着 → 2頭いっしょ」。js/race3d.js の winnerShot）:
       'winner' 1 着のアップ＝金の「1着 [3]番 馬名」→ 'winner2' 2 着のアップ＝同じカードを銀の「2着 [5]番 馬名」に → 'winboth' 2 頭の絵＝カードはしまい、
       映像の下の帯（comboBar「1着 3番 ▶ 2着 5番 12.4倍」）が大きくなる。単勝の倍率は出さない */
    if (ph === 'winner' || ph === 'winner2') {
      stageEl.classList.add('bc-clean'); show('rankPanel', false); show('tagReplay', false); show('tagPhoto', false);
      const two = ph === 'winner2', w = two ? info.second : info.winner, h = view && Number.isInteger(w) && view.horses[w];
      if (h) {
        const card = $('winCard'), tag = card.querySelector('.w1 b');
        const fill = () => { card.classList.toggle('second', two); if (tag) tag.textContent = two ? '2着' : '1着'; $('wcNo').textContent = h.no; $('wcNo').style.background = h.color; $('wcNo').style.color = h.ink; $('wcName').textContent = h.name; $('wcOdds').textContent = ''; };
        if (two && card.classList.contains('show')) { show('winCard', false); setTimeout(() => { if (raceView.phase === 'winner' && raceView.winStage === 'second') { fill(); show('winCard', true); } }, 220); } // 1 着のカードをいったん引っ込めてから銀で出し直す
        else { fill(); show('winCard', true); }
        if (!two) { markWinnerOdds(w, info.order && info.order[1]); Sfx.play('cheer', false); }
        const nm = $('wcName'); nm.classList.remove('pop'); setTimeout(() => nm.classList.add('pop'), two ? 650 : 500);
      }
      return;
    }
    if (ph === 'winboth') { stageEl.classList.add('bc-clean'); show('winCard', false); return; }
    stageEl.classList.remove('bc-clean', 'bc-final');
    ['rankPanel', 'tagReplay', 'tagPhoto', 'winCard', 'gainBadge'].forEach((id) => show(id, false));
    if (ph === 'reset') { rankKey = ''; rankCand = ''; const e = $('rankPanel'); if (e) e.innerHTML = ''; }
  }

  // ---------- 着順掲示板（game.js と同じ見た目。v4: 払戻は 2 連単「3 → 5 12.4倍」） ----------
  function margin(dt) {
    const L = dt / 0.14; if (L > 10) return '大差';
    if (L < 0.15) return 'ハナ'; if (L < 0.3) return 'アタマ'; if (L < 0.45) return 'クビ'; if (L < 0.625) return '1/2'; if (L < 0.875) return '3/4';
    const q = Math.round(L * 4) / 4, whole = Math.floor(q), fr = q - whole;
    if (whole >= 3) return String(Math.round(L));
    return (whole ? whole : '') + (fr === 0.25 ? (whole ? ' ' : '') + '1/4' : fr === 0.5 ? (whole ? ' ' : '') + '1/2' : fr === 0.75 ? (whole ? ' ' : '') + '3/4' : '') || '1';
  }
  const fmtTime = (t0) => { const t = Math.round(t0 * 10) / 10; return Math.floor(t / 60) + ':' + ((t % 60) < 10 ? '0' : '') + (t % 60).toFixed(1); };
  /* 写真判定の種類（js/race3d.js の photoOf と同じ決まり: 1・2 着か 2・3 着が 0.05 秒以内）。'top' | 'second' | 'both' | '' */
  function photoPair(R, fin) {
    const f = fin || (R.result && R.result.finishTimes) || [];
    if (window.Race3D && Race3D.photoOf) { try { return Race3D.photoOf(f).pair || ''; } catch (e) { /* 下の計算 */ } }
    const o = (R.result && R.result.order) || [], g12 = f[o[1]] - f[o[0]], g23 = f[o[2]] - f[o[1]], a = g12 >= 0 && g12 <= 0.05, b = g23 >= 0 && g23 <= 0.05;
    return a && b ? 'both' : a ? 'top' : b ? 'second' : '';
  }
  async function showBoard(R, fin) {
    TV.boardAt = Math.round(now()); TV.boardRace = R.id; // 確認用: 着順掲示板を出した時刻（結果発表 revealAt とそろっているか）
    const res = R.result, ord = res.order, f = fin || res.finishTimes, top5 = ord.slice(0, 5);
    $('bdRace').textContent = raceTitle(R);
    $('bdCond').textContent = (R.surface === 'turf' ? '芝 ' : 'ダート ') + R.dist + 'm　' + { sunny: '晴', cloudy: '曇', rain: '雨' }[R.weather] + '　' + (R.weather === 'rain' ? '重' : R.weather === 'cloudy' ? '稍重' : '良');
    $('bdRows').innerHTML = top5.map((i, k) => '<div class="bd-row"><span class="rk">' + (k + 1) + '</span><span class="fc" style="background:' + R.horses[i].color + '"></span><span class="num">' + (i + 1) + '</span><span class="nm">' + esc(R.horses[i].name) + '</span><span class="mg">' + (k ? margin(f[i] - f[top5[k - 1]]) : '') + '</span></div>').join('');
    $('bdTime').textContent = fmtTime(f[ord[0]]);
    $('bdLast').textContent = (raceView.last3f || 0).toFixed(1);
    const lamp = $('bdLamp'); lamp.className = 'lamp'; lamp.textContent = '確定';
    $('bdPay').className = 'bd-pay'; $('board').hidden = false;
    const rows = $('bdRows').children;
    for (let k = 0; k < rows.length; k++) { rows[k].classList.add('on'); Sfx.play('tick'); await sleep(220); }
    if (photoPair(R, f)) { lamp.textContent = '審議'; lamp.className = 'lamp shingi'; await sleep(1800); lamp.textContent = '確定'; } else await sleep(700); // v4: 2 着争いの写真判定でも審議
    lamp.className = 'lamp kakutei'; Sfx.play('bell'); await sleep(700);
    const c = comboOf(R);
    if (c) $('bdPay').innerHTML = '<div><span><small>2連単</small>' + (c.first + 1) + ' → ' + (c.second + 1) + '</span><b>' + ox(c.odds) + '<small>倍</small></b></div>';
    $('bdPay').className = 'bd-pay on'; Sfx.play('chest');
    await sleep(2400);
    $('board').hidden = true;
  }

  // ---------- 結果画面 ----------
  let resKey = '';
  function showResult(R) {
    const res = R.result; if (!res) { TV.resultRace = null; return; }
    const first = TV.mode !== 'result';
    setMode('result'); // 先に場面を変える（2026-10-19「レース中以外は音を出さない」: 結果発表の画面の音は鳴らさない＝出口が閉じてから呼ぶ）
    if (first) { resKey = ''; Sfx.play(R.winners && R.winners.length ? 'win' : 'chest'); }
    if (!TV.resBase || TV.resBase.id !== R.id) TV.resBase = { id: R.id, t: R.revealAt ? R.revealAt + RES_LEAD : now() }; // 5 分の流れの 0:00（発表の時刻から。どのテレビも同じ場面になる）
    const key = R.id + '|' + (R.winners ? R.winners.length : 'x') + '|' + ((S && S.stores) || []).length + '|' + !!R.refunded;
    if (key !== resKey) {
      resKey = key;
      $('v2resTtl').innerHTML = esc(raceTitle(R)) + '<small>' + (R.surface === 'dirt' ? 'ダート' : '芝') + R.dist + 'm</small>'; // 「結果」は左の札（結果画面は画面全体を覆うので、上の札と同じものをここにも置く）
      $('v2resTest').hidden = !R.test; $('v2res').classList.toggle('test', !!R.test); // テストレースは見出しの右に赤い札（当たっても受け取りはない）
      const f = res.finishTimes || [], ord = res.order;
      // 着差は単位つき（「2 馬身」「1 3/4 馬身」。ハナ・アタマ・クビ・大差はそのまま）。1 着はタイム。v4: 単勝の倍率の列はなくした
      const mgU = (s) => (/^[0-9]/.test(s) ? esc(s) + '<small>馬身</small>' : esc(s));
      const inc = res.incident || null, outI = inc ? inc.horse : -1, outTx = inc ? (inc.type === 'fall' ? '中止' : '除外') : ''; // 脱落（2026-11-04）: 着順の代わりに「中止」（落馬）・「除外」
      $('v2resOrd').innerHTML = ord.map((i, k) => { const h = R.horses[i]; if (i === outI) return '<div class="o out"><span class="rk">' + outTx + '</span><i style="background:' + h.color + ';color:' + h.ink + '">' + h.no + '</i><span class="nm">' + esc(h.name) + '</span><span class="mg">' + (inc.type === 'fall' ? '落馬' : 'ゲート入りできず') + '</span></div>'; return '<div class="o' + (k < 2 ? ' top2' : '') + '"><span class="rk">' + (k + 1) + '<small>着</small></span><i style="background:' + h.color + ';color:' + h.ink + '">' + h.no + '</i><span class="nm">' + esc(h.name) + '</span><span class="mg">' + (k === 0 ? (f[i] ? '<small>タイム</small>' + fmtTime(f[i]) : '') : f[i] && f[ord[k - 1]] ? mgU(margin(f[i] - f[ord[k - 1]])) : '') + '</span></div>'; }).join('');
      $('v2resOrd').querySelectorAll('.nm').forEach((e, k) => fitText(e, k === 0 ? 42 : k === 1 ? 36 : 30, 20));
      // 2 連単の組み合わせ（2026-10-21 オーナー「1着 3番 → 2着 5番 12.4倍」）＋当選額（100pt × 倍率 の 100pt 切り上げ。出てから 0.6 秒だけ 1.08 倍に弾む）
      const c = comboOf(R);
      $('v2resPay').innerHTML = c ? '<span class="k">2連単</span><span class="cmb">' + comboH(R, c.first, c.second, 0) + '</span><b class="o">' + ox(c.odds) + '<small class="bai">倍</small></b><span class="x"><small>当たり</small><b>' + ptH(payFor(c.odds)) + '</b></span>' : '';
      const list = R.winners || [];
      $('v2resCnt').innerHTML = R.refunded ? '' : R.winners ? '<b>' + list.length + '</b>人' : '集計中…'; // 2026-11-28 採点の直し ⑧: 見出しが「全店の当たった人」なので、人数に「全店で」を重ねない（「全店の当たった人 2人」）
      // 受け取りの案内（当たった人がいるときだけ）: v4 はお客さんのスマホのスライドをスタッフが動かす。テストレースは受け取りなし
      const tst = !!R.test || (list.length > 0 && list.every((w) => w.test));
      $('v2resActB').textContent = tst ? 'テストレースです' : '当たった方は';
      $('v2resAct1').textContent = tst ? '当たっても' : 'スマホの画面を';
      $('v2resAct2').textContent = tst ? '受け取りはありません' : 'スタッフへ見せてください';
      $('v2resNote').textContent = tst ? '' : '本日中に リングチップでお渡し';
      $('v2res').classList.toggle('has-w', !R.refunded && list.length > 0); // 一覧の高さが変わるので先に
      fillResWinners(R);
    }
    // 下の帯: 次のレース（発走時刻・投票の始まり・発走までの時間）
    const t = resClock(), endAt = R.endAt || (TV.resBase.t + 300000), N = nextInfo();
    // 受け取り待ち（2026-11-17）: endAt を過ぎてもこの店に受け取りがまだの人がいる → 閉じるのは次のレースの投票が始まったとき（分からなければ閉じない）。残り時間の数字は出さない
    const wait = now() >= endAt ? unpaidOf(R, now()) : [], hold = wait.length > 0;
    const until = hold ? (N && N.openAt > t ? N.openAt : Infinity) : Math.min(endAt, N && N.openAt > t ? N.openAt : Infinity); // 次のレースの投票が始まったら結果の画面は閉じる（decide と同じ）
    const total = Math.max(1, until - (R.revealAt || until - 300000)), left = Math.max(0, until - t);
    const BN = boatNexts()[0] || null, boatFirst = !!BN && (!N || BN.at < N.at); // 次に来るのが casa BOAT か（2026-11-23 つなぐ。ボートの情報が無ければ false ＝ 今までどおり）
    if (!boatFirst) $('v2resNx').innerHTML = N ? '<small>次のレース</small><b>' + hhmm(N.at) + '</b> 発走' + (openRace() && openRace().id === N.id ? '<em>投票中</em>' : N.openAt ? '<span class="op">投票は ' + hhmm(N.openAt) + ' から</span>' : '') + (canVote(N) ? '' : '<span class="op">（' + esc(storeNames(N.storeIds)) + ' のみ投票）</span>') : '<small>本日のレースは</small>終了しました'; // 他店だけのレース（2026-10-26）はその印
    if (!boatFirst) { $('v2resNxL').textContent = N ? '発走まで' : ''; setFit('v2resNxN', N ? fmtLeft(N.at - t) : '', '.foot'); }
    else { // 次に来るのが casa BOAT: 下の帯は「このあと ボート ○:○○ 締切・投票は ○:○○ から」と、受付開始までの残り時間
      const op = BN.openAt > t;
      $('v2resNx').innerHTML = '<small>このあと</small><i class="bt">ボート</i><b>' + hhmm(BN.at) + '</b> 締切' + (op ? '<span class="op">投票は ' + hhmm(BN.openAt) + ' から</span>' : '<em>投票中</em>');
      $('v2resNxL').textContent = op ? '受付開始まで' : '締切まで'; setFit('v2resNxN', fmtLeft((op ? BN.openAt : BN.at) - t), '.foot');
    }
    if (hold) { $('v2resRestL').textContent = '受け取り待ち'; $('v2resRestN').textContent = wait.length + '人'; $('v2resBar').style.width = '100%'; }
    else { $('v2resRestL').textContent = 'この画面 あと'; $('v2resRestN').textContent = fmtLeft(left); $('v2resBar').style.width = (100 * left / total).toFixed(1) + '%'; }
    resHold(R, wait); // 受け取りがまだの人の帯と、一覧の印（2026-11-17）
    renderToday('v2resToday'); // 下の帯の 2 行目: 本日のレースの時刻（2026-10-27）
    resStage(R, resPhase(R, t, until, endAt), N, t, until);
  }
  /* 受け取り待ち（2026-11-17）: 結果画面の右の列の「当たった方は スマホの画面を…」の所を「受け取りがまだの方」の帯にして、この店のまだの人を「たろう 会計番号 07」で並べる
     （4 人より多ければ「ほか ○人」）。右の一覧のこの店のまだの人の行には「受け取り待ち」の印。延長に入る前（endAt まで）はいつもの案内のまま */
  function resHold(R, wait) {
    const box = $('v2res'), on = wait.length > 0, key = on ? R.id + '|' + wait.map((x) => x.bill + '/' + x.nick).join(',') : '';
    box.classList.toggle('hold', on); stageEl.dataset.hold = on ? '1' : '';
    if (key === holdKey) return; holdKey = key;
    const hb = $('v2resHold');
    if (on) {
      const MAXN = 4, show = wait.slice(0, MAXN), more = wait.length - show.length;
      hb.innerHTML = '<div class="ht"><i class="phone" aria-hidden="true"><s></s></i><div><b>受け取りがまだの方</b><span>スマホの画面をスタッフへ見せてください</span></div></div>' +
        '<div class="hl n' + show.length + '">' + show.map((x) => '<div class="hp"><b class="nk">' + esc(x.nick || '') + '</b><span class="bl">会計番号 <b>' + esc(billTx(x.bill)) + '</b></span></div>').join('') + (more > 0 ? '<div class="hm">ほか ' + more + ' 人</div>' : '') + '</div>';
      hb.hidden = false; // 先に出してから測る（隠れたままだと幅 0 で小さくできない。2026-11-15 と同じ）
      hb.querySelectorAll('.hp .nk').forEach((e) => { fitText(e, show.length <= 2 ? 40 : 32, 18); fitTight(e, 18); if (overBy(e) > 0.05 || e.scrollWidth > e.clientWidth) e.classList.add('w2'); }); // それでも入らない名前は 2 行に（切らない）
    } else hb.innerHTML = '';
    hb.hidden = !on;
    // 右の一覧: この店のまだの人の行に印（名前ではなく 店＋会計番号 で見分ける）
    const mine = {}; wait.forEach((x) => { mine[billTx(x.bill)] = 1; });
    let unpCh = false; // 2026-12-02: 印「受け取り待ち」は名前のすぐ後ろに足す字（.nk::after）。名前の大きさは印の無い幅で決めてあるので、印が付いた・外れた行があれば測り直す（前は印や名前の終わりが「…」で欠けた）
    $('v2resList').querySelectorAll('.row').forEach((r) => { const b = r.dataset.bill, st = r.dataset.st, u = on && st === STORE && !!mine[b]; if (r.classList.contains('unp') !== u) { r.classList.toggle('unp', u); unpCh = true; } });
    { const LB = $('v2resList'), r0 = LB.querySelector('.row'), st2 = on && !!r0 && r0.offsetHeight >= 66; if (LB.classList.contains('unp2') !== st2) { LB.classList.toggle('unp2', st2); unpCh = true; } } // 行が高いときは印を名前の下の段に（v2/tv.css .unp2）
    if (unpCh) { fitNicks($('v2resList')); $('v2resList').querySelectorAll('.row.unp .nk:not(.w2)').forEach((e) => { let f = parseFloat(getComputedStyle(e).fontSize), n = 0; while (e.clientWidth && e.scrollWidth > e.clientWidth && n++ < 3) { f -= 1; e.style.fontSize = f + 'px'; } }); } // fitNicks は 1px の余りを許す → 印つきの行はちょうど入るまで（あと 1〜3px）
  }
  function fillResWinners(R) {
    const L = $('v2resList');
    if (R.refunded) { L.classList.remove('scroll', 'paged', 'dense'); pagerCtl.delete(L); clearInterval(pagers.get(L)); L.querySelector('.inner').style.transform = ''; L.querySelector('.inner').innerHTML = '<div class="none">このレースは<br>取り消しになりました</div>'; } // 管理画面の「取り消し」（v4。以前の返還）: 当たりは無効
    else if (R.winners) fillWinners(L, R.winners, { max: 84, normal: 54, dense: 44 }); else L.querySelector('.inner').innerHTML = '<div class="none">集計中…</div>';
    RT.hi = -2; // 行を作り直した → 1 人ずつの印を付け直す
    holdKey = ''; // 受け取り待ちの印も付け直す（2026-11-17）
  }
  /* 結果画面の 5 分の流れ（REVIEW_TODO「92→95」の 4。長さ 5 分は店の方針で固定）。配置は変えない（左に着順・右に当たった人・下に払戻・右下に QR）。
     時間で見せ場だけ移す（場面が変わるのは 10〜30 秒に 1 回。当たった人の印だけ 5〜7 秒ごと）:
       0:00〜0:20 top  1 着と払戻を強調（出た瞬間に倍率が 1.0→1.08→1.0 を 0.6 秒）
       0:20〜1:30 win  全店の当たった人を 1 人ずつ（1 人 5〜7 秒・0.3 秒で移る。多ければその人のページへ）。当たりなしなら振り返りを早めに
       1:30〜2:30 look 振り返り（右下の小さな枠: 1〜3 着・着差・タイム・写真判定）
       2:30〜残り 1 分 next 次のレース（発走時刻・受付中・QR を強調）
       最後の 1 分 cd  カウントダウン（残り 60 秒からは数字を強く）
     下の帯（次のレース）は 30 秒に 1 回 0.4 秒だけ光る。時刻はサーバーの時計で、発表（revealAt）から数える。結果画面が 5 分より短い店は同じ割合で縮める */
  const RES_LEAD = 5000; // 発表（着順掲示板）から結果画面が出るまでのおよその秒数
  const RT = { id: null, ph: '', hi: -1, glowN: -1, sub: '' };
  const resClock = () => now() + (TV.resSkew || 0); // TV.resSkew: 確認用に時間を進める（DERBY.resultAt）
  function resPhase(R, t, until, endAt) {
    const base = TV.resBase.t, el = Math.max(0, (t - base) / 1000);
    const plan = Math.max(30, (endAt - (R.revealAt || base)) / 1000), k = Math.min(1, plan / 300);
    const b0 = 20 * k, b1 = 90 * k, b2 = 150 * k, cd = (until - base) / 1000 - 60 * k;
    const wins = !R.refunded && R.winners ? R.winners.length : 0;
    let ph = el < b0 ? 'top' : el < b1 ? (wins ? 'win' : 'look') : el < b2 ? 'look' : 'next';
    if (el >= b0 && el >= cd) ph = 'cd';
    let hi = -1;
    if (ph === 'win') { const per = Math.min(7, Math.max(5, (b1 - b0) / wins)); hi = Math.floor((el - b0) / per) % wins; }
    return { el, ph, hi, left: until - t, b0 };
  }
  /* この店の当たった人を先に大きく（2026-11-07 オーナー「3 店の一覧の前に、この店で当たった人の名前と金額を数秒、画面いっぱいに」）:
     結果の画面の上に LW_SEC 秒だけ重ねる（5 分の流れはそのまま進む＝場面の長さは変えない）。この店（STORE）の当たった人がいないときは出さない。
     当たった人の名前が集計中で遅れて届いたときは、届いた時点がまだ「結果発表」の場面（0:00〜0:20）なら、そこから LW_SEC 秒。もっと遅ければ出さない
     （全店の一覧を 1 人ずつ見せている途中で重ねない）。同じ人の 2 票は core.js の mergeWinners で 1 人（額は合計）。
     出た瞬間に実況の声「渋谷店で的中！」（e:hit_<店の id>。v2/announce.js の say＝チャイムなし。消音・ほかの声の途中は鳴らさない）を 1 回だけ */
  const LW_SEC = 8, LW_MAX = 6;
  const LW = { id: null, at: null, key: '', said: false };
  /* この店の受け取りがまだの人 [{ bill, nick }]（2026-11-17 オーナー「当たりの受け取りが完了してない店舗は、当たりの画面から移動しないように」）。
     レースの unpaid（Core.publicRace がこの店の分だけにしたもの。模擬クラウドは server.js、Firestore 版は進行役が書く）。
     見るだけ・店の無いテレビ・テスト・取り消しのレースは無し。発表から UNPAID_MAX を過ぎたら無し（進行役が止まって古いままでも出しっぱなしにしない） */
  const UNPAID_MAX = 6 * 3600 * 1000;
  function unpaidOf(R, t) {
    if (!R || WATCH || !STORE || R.test || R.refunded || !Array.isArray(R.unpaid) || !R.unpaid.length) return [];
    if (t != null && R.revealAt && t >= R.revealAt + UNPAID_MAX) return [];
    return R.unpaid.filter((x) => x && x.bill != null);
  }
  const billTx = (b) => String(b).padStart(2, '0');
  function localWinners(R) { return !R.refunded && R.winners ? R.winners.filter((w) => w.storeId === STORE) : []; }
  function localWin(R, tl) {
    const box = $('v2resLw'); if (!box || LW.preview) return;
    if (LW.id !== R.id) { LW.id = R.id; LW.at = null; LW.key = ''; LW.said = false; }
    const mine = STORE ? localWinners(R) : [];
    if (LW.at == null && mine.length && tl.el <= tl.b0 - 5) LW.at = tl.el; // 0:15 までに分かれば出す（0:20 からの「1 人ずつ」に重なるのは最大 3 秒）
    const on = LW.at != null && tl.el >= LW.at && tl.el < LW.at + LW_SEC && mine.length > 0;
    if (on) {
      const key = mine.map((w) => w.bill + '|' + w.nick + '|' + w.amount + '|' + !!w.test).join(',');
      if (box.hidden) { box.hidden = false; box.classList.remove('in'); void box.offsetWidth; box.classList.add('in'); } // 2026-11-15: 先に出してから中身を作る（隠れたままだと幅が 0 で、長い名前を小さくする計算が効かず名前が切れていた）
      if (key !== LW.key) { LW.key = key; renderLocalWin(R, mine); }
      if (!LW.said) { LW.said = true; try { if (window.DerbyAnnounce && DerbyAnnounce.say) DerbyAnnounce.say('e:hit_' + STORE); } catch (e) { /* なし */ } }
    }
    if (box.hidden !== !on) { box.hidden = !on; if (on) { box.classList.remove('in'); void box.offsetWidth; box.classList.add('in'); } }
    $('v2res').classList.toggle('lw-on', on); stageEl.dataset.lw = on ? '1' : '';
  }
  function renderLocalWin(R, mine) {
    const nm = storeName(STORE), st = nm ? nm + (/店$/.test(nm) ? '' : '店') : '';
    $('v2lwTtl').innerHTML = st ? esc(st) + '<em>で</em>的中！' : 'この店で的中！';
    $('v2lwSub').innerHTML = 'このお店で<b>' + mine.length + '</b>人が当たりました' + (R.test || mine.every((w) => w.test) ? '<i class="tst">テストレース（受け取りなし）</i>' : '');
    const show = mine.slice(0, LW_MAX), more = mine.length - show.length;
    const card = (w) => { const hasNick = w.nick != null && String(w.nick).trim() !== ''; return '<div class="c' + (w.test ? ' test' : '') + '">' +
      (hasNick ? '<span class="bl">会計番号 <b>' + esc(w.bill) + '</b>番</span><b class="nk">' + esc(w.nick) + '</b>' : '<span class="bl"></span><b class="nk">会計番号 ' + esc(w.bill) + '番</b>') +
      '<em class="am">' + (w.test ? '<small class="tst">テスト</small>' : ptH(w.amount)) + '</em></div>'; };
    const cards = $('v2lwCards'); cards.className = 'lw-cards n' + show.length; cards.innerHTML = show.map(card).join('');
    $('v2lwMore').textContent = more > 0 ? 'ほか ' + more + ' 人' : '';
    const mx = { 1: 120, 2: 84, 3: 66, 4: 56, 5: 56, 6: 56 }[show.length] || 56;
    cards.querySelectorAll('.nk').forEach((e) => { e.classList.remove('w2'); fitText(e, mx, 24); if (e.scrollWidth > e.clientWidth + 1) e.classList.add('w2'); }); // いちばん小さくしても入らない名前は 2 行に（切らない。2026-11-15）
    cards.querySelectorAll('.am').forEach((e) => fitText(e, show.length === 1 ? Math.round(mx * 0.9) : mx, 24)); // 2 人以上は金額を名前と同じ大きさ（名前より弱く見えない。2026-11-07 採点の指摘）
  }
  function resStage(R, tl, N, t, until) {
    const box = $('v2res'), ph = tl.ph, subOn = ph === 'look' || ph === 'next' || ph === 'cd';
    if (RT.id !== R.id) { RT.id = R.id; RT.ph = ''; RT.hi = -1; RT.glowN = Math.floor(tl.el / 30); RT.sub = ''; }
    if (ph !== RT.ph) {
      const wasSub = box.classList.contains('sub-on');
      ['top', 'win', 'look', 'next', 'cd'].forEach((p) => box.classList.toggle('ph-' + p, p === ph));
      box.classList.toggle('sub-on', subOn); stageEl.dataset.resph = ph;
      RT.ph = ph;
      if (wasSub !== subOn) fillResWinners(R); // 一覧の高さが変わる → 行の高さ・ページを決め直す
    }
    // 当たった人を 1 人ずつ（行の印。ページに分かれているときは、その人のページを出して自動でめくらない）
    if (tl.hi !== RT.hi) {
      RT.hi = tl.hi;
      const L = $('v2resList'), ctl = pagerCtl.get(L);
      L.querySelectorAll('.row').forEach((r, i) => { r.classList.toggle('hi', i === tl.hi); r.classList.remove('nocg'); if (i === tl.hi) { const nk = r.querySelector('.nk'); if (nk && nk.scrollWidth > nk.clientWidth + 1) r.classList.add('nocg'); } }); // 「おめでとう！」で名前が「…」に切れる行では出さない（2026-10-23）
      if (ctl) { ctl.hold = tl.hi >= 0; if (tl.hi >= 0) ctl.goto(Math.floor(tl.hi / ctl.per)); }
    }
    // 右下の小さな枠（振り返り・次のレース・カウントダウン）。形が変わるときだけ作り直し（0.3 秒で出る）、数字は 4 回/秒
    const sub = $('v2resSub'), sk = subOn ? ph + '|' + (N ? N.id + '|' + !!S.open : '-') + '|' + R.id : '';
    if (sk !== RT.sub) {
      RT.sub = sk;
      if (subOn) { sub.innerHTML = ph === 'look' ? lookHtml(R) : ph === 'next' ? nextHtml(N) : cdHtml(N, until); if (ph === 'look') { drawLookFaces(R); sub.querySelectorAll('.lb b').forEach((b) => fitText(b, 24, 15)); } sub.classList.remove('swap'); void sub.offsetWidth; sub.classList.add('swap'); }
    }
    if (subOn && ph !== 'look') {
      if ($('v2subN')) setFit('v2subN', ph === 'cd' ? fmtLeft(tl.left) : N ? fmtLeft(N.at - t) : '', '.rsub');
      const ul = $('v2subUl'); if (ul) ul.textContent = cdLabel(N, until);
    }
    box.classList.toggle('cd-hot', ph === 'cd' && tl.left <= 60000);
    // 下の帯が 30 秒に 1 回 0.4 秒だけ光る（次のレースへ目を戻す）
    const g = Math.floor(tl.el / 30);
    if (g !== RT.glowN) { RT.glowN = g; if (g > 0) { const f = $('v2resFoot'); f.classList.remove('glow'); void f.offsetWidth; f.classList.add('glow'); clearTimeout(RT.glowT); RT.glowT = setTimeout(() => f.classList.remove('glow'), 450); } }
    localWin(R, tl); // この店の当たった人の大写し（2026-11-07）
  }
  const mgText = (s) => (/^[0-9]/.test(s) ? s + ' 馬身' : s);
  function lookHtml(R) {
    const res = R.result, ord = res.order, f = res.finishTimes || [], top3 = ord.slice(0, 3);
    const gap = f[ord[0]] && f[ord[1]] ? f[ord[1]] - f[ord[0]] : null, g12 = gap != null ? mgText(margin(gap)) : '';
    const gap23 = f[ord[1]] && f[ord[2]] ? f[ord[2]] - f[ord[1]] : null, g23 = gap23 != null ? mgText(margin(gap23)) : '';
    const cell = (i, k) => { const h = R.horses[i]; return '<div class="lb' + (k ? '' : ' w') + (k === 1 ? ' s' : '') + '"><canvas class="fc" width="96" height="96" data-i="' + i + '"></canvas><div class="lt"><span class="rk">' + (k + 1) + '<small>着</small></span><i style="background:' + h.color + ';color:' + h.ink + '">' + h.no + '</i></div><b>' + esc(h.name) + '</b><em>' + (k === 0 ? (f[i] ? 'タイム ' + fmtTime(f[i]) : '') : f[i] && f[ord[k - 1]] ? mgText(margin(f[i] - f[ord[k - 1]])) + '差' : '') + '</em></div>'; };
    // v4: 写真判定は 1 着争い・2 着争いのどちらでも（js/race3d.js の photoOf）。「大接戦を制しました」は 1 着争いのときだけ
    const pair = photoPair(R, f) || (R.photo && R.photo2 ? 'both' : R.photo2 ? 'second' : R.photo ? 'top' : '');
    const lf = pair === 'both' ? '<span class="ph">写真判定</span><span>1着も2着も ' + esc(g12 || 'ハナ') + '・' + esc(g23 || 'ハナ') + ' 差の大接戦</span>'
      : pair === 'second' ? '<span class="ph">写真判定</span><span>2着争いは ' + esc(g23 || 'ハナ') + ' 差の大接戦</span>'
      : pair === 'top' ? '<span class="ph">写真判定</span><span>' + esc(g12 || 'ハナ') + ' 差の大接戦を制しました</span>'
      : '<span class="ph n">着差</span><span>2着に ' + esc(g12) + ' の差をつけて 1着</span>';
    return '<h4>レースの振り返り<small>' + esc(raceTitle(R)) + '　' + (R.surface === 'dirt' ? 'ダート' : '芝') + R.dist + 'm</small></h4><div class="lbs">' + top3.map(cell).join('') + '</div><div class="lf">' + lf + '</div>';
  }
  function drawLookFaces(R) {
    $('v2resSub').querySelectorAll('canvas.fc').forEach((cv) => {
      const i = +cv.dataset.i, h = R.horses[i], c = cv.getContext('2d'); if (!c || !h) return;
      const pic = view && view.id === R.id ? horsePic(i, 'face') : null; // 映像に入っているレースなら 3D の顔、そうでなければ 2D の顔
      try { if (pic) c.drawImage(pic, 0, 0, cv.width, cv.height); else if (window.Horse) { c.save(); c.scale(1.5, 1.5); Horse.face(c, 30, 32, 44, h); c.restore(); } } catch (e) { }
    });
  }
  function nextHtml(N) {
    if (!N) return '<h4>本日のレースは終了しました</h4><p class="thx">ご参加ありがとうございました。<br>またのお越しをお待ちしています。</p>';
    const O = openRace(), on = !!(O && O.id === N.id), p = on ? ppl(O) : 0, cv = canVote(N); // 他店だけのレース（2026-10-26）: 「いまスマホで投票できます」「右下の QR へ」は出さない
    return '<h4>次のレース' + (on ? '<em>投票中</em>' : '') + '</h4>' +
      '<div class="nr"><div class="at"><b>' + hhmm(N.at) + '</b><span>発走</span></div><div class="cdn"><small>発走まで</small><b id="v2subN"></b></div></div>' +
      '<p class="go">' + (!cv ? esc(storeNames(N.storeIds)) + ' のみ投票' : on ? 'いまスマホで投票できます' : '投票は ' + hhmm(N.openAt || N.at) + ' から') + (p ? '・全店で <b>' + p + '</b> 人参加' : '') + (cv ? '<span class="arr">右下の QR へ</span>' : '') + '</p>';
  }
  function cdLabel(N, until) { return !N ? 'この画面 あと' : N.openAt && N.openAt <= until + 500 ? '次のレースの投票まで' : '次のレースの案内まで'; }
  function cdHtml(N, until) {
    return '<h4>' + (N ? 'まもなく次のレース' : '本日のレースは終了しました') + '</h4><div class="cdw"><small id="v2subUl">' + esc(cdLabel(N, until)) + '</small><b id="v2subN"></b></div>' +
      '<p class="go">' + (N ? hhmm(N.at) + ' 発走' + (openRace() && openRace().id === N.id ? '・<em>投票中</em>' : '') + (canVote(N) ? '<span class="arr">右下の QR から投票</span>' : '<span class="arr">' + esc(storeNames(N.storeIds)) + ' のみ投票</span>') : 'ご参加ありがとうございました') + '</p>';
  }

  // ---------- 時刻の表示（4 回/秒） ----------
  const testOf = (R) => !!(R && R.test);
  function tickLabels() {
    if (!S) return;
    const t = now(), m = TV.mode;
    // 次のレースの時計（待ち時間・リプレイ）: 「次のレース 21:00 発走」「投票は 20:57 から」「投票開始まで あと m:ss」
    if (m === 'wait' || m === 'hl') {
      const SN = (C && C.usage && C.usage.stopNote) || null; // 停止中の案内（2026-12-12。文は v2/client-firestore.js の USAGE.TXT_STOP）。進行役のテレビも、待ち画面では「次のレース」の代わりにこれを出す（新しいレースは作られない）
      const N = SN ? null : nextInfo(), nx = $('v2nx');
      nx.classList.toggle('none', !N && !SN); // 停止の案内は「次のレース 16:48 発走」と同じ並び（小さい字・大きい時刻・小さい字）
      if (SN) { $('v2nxL').textContent = SN.lines[0]; $('v2nxAt').textContent = SN.at; $('v2nxAtU').textContent = String(SN.lines[1]).replace(SN.at, '').trim(); /* 大きい字は時刻だけ（「17:00 に再開します」を大きい字にすると枠からはみ出す。次のレースの「16:48 発走」と同じ並び） */ $('v2nxOpen').textContent = ''; $('v2nxLeftL').textContent = ''; $('v2nxLeft').textContent = ''; $('v2nxNv').textContent = ''; } // 型: 「本日のレースは／終了しました」と同じ 2 行
      else if (N) {
        const opened = !N.openAt || N.openAt <= t, target = opened ? N.at : N.openAt;
        $('v2nxL').textContent = '次のレース'; $('v2nxAt').textContent = hhmm(N.at); $('v2nxAtU').textContent = '発走';
        $('v2nxOpen').textContent = N.openAt ? '投票は ' + hhmm(N.openAt) + ' から' : '';
        const prep = opened && !N.status && !!N.openAt; // 2026-10-28: 投票の始まりを過ぎたのにレースがまだできていない（時刻表の予定だけ）→ 準備中（自動で始まる）
        $('v2nxLeftL').textContent = prep ? '準備中です。少しお待ちください' : opened ? '発走まで あと' : boatLinked() ? '受付開始まで あと' : '投票開始まで あと'; // 2026-11-23: casa BOAT の情報が届いている店は、残り時間の言い方をボートとそろえる（「受付開始まで あと」）
        setFit('v2nxLeft', prep ? '' : fmtLeft(target - t), '.v2nx');
        nx.classList.toggle('hot', !opened && target - t < 60000);
        const BN = boatNexts()[0] || null, btx = BN && BN.at < N.at ? 'その前に ボートレース ' + hhmm(BN.at) + ' 締切' : ''; // 2026-11-23 つなぐ: 次に来るのが casa BOAT なら小さく知らせる（ふだんはボートの待ちの画面に替わるので、出るのは切り替わる前の数秒と、受け取り待ちで競馬の画面を残している間）
        const nvt = (canVote(N) ? '' : '（' + storeNames(N.storeIds) + ' のみ投票）') + (btx ? (canVote(N) ? '' : '　') + btx : ''); if ($('v2nxNv').textContent !== nvt) $('v2nxNv').textContent = nvt; // 次のレースがこの店で投票できないとき（2026-10-26）
      } else { $('v2nxL').textContent = '本日のレースは'; $('v2nxAt').textContent = '終了しました'; $('v2nxAtU').textContent = ''; $('v2nxOpen').textContent = ''; /* 2026-10-24 文字帳 w0232: 「ご参加ありがとうございました」を消す */ $('v2nxLeftL').textContent = ''; $('v2nxLeft').textContent = ''; $('v2nxNv').textContent = ''; }
      const P = prevRace(); $('v2nx').classList.toggle('prev', m === 'hl' && !!P);
      if (m === 'wait' && SN) { const te = $('v2nxToday'); if (te) te.hidden = true; } else
      if (m === 'wait') renderToday('v2nxToday'); // 時計のいちばん下: 本日のレースの時刻（2026-10-27。リプレイ（m-hl）の低い時計には出さない＝tv.css で隠す）
    }
    // 投票（m-open）: 締切までの大きな残り時間（1 つだけ）・全店の参加人数・人気の組み合わせ上位 6
    if (m === 'open' && openRace()) {
      const R = openRace(), left = R.closeAt - t, hot = left < 30000;
      $('v2cdLbl').textContent = '締切まで あと'; setFit('v2cdNum', fmtLeft(left), '.cd'); $('v2cd').classList.toggle('hot', hot);
      const sub = testOf(R) ? 'テストレース\n受け取りなし' : !canVote(R) ? 'この店は\n投票なし' : 'スマホで\n1着・2着を選ぶ'; // 他店だけのレース（2026-10-26）
      if ($('v2cdSub').textContent !== sub) $('v2cdSub').textContent = sub;
      renderTop6(cache[R.id] || R); if (!canVote(R)) renderWatch(R);
    }
    // QR の札: 待ち・投票は「アプリ不要 スマホで参加」、結果・リプレイは「次のレースに スマホで参加」
    { const qb = $('v2qrTx').querySelector('b'), want = m === 'result' || m === 'hl' ? ['次のレースに', 'スマホで参加'] : ['アプリ不要', 'スマホで参加']; if (qb && qb.textContent !== want.join(' ')) qb.innerHTML = '<span>' + want[0] + '</span> <span>' + want[1] + '</span>'; } // 2 つの言葉の間でだけ折り返す（待ち時間の右の列は 2 行）
    const N0 = m === 'open' ? openRace() : m === 'live' || m === 'result' ? (view && (cache[view.id] || view)) : nextInfo();
    $('v2pplNum').textContent = ppl(N0);
    if (m === 'live' && view) { const r = cache[view.id] || view; $('v2stripPpl').textContent = ppl(r); }
    // テストレースの札（上の帯）: 投票・レースのあいだ（結果の画面は自分の見出しに出す）
    const tr = (m === 'open' && testOf(openRace())) || (m === 'live' && testOf(view));
    if ($('v2testTag').hidden === tr) $('v2testTag').hidden = !tr;
    stageEl.classList.toggle('v2-test', tr);
    const mh = runMode() === 'staff' && !TV.armed ? 'スタッフの「次へ」でレースを流します' : runMode() === 'bet' ? 'この店で投票があるとレースを流します' : '';
    if ($('v2nxMh').textContent !== mh) $('v2nxMh').textContent = mh; // 回し方が「スタッフが開始」「誰かが投票したら」の店だけ（時計の下に小さく）
    setStatus(m, t);
  }
  /* 状態の札（左上・どの場面も同じ位置と形）。色は 5 つだけ: vote＝青（投票）・hot＝赤（締切まぢか）・race／live＝紺（レース・リプレイ・待ち）・res＝金（結果）・on＝緑（使わない） */
  let stKey = '';
  function setStatus(m, t) {
    let tx = '', c = 'race';
    if (m === 'open' && openRace()) { const hot = openRace().closeAt - t < 30000; tx = hot ? 'まもなく締切' : '投票受付中'; c = hot ? 'hot' : 'vote'; }
    else if (m === 'wait') { tx = nextInfo() ? '次のレース' : '本日のレースは終了'; }
    else if (m === 'hl') tx = '前のレースのリプレイ';
    else if (m === 'live') {
      const ph = raceView.phase, pre = view && view.runAt && t < view.runAt;
      if (!$('board').hidden || ph === 'winner' || (ph === 'done' && view && view.runAt && t > view.runAt + 20000)) { tx = 'レース結果'; c = 'res'; } // 2026-10-23 見直し: 勝ち馬のあと〜着順掲示板の 1 秒ほど（done）に「LIVE レース中」へ戻っていた
      else if (ph === 'replay') tx = $('tagPhoto').classList.contains('show') ? (/2着/.test($('tagPhoto').textContent) ? '2着 写真判定中' : '写真判定中') : 'リプレイ'; // v4: 2 着争いの写真判定
      else if (pre || ph === 'idle') { tx = '投票締切・まもなく発走'; c = 'race'; } // 赤のままだと警告に見える（締切の瞬間は「締切ました」が出る）
      else { tx = stageEl.classList.contains('bc-final') ? 'ゴール前' : 'レース中'; c = 'live'; }
      stageEl.classList.toggle('st-soon', ph === 'replay' && $('board').hidden); // リプレイ・写真判定のあいだは下の帯を「結果はまもなく」に（途中から見た人にも分かる）
    } else if (m === 'result') { tx = '結果発表'; c = 'res'; } // 結果画面の札はずっと「結果発表」（札の右が前のレースの発走時刻なので、次のレースの案内は右下の枠で出す）
    if (m !== 'live') stageEl.classList.remove('st-soon');
    const k = tx + '|' + c; if (k === stKey) return; stKey = k;
    ['v2st', 'v2st2'].forEach((id) => { const e = $(id); e.className = 'v2st ' + c; e.hidden = !tx; $(id + 'T').textContent = tx; });
  }
  // ---------- 起動画面: 全店同時なので自動で閉じる（音は決定ボタン・タップで出る） ----------
  const audioRunning = () => { try { const c = Sfx.ctx && Sfx.ctx(); return !!c && c.state === 'running'; } catch (e) { return false; } };
  function unlockAudio() {
    if (audioOn) return;
    try { Sfx.unlock(); if (window.Voice) Voice.unlock(); if (window.Commentary) Commentary.unlock(); } catch (e) { }
    // 鳴らせる状態になったら済み。ブラウザに止められている（suspended）間は、次に押されたとき・次のレースでまた鳴らし直す（unlock が resume する）
    if (MUTE || !AUTO_SOUND || audioRunning()) audioOn = true;
    else { try { const c = Sfx.ctx && Sfx.ctx(); if (c && !c.__tvWatch) { c.__tvWatch = true; c.addEventListener('statechange', () => { if (c.state === 'running') audioOn = true; }); } } catch (e) { } }
    $('v2snd').classList.remove('show');
  }
  TV.audio = () => ({ auto: AUTO_SOUND, on: audioOn, state: (Sfx.ctx && Sfx.ctx() && Sfx.ctx().state) || 'none', muted: Sfx.isMuted(), scene: !!(Sfx.sceneOn && Sfx.sceneOn()) }); // 確認用（テスト）
  (function splash() {
    const sp = $('splash'); if (!sp) return;
    const sub = sp.querySelector('.sub'); if (sub) sub.textContent = '参加費無料 スマホでカンタン投票';
    const go = sp.querySelector('.splash-go'); if (go) go.innerHTML = '<p class="tap">スタート</p>' + (AUTO_SOUND ? '' : '<p class="keys">決定ボタン（OK）を押すと音が出ます</p>'); // 店のテレビは最初から音が出る（案内なし）
    let splashRun = null;
    try { if (window.Splash3D && window.Race && window.Race.Race3D && !/[?&]r2d=1/.test(QS) && !WATCH) { /* 見るだけ: 起動画面の 3D の馬は作らない（2 つ目の WebGL を作らない） */ splashRun = Splash3D.start($('splashRun'), Engine.makeRace().horses, { quality: (window.R3D && R3D.quality) || 'high' }); if (splashRun) $('splashRun').classList.add('is3d'); } } catch (e) { splashRun = null; }
    const bye = () => { if (!sp.parentNode) return; sp.id = ''; sp.classList.add('bye'); setTimeout(() => { sp.remove(); if (splashRun) { try { splashRun.stop(); } catch (e) { } } }, 520); if (!audioOn && !MUTE && !AUTO_SOUND && !Sfx.isMuted()) $('v2snd').classList.add('show'); };
    sp.addEventListener('click', () => { unlockAudio(); bye(); });
    setTimeout(bye, MUTE || WATCH ? 600 : 4000);
  })();
  ['keydown', 'pointerdown', 'touchend'].forEach((ev) => document.addEventListener(ev, () => { if (!WATCH) unlockAudio(); }, { passive: true })); // 見るだけ: 音を作るのは 🔇 を押したときだけ（スマホのメモリーを使わない）
  if (AUTO_SOUND && !MUTE) unlockAudio(); // 店のテレビ: 触らなくても最初から（Fire TV のアプリはこのまま鳴る。ブラウザで止められたら上の予備）
  if (!WATCH) Sprites.load().then(() => { if (view) { raceView.draw(); renderHorses(); } }).catch(() => {}); // 見るだけ（スマホ）: 写真風の馬の絵（art/sprites の大きな PNG）は読まない（3D の映像では使わない。メモリーの節約）

  /* ---------- 自動アップデート（Fire TV のアプリの中だけ。2026-10-18） ----------
     アプリ（casa SLOT の APK）は、ページが /__update を呼んだときだけ公開サイトの version.json に並んだファイル（derby/ も入っている）を端末に取り込む。
     casa SLOT の画面（js/game.js の autoUpdate）と同じ考え方で、DERBY のテレビも 起動して少したったら・1 時間ごと・画面に戻ってきたときに呼ぶ。
     新しい版が端末に入ったら（done、または latest で今の版より新しい）、読み直してよい時（待ち時間・前のレースのハイライト）まで待って開き直す。
     受付・発走前・レース中・結果の画面では読み直さない。ただし待ち時間が来ないまま 20 分たったら（レースの間隔が詰まっている日）、
     結果の画面が出て 30 秒たったあと（次の投票の始まりの 15 秒前まで）か、投票が始まったばかり（投票の締切まで 75 秒以上）のときにも開き直す。
     今の版: アプリの中の ../version.json（casa SLOT の版。例 b122。アプリが取り込んだ版を出す）を起動のときに読んで覚える。読めなければ done のときだけ開き直す。
     ブラウザ・Web デモ・模擬では何もしない。圏外・更新に未対応の古いアプリ（/__update が無い・json でない）は黙って何もしない。 */
  const IN_APP = location.hostname === 'appassets.androidplatform.net';
  const UPD_EVERY_MS = 60 * 60 * 1000, UPD_LONG_MS = 20 * 60 * 1000;
  const UPD = { running: false, run: null, last: 0, pending: false, pendingSince: 0, pageV: null, st: null, n: 0, why: '' };
  const verNum = (v) => parseInt(String(v == null ? '' : v).replace(/\D/g, ''), 10) || 0;
  const getJson = async (u) => { const r = await fetch(u + (u.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw new Error('http ' + r.status); return r.json(); };
  let pageVP = null;
  function pageVersion() { // 今このページに入っている版（起動のときの 1 回だけ読む）
    if (!pageVP) pageVP = Promise.resolve().then(() => getJson(new URL('../version.json', location.href).href)).then((j) => { UPD.pageV = (j && j.v) || ''; return UPD.pageV; }, () => { UPD.pageV = ''; return ''; });
    return pageVP;
  }
  const newerOnDisk = (st, pv) => !!st && (st.state === 'done' || (st.state === 'latest' && !!pv && verNum(st.v) > verNum(pv)));
  function autoUpdate(force) { // force: 管理画面の「テレビの再読み込み」から。間隔あけ（60 秒）を飛ばす。走っている途中なら、その終わりを待つ
    if (!IN_APP) return Promise.resolve(false);
    if (UPD.running) return UPD.run;
    if (!force && Date.now() - UPD.last < 60000) return Promise.resolve(UPD.pending);
    UPD.running = true; UPD.last = Date.now(); UPD.n++;
    UPD.run = (async () => {
      try {
        const pv = await pageVersion();
        let st = await getJson('/__update');
        for (let i = 0; i < 180 && st && st.state === 'running'; i++) { await sleep(1000); st = await getJson('/__update_status'); }
        UPD.st = st;
        if (newerOnDisk(st, pv) && !UPD.pending) { UPD.pending = true; UPD.pendingSince = Date.now(); }
      } catch (e) { UPD.st = { state: 'fail' }; /* 圏外・古いアプリ: 何もしない（次の確認でまた試す） */ }
      UPD.running = false;
      return UPD.pending;
    })();
    return UPD.run;
  }
  // 読み直してよい時か（longWait: 待ち時間が来ないまま長く待った）
  function updSafe(longWait) {
    if (TV.reloading || TV.playing || document.getElementById('tvkeyBox')) return false;
    const m = TV.mode;
    if (!S || !m) return true; // まだ何も映していない
    const t = now(), open = S.open, nx = open || S.next || (S.upcoming || [])[0] || null, openSoon = !!nx && t >= (nx.openAt || 0) - 10000; // v4: open は投票中だけ → 待ち時間は次のレース（next・時刻表）の投票の始まりを見る
    if (m === 'wait' || m === 'hl') return !openSoon; // 次の投票の始まりの 10 秒前からは待つ
    if (!longWait) return false;
    if (m === 'result') return !!TV.resBase && t - TV.resBase.t >= 30000 && !(nx && t >= (nx.openAt || 0) - 15000);
    if (m === 'open' && open) return open.closeAt - t >= 75000; // v4: 投票の締切まで 75 秒以上
    return false;
  }
  function updWatch() {
    if (!UPD.pending || TV.reloading) return;
    const long = Date.now() - UPD.pendingSince >= UPD_LONG_MS;
    if (!updSafe(long)) return;
    UPD.pending = false; UPD.why = long ? 'long' : 'safe';
    doReload();
  }
  // 管理画面の「テレビの再読み込み」: アプリの中なら先に取り込み（終わるまで最大 180 秒）→ 取り込めても・失敗しても・未対応でも開き直す
  let reloadAsked = false;
  async function reloadWithUpdate() {
    if (TV.reloading || reloadAsked) return; reloadAsked = true;
    if (IN_APP) { try { await autoUpdate(true); } catch (e) { } }
    UPD.pending = false; UPD.why = 'signal';
    doReload();
  }
  if (IN_APP) {
    pageVersion();
    setTimeout(() => autoUpdate(), 20000 + Math.floor(Math.random() * 40000)); // 起動して 20〜60 秒後（全店のテレビが同時に取りに行かないようにばらす）
    setInterval(() => autoUpdate(), UPD_EVERY_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) autoUpdate(); });
    setInterval(() => { try { updWatch(); } catch (e) { console.error(e); } }, 1000);
  }

  // ---------- テスト・確認用 ----------
  window.DERBY = {
    get pair() { return window.__derbyPair; }, // 進行役のテレビ（2026-10-19）
    v2: true, store: STORE, raceView, Engine, cloud: C, tv: TV, watch: WATCH, // watch: 見るだけ（v2/watch.js が使う）
    upd: UPD, updCheck: (force) => autoUpdate(force), updSafe,
    health: HM, // テレビの調子（2026-10-29。tests/v2-tvhealth.test.js・tools/smooth-bench.js） // 自動アップデート（tests/v2-tv-update.test.js）
    boatHold, // casa BOAT の画面の間は競馬の 3D を描かない（2026-11-20 D1。v2/tv-boat.js）
    get hold() { return window.BOATTV && BOATTV.active ? null : TV.hold || null; }, unpaidOf, // casa BOAT の画面の間は受け取り待ちの声を出さない（2026-11-19。v2/tv-boat.js） // 受け取り待ち（2026-11-17。v2/announce.js・tests/v4-tv-unpaid.plan.js）
    get race() { return view; }, get phase() { return TV.mode; }, get state() { return S; }, now, hhmm, canVote, nextInfo, renderToday, // hhmm・canVote: 25 時表記と投票できる店（2026-10-26。tests/v4-tv.plan.js）。renderToday: 本日のレースの帯（2026-10-27）
    get cues() { return TV.cues || null; }, cueOverride: CUE_Q, // 確定演出: いま映像に渡しているもの（tests/v2-tv.plan.js）と ?cues= の上書き
    // 結果画面の 5 分の流れの確認用: resultAt(秒) で「結果画面が出てから 秒」の場面にする（表示の時計だけ進める。閉じる時刻は本物のまま）。resultAt(null) で戻す
    lwPreview(list) { // 確認用（tests/v4-localwin.plan.js）: 大写しを好きな当たった人の並びで出す（null で消す）。流れ・時計は変えない
      const box = $('v2resLw'); if (!box) return 0; if (!list) { LW.preview = false; box.hidden = true; LW.key = ''; return 0; }
      LW.preview = true; renderLocalWin(TV.resultRace || { id: 'preview' }, list); LW.key = ''; box.hidden = false; return list.length;
    },
    resultAt(sec) { if (sec == null) { TV.resSkew = 0; return 0; } const b = TV.resBase; if (!b) return null; TV.resSkew = b.t + sec * 1000 - now(); if (TV.resultRace && TV.mode === 'result') showResult(cache[TV.resultRace.id] || TV.resultRace); return RT.ph; },
    get resTimeline() { const L = document.getElementById('v2resList'); return { ph: RT.ph, hi: RT.hi, el: TV.resBase ? Math.round((resClock() - TV.resBase.t) / 100) / 10 : null, sub: !!document.querySelector('#v2res.sub-on'), hiRow: L ? Array.prototype.findIndex.call(L.querySelectorAll('.row'), (r) => r.classList.contains('hi')) : -1, lw: stageEl.dataset.lw === '1', lwAt: LW.at, lwSaid: LW.said, lwN: TV.resultRace ? localWinners(cache[TV.resultRace.id] || TV.resultRace).length : 0 }; },
    // 2 台のテレビの比べっこ用: いま映しているもの
    snap() {
      const rv = raceView, run = rv.run;
      return { mode: TV.mode, viewId: view && view.id, playing: TV.playing, rvPhase: rv.phase, gate: !!rv.gi, giT: rv.gi ? +rv.gi.t.toFixed(2) : null, runT: run ? +run.t.toFixed(3) : null, simWall: rv.simWall != null ? +rv.simWall.toFixed(3) : null,
        pos: run ? run.pos.map((p) => +p.toFixed(4)) : null, lag: run && TV.mode === 'live' && rv.phase === 'run' && !rv.endHold && view && view.runAt && rv.simWall != null ? +((now() - view.runAt) / 1000 - rv.simWall).toFixed(3) : null, winner: rv.winnerIdx, tvAuth, now: Math.round(now()), resultId: TV.resultRace && TV.resultRace.id, hl: TV.hl && TV.hl.id, catchUps: rv.catchUps || 0 };
    },
  };
})();
