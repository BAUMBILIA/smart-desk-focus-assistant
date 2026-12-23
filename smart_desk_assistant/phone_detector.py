"""Détection du téléphone ET de la nourriture avec YOLOv8 (Ultralytics).

Classes COCO retenues :
- téléphone : 67 (« cell phone »)
- nourriture : 46 « banana », 47 « apple », 48 « sandwich », 49 « orange »,
  50 « broccoli », 51 « carrot », 52 « hot dog », 53 « pizza », 54 « donut »,
  55 « cake »

Optimisations temps réel : frame skipping + thread séparé, modèle nano,
seuil de confiance abaissé (0,35) pour les objets tenus en main, partiellement
visibles. Les boîtes détectées sont conservées pour l'affichage.

Si Ultralytics n'est pas installé, le détecteur se dégrade proprement :
``available`` vaut False (l'UI peut proposer une bascule manuelle).
"""
from __future__ import annotations

import threading
from dataclasses import dataclass

import numpy as np

PHONE_CLASS_IDS = {67}
FOOD_CLASS_IDS = {46, 47, 48, 49, 50, 51, 52, 53, 54, 55}
FOOD_CLASS_NAMES = {
    46: "banana", 47: "apple", 48: "sandwich", 49: "orange",
    50: "broccoli", 51: "carrot", 52: "hot dog", 53: "pizza",
    54: "donut", 55: "cake",
}


@dataclass
class Detection:
    kind: str            # "phone" | "food"
    label: str
    confidence: float
    box: tuple[int, int, int, int]  # x1, y1, x2, y2


class PhoneDetector:
    """Détecte téléphone et nourriture dans le flux, en arrière-plan."""

    def __init__(self, model_path: str = "yolov8n.pt",
                 every_n_frames: int = 4,
                 phone_class_id: int = 67,
                 confidence: float = 0.35) -> None:
        self.every_n_frames = max(1, every_n_frames)
        self.phone_class_id = phone_class_id
        self.confidence = confidence
        self._frame_count = 0
        self._detections: list[Detection] = []
        self._lock = threading.Lock()
        self._model = None
        self.available = False
        try:
            from ultralytics import YOLO
            self._model = YOLO(model_path)
            self.available = True
        except Exception:
            self._model = None
            self.available = False

    def _infer(self, frame: np.ndarray) -> None:
        try:
            results = self._model(frame, verbose=False, conf=self.confidence)
        except Exception:
            return
        detections: list[Detection] = []
        for result in results:
            for box in result.boxes:
                cls_id = int(box.cls[0])
                conf = float(box.conf[0]) if box.conf is not None else 0.0
                if cls_id in PHONE_CLASS_IDS or cls_id == self.phone_class_id:
                    kind, label = "phone", "cell phone"
                elif cls_id in FOOD_CLASS_IDS:
                    kind, label = "food", FOOD_CLASS_NAMES.get(cls_id, "food")
                else:
                    continue
                x1, y1, x2, y2 = map(int, box.xyxy[0])
                detections.append(Detection(kind=kind, label=label,
                                            confidence=conf, box=(x1, y1, x2, y2)))
        with self._lock:
            self._detections = detections

    def update(self, frame: np.ndarray) -> bool:
        """Lance une inférence toutes les N frames ; retourne le dernier état."""
        self._frame_count += 1
        if self.available and self._frame_count % self.every_n_frames == 0:
            snapshot = frame.copy()
            threading.Thread(target=self._infer, args=(snapshot,), daemon=True).start()
        with self._lock:
            return bool(self._detections)

    @property
    def detected(self) -> bool:
        with self._lock:
            return bool(self._detections)

    @property
    def kind(self) -> str | None:
        """'phone' si un téléphone est présent (prioritaire), sinon 'food'."""
        with self._lock:
            if any(d.kind == "phone" for d in self._detections):
                return "phone"
            if self._detections:
                return "food"
            return None

    @property
    def detections(self) -> list[Detection]:
        with self._lock:
            return list(self._detections)

    @property
    def boxes(self) -> list[tuple[int, int, int, int]]:
        with self._lock:
            return [d.box for d in self._detections]

    def reset(self) -> None:
        with self._lock:
            self._detections = []
