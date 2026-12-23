/*
 * gaze.js — Estimation yaw/pitch de la tête à partir des landmarks MediaPipe.
 *
 * Heuristique géométrique (sans solvePnP, donc rapide et suffisante pour un
 * seuil de distraction) :
 *  - yaw  : position horizontale du nez entre les deux coins internes des
 *           yeux, normalisée par la largeur inter-oculaire. 0 = face à
 *           l'écran, ±1 = tête tournée à fond.
 *  - pitch: position verticale du nez par rapport à la ligne des yeux et au
 *           menton. Regarder vers le bas (écran/téléphone) fait monter le
 *           compteur Away.
 * Les valeurs sont converties en « degrés équivalents » par une calibration
 * linéaire simple, suffisante pour des seuils réglables par l'utilisateur.
 */
(function (global) {
  'use strict';

  var NOSE = 1;
  var LEFT_EYE_INNER = 362;   // coin interne œil gauche
  var RIGHT_EYE_INNER = 133;  // coin interne œil droit
  var LEFT_EYE_OUTER = 263;
  var RIGHT_EYE_OUTER = 33;
  var FOREHEAD = 10;
  var CHIN = 152;

  function estimateHeadPose(landmarks) {
    if (!landmarks || landmarks.length === 0) return null;
    var nose = landmarks[NOSE];
    var li = landmarks[LEFT_EYE_INNER], ri = landmarks[RIGHT_EYE_INNER];
    var lo = landmarks[LEFT_EYE_OUTER], ro = landmarks[RIGHT_EYE_OUTER];
    var forehead = landmarks[FOREHEAD], chin = landmarks[CHIN];
    if (!nose || !li || !ri || !lo || !ro || !forehead || !chin) return null;

    var eyeWidth = Math.abs(lo.x - ro.x);
    if (eyeWidth < 1e-6) return null;

    // Yaw : nez décalé par rapport au milieu des coins internes.
    var midEyeX = (li.x + ri.x) / 2;
    var yawNorm = (nose.x - midEyeX) / eyeWidth; // ~[-0.5, 0.5] en pratique
    var yaw = yawNorm * 90; // degrés équivalents (facteur de calibration)

    // Pitch : nez entre la ligne des yeux et le menton.
    var eyeLineY = (li.y + ri.y) / 2;
    var faceHeight = Math.abs(chin.y - forehead.y);
    if (faceHeight < 1e-6) return null;
    var pitchNorm = (nose.y - eyeLineY) / faceHeight; // ~0.45 face caméra
    var pitch = (pitchNorm - 0.45) * 90; // positif = regarde vers le bas

    return { yaw: yaw, pitch: pitch };
  }

  /**
   * Vrai si la tête est tournée au-delà des seuils (en degrés).
   * yawNeutral/pitchNeutral (calibration automatique) recentrent la mesure :
   * l'écart est calculé par rapport à la posture neutre de l'utilisateur.
   */
  function isLookingAway(pose, yawMaxDeg, pitchMaxDeg, yawNeutral, pitchNeutral) {
    if (!pose) return false;
    var yaw = pose.yaw - (yawNeutral || 0);
    var pitch = pose.pitch - (pitchNeutral || 0);
    return Math.abs(yaw) > yawMaxDeg || Math.abs(pitch) > pitchMaxDeg;
  }

  global.Gaze = {
    estimateHeadPose: estimateHeadPose,
    isLookingAway: isLookingAway
  };
})(window);
