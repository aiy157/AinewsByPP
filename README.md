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
  │         + 3-Tier Zero-Cost Image Extraction (RSS media -> <head> og:image -> null)
  │
  └── Pipe 2: Rumor Radar Community (Max 25 items, status='rumor', 28h lookback)
        └── Hacker News Official Algolia API + Lobste.rs AI Community
            (+ Optional Reddit OAuth2 oauth.reddit.com if configured)
            + Preserves both original external article URL (`extra_source_urls`) & discussion thread
  │
  ▼  Zero-Cost URL Canonicalization + Asymmetric DB Pre-Dedup (verified never blocked by rumors; late rumors linking verified URLs dropped early)
  │
  ▼  Stage 1: Anthropic Message Batches API — claude-haiku-5-5 (Thinking: Disabled)
  │    • Prompt Caching + XML-Sandboxed Prompt Injection Defense (escaped `<`/`>`)
  │    • Strictly separated Verified & Rumor chunks (<= 30 items / 100k tokens per chunk)
  │    • Lossless 5–10 Fact Extraction + URL Merging (preserves companion `extra_source_urls`) + Image Whitelist Gate 1
  │
  ▼  Stage 2: Anthropic Message Batches API — claude-sonnet-5-5 (Adaptive Thinking: Medium)
  │    • Cross-day anti-duplication (past 7d verified + past 30d active rumor topics)
  │    • 3-Way Rumor-vs-Verified Deconfliction & UUID-scoped Rumor Graduation (semantic + deterministic URL overlap via `superseded_rumor_slugs`)
  │    • Category-adaptive 3–5 Section Thai Editorial Brief (zero N/A filler, Common Era years,
  │      zero Markdown leakage) + Audit Gate 2
  │    • Explicit Option 3B Timeout Fallback (cancels batch at 20m & runs remaining chunks via Standard API)
  │
  ▼  Supabase (PostgreSQL 15+ · Per-item Asia/Bangkok ISO week & cycle · Hardened Read-Only RLS)
  │
  ▼  React 18 + TypeScript + Vite + Tailwind CSS Broadsheet Dashboard (Vercel Auto-Deploy)
```

---

## Key Frontend Capabilities
- **2-Mode Daily & Weekly Viewer:** Both modes derive exact day, ISO week (`Mon–Sun`), and cycle (`Mon–Thu` / `Fri–Sun`) strictly from `published_at` in `Asia/Bangkok` using Common Era (`ค.ศ.`) dates. Includes a Quiet-Day Continuation Panel when the latest day has fewer than 3 stories.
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
│   ├── security_hardening.sql         # Idempotent RLS/privilege hardening & 3s anon statement_timeout
│   └── seed_mock_data.sql             # Sample Thai editorial briefs for local testing
├── pipeline/                          # Python 3.11+ Data & AI Processing Pipeline
│   ├── config.py                      # .env loader & Asia/Bangkok (UTC+7) 28h windowing
│   ├── schemas.py                     # Pydantic contracts + per-item ICT week/cycle derivation
│   ├── sources.py                     # Curated 15 RSS feeds & allowed_link_domains registry
│   ├── prompts.py                     # Cacheable v2.4.2 prompts, XML sandboxing, plain-Thai research takeaways & Gates 1–2
│   ├── main.py                        # Pipeline orchestrator (--dry-run, --batch-type, --lookback-hours)
│   ├── requirements.txt
│   ├── ingestion/
│   │   ├── http_safety.py             # SSRF DNS/IP/redirect guard, 5MB stream cap & domain allowlist
│   │   ├── rss_fetcher.py             # Pipe 1: Verified RSS ingestion + "[ลือ]" press-rumor routing
│   │   ├── community_rumor_fetcher.py # Pipe 2: HN Algolia + Lobste.rs + companion external links
│   │   ├── reddit_fetcher.py          # Optional official Reddit OAuth2 integration
│   │   ├── image_extractor.py         # 3-Tier zero-cost external image extractor
│   │   └── deduplicator.py            # Canonical URL dedup & strict verified/rumor stream isolation
│   ├── ai_processor/
│   │   ├── batch_client.py            # Anthropic Message Batches API + Option 3B Fallback
│   │   ├── stage1_haiku.py            # Stage 1 chunking, Gate 1 & companion extra_source_urls preservation
│   │   └── stage2_opus.py             # Stage 2 editorial synthesis (Sonnet 5.5), Gate 2 & URL+semantic rumor graduation
│   └── db/
│       ├── supabase_client.py         # 7d verified + 30d active rumor dedup context, idempotent upsert & audit log
│       ├── backfill_rumor_sources.py  # Safe dry-run/apply HN Algolia article backfill & confirmed-rumor audit
│       └── check_connection.py        # Quick Supabase connectivity & table diagnostic
├── frontend/                          # React + TypeScript + Vite + Tailwind CSS Dashboard
│   ├── vercel.json                    # Vercel CSP & security headers
│   ├── public/                        # ainews-logo.jpg, favicon.svg, _headers, mock-media/
│   ├── scripts/
│   │   └── qa-regression.mjs          # Zero-dependency Node QA regression suite (`npm test`)
│   └── src/
│       ├── App.tsx                    # Broadsheet layout, URL routing, counts & progressive fetch
│       ├── components/                # Header, TabNavigation, FilterBar, EditorialSelect, NewsCard,
│       │                              # ReaderModal, FooterInfoModal, BroadsheetSkeleton,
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
- `ANTHROPIC_API_KEY` — Anthropic Console API key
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

# 1) Verify Supabase connectivity & tables
.venv\Scripts\python -m pipeline.db.check_connection

# 2) Run live Dry-Run (pulls real RSS, Hacker News, Lobste.rs & images — $0 AI/DB cost)
.venv\Scripts\python -m pipeline.main --dry-run

# 3) Run full production Two-Stage AI pipeline
.venv\Scripts\python -m pipeline.main
```

### 4. Frontend Dashboard & Regression Tests
```bash
cd frontend
npm install
npm test            # Run automated QA regression suite (6 suites / 15 invariants)
npx tsc --noEmit    # Strict TypeScript check
npm run dev         # Local dev server at http://localhost:5173
npm run build       # Production build into frontend/dist
npm run preview     # Preview production build locally
```

---

## Deployment & Operations

### Automated Daily Schedule (`cron-job.org` → GitHub Actions)
Triggered **every day at 04:15 AM ICT** via [cron-job.org](https://cron-job.org) calling GitHub Actions `workflow_dispatch` REST API (`POST /repos/aiy157/AinewsByPP/actions/workflows/daily_news_pipeline.yml/dispatches`) — avoiding GitHub native `on: schedule` multi-hour queue delays.

Configure these **Repository Secrets** in `Settings → Secrets and variables → Actions`:
- `ANTHROPIC_API_KEY`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- *(Optional)* `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`

### Vercel (Frontend Auto-Deploy)
- **Root Directory:** `frontend`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Environment Variables:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

---

## Estimated Monthly Cost

| Component | Tier / Pricing | Est. Monthly Cost |
| :--- | :--- | :--- |
| **Anthropic Batch API** (Haiku 5.5 + Sonnet 5.5 + Prompt Caching, 30 daily runs/mo) | 50% Batch discount + URL pre-dedup | **~$4.00 – $6.00 / mo** |
| **Data Ingestion** (15 RSS Feeds, Hacker News Algolia, Lobste.rs, `og:image`) | Public / Free | **$0** |
| **Supabase (PostgreSQL)** | Free Tier (500 MB) | **$0** |
| **GitHub Actions** | Free Tier (2,000 mins/mo) | **$0** |
| **Vercel & cron-job.org** | Free / Hobby Tier | **$0** |
