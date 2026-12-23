"""Smart Desk Focus Assistant — surveillance de l'attention en temps réel.

Modules :
- config         : seuils et paramètres (dataclass FocusConfig)
- ear            : ratio d'aspect des yeux, lissage, calibration
- gaze           : orientation de la tête (yaw/pitch)
- counters       : compteurs cumulatifs Sleep/Away/Phone
- phone_detector : YOLOv8 « cell phone » sur thread séparé
- alerts         : alertes vocales pyttsx3 non bloquantes
- ui             : HUD OpenCV (panneaux semi-transparents, jauges)
- assistant      : classe FocusAssistant qui orchestre tout
- main           : CLI

Les imports sont paresseux (``__getattr__``) pour que la logique pure
(ear, gaze, counters) reste importable et testable sans OpenCV/MediaPipe.
"""
from typing import Any

__all__ = ["FocusConfig", "FocusAssistant"]
__version__ = "1.0.0"


def __getattr__(name: str) -> Any:
    if name == "FocusConfig":
        from .config import FocusConfig
        return FocusConfig
    if name == "FocusAssistant":
        from .assistant import FocusAssistant
        return FocusAssistant
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
