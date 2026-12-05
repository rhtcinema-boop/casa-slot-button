/* 演出 A: 3D の抽選機（透明な球の中で玉がガラガラ回り、1 つが管を通って手前の受け皿に出てくる → カメラが寄る）
   three.js は ../js/vendor/three.min.js（競馬と同じ物）。玉は 20 個（Fire TV で重くならない数）。絵は 1280×720 で描いて枠に広げる（quality: 'low' は 960×540）。
   玉の動きは「それらしく見えればよい」簡単な計算（重力＋風＋球の壁と玉どうしの当たり）。1/60 秒ごとの決まった刻みで進めるので、同じ回は何度流しても同じ動き・途中からでも同じ絵になる */
(function () {
  'use strict';
  BingoFX.register('A', { name: '抽選機', note: '3D の玉がガラガラ回って 1 つ出てくる', build: function (stage, ctx) {
    var THREE = window.THREE; if (!THREE) throw new Error('three.js がありません');
    var U = ctx.U, inp = ctx.input, T = ctx.T, rng = ctx.rng, low = ctx.quality === 'low', W = low ? 960 : 1280, H = low ? 540 : 720;
    var wrap = U.el('<div class="fa-wrap"><div class="fa-rays"></div><div class="fa-floor"></div><canvas class="fa-cv" width="' + W + '" height="' + H + '"></canvas></div>');
    stage.appendChild(wrap);
    var cv = wrap.querySelector('canvas');
    var renderer = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: !low, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1); renderer.setSize(W, H, false); renderer.outputEncoding = THREE.sRGBEncoding; renderer.setClearColor(0x000000, 0);
    var scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 60);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xffd9a0, 0.62));
    var sun = new THREE.DirectionalLight(0xffffff, 0.5); sun.position.set(2.5, 5, 6); scene.add(sun);
    var fill = new THREE.DirectionalLight(0xfff0d0, 0.12); fill.position.set(-4, 1, 3); scene.add(fill);

    var disposables = [];
    function keep(x) { disposables.push(x); return x; }
    var V = function (x, y, z) { return new THREE.Vector3(x, y, z); };
    var S = V(-0.45, 0.5, 0), R = 1.08, r = 0.17, NB = 20;
    var gold = keep(new THREE.MeshPhongMaterial({ color: 0xe0a021, specular: 0x8a6a20, shininess: 60 }));
    var red = keep(new THREE.MeshPhongMaterial({ color: 0xd8283e, specular: 0x552222, shininess: 30 }));
    var cream = keep(new THREE.MeshPhongMaterial({ color: 0xf3e3bd, specular: 0x333333, shininess: 20 }));
    function mesh(geo, mat, x, y, z) { var m = new THREE.Mesh(keep(geo), mat); m.position.set(x, y, z); scene.add(m); return m; }
    // 台
    var baseTop = S.y - 1.45;
    mesh(new THREE.CylinderGeometry(2.05, 2.15, 0.42, 48), red, S.x + 0.45, baseTop - 0.21, 0.75);
    var rim = mesh(new THREE.TorusGeometry(2.05, 0.05, 10, 64), gold, S.x + 0.45, baseTop, 0.75); rim.rotation.x = Math.PI / 2;
    mesh(new THREE.CylinderGeometry(0.3, 0.62, 0.42, 28), gold, S.x, S.y - R - 0.19, 0);
    mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.08, 28), cream, S.x, S.y - R + 0.02, 0);
    // 球（ガラス）と金の輪
    var glassF = keep(new THREE.MeshPhongMaterial({ color: 0xffffff, transparent: true, opacity: 0.26, specular: 0xffffff, shininess: 120, depthWrite: false }));
    var glassB = keep(new THREE.MeshPhongMaterial({ color: 0xdff3ff, transparent: true, opacity: 0.22, side: THREE.BackSide, depthWrite: false }));
    var gB = mesh(new THREE.SphereGeometry(R, 40, 28), glassB, S.x, S.y, S.z); gB.renderOrder = 1;
    var gF = mesh(new THREE.SphereGeometry(R + 0.01, 40, 28), glassF, S.x, S.y, S.z); gF.renderOrder = 3;
    var ring1 = mesh(new THREE.TorusGeometry(R + 0.02, 0.035, 10, 64), gold, S.x, S.y, S.z); ring1.rotation.x = Math.PI / 2;
    var ring2 = mesh(new THREE.TorusGeometry(R + 0.02, 0.03, 10, 64), gold, S.x, S.y, S.z); ring2.rotation.y = Math.PI / 2;
    mesh(new THREE.TorusGeometry(R + 0.02, 0.03, 10, 64), gold, S.x, S.y, S.z);
    mesh(new THREE.CylinderGeometry(0.27, 0.3, 0.14, 24), gold, S.x, S.y + R + 0.02, 0);
    // 管（球の上 → 右手前 → 受け皿）
    var Tp = V(S.x + 0.75, baseTop + r + 0.03, 2.0); // 受け皿（玉が止まる所）
    var tubePts = [V(S.x, S.y + R - 0.05, 0), V(S.x, S.y + R + 0.3, 0), V(S.x + 0.45, S.y + R + 0.5, 0.2), V(S.x + 1.1, S.y + R + 0.2, 0.55), V(S.x + 1.5, S.y + 0.1, 0.9), V(S.x + 1.56, S.y - 0.75, 1.2), V(S.x + 1.48, baseTop + 0.45, 1.5)];
    var tubeCurve = new THREE.CatmullRomCurve3(tubePts, false, 'catmullrom', 0.5);
    var tubeMat = keep(new THREE.MeshPhongMaterial({ color: 0xffffff, transparent: true, opacity: 0.26, specular: 0xffffff, shininess: 120, depthWrite: false, side: THREE.DoubleSide }));
    var tube = new THREE.Mesh(keep(new THREE.TubeGeometry(tubeCurve, 48, r * 1.28, 14, false)), tubeMat); tube.renderOrder = 2; scene.add(tube);
    [0.02, 0.36, 0.7, 1].forEach(function (u) { var p = tubeCurve.getPointAt(u), tg = tubeCurve.getTangentAt(u), m = mesh(new THREE.TorusGeometry(r * 1.34, 0.028, 8, 28), gold, p.x, p.y, p.z); m.quaternion.setFromUnitVectors(V(0, 0, 1), tg); });
    var tray = mesh(new THREE.TorusGeometry(0.25, 0.05, 10, 32), gold, Tp.x, baseTop + 0.05, Tp.z); tray.rotation.x = Math.PI / 2;
    mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.03, 28), cream, Tp.x, baseTop + 0.02, Tp.z);
    // 玉が通る道: 球の真ん中の上 → 管 → 台の上を転がる → 受け皿
    var pathPts = [V(S.x, S.y + 0.45, 0)].concat(tubePts).concat([V(S.x + 1.3, baseTop + r + 0.03, 1.78), V(S.x + 1.0, baseTop + r + 0.03, 1.93), Tp.clone()]);
    var path = new THREE.CatmullRomCurve3(pathPts, false, 'catmullrom', 0.5);
    var uTubeEnd = 0.86;

    // 玉
    var nums = [inp.n], pool = [], i;
    for (i = 1; i <= U.MAXN; i++) if (i !== inp.n && inp.drawn.indexOf(i) < 0) pool.push(i);
    for (i = pool.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)), tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp; }
    for (i = 0; nums.length < NB; i++) nums.push(pool.length ? pool[i % pool.length] : ((inp.n + i * 7) % U.MAXN) + 1);
    function ballTex(n) {
      var K = low ? 1 : 2, c = document.createElement('canvas'); c.width = 256 * K; c.height = 128 * K; var g = c.getContext('2d'), col = U.groupOf(n);
      g.scale(K, K); g.fillStyle = BingoFX.COLORS[col]; g.fillRect(0, 0, 256, 128);
      g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(0, 0, 256, 24); g.fillStyle = 'rgba(0,0,0,.14)'; g.fillRect(0, 106, 256, 22);
      [64, 192].forEach(function (x) {
        g.beginPath(); g.arc(x, 64, 31, 0, 6.2832); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 3; g.strokeStyle = BingoFX.COLORS_DK[col]; g.stroke();
        g.fillStyle = '#14254f'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '900 ' + (n > 9 ? 36 : 42) + 'px "Noto Sans JP","Hiragino Sans","Arial Black",sans-serif'; g.fillText(String(n), x, 66);
        if (/^[689]+$/.test(String(n)) || n === 16 || n === 19 || n === 61 || n === 91) g.fillRect(x - 12, 84, 24, 3); // 上下が分かる下線
      });
      var t = keep(new THREE.CanvasTexture(c)); t.encoding = THREE.sRGBEncoding; t.anisotropy = 2; return t;
    }
    var bgeo = keep(new THREE.SphereGeometry(r, low ? 16 : 22, low ? 12 : 16)), balls = [];
    for (i = 0; i < NB; i++) {
      var m = new THREE.Mesh(bgeo, keep(new THREE.MeshPhongMaterial({ map: ballTex(nums[i]), specular: 0x777777, shininess: 55 })));
      var p, ok, tries = 0;
      do { p = V((rng() * 2 - 1) * 0.8, -0.2 - rng() * 0.7, (rng() * 2 - 1) * 0.8); ok = p.length() < R - r - 0.02; for (var q = 0; ok && q < balls.length; q++) if (balls[q].p.distanceTo(p) < r * 2.02) ok = false; } while (!ok && ++tries < 200);
      m.quaternion.setFromEuler(new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28));
      scene.add(m); balls.push({ m: m, p: p, v: V(0, 0, 0), free: true }); // p は球の中心からの位置
    }

    // 時刻
    var D = U.clamp(T * 0.52, 4500, 9500); // 玉が出てくる所を長く（どの玉が出たか・番号がすぐ読める） if (D > T - 400) D = T - 400;
    var tPick = T - D, tSuck = tPick + D * 0.11, tArrive = tPick + D * 0.62, tDolly0 = tPick + D * 0.5, tDolly1 = tPick + D * 0.74, tFace0 = tPick + D * 0.6, tFace1 = tPick + D * 0.74;
    ctx.cue(0, 'loop:rattle', { rate: 1 }); ctx.cue(tPick, 'whoosh'); ctx.hit(tPick, 'boom', 0.6); ctx.hit(tArrive, 'boom', 0.85); ctx.cue(tArrive + 80, 'chime'); ctx.cue(tSuck, 'loop:roll', { rate: 1.4 });
    ctx.cue(tSuck + (tArrive - tSuck) * 0.8, 'clack'); ctx.cue(tArrive, 'clack', { vol: 0.7 }); ctx.cue(tArrive + 20, 'loop:off');
    ctx.cue(Math.max(0, T - 2600), 'rise', { dur: Math.min(2.5, T / 1000 - 0.1) });

    var step = 0, DT = 1 / 120, tmp1 = V(0, 0, 0), tmp2 = V(0, 0, 0), qd = new THREE.Quaternion(), UP = V(0, 1, 0), pickFrom = null, qFrom = null, lastPos = V(0, 0, 0), hero = balls[0];
    function physics(tMs) {
      var mix = U.seg(tMs, 0, 1200) * (1 - 0.72 * U.seg(tMs, tPick + 800, tPick + 3200)), a, b, n, d, k;
      for (var s = 0; s < 2; s++) {
        for (a = 0; a < NB; a++) {
          b = balls[a]; if (!b.free) continue;
          var px = b.p.x, py = b.p.y, pz = b.p.z, rad2 = px * px + pz * pz;
          b.v.y += (-7.5 + mix * (rad2 < 0.16 ? (py < 0.3 ? 30 : 6) : (py < -0.55 ? 9 : 0))) * DT; // 真ん中は吹き上げ、底は軽く持ち上げる
          b.v.x += mix * (-pz * 7 - px * (rad2 < 0.16 ? 0 : 2.2)) * DT; b.v.z += mix * (px * 7 - pz * (rad2 < 0.16 ? 0 : 2.2)) * DT; // うずを巻く風
          if (rng() < 0.02 * mix) { b.v.x += (rng() - 0.5) * 2.4; b.v.y += rng() * 1.6; b.v.z += (rng() - 0.5) * 2.4; }
          b.v.multiplyScalar(0.994); var sp = b.v.length(); if (sp > 5.5) b.v.multiplyScalar(5.5 / sp);
          b.p.addScaledVector(b.v, DT);
          d = b.p.length(); if (d > R - r) { n = tmp1.copy(b.p).multiplyScalar(1 / d); b.p.copy(n).multiplyScalar(R - r); k = b.v.dot(n); if (k > 0) b.v.addScaledVector(n, -1.72 * k); }
        }
        for (a = 0; a < NB; a++) for (var c = a + 1; c < NB; c++) {
          var A = balls[a], B = balls[c]; if (!A.free || !B.free) continue;
          n = tmp1.copy(B.p).sub(A.p); d = n.length(); if (d >= r * 2 || d < 1e-6) continue;
          n.multiplyScalar(1 / d); k = (r * 2 - d) * 0.5; A.p.addScaledVector(n, -k); B.p.addScaledVector(n, k);
          k = tmp2.copy(B.v).sub(A.v).dot(n); if (k < 0) { A.v.addScaledVector(n, 0.9 * k); B.v.addScaledVector(n, -0.9 * k); }
        }
      }
      for (a = 0; a < NB; a++) { b = balls[a]; if (!b.free) continue; var v = b.v.length(); if (v > 0.05) { tmp1.crossVectors(UP, b.v); if (tmp1.lengthSq() > 1e-8) { qd.setFromAxisAngle(tmp1.normalize(), v / 60 / r * 0.7); b.m.quaternion.premultiply(qd); } } b.m.position.set(S.x + b.p.x, S.y + b.p.y, S.z + b.p.z); }
    }
    function heroMove(tMs) { // 選ばれた玉: 吸い上げ → 管 → 受け皿
      if (hero.free) { hero.free = false; pickFrom = V(S.x + hero.p.x, S.y + hero.p.y, S.z + hero.p.z); lastPos.copy(pickFrom); }
      var pos;
      if (tMs < tSuck) pos = tmp2.copy(pickFrom).lerp(pathPts[0], U.inOut(U.seg(tMs, tPick, tSuck)));
      else { var k = U.seg(tMs, tSuck, tArrive), u = k < 0.75 ? (k / 0.75) * (k / 0.75) * uTubeEnd : uTubeEnd + (1 - uTubeEnd) * U.out((k - 0.75) / 0.25); pos = path.getPointAt(U.clamp(u, 0, 1), tmp2); }
      tmp1.copy(pos).sub(lastPos); var d = tmp1.length();
      if (d > 1e-5 && tMs < tFace0) { var ax = V(0, 0, 0).crossVectors(UP, tmp1); if (ax.lengthSq() < 1e-10) ax.set(1, 0, 0); qd.setFromAxisAngle(ax.normalize(), d / r); hero.m.quaternion.premultiply(qd); }
      else if (tMs < tFace0) { qd.setFromAxisAngle(UP, 0.05); hero.m.quaternion.premultiply(qd); } // 受け皿の上でゆっくり回る
      hero.m.position.copy(pos); lastPos.copy(pos);
    }
    var look0 = V(0.25, 0.4, 0.5), camP = V(0, 0, 0), camL = V(0, 0, 0), trayCam = V(Tp.x, Tp.y + 0.2, Tp.z + 1.15);
    function frame(t) {
      var target = Math.floor(t / 1000 * 60); if (target - step > 3000) step = target - 3000;
      while (step < target) { var ms = step * 1000 / 60; physics(ms); if (ms >= tPick) heroMove(ms); step++; }
      if (t >= tFace0) { // 数字をカメラに向ける
        if (!qFrom) qFrom = hero.m.quaternion.clone();
        hero.m.quaternion.copy(qFrom).slerp(cam.quaternion, U.inOut(U.seg(t, tFace0, tFace1)));
      }
      var a = 0.26 * Math.sin(t / 1000 * 0.45), dist = 6.9, k = U.inOut(U.seg(t, tDolly0, tDolly1));
      camP.set(look0.x + Math.sin(a) * dist, 1.15, look0.z + Math.cos(a) * dist).lerp(trayCam, k); camL.copy(look0).lerp(Tp, k);
      cam.position.copy(camP); cam.lookAt(camL);
      renderer.render(scene, cam);
    }
    return { frame: frame, dispose: function () {
      disposables.forEach(function (x) { try { x.dispose(); } catch (e) { /* なし */ } });
      try { renderer.dispose(); if (renderer.forceContextLoss) renderer.forceContextLoss(); } catch (e) { /* なし */ }
    } };
  } });
})();
