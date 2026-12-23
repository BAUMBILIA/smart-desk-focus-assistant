/*
 * app.js — Smart Desk Focus Assistant (version navigateur, thème or).
 *
 * Boucle séquentielle : webcam -> MediaPipe Face Mesh -> EAR + yaw/pitch
 * + posture/distance -> compteurs Sleep/Away/Phone-Food/Posture ->
 * alertes progressives (halo -> carillon -> voix) selon le mode choisi.
 *
 * Fonctions intégrées :
 *  - calibration automatique silencieuse (3 s) au démarrage : seuil EAR
 *    personnel + posture neutre (yaw/pitch de référence) ;
 *  - minuteur Pomodoro (15/3, 25/5, 50/10, personnalisé) avec suspension
 *    automatique de la surveillance pendant les pauses ;
 *  - détection téléphone + nourriture dès le démarrage (COCO-SSD) ;
 *  - comptage des clignements + rappels bien-être 20-20-20 ;
 *  - détection de posture : distance à l'écran estimée par la largeur du
 *    visage (trop près = compteur Posture) ;
 *  - anneau de concentration autour du logo + mode Mini-HUD ;
 *  - score de session + bilan quotidien sauvegardé en localStorage.
 * Tout tourne localement : aucune image ne quitte l'appareil.
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    video: $('video'), overlay: $('overlay'), placeholder: $('videoPlaceholder'),
    videoWrap: $('videoWrap'), btnToggle: $('btnToggle'),
    btnActivate: $('btnActivate'), btnDemo: $('btnDemo'),
    btnMirror: $('btnMirror'), btnCapture: $('btnCapture'),
    camStatus: $('camStatus'), camStatusText: $('camStatusText'),
    alertBanner: $('alertBanner'), calibBanner: $('calibBanner'), pauseBanner: $('pauseBanner'),
    statFps: $('statFps'), statEar: $('statEar'), statYaw: $('statYaw'), statPitch: $('statPitch'),
    statState: $('statState'), statFocus: $('statFocus'), statBlink: $('statBlink'), statDist: $('statDist'),
    statFace: $('statFace'), statSessionTime: $('statSessionTime'),
    statStateDot: $('statStateDot'), statDeskState: $('statDeskState'),
    statYawNeutral: $('statYawNeutral'), statPitchNeutral: $('statPitchNeutral'),
    statDist2: $('statDist2'), statEarCalib: $('statEarCalib'),
    statAlertsTab: $('statAlertsTab'), statAlerts2: $('statAlerts2'),
    statAlerts: $('statAlerts'), statAlertSleep: $('statAlertSleep'),
    statAlertAway: $('statAlertAway'), statAlertPhone: $('statAlertPhone'), statAlertPosture: $('statAlertPosture'),
    statScore: $('statScore'), statFocusTime: $('statFocusTime'),
    statTopDistraction: $('statTopDistraction'), statBestHour: $('statBestHour'),
    valSleep: $('valSleep'), valAway: $('valAway'), valPhone: $('valPhone'), valPosture: $('valPosture'),
    barSleep: $('barSleep'), barAway: $('barAway'), barPhone: $('barPhone'), barPosture: $('barPosture'),
    thrSleep: $('thrSleep'), thrAway: $('thrAway'), thrPhone: $('thrPhone'), thrPosture: $('thrPosture'),
    earThresholdLabel: $('earThresholdLabel'),
    gaugeStateSleep: $('gaugeStateSleep'), gaugeStateAway: $('gaugeStateAway'),
    gaugeStatePhone: $('gaugeStatePhone'), gaugeStatePosture: $('gaugeStatePosture'),
    gaugePctSleep: $('gaugePctSleep'), gaugePctAway: $('gaugePctAway'),
    gaugePctPhone: $('gaugePctPhone'), gaugePctPosture: $('gaugePctPosture'),
    setEar: $('setEar'), setSleep: $('setSleep'), setAway: $('setAway'), setPhone: $('setPhone'),
    setYaw: $('setYaw'), setPitch: $('setPitch'), setVolume: $('setVolume'), volumeLabel: $('volumeLabel'),
    chkPhoneAuto: $('chkPhoneAuto'), chkPhoneManual: $('chkPhoneManual'), chkFoodManual: $('chkFoodManual'),
    chkWellness: $('chkWellness'), chkAutoCalib: $('chkAutoCalib'), chkPomoSuspend: $('chkPomoSuspend'),
    phoneEngineHint: $('phoneEngineHint'), audioState: $('audioState'),
    btnCalibrate: $('btnCalibrate'), btnTestVoice: $('btnTestVoice'),
    btnExportCsv: $('btnExportCsv'), btnReset: $('btnReset'),
    btnResetCounters: $('btnResetCounters'),
    eventLog: $('eventLog'), eventLogHistory: $('eventLogHistory'), earChart: $('earChart'),
    pomoRing: $('pomoRing'), pomoTime: $('pomoTime'), pomoPhaseLabel: $('pomoPhaseLabel'),
    pomoSubLabel: $('pomoSubLabel'), pomoCycles: $('pomoCycles'),
    pomoWork: $('pomoWork'), pomoBreak: $('pomoBreak'),
    btnPomoStart: $('btnPomoStart'), btnPomoPause: $('btnPomoPause'),
    btnPomoReset: $('btnPomoReset'), btnPomoSkip: $('btnPomoSkip'),
    pythonCode: $('pythonCode'), historyList: $('historyList'), btnClearHistory: $('btnClearHistory')
  };

  var POMO_C = 194.8;   // 2*pi*31
  var layers = { mesh: true, eyes: true, pose: true, objects: true, hud: true };
  var mirrorOn = true;

  var state = {
    running: false, faceMesh: null, rafId: null, lastTime: 0, fps: 0,
    earFilter: new EAR.Filter(5), earThreshold: 0.26,
    yawMax: 24, pitchMax: 19, yawNeutral: 0, pitchNeutral: 0,
    counters: new DistractionCounters({ sleepThreshold: 2, awayThreshold: 3.5, phoneThreshold: 2.5 }),
    postureCounter: new Counter(5),
    alerter: new Alerter({ mode: 'voix', volume: 0.85 }),
    phoneDetector: new PhoneDetector({ everyNFrames: 4, confidence: 0.35 }),
    phoneAuto: true, phoneAutoDetected: false, phoneKind: null, phoneLabel: null, phoneNameFr: null,
    // Suivi continu du même visage : la voix ne parle que si le visage
    // reste détecté sans interruption pendant FACE_HOLD_SECONDS.
    faceSince: 0, faceGoneAt: 0, faceHoldSeconds: 0,
    calibrating: false, calibSamples: [], calibYaw: [], calibPitch: [], calibEndsAt: 0,
    events: [], alertCounts: { sleep: 0, away: 0, phone: 0, food: 0, drink: 0, screen: 0, object: 0, posture: 0 },
    distractionSeconds: { sleep: 0, away: 0, phone: 0, posture: 0 },
    focusSeconds: 0, trackedSeconds: 0, bannerTimer: null,
    earHistory: [], yawHistory: [], lastEar: null, lastPose: null, facePresent: false,
    sending: false, resultsCount: 0, lastResultAt: 0, watchdogTimer: null, firstResultLogged: false,
    // Bien-être 20-20-20
    eyesClosed: false, blinkCount: 0, blinkWindowStart: Date.now(), blinksPerMin: 0,
    lastWellnessAt: 0, sessionStart: Date.now(),
    // Pomodoro
    pomo: { phase: 'idle', workMin: 25, breakMin: 5, remaining: 25 * 60, running: false, timer: null, cycles: 0 },
    suspended: false,
    // Score / historique
    hourFocus: {}, historySavedFor: null
  };

  function fmt(n, digits) {
    return n.toFixed(digits === undefined ? 2 : digits).replace('.', ',');
  }
  function clockTime() {
    return new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function mmss(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* ---------------- Journal ---------------- */
  function logEvent(kind, message) {
    var entry = { time: new Date().toISOString(), clock: clockTime(), kind: kind, message: message };
    state.events.push(entry);
    [els.eventLog, els.eventLogHistory].forEach(function (list) {
      if (!list) return;
      var li = document.createElement('li');
      var t = document.createElement('span'); t.className = 'time'; t.textContent = entry.clock;
      var k = document.createElement('span'); k.className = 'kind kind-' + kind; k.textContent = kind.toUpperCase();
      var m = document.createElement('span'); m.textContent = message;
      li.appendChild(t); li.appendChild(k); li.appendChild(m);
      list.insertBefore(li, list.firstChild);
      while (list.children.length > 60) list.removeChild(list.lastChild);
    });
    return entry;
  }
  function showBanner(text) {
    els.alertBanner.textContent = text;
    els.alertBanner.classList.remove('hidden');
    if (state.bannerTimer) clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(function () { els.alertBanner.classList.add('hidden'); }, 4500);
  }
  function refreshAlertCounts() {
    var c = state.alertCounts;
    var total = c.sleep + c.away + c.phone + c.food + (c.drink || 0) + (c.screen || 0) + (c.object || 0) + c.posture;
    els.statAlerts.textContent = String(total);
    if (els.statAlertsTab) els.statAlertsTab.textContent = String(total);
    if (els.statAlerts2) els.statAlerts2.textContent = String(total);
    els.statAlertSleep.textContent = String(c.sleep);
    els.statAlertAway.textContent = String(c.away);
    els.statAlertPhone.textContent = String(c.phone + c.food + (c.drink || 0) + (c.screen || 0) + (c.object || 0));
    els.statAlertPosture.textContent = String(c.posture);
  }

  state.alerter.onAlert = function (kind, text, level) {
    state.alertCounts[kind] = (state.alertCounts[kind] || 0) + 1;
    showBanner(text);
    logEvent(kind, text);
    refreshAlertCounts();
  };

  /* ---------------- Halos progressifs ---------------- */
  function setHalo(level) {
    els.videoWrap.classList.remove('halo-0', 'halo-1', 'halo-2', 'halo-3');
    els.videoWrap.classList.add('halo-' + Math.min(3, Math.max(0, level)));
  }
  function updateHalo(sleeping, away, phonePresent, postureTooClose) {
    var c = state.counters;
    var maxRatio = 0;
    if (sleeping) maxRatio = Math.max(maxRatio, c.sleep.ratio());
    if (away) maxRatio = Math.max(maxRatio, c.away.ratio());
    if (phonePresent) maxRatio = Math.max(maxRatio, c.phone.ratio());
    if (postureTooClose) maxRatio = Math.max(maxRatio, state.postureCounter.ratio());
    var level = 0;
    if (maxRatio >= 1) level = 3;
    else if (maxRatio >= 0.6) level = 2;
    else if (maxRatio > 0.05) level = 1;
    setHalo(level);
    return level;
  }

  /* ---------------- Réglages ---------------- */
  function readSettings() {
    state.earThreshold = Math.min(0.40, Math.max(0.10, parseFloat(els.setEar.value) || 0.26));
    els.earThresholdLabel.textContent = fmt(state.earThreshold, 2);
    if (els.statEarCalib) els.statEarCalib.textContent = fmt(state.earThreshold, 2);
    state.yawMax = parseFloat(els.setYaw.value) || 24;
    state.pitchMax = parseFloat(els.setPitch.value) || 19;
    state.counters.sleep.setThreshold(parseFloat(els.setSleep.value) || 2);
    state.counters.away.setThreshold(parseFloat(els.setAway.value) || 3.5);
    state.counters.phone.setThreshold(parseFloat(els.setPhone.value) || 2.5);
    if (els.setVolume) {
      var vol = Math.min(100, Math.max(0, parseInt(els.setVolume.value, 10) || 0));
      state.alerter.setVolume(vol / 100);
      if (els.volumeLabel) els.volumeLabel.textContent = vol + '%';
      if (els.audioState) els.audioState.textContent = vol === 0 ? 'Audio coupé' : 'Audio actif';
    }
    positionThresholds();
  }
  function positionThresholds() {
    var left = (100 / 1.6) + '%';
    [els.thrSleep, els.thrAway, els.thrPhone, els.thrPosture].forEach(function (el) { el.style.left = left; });
  }
  [els.setEar, els.setSleep, els.setAway, els.setPhone, els.setYaw, els.setPitch].forEach(function (el) {
    el.addEventListener('change', readSettings);
  });
  if (els.setVolume) els.setVolume.addEventListener('input', readSettings);
  document.querySelectorAll('input[name="alertMode"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) {
        state.alerter.setMode(radio.value);
        logEvent('info', 'Mode d\u2019alerte : ' + radio.value + '.');
        if (radio.value === 'voix') {
          state.alerter.unlock();
          state.alerter.speak('Mode voix activé. Je vous préviendrai à voix haute si une distraction persiste.');
        }
      }
    });
  });
  els.chkPhoneManual.addEventListener('change', function () {
    logEvent('info', els.chkPhoneManual.checked ? 'Objet distrayant pris en main (manuel).' : 'Objet distrayant reposé (manuel).');
  });
  els.chkFoodManual.addEventListener('change', function () {
    logEvent('info', els.chkFoodManual.checked ? 'Nourriture en main (manuel).' : 'Nourriture reposée (manuel).');
  });
  els.chkPhoneAuto.addEventListener('change', function () {
    state.phoneAuto = els.chkPhoneAuto.checked;
    if (state.phoneAuto) {
      state.phoneDetector.ensureModel().catch(function () { /* repli manuel */ });
    } else {
      state.phoneAutoDetected = false;
      state.phoneDetector.reset();
      els.phoneEngineHint.textContent = 'Moteur objets distrayants : automatique désactivé. Les bascules manuelles fonctionnent toujours.';
    }
  });
  state.phoneDetector.onStatus = function (status, detail) {
    if (detail) els.phoneEngineHint.textContent = 'Moteur objets distrayants : ' + detail;
  };

  /* ---------------- Calibration automatique silencieuse (3 s) ---------------- */
  function startCalibration(reason) {
    state.calibrating = true;
    state.calibSamples = [];
    state.calibYaw = [];
    state.calibPitch = [];
    state.calibEndsAt = Date.now() + 3000;
    els.calibBanner.classList.remove('hidden');
    if (reason) logEvent('info', reason);
  }
  els.btnCalibrate.addEventListener('click', function () {
    if (!state.running) { logEvent('info', 'Démarrez la surveillance avant de recalibrer.'); return; }
    startCalibration('Recalibrage (3 s) : regardez l\u2019écran, yeux ouverts, posture naturelle.');
  });
  els.btnTestVoice.addEventListener('click', function () {
    var prevMode = state.alerter.mode;
    if (prevMode !== 'voix') state.alerter.setMode('voix');
    var ok = state.alerter.speak('Test vocal. Si vous entendez cette phrase, la voix fonctionne. Déposez votre téléphone, il peut attendre la pause.');
    if (prevMode !== 'voix') state.alerter.setMode(prevMode);
    logEvent('info', ok ? 'Test vocal envoyé : la phrase doit sortir par les haut-parleurs (mode actuel : ' + prevMode + ').'
      : 'Test vocal impossible : synthèse vocale indisponible dans ce navigateur.');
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
    state.postureCounter.reset();
    state.earFilter.reset();
    state.earHistory = [];
    state.yawHistory = [];
    state.events = [];
    state.alertCounts = { sleep: 0, away: 0, phone: 0, food: 0, drink: 0, screen: 0, object: 0, posture: 0 };
    state.distractionSeconds = { sleep: 0, away: 0, phone: 0, posture: 0 };
    state.focusSeconds = 0; state.trackedSeconds = 0;
    state.blinkCount = 0; state.blinkWindowStart = Date.now();
    state.hourFocus = {};
    els.eventLog.innerHTML = '';
    if (els.eventLogHistory) els.eventLogHistory.innerHTML = '';
    refreshAlertCounts();
    logEvent('info', 'Session réinitialisée.');
  });
  if (els.btnResetCounters) els.btnResetCounters.addEventListener('click', function () {
    state.counters.reset();
    state.postureCounter.reset();
    logEvent('info', 'Compteurs de seuils réinitialisés.');
  });

  /* ---------------- Navigation onglets + sous-onglets ---------------- */
  document.querySelectorAll('.nav-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('.nav-tab').forEach(function (t) { t.classList.remove('is-active'); });
      tab.classList.add('is-active');
      ['monitor', 'code', 'history'].forEach(function (p) {
        var el = document.getElementById('page-' + p);
        if (el) el.classList.toggle('hidden', p !== tab.getAttribute('data-page'));
      });
      if (tab.getAttribute('data-page') === 'history') renderHistory();
      if (tab.getAttribute('data-page') === 'code') loadPythonCode();
    });
  });
  document.querySelectorAll('.subtab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('.subtab').forEach(function (t) { t.classList.remove('is-active'); });
      tab.classList.add('is-active');
      ['settings', 'orientation', 'alerts'].forEach(function (p) {
        var el = document.getElementById('subtab-' + p);
        if (el) el.classList.toggle('hidden', p !== tab.getAttribute('data-subtab'));
      });
    });
  });
  if (els.btnClearHistory) els.btnClearHistory.addEventListener('click', function () {
    try {
      var idx = JSON.parse(localStorage.getItem('smartdesk-history-index') || '[]');
      idx.forEach(function (d) { localStorage.removeItem('smartdesk-history-' + d); });
      localStorage.removeItem('smartdesk-history-index');
    } catch (e) { /* ignore */ }
    renderHistory();
    logEvent('info', 'Historique local effacé.');
  });
  function renderHistory() {
    if (!els.historyList) return;
    var idx = [];
    try { idx = JSON.parse(localStorage.getItem('smartdesk-history-index') || '[]'); } catch (e) { idx = []; }
    if (!idx.length) {
      els.historyList.innerHTML = '<p class="hint">Aucune session enregistrée pour le moment. Démarrez la surveillance quelques minutes, puis revenez ici.</p>';
      return;
    }
    els.historyList.innerHTML = '';
    idx.slice().reverse().forEach(function (date) {
      var s = null;
      try { s = JSON.parse(localStorage.getItem('smartdesk-history-' + date) || 'null'); } catch (e) { s = null; }
      if (!s) return;
      var card = document.createElement('div');
      card.className = 'history-card';
      var a = s.alerts || {};
      var totalAlerts = (a.sleep || 0) + (a.away || 0) + (a.phone || 0) + (a.food || 0) + (a.drink || 0) + (a.screen || 0) + (a.object || 0) + (a.posture || 0);
      card.innerHTML = '<h3>' + date + ' — Score ' + (s.score === null || s.score === undefined ? '—' : s.score + ' / 100') + '</h3>' +
        '<p class="hint">Temps concentré : ' + mmss(s.focusSeconds || 0) + ' · Alertes : ' + totalAlerts +
        ' · Distraction principale : ' + (s.topDistraction || '—') +
        ' · Heure la plus productive : ' + (s.bestHour || '—') + '</p>';
      els.historyList.appendChild(card);
    });
  }
  var pythonCodeLoaded = false;
  function loadPythonCode() {
    if (pythonCodeLoaded || !els.pythonCode) return;
    pythonCodeLoaded = true;
    fetch('./smart_desk_assistant/assistant.py').then(function (r) { return r.text(); }).then(function (txt) {
      els.pythonCode.textContent = txt.slice(0, 14000);
    }).catch(function () {
      els.pythonCode.textContent = 'Code Python disponible dans le dépôt GitHub : smart_desk_assistant/assistant.py (assistant.py, config.py, phone_detector.py, alerts.py, gaze.py, ear.py, counters.py, ui.py).';
    });
  }

  /* ---------------- Calques vidéo, miroir, capture, démo ---------------- */
  document.querySelectorAll('.layer-chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      var key = chip.getAttribute('data-layer');
      layers[key] = !layers[key];
      chip.classList.toggle('is-on', layers[key]);
      chip.setAttribute('aria-pressed', String(layers[key]));
      logEvent('info', 'Calque ' + chip.textContent + ' : ' + (layers[key] ? 'activé' : 'masqué') + '.');
    });
  });
  if (els.btnMirror) els.btnMirror.addEventListener('click', function () {
    mirrorOn = !mirrorOn;
    els.videoWrap.classList.toggle('no-mirror', !mirrorOn);
    els.btnMirror.setAttribute('aria-pressed', String(mirrorOn));
    logEvent('info', 'Miroir vidéo : ' + (mirrorOn ? 'activé' : 'désactivé') + '.');
  });
  if (els.btnCapture) els.btnCapture.addEventListener('click', function () {
    if (!state.running || !els.video.videoWidth) { logEvent('info', 'Capture impossible : démarrez d\u2019abord la caméra.'); return; }
    try {
      var c = document.createElement('canvas');
      c.width = els.video.videoWidth; c.height = els.video.videoHeight;
      c.getContext('2d').drawImage(els.video, 0, 0);
      var a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = 'deskfocus-capture.png';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      logEvent('info', 'Capture vidéo téléchargée (image locale uniquement).');
    } catch (e) { logEvent('info', 'Capture impossible dans ce navigateur.'); }
  });
  if (els.btnActivate) els.btnActivate.addEventListener('click', function () {
    state.alerter.unlock();
    if (!state.running) start();
  });
  if (els.btnDemo) els.btnDemo.addEventListener('click', function () {
    state.alerter.unlock();
    runDemo();
  });
  var demoTimer = null;
  function runDemo() {
    if (demoTimer) { clearInterval(demoTimer); demoTimer = null; }
    logEvent('info', 'Démonstration : simulation d\u2019un visage concentré, puis d\u2019un téléphone en main.');
    state.alerter.speak('Démonstration. Voici un visage concentré.');
    var stepN = 0;
    demoTimer = setInterval(function () {
      stepN += 1;
      if (stepN === 3) {
        state.alerter.speak('Déposez votre téléphone, il peut attendre la pause.');
        showBanner('Déposez votre téléphone, il peut attendre la pause.');
        logEvent('phone', 'Déposez votre téléphone, il peut attendre la pause.');
      } else if (stepN === 6) {
        state.alerter.speak('Posez ce livre, il peut attendre la pause.');
        showBanner('Posez ce livre, il peut attendre la pause.');
        logEvent('object', 'Posez ce livre, il peut attendre la pause.');
      } else if (stepN >= 8) {
        clearInterval(demoTimer); demoTimer = null;
        logEvent('info', 'Démonstration terminée. Activez la caméra pour la vraie détection.');
      }
    }, 2500);
  }

  /* ---------------- Pomodoro ---------------- */
  function pomoSetPhaseLabel() {
    var p = state.pomo;
    var label = 'Session de focus', sub = 'Cycle en cours', dotCls = 'state-dot state-warn';
    if (p.phase === 'idle') { label = 'Prêt'; sub = 'Choisissez une durée puis Démarrer le cycle'; }
    else if (p.phase === 'work') { label = 'Session de focus'; sub = 'Cycle en cours — surveillance active'; dotCls = 'state-dot state-ok'; }
    else if (p.phase === 'break') { label = 'Pause'; sub = 'Surveillance en veille, reposez vos yeux'; dotCls = 'state-dot state-warn'; }
    else { label = 'En pause'; sub = 'Minuteur en pause'; }
    els.pomoPhaseLabel.innerHTML = '<span class="' + dotCls + '"></span> ' + label;
    if (els.pomoSubLabel) els.pomoSubLabel.textContent = sub;
    if (els.pomoCycles) els.pomoCycles.textContent = p.cycles + (p.cycles > 1 ? ' cycles' : ' cycle');
  }
  function pomoRender() {
    var p = state.pomo;
    var total = p.phase === 'break' ? p.breakMin * 60 : p.workMin * 60;
    var frac = total > 0 ? Math.max(0, Math.min(1, p.remaining / total)) : 0;
    els.pomoRing.style.strokeDashoffset = String(POMO_C * (1 - frac));
    els.pomoTime.textContent = mmss(p.remaining);
    pomoSetPhaseLabel();
  }
  function pomoTick() {
    var p = state.pomo;
    if (!p.running) return;
    p.remaining -= 1;
    if (p.remaining <= 0) {
      if (p.phase === 'work') {
        p.phase = 'break';
        p.remaining = p.breakMin * 60;
        setSuspended(els.chkPomoSuspend ? els.chkPomoSuspend.checked : true);
        state.alerter.notify('wellness', 2, 'Pause Pomodoro. Reposez vos yeux et hydratez-vous.');
        logEvent('wellness', 'Pause Pomodoro : surveillance suspendue pendant ' + p.breakMin + ' min.');
        showBanner('Pause Pomodoro — surveillance en veille.');
      } else {
        p.phase = 'work';
        p.cycles += 1;
        p.remaining = p.workMin * 60;
        setSuspended(false);
        logEvent('info', 'Reprise du travail (cycle ' + (p.cycles + 1) + ') : surveillance réactivée.');
      }
    }
    pomoRender();
  }
  function pomoStartTimer() {
    if (state.pomo.timer) clearInterval(state.pomo.timer);
    state.pomo.timer = setInterval(pomoTick, 1000);
  }
  function setSuspended(s) {
    state.suspended = s;
    els.videoWrap.classList.toggle('suspended', s);
    els.pauseBanner.classList.toggle('hidden', !s);
    if (s) setHalo(0);
  }
  document.querySelectorAll('.pomo-preset').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.pomo-preset').forEach(function (b) { b.classList.remove('is-active'); });
      btn.classList.add('is-active');
      els.pomoWork.value = btn.getAttribute('data-work');
      els.pomoBreak.value = btn.getAttribute('data-break');
      pomoReset();
    });
  });
  [els.pomoWork, els.pomoBreak].forEach(function (el) {
    el.addEventListener('change', function () {
      document.querySelectorAll('.pomo-preset').forEach(function (b) { b.classList.remove('is-active'); });
      pomoReset();
    });
  });
  function pomoReadDurations() {
    state.pomo.workMin = Math.min(180, Math.max(1, parseInt(els.pomoWork.value, 10) || 25));
    state.pomo.breakMin = Math.min(60, Math.max(1, parseInt(els.pomoBreak.value, 10) || 5));
  }
  function pomoReset() {
    var p = state.pomo;
    p.running = false;
    if (p.timer) { clearInterval(p.timer); p.timer = null; }
    pomoReadDurations();
    p.phase = 'idle';
    p.remaining = p.workMin * 60;
    p.cycles = 0;
    setSuspended(false);
    els.btnPomoStart.textContent = 'Démarrer le cycle';
    if (els.btnPomoPause) els.btnPomoPause.classList.remove('is-active');
    pomoRender();
  }
  els.btnPomoStart.addEventListener('click', function () {
    var p = state.pomo;
    if (p.phase === 'idle') {
      pomoReadDurations();
      p.phase = 'work';
      p.remaining = p.workMin * 60;
    }
    p.running = true;
    pomoStartTimer();
    els.btnPomoStart.textContent = 'En cours…';
    if (els.btnPomoPause) els.btnPomoPause.classList.add('is-active');
    logEvent('info', 'Pomodoro démarré : ' + p.workMin + ' min de travail / ' + p.breakMin + ' min de pause.');
    pomoRender();
  });
  els.btnPomoPause.addEventListener('click', function () {
    var p = state.pomo;
    p.running = !p.running;
    els.btnPomoPause.classList.toggle('is-active', p.running);
    els.btnPomoPause.textContent = p.running ? '❚❚' : '▶';
    if (p.running && !p.timer) pomoStartTimer();
    if (!p.running && p.timer) { clearInterval(p.timer); p.timer = null; }
    pomoRender();
  });
  if (els.btnPomoSkip) els.btnPomoSkip.addEventListener('click', function () {
    var p = state.pomo;
    if (p.phase === 'idle') { pomoReadDurations(); p.phase = 'work'; }
    if (p.phase === 'work') {
      p.phase = 'break'; p.remaining = p.breakMin * 60;
      setSuspended(els.chkPomoSuspend ? els.chkPomoSuspend.checked : true);
      logEvent('wellness', 'Phase suivante : pause Pomodoro.');
    } else {
      p.phase = 'work'; p.cycles += 1; p.remaining = p.workMin * 60;
      setSuspended(false);
      logEvent('info', 'Phase suivante : session de focus.');
    }
    if (!p.running) { p.running = true; pomoStartTimer(); }
    pomoRender();
  });
  els.btnPomoReset.addEventListener('click', function () {
    pomoReset();
    els.btnPomoPause.textContent = '❚❚';
    logEvent('info', 'Minuteur Pomodoro réinitialisé.');
  });

  /* ---------------- Score de session + bilan quotidien ---------------- */
  function computeScore() {
    if (state.trackedSeconds < 5) return null;
    var focusPct = state.focusSeconds / state.trackedSeconds;
    var alerts = state.alertCounts.sleep + state.alertCounts.away +
                 state.alertCounts.phone + state.alertCounts.food + (state.alertCounts.drink || 0) +
                 (state.alertCounts.screen || 0) + (state.alertCounts.object || 0) + state.alertCounts.posture;
    var penalty = Math.min(30, alerts * 3);
    return Math.max(0, Math.round(focusPct * 100 - penalty));
  }
  function topDistraction() {
    var labels = { sleep: 'Somnolence', away: 'Regard ailleurs', phone: 'Téléphone / nourriture', posture: 'Posture' };
    var best = null, bestVal = 0;
    Object.keys(state.distractionSeconds).forEach(function (k) {
      if (state.distractionSeconds[k] > bestVal) { bestVal = state.distractionSeconds[k]; best = k; }
    });
    return best ? labels[best] : '—';
  }
  function bestHour() {
    var best = null, bestVal = 0;
    Object.keys(state.hourFocus).forEach(function (h) {
      if (state.hourFocus[h] > bestVal) { bestVal = state.hourFocus[h]; best = h; }
    });
    return best === null ? '—' : (best + ' h');
  }
  function saveDailySummary() {
    try {
      var today = new Date().toISOString().slice(0, 10);
      var key = 'smartdesk-history-' + today;
      var prev = {};
      try { prev = JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { prev = {}; }
      var summary = {
        date: today,
        score: computeScore(),
        focusSeconds: Math.round(state.focusSeconds),
        trackedSeconds: Math.round(state.trackedSeconds),
        alerts: state.alertCounts,
        topDistraction: topDistraction(),
        bestHour: bestHour(),
        updatedAt: new Date().toISOString(),
        previousScore: prev.score || null
      };
      localStorage.setItem(key, JSON.stringify(summary));
      var idx = [];
      try { idx = JSON.parse(localStorage.getItem('smartdesk-history-index') || '[]'); } catch (e) { idx = []; }
      if (idx.indexOf(today) === -1) idx.push(today);
      localStorage.setItem('smartdesk-history-index', JSON.stringify(idx));
    } catch (e) { /* localStorage indisponible : on ignore silencieusement */ }
  }
  function refreshScore() {
    var score = computeScore();
    els.statScore.textContent = score === null ? '—' : score + ' / 100';
    els.statFocusTime.textContent = state.trackedSeconds > 0 ? mmss(state.focusSeconds) : '—';
    els.statTopDistraction.textContent = state.trackedSeconds > 5 ? topDistraction() : '—';
    els.statBestHour.textContent = state.trackedSeconds > 5 ? bestHour() : '—';
  }

  /* ---------------- Caméra & MediaPipe ---------------- */
  function setCameraUI(on, label) {
    els.camStatus.classList.toggle('status-on', on);
    els.camStatusText.textContent = label;
    els.btnToggle.textContent = on ? 'Arrêter la caméra' : 'Activer la caméra';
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
      if (!fm) { logEvent('info', 'MediaPipe Face Mesh non chargé. Vérifiez votre connexion.'); stop(); return; }
      fm.onResults(onResults);
      state.running = true;
      state.lastTime = performance.now();
      state.sending = false;
      state.resultsCount = 0;
      state.lastResultAt = Date.now();
      state.firstResultLogged = false;
      state.sessionStart = Date.now();
      setCameraUI(true, 'Caméra active');
      logEvent('info', 'Surveillance démarrée. Calibration automatique silencieuse (3 s)…');
      state.alerter.unlock();
      state.alerter.notify('info', 3, 'Surveillance active. Bonne concentration. Je vous préviendrai à voix haute en cas de distraction.');
      // Détection téléphone + nourriture : chargement dès le démarrage.
      if (state.phoneAuto) {
        state.phoneDetector.ensureModel().catch(function () { /* repli manuel */ });
      }
      if (!els.chkAutoCalib || els.chkAutoCalib.checked) startCalibration(null);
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
    setHalo(0);
    setCameraUI(false, 'Caméra arrêtée');
    saveDailySummary();
    logEvent('info', 'Surveillance arrêtée. Score de session sauvegardé.');
  }
  els.btnToggle.addEventListener('click', function () {
    // Geste utilisateur indispensable : débloque la synthèse vocale Chrome
    // (sans ce clic, le navigateur garde la voix muette).
    state.alerter.unlock();
    state.running ? stop() : start();
  });

  /* ---------------- Boucle séquentielle + watchdog ---------------- */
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
    } catch (e) { /* image ignorée */ }
    finally { state.sending = false; }
    if (state.phoneAuto && state.phoneDetector.model && !state.suspended) {
      state.phoneDetector.update(els.video).then(function (detected) {
        state.phoneAutoDetected = detected;
        state.phoneKind = state.phoneDetector.kind;
        state.phoneLabel = state.phoneDetector.label || null;
        state.phoneNameFr = state.phoneDetector.nameFr || null;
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
        state.lastResultAt = Date.now();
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
    state.faceMesh = null;
    await new Promise(function (r) { setTimeout(r, 400); });
    start();
  }

  /* ---------------- Posture / distance ---------------- */
  function estimateDistance(landmarks) {
    // Largeur inter-oculaire externe (coins externes 263/33) : plus le visage
    // est large dans l'image, plus l'utilisateur est près de l'écran.
    var lo = landmarks[263], ro = landmarks[33];
    if (!lo || !ro) return null;
    var w = Math.abs(lo.x - ro.x);
    if (w < 1e-6) return null;
    // Calibration empirique : w≈0,28 à ~60 cm. distance ≈ 0,28/w * 60 cm.
    return (0.28 / w) * 60;
  }

  /* ---------------- Traitement des résultats ---------------- */
  function onResults(results) {
    state.resultsCount += 1;
    state.lastResultAt = Date.now();
    if (!state.firstResultLogged) {
      state.firstResultLogged = true;
      logEvent('info', 'Détection du visage active : EAR, regard, posture et téléphone/nourriture sont mesurés en continu.');
    }
    var now = performance.now();
    var dt = Math.min(0.25, Math.max(0.001, (now - state.lastTime) / 1000));
    state.lastTime = now;
    state.fps = state.fps * 0.9 + (1 / dt) * 0.1;

    var landmarks = results.multiFaceLandmarks && results.multiFaceLandmarks[0] ? results.multiFaceLandmarks[0] : null;
    state.facePresent = !!landmarks;

    // --- Suivi continu du même visage (preuve de présence réelle) ---
    // MediaPipe suit un seul visage d'une image à l'autre ; on mesure le
    // temps écoulé depuis sa première détection sans interruption. Les
    // alertes vocales n'exigent le visage « confirmé » que pour éviter de
    // parler à une pièce vide ou à un passage fugace devant la caméra.
    var nowMs = Date.now();
    if (landmarks) {
      if (!state.faceSince) {
        state.faceSince = nowMs;
        logEvent('info', 'Visage détecté : suivi continu en cours…');
      }
      state.faceHoldSeconds = (nowMs - state.faceSince) / 1000;
      state.faceGoneAt = 0;
    } else {
      if (state.faceSince) {
        state.faceGoneAt = nowMs;
        logEvent('info', 'Visage perdu : le suivi continu recommence à zéro.');
      }
      state.faceSince = 0;
      state.faceHoldSeconds = 0;
    }
    var faceConfirmed = state.faceHoldSeconds >= 2;

    var rawEar = landmarks ? EAR.computeEAR(landmarks) : null;
    var ear = landmarks ? state.earFilter.push(rawEar) : null;
    state.lastEar = ear;
    if (ear !== null) {
      state.earHistory.push(ear);
      if (state.earHistory.length > 360) state.earHistory.shift();
    }

    var pose = landmarks ? Gaze.estimateHeadPose(landmarks) : null;
    state.lastPose = pose;
    if (pose) {
      state.yawHistory.push(pose.yaw - state.yawNeutral);
      if (state.yawHistory.length > 360) state.yawHistory.shift();
    }
    var away = pose ? Gaze.isLookingAway(pose, state.yawMax, state.pitchMax, state.yawNeutral, state.pitchNeutral) : false;
    var sleeping = ear !== null && ear < state.earThreshold;

    var distanceCm = landmarks ? estimateDistance(landmarks) : null;
    var tooClose = distanceCm !== null && distanceCm < 45;

    // Téléphone / nourriture : automatique (prioritaire) + repli manuel.
    var autoPhone = state.phoneAuto && state.phoneAutoDetected && state.phoneKind === 'phone';
    var autoFood = state.phoneAuto && state.phoneAutoDetected && state.phoneKind === 'food';
    var phonePresent = autoPhone || els.chkPhoneManual.checked;
    var foodPresent = autoFood || els.chkFoodManual.checked;
    var phoneDistraction = phonePresent || foodPresent;

    // --- Calibration automatique silencieuse (3 s) ---
    if (state.calibrating) {
      if (ear !== null) state.calibSamples.push(ear);
      if (pose) { state.calibYaw.push(pose.yaw); state.calibPitch.push(pose.pitch); }
      if (Date.now() >= state.calibEndsAt) {
        state.calibrating = false;
        els.calibBanner.classList.add('hidden');
        var thr = EAR.calibrateThreshold(state.calibSamples, state.earThreshold);
        state.earThreshold = thr;
        els.setEar.value = thr.toFixed(2);
        els.earThresholdLabel.textContent = fmt(thr, 2);
        if (state.calibYaw.length >= 3) {
          var sortedYaw = state.calibYaw.slice().sort(function (a, b) { return a - b; });
          var sortedPitch = state.calibPitch.slice().sort(function (a, b) { return a - b; });
          state.yawNeutral = sortedYaw[Math.floor(sortedYaw.length / 2)];
          state.pitchNeutral = sortedPitch[Math.floor(sortedPitch.length / 2)];
        }
        logEvent('info', 'Calibration terminée : seuil EAR = ' + fmt(thr, 2) +
          ', posture neutre yaw ' + fmt(state.yawNeutral, 0) + '° / pitch ' + fmt(state.pitchNeutral, 0) + '°.');
      }
    }

    // --- Comptage des clignements + bien-être 20-20-20 ---
    var closedNow = ear !== null && ear < state.earThreshold * 0.85;
    if (state.eyesClosed && !closedNow) {
      state.blinkCount += 1; // réouverture = un clignement complet
    }
    state.eyesClosed = closedNow;
    var elapsedBlink = (Date.now() - state.blinkWindowStart) / 1000;
    if (elapsedBlink >= 30) {
      state.blinksPerMin = Math.round(state.blinkCount / (elapsedBlink / 60));
      state.blinkCount = 0;
      state.blinkWindowStart = Date.now();
      // Yeux qui fatiguent : moins de 12 clignements/min sur 30 s (normal : 15-20)
      if (els.chkWellness.checked && state.blinksPerMin > 0 && state.blinksPerMin < 12 &&
          Date.now() - state.lastWellnessAt > 5 * 60 * 1000 && !state.suspended) {
        state.lastWellnessAt = Date.now();
        state.alerter.notify('wellness', 2);
        logEvent('wellness', 'Vos yeux clignent peu (' + state.blinksPerMin + '/min) : regardez au loin 20 secondes (règle 20-20-20) et hydratez-vous.');
        showBanner('Reposez vos yeux 20 secondes (20-20-20) et buvez un verre d\u2019eau.');
      }
    }

    // --- Compteurs (gelés pendant les pauses Pomodoro) ---
    var fired = { sleep: false, away: false, phone: false };
    var firedPosture = false;
    if (!state.suspended) {
      fired = state.counters.update({ sleeping: sleeping, away: away, phone: phoneDistraction }, dt);
      firedPosture = state.postureCounter.update(tooClose, dt);
      if (landmarks) {
        state.trackedSeconds += dt;
        var hour = new Date().getHours();
        state.hourFocus[hour] = (state.hourFocus[hour] || 0) + dt;
        if (!sleeping && !away && !phoneDistraction && !tooClose) state.focusSeconds += dt;
        if (sleeping) state.distractionSeconds.sleep += dt;
        if (away) state.distractionSeconds.away += dt;
        if (phoneDistraction) state.distractionSeconds.phone += dt;
        if (tooClose) state.distractionSeconds.posture += dt;
      }
    }

    // --- Alertes progressives : niveau 2 à 60 % du seuil, niveau 3 au seuil ---
    var haloLevel = updateHalo(sleeping, away, phoneDistraction, tooClose);
    if (!state.suspended) {
      function maybeLevel2(kind, counter) {
        if (counter.ratio() >= 0.6 && counter.value < counter.threshold) {
          state.alerter.notify(kind, 2);
        }
      }
      if (sleeping) maybeLevel2('sleep', state.counters.sleep);
      if (away) maybeLevel2('away', state.counters.away);
      if (phoneDistraction) maybeLevel2(phonePresent ? 'phone' : 'food', state.counters.phone);
      if (tooClose) maybeLevel2('posture', state.postureCounter);

      // Niveau 3 = voix. Elle ne sort que si le même visage est suivi en
      // continu depuis au moins 2 s : preuve qu'une vraie personne est
      // devant la caméra, et non une image ou un passage fugace.
      if (!faceConfirmed) {
        if (fired.sleep || fired.away || fired.phone || firedPosture) {
          logEvent('info', 'Distraction détectée mais voix retenue : visage suivi depuis moins de 2 s. Restez face à la caméra.');
        }
      } else {
        if (fired.sleep) state.alerter.notify('sleep', 3);
        if (fired.away) state.alerter.notify('away', 3);
        if (fired.phone) {
          var kind = 'object';
          var detail = null, nameFr = null;
          if (autoPhone) { kind = 'phone'; }
          else if (autoFood) { kind = 'food'; detail = state.phoneLabel; nameFr = state.phoneNameFr; }
          else if (state.phoneAutoDetected && state.phoneKind) {
            kind = state.phoneKind; detail = state.phoneLabel; nameFr = state.phoneNameFr;
          } else if (phonePresent) { kind = 'phone'; }
          else if (foodPresent) { kind = 'food'; }
          state.alerter.notify(kind, 3, null, detail, nameFr);
        }
        if (firedPosture) state.alerter.notify('posture', 3);
      }
    }

    drawOverlay(landmarks, sleeping, away, phoneDistraction, tooClose);
    drawEarChart();
    refreshHUD(ear, pose, sleeping, away, phoneDistraction, tooClose, distanceCm, haloLevel);
  }

  /* ---------------- HUD canvas sur la vidéo ---------------- */
  function clearOverlay() {
    var c = els.overlay.getContext('2d');
    c.clearRect(0, 0, els.overlay.width, els.overlay.height);
  }
  function drawOverlay(landmarks, sleeping, away, phonePresent, tooClose) {
    var c = els.overlay.getContext('2d');
    var w = els.video.videoWidth || 640, h = els.video.videoHeight || 480;
    if (els.overlay.width !== w || els.overlay.height !== h) { els.overlay.width = w; els.overlay.height = h; }
    c.clearRect(0, 0, w, h);
    if (!landmarks) {
      if (state.running && !state.suspended && layers.hud) {
        c.fillStyle = 'rgba(224,168,60,.95)';
        c.font = '700 20px Inter, sans-serif';
        c.fillText('Aucun visage détecté — placez-vous face à la caméra', 16, 32);
      }
      return;
    }
    var color = sleeping ? '#e0653a' : (away || phonePresent || tooClose) ? '#e0a83c' : '#e8c07a';
    var mirror = mirrorOn ? -1 : 1;
    function mx(x) { return mirrorOn ? (w - x) : x; }
    if (layers.mesh) {
      c.strokeStyle = color; c.lineWidth = 1; c.beginPath();
      // Maillage léger : contour du visage (points principaux).
      [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 93, 132, 58, 172].forEach(function (idx) {
        var p = landmarks[idx];
        if (!p) return;
        if (idx === 10) c.moveTo(mx(p.x * w), p.y * h); else c.lineTo(mx(p.x * w), p.y * h);
      });
      c.stroke();
    }
    if (layers.eyes) {
      [EAR.LEFT_EYE, EAR.RIGHT_EYE].forEach(function (indices) {
        c.strokeStyle = color; c.lineWidth = 2; c.beginPath();
        indices.forEach(function (idx, i) {
          var p = landmarks[idx];
          if (i === 0) c.moveTo(mx(p.x * w), p.y * h); else c.lineTo(mx(p.x * w), p.y * h);
        });
        c.closePath(); c.stroke();
      });
    }
    if (layers.pose) {
      var nose = landmarks[1];
      c.fillStyle = color;
      c.beginPath(); c.arc(mx(nose.x * w), nose.y * h, 4, 0, Math.PI * 2); c.fill();
      // Axe de tête discret (front -> nez -> menton).
      var fore = landmarks[10], chin = landmarks[152];
      if (fore && chin) {
        c.strokeStyle = 'rgba(232,192,122,.55)'; c.lineWidth = 1.5; c.beginPath();
        c.moveTo(mx(fore.x * w), fore.y * h);
        c.lineTo(mx(nose.x * w), nose.y * h);
        c.lineTo(mx(chin.x * w), chin.y * h);
        c.stroke();
      }
    }

    // Boîtes des objets distrayants détectés automatiquement
    if (layers.objects && state.phoneAuto && state.phoneDetector.predictions && state.phoneDetector.predictions.length) {
      c.strokeStyle = '#e0653a'; c.lineWidth = 3;
      c.fillStyle = '#e0653a'; c.font = '700 16px Inter, sans-serif';
      var namesFr = (typeof OBJECT_NAMES_FR !== 'undefined') ? OBJECT_NAMES_FR : {};
      state.phoneDetector.predictions.forEach(function (p) {
        var b = p.bbox; // [x, y, width, height] en pixels vidéo
        var x = mirrorOn ? (w - (b[0] + b[2])) : b[0];
        c.strokeRect(x, b[1], b[2], b[3]);
        var label = (namesFr[p.class] || p.class).toUpperCase();
        c.fillText(label + ' ' + Math.round(p.score * 100) + ' %', x, Math.max(18, b[1] - 8));
      });
    }
  }

  /* ---------------- Graphique EAR ---------------- */
  function drawEarChart() {
    var c = els.earChart.getContext('2d');
    var w = els.earChart.width, h = els.earChart.height;
    c.clearRect(0, 0, w, h);
    // Échelle : EAR 0..0,45 en bas ; |yaw| ramené sur la même hauteur (0..45°).
    c.strokeStyle = 'rgba(184,163,126,.18)'; c.lineWidth = 1;
    c.fillStyle = 'rgba(154,147,132,.9)'; c.font = '11px JetBrains Mono, monospace';
    [0.1, 0.2, 0.3, 0.4].forEach(function (v) {
      var y = h - 12 - (v / 0.45) * (h - 24);
      c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
      c.fillText(v.toFixed(1), 6, y - 4);
    });
    var ty = h - 12 - (state.earThreshold / 0.45) * (h - 24);
    c.strokeStyle = '#e0653a'; c.setLineDash([6, 5]); c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, ty); c.lineTo(w, ty); c.stroke();
    c.setLineDash([]);
    function plotSeries(values, getVal, color, dashed) {
      if (values.length < 2) return;
      c.strokeStyle = color; c.lineWidth = 2;
      if (dashed) c.setLineDash([5, 4]); else c.setLineDash([]);
      c.beginPath();
      values.forEach(function (entry, i) {
        var x = (i / 359) * w; // fenêtre 60 s à ~6 points/s = 360 points
        var v = getVal(entry);
        var y = h - 12 - Math.min(0.45, Math.max(0, v)) / 0.45 * (h - 24);
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      });
      c.stroke(); c.setLineDash([]);
    }
    plotSeries(state.earHistory, function (v) { return v; }, '#e8c07a', false);
    plotSeries(state.yawHistory, function (v) { return Math.abs(v) / 100; }, '#e0a83c', true);
  }

  /* ---------------- Rafraîchissement DOM ---------------- */
  function setGauge(barEl, valEl, counter) {
    var ratio = Math.min(1, counter.value / (counter.threshold * 1.6));
    barEl.style.width = (ratio * 100).toFixed(1) + '%';
    barEl.className = 'gauge-fill' + (counter.value >= counter.threshold ? ' alert' : (counter.ratio() >= 0.6 ? ' warn' : ''));
    valEl.textContent = fmt(counter.value, 1) + ' / ' + fmt(counter.threshold, 1) + ' s';
  }
  function setGaugeState(stateEl, pctEl, counter) {
    if (!stateEl || !pctEl) return;
    var pct = Math.round(Math.min(1, counter.ratio()) * 100);
    stateEl.textContent = counter.value >= counter.threshold ? 'Alerte' : (counter.ratio() >= 0.6 ? 'Attention' : 'Normal');
    pctEl.textContent = pct + '%';
  }
  function refreshHUD(ear, pose, sleeping, away, phonePresent, tooClose, distanceCm, haloLevel) {
    els.statFps.textContent = fmt(state.fps, 0);
    els.statEar.textContent = ear === null ? '—' : fmt(ear, 2);
    els.statYaw.textContent = pose ? fmt(pose.yaw, 0) + '°' : '—';
    els.statPitch.textContent = pose ? fmt(pose.pitch, 0) + '°' : '—';
    els.statBlink.textContent = state.blinksPerMin > 0 ? String(state.blinksPerMin) : '—';
    els.statDist.textContent = distanceCm === null ? '—' : fmt(distanceCm, 0) + ' cm';
    if (els.statDist2) els.statDist2.textContent = distanceCm === null ? '—' : fmt(distanceCm, 0) + ' cm';
    if (els.statYawNeutral) els.statYawNeutral.textContent = fmt(state.yawNeutral, 0) + '°';
    if (els.statPitchNeutral) els.statPitchNeutral.textContent = fmt(state.pitchNeutral, 0) + '°';
    els.statFace.textContent = state.facePresent
      ? (state.faceHoldSeconds >= 2 ? 'Suivi ✓ ' + fmt(state.faceHoldSeconds, 0) + ' s' : 'Repéré… ' + fmt(state.faceHoldSeconds, 1) + ' s')
      : '—';
    els.statFace.className = 'stat-value ' + (state.faceHoldSeconds >= 2 ? 'state-ok' : 'state-warn');
    if (els.statSessionTime) els.statSessionTime.textContent = mmss(state.trackedSeconds);

    var label = 'En veille', cls = 'state-warn';
    if (state.suspended) { label = 'Pause (veille)'; cls = 'state-warn'; }
    else if (!state.facePresent) { label = 'Aucun visage'; cls = 'state-warn'; }
    else if (sleeping) { label = 'Somnolence'; cls = 'state-alert'; }
    else if (phonePresent) {
      label = state.phoneNameFr ? ('Objet distrayant : ' + state.phoneNameFr) : 'Objet distrayant';
      cls = 'state-alert';
    }
    else if (away) { label = 'Regard ailleurs'; cls = 'state-warn'; }
    else if (tooClose) { label = 'Trop près de l\u2019écran'; cls = 'state-warn'; }
    else { label = 'Concentré'; cls = 'state-ok'; }
    els.statState.textContent = label;
    els.statState.className = 'state-label-big ' + cls;
    if (els.statStateDot) els.statStateDot.className = 'state-dot ' + cls;
    if (els.statDeskState) {
      els.statDeskState.textContent = !state.facePresent ? 'Bureau libre'
        : (sleeping || phonePresent) ? 'Distraction en cours'
        : (away || tooClose) ? 'Attention requise' : 'Bureau libre';
    }
    els.statFocus.textContent = state.trackedSeconds > 0
      ? fmt(state.focusSeconds / state.trackedSeconds * 100, 0) + ' %'
      : '0 %';

    setGauge(els.barSleep, els.valSleep, state.counters.sleep);
    setGauge(els.barAway, els.valAway, state.counters.away);
    setGauge(els.barPhone, els.valPhone, state.counters.phone);
    setGauge(els.barPosture, els.valPosture, state.postureCounter);
    setGaugeState(els.gaugeStateSleep, els.gaugePctSleep, state.counters.sleep);
    setGaugeState(els.gaugeStateAway, els.gaugePctAway, state.counters.away);
    setGaugeState(els.gaugeStatePhone, els.gaugePctPhone, state.counters.phone);
    setGaugeState(els.gaugeStatePosture, els.gaugePctPosture, state.postureCounter);

    refreshScore();
  }

  /* ---------------- Init ---------------- */
  // Filet de sécurité : si un élément attendu est absent du DOM, on le remplace
  // par un élément inerte pour éviter qu'une erreur casse tout le démarrage.
  Object.keys(els).forEach(function (k) {
    if (!els[k]) {
      els[k] = document.createElement('div');
      if ('value' in els[k]) els[k].value = '';
      if ('checked' in els[k]) els[k].checked = false;
    }
  });
  readSettings();
  refreshAlertCounts();
  pomoReset();
  // Mode par défaut : la voix doit pouvoir sortir (choix explicite v4).
  document.querySelectorAll('input[name="alertMode"]').forEach(function (r) {
    if (r.value === 'voix') r.checked = true;
  });
  // Préréglage Pomodoro actif par défaut : 25/5 (maquette v5).
  document.querySelectorAll('.pomo-preset').forEach(function (b) {
    b.classList.toggle('is-active', b.getAttribute('data-work') === '25');
  });
  renderHistory();
  // Sauvegarde périodique du bilan quotidien (toutes les 30 s pendant la session)
  setInterval(function () { if (state.running) saveDailySummary(); }, 30000);
  logEvent('info', 'Assistant prêt. Cliquez sur « Activer la caméra ».');
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
})();
