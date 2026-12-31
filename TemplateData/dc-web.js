// 稻埕少年：網頁版的瀏覽器功能（Unity 透過 Plugins/WebGL/DadaochengWeb.jslib 呼叫 window.DC）
// ・手機方向感測（環看茶行／布店）：iPhone 需要在玩家第一次點擊時詢問權限
// ・GPS 定位（地圖）
// ・招牌辨識：開後鏡頭，用 MindAR 比對五張招牌（TemplateData/signs.mind）
// ・下載帳簿圖片
// 注意：鏡頭、定位、方向感測都只在 HTTPS（或 localhost）下可用。
(function () {
  'use strict';

  // signs.mind 編譯時的順序，要和遊戲資料的 signImage 名稱一致
  // 前 5 張白天、後 7 張夜間（同一家店可以有多張，名稱相同即可）
  var SIGNS = ['linfuzhen', 'yongsheng', 'liuantang', 'yongleclothmarket', 'yonglemarket',
               'linfuzhen', 'yongsheng', 'yongsheng', 'liuantang', 'liuantang', 'yongleclothmarket', 'yonglemarket'];
  var TARGET_FILE = 'TemplateData/signs.mind';

  // ------------------------------------------------------------------
  // 方向感測 → 四元數（與 three.js DeviceOrientationControls 相同算法）
  // ------------------------------------------------------------------
  var ori = { has: false, x: 0, y: 0, z: 0, w: 1, heading: -1 };
  var oriStarted = false;
  var D2R = Math.PI / 180;

  function qmul(a, b) {
    return [
      a[0] * b[3] + a[3] * b[0] + a[1] * b[2] - a[2] * b[1],
      a[1] * b[3] + a[3] * b[1] + a[2] * b[0] - a[0] * b[2],
      a[2] * b[3] + a[3] * b[2] + a[0] * b[1] - a[1] * b[0],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ];
  }

  function screenAngle() {
    if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle;
    return typeof window.orientation === 'number' ? window.orientation : 0;
  }

  function onOrientation(e) {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    var x = e.beta * D2R, y = e.alpha * D2R, z = -e.gamma * D2R;      // 歐拉角 YXZ
    var c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
    var s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
    var q = [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3];
    q = qmul(q, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);                  // 鏡頭從手機背面看出去
    var o = -screenAngle() * D2R;
    q = qmul(q, [0, 0, Math.sin(o / 2), Math.cos(o / 2)]);            // 螢幕旋轉
    ori.x = q[0]; ori.y = q[1]; ori.z = q[2]; ori.w = q[3]; ori.has = true;
    if (typeof e.webkitCompassHeading === 'number') ori.heading = e.webkitCompassHeading;   // iPhone 的指南針
  }

  function onAbsolute(e) {
    if (e.absolute && e.alpha !== null) ori.heading = (360 - e.alpha) % 360;               // Android 的指南針
  }

  function startOrientation() {
    if (oriStarted) return;
    oriStarted = true;
    window.addEventListener('deviceorientation', onOrientation, true);
    window.addEventListener('deviceorientationabsolute', onAbsolute, true);
  }

  // 先掛上監聽（沒有權限時只是收不到事件）；iPhone 等需要授權的瀏覽器，在第一次點擊時再詢問
  var needsPermission = typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';
  startOrientation();

  // 背景音樂 mp3 等到玩家第一次點擊之後才下載：瀏覽器在點擊前不允許播放聲音，
  // Unity 在這時候解碼、播放串流音樂，部分瀏覽器會無限遞迴而當機（Maximum call stack size exceeded）。
  var gestured = false, waiters = [];
  function isMusic(u) { return /\.mp3(\?|$)/i.test(String(u && u.url ? u.url : u)); }
  function afterGesture(fn) { if (gestured) fn(); else waiters.push(fn); }
  function markGesture() {
    if (gestured) return;
    gestured = true;
    setTimeout(function () { var w = waiters; waiters = []; w.forEach(function (f) { try { f(); } catch (e) { console.warn(e); } }); }, 400);
  }
  ['touchend', 'click', 'keydown'].forEach(function (ev) { document.addEventListener(ev, markGesture, true); });
  if (window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var self = this, args = arguments;
      if (!gestured && isMusic(input)) return new Promise(function (res, rej) { afterGesture(function () { origFetch.apply(self, args).then(res, rej); }); });
      return origFetch.apply(this, arguments);
    };
  }
  var origOpen = XMLHttpRequest.prototype.open, origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__dcMusic = isMusic(u); return origOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    var self = this, args = arguments;
    if (this.__dcMusic && !gestured) { afterGesture(function () { origSend.apply(self, args); }); return; }
    return origSend.apply(this, arguments);
  };

  // 打字輸入（商號名稱）：用 HTML 輸入框，手機的中文輸入法才正常
  var textState = 2, textValue = '';
  function askText(current, maxLen) {
    textState = 0; textValue = '';
    var wrap = document.createElement('div');
    wrap.className = 'dc-ask';
    wrap.innerHTML = '<div class="dc-ask-box"><div class="dc-ask-title">替你的商號取名</div>' +
      '<input class="dc-ask-input" type="text" autocomplete="off">' +
      '<div class="dc-ask-row"><button class="dc-ask-cancel" type="button">取消</button><button class="dc-ask-ok" type="button">確定</button></div></div>';
    document.body.appendChild(wrap);
    var input = wrap.querySelector('input');
    input.maxLength = maxLen || 6;
    input.value = current || '';
    function close(ok) {
      textValue = ok ? input.value.trim().slice(0, maxLen || 6) : '';
      textState = ok && textValue ? 1 : 2;
      wrap.remove();
      var c = document.querySelector('#unity-canvas'); if (c) c.focus();
    }
    wrap.querySelector('.dc-ask-ok').addEventListener('click', function () { close(true); });
    wrap.querySelector('.dc-ask-cancel').addEventListener('click', function () { close(false); });
    input.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) close(true); });
    input.addEventListener('keyup', function (e) { e.stopPropagation(); });
    setTimeout(function () { input.focus(); input.select(); }, 50);
  }

  // 搖手機（擲筊用）：加速度扣掉重力後超過門檻算一次，兩次之間至少隔 0.6 秒
  // 力道：最近的搖晃強度（0～1，慢慢衰減），給畫面上的力道條；累積到門檻就算擲出一次
  var shakes = 0, lastShakeAt = 0, motionStarted = false, level = 0, levelAt = 0, energy = 0;
  function onMotion(e) {
    var a = e.acceleration, g = e.accelerationIncludingGravity, m = 0;
    if (a && a.x !== null) m = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
    else if (g && g.x !== null) m = Math.abs(Math.sqrt(g.x * g.x + g.y * g.y + g.z * g.z) - 9.8);
    var now = Date.now();
    var dt = Math.min(0.2, (now - levelAt) / 1000); levelAt = now;
    level = Math.max(m / 14, level - dt * 1.5);
    // 有在搖就累積能量；用力搖約半秒、或一下猛甩就會擲出
    energy = m > 4 ? energy + m * dt : Math.max(0, energy - dt * 6);
    if ((m > 11 || energy > 6) && now - lastShakeAt > 700) { shakes++; lastShakeAt = now; energy = 0; }
  }
  function currentLevel() {
    var dt = (Date.now() - levelAt) / 1000;
    return Math.max(0, Math.min(1, level - dt * 1.5));
  }
  function startMotion() {
    if (motionStarted) return;
    motionStarted = true;
    window.addEventListener('devicemotion', onMotion, true);
  }
  var motionNeedsPermission = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
  startMotion();

  // 第一次點擊（例如標題畫面的「開始」）：iPhone 詢問動作感測權限、喚醒音效
  function onFirstGesture() {
    document.removeEventListener('touchend', onFirstGesture, true);
    document.removeEventListener('click', onFirstGesture, true);
    if (needsPermission) {
      DeviceOrientationEvent.requestPermission().then(function (r) { if (r === 'granted') startOrientation(); }).catch(function () { });
    }
    if (motionNeedsPermission) {
      DeviceMotionEvent.requestPermission().then(function (r) { if (r === 'granted') startMotion(); }).catch(function () { });
    }
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { var ac = new AC(); ac.resume(); setTimeout(function () { ac.close(); }, 200); }
    } catch (err) { }
  }
  document.addEventListener('touchend', onFirstGesture, true);
  document.addEventListener('click', onFirstGesture, true);

  // ------------------------------------------------------------------
  // 定位
  // ------------------------------------------------------------------
  var geo = { state: 0, lat: 0, lng: 0, acc: 0, watch: null };

  function startGeo() {
    if (geo.watch !== null) return;
    if (!('geolocation' in navigator) || !window.isSecureContext) { geo.state = 4; return; }
    geo.state = 1;
    geo.watch = navigator.geolocation.watchPosition(function (p) {
      geo.lat = p.coords.latitude; geo.lng = p.coords.longitude; geo.acc = p.coords.accuracy || 0; geo.state = 2;
    }, function (err) {
      if (geo.state !== 2) geo.state = err.code === 1 ? 3 : 4;
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  }

  function stopGeo() {
    if (geo.watch !== null) { navigator.geolocation.clearWatch(geo.watch); geo.watch = null; }
    geo.state = 0;
  }

  // ------------------------------------------------------------------
  // 招牌辨識（鏡頭＋MindAR）
  // ------------------------------------------------------------------
  var scan = { state: 2, el: null, video: null, stream: null, ctrl: null, timer: null, target: '' };

  function el(tag, cls, parent, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  function buildOverlay() {
    if (scan.el) return;
    var root = el('div', 'dc-scan', document.body);
    scan.video = el('video', 'dc-scan-video', root);
    scan.video.setAttribute('playsinline', ''); scan.video.setAttribute('muted', ''); scan.video.muted = true; scan.video.autoplay = true;
    el('div', 'dc-scan-shade dc-top', root);
    el('div', 'dc-scan-shade dc-bottom', root);
    var frame = el('div', 'dc-scan-frame', root);
    ['tl', 'tr', 'bl', 'br'].forEach(function (c) { el('span', 'dc-corner dc-' + c, frame); });
    el('div', 'dc-scan-line', frame);
    scan.tip = el('div', 'dc-scan-tip', root);
    scan.status = el('div', 'dc-scan-status', root);
    scan.button = el('button', 'dc-btn dc-scan-skip', root, '直接開始');
    scan.button.addEventListener('click', function () { finishScan(2); });
    scan.el = root;
  }

  function showSkip(msg) {
    scan.status.textContent = msg;
    scan.button.style.display = 'block';
  }

  // MindAR（約 2MB）等遊戲載入完成後才在背景下載，不拖慢第一次開啟
  var mindarLoading = null;
  function loadMindAR() {
    if (!mindarLoading && !(window.MINDAR && window.MINDAR.IMAGE)) {
      mindarLoading = import('./mindar/mindar-image.prod.js').catch(function (e) { console.warn('[稻埕少年] MindAR 載入失敗', e); mindarLoading = null; });
    }
  }

  function waitForMindAR(ms) {
    loadMindAR();
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function poll() {
        if (window.MINDAR && window.MINDAR.IMAGE) resolve(true);
        else if (Date.now() - t0 > ms) resolve(false);
        else setTimeout(poll, 100);
      })();
    });
  }

  function startScan(target, place, timeoutSec) {
    buildOverlay();
    scan.state = 0;
    scan.target = target;
    scan.tip.innerHTML = '';
    scan.tip.appendChild(document.createTextNode('請將鏡頭對準'));
    scan.tip.appendChild(document.createElement('br'));
    scan.tip.appendChild(document.createTextNode('「' + place + '」的招牌'));
    scan.status.textContent = '開啟鏡頭中…';
    scan.button.style.display = 'none';
    scan.el.style.display = 'block';

    clearTimeout(scan.timer);
    scan.timer = setTimeout(function () {
      if (scan.state === 0) showSkip('掃不到招牌嗎？也可以直接開始');
    }, Math.max(1, timeoutSec) * 1000);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      scan.state = 0; showSkip('這個瀏覽器無法開啟鏡頭'); return;
    }
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } })
      .then(function (stream) {
        if (scan.state !== 0) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
        scan.stream = stream;
        scan.video.srcObject = stream;
        return new Promise(function (r) { scan.video.onloadedmetadata = r; }).then(function () {
          return scan.video.play();
        }).then(function () {
          scan.status.textContent = '準備辨識…';
          return waitForMindAR(15000);
        }).then(function (ok) {
          if (!ok) { showSkip('辨識元件載入失敗，可以直接開始'); return; }
          if (scan.state !== 0) return;
          var w = scan.video.videoWidth, h = scan.video.videoHeight;
          // MindAR 依 video 的 width/height 屬性取畫面；不設定的話是 0，會一直辨識不到
          scan.video.setAttribute('width', w);
          scan.video.setAttribute('height', h);
          var ctrl = new window.MINDAR.IMAGE.Controller({
            inputWidth: w, inputHeight: h, maxTrack: 1,
            onUpdate: function (d) {
              if (scan.state !== 0 || d.type !== 'updateMatrix' || !d.worldMatrix) return;
              if (SIGNS[d.targetIndex] === scan.target) finishScan(1);
            }
          });
          scan.ctrl = ctrl;
          return ctrl.addImageTargets(TARGET_FILE).then(function () {
            if (scan.state !== 0) return;
            scan.status.textContent = '辨識中…';
            ctrl.processVideo(scan.video);
          });
        });
      })
      .catch(function (err) {
        console.warn('[稻埕少年] 鏡頭無法使用', err);
        if (scan.state === 0) { scan.cameraFailed = true; showSkip(window.isSecureContext ? '無法開啟鏡頭，請允許使用相機' : '需要 HTTPS 才能使用鏡頭'); }
      });
  }

  function finishScan(result) {
    if (scan.state !== 0) return;
    if (result === 1 && scan.el) {
      scan.el.classList.add('dc-found');
      scan.status.textContent = '辨識成功！';
      setTimeout(function () { scan.state = 1; }, 500);   // 讓玩家看到「辨識成功」
    } else {
      scan.state = scan.cameraFailed ? 3 : result;
    }
  }

  function stopScan() {
    clearTimeout(scan.timer);
    try { if (scan.ctrl) { scan.ctrl.stopProcessVideo(); if (scan.ctrl.dispose) scan.ctrl.dispose(); } } catch (e) { }
    scan.ctrl = null;
    if (scan.stream) { scan.stream.getTracks().forEach(function (t) { t.stop(); }); scan.stream = null; }
    if (scan.video) scan.video.srcObject = null;
    if (scan.el) { scan.el.style.display = 'none'; scan.el.classList.remove('dc-found'); }
    scan.cameraFailed = false;
  }

  // ------------------------------------------------------------------
  // 下載
  // ------------------------------------------------------------------
  function download(bytes, name, mime) {
    var blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
    var file = null;
    try { file = new File([blob], name, { type: mime }); } catch (e) { }
    // 手機：可以的話跳出分享（可直接存到相簿）；不行就下載
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: '稻埕少年：時光帳簿' }).catch(function () { saveBlob(blob, name); });
      return;
    }
    saveBlob(blob, name);
  }

  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }

  window.DC = {
    cameraAvailable: function () { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext); },
    startScan: startScan,
    scanState: function () { return scan.state; },
    stopScan: stopScan,
    startGeo: startGeo,
    stopGeo: stopGeo,
    geoState: function () { return geo.state; },
    geo: function () { return geo.state === 2 ? geo : null; },
    orientation: function () { return ori; },
    download: download,
    shakeCount: function () { return shakes; },
    motionLevel: currentLevel,
    askText: askText,
    textState: function () { return textState; },
    textResult: function () { return textValue; },
    preloadScanner: function () { loadMindAR(); try { fetch(TARGET_FILE); } catch (e) { } },
    signs: SIGNS
  };
})();
