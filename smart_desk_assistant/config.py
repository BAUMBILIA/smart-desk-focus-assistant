"""Configuration centrale du Smart Desk Focus Assistant.

Tous les seuils sont regroupés ici (dataclass) pour être modifiés en un
seul endroit, ou surchargés par des arguments CLI dans ``main.py``.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class FocusConfig:
    """Seuils et paramètres de détection."""

    # --- Vidéo ---
    camera_index: int = 0
    frame_width: int = 640
    frame_height: int = 480

    # --- Somnolence (EAR) ---
    ear_threshold: float = 0.26          # en-dessous = yeux fermés (maquette v5)
    ear_smoothing_window: int = 5        # moyenne mobile du EAR
    calibration_factor: float = 0.65     # seuil personnel = EAR repos * facteur
    sleep_threshold_s: float = 2.0       # durée yeux fermés avant alerte

    # --- Regard détourné (yaw / pitch en degrés équivalents) ---
    yaw_max_deg: float = 24.0
    pitch_max_deg: float = 19.0
    away_threshold_s: float = 3.5

    # --- Objets distrayants (YOLOv8) : téléphone, nourriture, boissons,
    # écrans secondaires et objets du bureau (voir phone_detector.py) ---
    yolo_model: str = "yolov8n.pt"       # nano = le plus rapide en temps réel
    yolo_every_n_frames: int = 4         # frame skipping
    phone_threshold_s: float = 2.5
    phone_class_id: int = 67             # COCO : « cell phone »
    phone_confidence: float = 0.35       # objets tenus en main, partiellement visibles

    # --- Posture (distance écran) ---
    posture_threshold_s: float = 5.0
    posture_distance_cm: float = 45.0    # en-dessous = trop près

    # --- Alertes progressives ---
    voice_enabled: bool = True
    alert_mode: str = "voix"             # doux | carillon | voix (défaut v5)
    voice_cooldown_s: float = 10.0       # anti-répétition par type d'alerte

    # --- Journal ---
    log_csv_path: str = "focus_log.csv"
    log_events: bool = True
