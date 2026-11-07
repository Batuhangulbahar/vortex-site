'use strict';

// launch: the "Usage at a glance" card Vortex shows once on every start. Pure and Electron-free:
// main builds the signal from the usage store, the renderer draws it, both print the same line.

const { isFresh, windowsOf } = require('./usage');
const { clockText, windowLabel, roundPct } = require('../shared/limits-format');

const DAY_MS = 24 * 60 * 60 * 1000;

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function freshPct(w, now) {
  return w && isFresh(w, now) && finite(w.usedPct) ? roundPct(w.usedPct) : null;
}

// The one window that stands for an agent: weekly, else the first N-day window, else the 5-hour
// one (so a Codex free plan reads its 30-day window). Only fresh windows count.
function primaryWindow(agentUsage, now) {
  if (!agentUsage || typeof agentUsage !== 'object') return null;
  const fresh = (w) => (w && isFresh(w, now) && finite(w.usedPct) ? w : null);
  if (fresh(agentUsage.weekly)) return agentUsage.weekly;
  const days = windowsOf(agentUsage).find((w) => w.kind === 'days' && fresh(w));
  if (days) return days;
  if (fresh(agentUsage.fiveHour)) return agentUsage.fiveHour;
  return null;
}

// {type:'launch', claude:{fiveHour, weekly, renewsAt}, codex:{kind, windowMins, usedPct, resetsAt}|null},
// or null when neither agent has a fresh number (then nothing is shown).
function buildLaunchSignal(usage, now = Date.now()) {
  const claude = usage && usage.claude ? usage.claude : null;
  const fiveHour = claude ? freshPct(claude.fiveHour, now) : null;
  const weekly = claude ? freshPct(claude.weekly, now) : null;
  let renewsAt = null;
  if (weekly != null && finite(claude.weekly.resetsAt)) renewsAt = claude.weekly.resetsAt;
  else if (fiveHour != null && finite(claude.fiveHour.resetsAt)) renewsAt = claude.fiveHour.resetsAt;
  const cw = usage && usage.codex ? primaryWindow(usage.codex, now) : null;
  const codex = cw
    ? { kind: cw.kind, windowMins: finite(cw.windowMins) ? cw.windowMins : null, usedPct: roundPct(cw.usedPct), resetsAt: finite(cw.resetsAt) ? cw.resetsAt : null }
    : null;
  if (fiveHour == null && weekly == null && !codex) return null;
  return { type: 'launch', claude: { fiveHour, weekly, renewsAt }, codex };
}

// "Friday" / "Cuma" when the renewal is a day or more away, else the clock ("16:40").
function renewDayText(renewsAt, now, lang) {
  if (!finite(renewsAt)) return '';
  if (renewsAt - now < DAY_MS) return clockText(renewsAt, now, lang);
  try {
    return new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-GB', { weekday: 'long' }).format(new Date(renewsAt));
  } catch {
    return clockText(renewsAt, now, lang);
  }
}

// "5-hour 12% · weekly 41% · renews Friday · Codex 30-day 8%" with the given translator.
function launchLine(t, sig, lang, now = Date.now()) {
  if (!sig || typeof sig !== 'object') return '';
  const c = sig.claude || {};
  const parts = [];
  if (finite(c.fiveHour)) parts.push(t('launch.fiveHour', { pct: c.fiveHour }));
  if (finite(c.weekly)) parts.push(t('launch.weekly', { pct: c.weekly }));
  const day = renewDayText(c.renewsAt, now, lang);
  if (day) parts.push(t('launch.renews', { day }));
  const x = sig.codex;
  if (x && finite(x.usedPct)) {
    parts.push(t('launch.codex', { window: windowLabel(t, x.kind, x.windowMins), pct: roundPct(x.usedPct) }));
  }
  return parts.join(' · ');
}

module.exports = { buildLaunchSignal, launchLine, renewDayText, primaryWindow, DAY_MS };
