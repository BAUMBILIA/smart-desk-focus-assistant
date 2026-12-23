"""Alertes vocales non bloquantes via pyttsx3.

La synthèse vocale est notoirement lente et bloquante si on l'appelle
directement dans la boucle vidéo : elle tourne donc sur un thread dédié,
avec une file d'attente à un seul élément (on ne parle que de la dernière
alerte) et un cooldown par type d'alerte.
"""
from __future__ import annotations

import queue
import threading
import time
from typing import Callable, Optional

MESSAGES = {
    "sleep": "Attention, vous semblez somnolent. Redressez-vous et regardez l'écran.",
    "away": "Vous regardez ailleurs. Revenez à votre tâche.",
    "phone": "Posez ce téléphone !",
    "info": "Surveillance active.",
}


class VoiceAlerter:
    """Parle en arrière-plan, sans jamais bloquer la boucle vidéo."""

    def __init__(self, enabled: bool = True, cooldown_s: float = 8.0,
                 on_alert: Optional[Callable[[str, str], None]] = None) -> None:
        self.enabled = enabled
        self.cooldown_s = cooldown_s
        self.on_alert = on_alert
        self._last_spoken: dict[str, float] = {}
        self._queue: "queue.Queue[str]" = queue.Queue(maxsize=1)
        self._thread: Optional[threading.Thread] = None
        self._engine = None
        if self.enabled:
            self._start()

    # -- moteur vocal (thread dédié) -------------------------------------
    def _start(self) -> None:
        def _worker() -> None:
            try:
                import pyttsx3  # import paresseux : le module reste testable sans pyttsx3
                engine = pyttsx3.init()
                self._engine = engine
            except Exception:
                self._engine = None
                return
            while True:
                try:
                    text = self._queue.get(timeout=0.5)
                except queue.Empty:
                    continue
                if text is None:
                    break
                try:
                    engine.say(text)
                    engine.runAndWait()
                except Exception:
                    pass

        self._thread = threading.Thread(target=_worker, daemon=True, name="voice-alerts")
        self._thread.start()

    # -- API publique ------------------------------------------------------
    def alert(self, kind: str, message: Optional[str] = None) -> bool:
        """Déclenche l'alerte si le cooldown est écoulé. Retourne True si émise."""
        now = time.monotonic()
        if now - self._last_spoken.get(kind, -1e9) < self.cooldown_s:
            return False
        self._last_spoken[kind] = now
        text = message or MESSAGES.get(kind, kind)
        if self.on_alert is not None:
            self.on_alert(kind, text)
        if not self.enabled:
            return True
        # File à un élément : on remplace l'ancien message en attente.
        try:
            self._queue.put_nowait(text)
        except queue.Full:
            try:
                self._queue.get_nowait()
                self._queue.put_nowait(text)
            except queue.Empty:
                pass
        return True

    def speak(self, text: str) -> None:
        """Parle immédiatement (hors cooldown), ex. message de bienvenue."""
        if not self.enabled:
            return
        try:
            self._queue.put_nowait(text)
        except queue.Full:
            pass

    def set_enabled(self, enabled: bool) -> None:
        self.enabled = enabled
        if enabled and self._thread is None:
            self._start()

    def stop(self) -> None:
        if self._thread is not None:
            try:
                self._queue.put_nowait(None)  # type: ignore[arg-type]
            except queue.Full:
                pass
            self._thread.join(timeout=1.0)
            self._thread = None
