'use strict';

/**
 * Kendini onaran bağlantı bekçisi (Watchdog).
 * Arka planda Discord erişilebilirliğini izler; art arda 2 başarısızlıkta
 * sıradaki TLS parçalama stratejisine otomatik geçiş yapar.
 */
class ConnectionWatchdog {
  constructor({ checkFn, onRecover, onLog, intervalMs = 20000 }) {
    this.checkFn = checkFn;
    this.onRecover = onRecover;
    this.onLog = onLog || (() => {});
    this.intervalMs = intervalMs;
    this.timer = null;
    this.consecutiveFailures = 0;
    this.checking = false;
  }

  start() {
    this.stop();
    this.consecutiveFailures = 0;
    this.timer = setInterval(() => this._check(), this.intervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.consecutiveFailures = 0;
  }

  async _check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const ok = await this.checkFn();
      if (ok) {
        if (this.consecutiveFailures > 0) {
          this.onLog('info', 'Watchdog: Discord bağlantısı yeniden sağlıklı.');
        }
        this.consecutiveFailures = 0;
      } else {
        this.consecutiveFailures += 1;
        this.onLog('warn', `Watchdog: Discord bağlantı kontrolü başarısız (${this.consecutiveFailures}/2).`);
        if (this.consecutiveFailures >= 2) {
          this.consecutiveFailures = 0;
          await this.onRecover();
        }
      }
    } catch (err) {
      this.onLog('warn', `Watchdog hatası: ${err.message}`);
    } finally {
      this.checking = false;
    }
  }
}

module.exports = {
  ConnectionWatchdog
};
