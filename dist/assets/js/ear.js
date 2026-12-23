/*
 * ear.js — Eye Aspect Ratio (EAR) pour MediaPipe Face Mesh.
 *
 * Pour un œil décrit par 6 points p1..p6 (corners + paupières) :
 *   EAR = (||p2-p6|| + ||p3-p5||) / (2 * ||p1-p4||)
 * Yeux ouverts : ~0,25-0,35. Yeux fermés : < 0,20.
 * Indices MediaPipe Face Mesh (refine_landmarks) :
 *   Œil gauche  : [362, 385, 387, 263, 373, 380]
 *   Œil droit   : [33, 160, 158, 133, 153, 144]
 */
(function (global) {
  'use strict';

  var LEFT_EYE = [362, 385, 387, 263, 373, 380];
  var RIGHT_EYE = [33, 160, 158, 133, 153, 144];

  function dist(a, b) {
    var dx = a.x - b.x, dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function eyeEAR(landmarks, indices) {
    var p = indices.map(function (i) { return landmarks[i]; });
    if (p.some(function (pt) { return !pt; })) return null;
    var v1 = dist(p[1], p[5]);
    var v2 = dist(p[2], p[4]);
    var h = dist(p[0], p[3]);
    if (h < 1e-6) return null;
    return (v1 + v2) / (2.0 * h);
  }

  /** EAR moyen des deux yeux, ou null si le visage n'est pas détecté. */
  function computeEAR(landmarks) {
    if (!landmarks || landmarks.length === 0) return null;
    var left = eyeEAR(landmarks, LEFT_EYE);
    var right = eyeEAR(landmarks, RIGHT_EYE);
    if (left === null && right === null) return null;
    if (left === null) return right;
    if (right === null) return left;
    return (left + right) / 2;
  }

  /** Moyenne mobile : lisse les sauts de détection sur les N dernières valeurs. */
  function EARFilter(windowSize) {
    this.windowSize = windowSize || 5;
    this.buffer = [];
  }
  EARFilter.prototype.push = function (value) {
    if (value === null || value === undefined || isNaN(value)) return this.value();
    this.buffer.push(value);
    if (this.buffer.length > this.windowSize) this.buffer.shift();
    return this.value();
  };
  EARFilter.prototype.value = function () {
    if (!this.buffer.length) return null;
    var sum = this.buffer.reduce(function (a, b) { return a + b; }, 0);
    return sum / this.buffer.length;
  };
  EARFilter.prototype.reset = function () { this.buffer = []; };

  /**
   * Calibration : à partir d'échantillons EAR les yeux ouverts,
   * seuil personnel = 65 % de la médiane (robuste aux valeurs aberrantes).
   */
  function calibrateThreshold(samples, fallback) {
    var clean = samples.filter(function (v) { return v !== null && !isNaN(v) && v > 0; }).sort(function (a, b) { return a - b; });
    if (clean.length < 3) return fallback;
    var median = clean[Math.floor(clean.length / 2)];
    var threshold = median * 0.65;
    // Bornes de sécurité : jamais plus bas que 0,12 ni plus haut que 0,30.
    return Math.min(0.30, Math.max(0.12, threshold));
  }

  global.EAR = {
    LEFT_EYE: LEFT_EYE,
    RIGHT_EYE: RIGHT_EYE,
    eyeEAR: eyeEAR,
    computeEAR: computeEAR,
    Filter: EARFilter,
    calibrateThreshold: calibrateThreshold
  };
})(window);
