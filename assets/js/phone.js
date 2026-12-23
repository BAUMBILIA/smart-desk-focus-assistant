/*
 * phone.js — Détection du téléphone ET de la nourriture (distractions).
 *
 * Équivalent navigateur de YOLOv8 côté Python (classes COCO) :
 *  - téléphone : « cell phone »
 *  - nourriture : banana, apple, sandwich, orange, broccoli, carrot,
 *                 hot dog, pizza, donut, cake
 * Le modèle COCO-SSD est chargé à la demande, l'inférence tourne toutes
 * les N images (frame skipping) et conserve les boîtes de détection pour
 * l'affichage. Le seuil de confiance est abaissé (0,35) pour détecter un
 * téléphone tenu en main, souvent partiellement visible — la logique de
 * compteurs cumulatifs filtre ensuite les faux positifs fugaces.
 */
(function (global) {
  'use strict';

  var PHONE_CLASSES = { 'cell phone': true };
  var FOOD_CLASSES = {
    'banana': true, 'apple': true, 'sandwich': true, 'orange': true,
    'broccoli': true, 'carrot': true, 'hot dog': true, 'pizza': true,
    'donut': true, 'cake': true
  };

  function PhoneDetector(options) {
    options = options || {};
    this.everyNFrames = options.everyNFrames || 4;
    this.confidence = options.confidence || 0.35;
    this.model = null;
    this.loading = null;
    this.detected = false;       // téléphone ou nourriture présent
    this.kind = null;            // 'phone' | 'food' | null (priorité téléphone)
    this.label = null;           // classe COCO exacte ('cell phone', 'pizza'…) pour la voix
    this.predictions = [];       // [{class,bbox,score}] filtrées, pour l'affichage
    this.frameCount = 0;
    this.onStatus = options.onStatus || null;
  }

  PhoneDetector.prototype._setStatus = function (status, detail) {
    if (this.onStatus) this.onStatus(status, detail || '');
  };

  /** Charge COCO-SSD une seule fois. Retourne une promesse. */
  PhoneDetector.prototype.ensureModel = function () {
    if (this.model) return Promise.resolve(this.model);
    if (this.loading) return this.loading;
    if (!global.cocoSsd) {
      this._setStatus('unavailable', 'COCO-SSD indisponible (bibliothèque non chargée) — bascule manuelle conseillée.');
      return Promise.reject(new Error('cocoSsd non chargé'));
    }
    this._setStatus('loading', 'Chargement du modèle téléphone/nourriture…');
    var self = this;
    this.loading = global.cocoSsd.load().then(function (model) {
      self.model = model;
      self._setStatus('ready', 'Modèle téléphone + nourriture actif (COCO-SSD).');
      return model;
    }).catch(function (err) {
      self.loading = null;
      self._setStatus('unavailable', 'Échec du chargement du modèle — utilisez la bascule manuelle ci-dessous.');
      throw err;
    });
    return this.loading;
  };

  /**
   * À appeler à chaque frame traitée. N'exécute le modèle que toutes les
   * everyNFrames images. Retourne une promesse résolue avec l'état courant.
   */
  PhoneDetector.prototype.update = function (videoEl) {
    this.frameCount += 1;
    if (!this.model) return Promise.resolve(this.detected);
    if (this.frameCount % this.everyNFrames !== 0) return Promise.resolve(this.detected);
    var self = this;
    return this.model.detect(videoEl).then(function (predictions) {
      var kept = predictions.filter(function (p) {
        return (PHONE_CLASSES[p.class] || FOOD_CLASSES[p.class]) && p.score >= self.confidence;
      });
      self.predictions = kept;
      self.detected = kept.length > 0;
      self.kind = null;
      self.label = null;
      var phonePred = null, foodPred = null;
      kept.forEach(function (p) {
        if (PHONE_CLASSES[p.class] && (!phonePred || p.score > phonePred.score)) phonePred = p;
        if (FOOD_CLASSES[p.class] && (!foodPred || p.score > foodPred.score)) foodPred = p;
      });
      if (phonePred) { self.kind = 'phone'; self.label = phonePred.class; }
      else if (foodPred) { self.kind = 'food'; self.label = foodPred.class; }
      return self.detected;
    }).catch(function () {
      return self.detected;
    });
  };

  PhoneDetector.prototype.reset = function () {
    this.detected = false;
    this.kind = null;
    this.label = null;
    this.predictions = [];
    this.frameCount = 0;
  };

  global.PhoneDetector = PhoneDetector;
  global.PHONE_CLASSES = PHONE_CLASSES;
  global.FOOD_CLASSES = FOOD_CLASSES;
})(window);
