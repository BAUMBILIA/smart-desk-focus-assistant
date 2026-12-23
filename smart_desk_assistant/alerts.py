"""Alertes progressives douces : halo (UI) -> carillon -> voix.

Côté Python, le halo lumineux est dessiné par ``ui.py`` (bordure colorée
selon le niveau). Ici, ``VoiceAlerter`` gère les niveaux sonores :

- niveau 2 : carillon doux (deux notes sinusoïdales, via le moteur audio
  du système si disponible, sinon simple journalisation) ;
- niveau 3 : message vocal pyttsx3, seulement si le mode l'autorise.

Modes : ``doux`` (aucun son), ``carillon`` (défaut), ``voix``.
La synthèse vocale tourne sur un thread dédié, avec file à un élément et
cooldowns séparés par canal (carillon / voix).
"""
from __future__ import annotations

import queue
import threading
import time
from typing import Callable, Optional

MESSAGES = {
    "sleep": "Attention, vous semblez somnolent. Redressez-vous et regardez l'écran.",
    "away": "Vous regardez ailleurs. Revenez à votre tâche.",
    "phone": "Déposez votre téléphone, il peut attendre la pause.",
    "food": "Posez cette nourriture, elle peut attendre la pause.",
    "drink": "Posez votre boisson, elle peut attendre la pause.",
    "screen": "Éteignez cet écran secondaire, gardez les yeux sur votre tâche.",
    "object": "Posez cet objet, il peut attendre la pause.",
    "posture": "Vous êtes trop près de l'écran. Reculez légèrement.",
    "wellness": "Pensez à reposer vos yeux : regardez au loin quelques secondes et buvez un verre d'eau.",
    "info": "Surveillance active.",
}

# Nom français prononcé pour chaque classe COCO distrayante (v5).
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
_FEMININE = {"pizza", "orange", "banane", "pomme", "carotte", "tasse",
             "bouteille", "télévision", "télécommande", "peluche",
             "fourchette", "cuillère"}


def message_for(kind: str, label: Optional[str] = None,
                name_fr: Optional[str] = None) -> str:
    """Phrase vocale nommant l'objet exact détecté (ex. « Posez ce livre… »)."""
    name = name_fr or (OBJECT_NAMES_FR.get(label) if label else None)
    if kind == "phone":
        return "Déposez votre téléphone, il peut attendre la pause."
    if kind in ("food", "drink", "object"):
        if not name:
            return MESSAGES.get(kind, "Posez cet objet, il peut attendre la pause.")
        verb = "Déposez" if kind == "food" else "Posez"
        article = "cette" if name in _FEMININE else "ce"
        return f"{verb} {article} {name}, il peut attendre la pause."
    if kind == "screen":
        if not name:
            return MESSAGES["screen"]
        article = "cette" if name in _FEMININE else "cet"
        return f"Éteignez {article} {name}, gardez les yeux sur votre tâche."
    return MESSAGES.get(kind, kind)

MODES = ("doux", "carillon", "voix")


class VoiceAlerter:
    """Alertes sonores progressives, non bloquantes."""

    def __init__(self, enabled: bool = True, mode: str = "carillon",
                 voice_cooldown_s: float = 10.0, chime_cooldown_s: float = 6.0,
                 on_alert: Optional[Callable[[str, str], None]] = None) -> None:
        self.mode = mode if mode in MODES else "carillon"
        if not enabled:
            self.mode = "doux"
        self.voice_cooldown_s = voice_cooldown_s
        self.chime_cooldown_s = chime_cooldown_s
        self.on_alert = on_alert
        self._last_voice: dict[str, float] = {}
        self._last_chime: dict[str, float] = {}
        self._queue: "queue.Queue[Optional[str]]" = queue.Queue(maxsize=1)
        self._thread: Optional[threading.Thread] = None
        self._engine = None
        self._start()

    def set_mode(self, mode: str) -> None:
        if mode in MODES:
            self.mode = mode

    @property
    def enabled(self) -> bool:
        return self.mode != "doux"

    # -- moteur vocal (thread dédié) -------------------------------------
    def _start(self) -> None:
        def _worker() -> None:
            try:
                import pyttsx3
                self._engine = pyttsx3.init()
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
                    self._engine.say(text)
                    self._engine.runAndWait()
                except Exception:
                    pass

        self._thread = threading.Thread(target=_worker, daemon=True, name="voice-alerts")
        self._thread.start()

    # -- carillon doux -----------------------------------------------------
    def chime(self, kind: str) -> bool:
        """Carillon discret (best-effort, via le beep système)."""
        now = time.monotonic()
        if now - self._last_chime.get(kind, -1e9) < self.chime_cooldown_s:
            return False
        self._last_chime[kind] = now
        try:
            import sys
            if sys.platform.startswith("win"):
                import winsound
                winsound.Beep(1318, 220)
                winsound.Beep(1760, 320)
                return True
        except Exception:
            pass
        # Linux/macOS : pas de beep portable garanti -> on journalise seulement.
        return False

    # -- API publique ------------------------------------------------------
    def notify(self, kind: str, level: int, message: Optional[str] = None,
               label: Optional[str] = None, name_fr: Optional[str] = None) -> str:
        """Déclenche le retour sonore du niveau. Retourne le canal utilisé.

        level 2 -> carillon (mode carillon/voix) ; level 3 -> voix (mode
        voix) ou carillon (mode carillon). Le niveau 1 (halo) est visuel
        et géré par l'UI. ``label``/``name_fr`` nomment l'objet exact pour
        les distractions par objet (téléphone, pizza, livre…).
        """
        text = message or message_for(kind, label, name_fr)
        channel = "visuel"
        if level >= 2 and self.mode in ("carillon", "voix"):
            if self.chime(kind):
                channel = "carillon"
        if level >= 3:
            now = time.monotonic()
            if self.mode == "voix" and now - self._last_voice.get(kind, -1e9) >= self.voice_cooldown_s:
                self._last_voice[kind] = now
                if self.on_alert is not None:
                    self.on_alert(kind, text)
                try:
                    self._queue.put_nowait(text)
                except queue.Full:
                    try:
                        self._queue.get_nowait()
                        self._queue.put_nowait(text)
                    except queue.Empty:
                        pass
                return "voix"
            if self.on_alert is not None:
                self.on_alert(kind, text)
        return channel

    def alert(self, kind: str, message: Optional[str] = None) -> bool:
        """Compatibilité : alerte complète (niveau 3)."""
        self.notify(kind, 3, message)
        return True

    def speak(self, text: str) -> None:
        if self.mode != "voix":
            return
        try:
            self._queue.put_nowait(text)
        except queue.Full:
            pass

    def stop(self) -> None:
        if self._thread is not None:
            try:
                self._queue.put_nowait(None)
            except queue.Full:
                pass
            self._thread.join(timeout=1.0)
            self._thread = None
