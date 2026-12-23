/*
 * alerts.js — Alertes vocales non bloquantes (speechSynthesis).
 *
 * - Jamais bloquant : l'UI continue de tourner pendant que la voix parle.
 * - Cooldown par type d'alerte pour ne pas répéter en boucle.
 * - Interrupteur général + voix française si disponible.
 */
(function (global) {
  'use strict';

  var MESSAGES = {
    sleep: 'Attention, vous semblez somnolent. Redressez-vous et regardez l\u2019écran.',
    away: 'Vous regardez ailleurs. Revenez à votre tâche.',
    phone: 'Posez ce téléphone !',
    info: 'Surveillance active.'
  };

  function Alerter(options) {
    options = options || {};
    this.enabled = options.enabled !== false;
    this.cooldownMs = options.cooldownMs || 8000;
    this.lastSpoken = {}; // kind -> timestamp
    this.onAlert = options.onAlert || null;
  }
  Alerter.prototype.setEnabled = function (enabled) {
    this.enabled = enabled;
    if (!enabled && 'speechSynthesis' in global) global.speechSynthesis.cancel();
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
  /** Déclenche l'alerte si le cooldown est écoulé. Retourne true si elle a été émise. */
  Alerter.prototype.alert = function (kind, message) {
    var now = Date.now();
    var last = this.lastSpoken[kind] || 0;
    if (now - last < this.cooldownMs) return false;
    this.lastSpoken[kind] = now;
    var text = message || MESSAGES[kind] || kind;
    if (this.onAlert) this.onAlert(kind, text);
    if (this.enabled) this.speak(text);
    return true;
  };
  Alerter.prototype.test = function () {
    return this.speak('Test vocal. Smart Desk Focus Assistant est prêt.');
  };

  global.Alerter = Alerter;
  global.ALERT_MESSAGES = MESSAGES;
})(window);
