# Building Health Score (PoC)

> **UI:** a React + Vite + TypeScript + Tailwind v4 app with shadcn-style Radix components, Framer Motion, react-leaflet and Recharts, in `frontend/`.
> - Build it with `cd frontend && npm install && npm run build`. The output goes to `web_dist/`, which FastAPI serves automatically; the legacy `web/` UI is the fallback if `web_dist/` doesn't exist.
> - Node is only needed to *build*, not to run the demo.
> - For development: run `npm run dev` (Vite proxies `/api` to `:8000`).

A real estate risk intelligence platform with two sectors:

| Sector | For | Input | What it does |
|---|---|---|---|
| **Condo & HOA Risk Intelligence** (`#/condo`) | Lenders, insurers | The association's document package | Citation-verified document AI, photo inspection, special-assessment forecast, Fannie Mae checks |
| **Property Intelligence** (`#/property`) | Buyers, real estate agents | **Just an address** | Public-record research (OSINT), buyer-weighted fit score, AI buyer brief |

### Property Intelligence data sources (all free; verified working)
| Data | Source |
|---|---|
| Address → coordinates and census tract | US Census Geocoder |
| Flood zone; whether flood insurance is mandatory | FEMA National Flood Hazard Layer |
| 18 natural hazards (hurricane, wildfire, hail, earthquake…) | FEMA National Risk Index (census tract) |
| Violent and property crime per 100k vs. state and US | FBI Crime Data Explorer (agency level). Works with no key (uses the CDE site backend); set `FBI_API_KEY` (free at api.data.gov) to use the official API first. `DEMO_KEY` alone is capped at ~10 requests/hour |
| Nearest public schools | NCES EDGE (distance only; ratings need a licensed source) |
| Amenities and noise/environment sources | OpenStreetMap Overpass |
| Median home value, rent, % owner-occupied, median year built | Census ACS via Census Reporter |

- **Fair Housing by design:** no demographic data. Each section is scored separately, the buyer sets priorities to get a personal *fit* score, and the AI brief is filtered for demographic or "good/bad neighborhood" language.
- **Caching:** responses are cached under `data/property_cache/`, so reports stay fast and offline-safe and respect rate limits.
- Pre-run the demo addresses (public landmarks only):
  `uv run python -m app.property.pipeline "1700 Convention Center Dr, Miami Beach, FL 33139" ...`
- **Privacy:** property searches send only the searched address and coordinates to these public services. The condo document sector stays fully local.

---

## Condo & HOA sector

AI risk intelligence for condo and HOA buildings, built for **mortgage lenders, insurers and buyers**.

Upload an association's document package and the app will:
1. **Read** every page with a local LLM. Facts covered: reserves, budget, insurance, engineering findings, litigation, special assessments and deferred maintenance.
2. **Verify** each fact. Every extracted fact must quote its source page, and the quote is checked against the PDF text. Unverifiable facts are excluded from scoring.
3. **Inspect** building photos with a local vision model, rating roof and facade condition.
4. **Forecast** the probability of a special assessment over $5k per unit within 3 years. Uses LightGBM with per-feature explanations.
5. **Check** Fannie Mae condo rules, including the **15% reserve minimum effective Jan 4, 2027**.
6. **Score** the building from 0 to 100, with sub-scores and an AI executive summary built only from verified facts.

Everything runs locally. No document data leaves the machine.

> PoC caveats: the four buildings are **fictional**, and the model is trained on a **synthetic** portfolio. The simulation is documented in `data_gen/portfolio.py` and calibrated to public statistics. Climate scores are illustrative.

## Architecture
```
Presenter's PC (browser) --LAN--> This PC: FastAPI :8000 (passphrase)
                                     |-- Ollama on 127.0.0.1:11434 (never exposed)
                                     |     qwen2.5:32b · qwen2.5vl:7b · nomic-embed-text
                                     |-- LightGBM model (data/model)
                                     '-- cached results (data/results) -> demo mode if AI is offline
```

## Setup (one time, on the PC with the GPU)
```powershell
winget install Ollama.Ollama
ollama pull qwen2.5:32b         # ~20 GB, document reasoning
ollama pull qwen2.5vl:7b        # ~6 GB, photo inspection
ollama pull nomic-embed-text    # ~0.3 GB, "ask the documents"

cd "PoC 1\building-health-score"
uv sync
uv run python -m data_gen.portfolio     # synthetic training portfolio
uv run python -m training.train         # model + model card
uv run python -m data_gen.packages      # fictional document packages (PDFs)
uv run pytest                           # 18 tests
```
Photos: `data/packages/<building-id>/photos/`. The demo uses openly licensed stock photos from Openverse (CC BY, CC BY-SA, Public Domain Mark). Each folder's `attribution.json` holds the credits, which the report displays. They're illustrative and do not show the fictional buildings.

## Pre-run the analyses (fills the cache so the demo is instant)
```powershell
uv run python -m app.pipeline            # all buildings, ~2-4 min each on a 4090
```

## Run for the presentation
```powershell
$env:BHS_PASSPHRASE = "pick-something"   # default: compass
uv run python -m app.main                 # listens on 0.0.0.0:8000
```
- On this PC: http://localhost:8000
- On the presenter's PC (same home network): **http://192.168.0.233:8000**. Check the current IP with `ipconfig`.
- **Firewall (run once in an admin PowerShell, Private networks only):**
  ```powershell
  New-NetFirewallRule -DisplayName "Building Health Score PoC" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private
  ```
  To remove it later: `Remove-NetFirewallRule -DisplayName "Building Health Score PoC"`

If Ollama is stopped or unreachable, the app switches to **demo mode** and replays cached analyses. The amber pill in the top bar shows this, so the presentation never breaks.

## Config (environment variables)
| Variable | Default | |
|---|---|---|
| `BHS_PASSPHRASE` | `compass` | Empty string disables the gate |
| `BHS_TEXT_MODEL` | `qwen2.5:32b` | Use `qwen2.5:14b` for faster runs |
| `BHS_VISION_MODEL` | `qwen2.5vl:7b` | |
| `BHS_PORT` | `8000` | |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | |

## Security notes
- Ollama stays bound to localhost. Only the app port is exposed, and only on the Private firewall profile.
- A shared passphrase sets an HttpOnly, SameSite=Strict cookie (an HMAC token rotated every server start).
- Uploads accept only real PDFs (magic-byte check) and images under 25 MB, with sanitized filenames. Building IDs and document names are validated, so there's no path traversal.
- LLM output is HTML-escaped in the UI. Facts with unverified citations never affect the score.

## Layout
- `app/`: the API, pipeline and modules.
  - `docs.py`: extraction and citation verification.
  - `fannie.py`, `risk_model.py`, `score.py`, `vision.py`, `report.py`, `climate.py`.
- `data_gen/`: the synthetic portfolio and fictional document packages.
- `training/`: model training and the model card.
- `notebooks/`: the modeling walkthrough.
- `web/`: the dashboard (vanilla JS, hand-built SVG charts, no CDN).
- `tests/`: pytest suite.
- `scripts/seed_from_specs.py`: **dev only**. Builds results without an LLM for UI testing. Real runs overwrite them.

## Embedding in another site (iframe)

Embedding is off until you set two environment variables on the server:

| Variable | Meaning |
|---|---|
| `BHS_EMBED_SECRET` | Signing key, at least 24 characters. Keep it secret. |
| `BHS_EMBED_ORIGINS` | Host sites allowed to frame the app, comma-separated, e.g. `https://partner.example.com`. No wildcards or paths. |

1. Create a signed link for the partner:
   `python scripts/embed_link.py acme-realty --base https://your-app.example.com --days 30 --view property`
2. The partner puts it in an iframe: `<iframe src="THE_LINK" title="Building Health"></iframe>`. See `examples/embed-host.html`.

What the link does:
- `/embed` hides the app's header and footer. `view` can be `home`, `property`, `condo` or `financing`. For `property`, `&address=...` starts the research directly.
- The token is checked, an 8 hour embed session cookie is set, and the browser is redirected to a URL without the token.
- Only the origins in `BHS_EMBED_ORIGINS` can frame `/embed` (`Content-Security-Policy: frame-ancestors`). Every other page stays `DENY`.
- An embed session can use the API but cannot upload documents.
- The app posts `ready`, `navigate` and `height` messages to the host page (sent only to the referrer's origin). The host must check `event.origin`.

Limits: the embed session uses a third-party cookie, which Safari and some privacy settings block, so the embed may show "session expired" there. Revoking one partner before its link expires means changing `BHS_EMBED_SECRET`, which revokes all of them.
