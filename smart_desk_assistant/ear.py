"""Calcul du ratio d'aspect des yeux (EAR) à partir de MediaPipe Face Mesh.

Pour un œil décrit par 6 points p1..p6 (coins + paupières) :

    EAR = (||p2-p6|| + ||p3-p5||) / (2 * ||p1-p4||)

Yeux ouverts : ~0,25-0,35. Yeux fermés : < 0,20.
On moyenne les deux yeux et on lisse par moyenne mobile pour absorber
le bruit de détection.
"""
from __future__ import annotations

from collections import deque
from statistics import median
from typing import Iterable, Optional, Sequence, Tuple

import numpy as np

Point = Tuple[float, float]

# Indices MediaPipe Face Mesh (avec refine_landmarks=True)
LEFT_EYE_INDICES = [362, 385, 387, 263, 373, 380]
RIGHT_EYE_INDICES = [33, 160, 158, 133, 153, 144]


def calculate_ear(eye_points: Sequence[Point]) -> float:
    """EAR d'un œil à partir de ses 6 points (x, y) dans l'ordre p1..p6."""
    p = [np.asarray(pt, dtype=float) for pt in eye_points]
    vertical_1 = np.linalg.norm(p[1] - p[5])
    vertical_2 = np.linalg.norm(p[2] - p[4])
    horizontal = np.linalg.norm(p[0] - p[3])
    if horizontal < 1e-6:
        return 0.0
    return float((vertical_1 + vertical_2) / (2.0 * horizontal))


def extract_eye_points(landmarks, indices: Sequence[int]) -> list[Point]:
    """Extrait les coordonnées (x, y) des landmarks aux indices donnés.

    ``landmarks`` peut être la liste ``landmark`` d'un visage MediaPipe
    (objets avec attributs ``x``/``y``) ou une simple séquence de tuples.
    """
    points: list[Point] = []
    for idx in indices:
        lm = landmarks[idx]
        if hasattr(lm, "x"):
            points.append((float(lm.x), float(lm.y)))
        else:
            points.append((float(lm[0]), float(lm[1])))
    return points


def compute_ear(landmarks) -> Optional[float]:
    """EAR moyen des deux yeux, ou None si les points sont inexploitables."""
    try:
        left = calculate_ear(extract_eye_points(landmarks, LEFT_EYE_INDICES))
        right = calculate_ear(extract_eye_points(landmarks, RIGHT_EYE_INDICES))
    except (IndexError, TypeError, ValueError):
        return None
    return (left + right) / 2.0


class EARSmoother:
    """Moyenne mobile du EAR sur les N dernières valeurs valides."""

    def __init__(self, window: int = 5) -> None:
        self._buffer: deque[float] = deque(maxlen=max(1, window))

    def push(self, value: Optional[float]) -> Optional[float]:
        if value is not None and np.isfinite(value):
            self._buffer.append(float(value))
        return self.value()

    def value(self) -> Optional[float]:
        if not self._buffer:
            return None
        return float(sum(self._buffer) / len(self._buffer))

    def reset(self) -> None:
        self._buffer.clear()


def calibrate_threshold(samples: Iterable[float], factor: float = 0.65,
                        fallback: float = 0.20) -> float:
    """Seuil personnel depuis des échantillons EAR les yeux ouverts.

    seuil = médiane(échantillons) * facteur, borné à [0,12 ; 0,30].
    La médiane est robuste aux valeurs aberrantes (clignements inclus
    dans la fenêtre de calibration).
    """
    clean = [float(v) for v in samples if v is not None and np.isfinite(v) and v > 0]
    if len(clean) < 3:
        return fallback
    threshold = median(clean) * factor
    return float(min(0.30, max(0.12, threshold)))
