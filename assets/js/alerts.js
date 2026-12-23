/*
 * alerts.js — Alertes progressives douces en 3 niveaux.
 *
 * Niveau 1 : halo lumineux discret autour du flux vidéo (géré par app.js).
 * Niveau 2 : léger carillon sonore (WebAudio, aucun fichier audio requis).
 * Niveau 3 : alerte vocale (speechSynthesis), seulement si la distraction
 *            persiste jusqu'au seuil et si le mode l'autorise.
 *
 * Modes utilisateur (réglages) :
 *  - "doux"     : halo seul, aucun son (le plus discret) ;
 *  - "carillon" : halo + carillon doux, pas de voix ;
 *  - "voix"     : halo + carillon + voix au niveau 3.
 * Le carillon et la voix ont chacun leur cooldown anti-répétition.
 */
(function (global) {
  'use strict';

  var MESSAGES = {
    sleep: 'Attention, vous semblez somnolent. Redressez-vous et regardez l\u2019écran.',
    away: 'Vous regardez ailleurs. Revenez à votre tâche.',
    phone: 'Posez ce téléphone !',
    food: 'Posez cette nourriture, elle peut attendre la pause.',
    posture: 'Vous êtes trop près de l\u2019écran. Reculez légèrement.',
    wellness: 'Pensez à reposer vos yeux : regardez au loin quelques secondes et buvez un verre d\u2019eau.',
    info: 'Surveillance active.'
  };

  function Alerter(options) {
    options = options || {};
    this.mode = options.mode || 'carillon'; // doux | carillon | voix
    this.voiceCooldownMs = options.voiceCooldownMs || 10000;
    this.chimeCooldownMs = options.chimeCooldownMs || 6000;
    this.lastVoice = {};
    this.lastChime = {};
    this.onAlert = options.onAlert || null;
    this._audioCtx = null;
  }
  Alerter.prototype.setMode = function (mode) {
    this.mode = mode;
    if (mode !== 'voix' && 'speechSynthesis' in global) global.speechSynthesis.cancel();
  };
  Alerter.prototype.setEnabled = function (enabled) {
    // Compatibilité : false = mode doux (aucun son), true = restaure le mode choisi.
    if (!enabled) { this._prevMode = this.mode; this.mode = 'doux'; }
    else if (this._prevMode) { this.mode = this._prevMode; }
  };

  /** Carillon doux : deux notes sinusoïdales enveloppées, très discret. */
  Alerter.prototype.chime = function (kind) {
    var now = Date.now();
    if (now - (this.lastChime[kind] || 0) < this.chimeCooldownMs) return false;
    this.lastChime[kind] = now;
    try {
      var Ctx = global.AudioContext || global.webkitAudioContext;
      if (!Ctx) return false;
      if (!this._audioCtx) this._audioCtx = new Ctx();
      var ctx = this._audioCtx;
      if (ctx.state === 'suspended') ctx.resume();
      var t0 = ctx.currentTime;
      [1318.5, 1760.0].forEach(function (freq, i) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        var start = t0 + i * 0.18;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.08, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.1);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(start); osc.stop(start + 1.2);
      });
      return true;
    } catch (e) {
      return false;
    }
  };

  Alerter.prototype.speak = function (text) {
    if (!('speechSynthesis' in global)) return false;
    try {
      var utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'fr-FR';
      utter.rate = 1.0;
      var voices = global.speechSynthesis.getVoices();
      var fr = voices.filter(function (v) { return v.lang && v.lang.toLowerCase().indexOf('fr') === 0; })[0];
      if (fr) utter.voice = fr;
      global.speechSynthesis.speak(utter);
      return true;
    } catch (e) {
      return false;
    }
  };

  /**
   * Déclenche le retour sonore adapté au niveau et au mode.
   * level 2 -> carillon (si mode != doux), level 3 -> voix (mode voix)
   * ou carillon (mode carillon). Retourne le canal utilisé.
   */
  Alerter.prototype.notify = function (kind, level, message) {
    var text = message || MESSAGES[kind] || kind;
    if (level >= 3) {
      var now = Date.now();
      if (this.mode === 'voix' && now - (this.lastVoice[kind] || 0) >= this.voiceCooldownMs) {
        this.lastVoice[kind] = now;
        if (this.onAlert) this.onAlert(kind, text, level);
        if (this.speak(text)) return 'voix';
        this.chime(kind);
        return 'carillon';
      }
      if (this.mode === 'carillon' && this.chime(kind)) {
        if (this.onAlert) this.onAlert(kind, text, level);
        return 'carillon';
      }
      if (this.onAlert) this.onAlert(kind, text, level);
      return 'visuel';
    }
    if (level === 2 && this.mode !== 'doux') {
      if (this.chime(kind)) return 'carillon';
    }
    return 'visuel';
  };

  /** Compatibilité ancienne API : alerte complète (niveau 3). */
  Alerter.prototype.alert = function (kind, message) {
    this.notify(kind, 3, message);
    return true;
  };
  Alerter.prototype.test = function () {
    if (this.mode === 'doux') return this.chime('info');
    if (this.mode === 'carillon') return this.chime('info');
    return this.speak('Test vocal. Smart Desk Focus Assistant est prêt.');
  };

  global.Alerter = Alerter;
  global.ALERT_MESSAGES = MESSAGES;
})(window);
