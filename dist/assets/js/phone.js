/*
 * phone.js — Détection de téléphone côté navigateur (COCO-SSD).
 *
 * Équivalent web de YOLOv8 classe 67 « cell phone » côté Python :
 * le modèle est chargé à la demande (lazy) pour ne pas ralentir le
 * démarrage, puis n'est exécuté que toutes les N images (frame skipping).
 * Un repli manuel (bascule dans l'UI) reste toujours disponible.
 */
(function (global) {
  'use strict';

  function PhoneDetector(options) {
    options = options || {};
    this.everyNFrames = options.everyNFrames || 5;
    this.confidence = options.confidence || 0.55;
    this.model = null;
    this.loading = null;
    this.detected = false;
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
      this._setStatus('unavailable', 'COCO-SSD indisponible (bibliothèque non chargée).');
      return Promise.reject(new Error('cocoSsd non chargé'));
    }
    this._setStatus('loading', 'Chargement du modèle de détection…');
    var self = this;
    this.loading = global.cocoSsd.load().then(function (model) {
      self.model = model;
      self._setStatus('ready', 'Modèle téléphone actif (COCO-SSD).');
      return model;
    }).catch(function (err) {
      self.loading = null;
      self._setStatus('unavailable', 'Échec du chargement du modèle — utilisez la bascule manuelle.');
      throw err;
    });
    return this.loading;
  };

  /**
   * À appeler à chaque frame. N'exécute le modèle que toutes les
   * everyNFrames images. Retourne une promesse résolue avec l'état courant.
   */
  PhoneDetector.prototype.update = function (videoEl) {
    this.frameCount += 1;
    if (!this.model) return Promise.resolve(this.detected);
    if (this.frameCount % this.everyNFrames !== 0) return Promise.resolve(this.detected);
    var self = this;
    return this.model.detect(videoEl).then(function (predictions) {
      self.detected = predictions.some(function (p) {
        return p.class === 'cell phone' && p.score >= self.confidence;
      });
      return self.detected;
    }).catch(function () {
      return self.detected;
    });
  };

  PhoneDetector.prototype.reset = function () {
    this.detected = false;
    this.frameCount = 0;
  };

  global.PhoneDetector = PhoneDetector;
})(window);
