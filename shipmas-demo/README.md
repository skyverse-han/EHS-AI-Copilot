# EHS AI Copilot — Hazard & Risk Copilot (Merry Shipmas 2026)

A zero-install, working slice of [EHS-AI-Copilot](https://github.com/skyverse-han/EHS-AI-Copilot),
the local-first EHS management workbench for Chinese manufacturers (Electron + React + TypeScript + SQLite:
regulation compliance, clause evaluation, risk grading, permit-to-work, safety training, zh/en UI).

**Live demo:** open `index.html` in any browser — no build step, no server, works offline.
Or enable GitHub Pages on this repo (Settings → Pages → deploy from `main`, root) and share the URL.

## What it does

1. **Log a hazard** — title, area, category, description.
2. **Score the risk with the LEC method** — D = L (likelihood) × E (exposure) × C (consequence),
   graded Low / Medium / High / Critical, with rule-based control advice per level and category
   (hierarchy of controls, LOTO, gas testing, fall protection, …).
3. **Track rectification to closure** — Open → Rectifying → Verified & closed, with a live
   dashboard (totals, open items, high+critical count, closure rate).
4. **Permit-to-work pre-check** — hot work, confined space, work at height, electrical work:
   every pre-check must pass before work may start.
5. **Export a Markdown report** of the hazard register.
6. **Bilingual UI** — English / 简体中文 toggle, mirroring the desktop app. Data persists in
   `localStorage`; nothing leaves the browser.

## Why

Plant EHS engineers still track hazards in spreadsheets: scoring is inconsistent, rectification
stalls invisibly, and permit checks live on paper. EHS AI Copilot puts regulation text, clause
evaluation, risk grading, hazard rectification, dangerous-work permits and training in one
per-enterprise dataset, with humans confirming every AI suggestion. This demo ships the
hazard → risk → rectification loop as a single HTML file anyone can run.

## Run / verify

```bash
# any static server, or just open the file
python3 -m http.server 8000   # then visit http://localhost:8000
```

Sample hazards (one click) demonstrate all four risk bands. LEC bands used here are simplified
(D<20 low · 20–70 medium · 70–160 high · ≥160 critical); advice must be confirmed by a qualified
EHS professional.

Built during Merry Shipmas (Dec 12–19, 2026) by Tianyu Han (Founder, EHS engineer, Qingdao).
