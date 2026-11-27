/* Neden Ağlıyor — app logic. No build step; runs as a plain script. */
(function () {
  'use strict';
  const CFG = window.NA_CONFIG || {};
  const MIN = 60e3, HOUR = 36e5, DAY = 864e5;
  const LISTEN_SEC = 10;

  // ---------- reasons ----------
  const REASONS = {
    hungry: { name: 'Acıkmış', short: 'Acıkmış', tip: 'Emzir ya da mamasını ver. Erken açlık işaretleri: elini ağzına götürmek, dudak şapırdatmak, başını yana çevirip aramak.' },
    tired: { name: 'Uykusu gelmiş', short: 'Uykusu gelmiş', tip: 'Ortamı karart, sesleri azalt. Kucakta hafifçe sallayarak ya da beşikte pışpışlayarak uyutmayı dene. Beyaz gürültü işe yarayabilir.' },
    burp: { name: 'Gazını çıkarması lazım', short: 'Gazı çıkmamış', tip: 'Dik tutup omzuna yasla, sırtını hafifçe sıvazla ya da pışpışla. Birkaç dakika dene; çıkmazsa pozisyon değiştir.' },
    belly: { name: 'Karnı ağrıyor (gaz sancısı)', short: 'Karnı ağrıyor', tip: 'Sırtüstü yatırıp bacaklarını bisiklet çevirir gibi hareket ettir, karnına saat yönünde masaj yap. Uyanıkken kolunun üstünde yüzüstü taşımak da rahatlatabilir.' },
    discomfort: { name: 'Bir şey rahatsız ediyor', short: 'Rahatsız', tip: 'Bezini kontrol et. Ensesine dokun: terliyse bir kat azalt, serinse bir kat ekle. Sıkan lastik, etiket ya da parmağa dolanmış saç teli var mı bak.' },
    comfort: { name: 'Kucak istiyor', short: 'Kucak istiyor', tip: 'Kucağına al, ten tene temas kur, sakin sesle konuş ya da ninni söyle.' },
  };
  const KEYS = Object.keys(REASONS);
  // what calmed her -> label + the event it also logs
  const FEEDBACK = [
    { id: 'fed', text: 'Besledim', label: 'hungry', log: 'feed' },
    { id: 'slept', text: 'Uyuttum', label: 'tired', log: 'sleep' },
    { id: 'burped', text: 'Gazını çıkardım', label: 'burp', log: 'burp' },
    { id: 'massage', text: 'Karnına masaj', label: 'belly', log: null },
    { id: 'diaper', text: 'Bezini değiştirdim', label: 'discomfort', log: 'diaper' },
    { id: 'clothes', text: 'Üstünü düzelttim', label: 'discomfort', log: null },
    { id: 'held', text: 'Kucağa alınca sustu', label: 'comfort', log: null },
    { id: 'unknown', text: 'Bilmiyorum', label: null, log: null },
  ];
  const EVENT_TEXT = { feed: 'Beslendi', sleep: 'Uyudu', wake: 'Uyandı', diaper: 'Bez değişti', burp: 'Gazı çıktı' };

  // ---------- reference stats (Donate-a-Cry) ----------
  let REF = null;
  const refReady = fetch('model.json').then(r => r.json()).then(j => { REF = j; }).catch(() => { REF = null; });

  // ---------- storage ----------
  function load(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function put(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }
  const store = {
    events: load('na.events', []),
    pending: new Set(load('na.pending', [])),
    family: load('na.family', null),
    since: load('na.since', null),
  };
  function save() {
    put('na.events', store.events);
    put('na.pending', Array.from(store.pending));
    put('na.family', store.family);
    put('na.since', store.since);
  }
  function uid() {
    const b = new Uint8Array(12);
    crypto.getRandomValues(b);
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  }
  function addEvent(type, at, data) {
    const e = { id: uid(), type, at: Math.round(at), data: data || {} };
    store.events.push(e);
    store.pending.add(e.id);
    save();
    sync();
    return e;
  }
  function live() {
    const dead = new Set();
    for (const e of store.events) if (e.type === 'del') dead.add(e.data.target);
    return store.events.filter(e => e.type !== 'del' && !dead.has(e.id)).sort((a, b) => a.at - b.at);
  }
  function settings(evs) {
    let s = {};
    for (const e of evs) if (e.type === 'settings') s = Object.assign({}, s, e.data);
    return s;
  }
  function labels(evs) {
    const m = {};
    for (const e of evs) if (e.type === 'label') m[e.data.target] = e.data;
    return m;
  }
  const lastOf = (evs, type) => { for (let i = evs.length - 1; i >= 0; i--) if (evs[i].type === type) return evs[i]; return null; };

  // ---------- formatting ----------
  function dur(ms) {
    const m = Math.max(0, Math.round(ms / MIN));
    if (m < 1) return 'az önce';
    if (m < 60) return m + ' dk';
    const h = Math.floor(m / 60), r = m % 60;
    if (h < 24) return r ? h + ' sa ' + r + ' dk' : h + ' sa';
    const d = Math.floor(h / 24);
    return d + ' gün ' + (h % 24) + ' sa';
  }
  const ago = ms => (ms < MIN ? 'az önce' : dur(ms) + ' önce');
  function hrs(ms) {
    const h = ms / HOUR;
    if (h < 1) return Math.round(h * 60) + ' dk';
    return (Math.round(h * 4) / 4).toString().replace('.', ',') + ' sa';
  }
  const pad = n => String(n).padStart(2, '0');
  const hm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  function when(t) {
    const d = new Date(t), n = new Date();
    const day0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    if (t >= day0) return hm(t);
    if (t >= day0 - DAY) return 'Dün ' + hm(t);
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + ' ' + hm(t);
  }
  function parseBirth(s) {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  function ageText(birth, now) {
    const days = Math.floor((now - birth) / DAY);
    if (days < 0) return '';
    if (days < 31) return days + ' günlük';
    const b = new Date(birth), n = new Date(now);
    let months = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth();
    if (n.getDate() < b.getDate()) months--;
    const anchor = new Date(b.getFullYear(), b.getMonth() + months, b.getDate()).getTime();
    const d = Math.floor((now - anchor) / DAY);
    if (months < 24) return d ? months + ' ay ' + d + ' günlük' : months + ' aylık';
    const y = Math.floor(months / 12), m = months % 12;
    return m ? y + ' yaş ' + m + ' aylık' : y + ' yaşında';
  }
  function el(tag, attrs, kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    }
    for (const c of [].concat(kids || [])) if (c) n.append(c);
    return n;
  }

  // ---------- context ----------
  function feedIntervalDefault(age) { return (age < 1 ? 2.5 : age < 3 ? 3 : age < 6 ? 3.5 : 4) * HOUR; }
  function wakeWindow(age) {
    const t = [[1, 0.75], [2, 1], [3, 1.25], [4, 1.5], [6, 2], [9, 2.5], [12, 3], [18, 4]];
    for (const [m, h] of t) if (age < m) return h * HOUR;
    return 5 * HOUR;
  }
  function context(evs, now) {
    const s = settings(evs);
    const birth = parseBirth(s.birth);
    const age = birth ? (now - birth) / (30.4375 * DAY) : 3;
    const feed = lastOf(evs, 'feed');
    const feeds = evs.filter(e => e.type === 'feed' && e.at > now - 7 * DAY).map(e => e.at);
    const gaps = [];
    for (let i = 1; i < feeds.length; i++) { const g = feeds[i] - feeds[i - 1]; if (g >= HOUR && g <= 6 * HOUR) gaps.push(g); }
    let feedInt = feedIntervalDefault(age), feedIntSource = 'age';
    if (gaps.length >= 4) { gaps.sort((a, b) => a - b); feedInt = gaps[Math.floor(gaps.length / 2)]; feedIntSource = 'personal'; }
    const sl = evs.filter(e => e.type === 'sleep' || e.type === 'wake');
    const lastSl = sl[sl.length - 1] || null;
    const diaper = lastOf(evs, 'diaper');
    const burp = lastOf(evs, 'burp');
    const hour = new Date(now).getHours();
    return {
      hasBirth: !!birth, age, hour, night: hour >= 21 || hour < 6,
      sinceFeed: feed ? now - feed.at : null, feedInt, feedIntSource,
      awakeFor: lastSl && lastSl.type === 'wake' ? now - lastSl.at : null,
      asleepFor: lastSl && lastSl.type === 'sleep' ? now - lastSl.at : null,
      wakeWin: wakeWindow(age),
      sinceDiaper: diaper ? now - diaper.at : null,
      burpedAfterFeed: !!(feed && burp && burp.at >= feed.at),
    };
  }
  const sig = x => 1 / (1 + Math.exp(-x));
  function contextScores(c) {
    const s = {}, why = {};
    const add = (k, t) => { (why[k] = why[k] || []).push(t); };
    if (c.sinceFeed != null) {
      s.hungry = 0.08 + 0.92 * sig((c.sinceFeed / c.feedInt - 0.85) * 6);
      add('hungry', 'Son beslenmeden bu yana ' + dur(c.sinceFeed) + ' geçti. ' +
        (c.feedIntSource === 'personal' ? 'Kendi kayıtlarına göre aralık ' : 'Bu yaşta aralık genelde ') + hrs(c.feedInt) + '.');
    } else { s.hungry = 0.45; add('hungry', 'Son beslenme kayıtlı değil.'); }

    if (c.awakeFor != null) {
      s.tired = 0.08 + 0.92 * sig((c.awakeFor / c.wakeWin - 0.9) * 5);
      add('tired', 'Uyanalı ' + dur(c.awakeFor) + ' oldu. Bu yaşta uyanık kalma süresi genelde ' + hrs(c.wakeWin) + '.');
    } else if (c.asleepFor != null) {
      const short = c.asleepFor < 40 * MIN;
      s.tired = short ? 0.5 : 0.15;
      add('tired', short ? 'Uyuyalı ' + dur(c.asleepFor) + ' olmuştu: kısa uyku, uykusunu alamamış olabilir.' : dur(c.asleepFor) + ' uyuduktan sonra ağlayarak uyandı.');
    } else { s.tired = c.night ? 0.45 : 0.35; add('tired', 'Uyku kayıtlı değil.'); }

    const ab = c.age < 6 ? 1 : c.age < 12 ? 0.5 : 0.2;
    if (c.sinceFeed != null && c.sinceFeed < HOUR) {
      let b = c.sinceFeed < 20 * MIN ? 0.85 : c.sinceFeed < 45 * MIN ? 0.7 : 0.45;
      if (c.burpedAfterFeed) { b *= 0.35; add('burp', 'Beslendikten sonra gazı çıkarılmış.'); }
      else add('burp', ago(c.sinceFeed).replace(/^./, ch => ch.toUpperCase()) + ' beslendi, ardından gazı çıkarılmadı.');
      s.burp = b * ab;
    } else s.burp = 0.06 * ab;

    let bl = c.age < 4 ? 0.25 : c.age < 6 ? 0.16 : 0.1;
    if (c.age < 4 && c.hour >= 17) { bl *= 1.5; add('belly', 'Akşam saatleri ve 4 aydan küçük: gaz sancısı en çok bu saatlerde görülür.'); }
    if (c.sinceFeed != null && c.sinceFeed > 20 * MIN && c.sinceFeed < 90 * MIN) bl *= 1.3;
    s.belly = Math.min(bl, 0.85);

    if (c.sinceDiaper != null) {
      const h = c.sinceDiaper / HOUR;
      s.discomfort = h > 3 ? 0.6 : h > 2 ? 0.4 : h < 1 ? 0.12 : 0.25;
      add('discomfort', 'Bez değişeli ' + dur(c.sinceDiaper) + ' oldu.');
    } else { s.discomfort = 0.35; add('discomfort', 'Bez değişimi kayıtlı değil.'); }

    const allMet = c.sinceFeed != null && c.sinceFeed < 0.5 * c.feedInt &&
      c.awakeFor != null && c.awakeFor < 0.5 * c.wakeWin && c.sinceDiaper != null && c.sinceDiaper < HOUR;
    s.comfort = allMet ? 0.45 : 0.25;
    if (allMet) add('comfort', 'Karnı tok, yeni uyanmış, bezi temiz: belki sadece yakınlık istiyor.');
    return { s, why };
  }

  // ---------- sound ----------
  function zOf(k, v) {
    const r = REF && REF.ref[k];
    if (!r) return 0;
    if (r.cap != null) v = Math.min(v, r.cap);
    if (r.log) v = Math.log(Math.max(v, 1e-6));
    return (v - r.mean) / (r.sd || 1);
  }
  function soundInfo(f) {
    if (!REF) return null;
    const pitch = 0.5 * zOf('f0_med', f.f0_med) + 0.5 * zOf('f0_p90', f.f0_p90);
    const cont = zOf('voiced_frac', f.voiced_frac);
    const pz = zOf('pause_mean', f.pause_mean);
    const pain = pitch + cont - 0.5 * pz;
    const fussy = -pitch - cont + 0.5 * pz;
    return { pitch, cont, pain: pain > REF.flags.pain_threshold, fussy: fussy > REF.flags.fussy_threshold };
  }
  function vec(f) { return REF.personal_features.map(k => zOf(k, f[k])); }
  function dist(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s); }

  // per-baby nearest neighbours; earns weight only by beating the majority guess on her own labelled cries
  function personalModel(evs, f) {
    if (!REF) return { n: 0, weight: 0, p: null };
    const lab = labels(evs);
    const pool = evs.filter(e => e.type === 'cry' && e.data.features && lab[e.id] && lab[e.id].reason)
      .map(e => ({ v: vec(e.data.features), label: lab[e.id].reason }));
    const n = pool.length;
    const predict = (v, set) => {
      const p = {}; let tot = 0.5 * KEYS.length;
      KEYS.forEach(k => { p[k] = 0.5; });
      set.map(e => ({ d: dist(v, e.v), l: e.label })).sort((a, b) => a.d - b.d).slice(0, 5)
        .forEach(x => { const w = 1 / (x.d + 0.5); p[x.l] += w; tot += w; });
      KEYS.forEach(k => { p[k] /= tot; });
      return p;
    };
    let acc = null, baseAcc = null, weight = 0;
    if (n >= 8) {
      let hit = 0, base = 0;
      for (let i = 0; i < n; i++) {
        const rest = pool.filter((_, j) => j !== i);
        const p = predict(pool[i].v, rest);
        if (KEYS.reduce((a, b) => (p[a] >= p[b] ? a : b)) === pool[i].label) hit++;
        const cnt = {};
        rest.forEach(e => { cnt[e.label] = (cnt[e.label] || 0) + 1; });
        if (Object.keys(cnt).reduce((a, b) => (cnt[a] >= cnt[b] ? a : b)) === pool[i].label) base++;
      }
      acc = hit / n; baseAcc = base / n;
      const skill = (acc - baseAcc) / Math.max(0.05, 1 - baseAcc);
      weight = Math.max(0, Math.min(1, skill * 2)) * Math.min(1, n / 15);
    }
    return { n, acc, baseAcc, weight, p: f && n >= 3 ? predict(vec(f), pool) : null };
  }

  function rank(evs, now, f) {
    const c = context(evs, now);
    const { s, why } = contextScores(c);
    const snd = f ? soundInfo(f) : null;
    const notes = [];
    if (snd) {
      const pitchWord = snd.pitch > 1 ? 'yüksek perdeden' : snd.pitch < -1 ? 'alçak perdeden' : 'orta perdeden';
      const pauseWord = snd.cont > 1 ? 'neredeyse hiç ara vermeden' : snd.cont < -1 ? 'sık sık durarak' : 'arada nefes alarak';
      notes.push('Ağlama ' + pitchWord + ' (yaklaşık ' + Math.round(f.f0_med) + ' Hz), ' + pauseWord + '.');
      if (snd.pain) s.belly *= 1.4;
      if (snd.fussy) {
        s.tired *= 1.25; s.comfort *= 1.25;
        notes.push('Alçak perdeden, ara vere vere: mızmızlanma tipi bir ağlama. Bu daha çok yorgunluk ya da ilgi isteğiyle görülür.');
      }
    }
    const pm = personalModel(evs, f);
    if (pm.p && pm.weight > 0) {
      KEYS.forEach(k => { s[k] *= Math.pow(pm.p[k] * KEYS.length, pm.weight); });
      const best = KEYS.reduce((a, b) => (pm.p[a] >= pm.p[b] ? a : b));
      notes.push('Sesi, daha önce "' + REASONS[best].name.toLowerCase() + '" diye işaretlediğin ağlamalarına benziyor.');
    }
    const tot = KEYS.reduce((a, k) => a + s[k], 0);
    const list = KEYS.map(k => ({ k, p: s[k] / tot, why: why[k] || [] })).sort((a, b) => b.p - a.p);
    return { list, notes, snd, pm, ctx: c };
  }

  // ---------- recording ----------
  const WORKLET = 'class R extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor("na-rec",R)';
  let rec = null;
  async function startRecording(onChunk) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AC) throw { code: 'unsupported' };
    const ac = new AC();                     // created inside the tap, before any await (iOS)
    const resumed = ac.resume();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    } catch (e) {
      ac.close();
      throw { code: e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'denied' : 'nomic' };
    }
    await resumed;
    const src = ac.createMediaStreamSource(stream);
    const chunks = [];
    const take = c => { chunks.push(c); onChunk(c); };
    let node;
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ac.audioWorklet.addModule(url);
      node = new AudioWorkletNode(ac, 'na-rec');
      node.port.onmessage = e => take(e.data);
      src.connect(node);
    } catch (e) {
      node = ac.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = e => take(new Float32Array(e.inputBuffer.getChannelData(0)));
      src.connect(node);
      node.connect(ac.destination);   // ScriptProcessor only runs when connected; it outputs silence
    }
    rec = { ac, stream, node, src, chunks };
    return rec;
  }
  function stopRecording() {
    if (!rec) return null;
    const r = rec; rec = null;
    try { r.src.disconnect(); r.node.disconnect(); } catch (e) { /* already gone */ }
    r.stream.getTracks().forEach(t => t.stop());
    const sr = r.ac.sampleRate;
    r.ac.close();
    let len = 0;
    for (const c of r.chunks) len += c.length;
    const x = new Float32Array(len);
    let o = 0;
    for (const c of r.chunks) { x.set(c, o); o += c.length; }
    return { x, sr };
  }

  // ---------- rings ----------
  const canvas = document.getElementById('rings');
  const g = canvas.getContext('2d');
  let level = 0, target = 0, anim = 0;
  function css(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
  function drawRings() {
    const w = canvas.width, h = canvas.height, cx = w / 2, cy = h / 2;
    g.clearRect(0, 0, w, h);
    level += (target - level) * 0.25;
    const lamp = css('--lamp') || '#f2a65a';
    const base = 176;
    for (let i = 0; i < 3; i++) {
      const r = base + 14 + i * 16 + level * (40 + i * 18);
      g.beginPath();
      g.arc(cx, cy, Math.min(r, w / 2 - 2), 0, Math.PI * 2);
      g.strokeStyle = lamp;
      g.globalAlpha = (rec ? 0.55 : 0.18) * (1 - i * 0.28);
      g.lineWidth = rec ? 3 : 2;
      g.stroke();
    }
    g.globalAlpha = 1;
    if (rec) anim = requestAnimationFrame(drawRings);
  }

  // ---------- listening flow ----------
  const $ = id => document.getElementById(id);
  let timer = 0, wake = null, startedAt = 0;
  async function listen() {
    if (rec) return;
    const result = $('result');
    result.hidden = true;
    $('hint').textContent = 'Mikrofon açılıyor…';
    try {
      await startRecording(c => {
        let e = 0;
        for (let i = 0; i < c.length; i++) e += c[i] * c[i];
        const db = 10 * Math.log10(e / c.length + 1e-12);
        target = Math.max(0, Math.min(1, (db + 60) / 45));
      });
    } catch (err) {
      const msg = {
        unsupported: 'Bu tarayıcı mikrofonu desteklemiyor. Safari ya da Chrome ile, https adresinden aç.',
        denied: 'Mikrofon izni verilmedi. Tarayıcı ayarlarından bu siteye mikrofon izni ver, sonra tekrar dene.',
        nomic: 'Mikrofon açılamadı. Başka bir uygulama kullanıyor olabilir.',
      }[err && err.code] || 'Mikrofon açılamadı.';
      $('hint').textContent = msg;
      return;
    }
    try { wake = navigator.wakeLock ? await navigator.wakeLock.request('screen') : null; } catch (e) { wake = null; }
    startedAt = Date.now();
    $('listen').classList.add('listening');
    $('lampSub').textContent = 'dinliyorum';
    $('cancel').hidden = false;
    cancelAnimationFrame(anim);
    anim = requestAnimationFrame(drawRings);
    tick();
    timer = setInterval(tick, 200);
  }
  function tick() {
    const left = LISTEN_SEC - (Date.now() - startedAt) / 1000;
    $('lampText').textContent = String(Math.max(1, Math.ceil(left)));
    $('hint').textContent = target > 0.35 ? 'Ses geliyor…' : 'Ses çok kısık. Telefonu biraz daha yaklaştır.';
    if (left <= 0) finish();
  }
  function resetLamp() {
    clearInterval(timer);
    cancelAnimationFrame(anim);
    target = 0; level = 0;
    if (wake) { wake.release().catch(() => {}); wake = null; }
    $('listen').classList.remove('listening');
    $('lampText').textContent = 'Dinle';
    $('lampSub').textContent = LISTEN_SEC + ' saniye';
    $('cancel').hidden = true;
    drawRings();
  }
  function cancel() {
    stopRecording();
    resetLamp();
    $('hint').textContent = 'Vazgeçildi.';
  }
  async function finish() {
    const audio = stopRecording();
    resetLamp();
    if (!audio) return;
    $('hint').textContent = 'İnceliyorum…';
    await refReady;
    await new Promise(r => setTimeout(r, 30));
    const a = window.CryAnalyzer.analyze(audio.x, audio.sr);
    $('hint').textContent = 'Ağlarken telefonu bebeğe yarım metre yaklaştır ve Dinle\'ye bas.';
    if (!a.ok) return showNoCry(a);
    const now = Date.now();
    const evs = live();
    const r = rank(evs, now, a.features);
    const feats = {};
    for (const k in a.features) feats[k] = Number(a.features[k].toPrecision(5));
    const cry = addEvent('cry', now, {
      features: feats, voicedSec: Number(a.cry.voicedSec.toFixed(1)),
      flags: r.snd ? { pain: r.snd.pain, fussy: r.snd.fussy } : null,
      top: r.list.slice(0, 3).map(x => ({ k: x.k, p: Number(x.p.toFixed(3)) })),
    });
    showResult(r, cry, a);
    render();
  }

  function showNoCry(a) {
    const box = $('result');
    box.replaceChildren();
    const msg = {
      quiet: 'Ses çok kısıktı. Telefonu bebeğe yarım metre kadar yaklaştırıp tekrar dene.',
      nocry: 'Bu 10 saniyede ağlama sesi bulamadım. Ağlarken tekrar dene.',
      notcry: 'Duyduğum ses ağlamaya benzemiyor: konuşma, müzik ya da başka bir ses olabilir.',
      short: 'Kayıt çok kısa kaldı. Tekrar dene.',
    }[a.reason] || 'Ağlamayı ayırt edemedim. Tekrar dene.';
    box.append(
      el('p', { class: 'eyebrow', text: 'Ağlama duyamadım' }),
      el('p', { class: 'prose', style: 'margin:0', text: msg }),
      el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: 'Tekrar dinle', onclick: listen }),
        el('button', { class: 'pill', text: 'Sadece kayıtlara göre tahmin et', onclick: () => showResult(rank(live(), Date.now(), null), null, null) }),
      ]),
    );
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function levelWord(p) { return p >= 0.3 ? 'Yüksek' : p >= 0.17 ? 'Orta' : 'Düşük'; }

  function showResult(r, cry, a) {
    const box = $('result');
    box.replaceChildren();
    const [t1, t2] = r.list;
    const clear = t1.p - t2.p >= 0.08;
    box.append(el('p', { class: 'eyebrow', text: a ? 'Dinledim · ' + a.cry.voicedSec.toFixed(1).replace('.', ',') + ' sn ağlama' : 'Sadece kayıtlara göre' }));
    if (r.snd && r.snd.pain) {
      box.append(el('div', { class: 'alert', role: 'alert' }, [
        el('strong', { text: 'Ağrı ağlamasına benziyor' }),
        el('p', { text: 'Yüksek perdeden ve neredeyse hiç ara vermeden ağlıyor; araştırmalarda ağrı ağlamasının en belirgin iki işareti bunlar. Gaz, sıkan bir kıyafet, parmağa dolanmış saç teli ve ateş kontrol et.' }),
        el('p', { text: '3 aydan küçük bebekte 38 °C ve üzeri ateş varsa ya da ağlama hiçbir şeyle geçmiyorsa doktoru ara.' }),
      ]));
    }
    box.append(el('h2', { class: clear ? 'answer' : 'answer two', text: clear ? REASONS[t1.k].short : REASONS[t1.k].short + ' ya da ' + REASONS[t2.k].short.toLowerCase() }));
    box.append(el('p', { class: 'answer-sub', text: clear ? 'En olası neden' : 'İki ihtimal yakın' }));

    const bars = el('ul', { class: 'bars' });
    const max = t1.p;
    r.list.forEach((x, i) => {
      bars.append(el('li', { class: 'bar' + (i === 0 || (!clear && i === 1) ? ' top' : '') }, [
        el('span', { class: 'name', text: REASONS[x.k].name }),
        el('span', { class: 'lvl', text: levelWord(x.p) }),
        el('span', { class: 'track' }, el('span', { class: 'fill', style: 'width:' + Math.round(100 * x.p / max) + '%' })),
      ]));
    });
    box.append(bars);

    const why = el('ul', { class: 'why' });
    r.notes.forEach(t => why.append(el('li', { text: t })));
    t1.why.forEach(t => why.append(el('li', { text: t })));
    if (!clear) t2.why.forEach(t => why.append(el('li', { text: t })));
    if (!r.ctx.hasBirth) why.append(el('li', { text: 'Doğum tarihi girilmedi; 3 aylık varsayıyorum. Ayarlar\'dan gir.' }));
    box.append(el('p', { class: 'eyebrow', text: 'Neden böyle düşündüm' }), why);

    const tryBox = el('div', { class: 'try' }, [el('p', { class: 'eyebrow', text: 'Şunu dene' }), el('p', { text: REASONS[t1.k].tip })]);
    if (!clear) tryBox.append(el('p', { text: REASONS[t2.k].tip }));
    box.append(tryBox);

    if (cry) box.append(feedbackBlock(cry.id, null));
    box.append(el('button', { class: 'text-btn', style: 'align-self:flex-start;padding-left:0', text: 'Tekrar dinle', onclick: listen }));
    box.hidden = false;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function feedbackBlock(cryId, onDone) {
    const wrap = el('div', { class: 'card', style: 'padding:0;border:0;background:none;gap:10px' });
    const current = labels(live())[cryId];
    wrap.append(el('p', { class: 'eyebrow', text: 'Ne işe yaradı?' }));
    const row = el('div', { class: 'fb' });
    const note = el('p', { class: 'done', hidden: '' });
    FEEDBACK.forEach(o => {
      const b = el('button', {
        class: current && current.fb === o.id ? 'on' : '',
        text: o.text,
        onclick: () => {
          const now = Date.now();
          addEvent('label', now, { target: cryId, reason: o.label, fb: o.id });
          let extra = '';
          if (o.log && !(current && current.fb === o.id)) { addEvent(o.log, now); extra = ' ' + EVENT_TEXT[o.log] + ' olarak da kaydettim (' + hm(now) + ').'; }
          row.querySelectorAll('button').forEach(x => x.classList.remove('on'));
          b.classList.add('on');
          note.textContent = 'Kaydedildi.' + extra;
          note.hidden = false;
          render();
          if (onDone) setTimeout(onDone, 900);
        },
      });
      row.append(b);
    });
    wrap.append(row, note);
    return wrap;
  }

  // ---------- sheets ----------
  function openSheet(build) {
    const sheet = $('sheet');
    sheet.replaceChildren();
    build(sheet);
    $('scrim').hidden = false;
    const first = sheet.querySelector('button, input');
    if (first) first.focus({ preventScroll: true });
  }
  function closeSheet() { $('scrim').hidden = true; }
  $('scrim').addEventListener('click', e => { if (e.target === $('scrim')) closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

  function timeSheet(title, types) {
    openSheet(sheet => {
      let type = types[0];
      sheet.append(el('h2', { text: title }));
      if (types.length > 1) {
        const seg = el('div', { class: 'fb' });
        types.forEach(t => seg.append(el('button', {
          class: t === type ? 'on' : '', text: EVENT_TEXT[t],
          onclick: e => { type = t; seg.querySelectorAll('button').forEach(b => b.classList.remove('on')); e.currentTarget.classList.add('on'); },
        })));
        sheet.append(seg);
      }
      const opts = el('div', { class: 'opts' });
      const log = at => { addEvent(type, at); closeSheet(); render(); };
      [['Şimdi', 0], ['10 dk önce', 10], ['30 dk önce', 30], ['1 sa önce', 60], ['1,5 sa önce', 90], ['2 sa önce', 120]].forEach(([t, m], i) => {
        opts.append(el('button', { class: i === 0 ? 'primary' : '', text: t, onclick: () => log(Date.now() - m * MIN) }));
      });
      sheet.append(opts);
      const tin = el('input', { type: 'time', id: 'customTime', value: hm(Date.now()) });
      sheet.append(el('div', { class: 'field' }, [el('label', { for: 'customTime', text: 'Ya da saat seç' }),
        el('div', { class: 'row' }, [tin, el('button', {
          class: 'pill', text: 'Kaydet', onclick: () => {
            const [h, m] = (tin.value || '').split(':').map(Number);
            if (isNaN(h)) return;
            const d = new Date(); d.setHours(h, m, 0, 0);
            let t = d.getTime();
            if (t > Date.now() + MIN) t -= DAY;   // a time later than now means last night
            log(t);
          },
        })])]));
      sheet.append(el('button', { class: 'text-btn', text: 'Kapat', onclick: closeSheet }));
    });
  }

  function settingsSheet() {
    const evs = live();
    const s = settings(evs);
    const pm = personalModel(evs, null);
    openSheet(sheet => {
      sheet.append(el('h2', { text: 'Ayarlar' }));
      const nm = el('input', { id: 'setName', value: s.name || '', autocomplete: 'off', placeholder: 'Örn. Elif' });
      const bd = el('input', { id: 'setBirth', type: 'date', value: s.birth || '' });
      sheet.append(el('div', { class: 'field' }, [el('label', { for: 'setName', text: 'Adı' }), nm]));
      sheet.append(el('div', { class: 'field' }, [el('label', { for: 'setBirth', text: 'Doğum tarihi' }), bd]));
      sheet.append(el('button', { class: 'primary', text: 'Kaydet', onclick: () => { addEvent('settings', Date.now(), { name: nm.value.trim(), birth: bd.value }); closeSheet(); render(); } }));

      if (CFG.supabaseUrl && CFG.supabaseKey) sheet.append(syncSection());

      const who = s.name || 'Bebek';
      const learn = pm.n === 0 ? 'Henüz etiketli ağlama yok. Her dinlemeden sonra "Ne işe yaradı?" sorusunu cevapla.'
        : pm.n < 8 ? pm.n + ' etiketli ağlama var. 8 olunca uygulama kendini bu kayıtlarda test etmeye başlar.'
          : pm.n + ' etiketli ağlama. Kendi kayıtlarında sesten tahmin isabeti %' + Math.round(pm.acc * 100) +
            ' (en sık nedeni hep söylemek %' + Math.round(pm.baseAcc * 100) + ' tutardı). ' +
            (pm.weight > 0 ? 'Bu yüzden ses tahmine %' + Math.round(pm.weight * 100) + ' ağırlıkla katılıyor.' : 'Şanstan iyi değil, bu yüzden şimdilik hesaba katılmıyor.');
      const ev = REF && REF.evaluation;
      sheet.append(el('div', { class: 'prose' }, [
        el('p', { class: 'eyebrow', text: 'Nasıl çalışır' }),
        el('p', { text: 'Telefon ' + LISTEN_SEC + ' saniye dinler; ağlamanın perdesini, ne kadar kesintisiz sürdüğünü ve aralarını ölçer. Ses kaydı saklanmaz, telefondan çıkmaz; yalnızca bu ölçümler kaydedilir.' }),
        el('p', { text: 'Hazır bir "şu ses = açlık" sözlüğü güvenilir değil. Dunstan Baby Language bağımsız olarak doğrulanmadı. Donate-a-Cry kayıtlarıyla yaptığımız testte (' + (ev ? ev.groups : 206) + ' bebekten ' + (ev ? ev.n : 413) + ' ağlama) sesten neden tahmini şans seviyesinde kaldı: 5 nedende %' + (ev ? (ev.balanced_accuracy * 100).toFixed(1).replace('.', ',') : '20,3') + ' isabet, şans %20.' }),
        el('p', { text: 'Sesten güvenilir ayırt edilen tek şey ağrı ağlaması. UCLA\'nın ChatterBaby çalışması ağrı ağlamalarını %90,7 doğrulukla buldu: yüksek perde ve az sessizlik. Uygulama bu ikisine bakarak ağrıya benzeyen ağlamayı işaretler.' }),
        el('p', { text: 'Nedenleri asıl sıralayan, son beslenme, uyanık kalma süresi, bez, yaş ve saattir. Hızlı kayıt düğmelerini kullandıkça tahmin iyileşir.' }),
        el('p', { text: who + ' için öğrenme: ' + learn }),
        el('p', { text: 'Tıbbi cihaz değildir. Endişelendiğinde doktoruna danış.' }),
      ]));

      const del = el('button', { class: 'danger', text: 'Bu telefondaki tüm kayıtları sil' });
      let armed = false;
      del.addEventListener('click', () => {
        if (!armed) { armed = true; del.textContent = 'Emin misin? Silmek için tekrar bas'; return; }
        try { ['na.events', 'na.pending', 'na.family', 'na.since'].forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
        store.events = []; store.pending = new Set(); store.family = null; store.since = null;
        closeSheet(); $('result').hidden = true; render();
      });
      sheet.append(del, el('button', { class: 'text-btn', text: 'Kapat', onclick: closeSheet }));
    });
  }

  // ---------- family sync (Supabase, optional) ----------
  let syncState = 'off';
  async function rpc(fn, body) {
    const h = { apikey: CFG.supabaseKey, 'Content-Type': 'application/json' };
    if (!/^sb_/.test(CFG.supabaseKey)) h.Authorization = 'Bearer ' + CFG.supabaseKey;
    const r = await fetch(CFG.supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/' + fn, { method: 'POST', headers: h, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(fn + ' ' + r.status);
    return r.json();
  }
  let syncing = false, syncAgain = false;
  async function sync() {
    if (!CFG.supabaseUrl || !CFG.supabaseKey || !store.family) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    try {
      const pend = store.events.filter(e => store.pending.has(e.id));
      for (let i = 0; i < pend.length; i += 200) {
        const part = pend.slice(i, i + 200);
        await rpc('na_push', { p_family: store.family, p_events: part.map(e => ({ id: e.id, type: e.type, at: new Date(e.at).toISOString(), data: e.data })) });
        part.forEach(e => store.pending.delete(e.id));
        save();
      }
      // pull with 5 min overlap; ids dedupe
      let since = store.since ? new Date(Date.parse(store.since) - 5 * MIN).toISOString() : '1970-01-01T00:00:00Z';
      const have = new Set(store.events.map(e => e.id));
      let added = 0;
      for (;;) {
        const rows = await rpc('na_pull', { p_family: store.family, p_since: since });
        for (const row of rows) {
          if (!have.has(row.id)) { store.events.push({ id: row.id, type: row.type, at: Date.parse(row.at), data: row.data || {} }); have.add(row.id); added++; }
        }
        if (rows.length) { since = rows[rows.length - 1].created_at; store.since = since; }
        if (rows.length < 1000) break;
      }
      save();
      syncState = 'ok';
      if (added) render();
    } catch (e) {
      syncState = 'error';
    }
    syncing = false;
    if (syncAgain) { syncAgain = false; sync(); }
  }
  function joinLink() { return location.origin + location.pathname + '#aile=' + store.family; }
  function syncSection() {
    const box = el('div', { class: 'prose' }, [el('p', { class: 'eyebrow', text: 'Aile eşitleme' })]);
    if (!store.family) {
      box.append(el('p', { text: 'İki telefon aynı kayıtları görsün: beslenme saatleri, uyku, bez ve "ne işe yaradı" cevapları. Ses kaydı gönderilmez.' }));
      box.append(el('button', {
        class: 'pill', text: 'Eşitlemeyi aç', onclick: () => {
          const b = new Uint8Array(18); crypto.getRandomValues(b);
          store.family = Array.from(b, x => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('');
          store.events.forEach(e => store.pending.add(e.id));
          save(); sync(); settingsSheet();
        },
      }));
      const code = el('input', { id: 'joinCode', placeholder: 'Diğer telefondaki kod', autocomplete: 'off' });
      box.append(el('div', { class: 'field' }, [el('label', { for: 'joinCode', text: 'Diğer telefonda zaten açıksa kodu gir' }),
        el('div', { class: 'row' }, [code, el('button', { class: 'pill', text: 'Katıl', onclick: () => joinFamily(code.value) })])]));
    } else {
      box.append(el('p', { text: syncState === 'error' ? 'Şu an eşitlenemiyor; kayıtlar telefonda bekliyor, bağlantı gelince gönderilir.' : 'Açık. Diğer telefonda bu bağlantıyı aç:' }));
      const link = joinLink();
      box.append(el('div', { class: 'code', text: link }));
      const copy = el('button', { class: 'pill', text: 'Bağlantıyı kopyala' });
      copy.addEventListener('click', () => {
        navigator.clipboard.writeText(link).then(() => { copy.textContent = 'Kopyalandı'; }, () => { copy.textContent = 'Kopyalanamadı: yukarıdan seç'; });
      });
      box.append(el('div', { class: 'row' }, [copy, el('button', { class: 'text-btn', text: 'Bu telefonda kapat', onclick: () => { store.family = null; store.since = null; save(); settingsSheet(); } })]));
    }
    return box;
  }
  function joinFamily(code) {
    code = (code || '').trim().replace(/^.*#aile=/, '');
    if (!/^[a-z0-9]{18,64}$/.test(code)) return;
    store.family = code; store.since = null;
    store.events.forEach(e => store.pending.add(e.id));
    save(); sync();
    if (!$('scrim').hidden) settingsSheet();
  }

  // ---------- render ----------
  function chip(id, value, warm) {
    const b = $(id), v = b.querySelector('.v');
    v.textContent = value || 'Kaydet';
    v.classList.toggle('none', !value);
    b.classList.toggle('warm', !!warm);
  }
  function render() {
    const now = Date.now();
    const evs = live();
    const s = settings(evs);
    const birth = parseBirth(s.birth);
    $('babyName').textContent = s.name || 'Bebek';
    $('babyAge').textContent = birth ? ageText(birth, now) : 'Doğum tarihi girilmedi';
    $('setupCard').hidden = !!birth;
    const c = context(evs, now);
    chip('chipFeed', c.sinceFeed != null ? ago(c.sinceFeed) : null, c.sinceFeed != null && c.sinceFeed > 0.85 * c.feedInt);
    chip('chipSleep', c.awakeFor != null ? 'Uyanık · ' + dur(c.awakeFor) : c.asleepFor != null ? 'Uyuyor · ' + dur(c.asleepFor) : null,
      c.awakeFor != null && c.awakeFor > 0.9 * c.wakeWin);
    chip('chipDiaper', c.sinceDiaper != null ? ago(c.sinceDiaper) : null, c.sinceDiaper != null && c.sinceDiaper > 3 * HOUR);
    const burp = lastOf(evs, 'burp');
    chip('chipBurp', burp ? ago(now - burp.at) : null, false);

    const log = $('log');
    log.replaceChildren();
    const lab = labels(evs);
    const shown = evs.filter(e => EVENT_TEXT[e.type] || e.type === 'cry').slice(-25).reverse();
    if (!shown.length) log.append(el('li', { style: 'display:block' }, el('p', { class: 'empty', text: 'Henüz kayıt yok. Beslenme, uyku ve bez saatlerini yukarıdaki düğmelerle kaydet; tahminler bunlarla çalışır.' })));
    shown.forEach(e => {
      let main, sub = null;
      if (e.type === 'cry') {
        const top = e.data.top && e.data.top[0];
        main = 'Ağladı' + (e.data.flags && e.data.flags.pain ? ' · ağrıya benzer' : '');
        const l = lab[e.id];
        const fb = l && FEEDBACK.find(o => o.id === l.fb);
        sub = el('small', null, [document.createTextNode((top ? 'Tahmin: ' + REASONS[top.k].name : '') + (fb ? ' · Sonuç: ' + fb.text : ''))]);
        if (!l) {
          sub.append(document.createTextNode(' · '));
          sub.append(el('button', { class: 'text-btn', style: 'padding:0;font-size:13px', text: 'Ne işe yaradı?', onclick: () => openSheet(sh => { sh.append(el('h2', { text: when(e.at) + ' ağlaması' }), feedbackBlock(e.id, closeSheet), el('button', { class: 'text-btn', text: 'Kapat', onclick: closeSheet })); }) }));
        }
      } else main = EVENT_TEXT[e.type];
      log.append(el('li', null, [
        el('span', { class: 't', text: when(e.at) }),
        el('span', { class: 'd' }, [document.createTextNode(main), sub]),
        el('button', { class: 'x', 'aria-label': 'Sil', text: '×', onclick: () => { addEvent('del', Date.now(), { target: e.id }); render(); } }),
      ]));
    });
  }

  // ---------- wire up ----------
  $('listen').addEventListener('click', () => { if (rec) finish(); else listen(); });
  $('cancel').addEventListener('click', cancel);
  $('openSettings').addEventListener('click', settingsSheet);
  $('chipFeed').addEventListener('click', () => timeSheet('Ne zaman beslendi?', ['feed']));
  $('chipSleep').addEventListener('click', () => {
    const c = context(live(), Date.now());
    timeSheet('Uyku', c.asleepFor != null ? ['wake', 'sleep'] : ['sleep', 'wake']);
  });
  $('chipDiaper').addEventListener('click', () => timeSheet('Bez ne zaman değişti?', ['diaper']));
  $('chipBurp').addEventListener('click', () => timeSheet('Gazı ne zaman çıktı?', ['burp']));
  $('setupSave').addEventListener('click', () => {
    const birth = $('setupBirth').value;
    if (!parseBirth(birth)) { $('setupBirth').focus(); return; }
    addEvent('settings', Date.now(), { name: $('setupName').value.trim(), birth });
    render();
  });

  const m = location.hash.match(/^#aile=([a-z0-9]{18,64})$/);
  if (m) { joinFamily(m[1]); history.replaceState(null, '', location.pathname + location.search); }

  render();
  drawRings();
  sync();
  setInterval(() => { if (!document.hidden) render(); }, 30e3);
  setInterval(() => { if (!document.hidden) sync(); }, 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); sync(); } });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

  // test hook: lets the headless check drive the pipeline with a file instead of the mic
  window.__NA = { rank, live, analyzeAndShow: (x, sr) => { const a = window.CryAnalyzer.analyze(x, sr); if (!a.ok) return showNoCry(a), a; const r = rank(live(), Date.now(), a.features); showResult(r, null, a); return a; } };
})();
