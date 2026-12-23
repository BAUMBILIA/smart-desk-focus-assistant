"""Détection de téléphone portable avec YOLOv8 (Ultralytics).

Optimisations temps réel :

- **frame skipping** : inférence toutes les N images seulement ;
- **thread séparé** : l'inférence tourne en arrière-plan, la boucle
  d'affichage ne bloque jamais ; on consomme le dernier résultat connu ;
- modèle **nano** (``yolov8n.pt``) : le plus rapide de la famille ;
- classe COCO **67** (« cell phone »).

Si Ultralytics n'est pas installé, le détecteur se dégrade proprement :
``available`` vaut False et ``detected`` reste False (l'UI peut alors
proposer une bascule manuelle, comme dans la version web).
"""
from __future__ import annotations

import threading
from typing import Optional

import numpy as np


class PhoneDetector:
    """Détecte un téléphone dans le flux, en arrière-plan."""

    def __init__(self, model_path: str = "yolov8n.pt",
                 every_n_frames: int = 5,
                 phone_class_id: int = 67,
                 confidence: float = 0.45) -> None:
        self.every_n_frames = max(1, every_n_frames)
        self.phone_class_id = phone_class_id
        self.confidence = confidence
        self._frame_count = 0
        self._detected = False
        self._boxes: list[tuple[int, int, int, int]] = []
        self._lock = threading.Lock()
        self._model = None
        self.available = False
        try:
            from ultralytics import YOLO  # import paresseux
            self._model = YOLO(model_path)
            self.available = True
        except Exception:
            self._model = None
            self.available = False

    # -- inférence (appelée sur le thread d'arrière-plan) -----------------
    def _infer(self, frame: np.ndarray) -> None:
        try:
            results = self._model(frame, verbose=False, conf=self.confidence)
        except Exception:
            return
        detected = False
        boxes: list[tuple[int, int, int, int]] = []
        for result in results:
            for box in result.boxes:
                if int(box.cls[0]) == self.phone_class_id:
                    detected = True
                    x1, y1, x2, y2 = map(int, box.xyxy[0])
                    boxes.append((x1, y1, x2, y2))
        with self._lock:
            self._detected = detected
            self._boxes = boxes

    # -- API publique (appelée depuis la boucle principale) ---------------
    def update(self, frame: np.ndarray) -> bool:
        """Lance une inférence toutes les N frames ; retourne le dernier état."""
        self._frame_count += 1
        if self.available and self._frame_count % self.every_n_frames == 0:
            snapshot = frame.copy()
            threading.Thread(target=self._infer, args=(snapshot,), daemon=True).start()
        with self._lock:
            return self._detected

    @property
    def detected(self) -> bool:
        with self._lock:
            return self._detected

    @property
    def boxes(self) -> list[tuple[int, int, int, int]]:
        with self._lock:
            return list(self._boxes)

    def reset(self) -> None:
        with self._lock:
            self._detected = False
            self._boxes = []
