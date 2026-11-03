"""Synthesises an original, royalty-free lo-fi background track (no samples, no third-party audio).

usage: py -3 music.py <seconds> <out.wav>
"""
import sys, wave
import numpy as np

SR = 44100
BPM = float(sys.argv[3]) if len(sys.argv) > 3 else 84
DRUMS_FROM = int(sys.argv[4]) if len(sys.argv) > 4 else 4
BEAT = 60 / BPM
BAR = 4 * BEAT
rng = np.random.default_rng(7)


def midi(n):
    return 440.0 * 2 ** ((n - 69) / 12)


# Fmaj7 - Em7 - Dm9 - Cmaj7 (one chord per bar)
CHORDS = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60, 64], [48, 52, 55, 59]]
ROOTS = [41, 40, 38, 36]
# a small pentatonic motif (bar offset in beats, midi, length in beats)
MOTIF = [(0, 72, 1.0), (1.5, 69, 0.5), (2, 67, 1.0), (3, 64, 1.0),
         (4, 72, 1.0), (5.5, 74, 0.5), (6, 72, 0.75), (7, 69, 1.0),
         (8, 67, 1.0), (9.5, 64, 0.5), (10, 62, 1.0), (11, 64, 1.0),
         (12, 60, 2.0), (14.5, 62, 0.5), (15, 64, 1.0)]


def env(n, attack, decay):
    t = np.arange(n) / SR
    a = np.clip(t / max(attack, 1e-4), 0, 1)
    return a * np.exp(-t / decay)


def epiano(freq, dur, vel):
    n = int(dur * SR)
    t = np.arange(n) / SR
    idx = 1.6 * np.exp(-t / 0.35)
    mod = np.sin(2 * np.pi * freq * t) * idx
    tone = np.sin(2 * np.pi * freq * t + mod) + 0.25 * np.sin(2 * np.pi * freq * 2 * t) * np.exp(-t / 0.2)
    tine = 0.15 * np.sin(2 * np.pi * freq * 7.1 * t) * np.exp(-t / 0.04)
    return (tone + tine) * env(n, 0.004, 1.1) * vel


def pad(freqs, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for f in freqs:
        for det in (-0.12, 0.0, 0.12):
            ff = f * 2 ** (det / 12)
            for h, amp in ((1, 1.0), (2, 0.35), (3, 0.12)):
                out += amp * np.sin(2 * np.pi * ff * h * t + rng.uniform(0, 6.28))
    a = np.clip(t / 0.9, 0, 1) * np.clip((dur - t) / 0.9, 0, 1)
    return out * a / (len(freqs) * 6)


def bass(freq, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    s = np.sin(2 * np.pi * freq * t) + 0.18 * np.sin(2 * np.pi * freq * 2 * t)
    return s * env(n, 0.01, 0.6) * np.clip((dur - t) / 0.05, 0, 1)


def kick():
    n = int(0.42 * SR)
    t = np.arange(n) / SR
    f = 45 + 80 * np.exp(-t / 0.045)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t / 0.16)


def snare():
    n = int(0.25 * SR)
    t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = noise - np.convolve(noise, np.ones(6) / 6, mode="same")  # crude high-pass
    return (0.55 * noise * np.exp(-t / 0.06) + 0.5 * np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.05))


def hat():
    n = int(0.06 * SR)
    t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = noise - np.convolve(noise, np.ones(3) / 3, mode="same")
    return noise * np.exp(-t / 0.012)


def lowpass(x, cutoff):
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):  # small one-pole filter, only used on short buses
        acc = (1 - a) * x[i] + a * acc
        y[i] = acc
    return y


def reverb(x, seconds=2.2, mix=0.28):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal(n) * np.exp(-t / (seconds / 5))
    ir[: int(0.012 * SR)] = 0
    size = 1 << int(np.ceil(np.log2(len(x) + n)))
    wet = np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)[: len(x)]
    wet *= np.max(np.abs(x)) / (np.max(np.abs(wet)) + 1e-9)
    return x * (1 - mix) + wet * mix


def place(buf, sig, start):
    i = int(start * SR)
    if i >= len(buf):
        return
    j = min(len(buf), i + len(sig))
    buf[i:j] += sig[: j - i]


def main():
    seconds = float(sys.argv[1])
    out = sys.argv[2]
    n = int((seconds + 3) * SR)
    keys, pads, bas, drums, lead = (np.zeros(n) for _ in range(5))
    bars = int(np.ceil(seconds / BAR)) + 1
    swing = 0.06 * BEAT
    K, S, Hh = kick(), snare(), hat()
    last_full = bars - (3 if DRUMS_FROM >= 4 else 0)
    for b in range(bars):
        t0 = b * BAR
        ch = CHORDS[b % 4]
        place(pads, pad([midi(m) for m in ch], BAR + 0.4), t0)
        for beat, vel in ((0, 0.9), (1.5 + swing / BEAT, 0.55), (2.5 + swing / BEAT, 0.45)):
            for k, m in enumerate(ch):
                place(keys, epiano(midi(m), 1.6, vel * (0.9 if k else 1.0)), t0 + beat * BEAT + k * 0.008)
        if b >= min(2, DRUMS_FROM):
            place(bas, bass(midi(ROOTS[b % 4]), 1.4 * BEAT), t0)
            place(bas, bass(midi(ROOTS[b % 4]), 0.8 * BEAT), t0 + 2.5 * BEAT + swing)
            place(bas, bass(midi(ROOTS[b % 4] + 7), 0.8 * BEAT), t0 + 3.5 * BEAT + swing)
        if DRUMS_FROM <= b < last_full:
            place(drums, K, t0)
            place(drums, K * 0.8, t0 + 2.5 * BEAT + swing)
            place(drums, S * 0.55, t0 + BEAT)
            place(drums, S * 0.55, t0 + 3 * BEAT)
            for e in range(8):
                place(drums, Hh * (0.22 if e % 2 else 0.32), t0 + e * BEAT / 2 + (swing if e % 2 else 0))
        if (8 <= b < 16) or (24 <= b < 32) or (40 <= b < 48):
            if b % 4 == 0:
                for off, m, ln in MOTIF:
                    place(lead, epiano(midi(m), ln * BEAT + 0.6, 0.38), t0 + off * BEAT)

    # sidechain-style dip on keys/pad from each kick
    duck = np.ones(n)
    for b in range(DRUMS_FROM, last_full):
        for kb in (0, 2.5):
            i = int((b * BAR + kb * BEAT) * SR)
            m = min(n - i, int(0.3 * SR))
            if m > 0:
                duck[i:i + m] = np.minimum(duck[i:i + m], 1 - 0.35 * np.exp(-np.arange(m) / SR / 0.08))
    keys *= duck
    pads *= duck
    keys = reverb(keys, 2.0, 0.3)
    lead = reverb(lead, 2.6, 0.4)
    pads = reverb(pads, 3.0, 0.35)

    vinyl = rng.standard_normal(n) * 0.004
    clicks = (rng.random(n) < 0.00004) * rng.standard_normal(n) * 0.15
    mix = 0.30 * keys + 0.42 * pads + 0.55 * bas + 0.42 * drums + 0.26 * lead + vinyl + clicks
    # gentle "tape" saturation and warmth
    mix = np.tanh(mix * 1.4) / 1.4
    mix = mix[: int(seconds * SR)]
    t = np.arange(len(mix)) / SR
    fade = np.clip(t / 2.0, 0, 1) * np.clip((seconds - t) / 4.0, 0, 1)
    mix *= fade
    mix = mix / (np.max(np.abs(mix)) + 1e-9) * 0.82
    stereo = np.stack([mix, np.roll(mix, int(0.011 * SR)) * 0.96 + mix * 0.04], axis=1)
    data = (stereo * 32767).astype(np.int16)
    with wave.open(out, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())
    print("wrote", out, round(seconds, 1), "s")


if __name__ == "__main__":
    main()
