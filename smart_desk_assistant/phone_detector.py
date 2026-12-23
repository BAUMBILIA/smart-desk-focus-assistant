"""Détection des objets distrayants avec YOLOv8 (Ultralytics).

Classes COCO retenues :
- téléphone : 67 (« cell phone »)
- nourriture : 46 « banana », 47 « apple », 48 « sandwich », 49 « orange »,
  50 « broccoli », 51 « carrot », 52 « hot dog », 53 « pizza », 54 « donut »,
  55 « cake »
- boissons : 41 « cup », 39 « bottle »
- écrans secondaires : 62 « tv », 63 « laptop »
- objets du bureau : 73 « book », 65 « remote », 76 « scissors »,
  43 « knife », 44 « fork », 45 « spoon », 77 « teddy bear », 32 « sports ball »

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
DRINK_CLASS_IDS = {39, 41}                       # bottle, cup
SCREEN_CLASS_IDS = {62, 63}                      # tv, laptop
OBJECT_CLASS_IDS = {32, 43, 44, 45, 65, 73, 76, 77}
CLASS_NAMES = {
    32: "sports ball", 39: "bottle", 41: "cup", 43: "knife", 44: "fork",
    45: "spoon", 62: "tv", 63: "laptop", 65: "remote", 73: "book",
    76: "scissors", 77: "teddy bear",
}
# Nom français prononcé par la voix pour chaque classe distrayante.
OBJECT_NAMES_FR = {
    "cell phone": "téléphone",
    "banana": "banane", "apple": "pomme", "sandwich": "sandwich",
    "orange": "orange", "broccoli": "brocoli", "carrot": "carotte",
    "hot dog": "hot-dog", "pizza": "pizza", "donut": "donut", "cake": "gâteau",
    "cup": "tasse", "bottle": "bouteille",
    "tv": "télévision", "laptop": "ordinateur portable",
    "book": "livre", "remote": "télécommande", "scissors": "ciseaux",
    "knife": "couteau", "fork": "fourchette", "spoon": "cuillère",
    "teddy bear": "peluche", "sports ball": "ballon",
}
_KIND_PRIORITY = {"phone": 0, "food": 1, "screen": 2, "drink": 3, "object": 4}


@dataclass
class Detection:
    kind: str            # "phone" | "food" | "drink" | "screen" | "object"
    label: str
    confidence: float
    box: tuple[int, int, int, int]  # x1, y1, x2, y2


class PhoneDetector:
    """Détecte les objets distrayants dans le flux, en arrière-plan."""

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
                elif cls_id in SCREEN_CLASS_IDS:
                    kind, label = "screen", CLASS_NAMES.get(cls_id, "tv")
                elif cls_id in DRINK_CLASS_IDS:
                    kind, label = "drink", CLASS_NAMES.get(cls_id, "cup")
                elif cls_id in OBJECT_CLASS_IDS:
                    kind, label = "object", CLASS_NAMES.get(cls_id, "book")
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

    def _best(self) -> Detection | None:
        with self._lock:
            if not self._detections:
                return None
            return min(self._detections,
                       key=lambda d: (_KIND_PRIORITY.get(d.kind, 9), -d.confidence))

    @property
    def kind(self) -> str | None:
        """Type de l'objet distrayant prioritaire (téléphone d'abord)."""
        best = self._best()
        return best.kind if best else None

    @property
    def label(self) -> str | None:
        """Classe COCO exacte de l'objet prioritaire (ex. « pizza »)."""
        best = self._best()
        return best.label if best else None

    @property
    def name_fr(self) -> str | None:
        """Nom français prononcé par la voix (ex. « livre », « pizza »)."""
        best = self._best()
        return OBJECT_NAMES_FR.get(best.label) if best else None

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
