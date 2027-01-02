# AINEWS — Automated Daily Thai AI Intelligence Dashboard

**Live Production:** https://ainews-by-pp.vercel.app

**AINEWS** is an automated, cost-optimized daily AI news aggregation, two-stage editorial synthesis, and international broadsheet web dashboard built for Thai readers. Every morning at **04:15 AM ICT**, it tracks major AI labs, ArXiv research, tech press, and developer community signals, strictly separating **Verified Facts (`status: verified`)** from **Community Rumors & Leaks (`status: rumor`)** — with automatic 3-way rumor-vs-verified deconfliction when rumors graduate into official announcements.

> For the complete Thai technical specification, design invariants, and developer handover guide, see [`Project detail.md`](./Project%20detail.md).

---

## System Architecture

```text
Daily Schedule (04:15 AM ICT via cron-job.org -> GitHub Actions workflow_dispatch)
  │
  ├── Pipe 1: Verified RSS Feeds (Max 125 items, 28h lookback, SSRF-guarded via http_safety.py)
  │     └── 15 RSS Feeds: OpenAI, Anthropic, Google DeepMind/AI, Meta AI, xAI,
  │         DeepSeek, Hugging Face, ArXiv (cs.AI/cs.CL/cs.LG), TechCrunch, The Verge, Blognone
  │         + Auto-routes unconfirmed press "[ลือ]" / "[Rumor]" headlines to status='rumor'
  │         + 4-Source Zero-Cost Image Extraction (RSS media -> partial-stream <head> og:image/JSON-LD + HN extra_source_urls -> ArXiv HTML Figure 1 -> null)
  │
  └── Pipe 2: Rumor Radar Community (Max 25 items, status='rumor', 28h lookback)
        └── Hacker News Official Algolia API + Lobste.rs AI Community
            (+ Optional Reddit OAuth2 oauth.reddit.com if configured)
            + Preserves both original external article URL (`extra_source_urls`) & discussion thread
  │
  ▼  Zero-Cost URL Canonicalization + Asymmetric DB Pre-Dedup (verified never blocked by rumors; late rumors linking verified URLs dropped early)
  │
  ▼  Stage 1: Lossless Clustering & Fact Extraction (`AI_PROVIDER=openai_compat` default: `qwen4-35b-a3b` via Adaption Labs; or `AI_PROVIDER=anthropic`: `claude-haiku-5-5`)
  │    • OpenAI-compatible SSE streaming + auto Model ID resolution via `GET /models` (or Anthropic Batch API + Prompt Caching)
  │    • XML-Sandboxed Prompt Injection Defense (escaped `<`/`>`) + `<think>` block stripping
  │    • Strictly separated Verified & Rumor chunks (<= 25 items / 100k tokens per chunk)
  │    • Lossless 5–10 Fact Extraction + URL Merging (preserves companion `extra_source_urls`) + Image Whitelist Gate 1
  │
  ▼  Stage 2: Chief Thai Editor (`AI_PROVIDER=openai_compat` default: `qwen-SEA-LION-v5-397b-a17b-plus` via Adaption Labs; or `AI_PROVIDER=anthropic`: `claude-sonnet-5-5`)
  │    • Cross-day anti-duplication (past 7d verified + past 30d active rumor topics)
  │    • 3-Way Rumor-vs-Verified Deconfliction & UUID-scoped Rumor Graduation (semantic + deterministic URL overlap via `superseded_rumor_slugs`)
  │    • Category-adaptive 3–5 Section Thai Editorial Brief (zero N/A filler, Common Era years,
  │      zero Markdown leakage) + Audit Gate 2
  │    • Automatic retry/backoff on 429/5xx & parameter clamping (OpenAI-compat) or Option 3B Timeout Fallback (Anthropic)
  │
  ▼  Supabase (PostgreSQL 15+ · Per-item Asia/Bangkok ISO week & cycle · Hardened Read-Only RLS)
  │
  ▼  React 18 + TypeScript + Vite + Tailwind CSS Broadsheet Dashboard (Vercel Auto-Deploy)
```

---

## Key Frontend Capabilities
- **3-Mode Daily, Weekly & All Archive Viewer:** Switch seamlessly between **รายวัน**, **รายสัปดาห์**, and **ทั้งหมด** (`?mode=all` with progressive `+30` load-more pagination). Daily and weekly modes derive exact day, ISO week (`Mon–Sun`), and cycle (`Mon–Thu` / `Fri–Sun`) strictly from `published_at` in `Asia/Bangkok` using Common Era (`ค.ศ.`) dates. Includes a Quiet-Day Continuation Panel when the latest day has fewer than 3 stories.
- **5-Tier Evidence Trust Badges:** Distinguishes `ยืนยันทางการ`, `พรีปรินต์ ArXiv · ยังไม่ผ่าน Peer Review`, `รายงานจากสื่อหลายสำนัก` / `สื่อเทคโนโลยี`, `สื่อรายงาน · รอยืนยัน`, and `Rumor Radar · ยังไม่ยืนยันทางการ`.
- **Full URL & Browser History Routing (`URL Query > localStorage > Default`):** Syncs `mode`, `date`, `week`, `cycle`, `tab`, `company`, `sort`, `q`, `scope`, `saved`, and `news=<slug>` with Back/Forward, Refresh persistence, shareable links, and invalid `?news=` alerts.
- **Multi-Word AND Global Archive Search:** Normalizes whitespace, searches across the entire archive by default with an inline `[ทั้งคลัง | ฉบับนี้]` toggle right beside the input.
- **Fast Progressive Loading & Responsive UX:** 2-phase Supabase fetch (latest 24 stories first + silent background archive hydration), Broadsheet Skeleton, custom single-line `EditorialSelect`, `ResizeObserver` tab scroll arrows across all viewports, collapsible mobile `ตัวกรอง` drawer (44px touch targets), stretched `<a href="?news=...">` cards (Middle-click / Ctrl+Click), Light/Dark themes, `ก`/`ก+`/`ก++` font scaling, and editorial transparency `FooterInfoModal`.

---

## Project Structure

```text
Ainews/
├── .github/workflows/
│   └── daily_news_pipeline.yml        # Daily 04:15 ICT workflow_dispatch (cron-job.org + manual)
├── .agents/skills/                    # Installed workspace Agent Skills
├── supabase/
│   ├── schema.sql                     # Tables (news_items, pipeline_runs), constraints, indexes, RLS
│   ├── campaigns_schema.sql           # Table token_campaigns (AI token resets & promos, read-only RLS)
│   ├── security_hardening.sql         # Idempotent RLS/privilege hardening & 3s anon statement_timeout
│   └── seed_mock_data.sql             # Sample Thai editorial briefs for local testing
├── pipeline/                          # Python 3.11+ Data & AI Processing Pipeline
│   ├── config.py                      # .env loader, AI_PROVIDER switch & Asia/Bangkok (UTC+7) 28h windowing
│   ├── schemas.py                     # Pydantic contracts + per-item ICT week/cycle derivation
│   ├── sources.py                     # Curated 15 RSS feeds & allowed_link_domains registry
│   ├── prompts.py                     # Cacheable v2.5.0 prompts, language-purity & anti-hallucination Gates 1–2
│   ├── main.py                        # Pipeline orchestrator (--dry-run, --provider, --batch-type, --lookback-hours, --window-start-ict/--window-end-ict, --skip-run-audit)
│   ├── backfill_days.py               # Chronological ICT day-by-day historical backfill runner (--start-date, --end-date, --dry-run)
│   ├── sync_campaigns.py              # Standalone AI token reset & campaign tracker CLI (--lookback-days, --dry-run)
│   ├── requirements.txt
│   ├── ingestion/
│   │   ├── http_safety.py             # SSRF DNS/IP/redirect guard, 5MB stream cap & domain allowlist
│   │   ├── rss_fetcher.py             # Pipe 1: Verified RSS ingestion + "[ลือ]" press-rumor routing
│   │   ├── community_rumor_fetcher.py # Pipe 2: HN Algolia + Lobste.rs + companion external links
│   │   ├── campaign_fetcher.py        # Free multi-source token reset & promo fetcher (rumor/recap reject, fuzzy dedup)
│   │   ├── reddit_fetcher.py          # Optional official Reddit OAuth2 integration
│   │   ├── image_extractor.py         # 4-Source zero-cost image extractor (RSS, partial-stream og/JSON-LD, HN external, ArXiv HTML figures)
│   │   └── deduplicator.py            # Canonical URL dedup & strict verified/rumor stream isolation
│   ├── ai_processor/
│   │   ├── batch_client.py            # LLMRunner protocol, factory & Anthropic Message Batches + Option 3B Fallback
│   │   ├── openai_compat_client.py    # OpenAI-compatible runner (Adaption Labs SSE streaming, /models resolver, <think> strip)
│   │   ├── list_models.py             # Zero-cost CLI to inspect live provider model IDs & check resolution
│   │   ├── campaign_extractor.py      # Thai campaign (start/end) & reset (announced reset time) ICT extractor + dedup
│   │   ├── stage1_haiku.py            # Stage 1 chunking, Gate 1 & companion extra_source_urls preservation
│   │   └── stage2_opus.py             # Stage 2 chunked (<=6/call, ArXiv cap 6) editor, language-purity & release-claim gates
│   └── db/
│       ├── supabase_client.py         # 7d verified + 30d active rumor dedup context, idempotent upsert & audit log
│       ├── backfill_rumor_sources.py  # Safe dry-run/apply HN Algolia article backfill & confirmed-rumor audit
│       ├── backfill_images.py         # Safe dry-run/apply verified image backfill (og:image + ArXiv HTML figures)
│       └── check_connection.py        # Quick Supabase & active AI provider connectivity diagnostic
├── frontend/                          # React + TypeScript + Vite + Tailwind CSS Dashboard
│   ├── vercel.json                    # Vercel CSP & security headers
│   ├── public/                        # ainews-logo.jpg, favicon.svg, _headers, mock-media/
│   ├── scripts/
│   │   └── qa-regression.mjs          # Zero-dependency Node QA regression suite (`npm test`)
│   └── src/
│       ├── App.tsx                    # Broadsheet layout, URL routing, counts & progressive fetch
│       ├── components/                # Header, TabNavigation, FilterBar, EditorialSelect, NewsCard,
│       │                              # ReaderModal, CampaignsView, FooterInfoModal, BroadsheetSkeleton,
│       │                              # RichThaiText, ErrorBoundary
│       ├── lib/
│       │   ├── editorialUtils.ts      # ICT dates/weeks, 5-tier trust badges, search, URL state
│       │   ├── researchGlossary.ts    # Curated plain-Thai AI/ML jargon glossary for research modals
│       │   ├── supabase.ts            # Anon-only JWT guard + 2-phase progressive Supabase fetch
│       │   └── urlSafety.ts           # Strict http(s) URL & image sanitizer
│       ├── data/mockNews.ts           # Offline Thai preview dataset
│       └── types/news.ts              # TypeScript contracts aligned with Supabase schema
├── .env.example                       # Safe environment variable template
├── Project detail.md                  # Full Thai blueprint & developer handover documentation
└── README.md
```

---

## Quick Start (Local Development)

### 1. Environment Variables
Copy `.env.example` to `.env` in the project root and populate your credentials (never commit `.env`):
- `AI_PROVIDER` — `openai_compat` (default, Adaption Labs) or `anthropic`
- `OPENAI_COMPAT_BASE_URL` — Default `https://api.prod.adaptionlabs.ai/api/v1`
- `ADAPTION_API_KEY` *(or `OPENAI_COMPAT_API_KEY`)* — Adaption Labs / OpenAI-compatible API key
- `STAGE1_MODEL` / `STAGE2_MODEL` — Defaults to `qwen4-35b-a3b` / `qwen-SEA-LION-v5-397b-a17b-plus` when `openai_compat`, or `claude-haiku-5-5` / `claude-sonnet-5-5` when `anthropic`
- *(Optional fallback)* `ANTHROPIC_API_KEY` — Anthropic Console API key when `AI_PROVIDER=anthropic`
- `SUPABASE_URL` — Supabase Project URL
- `SUPABASE_SERVICE_ROLE_KEY` — Supabase Service Role / Secret key (Backend writes only — never expose in frontend)
- `SUPABASE_ANON_KEY` & `VITE_SUPABASE_ANON_KEY` — Supabase Publishable / Anon key (Frontend read-only)
- `VITE_SUPABASE_URL` — Same as `SUPABASE_URL`

### 2. Database Setup (Supabase)
1. Open **Supabase Dashboard → SQL Editor → New query**.
2. Execute `supabase/schema.sql` to create `public.news_items`, `public.pipeline_runs`, indexes, and RLS policies.
3. Execute `supabase/security_hardening.sql` to close public read access on `pipeline_runs`, pin `search_path`, and set `statement_timeout = '3s'` on `anon`.

### 3. Backend Pipeline Setup & Testing
```bash
python -m venv .venv
# Windows
.venv\Scripts\pip install -r pipeline/requirements.txt

# 1) Verify Supabase connectivity, AI provider auth & live model ID resolution ($0)
.venv\Scripts\python -m pipeline.db.check_connection

# 1b) Standalone live model ID listing from Adaption Labs / active provider ($0)
.venv\Scripts\python -m pipeline.ai_processor.list_models

# 2) Run live Dry-Run (pulls real RSS, Hacker News, Lobste.rs & images — $0 AI/DB cost)
.venv\Scripts\python -m pipeline.main --dry-run

# 3) Run full production Two-Stage AI pipeline
.venv\Scripts\python -m pipeline.main

# 4) Backfill missing ICT calendar days chronologically (preview first with --dry-run)
.venv\Scripts\python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25 --dry-run
.venv\Scripts\python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25
```

### 4. Frontend Dashboard & Regression Tests
```bash
cd frontend
npm install
npm test            # Run automated QA regression suite (10 suites)
npx tsc --noEmit    # Strict TypeScript check
npm run dev         # Local dev server at http://localhost:5173
npm run build       # Production build into frontend/dist
npm run preview     # Preview production build locally
```

---

## Deployment & Operations

### Automated Daily Schedule (`cron-job.org` → GitHub Actions + Native Backup)
Primary trigger runs **every day at 04:15 AM ICT** via [cron-job.org](https://cron-job.org) calling GitHub Actions `workflow_dispatch` REST API (`POST /repos/aiy157/AinewsByPP/actions/workflows/daily_news_pipeline.yml/dispatches`). A native GitHub Actions backup `on: schedule` (`45 21 * * *`, **04:45 AM ICT**) acts as a safety net in case the external cron PAT expires — `concurrency` + zero-cost URL pre-dedup prevent duplicate stories.

Configure these **Repository Secrets** in `Settings → Secrets and variables → Actions`:
- `ADAPTION_API_KEY` *(or `OPENAI_COMPAT_API_KEY` for `AI_PROVIDER=openai_compat`)*
- *(Optional fallback)* `ANTHROPIC_API_KEY` *(if switching `vars.AI_PROVIDER=anthropic`)*
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- *(Optional)* `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`

Optional **Repository Variables**: `AI_PROVIDER` (`openai_compat` default), `OPENAI_COMPAT_BASE_URL`, `STAGE1_MODEL`, `STAGE2_MODEL`.

### Vercel (Frontend Auto-Deploy)
- **Root Directory:** `frontend`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Environment Variables:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

---

## Estimated Monthly Cost

| Component | Tier / Pricing | Est. Monthly Cost |
| :--- | :--- | :--- |
| **AI Inference** (`AI_PROVIDER=openai_compat` Adaption Labs credits: `qwen4-35b-a3b` + `qwen-SEA-LION-v5-397b-a17b-plus`, or fallback `AI_PROVIDER=anthropic` Batch API) | Provider credit plan / Anthropic 50% Batch discount | **Provider credits** *(or ~$4–$6 / mo on Anthropic)* |
| **Data Ingestion** (15 RSS Feeds, Hacker News Algolia, Lobste.rs, `og:image`) | Public / Free | **$0** |
| **Supabase (PostgreSQL)** | Free Tier (500 MB) | **$0** |
| **GitHub Actions** | Free Tier (2,000 mins/mo) | **$0** |
| **Vercel & cron-job.org** | Free / Hobby Tier | **$0** |
