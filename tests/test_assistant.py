"""Tests unitaires du Smart Desk Focus Assistant.

Lancez : python -m pytest tests/ -q   (ou : python tests/test_assistant.py)
Ne nécessite ni webcam, ni MediaPipe, ni YOLOv8 : seuls numpy et opencv
sont utilisés, et opencv est optionnel pour la plupart des tests.
"""
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from smart_desk_assistant.counters import Counter, DistractionCounters, DistractionState
from smart_desk_assistant.ear import (EARSmoother, calculate_ear,
                                      calibrate_threshold, compute_ear)
from smart_desk_assistant.gaze import estimate_head_pose, is_looking_away


def make_eye(height_ratio: float):
    """6 points d'œil dont le EAR vaut environ height_ratio."""
    # p1(0,0) p2(0.33,-h) p3(0.66,-h) p4(1,0) p5(0.66,h) p6(0.33,h)
    # EAR = (2h + 2h) / (2*1) = 2h  ->  h = ratio/2
    h = height_ratio / 2
    return [(0.0, 0.0), (0.33, -h), (0.66, -h), (1.0, 0.0), (0.66, h), (0.33, h)]


def make_landmarks(ear_value: float = 0.30, yaw_offset: float = 0.0,
                   pitch_offset: float = 0.0, n: int = 478):
    """Faux landmarks MediaPipe cohérents pour EAR *et* gaze.

    Géométrie (coordonnées normalisées) :
    - ligne des yeux en y=0,40 ; œil gauche x∈[0,36..0,42], œil droit x∈[0,58..0,64] ;
    - coins internes : 362=(0,42) et 133=(0,58) -> milieu 0,50 ;
    - coins externes : 263=(0,36) et 33=(0,64) -> largeur inter-oculaire 0,28 ;
    - nez de face en x=0,50 ; yaw_offset le décale (yaw = offset/0,28*90°) ;
    - front y=0,25, menton y=0,55 -> hauteur 0,30 ; nez de face y = 0,40+0,45*0,30.
    """
    lm = [(0.5, 0.5)] * n
    # (indice, x, y) pour chaque point d'œil, EAR = ear_value pour les deux yeux
    # œil gauche : p1..p6 = 362, 385, 387, 263, 373, 380 (largeur 0,06)
    # œil droit  : p1..p6 = 33, 160, 158, 133, 153, 144 (largeur 0,06)
    h = ear_value * 0.06 / 2  # demi-hauteur verticale de l'œil
    eyes = {
        362: (0.42, 0.40), 385: (0.40, 0.40 - h), 387: (0.38, 0.40 - h),
        263: (0.36, 0.40), 373: (0.38, 0.40 + h), 380: (0.40, 0.40 + h),
        33: (0.64, 0.40), 160: (0.60, 0.40 - h), 158: (0.62, 0.40 - h),
        133: (0.58, 0.40), 153: (0.62, 0.40 + h), 144: (0.60, 0.40 + h),
    }
    for idx, pt in eyes.items():
        lm[idx] = pt
    lm[1] = (0.50 + yaw_offset, 0.40 + 0.45 * 0.30 + pitch_offset)
    lm[10] = (0.5, 0.25)
    lm[152] = (0.5, 0.55)
    return lm


def test_calculate_ear_open_vs_closed():
    assert abs(calculate_ear(make_eye(0.30)) - 0.30) < 0.02
    assert abs(calculate_ear(make_eye(0.10)) - 0.10) < 0.02


def test_compute_ear_average():
    lm = make_landmarks(ear_value=0.28)
    ear = compute_ear(lm)
    assert ear is not None and 0.20 < ear < 0.36


def test_compute_ear_empty():
    assert compute_ear([]) is None


def test_smoother():
    s = EARSmoother(window=3)
    assert s.push(None) is None
    s.push(0.30); s.push(0.30); s.push(0.12)
    assert abs(s.value() - (0.30 + 0.30 + 0.12) / 3) < 1e-9
    s.reset()
    assert s.value() is None


def test_calibration():
    samples = [0.30, 0.31, 0.29, 0.30, None, 0.32]
    thr = calibrate_threshold(samples, factor=0.65, fallback=0.20)
    assert abs(thr - 0.30 * 0.65) < 0.02
    assert calibrate_threshold([], fallback=0.20) == 0.20
    # Bornes de sécurité
    assert calibrate_threshold([0.10, 0.10, 0.10]) >= 0.12
    assert calibrate_threshold([0.60, 0.60, 0.60]) <= 0.30


def test_counter_cumulative_and_decay():
    c = Counter(threshold_seconds=1.0, decay=0.5)
    fired = [c.update(True, 0.1) for _ in range(5)]
    assert not any(fired) and abs(c.value - 0.5) < 1e-9
    # Décroissance douce : 0,1 s d'absence ne fait perdre que 0,05
    c.update(False, 0.1)
    assert abs(c.value - 0.45) < 1e-9
    # Montée jusqu'au seuil : un seul front montant
    results = [c.update(True, 0.1) for _ in range(10)]
    assert sum(results) == 1


def test_counter_blink_never_alerts():
    c = Counter(threshold_seconds=3.0)
    for _ in range(50):
        c.update(True, 0.1)   # clignement 0,1 s...
        c.update(False, 0.5)  # ...puis yeux ouverts : jamais d'alerte
    assert c.value < 3.0


def test_counters_orchestration():
    counters = DistractionCounters(1.0, 1.0, 1.0)
    fired = counters.update(DistractionState(sleeping=True), 1.0)
    assert fired.sleep and not fired.away and not fired.phone


def test_gaze_face_vs_turned():
    lm_face = make_landmarks(yaw_offset=0.0, pitch_offset=0.0)
    pose = estimate_head_pose(lm_face)
    assert pose is not None
    assert not is_looking_away(pose, 25.0, 20.0)

    lm_turned = make_landmarks(yaw_offset=0.15, pitch_offset=0.0)
    pose2 = estimate_head_pose(lm_turned)
    assert pose2 is not None and is_looking_away(pose2, 25.0, 20.0)


def test_gaze_down():
    lm = make_landmarks(yaw_offset=0.0, pitch_offset=0.12)
    pose = estimate_head_pose(lm)
    assert pose is not None and pose.pitch_deg > 20.0


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print(f"OK {t.__name__}")
    print(f"\n{len(tests)} tests réussis.")
