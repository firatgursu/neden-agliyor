// Measure analyzer features on a folder of labelled WAV files.
// usage: node tools/extract.js <corpus_dir> <out.jsonl>
// corpus_dir/<label>/<file>.wav  (Donate-a-Cry cleaned layout)
'use strict';
const fs = require('fs');
const path = require('path');
const { analyze } = require('../analyzer.js');

function readWav(file) {
  const b = fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not wav');
  let off = 12, fmt = null, data = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(off + 8), ch: b.readUInt16LE(off + 10), sr: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') data = b.subarray(off + 8, Math.min(b.length, off + 8 + size));
    off += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('missing chunk');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error('unsupported fmt ' + JSON.stringify(fmt));
  const n = Math.floor(data.length / 2 / fmt.ch);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < fmt.ch; c++) s += data.readInt16LE((i * fmt.ch + c) * 2);
    x[i] = s / fmt.ch / 32768;
  }
  return { x, sr: fmt.sr };
}

const [dir, outFile] = process.argv.slice(2);
const out = fs.createWriteStream(outFile);
let n = 0, fail = 0;
const t0 = Date.now();
for (const label of fs.readdirSync(dir)) {
  const ld = path.join(dir, label);
  if (!fs.statSync(ld).isDirectory()) continue;
  for (const f of fs.readdirSync(ld)) {
    if (!f.endsWith('.wav')) continue;
    try {
      const { x, sr } = readWav(path.join(ld, f));
      const r = analyze(x, sr);
      const parts = f.replace(/\.wav$/, '').split('-');
      out.write(JSON.stringify({
        file: f, label, group: f.slice(0, 36), age: parts[parts.length - 2], sex: parts[parts.length - 3],
        dur: x.length / sr, ok: r.ok, reason: r.reason || null, cry: r.cry || null, features: r.features || null,
      }) + '\n');
      n++;
    } catch (e) {
      fail++;
      console.error(f, e.message);
    }
  }
}
out.end();
console.log(`analysed ${n} files, ${fail} failed, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
