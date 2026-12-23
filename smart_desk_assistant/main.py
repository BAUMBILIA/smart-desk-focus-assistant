"""Point d'entrée CLI du Smart Desk Focus Assistant.

Usage :
    python run.py
    python run.py --camera 1 --sleep 2 --no-voice
    python run.py --calibrate
"""
from __future__ import annotations

import argparse
import sys

from .assistant import FocusAssistant
from .config import FocusConfig


def parse_args(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Smart Desk Focus Assistant")
    p.add_argument("--camera", type=int, default=0, help="Index de la webcam (défaut 0)")
    p.add_argument("--ear", type=float, default=0.20, help="Seuil EAR yeux fermés (défaut 0,20)")
    p.add_argument("--sleep", type=float, default=3.0, help="Seuil Sleep en secondes (défaut 3)")
    p.add_argument("--away", type=float, default=4.0, help="Seuil Away en secondes (défaut 4)")
    p.add_argument("--phone", type=float, default=3.0, help="Seuil Phone en secondes (défaut 3)")
    p.add_argument("--yaw", type=float, default=25.0, help="Yaw max en degrés (défaut 25)")
    p.add_argument("--pitch", type=float, default=20.0, help="Pitch max en degrés (défaut 20)")
    p.add_argument("--no-voice", action="store_true", help="Désactive les alertes vocales")
    p.add_argument("--no-log", action="store_true", help="Désactive le journal CSV")
    p.add_argument("--log", default="focus_log.csv", help="Fichier du journal CSV")
    p.add_argument("--calibrate", action="store_true",
                   help="Lance une calibration EAR au démarrage (2 s)")
    return p.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    config = FocusConfig(
        camera_index=args.camera,
        ear_threshold=args.ear,
        sleep_threshold_s=args.sleep,
        away_threshold_s=args.away,
        phone_threshold_s=args.phone,
        yaw_max_deg=args.yaw,
        pitch_max_deg=args.pitch,
        voice_enabled=not args.no_voice,
        log_events=not args.no_log,
        log_csv_path=args.log,
    )
    try:
        assistant = FocusAssistant(config)
    except ImportError as exc:
        print(f"Dépendance manquante : {exc}\n"
              "Installez les dépendances : pip install -r requirements.txt",
              file=sys.stderr)
        return 1
    if args.calibrate:
        assistant.calibrate()
    assistant.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
