/*
 * counters.js — Compteurs cumulatifs Sleep / Away / Phone.
 *
 * Logique anti-faux-positifs :
 *  - événement présent  -> compteur += dt
 *  - événement absent   -> compteur -= dt * decay (décroissance douce)
 * Un clignement (0,1-0,3 s) ou une détection fugace ne peut donc jamais
 * déclencher une alerte : il faut une durée réelle au-delà du seuil.
 */
(function (global) {
  'use strict';

  function Counter(thresholdSeconds, decay) {
    this.threshold = thresholdSeconds;
    this.decay = decay === undefined ? 0.5 : decay;
    this.value = 0;
    this.alerted = false; // évite de redéclencher en boucle tant que le seuil est dépassé
  }
  Counter.prototype.setThreshold = function (seconds) {
    this.threshold = Math.max(0.1, seconds);
  };
  /** Avance le compteur. Retourne true uniquement le frame où le seuil est franchi. */
  Counter.prototype.update = function (active, dt) {
    if (active) {
      this.value += dt;
    } else {
      this.value = Math.max(0, this.value - dt * this.decay);
    }
    if (this.value >= this.threshold) {
      if (!this.alerted) { this.alerted = true; return true; }
      return false;
    }
    if (this.value < this.threshold * 0.5) this.alerted = false;
    return false;
  };
  Counter.prototype.reset = function () { this.value = 0; this.alerted = false; };
  Counter.prototype.ratio = function () {
    return this.threshold > 0 ? Math.min(1, this.value / this.threshold) : 0;
  };

  function DistractionCounters(config) {
    config = config || {};
    this.sleep = new Counter(config.sleepThreshold || 3);
    this.away = new Counter(config.awayThreshold || 4);
    this.phone = new Counter(config.phoneThreshold || 3);
  }
  DistractionCounters.prototype.update = function (state, dt) {
    return {
      sleep: this.sleep.update(!!state.sleeping, dt),
      away: this.away.update(!!state.away, dt),
      phone: this.phone.update(!!state.phone, dt)
    };
  };
  DistractionCounters.prototype.reset = function () {
    this.sleep.reset(); this.away.reset(); this.phone.reset();
  };

  global.DistractionCounters = DistractionCounters;
  global.Counter = Counter;
})(window);
