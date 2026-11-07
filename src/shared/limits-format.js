'use strict';
// limits: text and levels for the usage limits (Limits page, pill badge, limit pill, session cards).
// Shared by the renderer (<script>, exposes window.VortexLimitsFormat) and the tests (require).
// No Electron, no DOM. Functions that produce visible text take the renderer's `t(key, params)` so
// every word still comes from the locale files; `lang` only picks number and date conventions.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VortexLimitsFormat = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const WEEKDAY_MS = 6 * DAY_MS; // a weekday name is unambiguous up to six days ahead
  const KIND_ORDER = ['fiveHour', 'weekly', 'days', 'spend'];
  const DEFAULT_THRESHOLDS = [60, 80, 90];

  function finite(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  // 0..100, whole numbers (the sources may send fractions).
  function roundPct(pct) {
    if (!finite(pct)) return 0;
    return Math.min(100, Math.max(0, Math.round(pct)));
  }

  // "64%" in English, "%64" in Turkish.
  function pctText(pct, lang) {
    const n = roundPct(pct);
    return lang === 'tr' ? '%' + n : n + '%';
  }

  function validThresholds(list) {
    return Array.isArray(list) && list.length === 3 &&
      list.every((n, i) => Number.isInteger(n) && n >= 5 && n <= 100 && (i === 0 || n > list[i - 1]));
  }

  // 0 below the first threshold, then 1 (yellow), 2 (orange), 3 (red). Judged on the rounded value
  // so the colour always matches the number on screen.
  function levelFor(pct, thresholds) {
    const list = validThresholds(thresholds) ? thresholds : DEFAULT_THRESHOLDS;
    const n = roundPct(pct);
    let level = 0;
    list.forEach((t, i) => {
      if (n >= t) level = i + 1;
    });
    return level;
  }

  function dayCount(windowMins) {
    return Math.max(1, Math.round((finite(windowMins) ? windowMins : 1440) / 1440));
  }

  // "5-hour", "Weekly", "30-day", "Spend limit".
  function windowLabel(t, kind, windowMins) {
    if (kind === 'fiveHour') return t('limits.window.fiveHour');
    if (kind === 'weekly') return t('limits.window.weekly');
    if (kind === 'spend') return t('limits.window.spend');
    return t('limits.window.days', { n: dayCount(windowMins) });
  }

  // "42 min" / "2 h 18 min" (dur.min / dur.hm). A running minute counts as a whole one for a
  // countdown (ceil) and not at all for elapsed time (floor).
  function durationText(t, ms, opts) {
    const o = opts || {};
    const mins = Math.max(0, (o.ceil ? Math.ceil : Math.floor)((finite(ms) ? ms : 0) / 60000));
    if (mins < 60) return t('dur.min', { n: o.ceil ? Math.max(1, mins) : mins });
    return t('dur.hm', { h: Math.floor(mins / 60), m: mins % 60 });
  }

  function hhmm(date) {
    return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
  }

  function intlLocale(lang) {
    return lang === 'tr' ? 'tr-TR' : 'en-GB';
  }

  // "16:40" within the next 24 hours, "Wed 16:40" / "Çar 16:40" within six days, and the date after
  // that ("22 Nov 14:32" / "22 Kas 14:32"), so a reset weeks away never reads as this week's.
  function clockText(at, now, lang) {
    if (!finite(at)) return '';
    const d = new Date(at);
    const hm = hhmm(d);
    if (at - now < DAY_MS) return hm;
    const opts = at - now < WEEKDAY_MS ? { weekday: 'short' } : { day: 'numeric', month: 'short' };
    try {
      const day = new Intl.DateTimeFormat(intlLocale(lang), opts).format(d).replace(/\.$/, '').replace(/,/g, '');
      return day + ' ' + hm;
    } catch {
      return hm;
    }
  }

  // When a window resets: "resets in 2 h 18 min" under 24 h, "resets Wed 16:40" after that,
  // "Reset, waiting for new data" once it has passed, '' when the source gave no time.
  function resetText(t, resetsAt, now, lang) {
    if (!finite(resetsAt)) return '';
    const left = resetsAt - now;
    if (left <= 0) return t('limits.reset');
    if (left < DAY_MS) return t('limits.resetsIn', { time: durationText(t, left, { ceil: true }) });
    return t('limits.resetsAt', { date: clockText(resetsAt, now, lang) });
  }

  // Short countdown for the limit pill: "2 h 18 min", or the clock text after 24 h.
  function resetShort(t, resetsAt, now, lang) {
    if (!finite(resetsAt) || resetsAt <= now) return '';
    if (resetsAt - now < DAY_MS) return durationText(t, resetsAt - now, { ceil: true });
    return clockText(resetsAt, now, lang);
  }

  // renew: a short remaining-time text, rounded up to the minute: "12 min", "2 h 18 min", "2 h",
  // "2 d 4 h", "2 d". '' when nothing is left.
  function relativeText(t, ms) {
    if (!finite(ms) || ms <= 0) return '';
    const mins = Math.max(1, Math.ceil(ms / 60000));
    if (mins < 60) return t('dur.min', { n: mins });
    if (mins < 1440) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m > 0 ? t('dur.hm', { h, m }) : t('dur.h', { h });
    }
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    return h > 0 ? t('dur.dh', { d, h }) : t('dur.d', { d });
  }

  // renew: the Limits page line, absolute and relative: "Renews Mon 09:00 · in 2 d 4 h",
  // "Renews 16:40 · in 2 h 18 min"; "Reset, waiting for new data" once past; '' without a time.
  function renewText(t, resetsAt, now, lang) {
    if (!finite(resetsAt)) return '';
    if (resetsAt <= now) return t('limits.reset');
    return t('limits.renewsAt', { date: clockText(resetsAt, now, lang) }) + ' · ' +
      t('limits.renewsIn', { time: relativeText(t, resetsAt - now) });
  }

  // renew: the fresh window with the soonest renewal across both agents (ties: Claude first, then
  // the display order), as { agent, window }; null when no window has a time.
  function nearestRenewal(usage, now) {
    let best = null;
    if (!usage || typeof usage !== 'object') return null;
    for (const agent of ['claude', 'codex']) {
      for (const w of orderedWindows(usage[agent])) {
        if (!finite(w.resetsAt) || w.resetsAt <= now) continue;
        if (!best || w.resetsAt < best.window.resetsAt) best = { agent, window: w };
      }
    }
    return best;
  }

  // renew: the window's name inside a sentence ("Weekly limit renews in 2 days"). Today the same
  // as the label; kept apart so a lower-case form can differ later.
  function windowPhrase(t, kind, windowMins) {
    return windowLabel(t, kind, windowMins);
  }

  // "just now" / "5 min ago" / "2 h ago".
  function ageText(t, at, now) {
    if (!finite(at)) return '';
    const mins = Math.floor(Math.max(0, now - at) / 60000);
    if (mins < 1) return t('limits.justNow');
    if (mins < 60) return t('limits.minAgo', { n: mins });
    return t('limits.hoursAgo', { n: Math.floor(mins / 60) });
  }

  // "$1.80" -> card.cost {cost}: "1.80" in English, "1,80" in Turkish.
  function costText(t, usd, lang) {
    if (!finite(usd) || usd < 0) return '';
    const fixed = usd.toFixed(2);
    return t('card.cost', { cost: lang === 'tr' ? fixed.replace('.', ',') : fixed });
  }

  // A window is shown as "reset" once its reset time has passed.
  function isPast(w, now) {
    return Boolean(w) && finite(w.resetsAt) && w.resetsAt <= now;
  }

  // The windows of one agent in display order: 5-hour, weekly, N-day, spend.
  function orderedWindows(agentUsage) {
    if (!agentUsage || typeof agentUsage !== 'object') return [];
    const all = [agentUsage.fiveHour, agentUsage.weekly, ...(Array.isArray(agentUsage.other) ? agentUsage.other : [])]
      .filter((w) => w && typeof w === 'object' && finite(w.usedPct));
    return all
      .map((w, i) => ({ w, i, k: KIND_ORDER.indexOf(w.kind) < 0 ? 2 : KIND_ORDER.indexOf(w.kind) }))
      .sort((a, b) => a.k - b.k || (a.w.windowMins || 0) - (b.w.windowMins || 0) || a.i - b.i)
      .map((x) => x.w);
  }

  // The key a window is known by on the Limits page and in alerts: "claude:fiveHour:300".
  function windowKey(agent, kind, windowMins) {
    return agent + ':' + kind + ':' + (finite(windowMins) ? windowMins : 'none');
  }

  // Feature 7: the first non-empty lines of an agent's last message, without leading Markdown
  // markers (#, >, -, *, numbered lists) or backticks, joined into at most `max` characters.
  function previewText(message, max) {
    const limit = finite(max) && max > 1 ? max : 160;
    const lines = String(message == null ? '' : message)
      .split(/\r?\n/)
      .map((line) => line
        .replace(/`+/g, '')
        .replace(/^\s*(?:(?:[#>*-]|\d+[.)])\s*)+/, '')
        .replace(/\*\*|__/g, '')
        .replace(/\s+/g, ' ')
        .trim())
      .filter(Boolean);
    let out = '';
    for (const line of lines) {
      out = out ? out + ' ' + line : line;
      if (out.length >= limit) break;
    }
    return out.length > limit ? out.slice(0, limit - 1).trimEnd() + '…' : out;
  }

  // countdown: "2d 4h" / "2g 4sa" from a day up ("2d" when the hours are 0), "1h 12m" / "1sa 12dk"
  // under a day ("12m" / "12dk" under an hour); rounded up to the minute, never below one.
  function compactDuration(t, ms) {
    const mins = Math.max(1, Math.ceil((finite(ms) ? ms : 0) / 60000));
    if (mins >= 1440) {
      const d = Math.floor(mins / 1440);
      const h = Math.floor((mins % 1440) / 60);
      return h ? t('dur.cdh', { d, h }) : t('dur.cd', { d });
    }
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h ? t('dur.chm', { h, m }) : t('dur.cm', { m });
  }

  // countdown: the window the closed pill counts down to: the fresh Claude 5-hour window, else the
  // Claude weekly one, else whichever renewal is nearest; null when nothing has a reset time.
  function countdownWindow(usage, now) {
    const c = usage && usage.claude;
    const fresh = (w) => Boolean(w) && finite(w.usedPct) && finite(w.resetsAt) && w.resetsAt > now;
    if (c && fresh(c.fiveHour)) return { agent: 'claude', window: c.fiveHour };
    if (c && fresh(c.weekly)) return { agent: 'claude', window: c.weekly };
    return nearestRenewal(usage, now);
  }

  // countdown: "5h 1h 12m" / "5s 1sa 12dk", "7d 2d 4h" / "7g 2g 4sa", "30d 20d 3h" / "30g 20g 3sa";
  // '' when no window has a reset time. `lang` is accepted like the other texts (numbers only).
  function countdownText(t, usage, now, lang) { // eslint-disable-line no-unused-vars
    const hit = countdownWindow(usage, now);
    if (!hit) return '';
    const w = hit.window;
    const compact = compactDuration(t, w.resetsAt - now);
    if (w.kind === 'fiveHour') return t('pill.cdFive') + ' ' + compact;
    if (w.kind === 'weekly') return t('pill.cdWeek') + ' ' + compact;
    return t('pill.cdDays', { n: dayCount(w.windowMins) }) + ' ' + compact;
  }

  // countdown: the spoken form for screen readers, "Weekly limit renews in 2d 4h"; '' when none.
  function countdownLabel(t, usage, now) {
    const hit = countdownWindow(usage, now);
    if (!hit) return '';
    const w = hit.window;
    const left = w.resetsAt - now;
    const time = left < DAY_MS ? durationText(t, left, { ceil: true }) : compactDuration(t, left);
    return t('pill.countdownLabel', { window: windowLabel(t, w.kind, w.windowMins), time });
  }

  return {
    DEFAULT_THRESHOLDS,
    roundPct,
    pctText,
    validThresholds,
    levelFor,
    windowLabel,
    durationText,
    clockText,
    resetText,
    resetShort,
    relativeText,
    renewText,
    nearestRenewal,
    windowPhrase,
    ageText,
    costText,
    isPast,
    orderedWindows,
    windowKey,
    previewText,
    // countdown
    nearestRenewal,
    compactDuration,
    countdownWindow,
    countdownText,
    countdownLabel
  };
});
