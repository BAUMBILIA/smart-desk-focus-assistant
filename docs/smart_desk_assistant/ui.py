"""Interface OpenCV : panneaux semi-transparents et barres de progression.

Le texte est dessiné sur un calque noir semi-transparent fusionné avec
``cv2.addWeighted`` : les indicateurs restent lisibles quel que soit
l'arrière-plan (fenêtre claire, mur blanc…).

Code couleur des jauges :
- vert  : tout va bien (< 60 % du seuil)
- ambre : seuil proche
- rouge : alerte active (seuil atteint)
"""
from __future__ import annotations

from typing import Optional

import cv2
import numpy as np

GREEN = (0, 229, 160)    # BGR proche de #00e5a0 vu par OpenCV -> on inverse :
GREEN_BGR = (160, 229, 0)
AMBER_BGR = (32, 176, 255)
RED_BGR = (87, 71, 255)
WHITE = (255, 255, 255)
BLACK = (0, 0, 0)


def _gauge_color(ratio: float, alerted: bool):
    if alerted:
        return RED_BGR
    if ratio >= 0.6:
        return AMBER_BGR
    return GREEN_BGR


def draw_panel(frame: np.ndarray, x1: int, y1: int, x2: int, y2: int,
               alpha: float = 0.55) -> np.ndarray:
    """Dessine un panneau noir semi-transparent et retourne l'image fusionnée."""
    overlay = frame.copy()
    cv2.rectangle(overlay, (x1, y1), (x2, y2), BLACK, -1)
    return cv2.addWeighted(overlay, alpha, frame, 1.0 - alpha, 0)


def draw_progress_bar(frame: np.ndarray, label: str, value: float,
                      threshold: float, x: int, y: int, width: int = 210,
                      alerted: bool = False) -> None:
    """Barre de progression `courant / seuil s` avec repère du seuil."""
    ratio = min(1.0, value / threshold) if threshold > 0 else 0.0
    color = _gauge_color(ratio, alerted)
    bar_max = int(width * 1.6)
    bar_h = 12

    cv2.putText(frame, f"{label}: {value:.1f} / {threshold:.1f} s",
                (x, y - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.55, WHITE, 1, cv2.LINE_AA)
    cv2.rectangle(frame, (x, y), (x + bar_max, y + bar_h), (60, 60, 60), -1)
    cv2.rectangle(frame, (x, y), (x + int(ratio * bar_max), y + bar_h), color, -1)
    # Repère blanc au seuil d'alerte
    thr_x = x + width
    cv2.rectangle(frame, (thr_x - 1, y - 2), (thr_x + 1, y + bar_h + 2), WHITE, -1)


def draw_hud(frame: np.ndarray, *, fps: float, ear: Optional[float],
             yaw: Optional[float], pitch: Optional[float], state_label: str,
             sleep_value: float, sleep_threshold: float,
             away_value: float, away_threshold: float,
             phone_value: float, phone_threshold: float,
             alert_active: bool = False, halo_level: int = 0) -> np.ndarray:
    """Dessine tout le HUD (stats + jauges) sur la frame et la retourne."""
    h, w = frame.shape[:2]
    # Halo progressif autour du flux : 0 = rien, 1 = discret, 2 = carillon, 3 = alerte
    halo_colors = {1: (122, 192, 232), 2: (60, 168, 224), 3: (58, 101, 224)}
    if halo_level in halo_colors:
        thickness = {1: 3, 2: 5, 3: 8}[halo_level]
        cv2.rectangle(frame, (2, 2), (w - 3, h - 3), halo_colors[halo_level], thickness)
    panel_w, panel_h = 330, 215
    frame = draw_panel(frame, 12, 12, 12 + panel_w, 12 + panel_h, alpha=0.6)

    ear_txt = f"{ear:.2f}" if ear is not None else "--"
    yaw_txt = f"{yaw:.0f}°" if yaw is not None else "--"
    pitch_txt = f"{pitch:.0f}°" if pitch is not None else "--"
    cv2.putText(frame, f"FPS: {fps:.0f}  EAR: {ear_txt}", (24, 40),
                cv2.FONT_HERSHEY_SIMPLEX, 0.6, WHITE, 1, cv2.LINE_AA)
    cv2.putText(frame, f"Yaw: {yaw_txt}  Pitch: {pitch_txt}", (24, 66),
                cv2.FONT_HERSHEY_SIMPLEX, 0.6, WHITE, 1, cv2.LINE_AA)
    state_color = RED_BGR if alert_active else GREEN_BGR
    cv2.putText(frame, f"Etat: {state_label}", (24, 92),
                cv2.FONT_HERSHEY_SIMPLEX, 0.6, state_color, 2, cv2.LINE_AA)

    draw_progress_bar(frame, "Sleep", sleep_value, sleep_threshold, 24, 128,
                      alerted=sleep_value >= sleep_threshold)
    draw_progress_bar(frame, "Away", away_value, away_threshold, 24, 168,
                      alerted=away_value >= away_threshold)
    draw_progress_bar(frame, "Phone", phone_value, phone_threshold, 24, 208,
                      alerted=phone_value >= phone_threshold)
    return frame


def draw_phone_boxes(frame: np.ndarray, boxes, label: str = "TELEPHONE DETECTE") -> None:
    """Encadre les téléphones détectés par YOLOv8."""
    for (x1, y1, x2, y2) in boxes:
        cv2.rectangle(frame, (x1, y1), (x2, y2), RED_BGR, 2)
        cv2.putText(frame, label, (x1, max(12, y1 - 8)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.55, RED_BGR, 2, cv2.LINE_AA)


def draw_eye_points(frame: np.ndarray, landmarks, indices_list, color=GREEN_BGR) -> None:
    """Relie les points des yeux pour visualiser le suivi."""
    h, w = frame.shape[:2]
    for indices in indices_list:
        pts = []
        for idx in indices:
            lm = landmarks[idx]
            x, y = (float(lm.x), float(lm.y)) if hasattr(lm, "x") else (float(lm[0]), float(lm[1]))
            pts.append((int(x * w), int(y * h)))
        for i in range(len(pts)):
            cv2.line(frame, pts[i], pts[(i + 1) % len(pts)], color, 1, cv2.LINE_AA)
