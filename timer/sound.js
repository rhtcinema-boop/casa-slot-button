/* casa TIMER の音（2026-12-12 オーナー「Fans はカンカン、ブラインドが上がる時はポーンポーン」）。
   音のファイルは使わず、その場で作る。種類ごとに案を数個持ち、店で選べる（T.soundSet）。
   CasaSound.play(kind, set)  kind: 'up'（ブラインドが上がる）| 'kan'（ブレイク・1分前） */
(function(){
  const S = {};
  let AC = null;
  const ac = () => { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); return AC; };
  S.unlock = () => { try { ac(); } catch (e) {} };

  // 1音: 周波数の並び（倍率と強さ）、立ち上がり、減り方
  function tone(t0, f, parts, decay, vol){
    const a = ac(), out = a.createGain(); out.gain.value = vol; out.connect(a.destination);
    parts.forEach(([mul, amp, dk]) => {
      const o = a.createOscillator(), g = a.createGain(); o.type = 'sine'; o.frequency.value = f * mul;
      o.connect(g); g.connect(out);
      const d = decay * (dk || 1);
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(amp, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d); o.start(t0); o.stop(t0 + d + 0.05);
    });
  }
  // 金物を打った「カン」: 倍音がずれた高めの音を短く
  const KAN = [[1, 1, 1], [2.76, 0.5, 0.6], [5.4, 0.25, 0.35], [8.9, 0.12, 0.2]];
  // チャイムの「ポーン」: きれいな倍音で長く伸びる
  const PON = [[1, 1, 1], [2, 0.25, 0.7], [3, 0.08, 0.4]];

  const SETS = {
    up: {
      a: { name: 'ポーン ポーン（同じ高さ）', run: t => { tone(t, 784, PON, 1.6, 0.5); tone(t + 0.75, 784, PON, 1.8, 0.5); } },
      b: { name: 'ポーン ポーン（上がる）',   run: t => { tone(t, 659, PON, 1.4, 0.5); tone(t + 0.6, 880, PON, 1.9, 0.5); } },
      c: { name: 'ポーン ポーン（低め・長め）', run: t => { tone(t, 523, PON, 2.2, 0.55); tone(t + 0.9, 523, PON, 2.6, 0.55); } }
    },
    kan: {
      a: { name: 'カン カン',          run: t => { tone(t, 1250, KAN, 0.45, 0.45); tone(t + 0.28, 1250, KAN, 0.55, 0.45); } },
      b: { name: 'カンカンカン（速め）', run: t => { [0, 0.18, 0.36].forEach(d => tone(t + d, 1400, KAN, 0.35, 0.4)); } },
      c: { name: 'カーン カーン（低め・響く）', run: t => { tone(t, 950, KAN, 0.9, 0.5); tone(t + 0.45, 950, KAN, 1.1, 0.5); } }
    }
  };
  S.SETS = SETS;
  S.play = function(kind, set){
    try { const k = SETS[kind]; (k[set] || k.a).run(ac().currentTime + 0.05); } catch (e) {}
  };
  window.CasaSound = S;
})();
