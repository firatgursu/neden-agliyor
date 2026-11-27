// Feature-measurement self test on signals with known answers.
// usage: node tools/selftest.js [speech.wav]
'use strict';
const fs = require('fs');
const { analyze } = require('../analyzer.js');

let failed = 0;
function check(name, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!cond) failed++;
}

// rng for repeatable noise
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;

function synthCry(sr, f0, onSec, offSec, total, amp) {
  const x = new Float32Array(Math.round(sr * total));
  const period = onSec + offSec;
  let phase = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr, tc = t % period;
    const on = tc < onSec;
    const env = on ? Math.min(1, tc / 0.04, (onSec - tc) / 0.04) : 0;
    const f = f0 * (1 + 0.04 * Math.sin(2 * Math.PI * 5 * t)) * (1 + 0.06 * Math.sin(Math.PI * tc / onSec));
    phase += 2 * Math.PI * f / sr;
    let s = 0;
    for (let h = 1; h <= 6; h++) s += Math.sin(h * phase) / h;
    x[i] = amp * env * s * 0.5 + 0.001 * rnd();
  }
  return x;
}

for (const sr of [48000, 44100, 8000]) {
  const r = analyze(synthCry(sr, 450, 1.0, 0.4, 8, 0.3), sr);
  const f = r.features;
  check(`synthetic cry @${sr}`, r.ok && Math.abs(f.f0_med - 465) < 25 && Math.abs(f.unit_dur_mean - 1.0) < 0.12 && Math.abs(f.pause_mean - 0.4) < 0.12,
    `ok=${r.ok} f0_med=${f.f0_med.toFixed(0)} unit=${f.unit_dur_mean.toFixed(2)}s pause=${f.pause_mean.toFixed(2)}s voiced=${f.voiced_frac.toFixed(2)}`);
}
{
  const hi = analyze(synthCry(48000, 750, 2.5, 0.1, 8, 0.4), 48000).features;
  const lo = analyze(synthCry(48000, 380, 0.6, 0.9, 8, 0.2), 48000).features;
  check('high continuous vs low broken', hi.f0_med > lo.f0_med + 250 && hi.voiced_frac > lo.voiced_frac + 0.3,
    `hi f0=${hi.f0_med.toFixed(0)} voiced=${hi.voiced_frac.toFixed(2)} | lo f0=${lo.f0_med.toFixed(0)} voiced=${lo.voiced_frac.toFixed(2)}`);
}
{
  const x = new Float32Array(48000 * 8);
  for (let i = 0; i < x.length; i++) x[i] = 0.0003 * rnd();
  const r = analyze(x, 48000);
  check('room silence', !r.ok, `ok=${r.ok} reason=${r.reason}`);
}
{
  const x = new Float32Array(48000 * 8);
  for (let i = 0; i < x.length; i++) x[i] = 0.2 * rnd();
  const r = analyze(x, 48000);
  check('white noise (fan / hair dryer)', !r.ok, `ok=${r.ok} reason=${r.reason}`);
}
const speech = process.argv[2];
if (speech && fs.existsSync(speech)) {
  const b = fs.readFileSync(speech);
  let off = 12, sr = 0, data = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') sr = b.readUInt32LE(off + 12);
    if (id === 'data') data = b.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size & 1);
  }
  const x = new Float32Array(data.length / 2);
  for (let i = 0; i < x.length; i++) x[i] = data.readInt16LE(i * 2) / 32768;
  const r = analyze(x, sr);
  check('adult speech', !r.ok, `ok=${r.ok} reason=${r.reason} f0_med=${r.features ? r.features.f0_med.toFixed(0) : '-'} unit=${r.features ? r.features.unit_dur_mean.toFixed(2) : '-'}`);
}
process.exit(failed ? 1 : 0);
