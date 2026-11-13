'use strict';
// battery: the pure model behind the battery glyph on the closed pill and the Home chip. It turns a
// BatteryManager-like object (navigator.getBattery()) into a plain reading, decides when the level
// crosses the low (20 %) and critical (10 %) thresholds, and picks the glyph colour. Shared by the
// renderer (<script>, exposes window.VortexBattery) and the tests (require). No Electron, no DOM.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexBattery = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const LOW_PCT = 20;
  const CRITICAL_PCT = 10;
  // battery: a threshold may fire again once the level is this many points above it (or on charge).
  const REARM_PCT = 3;

  function isObj(v) {
    return v !== null && typeof v === 'object';
  }

  // A plain reading { pct, charging }, or null when there is nothing to show. Chromium reports a PC
  // without a battery as charging, full, chargingTime 0 and dischargingTime Infinity; a full laptop
  // on AC looks the same, so both hide.
  function readBattery(m) {
    if (!isObj(m)) return null;
    const level = m.level;
    if (typeof level !== 'number' || !Number.isFinite(level) || level < 0 || level > 1) return null;
    const charging = m.charging === true;
    if (charging && level >= 0.995 && m.chargingTime === 0 && m.dischargingTime === Infinity) return null;
    return { pct: Math.round(level * 100), charging };
  }

  function validReading(r) {
    return isObj(r) && Number.isFinite(r.pct);
  }

  // The threshold crossings as a pure reducer. armed = { low, critical } (true = may fire). Returns
  // the next armed state and the strip colour to show ('amber' | 'red' | null). A drop straight
  // below 10 % fires red only, once; charging or a reading of null re-arms both.
  function batteryAlert(armed, reading) {
    const a = {
      low: !isObj(armed) || armed.low !== false,
      critical: !isObj(armed) || armed.critical !== false
    };
    if (!validReading(reading) || reading.charging === true) {
      return { armed: { low: true, critical: true }, color: null };
    }
    const pct = reading.pct;
    let color = null;
    if (pct <= CRITICAL_PCT && a.critical) {
      color = 'red';
      a.critical = false;
      a.low = false;
    } else if (pct <= LOW_PCT && a.low) {
      color = 'amber';
      a.low = false;
    }
    if (pct > LOW_PCT + REARM_PCT) a.low = true;
    if (pct > CRITICAL_PCT + REARM_PCT) a.critical = true;
    return { armed: a, color };
  }

  // The glyph colour class: 'ok' while charging, else by the same thresholds.
  function batteryLevelClass(reading) {
    if (!validReading(reading) || reading.charging === true) return 'ok';
    if (reading.pct <= CRITICAL_PCT) return 'critical';
    if (reading.pct <= LOW_PCT) return 'low';
    return 'ok';
  }

  return { LOW_PCT, CRITICAL_PCT, REARM_PCT, readBattery, batteryAlert, batteryLevelClass };
});
