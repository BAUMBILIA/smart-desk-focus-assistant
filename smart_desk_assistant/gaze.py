"""Estimation de l'orientation de la tête (yaw / pitch) et de la distance.

Heuristique géométrique à partir des landmarks MediaPipe :

- **yaw** : position horizontale du nez par rapport au milieu des coins
  internes des yeux, normalisée par la largeur inter-oculaire.
- **pitch** : position verticale du nez entre la ligne des yeux et le
  menton ; regarder vers le bas (écran, téléphone) augmente le pitch.
- **distance écran** : la largeur inter-oculaire externe dans l'image est
  inversement proportionnelle à la distance. Calibration empirique :
  largeur ≈ 0,28 (coordonnées normalisées) à ~60 cm.

Les mesures yaw/pitch peuvent être recentrées sur la **posture neutre**
de l'utilisateur, estimée pendant la calibration automatique (3 s) :
l'écart est alors calculé par rapport à cette référence personnelle.
Pour une précision métrique, ``cv2.solvePnP`` peut être branché sur les
mêmes points 3D canoniques (voir le README).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

# Indices MediaPipe Face Mesh
NOSE = 1
LEFT_EYE_INNER = 362
RIGHT_EYE_INNER = 133
LEFT_EYE_OUTER = 263
RIGHT_EYE_OUTER = 33
FOREHEAD = 10
CHIN = 152


@dataclass
class HeadPose:
    yaw_deg: float    # positif = tête tournée vers la droite de l'image
    pitch_deg: float  # positif = regard vers le bas


def _xy(landmarks, idx):
    lm = landmarks[idx]
    if hasattr(lm, "x"):
        return float(lm.x), float(lm.y)
    return float(lm[0]), float(lm[1])


def estimate_head_pose(landmarks) -> Optional[HeadPose]:
    """Estime yaw/pitch depuis les landmarks, ou None si inexploitable."""
    try:
        nose_x, nose_y = _xy(landmarks, NOSE)
        li_x, li_y = _xy(landmarks, LEFT_EYE_INNER)
        ri_x, ri_y = _xy(landmarks, RIGHT_EYE_INNER)
        lo_x, _ = _xy(landmarks, LEFT_EYE_OUTER)
        ro_x, _ = _xy(landmarks, RIGHT_EYE_OUTER)
        _, forehead_y = _xy(landmarks, FOREHEAD)
        _, chin_y = _xy(landmarks, CHIN)
    except (IndexError, TypeError, ValueError):
        return None

    eye_width = abs(lo_x - ro_x)
    if eye_width < 1e-6:
        return None
    mid_eye_x = (li_x + ri_x) / 2.0
    yaw_norm = (nose_x - mid_eye_x) / eye_width
    yaw_deg = yaw_norm * 90.0

    face_height = abs(chin_y - forehead_y)
    if face_height < 1e-6:
        return None
    eye_line_y = (li_y + ri_y) / 2.0
    pitch_norm = (nose_y - eye_line_y) / face_height
    pitch_deg = (pitch_norm - 0.45) * 90.0

    return HeadPose(yaw_deg=yaw_deg, pitch_deg=pitch_deg)


def is_looking_away(pose: Optional[HeadPose], yaw_max_deg: float,
                    pitch_max_deg: float,
                    yaw_neutral_deg: float = 0.0,
                    pitch_neutral_deg: float = 0.0) -> bool:
    """True si la tête est tournée au-delà des seuils (écart vs posture neutre)."""
    if pose is None:
        return False
    yaw = pose.yaw_deg - yaw_neutral_deg
    pitch = pose.pitch_deg - pitch_neutral_deg
    return abs(yaw) > yaw_max_deg or abs(pitch) > pitch_max_deg


def estimate_distance_cm(landmarks, reference_width: float = 0.28,
                         reference_distance_cm: float = 60.0) -> Optional[float]:
    """Distance approximative à l'écran depuis la largeur du visage.

    Calibration empirique : largeur inter-oculaire externe ≈ 0,28
    (coordonnées normalisées) à 60 cm. La distance varie en 1/largeur.
    """
    try:
        lo_x, _ = _xy(landmarks, LEFT_EYE_OUTER)
        ro_x, _ = _xy(landmarks, RIGHT_EYE_OUTER)
    except (IndexError, TypeError, ValueError):
        return None
    width = abs(lo_x - ro_x)
    if width < 1e-6:
        return None
    return (reference_width / width) * reference_distance_cm
