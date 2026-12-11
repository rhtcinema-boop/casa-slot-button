/* casa TIMER の音（音のファイルは使わず、その場で作る）
   2026-12-12 オーナー: 「ブラインドが上がる・ブレイクに入る時は、もっと金属感のある重い音」「ブラインドが上がる10秒前と5秒前の2回（ポーン）」
   CasaSound.play(音の名前)、CasaSound.pick(大会, 'pre10'|'pre5'|'hit'|'brk') でその場面の音の名前 */
(function(){
  const S = {};
  let AC = null;
  const ac = () => { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended' && AC.resume) AC.resume(); return AC; };
  // iPhone・iPad のマナーモードでも鳴るように（Safari 17 以降。古い端末は下の無音の audio で同じ扱いにする）
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  let unlocked = false;
  // 画面に触れた時に呼ぶ。ブラウザは「触れた時に音を出し始めた」ページにだけ、あとから音を出させる
  S.unlock = (chime) => {
    const H = host(); if (H) return H.unlock(chime);
    try {
      const a = ac();
      const b = a.createBuffer(1, 1, 22050), src = a.createBufferSource(); src.buffer = b; src.connect(a.destination); src.start(0);
      if (!unlocked) {
        // 無音の短い音声を1回流す（iPhone のマナーモードで Web の音が消えるのを防ぐ）
        const el = document.createElement('audio');
        el.setAttribute('playsinline', ''); el.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
        el.play().catch(() => {});
      }
      unlocked = true;
      if (chime) S.play(chime);
    } catch (e) {}
  };
  // 音を出せる状態か（テレビの「タップで音を出す」の印に使う）
  S.ready = () => { const H = host(); return H ? H.ready() : !!(AC && AC.state === 'running'); };

  // 1音: parts = [倍率, 強さ, 減りの長さの倍率]
  function tone(t0, f, parts, decay, vol, out){
    const a = ac(), bus = a.createGain(); bus.gain.value = vol; bus.connect(out || a.destination);
    parts.forEach(([mul, amp, dk]) => {
      const o = a.createOscillator(), g = a.createGain(); o.type = 'sine'; o.frequency.value = f * mul;
      o.connect(g); g.connect(bus);
      const d = decay * (dk || 1);
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(amp, t0 + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d); o.start(t0); o.stop(t0 + d + 0.05);
    });
  }
  // 打った瞬間の「カッ」: ごく短い雑音を高い所だけ通す
  function strike(t0, vol, hz){
    const a = ac(), n = Math.floor(a.sampleRate * 0.03), b = a.createBuffer(1, n, a.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
    const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    s.buffer = b; f.type = 'bandpass'; f.frequency.value = hz || 3200; f.Q.value = 1.2; g.gain.value = vol;
    s.connect(f); f.connect(g); g.connect(a.destination); s.start(t0);
  }
  // 鐘（重い）: 低いうなり＋ずれた倍音。長く響く
  const BELL = [[0.5, 0.55, 1.4], [1, 1, 1], [1.19, 0.45, 0.8], [1.5, 0.35, 0.7], [2, 0.4, 0.6], [2.74, 0.3, 0.45], [3.76, 0.18, 0.3], [5.4, 0.1, 0.18]];
  // 金床・鉄板: 高めの倍音が強く、金属の当たりがはっきり
  const ANVIL = [[1, 1, 1], [2.32, 0.7, 0.7], [4.25, 0.45, 0.45], [6.63, 0.3, 0.3], [9.38, 0.18, 0.2], [0.5, 0.3, 1.2]];
  // ドラ: 低く、倍音が多くて濁る
  const GONG = [[1, 1, 1], [1.52, 0.6, 0.9], [2.02, 0.5, 0.8], [2.55, 0.4, 0.7], [3.1, 0.3, 0.6], [3.9, 0.22, 0.5], [4.7, 0.15, 0.4]];
  // チャイム（ポーン）: きれいな倍音
  const PON = [[1, 1, 1], [2, 0.25, 0.7], [3, 0.08, 0.4]];

  // 音は6種。どの場面（10秒前・5秒前・上がる時）にも、どれでも割り当てられる（2026-12-12 オーナー「全部の音から組み合わせを選べるように」）
  const SOUNDS = {
    kane:  { name: 'カーン（重い鐘）',           run: t => { strike(t, 0.35, 2500); tone(t, 392, BELL, 3.2, 0.33); } },
    tetsu: { name: 'カーン カーン（鉄を2回）',     run: t => { [0, 0.55].forEach(d => { strike(t + d, 0.4, 3500); tone(t + d, 330, ANVIL, 1.6, 0.34); }); } },
    dora:  { name: 'ゴーン（ドラ・いちばん重い）',   run: t => { strike(t, 0.3, 1800); tone(t, 196, GONG, 4.0, 0.3); } },
    pon:   { name: 'ポーン（澄んだ音）',          run: t => { tone(t, 880, PON, 0.9, 0.45); } },
    ponlo: { name: 'ポーン（低め）',              run: t => { tone(t, 659, PON, 1.0, 0.5); } },
    pon2:  { name: 'ポン（金属っぽく短い）',        run: t => { pon2(t, 0.5); } },
    // 2026-12-12 オーナーが決めた組み合わせ用: 上がる時「ポン」を速く2回、ブレイクに入る時「ポン」3回で3回目は長め
    pon2x2: { name: 'ポンポン（速く2回）',          run: t => { pon2(t, 0.45); pon2(t + 0.17, 0.5); } },
    pon2x3: { name: 'ポンポンポーン（3回・最後長め）', run: t => { pon2(t, 0.45); pon2(t + 0.22, 0.45); pon2(t + 0.44, 1.6); } }
  };
  function pon2(t, len){ strike(t, 0.2, 4000); tone(t, 988, ANVIL, len, 0.3); }
  // 場面ごとの最初の値
  // 2026-12-12 オーナー決定: 10秒前・5秒前＝ポーン（低め）1回ずつ／上がる＝ポン速く2回／ブレイクに入る＝ポン3回（3回目長め）
  S.DEFAULT = { pre10: 'ponlo', pre5: 'ponlo', hit: 'pon2x2', brk: 'pon2x3' };
  // 前の形（hit/pre の a〜c）で保存された大会も鳴るように
  const OLD = { hit: { a: 'kane', b: 'tetsu', c: 'dora' }, pre: { a: 'pon', b: 'ponlo', c: 'pon2' } };
  S.SOUNDS = SOUNDS;
  // 管理画面の中の見本のテレビは、管理画面の音を借りて鳴らす（ブラウザは「触れた画面」にしか音を許さないため）
  const host = () => { try { return window.parent !== window && window.parent.CasaSound && window.parent.CasaSound.host ? window.parent.CasaSound : null; } catch (e) { return null; } };
  S.play = function(id){
    const H = host(); if (H) return H.play(id);
    try { (SOUNDS[id] || SOUNDS.pon).run(ac().currentTime + 0.05); } catch (e) {}
  };
  // 大会の設定から、その場面の音を決める
  S.pick = function(T, role){
    const v = T && T.snd && T.snd[role];
    if (SOUNDS[v]) return v;
    if ((role === 'hit' || role === 'brk') && T && T.soundHit) return OLD.hit[T.soundHit] || S.DEFAULT[role];
    if (role.startsWith('pre') && T && T.soundPre) return OLD.pre[T.soundPre] || S.DEFAULT[role];
    return S.DEFAULT[role];
  };
  window.CasaSound = S;
})();
