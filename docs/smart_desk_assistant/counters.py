"""Compteurs cumulatifs Sleep / Away / Phone.

Logique anti-faux-positifs :

- événement présent  -> compteur += dt
- événement absent   -> compteur -= dt * decay (décroissance douce)

Un clignement (0,1-0,3 s) ou une détection fugace ne peut donc jamais
déclencher une alerte : il faut une durée réelle au-delà du seuil.
"""
from __future__ import annotations

from dataclasses import dataclass


class Counter:
    """Compteur cumulatif à seuil, avec décrémentation progressive."""

    def __init__(self, threshold_seconds: float, decay: float = 0.5) -> None:
        self.threshold = max(0.1, float(threshold_seconds))
        self.decay = decay
        self.value = 0.0
        self._alerted = False

    def set_threshold(self, seconds: float) -> None:
        self.threshold = max(0.1, float(seconds))

    def update(self, active: bool, dt: float) -> bool:
        """Avance le compteur.

        Retourne True uniquement sur la frame où le seuil est franchi
        (front montant), pour ne déclencher l'alerte qu'une seule fois.
        """
        if active:
            self.value += dt
        else:
            self.value = max(0.0, self.value - dt * self.decay)

        if self.value >= self.threshold:
            if not self._alerted:
                self._alerted = True
                return True
            return False
        if self.value < self.threshold * 0.5:
            self._alerted = False
        return False

    @property
    def ratio(self) -> float:
        """0..1 : progression vers le seuil d'alerte."""
        return min(1.0, self.value / self.threshold) if self.threshold > 0 else 0.0

    def reset(self) -> None:
        self.value = 0.0
        self._alerted = False


@dataclass
class DistractionState:
    sleeping: bool = False
    away: bool = False
    phone: bool = False


@dataclass
class AlertFired:
    sleep: bool = False
    away: bool = False
    phone: bool = False


class DistractionCounters:
    """Les trois compteurs de distraction, mis à jour en une passe."""

    def __init__(self, sleep_threshold_s: float = 3.0,
                 away_threshold_s: float = 4.0,
                 phone_threshold_s: float = 3.0) -> None:
        self.sleep = Counter(sleep_threshold_s)
        self.away = Counter(away_threshold_s)
        self.phone = Counter(phone_threshold_s)

    def update(self, state: DistractionState, dt: float) -> AlertFired:
        return AlertFired(
            sleep=self.sleep.update(state.sleeping, dt),
            away=self.away.update(state.away, dt),
            phone=self.phone.update(state.phone, dt),
        )

    def reset(self) -> None:
        self.sleep.reset()
        self.away.reset()
        self.phone.reset()
