/*
 * app.js — Smart Desk Focus Assistant (version navigateur).
 *
 * Boucle : webcam -> MediaPipe Face Mesh -> EAR + yaw/pitch ->
 * compteurs Sleep/Away/Phone -> jauges, HUD canvas, alertes vocales.
 * Tout tourne localement : aucune image ne quitte l'appareil.
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    video: $('video'), overlay: $('overlay'), placeholder: $('videoPlaceholder'),
    btnToggle: $('btnToggle'), camStatus: $('camStatus'), camStatusText: $('camStatusText'),
    alertBanner: $('alertBanner'), calibBanner: $('calibBanner'),
    statFps: $('statFps'), statEar: $('statEar'), statYaw: $('statYaw'), statPitch: $('statPitch'),
    statState: $('statState'), statFocus: $('statFocus'),
    statAlerts: $('statAlerts'), statAlertSleep: $('statAlertSleep'),
    statAlertAway: $('statAlertAway'), statAlertPhone: $('statAlertPhone'),
    valSleep: $('valSleep'), valAway: $('valAway'), valPhone: $('valPhone'),
    barSleep: $('barSleep'), barAway: $('barAway'), barPhone: $('barPhone'),
    thrSleep: $('thrSleep'), thrAway: $('thrAway'), thrPhone: $('thrPhone'),
    earThresholdLabel: $('earThresholdLabel'),
    setEar: $('setEar'), setSleep: $('setSleep'), setAway: $('setAway'), setPhone: $('setPhone'),
    setYaw: $('setYaw'), setPitch: $('setPitch'),
    chkVoice: $('chkVoice'), chkPhoneAuto: $('chkPhoneAuto'), chkPhoneManual: $('chkPhoneManual'),
    phoneEngineHint: $('phoneEngineHint'),
    btnCalibrate: $('btnCalibrate'), btnTestVoice: $('btnTestVoice'),
    btnExportCsv: $('btnExportCsv'), btnReset: $('btnReset'),
    eventLog: $('eventLog'), earChart: $('earChart')
  };

  var state = {
    running: false, faceMesh: null, rafId: null, lastTime: 0, fps: 0,
    earFilter: new EAR.Filter(5), earThreshold: 0.20,
    yawMax: 25, pitchMax: 20,
    counters: new DistractionCounters({ sleepThreshold: 3, awayThreshold: 4, phoneThreshold: 3 }),
    alerter: new Alerter({ enabled: true }),
    phoneDetector: new PhoneDetector({ everyNFrames: 5 }),
    phoneAuto: false, phoneAutoDetected: false,
    calibrating: false, calibSamples: [], calibEndsAt: 0,
    events: [], alertCounts: { sleep: 0, away: 0, phone: 0 },
    focusSeconds: 0, trackedSeconds: 0, bannerTimer: null,
    earHistory: [], lastEar: null, lastPose: null, facePresent: false,
    sending: false, resultsCount: 0, lastResultAt: 0, watchdogTimer: null,
    firstResultLogged: false
  };

  function fmt(n, digits) {
    return n.toFixed(digits === undefined ? 2 : digits).replace('.', ',');
  }
  function clockTime() {
    return new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function logEvent(kind, message) {
    var entry = { time: new Date().toISOString(), clock: clockTime(), kind: kind, message: message };
    state.events.push(entry);
    var li = document.createElement('li');
    var t = document.createElement('span'); t.className = 'time'; t.textContent = entry.clock;
    var k = document.createElement('span'); k.className = 'kind kind-' + kind; k.textContent = kind.toUpperCase();
    var m = document.createElement('span'); m.textContent = message;
    li.appendChild(t); li.appendChild(k); li.appendChild(m);
    els.eventLog.insertBefore(li, els.eventLog.firstChild);
    while (els.eventLog.children.length > 60) els.eventLog.removeChild(els.eventLog.lastChild);
    return entry;
  }

  function showBanner(text) {
    els.alertBanner.textContent = text;
    els.alertBanner.classList.remove('hidden');
    if (state.bannerTimer) clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(function () { els.alertBanner.classList.add('hidden'); }, 4000);
  }

  state.alerter.onAlert = function (kind, text) {
    state.alertCounts[kind] = (state.alertCounts[kind] || 0) + 1;
    showBanner(text);
    logEvent(kind, text);
    refreshAlertCounts();
  };

  function refreshAlertCounts() {
    els.statAlerts.textContent = String(state.alertCounts.sleep + state.alertCounts.away + state.alertCounts.phone);
    els.statAlertSleep.textContent = String(state.alertCounts.sleep);
    els.statAlertAway.textContent = String(state.alertCounts.away);
    els.statAlertPhone.textContent = String(state.alertCounts.phone);
  }

  /* ---------------- Réglages ---------------- */
  function readSettings() {
    state.earThreshold = Math.min(0.40, Math.max(0.10, parseFloat(els.setEar.value) || 0.20));
    els.earThresholdLabel.textContent = fmt(state.earThreshold, 2);
    state.yawMax = parseFloat(els.setYaw.value) || 25;
    state.pitchMax = parseFloat(els.setPitch.value) || 20;
    state.counters.sleep.setThreshold(parseFloat(els.setSleep.value) || 3);
    state.counters.away.setThreshold(parseFloat(els.setAway.value) || 4);
    state.counters.phone.setThreshold(parseFloat(els.setPhone.value) || 3);
    positionThresholds();
  }
  function positionThresholds() {
    // La jauge couvre 0..(seuil * 1.6) : le repère blanc marque le seuil d'alerte.
    var span = 1.6;
    els.thrSleep.style.left = (100 / span) + '%';
    els.thrAway.style.left = (100 / span) + '%';
    els.thrPhone.style.left = (100 / span) + '%';
  }
  [els.setEar, els.setSleep, els.setAway, els.setPhone, els.setYaw, els.setPitch].forEach(function (el) {
    el.addEventListener('change', readSettings);
  });
  els.chkVoice.addEventListener('change', function () { state.alerter.setEnabled(els.chkVoice.checked); });
  els.chkPhoneManual.addEventListener('change', function () {
    logEvent('info', els.chkPhoneManual.checked ? 'Téléphone pris en main (manuel).' : 'Téléphone reposé (manuel).');
  });
  els.chkPhoneAuto.addEventListener('change', function () {
    state.phoneAuto = els.chkPhoneAuto.checked;
    if (state.phoneAuto) {
      state.phoneDetector.ensureModel().catch(function () { /* repli manuel */ });
    } else {
      state.phoneAutoDetected = false;
      state.phoneDetector.reset();
      els.phoneEngineHint.textContent = 'Moteur téléphone : automatique désactivé. La bascule manuelle fonctionne toujours.';
    }
  });
  state.phoneDetector.onStatus = function (status, detail) {
    if (status === 'ready') els.phoneEngineHint.textContent = 'Moteur téléphone : ' + detail;
    else if (detail) els.phoneEngineHint.textContent = 'Moteur téléphone : ' + detail;
  };

  /* ---------------- Calibration EAR ---------------- */
  els.btnCalibrate.addEventListener('click', function () {
    if (!state.running) { logEvent('info', 'Démarrez la surveillance avant de calibrer.'); return; }
    state.calibrating = true;
    state.calibSamples = [];
    state.calibEndsAt = Date.now() + 2000;
    els.calibBanner.classList.remove('hidden');
    logEvent('info', 'Calibration EAR démarrée (2 s, yeux ouverts).');
  });
  els.btnTestVoice.addEventListener('click', function () {
    if (state.alerter.test()) logEvent('info', 'Test vocal envoyé.');
    else logEvent('info', 'Synthèse vocale non disponible dans ce navigateur.');
  });

  /* ---------------- Export / reset ---------------- */
  els.btnExportCsv.addEventListener('click', function () {
    var rows = [['horodatage', 'heure', 'type', 'message']];
    state.events.forEach(function (e) { rows.push([e.time, e.clock, e.kind, e.message]); });
    var csv = rows.map(function (r) {
      return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(';');
    }).join('\n');
    var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'smart-desk-journal.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
  els.btnReset.addEventListener('click', function () {
    state.counters.reset();
    state.earFilter.reset();
    state.earHistory = [];
    state.events = [];
    state.alertCounts = { sleep: 0, away: 0, phone: 0 };
    state.focusSeconds = 0; state.trackedSeconds = 0;
    els.eventLog.innerHTML = '';
    refreshAlertCounts();
    logEvent('info', 'Session réinitialisée.');
  });

  /* ---------------- Caméra & MediaPipe ---------------- */
  function setCameraUI(on, label) {
    els.camStatus.classList.toggle('status-on', on);
    els.camStatusText.textContent = label;
    els.btnToggle.textContent = on ? 'Arrêter la surveillance' : 'Démarrer la surveillance';
    els.btnToggle.classList.toggle('stop', on);
    els.placeholder.style.display = on ? 'none' : 'flex';
  }

  function initFaceMesh() {
    if (state.faceMesh || typeof FaceMesh === 'undefined') return state.faceMesh;
    var fm = new FaceMesh({ locateFile: function (file) { return 'https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/' + file; } });
    fm.setOptions({ maxNumFaces: 1, refineLandmarks: true, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
    state.faceMesh = fm;
    return fm;
  }

  async function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      logEvent('info', 'Webcam non disponible dans ce navigateur/contexte. Utilisez HTTPS ou localhost.');
      return;
    }
    try {
      var stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false
      });
      els.video.srcObject = stream;
      await els.video.play();
      if (typeof FaceMesh === 'undefined') {
        logEvent('info', 'MediaPipe non chargé : le CDN est injoignable depuis ce réseau. Vérifiez votre connexion puis rechargez la page.');
        stop();
        return;
      }
      var fm = initFaceMesh();
      if (!fm) { logEvent('info', 'MediaPipe Face Mesh non chargé (CDN injoignable ?). Vérifiez votre connexion.'); stop(); return; }
      fm.onResults(onResults);
      state.running = true;
      state.lastTime = performance.now();
      state.sending = false;
      state.resultsCount = 0;
      state.lastResultAt = Date.now();
      state.firstResultLogged = false;
      setCameraUI(true, 'Caméra active');
      logEvent('info', 'Surveillance démarrée. Restez face à l\u2019écran quelques secondes.');
      if (els.chkVoice.checked) state.alerter.speak('Surveillance active. Bonne concentration.');
      startWatchdog();
      loop();
    } catch (err) {
      var msg = (err && err.name === 'NotAllowedError')
        ? 'Accès webcam refusé : autorisez la caméra dans le navigateur.'
        : 'Webcam introuvable ou occupée : ' + (err && err.message ? err.message : err);
      logEvent('info', msg);
      setCameraUI(false, 'Caméra arrêtée');
    }
  }

  function stop() {
    state.running = false;
    stopWatchdog();
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = null;
    if (els.video.srcObject) {
      els.video.srcObject.getTracks().forEach(function (t) { t.stop(); });
      els.video.srcObject = null;
    }
    clearOverlay();
    setCameraUI(false, 'Caméra arrêtée');
    logEvent('info', 'Surveillance arrêtée.');
  }
  els.btnToggle.addEventListener('click', function () { state.running ? stop() : start(); });

  /* ---------------- Boucle séquentielle + watchdog ----------------
   * MediaPipe (solution JS) n'aime PAS les envois concurrents : si on
   * envoie une nouvelle image avant la fin du traitement précédent,
   * les résultats cessent d'arriver (symptôme : « elle parle au début,
   * puis plus rien »). On envoie donc une image, on ATTEND son résultat
   * (promesse de send résolue), puis seulement l'image suivante.
   * Un watchdog redémarre proprement si plus aucun résultat n'arrive.
   */
  function loop() {
    if (!state.running) return;
    state.rafId = requestAnimationFrame(step);
  }

  async function step() {
    if (!state.running) return;
    if (state.sending) { state.rafId = requestAnimationFrame(step); return; }
    if (els.video.readyState < 2 || els.video.paused) {
      state.rafId = requestAnimationFrame(step); return;
    }
    state.sending = true;
    try {
      await state.faceMesh.send({ image: els.video });
    } catch (e) {
      /* image ignorée : on réessaiera à la frame suivante */
    } finally {
      state.sending = false;
    }
    if (state.phoneAuto && state.phoneDetector.model) {
      state.phoneDetector.update(els.video).then(function (detected) {
        state.phoneAutoDetected = detected;
      });
    }
    if (state.running) state.rafId = requestAnimationFrame(step);
  }

  function startWatchdog() {
    stopWatchdog();
    state.watchdogTimer = setInterval(function () {
      if (!state.running) return;
      var silentMs = Date.now() - state.lastResultAt;
      if (state.resultsCount === 0 && silentMs > 6000) {
        logEvent('info', 'Aucun résultat MediaPipe après 6 s : le modèle ne démarre pas (CDN bloqué ?). Arrêtez puis redémarrez la surveillance.');
        state.lastResultAt = Date.now(); // éviter de répéter toutes les 2 s
      } else if (state.resultsCount > 0 && silentMs > 8000) {
        logEvent('info', 'Détection bloquée (plus aucun résultat) : redémarrage automatique de la surveillance.');
        restartSurveillance();
      }
    }, 2000);
  }
  function stopWatchdog() {
    if (state.watchdogTimer) { clearInterval(state.watchdogTimer); state.watchdogTimer = null; }
  }
  async function restartSurveillance() {
    var wasRunning = state.running;
    stop();
    if (!wasRunning) return;
    state.faceMesh = null; // recrée une instance propre
    await new Promise(function (r) { setTimeout(r, 400); });
    start();
  }

  function onResults(results) {
    state.resultsCount += 1;
    state.lastResultAt = Date.now();
    if (!state.firstResultLogged) {
      state.firstResultLogged = true;
      logEvent('info', 'Détection du visage active : EAR et regard sont mesurés en continu.');
    }
    var now = performance.now();
    var dt = Math.min(0.25, Math.max(0.001, (now - state.lastTime) / 1000));
    state.lastTime = now;
    state.fps = state.fps * 0.9 + (1 / dt) * 0.1;

    var landmarks = results.multiFaceLandmarks && results.multiFaceLandmarks[0] ? results.multiFaceLandmarks[0] : null;
    state.facePresent = !!landmarks;

    var rawEar = landmarks ? EAR.computeEAR(landmarks) : null;
    var ear = landmarks ? state.earFilter.push(rawEar) : null;
    state.lastEar = ear;
    if (ear !== null) {
      state.earHistory.push(ear);
      if (state.earHistory.length > 180) state.earHistory.shift();
    }

    var pose = landmarks ? Gaze.estimateHeadPose(landmarks) : null;
    state.lastPose = pose;
    var away = pose ? Gaze.isLookingAway(pose, state.yawMax, state.pitchMax) : false;
    var sleeping = ear !== null && ear < state.earThreshold;
    var phone = els.chkPhoneManual.checked || (state.phoneAuto && state.phoneAutoDetected);

    // Calibration en cours : collecter les échantillons EAR yeux ouverts.
    if (state.calibrating) {
      if (ear !== null) state.calibSamples.push(ear);
      if (Date.now() >= state.calibEndsAt) {
        state.calibrating = false;
        els.calibBanner.classList.add('hidden');
        var thr = EAR.calibrateThreshold(state.calibSamples, state.earThreshold);
        state.earThreshold = thr;
        els.setEar.value = thr.toFixed(2);
        els.earThresholdLabel.textContent = fmt(thr, 2);
        logEvent('info', 'Calibration terminée : seuil EAR personnel = ' + fmt(thr, 2) + '.');
      }
    }

    var fired = state.counters.update({ sleeping: sleeping, away: away, phone: phone }, dt);
    if (fired.sleep) state.alerter.alert('sleep');
    if (fired.away) state.alerter.alert('away');
    if (fired.phone) state.alerter.alert('phone');

    if (landmarks) {
      state.trackedSeconds += dt;
      if (!sleeping && !away && !phone) state.focusSeconds += dt;
    }

    drawOverlay(landmarks, sleeping, away, phone);
    drawEarChart();
    refreshHUD(ear, pose, sleeping, away, phone);
  }

  /* ---------------- HUD canvas sur la vidéo ---------------- */
  function clearOverlay() {
    var c = els.overlay.getContext('2d');
    c.clearRect(0, 0, els.overlay.width, els.overlay.height);
  }
  function drawOverlay(landmarks, sleeping, away, phone) {
    var c = els.overlay.getContext('2d');
    var w = els.video.videoWidth || 640, h = els.video.videoHeight || 480;
    if (els.overlay.width !== w || els.overlay.height !== h) { els.overlay.width = w; els.overlay.height = h; }
    c.clearRect(0, 0, w, h);
    if (!landmarks) {
      c.fillStyle = 'rgba(255,176,32,.95)';
      c.font = '700 20px Inter, sans-serif';
      c.fillText('Aucun visage détecté — placez-vous face à la caméra', 16, 32);
      return;
    }
    var color = sleeping ? '#ff4757' : (away || phone) ? '#ffb020' : '#00e5a0';
    // Points des yeux (miroir horizontal via CSS scaleX(-1) sur le canvas aussi)
    els.overlay.style.transform = 'scaleX(-1)';
    [EAR.LEFT_EYE, EAR.RIGHT_EYE].forEach(function (indices) {
      c.strokeStyle = color; c.lineWidth = 2; c.beginPath();
      indices.forEach(function (idx, i) {
        var p = landmarks[idx];
        if (i === 0) c.moveTo(p.x * w, p.y * h); else c.lineTo(p.x * w, p.y * h);
      });
      c.closePath(); c.stroke();
    });
    // Nez
    var nose = landmarks[1];
    c.fillStyle = color;
    c.beginPath(); c.arc(nose.x * w, nose.y * h, 4, 0, Math.PI * 2); c.fill();
    els.overlay.style.transform = '';
  }

  /* ---------------- Graphique EAR ---------------- */
  function drawEarChart() {
    var c = els.earChart.getContext('2d');
    var w = els.earChart.width, h = els.earChart.height;
    c.clearRect(0, 0, w, h);
    c.strokeStyle = 'rgba(143,165,184,.25)'; c.lineWidth = 1;
    [0.1, 0.2, 0.3, 0.4].forEach(function (v) {
      var y = h - (v / 0.45) * h;
      c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
    });
    // Seuil
    var ty = h - (state.earThreshold / 0.45) * h;
    c.strokeStyle = '#ff4757'; c.setLineDash([6, 5]); c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, ty); c.lineTo(w, ty); c.stroke();
    c.setLineDash([]);
    // Courbe
    var hist = state.earHistory;
    if (hist.length > 1) {
      c.strokeStyle = '#00e5a0'; c.lineWidth = 2; c.beginPath();
      hist.forEach(function (v, i) {
        var x = (i / 179) * w;
        var y = h - Math.min(0.45, Math.max(0, v)) / 0.45 * h;
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      });
      c.stroke();
    }
  }

  /* ---------------- Rafraîchissement DOM ---------------- */
  function setGauge(barEl, valEl, counter) {
    var ratio = Math.min(1, counter.value / (counter.threshold * 1.6));
    barEl.style.width = (ratio * 100).toFixed(1) + '%';
    barEl.className = 'gauge-fill' + (counter.value >= counter.threshold ? ' alert' : (counter.ratio() >= 0.6 ? ' warn' : ''));
    valEl.textContent = fmt(counter.value, 1) + ' / ' + fmt(counter.threshold, 1) + ' s';
  }
  function refreshHUD(ear, pose, sleeping, away, phone) {
    els.statFps.textContent = fmt(state.fps, 0);
    els.statEar.textContent = ear === null ? '—' : fmt(ear, 2);
    els.statYaw.textContent = pose ? fmt(pose.yaw, 0) + '°' : '—';
    els.statPitch.textContent = pose ? fmt(pose.pitch, 0) + '°' : '—';
    var label = 'En attente', cls = 'state-ok';
    if (!state.facePresent) { label = 'Aucun visage'; cls = 'state-warn'; }
    else if (sleeping) { label = 'Somnolence'; cls = 'state-alert'; }
    else if (phone) { label = 'Téléphone'; cls = 'state-alert'; }
    else if (away) { label = 'Regard ailleurs'; cls = 'state-warn'; }
    else { label = 'Concentré'; cls = 'state-ok'; }
    els.statState.textContent = label;
    els.statState.className = 'stat-value ' + cls;
    els.statFocus.textContent = state.trackedSeconds > 0
      ? fmt(state.focusSeconds / state.trackedSeconds * 100, 0) + ' %'
      : '—';
    setGauge(els.barSleep, els.valSleep, state.counters.sleep);
    setGauge(els.barAway, els.valAway, state.counters.away);
    setGauge(els.barPhone, els.valPhone, state.counters.phone);
  }

  /* ---------------- Init ---------------- */
  readSettings();
  refreshAlertCounts();
  logEvent('info', 'Assistant prêt. Cliquez sur « Démarrer la surveillance ».');
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
})();
