'use strict';
// pace: the estimate of how the weekly (or the only) limit window is being used, and the per-day
// consumption for the 7-day chart. Pure arithmetic on the samples usage-history.js keeps. Shared by
// the renderer (<script>, exposes window.VortexPace) and main / the tests (require). No Electron,
// no DOM, no text: the renderer turns the verdict into words.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexPace = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const MIN_ELAPSED_MS = 6 * 60 * 60 * 1000; // the window must be this old before a pace is given
  const MIN_SPAN_MS = 6 * 60 * 60 * 1000; // samples this far apart give a real rate, closer ones fall back
  const SAME_WINDOW_MS = 60 * 1000; // two reset times this close belong to the same window
  const VERDICTS = ['fits', 'runsOut', 'unknown'];

  function finite(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  // The local calendar date of a moment, never the UTC one.
  function localDateKey(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function sameReset(a, b) {
    if (a == null || b == null) return a == null && b == null;
    return Math.abs(a - b) <= SAME_WINDOW_MS;
  }

  function cleanSamples(samples) {
    return (Array.isArray(samples) ? samples : [])
      .filter((s) => s && typeof s === 'object' && finite(s.t) && finite(s.usedPct))
      .map((s) => ({ t: s.t, usedPct: s.usedPct, resetsAt: finite(s.resetsAt) ? s.resetsAt : null }))
      .sort((a, b) => a.t - b.t);
  }

  function unknown(w) {
    return {
      kind: w && typeof w.kind === 'string' ? w.kind : null,
      windowMins: w && finite(w.windowMins) ? w.windowMins : null,
      resetsAt: w && finite(w.resetsAt) ? w.resetsAt : null,
      verdict: 'unknown',
      ratePerDay: null,
      sparePct: null,
      runsOutAt: null
    };
  }

  // Always "at this pace", never a promise: the average %/day since the window started (the two
  // outermost samples when they are 6 h apart, else the window's own average), projected to the
  // reset time. 'unknown' with fewer than two samples or in the first 6 h of a window.
  function estimatePace(samples, w, now) {
    const base = unknown(w);
    if (!w || !finite(w.resetsAt) || !finite(w.windowMins) || w.resetsAt <= now) return base;
    const S = cleanSamples(samples).filter((s) => sameReset(s.resetsAt, w.resetsAt));
    const windowStart = w.resetsAt - w.windowMins * 60000;
    const elapsed = now - windowStart;
    if (S.length < 2 || elapsed < MIN_ELAPSED_MS) return base;
    const first = S[0];
    const last = S[S.length - 1];
    let ratePerDay;
    if (last.t - first.t >= MIN_SPAN_MS) ratePerDay = (last.usedPct - first.usedPct) / (last.t - first.t) * DAY_MS;
    else ratePerDay = last.usedPct / elapsed * DAY_MS;
    if (ratePerDay <= 0) {
      return { ...base, verdict: 'fits', ratePerDay, sparePct: Math.round(100 - last.usedPct) };
    }
    const projected = last.usedPct + ratePerDay * (w.resetsAt - last.t) / DAY_MS;
    if (projected < 100) {
      return { ...base, verdict: 'fits', ratePerDay, sparePct: Math.round(100 - projected) };
    }
    const raw = last.t + (100 - last.usedPct) / ratePerDay * DAY_MS;
    const runsOutAt = Math.round(Math.min(w.resetsAt, Math.max(now, raw)));
    return { ...base, verdict: 'runsOut', ratePerDay, runsOutAt };
  }

  // The last `days` local days ending today, oldest first. Per day: the samples of the window with
  // the latest reset time seen that day (the post-reset part when a reset fell on it), max − min of
  // their usedPct, never below 0. `empty` marks a day without samples.
  function dailyUsage(samples, now, days) {
    const count = finite(days) && days > 0 ? Math.round(days) : 7;
    const S = cleanSamples(samples);
    const byDay = new Map();
    for (const s of S) {
      const key = localDateKey(s.t);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(s);
    }
    const out = [];
    const today = new Date(now);
    for (let i = count - 1; i >= 0; i -= 1) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const key = localDateKey(d.getTime());
      const list = byDay.get(key) || [];
      if (!list.length) {
        out.push({ day: key, pct: 0, empty: true });
        continue;
      }
      // Group by window; keep the group whose reset time is the latest (null sorts first).
      const groups = [];
      for (const s of list) {
        let g = groups.find((x) => sameReset(x.resetsAt, s.resetsAt));
        if (!g) {
          g = { resetsAt: s.resetsAt, list: [] };
          groups.push(g);
        }
        g.list.push(s);
      }
      groups.sort((a, b) => (b.resetsAt == null ? -Infinity : b.resetsAt) - (a.resetsAt == null ? -Infinity : a.resetsAt));
      const pick = groups[0].list;
      let max = -Infinity;
      let min = Infinity;
      for (const s of pick) {
        if (s.usedPct > max) max = s.usedPct;
        if (s.usedPct < min) min = s.usedPct;
      }
      out.push({ day: key, pct: Math.max(0, Math.round((max - min) * 10) / 10), empty: false });
    }
    return out;
  }

  // The one window an agent's pace and chart follow: the weekly one, else the first N-day one
  // (a free Codex plan has only a 30-day window), else the 5-hour one.
  function primaryWindow(agentUsage) {
    if (!agentUsage || typeof agentUsage !== 'object') return null;
    const ok = (w) => w && typeof w === 'object' && finite(w.usedPct) ? w : null;
    if (ok(agentUsage.weekly)) return agentUsage.weekly;
    const other = Array.isArray(agentUsage.other) ? agentUsage.other : [];
    const days = other.find((w) => ok(w) && w.kind === 'days');
    if (days) return days;
    if (ok(agentUsage.fiveHour)) return agentUsage.fiveHour;
    return null;
  }

  function primarySeriesKind(agentUsage) {
    const w = primaryWindow(agentUsage);
    return w ? w.kind : null;
  }

  return { estimatePace, dailyUsage, primaryWindow, primarySeriesKind, localDateKey, VERDICTS, DAY_MS, SAME_WINDOW_MS };
});
