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
 *  - "carillon" : halo + carillon discret, pas de voix ;
 *  - "voix"     : halo + carillon + voix au niveau 3 (défaut v4).
 * Le carillon et la voix ont chacun leur cooldown anti-répétition.
 *
 * Fiabilité de la voix (correctif v4) :
 *  - déblocage explicite au premier geste utilisateur (clic Démarrer) :
 *    Chrome exige une interaction avant toute synthèse vocale audible ;
 *  - sélection d'une voix française locale quand elle existe ;
 *  - watchdog Chrome (~15 s) : la synthèse longue peut se bloquer en
 *    silence sur Chrome/Windows, on relance speechSynthesis.resume() ;
 *  - messages nommés par objet : le téléphone et chaque nourriture
 *    (pizza, sandwich, pomme…) sont annoncés par leur vrai nom.
 */
(function (global) {
  'use strict';

  var MESSAGES = {
    sleep: 'Attention, vous semblez somnolent. Redressez-vous et regardez l\u2019écran.',
    away: 'Vous regardez ailleurs. Revenez à votre tâche.',
    phone: 'Déposez votre téléphone, il peut attendre la pause.',
    food: 'Déposez cette nourriture, elle peut attendre la pause.',
    drink: 'Posez votre boisson, elle peut attendre la pause.',
    screen: 'Éteignez cet écran secondaire, gardez les yeux sur votre tâche.',
    object: 'Posez cet objet, il peut attendre la pause.',
    posture: 'Vous êtes trop près de l\u2019écran. Reculez légèrement.',
    wellness: 'Pensez à reposer vos yeux : regardez au loin quelques secondes et buvez un verre d\u2019eau.',
    info: 'Surveillance active.'
  };

  // Nom français prononcé pour chaque classe COCO distrayante.
  var FOOD_NAMES_FR = {
    'cell phone': 'téléphone',
    'banana': 'banane', 'apple': 'pomme', 'sandwich': 'sandwich',
    'orange': 'orange', 'broccoli': 'brocoli', 'carrot': 'carotte',
    'hot dog': 'hot-dog', 'pizza': 'pizza', 'donut': 'donut', 'cake': 'gâteau',
    'cup': 'tasse', 'bottle': 'bouteille',
    'tv': 'télévision', 'laptop': 'ordinateur portable',
    'book': 'livre', 'remote': 'télécommande', 'scissors': 'ciseaux',
    'knife': 'couteau', 'fork': 'fourchette', 'spoon': 'cuillère',
    'teddy bear': 'peluche', 'sports ball': 'ballon'
  };
  // Articles définis avant les noms français.
  var FEMININE = { 'pizza': true, 'orange': true, 'banane': true, 'pomme': true,
    'carotte': true, 'tasse': true, 'bouteille': true, 'télévision': true,
    'télécommande': true, 'peluche': true, 'fourchette': true, 'cuillère': true };

  function messageFor(kind, detail, nameFr) {
    var name = nameFr || (detail && FOOD_NAMES_FR[detail] ? FOOD_NAMES_FR[detail] : null);
    if (kind === 'phone') return 'Déposez votre téléphone, il peut attendre la pause.';
    if (kind === 'food' || kind === 'drink' || kind === 'object') {
      if (!name) return MESSAGES[kind] || 'Posez cet objet, il peut attendre la pause.';
      var verb = kind === 'food' ? 'Déposez' : 'Posez';
      return verb + ' ' + (FEMININE[name] ? 'cette ' : 'ce ') + name + ', il peut attendre la pause.';
    }
    if (kind === 'screen') {
      return name
        ? 'Éteignez ' + (FEMININE[name] ? 'cette ' : 'cet ') + name + ', gardez les yeux sur votre tâche.'
        : 'Éteignez cet écran secondaire, gardez les yeux sur votre tâche.';
    }
    return MESSAGES[kind] || kind;
  }

  function Alerter(options) {
    options = options || {};
    this.mode = options.mode || 'voix'; // doux | carillon | voix
    this.volume = options.volume === undefined ? 0.85 : Math.min(1, Math.max(0, options.volume));
    this.voiceCooldownMs = options.voiceCooldownMs || 10000;
    this.chimeCooldownMs = options.chimeCooldownMs || 6000;
    this.lastVoice = {};
    this.lastChime = {};
    this.onAlert = options.onAlert || null;
    this._audioCtx = null;
    this._unlocked = false;
    this._watchdog = null;
    this._frVoice = null;
    this._loadVoices();
    var self = this;
    if ('speechSynthesis' in global && global.speechSynthesis.addEventListener) {
      global.speechSynthesis.addEventListener('voiceschanged', function () { self._loadVoices(); });
    }
  }
  Alerter.prototype._loadVoices = function () {
    if (!('speechSynthesis' in global)) return;
    try {
      var voices = global.speechSynthesis.getVoices() || [];
      this._frVoice = null;
      for (var i = 0; i < voices.length; i++) {
        var lang = (voices[i].lang || '').toLowerCase();
        if (lang.indexOf('fr') === 0 && voices[i].localService !== false) { this._frVoice = voices[i]; break; }
        if (lang.indexOf('fr') === 0 && !this._frVoice) this._frVoice = voices[i];
      }
    } catch (e) { /* voix par défaut du navigateur */ }
  };
  Alerter.prototype._startWatchdog = function () {
    var synth = global.speechSynthesis;
    if (!synth || this._watchdog) return;
    var self = this;
    this._watchdog = setInterval(function () {
      try {
        // Chrome coupe la parole après ~15 s : resume() relance la file.
        if (synth.speaking && !synth.paused) synth.resume();
        if (!synth.speaking && !synth.pending) { clearInterval(self._watchdog); self._watchdog = null; }
      } catch (e) { /* ignore */ }
    }, 5000);
  };
  /**
   * À appeler depuis un geste utilisateur (clic « Démarrer la surveillance »).
   * Chrome refuse toute parole avant la première interaction : on prononce
   * une micro-phrase à volume nul pour débloquer le moteur vocal.
   */
  Alerter.prototype.unlock = function () {
    if (this._unlocked) return true;
    if (!('speechSynthesis' in global)) return false;
    try {
      var utter = new SpeechSynthesisUtterance(' ');
      utter.volume = 0;
      utter.rate = 2;
      global.speechSynthesis.speak(utter);
      this._loadVoices();
      this._unlocked = true;
      this._startWatchdog();
      return true;
    } catch (e) {
      return false;
    }
  };
  Alerter.prototype.setMode = function (mode) {
    this.mode = mode;
    if (mode !== 'voix' && 'speechSynthesis' in global) global.speechSynthesis.cancel();
  };
  Alerter.prototype.setVolume = function (v) {
    this.volume = Math.min(1, Math.max(0, v));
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
      if (!this._unlocked) this.unlock();
      var utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'fr-FR';
      utter.rate = 1.02;
      utter.pitch = 1.0;
      utter.volume = this.volume;
      if (!this._frVoice) this._loadVoices();
      if (this._frVoice) utter.voice = this._frVoice;
      // Annule la file en attente : seule la dernière alerte doit sortir.
      global.speechSynthesis.cancel();
      global.speechSynthesis.speak(utter);
      this._startWatchdog();
      return true;
    } catch (e) {
      return false;
    }
  };

  /**
   * Déclenche le retour sonore adapté au niveau et au mode.
   * level 2 -> carillon (si mode != doux), level 3 -> voix (mode voix)
   * ou carillon (mode carillon). Retourne le canal utilisé.
   * Le 4e argument `detail` nomme l'objet exact (ex. classe COCO
   * « pizza ») et `nameFr` donne son nom français (« livre »…) pour
   * que la voix dise « Déposez cette pizza… » ou « Posez ce livre… ».
   */
  Alerter.prototype.notify = function (kind, level, message, detail, nameFr) {
    var text = message || messageFor(kind, detail, nameFr);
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
    return this.speak('Test vocal réussi. Smart Desk Focus Assistant est prêt à vous écouter.');
  };

  global.Alerter = Alerter;
  global.ALERT_MESSAGES = MESSAGES;
  global.FOOD_NAMES_FR = FOOD_NAMES_FR;
})(window);
