# Neden Ağlıyor

Phone web app: tap **Dinle**, it listens for 10 s and ranks the likely reasons a baby is crying.

## How the guess is made
- **Context drives the ranking:** time since last feed (age default or the baby's own median interval), time awake vs. age wake window, diaper, recent burp, age and hour.
- **Sound** (`analyzer.js`, runs on the phone, audio never stored): detects that it is a cry (rejects speech, noise, silence), measures pitch, continuity and pauses. Flags *pain-like* cries (high pitch + little silence, the ChatterBaby cues) and *fussy* cries (low pitch + many pauses).
- **Per-baby learning:** each "Ne işe yaradı?" answer labels the cry. A nearest-neighbour model on her own cries only gets weight once it beats the majority guess in leave-one-out on her data.

## Why there is no generic "sound → reason" model
`tools/evaluate.py` on the Donate-a-Cry corpus (413 cries, 206 recorders, grouped 5-fold CV ×10):
best balanced accuracy 0.203 for 5 reasons, chance 0.20, label-shuffle 0.197. Labels are parents' guesses and 84% "hungry".

## Files
- `index.html`, `app.js`, `analyzer.js`, `model.json` (reference feature stats), `sw.js`, `manifest.webmanifest`
- `config.js` – optional Supabase family sync (`supabase/schema.sql`)
- `tools/extract.js` (features from WAVs), `tools/evaluate.py`, `tools/selftest.js`

Run locally: `python3 -m http.server 8787` → http://localhost:8787 (mic needs https or localhost).
