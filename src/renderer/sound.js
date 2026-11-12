'use strict';
// Synthesized chimes (WebAudio, no audio files).
// done = two rising notes, permission = soft double ping, error = low falling tone,
// limit1..3 = usage limit warnings (one soft note, two rising notes, three falling notes),
// renewed = a limit renewed (three rising notes, a small cheer), alarm = the focus timer ended.

(function () {
  let ctx = null;
  let master = null;

  function context() {
    if (ctx) return ctx;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor({ latencyHint: 'interactive' });
      master = ctx.createGain();
      master.gain.value = 0.22;
      master.connect(ctx.destination);
    } catch {
      ctx = null;
    }
    return ctx;
  }

  // One bell-like voice: a sine with a quiet octave partial and a fast attack / soft decay.
  function note(freq, start, duration, opts) {
    const o = opts || {};
    const c = ctx;
    const gain = c.createGain();
    const peak = o.peak || 0.7;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    gain.connect(master);

    const osc = c.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, start);
    if (o.glideTo) osc.frequency.exponentialRampToValueAtTime(o.glideTo, start + duration);
    osc.connect(gain);
    osc.start(start);
    osc.stop(start + duration + 0.05);

    if (o.partial !== false) {
      const shimmer = c.createGain();
      shimmer.gain.value = 0.12;
      shimmer.connect(gain);
      const osc2 = c.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2, start);
      osc2.connect(shimmer);
      osc2.start(start);
      osc2.stop(start + duration + 0.05);
    }
  }

  const PATTERNS = {
    done(t) {
      note(659.25, t, 0.32, { peak: 0.55 });          // E5
      note(987.77, t + 0.12, 0.55, { peak: 0.6 });    // B5
    },
    permission(t) {
      note(880, t, 0.2, { peak: 0.38, partial: false });
      note(880, t + 0.17, 0.3, { peak: 0.32, partial: false });
    },
    error(t) {
      note(220, t, 0.5, { type: 'triangle', peak: 0.5, glideTo: 164.8, partial: false });
    },
    // limits: the first warning is a single soft note; each later level adds urgency.
    limit1(t) {
      note(660, t, 0.14, { peak: 0.4, partial: false });
    },
    limit2(t) {
      note(660, t, 0.16, { peak: 0.45, partial: false });
      note(784, t + 0.15, 0.24, { peak: 0.45, partial: false });
    },
    limit3(t) {
      note(880, t, 0.16, { type: 'triangle', peak: 0.5, partial: false });
      note(740, t + 0.15, 0.16, { type: 'triangle', peak: 0.5, partial: false });
      note(587, t + 0.3, 0.32, { type: 'triangle', peak: 0.5, partial: false });
    },
    // renew: a renewal reminder is good news on the way; two soft rising notes (D5, E5).
    renew(t) {
      note(587.33, t, 0.16, { peak: 0.35, partial: false });
      note(659.25, t + 0.15, 0.16, { peak: 0.35, partial: false });
    },
    // celebrate: three rising sine notes (C5, E5, G5) when a limit window renews.
    renewed(t) {
      note(523.25, t, 0.14, { peak: 0.45 });
      note(659.25, t + 0.12, 0.14, { peak: 0.45 });
      note(783.99, t + 0.24, 0.14, { peak: 0.45 });
    },
    // timer: the alarm, three quick bell notes (A5 C6 E6) with a longer tail, clearly not the "done" chime.
    alarm(t) {
      note(880, t, 0.16, { peak: 0.5 });
      note(1046.5, t + 0.14, 0.16, { peak: 0.5 });
      note(1318.5, t + 0.28, 0.5, { peak: 0.55 });
    }
  };

  function play(type) {
    const pattern = PATTERNS[type];
    if (!pattern) return false;
    const c = context();
    if (!c) return false;
    const fire = () => {
      try {
        pattern(c.currentTime + 0.02);
      } catch {
        // Audio is a nicety; never let it break the island.
      }
    };
    if (c.state === 'suspended') c.resume().then(fire, () => {});
    else fire();
    return true;
  }

  // Chromium may keep the context suspended until a user gesture; resume on the first one.
  function unlock() {
    const c = context();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
  }

  window.VortexSound = { play, unlock, types: Object.keys(PATTERNS) };
})();
