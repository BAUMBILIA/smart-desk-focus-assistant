"""FocusAssistant — orchestration complète de la surveillance.

Sépare proprement la logique de détection de l'affichage :

- MediaPipe Face Mesh (visage/yeux) sur chaque image, léger ;
- YOLOv8 (téléphone) sur un thread séparé, toutes les N images ;
- compteurs cumulatifs anti-faux-positifs ;
- alertes vocales pyttsx3 sur thread dédié ;
- journal CSV des événements ;
- HUD OpenCV dessiné par :mod:`smart_desk_assistant.ui`.
"""
from __future__ import annotations

import csv
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import cv2
import numpy as np

from .alerts import VoiceAlerter
from .config import FocusConfig
from .counters import DistractionCounters, DistractionState
from .ear import (EARSmoother, LEFT_EYE_INDICES, RIGHT_EYE_INDICES,
                  calibrate_threshold, compute_ear)
from .gaze import estimate_head_pose, is_looking_away
from .phone_detector import PhoneDetector
from .ui import draw_eye_points, draw_hud, draw_phone_boxes


class FocusAssistant:
    """Assistant de concentration temps réel (webcam)."""

    def __init__(self, config: Optional[FocusConfig] = None) -> None:
        self.config = config or FocusConfig()
        cfg = self.config

        # --- Modèles ---
        self._face_mesh = self._create_face_mesh()
        self.phone_detector = PhoneDetector(
            model_path=cfg.yolo_model,
            every_n_frames=cfg.yolo_every_n_frames,
            phone_class_id=cfg.phone_class_id,
        )

        # --- État ---
        self.counters = DistractionCounters(
            sleep_threshold_s=cfg.sleep_threshold_s,
            away_threshold_s=cfg.away_threshold_s,
            phone_threshold_s=cfg.phone_threshold_s,
        )
        self.ear_smoother = EARSmoother(cfg.ear_smoothing_window)
        self.ear_threshold = cfg.ear_threshold
        self.alerter = VoiceAlerter(enabled=cfg.voice_enabled,
                                    cooldown_s=cfg.voice_cooldown_s,
                                    on_alert=self._on_alert)
        self._events: list[dict] = []
        self._frame_count = 0
        self._calibrating = False
        self._calib_samples: list[float] = []
        self._calib_ends_at = 0.0
        self._manual_phone = False
        self._log_file = None
        self._log_writer = None
        if cfg.log_events:
            self._open_log()

    # ------------------------------------------------------------------
    @staticmethod
    def _create_face_mesh():
        import mediapipe as mp  # import paresseux : message clair si absent
        return mp.solutions.face_mesh.FaceMesh(
            max_num_faces=1, refine_landmarks=True,
            min_detection_confidence=0.5, min_tracking_confidence=0.5)

    def _open_log(self) -> None:
        path = Path(self.config.log_csv_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        self._log_file = open(path, "a", newline="", encoding="utf-8")
        self._log_writer = csv.writer(self._log_file)
        if path.stat().st_size == 0:
            self._log_writer.writerow(["timestamp", "type", "message"])
            self._log_file.flush()

    def _log_event(self, kind: str, message: str) -> None:
        ts = datetime.now(timezone.utc).isoformat()
        self._events.append({"timestamp": ts, "type": kind, "message": message})
        if self._log_writer is not None and self._log_file is not None:
            self._log_writer.writerow([ts, kind, message])
            self._log_file.flush()

    def _on_alert(self, kind: str, message: str) -> None:
        self._log_event(kind, message)

    # ------------------------------------------------------------------
    def calibrate(self, duration_s: float = 2.0) -> None:
        """Lance une calibration EAR (garder les yeux ouverts, face écran)."""
        self._calibrating = True
        self._calib_samples = []
        self._calib_ends_at = time.monotonic() + duration_s
        print("Calibration… gardez les yeux ouverts pendant "
              f"{duration_s:.0f} secondes.")

    def set_manual_phone(self, present: bool) -> None:
        """Bascule manuelle téléphone (repli si YOLOv8 indisponible)."""
        self._manual_phone = present

    # ------------------------------------------------------------------
    def process_frame(self, frame: np.ndarray, dt: float) -> np.ndarray:
        """Traite une image BGR, retourne l'image annotée pour l'affichage."""
        self._frame_count += 1
        cfg = self.config

        # 1) Téléphone (YOLOv8, thread séparé + frame skipping)
        phone_detected = self.phone_detector.update(frame) or self._manual_phone

        # 2) Visage / yeux (MediaPipe, chaque image)
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        results = self._face_mesh.process(rgb)
        landmarks = None
        if results.multi_face_landmarks:
            landmarks = results.multi_face_landmarks[0].landmark

        ear = None
        pose = None
        sleeping = False
        away = False
        if landmarks is not None:
            ear = self.ear_smoother.push(compute_ear(landmarks))
            pose = estimate_head_pose(landmarks)
            sleeping = ear is not None and ear < self.ear_threshold
            away = is_looking_away(pose, cfg.yaw_max_deg, cfg.pitch_max_deg)
            draw_eye_points(frame, landmarks,
                            [LEFT_EYE_INDICES, RIGHT_EYE_INDICES])

        # 3) Calibration en cours ?
        if self._calibrating:
            if ear is not None:
                self._calib_samples.append(ear)
            if time.monotonic() >= self._calib_ends_at:
                self._calibrating = False
                self.ear_threshold = calibrate_threshold(
                    self._calib_samples,
                    factor=cfg.calibration_factor,
                    fallback=self.ear_threshold)
                print(f"Calibration terminée : seuil EAR = {self.ear_threshold:.2f}")

        # 4) Compteurs cumulatifs + alertes
        fired = self.counters.update(
            DistractionState(sleeping=sleeping, away=away, phone=phone_detected), dt)
        if fired.sleep:
            self.alerter.alert("sleep")
        if fired.away:
            self.alerter.alert("away")
        if fired.phone:
            self.alerter.alert("phone")

        # 5) HUD
        if landmarks is None:
            state_label = "Aucun visage"
        elif sleeping:
            state_label = "Somnolence"
        elif phone_detected:
            state_label = "Téléphone"
        elif away:
            state_label = "Regard ailleurs"
        else:
            state_label = "Concentré"

        frame = draw_hud(
            frame,
            fps=1.0 / dt if dt > 0 else 0.0,
            ear=ear,
            yaw=pose.yaw_deg if pose else None,
            pitch=pose.pitch_deg if pose else None,
            state_label=state_label,
            sleep_value=self.counters.sleep.value,
            sleep_threshold=self.counters.sleep.threshold,
            away_value=self.counters.away.value,
            away_threshold=self.counters.away.threshold,
            phone_value=self.counters.phone.value,
            phone_threshold=self.counters.phone.threshold,
            alert_active=sleeping or away or phone_detected,
        )
        if phone_detected and self.phone_detector.boxes:
            draw_phone_boxes(frame, self.phone_detector.boxes)
        return frame

    # ------------------------------------------------------------------
    def run(self) -> None:
        """Boucle principale : capture -> traitement -> affichage."""
        cfg = self.config
        cap = cv2.VideoCapture(cfg.camera_index)
        if not cap.isOpened():
            raise RuntimeError(
                f"Webcam introuvable (index {cfg.camera_index}). "
                "Vérifiez la caméra ou essayez --camera 1.")
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, cfg.frame_width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, cfg.frame_height)

        self._log_event("info", "Surveillance démarrée.")
        self.alerter.speak("Surveillance active. Bonne concentration.")
        print("Smart Desk Focus Assistant — 'q' pour quitter, "
              "'c' pour calibrer, 'p' pour basculer le téléphone manuel.")
        last = time.monotonic()
        try:
            while True:
                ok, frame = cap.read()
                if not ok:
                    break
                now = time.monotonic()
                dt = min(0.25, max(0.001, now - last))
                last = now
                frame = self.process_frame(frame, dt)
                cv2.imshow("Smart Desk Focus Assistant", frame)
                key = cv2.waitKey(1) & 0xFF
                if key == ord("q"):
                    break
                elif key == ord("c"):
                    self.calibrate()
                elif key == ord("p"):
                    self.set_manual_phone(not self._manual_phone)
                    print(f"Téléphone manuel : {'ON' if self._manual_phone else 'OFF'}")
        finally:
            cap.release()
            cv2.destroyAllWindows()
            self._log_event("info", "Surveillance arrêtée.")
            self.alerter.stop()
            if self._log_file is not None:
                self._log_file.close()
