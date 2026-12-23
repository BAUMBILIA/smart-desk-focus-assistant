"""FocusAssistant — orchestration complète de la surveillance.

Fonctionnalités :
- MediaPipe Face Mesh (visage/yeux) sur chaque image ;
- YOLOv8 (téléphone + nourriture) sur thread séparé, frame skipping ;
- compteurs cumulatifs Sleep/Away/Phone/Posture anti-faux-positifs ;
- alertes progressives : halo UI -> carillon -> voix (mode réglable) ;
- calibration automatique silencieuse (3 s) : seuil EAR personnel +
  posture neutre (yaw/pitch de référence) ;
- comptage des clignements + rappel bien-être 20-20-20 ;
- journal CSV des événements.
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
from .counters import Counter, DistractionCounters, DistractionState
from .ear import (EARSmoother, LEFT_EYE_INDICES, RIGHT_EYE_INDICES,
                  calibrate_threshold, compute_ear)
from .gaze import estimate_distance_cm, estimate_head_pose, is_looking_away
from .phone_detector import PhoneDetector
from .ui import draw_eye_points, draw_hud, draw_phone_boxes


class FocusAssistant:
    """Assistant de concentration temps réel (webcam)."""

    def __init__(self, config: Optional[FocusConfig] = None) -> None:
        self.config = config or FocusConfig()
        cfg = self.config

        self._face_mesh = self._create_face_mesh()
        self.phone_detector = PhoneDetector(
            model_path=cfg.yolo_model,
            every_n_frames=cfg.yolo_every_n_frames,
            phone_class_id=cfg.phone_class_id,
            confidence=getattr(cfg, "phone_confidence", 0.35),
        )

        self.counters = DistractionCounters(
            sleep_threshold_s=cfg.sleep_threshold_s,
            away_threshold_s=cfg.away_threshold_s,
            phone_threshold_s=cfg.phone_threshold_s,
        )
        self.posture_counter = Counter(getattr(cfg, "posture_threshold_s", 5.0))
        self.ear_smoother = EARSmoother(cfg.ear_smoothing_window)
        self.ear_threshold = cfg.ear_threshold
        self.yaw_neutral = 0.0
        self.pitch_neutral = 0.0
        self.alerter = VoiceAlerter(
            enabled=cfg.voice_enabled,
            mode=getattr(cfg, "alert_mode", "carillon"),
            voice_cooldown_s=cfg.voice_cooldown_s,
            on_alert=self._on_alert)
        self._events: list[dict] = []
        self._frame_count = 0
        self._calibrating = False
        self._calib_samples: list[float] = []
        self._calib_yaw: list[float] = []
        self._calib_pitch: list[float] = []
        self._calib_ends_at = 0.0
        self._manual_phone = False
        self._manual_food = False
        # Bien-être 20-20-20
        self._eyes_closed = False
        self._blink_count = 0
        self._blink_window_start = time.monotonic()
        self._blinks_per_min = 0
        self._last_wellness = 0.0
        self._log_file = None
        self._log_writer = None
        if cfg.log_events:
            self._open_log()

    # ------------------------------------------------------------------
    @staticmethod
    def _create_face_mesh():
        import mediapipe as mp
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
    def calibrate(self, duration_s: float = 3.0) -> None:
        """Calibration automatique silencieuse (EAR + posture neutre)."""
        self._calibrating = True
        self._calib_samples = []
        self._calib_yaw = []
        self._calib_pitch = []
        self._calib_ends_at = time.monotonic() + duration_s
        print("Calibration automatique (3 s)… gardez les yeux ouverts, "
              "posture naturelle face à l'écran.")

    def set_manual_phone(self, present: bool) -> None:
        self._manual_phone = present

    def set_manual_food(self, present: bool) -> None:
        self._manual_food = present

    # ------------------------------------------------------------------
    def _halo_level(self, sleeping: bool, away: bool, phone: bool,
                    too_close: bool) -> int:
        """Niveau de halo 0..3 selon la progression vers les seuils."""
        ratios = [0.0]
        if sleeping:
            ratios.append(self.counters.sleep.ratio)
        if away:
            ratios.append(self.counters.away.ratio)
        if phone:
            ratios.append(self.counters.phone.ratio)
        if too_close:
            ratios.append(self.posture_counter.ratio)
        r = max(ratios)
        if r >= 1.0:
            return 3
        if r >= 0.6:
            return 2
        if r > 0.05:
            return 1
        return 0

    def process_frame(self, frame: np.ndarray, dt: float) -> np.ndarray:
        """Traite une image BGR, retourne l'image annotée pour l'affichage."""
        self._frame_count += 1
        cfg = self.config

        # 1) Objets distrayants (YOLOv8, thread séparé) : téléphone, nourriture,
        # boissons, écrans secondaires, objets du bureau.
        auto_detected = self.phone_detector.update(frame)
        kind = self.phone_detector.kind
        phone_present = (auto_detected and kind == "phone") or self._manual_phone
        food_present = (auto_detected and kind == "food") or self._manual_food
        phone_distraction = phone_present or food_present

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
        distance_cm = None
        too_close = False
        if landmarks is not None:
            ear = self.ear_smoother.push(compute_ear(landmarks))
            pose = estimate_head_pose(landmarks)
            sleeping = ear is not None and ear < self.ear_threshold
            away = is_looking_away(pose, cfg.yaw_max_deg, cfg.pitch_max_deg,
                                   self.yaw_neutral, self.pitch_neutral)
            distance_cm = estimate_distance_cm(landmarks)
            too_close = distance_cm is not None and distance_cm < getattr(cfg, "posture_distance_cm", 45.0)
            draw_eye_points(frame, landmarks,
                            [LEFT_EYE_INDICES, RIGHT_EYE_INDICES])

        # 3) Calibration automatique (3 s) : EAR + posture neutre
        if self._calibrating:
            if ear is not None:
                self._calib_samples.append(ear)
            if pose is not None:
                self._calib_yaw.append(pose.yaw_deg)
                self._calib_pitch.append(pose.pitch_deg)
            if time.monotonic() >= self._calib_ends_at:
                self._calibrating = False
                self.ear_threshold = calibrate_threshold(
                    self._calib_samples,
                    factor=cfg.calibration_factor,
                    fallback=self.ear_threshold)
                if len(self._calib_yaw) >= 3:
                    self.yaw_neutral = float(np.median(self._calib_yaw))
                    self.pitch_neutral = float(np.median(self._calib_pitch))
                print(f"Calibration terminée : seuil EAR = {self.ear_threshold:.2f}, "
                      f"posture neutre yaw {self.yaw_neutral:.0f}° / pitch {self.pitch_neutral:.0f}°")

        # 4) Comptage des clignements + rappel 20-20-20
        closed_now = ear is not None and ear < self.ear_threshold * 0.85
        if self._eyes_closed and not closed_now:
            self._blink_count += 1
        self._eyes_closed = closed_now
        elapsed = time.monotonic() - self._blink_window_start
        if elapsed >= 30:
            self._blinks_per_min = round(self._blink_count / (elapsed / 60))
            self._blink_count = 0
            self._blink_window_start = time.monotonic()
            if (self._blinks_per_min > 0 and self._blinks_per_min < 12
                    and time.monotonic() - self._last_wellness > 300):
                self._last_wellness = time.monotonic()
                self.alerter.notify("wellness", 2)
                self._log_event("wellness",
                                f"Clignements faibles ({self._blinks_per_min}/min) : règle 20-20-20 conseillée.")

        # 5) Compteurs cumulatifs + alertes progressives
        fired = self.counters.update(
            DistractionState(sleeping=sleeping, away=away, phone=phone_distraction), dt)
        fired_posture = self.posture_counter.update(too_close, dt)

        def level2(kind: str, counter) -> None:
            if counter.ratio >= 0.6 and counter.value < counter.threshold:
                self.alerter.notify(kind, 2)

        if sleeping:
            level2("sleep", self.counters.sleep)
        if away:
            level2("away", self.counters.away)
        if phone_distraction:
            level2("phone" if phone_present else "food", self.counters.phone)
        if too_close:
            level2("posture", self.posture_counter)

        if fired.sleep:
            self.alerter.notify("sleep", 3)
        if fired.away:
            self.alerter.notify("away", 3)
        if fired.phone:
            obj_kind = "object"
            if auto_detected and kind:
                obj_kind = kind
            elif phone_present:
                obj_kind = "phone"
            elif food_present:
                obj_kind = "food"
            label = getattr(self.phone_detector, "label", None)
            name_fr = getattr(self.phone_detector, "name_fr", None)
            self.alerter.notify(obj_kind, 3, label=label, name_fr=name_fr)
        if fired_posture:
            self.alerter.notify("posture", 3)

        # 6) HUD (halo = bordure colorée selon le niveau)
        if landmarks is None:
            state_label = "Aucun visage"
        elif sleeping:
            state_label = "Somnolence"
        elif phone_distraction:
            state_label = "Téléphone/nourriture"
        elif away:
            state_label = "Regard ailleurs"
        elif too_close:
            state_label = "Trop près de l'écran"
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
            alert_active=sleeping or away or phone_distraction or too_close,
            halo_level=self._halo_level(sleeping, away, phone_distraction, too_close),
        )
        if phone_distraction and self.phone_detector.detections:
            draw_phone_boxes(
                frame,
                [d.box for d in self.phone_detector.detections],
                label="DISTRACTION DETECTEE")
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
        self.alerter.notify("info", 3, "Surveillance active. Bonne concentration.")
        print("Smart Desk Focus Assistant — 'q' quitter, 'c' recalibrer (3 s), "
              "'p' téléphone manuel, 'f' nourriture manuelle.")
        self.calibrate(3.0)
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
                    self.calibrate(3.0)
                elif key == ord("p"):
                    self.set_manual_phone(not self._manual_phone)
                    print(f"Téléphone manuel : {'ON' if self._manual_phone else 'OFF'}")
                elif key == ord("f"):
                    self.set_manual_food(not self._manual_food)
                    print(f"Nourriture manuelle : {'ON' if self._manual_food else 'OFF'}")
        finally:
            cap.release()
            cv2.destroyAllWindows()
            self._log_event("info", "Surveillance arrêtée.")
            self.alerter.stop()
            if self._log_file is not None:
                self._log_file.close()
