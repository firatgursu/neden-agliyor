/*
 * Cry acoustic analysis. Runs in the browser and in Node (same code path is
 * used to measure features on the Donate-a-Cry corpus and on the phone mic).
 *
 * analyze(samples: Float32Array, sampleRate: number) -> {
 *   ok, reason?, cry: {voicedSec, cryLikeness}, features: {...}, frames?: {...}
 * }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CryAnalyzer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SR = 8000;          // corpus rate; everything is analysed at 8 kHz
  const FRAME = 256;        // 32 ms
  const HOP = 80;           // 10 ms  -> 100 frames per second
  const FPS = SR / HOP;
  const F0_MIN = 200;
  const F0_MAX = 1600;
  const TAU_MIN = Math.floor(SR / F0_MAX);
  const TAU_MAX = Math.ceil(SR / F0_MIN);
  const YIN_THRESH = 0.2;
  const VOICED_AP = 0.3;
  const N_MEL = 24;
  const N_MFCC = 12;

  // ---------- resampling ----------
  function resampleTo8k(x, srIn) {
    if (srIn === SR) return Float32Array.from(x);
    const ratio = srIn / SR;
    const outLen = Math.floor(x.length / ratio);
    const out = new Float32Array(outLen);
    if (srIn < SR) {
      for (let j = 0; j < outLen; j++) {
        const t = j * ratio, i0 = Math.floor(t), fr = t - i0;
        const a = x[i0] || 0, b = x[i0 + 1] || 0;
        out[j] = a + (b - a) * fr;
      }
      return out;
    }
    // Blackman-windowed sinc low-pass at 3.6 kHz, evaluated only where needed
    const fc = 3600 / srIn;
    const N = Math.max(16, Math.round(8 * ratio));
    const taps = new Float32Array(2 * N + 1);
    let sum = 0;
    for (let i = -N; i <= N; i++) {
      const w = 0.42 + 0.5 * Math.cos(Math.PI * i / N) + 0.08 * Math.cos(2 * Math.PI * i / N);
      const s = i === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * i) / (Math.PI * i);
      taps[i + N] = s * w;
      sum += taps[i + N];
    }
    for (let i = 0; i < taps.length; i++) taps[i] /= sum;
    const len = x.length;
    function filt(c) {
      let acc = 0;
      const lo = Math.max(-N, -c), hi = Math.min(N, len - 1 - c);
      for (let k = lo; k <= hi; k++) acc += x[c + k] * taps[k + N];
      return acc;
    }
    for (let j = 0; j < outLen; j++) {
      const t = j * ratio, i0 = Math.floor(t), fr = t - i0;
      const a = filt(i0);
      out[j] = fr > 1e-6 && i0 + 1 < len ? a + (filt(i0 + 1) - a) * fr : a;
    }
    return out;
  }

  // ---------- FFT (radix-2, in place) ----------
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, ang = -2 * Math.PI / size;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let start = 0; start < n; start += size) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const a = start + k, b = a + half;
          const tr = re[b] * cr - im[b] * ci;
          const ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }

  const HANN = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) HANN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FRAME - 1));
  const NBIN = FRAME / 2 + 1;
  const BIN_HZ = SR / FRAME;

  // mel filterbank 100..3800 Hz
  const MEL = (function () {
    const hz2mel = h => 2595 * Math.log10(1 + h / 700);
    const mel2hz = m => 700 * (Math.pow(10, m / 2595) - 1);
    const lo = hz2mel(100), hi = hz2mel(3800);
    const pts = [];
    for (let i = 0; i < N_MEL + 2; i++) pts.push(mel2hz(lo + (hi - lo) * i / (N_MEL + 1)) / BIN_HZ);
    const bank = [];
    for (let m = 1; m <= N_MEL; m++) {
      const w = new Float32Array(NBIN);
      for (let k = 0; k < NBIN; k++) {
        if (k >= pts[m - 1] && k <= pts[m]) w[k] = (k - pts[m - 1]) / (pts[m] - pts[m - 1]);
        else if (k > pts[m] && k <= pts[m + 1]) w[k] = (pts[m + 1] - k) / (pts[m + 1] - pts[m]);
      }
      bank.push(w);
    }
    return bank;
  })();

  // ---------- YIN pitch ----------
  const dBuf = new Float64Array(TAU_MAX + 2);
  const cmBuf = new Float64Array(TAU_MAX + 2);
  function yin(x, off) {
    const W = FRAME - TAU_MAX - 1;
    dBuf[0] = 0;
    for (let tau = 1; tau <= TAU_MAX + 1; tau++) {
      let s = 0;
      for (let j = 0; j < W; j++) {
        const d = x[off + j] - x[off + j + tau];
        s += d * d;
      }
      dBuf[tau] = s;
    }
    cmBuf[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= TAU_MAX + 1; tau++) {
      run += dBuf[tau];
      cmBuf[tau] = run > 0 ? dBuf[tau] * tau / run : 1;
    }
    let best = -1;
    for (let tau = TAU_MIN; tau <= TAU_MAX; tau++) {
      if (cmBuf[tau] < YIN_THRESH) {
        while (tau + 1 <= TAU_MAX && cmBuf[tau + 1] < cmBuf[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let mv = Infinity;
      for (let tau = TAU_MIN; tau <= TAU_MAX; tau++) if (cmBuf[tau] < mv) { mv = cmBuf[tau]; best = tau; }
    }
    let t = best;
    if (best > 1 && best < TAU_MAX + 1) {
      const a = cmBuf[best - 1], b = cmBuf[best], c = cmBuf[best + 1];
      const den = a - 2 * b + c;
      if (Math.abs(den) > 1e-12) t = best + 0.5 * (a - c) / den;
    }
    return { f0: SR / t, ap: cmBuf[best] };
  }

  // ---------- helpers ----------
  function pct(arr, p) {
    if (!arr.length) return NaN;
    const s = Array.from(arr).sort((a, b) => a - b);
    const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  }
  const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN;
  function std(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
  }
  const st = hz => 12 * Math.log2(hz / 440); // semitones re A4

  // ---------- main ----------
  function analyze(input, sampleRate, opts) {
    opts = opts || {};
    const x = resampleTo8k(input, sampleRate);
    // remove DC
    let dc = 0;
    for (let i = 0; i < x.length; i++) dc += x[i];
    dc /= x.length || 1;
    for (let i = 0; i < x.length; i++) x[i] -= dc;

    const nFrames = Math.max(0, Math.floor((x.length - FRAME) / HOP) + 1);
    if (nFrames < FPS) return { ok: false, reason: 'short' };

    const db = new Float32Array(nFrames);
    const f0 = new Float32Array(nFrames);
    const ap = new Float32Array(nFrames);
    const spec = [];
    const re = new Float64Array(FRAME), im = new Float64Array(FRAME);
    const pw = new Float64Array(NBIN);

    for (let f = 0; f < nFrames; f++) {
      const off = f * HOP;
      let e = 0;
      for (let i = 0; i < FRAME; i++) e += x[off + i] * x[off + i];
      db[f] = 10 * Math.log10(e / FRAME + 1e-12);
      const p = yin(x, off);
      f0[f] = p.f0; ap[f] = p.ap;
    }

    const floor = pct(db, 0.1);
    const peak = pct(db, 0.95);
    const levelRange = peak - floor;
    if (peak < -62) return { ok: false, reason: 'quiet', level: peak };
    // floor + 10 dB, but never above peak - 8 dB: a cry with no pauses fills
    // the whole recording, so its own level becomes the "floor".
    const thr = Math.max(Math.min(floor + 10, peak - 8), peak - 30);

    // activity mask, close gaps <= 60 ms, drop blips < 100 ms
    const act = new Uint8Array(nFrames);
    for (let f = 0; f < nFrames; f++) act[f] = db[f] > thr ? 1 : 0;
    fillGaps(act, 6);
    dropShort(act, 10);

    const voiced = new Uint8Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      voiced[f] = act[f] && ap[f] < VOICED_AP && f0[f] >= F0_MIN && f0[f] <= F0_MAX ? 1 : 0;
    }

    // units = runs of activity
    const units = [];
    for (let f = 0; f < nFrames;) {
      if (!act[f]) { f++; continue; }
      let g = f;
      while (g < nFrames && act[g]) g++;
      let v = 0;
      for (let k = f; k < g; k++) v += voiced[k];
      units.push({ start: f, end: g, voicedFrac: v / (g - f) });
      f = g;
    }
    const cryUnits = units.filter(u => u.voicedFrac >= 0.3 && u.end - u.start >= 15);

    let nVoiced = 0;
    for (let f = 0; f < nFrames; f++) nVoiced += voiced[f];
    const voicedSec = nVoiced / FPS;

    // spectral pass over active frames
    const melSum = new Float64Array(N_MFCC);
    const melSq = new Float64Array(N_MFCC);
    let nSpec = 0;
    const cents = [], rolls = [], flats = [], bLo = [], bMid = [], bHi = [];
    for (let f = 0; f < nFrames; f++) {
      if (!act[f]) continue;
      const off = f * HOP;
      for (let i = 0; i < FRAME; i++) { re[i] = x[off + i] * HANN[i]; im[i] = 0; }
      fft(re, im);
      let tot = 0, wsum = 0, lsum = 0, nb = 0, lo = 0, mid = 0, hi = 0;
      for (let k = 0; k < NBIN; k++) {
        pw[k] = re[k] * re[k] + im[k] * im[k];
        const hz = k * BIN_HZ;
        if (hz < 100) continue;
        tot += pw[k]; wsum += pw[k] * hz;
        lsum += Math.log(pw[k] + 1e-20); nb++;
        if (hz < 1000) lo += pw[k]; else if (hz < 2000) mid += pw[k]; else hi += pw[k];
      }
      if (tot <= 0) continue;
      cents.push(wsum / tot);
      flats.push(Math.exp(lsum / nb) / (tot / nb));
      bLo.push(lo / tot); bMid.push(mid / tot); bHi.push(hi / tot);
      let acc = 0, roll = 0;
      for (let k = 0; k < NBIN; k++) {
        if (k * BIN_HZ < 100) continue;
        acc += pw[k];
        if (acc >= 0.85 * tot) { roll = k * BIN_HZ; break; }
      }
      rolls.push(roll);
      // MFCC
      const lm = new Float64Array(N_MEL);
      for (let m = 0; m < N_MEL; m++) {
        let s = 0;
        const w = MEL[m];
        for (let k = 0; k < NBIN; k++) if (w[k]) s += w[k] * pw[k];
        lm[m] = Math.log(s + 1e-10);
      }
      for (let c = 1; c <= N_MFCC; c++) {
        let s = 0;
        for (let m = 0; m < N_MEL; m++) s += lm[m] * Math.cos(Math.PI * c * (m + 0.5) / N_MEL);
        melSum[c - 1] += s; melSq[c - 1] += s * s;
      }
      nSpec++;
    }

    // pitch stats over voiced frames
    const vf = [];
    const jit = [];
    let prev = -1;
    for (let f = 0; f < nFrames; f++) {
      if (!voiced[f]) { prev = -1; continue; }
      vf.push(f0[f]);
      if (prev > 0) jit.push(Math.abs(st(f0[f]) - st(prev)));
      prev = f0[f];
    }

    // per-unit pitch slope (semitones / s)
    const slopes = [];
    for (const u of cryUnits) {
      const ts = [], ps = [];
      for (let f = u.start; f < u.end; f++) if (voiced[f]) { ts.push(f / FPS); ps.push(st(f0[f])); }
      if (ts.length < 8) continue;
      const mt = mean(ts), mp = mean(ps);
      let num = 0, den = 0;
      for (let i = 0; i < ts.length; i++) { num += (ts[i] - mt) * (ps[i] - mp); den += (ts[i] - mt) ** 2; }
      if (den > 0) slopes.push(num / den);
    }

    // timing over the span from first to last activity
    let first = -1, last = -1;
    for (let f = 0; f < nFrames; f++) if (act[f]) { if (first < 0) first = f; last = f; }
    const span = first >= 0 ? last - first + 1 : nFrames;
    let nAct = 0;
    for (let f = 0; f < nFrames; f++) nAct += act[f];
    const unitDurs = cryUnits.map(u => (u.end - u.start) / FPS);
    const pauses = [];
    for (let i = 1; i < units.length; i++) pauses.push((units[i].start - units[i - 1].end) / FPS);

    // rhythm: autocorrelation of the activity-weighted energy envelope, 0.4..3 s
    let rhythm = 0, period = 0;
    {
      const env = new Float64Array(nFrames);
      for (let f = 0; f < nFrames; f++) env[f] = act[f] ? db[f] - thr : 0;
      const m = mean(Array.from(env));
      for (let f = 0; f < nFrames; f++) env[f] -= m;
      let r0 = 0;
      for (let f = 0; f < nFrames; f++) r0 += env[f] * env[f];
      if (r0 > 0) {
        for (let lag = Math.round(0.4 * FPS); lag <= Math.min(3 * FPS, nFrames / 2); lag++) {
          let s = 0;
          for (let f = 0; f + lag < nFrames; f++) s += env[f] * env[f + lag];
          s /= r0;
          if (s > rhythm) { rhythm = s; period = lag / FPS; }
        }
      }
    }

    const actDb = [];
    for (let f = 0; f < nFrames; f++) if (act[f]) actDb.push(db[f]);
    let apAct = 0, nApAct = 0;
    for (let f = 0; f < nFrames; f++) if (act[f]) { apAct += ap[f]; nApAct++; }

    const features = {
      f0_med: vf.length ? pct(vf, 0.5) : 0,
      f0_p10: vf.length ? pct(vf, 0.1) : 0,
      f0_p90: vf.length ? pct(vf, 0.9) : 0,
      f0_range_st: vf.length ? st(pct(vf, 0.9)) - st(pct(vf, 0.1)) : 0,
      f0_jitter_st: jit.length ? pct(jit, 0.5) : 0,
      hyper_frac: vf.length ? vf.filter(v => v > 900).length / vf.length : 0,
      voiced_frac: span ? nVoiced / span : 0,
      active_frac: span ? nAct / span : 0,
      unit_rate: cryUnits.length / (span / FPS),
      unit_dur_mean: unitDurs.length ? mean(unitDurs) : 0,
      unit_dur_cv: unitDurs.length > 1 ? std(unitDurs) / mean(unitDurs) : 0,
      unit_dur_max: unitDurs.length ? Math.max.apply(null, unitDurs) : 0,
      pause_mean: pauses.length ? mean(pauses) : 0,
      pause_cv: pauses.length > 1 ? std(pauses) / (mean(pauses) || 1) : 0,
      level_range: levelRange,
      db_std: std(actDb),
      harm: nApAct ? 1 - apAct / nApAct : 0,
      centroid: cents.length ? mean(cents) : 0,
      rolloff: rolls.length ? mean(rolls) : 0,
      flatness: flats.length ? mean(flats) : 0,
      band_lo: bLo.length ? mean(bLo) : 0,
      band_mid: bMid.length ? mean(bMid) : 0,
      band_hi: bHi.length ? mean(bHi) : 0,
      slope_mean: slopes.length ? mean(slopes) : 0,
      slope_abs: slopes.length ? mean(slopes.map(Math.abs)) : 0,
      rhythm: rhythm,
      rhythm_period: period,
    };
    for (let c = 0; c < N_MFCC; c++) {
      const m = nSpec ? melSum[c] / nSpec : 0;
      features['mfcc' + (c + 1)] = m;
      features['mfcc' + (c + 1) + '_sd'] = nSpec ? Math.sqrt(Math.max(0, melSq[c] / nSpec - m * m)) : 0;
    }

    // Is this a baby cry? Long voiced units with high pitch; adult speech has
    // short syllables and F0 mostly below 300 Hz.
    const cryLikeness = Math.min(1,
      (voicedSec >= 1 ? 1 : voicedSec) *
      (features.f0_med >= 320 ? 1 : features.f0_med >= 260 ? 0.5 : 0) *
      (features.unit_dur_mean >= 0.35 ? 1 : features.unit_dur_mean / 0.35));

    const out = {
      ok: cryLikeness >= 0.5,
      reason: cryLikeness >= 0.5 ? undefined : (voicedSec < 1 ? 'nocry' : 'notcry'),
      cry: { voicedSec: voicedSec, cryLikeness: cryLikeness, units: cryUnits.length, level: peak },
      features: features,
    };
    if (opts.frames) out.frames = { db: db, f0: f0, voiced: voiced, act: act, fps: FPS };
    return out;
  }

  function fillGaps(mask, maxGap) {
    let f = 0;
    const n = mask.length;
    while (f < n) {
      if (mask[f]) { f++; continue; }
      let g = f;
      while (g < n && !mask[g]) g++;
      if (f > 0 && g < n && g - f <= maxGap) for (let k = f; k < g; k++) mask[k] = 1;
      f = g;
    }
  }
  function dropShort(mask, minLen) {
    let f = 0;
    const n = mask.length;
    while (f < n) {
      if (!mask[f]) { f++; continue; }
      let g = f;
      while (g < n && mask[g]) g++;
      if (g - f < minLen) for (let k = f; k < g; k++) mask[k] = 0;
      f = g;
    }
  }

  return { analyze: analyze, resampleTo8k: resampleTo8k, SR: SR, FPS: FPS };
});
