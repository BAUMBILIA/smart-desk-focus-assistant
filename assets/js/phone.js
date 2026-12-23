/*
 * phone.js — Détection des objets distrayants (téléphone, nourriture et plus).
 *
 * Équivalent navigateur de YOLOv8 côté Python (classes COCO) :
 *  - téléphone        : « cell phone »
 *  - nourriture       : banana, apple, sandwich, orange, broccoli, carrot,
 *                       hot dog, pizza, donut, cake
 *  - boissons         : cup, bottle
 *  - écrans distrayants : tv, laptop
 *  - objets du bureau : book, remote, scissors, knife, fork, spoon,
 *                       teddy bear, sports ball
 * Le modèle COCO-SSD est chargé à la demande, l'inférence tourne toutes
 * les N images (frame skipping) et conserve les boîtes de détection pour
 * l'affichage. Le seuil de confiance est abaissé (0,35) pour détecter un
 * objet tenu en main, souvent partiellement visible — la logique de
 * compteurs cumulatifs filtre ensuite les faux positifs fugaces.
 *
 * Chaque objet expose : kind ('phone' | 'food' | 'drink' | 'screen' |
 * 'object'), label (classe COCO exacte) et nameFr (nom français prononcé
 * par la voix, ex. « pizza », « livre », « télécommande »).
 */
(function (global) {
  'use strict';

  var PHONE_CLASSES = { 'cell phone': true };
  var FOOD_CLASSES = {
    'banana': true, 'apple': true, 'sandwich': true, 'orange': true,
    'broccoli': true, 'carrot': true, 'hot dog': true, 'pizza': true,
    'donut': true, 'cake': true
  };
  var DRINK_CLASSES = { 'cup': true, 'bottle': true };
  var SCREEN_CLASSES = { 'tv': true, 'laptop': true };
  var OBJECT_CLASSES = {
    'book': true, 'remote': true, 'scissors': true, 'knife': true,
    'fork': true, 'spoon': true, 'teddy bear': true, 'sports ball': true
  };

  // Nom français prononcé et affiché pour chaque classe COCO distrayante.
  var NAMES_FR = {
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

  function kindOf(cls) {
    if (PHONE_CLASSES[cls]) return 'phone';
    if (FOOD_CLASSES[cls]) return 'food';
    if (DRINK_CLASSES[cls]) return 'drink';
    if (SCREEN_CLASSES[cls]) return 'screen';
    if (OBJECT_CLASSES[cls]) return 'object';
    return null;
  }

  function PhoneDetector(options) {
    options = options || {};
    this.everyNFrames = options.everyNFrames || 4;
    this.confidence = options.confidence || 0.35;
    this.model = null;
    this.loading = null;
    this.detected = false;       // un objet distrayant est présent
    this.kind = null;            // 'phone' | 'food' | 'drink' | 'screen' | 'object' | null
    this.label = null;           // classe COCO exacte ('cell phone', 'pizza'…)
    this.nameFr = null;          // nom français prononcé ('téléphone', 'pizza'…)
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
    this._setStatus('loading', 'Chargement du modèle objets distrayants…');
    var self = this;
    this.loading = global.cocoSsd.load().then(function (model) {
      self.model = model;
      self._setStatus('ready', 'Modèle objets distrayants actif (COCO-SSD) : téléphone, nourriture, boissons, écrans, bureau.');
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
        return kindOf(p.class) !== null && p.score >= self.confidence;
      });
      self.predictions = kept;
      self.detected = kept.length > 0;
      self.kind = null;
      self.label = null;
      self.nameFr = null;
      // Priorité : téléphone > nourriture > écran > boisson > objet bureau.
      var priority = { phone: 0, food: 1, screen: 2, drink: 3, object: 4 };
      var best = null, bestScore = -1, bestPriority = 99;
      kept.forEach(function (p) {
        var k = kindOf(p.class);
        var pr = priority[k];
        if (pr < bestPriority || (pr === bestPriority && p.score > bestScore)) {
          best = p; bestScore = p.score; bestPriority = pr;
        }
      });
      if (best) {
        self.kind = kindOf(best.class);
        self.label = best.class;
        self.nameFr = NAMES_FR[best.class] || best.class;
      }
      return self.detected;
    }).catch(function () {
      return self.detected;
    });
  };

  PhoneDetector.prototype.reset = function () {
    this.detected = false;
    this.kind = null;
    this.label = null;
    this.nameFr = null;
    this.predictions = [];
    this.frameCount = 0;
  };

  global.PhoneDetector = PhoneDetector;
  global.PHONE_CLASSES = PHONE_CLASSES;
  global.FOOD_CLASSES = FOOD_CLASSES;
  global.DRINK_CLASSES = DRINK_CLASSES;
  global.SCREEN_CLASSES = SCREEN_CLASSES;
  global.OBJECT_CLASSES = OBJECT_CLASSES;
  global.OBJECT_NAMES_FR = NAMES_FR;
})(window);
