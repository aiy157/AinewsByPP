# Project Blueprint & Developer Handover — "AINEWS"
*(Automated Daily Thai AI Intelligence Dashboard · Production: `https://ainews-by-pp.vercel.app`)*

เอกสารฉบับนี้สรุปสถาปัตยกรรม สัญญาข้อมูล (Data Contracts) การตั้งค่า Production/Cron ความปลอดภัย ชุดทดสอบ และข้อควรระวังสำคัญทั้งหมดของโปรเจกต์ **AINEWS** เพื่อใช้ส่งต่องานให้นักพัฒนาคนถัดไปดูแลหรือต่อยอดได้ทันที

---

## 1. ภาพรวมระบบและสถาปัตยกรรม (System Overview)

**AINEWS** คือเว็บวารสารสรุปและวิเคราะห์ข่าววงการ AI ภาษาไทยแบบอัตโนมัติรายวัน แบ่งออกเป็น 3 ส่วนหลัก:
1. **Data & AI Pipeline (`pipeline/` — Python 3.11+):** ดึงข่าวจาก 15 RSS Feeds + Hacker News + Lobste.rs (+ Reddit OAuth2 เสริม) ผ่านระบบป้องกัน SSRF → ตัด URL ซ้ำกับ DB ฟรี → ประมวลผล AI 2 ด่านรองรับทั้ง **OpenAI-compatible API** (`AI_PROVIDER=openai_compat`, ค่าเริ่มต้น Adaption Labs: `qwen4-35b-a3b` → `qwen-SEA-LION-v5-397b-a17b-plus`) และ **Anthropic Message Batches API** (`AI_PROVIDER=anthropic`: `claude-haiku-5-5` → `claude-sonnet-5-5`) → เขียนลง Supabase
2. **Database (`supabase/` — PostgreSQL 15+):** ตาราง `public.news_items` (Public Read-Only ผ่าน RLS) และ `public.pipeline_runs` (Backend Service-Role Only)
3. **Web Dashboard (`frontend/` — React 18 + TypeScript + Vite + Tailwind CSS):** ดีไซน์ International Broadsheet รองรับโหมดรายวัน/รายสัปดาห์/ทั้งหมด (`?mode=all` พร้อมปุ่มโหลดเพิ่ม `+30 ข่าว`), URL Routing เต็มรูปแบบ, ค้นหาหลายคำทั้งคลัง, ป้ายระดับความน่าเชื่อถือ 5 ระดับ, Light/Dark Mode, ฟอนต์ 3 ระดับ และ Mobile Drawer

```text
cron-job.org (04:15 ICT ทุกวัน)
  │  POST /actions/workflows/daily_news_pipeline.yml/dispatches
  ▼
GitHub Actions (.github/workflows/daily_news_pipeline.yml)
  ├── Pipe 1: rss_fetcher.py (15 RSS Feeds, cap 125, SSRF-safe, auto-route "[ลือ]" -> rumor)
  ├── Pipe 2: community_rumor_fetcher.py (HN Algolia + Lobste.rs + optional Reddit, cap 25)
  ├── Image Extraction: image_extractor.py (RSS media -> <head> og:image -> NULL)
  ├── Zero-Cost Pre-Dedup: deduplicator.py (URL canonicalization + Asymmetric DB dedup: verified ไม่ถูกบล็อกโดย rumor; ตัด rumor ที่ลิงก์ข่าว verified แล้วทิ้งฟรี)
  ├── Stage 1: stage1_haiku.py (ค่าเริ่มต้น Adaption Labs: qwen4-35b-a3b | Anthropic fallback: claude-haiku-5-5; chunk <=25 / 100k tokens, คง companion extra_source_urls)
  ├── Stage 2: stage2_opus.py  (ค่าเริ่มต้น Adaption Labs: qwen-SEA-LION-v5-397b-a17b-plus | Anthropic fallback: claude-sonnet-5-5; 7d verified + 30d active rumor graduation ทั้ง semantic + exact URL match)
  └── Upsert: supabase_client.py (per-item Asia/Bangkok week_id/batch_type + URL dedup + rumor graduation)
  ▼
Supabase PostgreSQL (public.news_items + public.pipeline_runs)
  ▼
Frontend React SPA (Vercel Auto-Deploy จาก branch main, Root Directory = frontend)
```

---

## 2. แผนผังไฟล์สำคัญสำหรับนักพัฒนา (Repository Map)

### 2.1 Backend Pipeline (`pipeline/`)
| ไฟล์ | หน้าที่หลัก |
| :--- | :--- |
| `pipeline/main.py` | Orchestrator หลัก รองรับ `--dry-run`, `--provider`, `--batch-type`, `--lookback-hours`, `--window-start-ict`/`--window-end-ict`, `--skip-run-audit`, `--skip-og-images` |
| `pipeline/backfill_days.py` | สคริปต์รันย้อนหลังแบบเรียงวันตามปฏิทิน `Asia/Bangkok` (`--start-date`, `--end-date`, `--dry-run`) คง `published_at`/`week_id`/`batch_type` จริงและไม่เขียนทับ `pipeline_runs` |
| `pipeline/sync_campaigns.py` | CLI ดึง/สกัด/อัปเดตแคมเปญ & รีเซ็ต Token ลง `public.token_campaigns` (`--lookback-days`, `--dry-run`) |
| `pipeline/ingestion/campaign_fetcher.py` | ดึงสัญญาณฟรี \$0 จาก Google News RSS (2 queries), TestingCatalog, GitHub Copilot Changelog, HN Algolia และ cross-feed (กรอง SEO/how-to, ข่าวลือ/โค้ดหลุด, สรุปหลายรอบ และสื่อภาษาต่างประเทศ + fuzzy Jaccard dedup) |
| `pipeline/ai_processor/campaign_extractor.py` | สกัดแคมเปญ (**เวลาเริ่ม–สิ้นสุด**) และรีเซ็ต Token (**เวลารีเซ็ตตามประกาศ**) เป็นเวลาไทย UTC+7 ปลอด ET/PT + semantic ±36h dedup + foreign-script gate |
| `pipeline/config.py` | โหลด `.env` / GitHub Vars, สลับ `AI_PROVIDER` (`openai_compat` \| `anthropic`), คำนวณกรอบเวลาย้อนหลัง 28 ชม. ตาม `Asia/Bangkok` |
| `pipeline/sources.py` | รายชื่อ 15 RSS Feeds, `is_official`, `priority_weight`, `allowed_link_domains` |
| `pipeline/schemas.py` | Pydantic Contracts (`RawScrapedItem`, `Stage1BatchOutput`, `Stage2EditorialOutput`) + `derive_ict_week_and_cycle()` สำหรับคำนวณ `week_id`/`batch_type` รายชิ้นตามเวลาไทย |
| `pipeline/prompts.py` | System Prompts v2.5.0 (Cacheable + XML Sandbox) + กฎความบริสุทธิ์ภาษาไทย (บล็อก CJK/Cyrillic, บังคับพาดหัวไทย 100%, กันแปล `เร็ว 0.x เท่า`, กันแต่งเรื่องเปิดโค้ดสาธารณะ, กัน `Thin Source`) + Audit Gate 1 & 2 |
| `pipeline/ingestion/http_safety.py` | SSRF Guard (บล็อก Private/Loopback/Metadata IP, ตรวจ Redirect ทุก Hop, จำกัดขนาด 5 MB, ตรวจ `allowed_link_domains`) + `fetch_readable_article_text()` ดึงเนื้อหาจริง `<article>`/`<main>` สำหรับ RSS หัวข้อเปล่าและลิงก์ภายนอก |
| `pipeline/ingestion/rss_fetcher.py` | ดึง RSS 15 แหล่ง + คัดพาดหัวสื่อไม่เป็นทางการที่ขึ้นต้น `[ลือ]`/`[Rumor]`/`Leak:` เข้า `status='rumor'` |
| `pipeline/ingestion/community_rumor_fetcher.py` | ดึง HN Algolia + Lobste.rs พร้อมแนบ `extra_source_urls` แยกลิงก์บทความต้นทางคู่กับกระทู้พูดคุย |
| `pipeline/ingestion/image_extractor.py` | ดึงภาพจริง 4 แหล่งฟรี (RSS → partial-stream `<head>` `og:image`/`twitter:image`/JSON-LD 256 KB รวมลิงก์ `extra_source_urls` ของ HN → ArXiv HTML Figure 1 → `None`) |
| `pipeline/ingestion/deduplicator.py` | ทำ URL Canonicalization, แยก Stream `verified`/`rumor` เด็ดขาด และ Asymmetric Pre-Dedup (ไม่ให้ rumor บล็อก verified และตัด late rumor ที่ลิงก์ข่าว verified แล้วออกก่อนส่ง AI) |
| `pipeline/ai_processor/batch_client.py` | นิยาม `LLMRunner` Protocol, Factory `create_llm_runner()` และ `AnthropicBatchRunner` + Option 3B Fallback (ยกเลิก Batch หลังรอเกิน 20 นาที เก็บส่วนที่เสร็จแล้วและยิง Standard เฉพาะส่วนที่เหลือ) |
| `pipeline/ai_processor/openai_compat_client.py` | `OpenAICompatRunner` สำหรับ Adaption Labs (`https://api.prod.adaptionlabs.ai/api/v1`) และ OpenAI-compatible gateway: เช็ก/จับคู่ Model ID จาก `GET /models`, SSE Streaming กัน 524 Timeout, ตัด `<think>...</think>`, auto-clamp `max_tokens` และ retry 429/5xx |
| `pipeline/ai_processor/list_models.py` | CLI ฟรี (`python -m pipeline.ai_processor.list_models`) สำหรับดึงรายชื่อ Model ID จริงจาก provider และตรวจว่า `STAGE1_MODEL`/`STAGE2_MODEL` จับคู่ผ่านหรือไม่ |
| `pipeline/ai_processor/stage1_haiku.py` | แบ่ง Chunk แยก `verified`/`rumor`, ยิง Stage 1 ผ่าน `LLMRunner`, ตรวจ Gate 1 (URL/Image Whitelist รวม `extra_source_urls` พร้อมแนบลิงก์บทความต้นทางแบบ deterministic) |
| `pipeline/ai_processor/stage2_opus.py` | แบ่ง Chunk `<=6` ข่าว/รอบ + จำกัด ArXiv `<=6`/วัน ยิงผ่าน `LLMRunner`, ตรวจ Gate 2, บล็อก CJK/Cyrillic และพาดหัวอังกฤษล้วน, แก้ `เร็ว 0.x เท่า`, ล้างคำแต่งเปิดโค้ดสาธารณะที่ไม่มีใน Stage 1 และลบข่าวลือเก่าที่ยืนยันแล้ว |
| `pipeline/db/supabase_client.py` | อ่านบริบท `verified` 7 วัน + `rumor` 30 วันแบบแยกชุด URL (`PublishedDedupContext`), กัน URL ซ้ำใน Batch, Upsert, ลบข่าวลือเก่า (`delete_superseded_rumors` ล็อก UUID + `status='rumor'`), บันทึก `pipeline_runs` |
| `pipeline/db/check_connection.py` | สคริปต์ตรวจสอบการเชื่อมต่อ Supabase + ยืนยัน API key และ Model ID resolution ของ `AI_PROVIDER` ที่ใช้งานอยู่ (ฟรี 0 โทเค็น) |
| `pipeline/db/backfill_rumor_sources.py` | สคริปต์บำรุงรักษา (ค่าเริ่มต้น `--dry-run`, ใช้ `--apply` / `--prune-confirmed-rumors` เพื่อเขียนจริง): ดึงลิงก์บทความต้นทางจาก HN Algolia API ให้ข่าว `Rumor Radar` เก่า + ตรวจข่าวลือที่ตรงกับข่าวจริงใน DB |
| `pipeline/db/backfill_images.py` | สคริปต์เติมภาพจริงย้อนหลัง (`--days`, `--dry-run`, `--apply`): ดึง `og:image`/JSON-LD และ ArXiv HTML Figure 1 พร้อมเช็ก HTTP 200 `image/*` ก่อนบันทึกลง Supabase |

### 2.2 Frontend Dashboard (`frontend/`)
| ไฟล์ | หน้าที่หลัก |
| :--- | :--- |
| `frontend/src/App.tsx` | State หลัก, Atomic 1-Frame Theme Switch (`useLayoutEffect` + `html.theme-switching`), Progressive 2-Phase Load, URL/History Routing, Single-Source-of-Truth Counts, Quiet-Day Continuation Panel, Footer Transparency |
| `frontend/src/lib/editorialUtils.ts` | **แกนตรรกะกลาง:** วันที่ ค.ศ. ไทย (`Asia/Bangkok`), ISO Week/Cycle จาก `published_at`, ตัวจำแนกป้ายความน่าเชื่อถือ 5 ระดับ, ค้นหาหลายคำ AND, ล้างข้อความเทมเพลตเก่า, ตัดคำไทยจบสวย (กันประธานประโยคถัดไปติดค้าง), `parseUrlState` / `buildUrlFromState` |
| `frontend/src/lib/researchGlossary.ts` | พจนานุกรมศัพท์วิจัย AI/ML ภาษาคน (จับคู่อัตโนมัติเฉพาะศัพท์ที่ปรากฏในข่าวหมวด `benchmarks_testing` เช่น `KV Paging`, `Co-Retrieval`, `Attention Logit`, `Speculative Decoding`, `CUDA Graph`) |
| `frontend/src/lib/supabase.ts` | Client อ่าน Supabase (ตรวจ JWT `role === 'anon'` กันเผลอใส่ Service Key) + โหลด 2 จังหวะ (`fetchInitialNewsItems` 24 ข่าวล่าสุด → `fetchRemainingArchiveItems` เบื้องหลัง) |
| `frontend/src/lib/urlSafety.ts` | ตรวจสอบลิงก์ภายนอก/รูปภาพให้รับเฉพาะ `http(s)` ที่ปลอดภัย (กัน `javascript:` / XSS) |
| `frontend/src/components/Header.tsx` | แถบสถานะฉบับ (`● อัปเดตสด` vs `ฉบับย้อนหลัง`) + Sticky Masthead กะทัดรัด (โลโก้ `shrink-0` ไม่ถูกตัดบนจอ `360px`, ซ่อนคำ `"บันทึก"` ใต้ `375px` คงไอคอน+ตัวเลข 44px, ฟอนต์ `ก/ก+/ก++`, Dark/Light Mode) |
| `frontend/src/components/TabNavigation.tsx` | แท็บหมวดหมู่ 6 แท็บ + ป้ายอธิบายขอบเขตตัวเลขแท็บ + `ResizeObserver` แสดงปุ่มลูกศรเลื่อนซ้าย/ขวาทุกขนาดจอที่แท็บล้น |
| `frontend/src/components/FilterBar.tsx` | สวิตช์รายวัน/รายสัปดาห์, `EditorialSelect` (แสดง `กำลังโหลด...` ระหว่าง Hydrate + `compactLabel` รูปแบบ `W49 · 30 พ.ย.–6 ธ.ค.` บนจอ `<640px`), ปุ่ม `ตัวกรอง` แบบพับได้บนมือถือ, ช่องค้นหา + สวิตช์ `[ทั้งคลัง \| ฉบับนี้]`, แท็กบริษัท (แสดงครบทุกค่ายพร้อม disabled contrast สูง) |
| `frontend/src/components/EditorialSelect.tsx` | Custom Accessible Dropdown บรรทัดเดียว (รองรับ `compactLabel` เฉพาะจอมือถือ `<640px` แทน native `<select>` แก้ปัญหาลูกศรซ้อนและข้อความล้นกรอบ) |
| `frontend/src/components/NewsCard.tsx` | การ์ดแบบ stretched `<a href="?news=...">` (รองรับ Middle-click/Ctrl+Click เปิดแท็บใหม่), แท็กบริษัทแบบ pill เล็ก (ไม่มีจุดคั่น `·` ลอยท้ายบรรทัดบน `360px`), ป้ายความน่าเชื่อถือ 5 ระดับ, Hero Card แสดง `tldr_th` ครบจบประโยค (`line-clamp-none`), ใช้ `transition-[border-color,box-shadow]`, ภาพ Lead `loading="eager"` + `fetchPriority="high"` |
| `frontend/src/components/ReaderModal.tsx` | หน้าต่างอ่านละเอียด 4 ชั้น, แถบหมายเหตุพรีปรินต์/สื่อรอยืนยัน/ข่าวลือ, กล่อง `เข้าใจง่ายใน 1 ประโยค` + พจนานุกรม `ศัพท์เทคนิคในบทความนี้` สำหรับหมวดวิจัย, แยกป้าย `บทความต้นทาง` vs `กระทู้คอมมูนิตี้` ใน Rumor Radar, ปุ่มแชร์ลิงก์/คัดลอก/บันทึก, คีย์บอร์ด `← / → / Esc`, Focus Trap |
| `frontend/src/components/CampaignsView.tsx` | หน้าเฉพาะ `โปรฯ & รีเซ็ต Token` (`?tab=campaigns_resets`) แยกค่าเริ่มต้น **`กำลังมีผล / รอรีเซ็ต`** ออกจาก **`รีเซ็ตแล้ว / หมดเวลา`**, กรอง 3 ทาง (`ดูทั้งสอง \| รีเซ็ต Token \| แคมเปญ & โปรฯ`), นับยอดค่ายตามตัวกรองจริง, แสดงเวลาไทย **เริ่ม–สิ้นสุด** (แคมเปญ) และ **เวลารีเซ็ต** (รีเซ็ต Token) |
| `frontend/src/components/FooterInfoModal.tsx` | หน้าต่างความโปร่งใสท้ายเว็บ (เกี่ยวกับ AINEWS / แหล่งข่าว & เกณฑ์ตรวจสอบ / แจ้งแก้ไข) |
| `frontend/src/components/BroadsheetSkeleton.tsx` | Skeleton ระหว่างโหลดครั้งแรกและรอ Hydrate คลังย้อนหลัง (ป้องกันแฟลชเลข `0`) |
| `frontend/src/components/ErrorBoundary.tsx` | React Error Boundary กันหน้าขาวเมื่อเกิด Runtime Error |
| `frontend/scripts/qa-regression.mjs` | ชุด Automated QA Regression Test (รันผ่าน `npm test`, ตรวจครบ 10 Suites ครอบคลุม `Qa_test01`–`Qa_test06` + All Archive + Campaigns Thailand-time/separation + Audit fixes) |
| `frontend/vercel.json` & `frontend/public/_headers` | Security Headers (CSP, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`) |

### 2.3 Database & CI (`supabase/`, `.github/`)
- `supabase/schema.sql` — DDL สร้างตาราง `news_items`, `pipeline_runs`, Constraints, Indexes และ RLS
- `supabase/campaigns_schema.sql` — DDL สร้างตาราง `token_campaigns` (Public Read-Only RLS) สำหรับหน้าแคมเปญ & รีเซ็ต Token
- `supabase/security_hardening.sql` — สคริปต์ปิด public read บน `pipeline_runs`, revoke write สิทธิ์ `anon`, pin `search_path`, ตั้ง `statement_timeout = '3s'`
- `.github/workflows/daily_news_pipeline.yml` — Workflow รันรายวัน (แยก Step `--dry-run` ไม่ส่ง Write Secrets, ตรวจ Validate Inputs ป้องกัน Injection)

---

## 3. กฎสำคัญของระบบ (Core Design Invariants — ห้ามทำลายเมื่อแก้โค้ด)

1. **Single Source of Truth ด้านเวลา (`Asia/Bangkok` + `published_at` + ค.ศ.):**
   - ทั้งโหมด **รายวัน**, **รายสัปดาห์ (`YYYY-WNN`)**, **ช่วงต้น/ปลายสัปดาห์ (`จ.–พฤ.` / `ศ.–อา.`)** และป้ายวันที่ใน Modal ต้องคำนวณจาก `published_at` ในโซนเวลา `Asia/Bangkok` เสมอ (ห้ามใช้ `created_at` หรือเวลาที่บอทรัน)
   - ใช้ระบบปี **ค.ศ. (`2026`)** ตลอดทั้งเว็บและใน Prompt Stage 2 เพื่อไม่ให้ปน พ.ศ./ค.ศ.
2. **ลำดับความสำคัญของ URL State (`URL Query > localStorage > Default`):**
   - Query ที่รองรับ: `mode`, `date`, `week`, `cycle`, `tab`, `company`, `sort`, `q`, `scope`, `saved`, `news`
   - หากเปิดลิงก์ตรงที่มี `?date=` ต้องบังคับเข้าโหมดรายวันเสมอแม้ `localStorage` จะจำ `weekly` ไว้
   - หาก `?news=<slug>` ไม่มีอยู่ในคลังหลังโหลดครบ ต้องแสดงแจ้งเตือนและลบ `news` ออกจาก URL ด้วย `replaceState`
3. **ป้ายความน่าเชื่อถือ 5 ระดับ (`getNewsTrustInfo`):**
   - `official` (`ยืนยันทางการ` / มือถือ: `ทางการ`) — เฉพาะประกาศทางการจากบริษัท/หน่วยงาน (`is_official: true` ที่ไม่ใช่ ArXiv/Code Repo)
   - `preprint` (`พรีปรินต์ ArXiv · ยังไม่ผ่าน Peer Review`) — งานวิจัยบน ArXiv/bioRxiv/OpenReview หรือข้อความระบุพรีปรินต์ (ห้ามติดป้ายยืนยันทางการ)
   - `multi_press` / `press` (`รายงานจากสื่อหลายสำนัก` / `สื่อเทคโนโลยี`)
   - `press_unconfirmed` (`สื่อรายงาน · รอยืนยัน`) — รายงานสื่อที่อ้างแหล่งข่าวนิรนามหรือมีคำว่า `[ลือ]`
   - `rumor` (`Rumor Radar · ยังไม่ยืนยันทางการ`) — แยกคอลัมน์เด็ดขาด
4. **3-Way Rumor-vs-Verified Deconfliction & Status Isolation:**
   - ห้ามผสม `verified` และ `rumor` ใน Chunk/Cluster เดียวกัน
   - ลบข่าวลือเก่าผ่าน `superseded_rumor_slugs` โดยล็อกเงื่อนไข `status = 'rumor'` + UUID ของข่าวลือจริงเท่านั้น
5. **ความปลอดภัยห้ามลดทอน:**
   - ห้ามใช้ `SUPABASE_SERVICE_ROLE_KEY` ฝั่ง `frontend/` เด็ดขาด (`supabase.ts` มีตัวบล็อก JWT ที่ไม่ใช่ `role === 'anon'`)
   - การดึง HTTP ภายนอกใน Python ทุกจุดต้องผ่าน `pipeline/ingestion/http_safety.py` เสมอ
   - การเรนเดอร์ลิงก์/ภาพฝั่ง Frontend ต้องผ่าน `frontend/src/lib/urlSafety.ts` เสมอ

---

## 4. การตั้งค่าบริการภายนอกและตัวแปรสภาพแวดล้อม (Ops & Deployment Handover)

### 4.1 Environment Variables & Secrets (ดูแม่แบบใน `.env.example`)
- **GitHub Repository Secrets (`Settings → Secrets and variables → Actions`):**
  - `ADAPTION_API_KEY` *(หรือ `OPENAI_COMPAT_API_KEY`)* — คีย์ Adaption Labs / OpenAI-compatible API (ค่าเริ่มต้น)
  - *(Optional fallback)* `ANTHROPIC_API_KEY` — คีย์ Anthropic API (ใช้เมื่อตั้ง `AI_PROVIDER=anthropic`)
  - `SUPABASE_URL` — URL โปรเจกต์ Supabase
  - `SUPABASE_SERVICE_ROLE_KEY` — Service Role / Secret Key (ใช้เขียน DB ใน GitHub Actions เท่านั้น)
  - *(Optional)* `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`
- **GitHub Repository Variables (Optional Overrides):**
  - `AI_PROVIDER` (`openai_compat` ค่าเริ่มต้น หรือ `anthropic`)
  - `OPENAI_COMPAT_BASE_URL` (ค่าเริ่มต้น `https://api.prod.adaptionlabs.ai/api/v1`)
  - `STAGE1_MODEL` (ค่าเริ่มต้นอัตโนมัติตาม provider: `qwen4-35b-a3b` หรือ `claude-haiku-5-5`)
  - `STAGE2_MODEL` (ค่าเริ่มต้นอัตโนมัติตาม provider: `qwen-SEA-LION-v5-397b-a17b-plus` หรือ `claude-sonnet-5-5`)
  - `STAGE2_THINKING_BUDGET` (ค่าเริ่มต้น `4000`, ใช้เฉพาะฝั่ง Anthropic)
- **Vercel Project Environment Variables (`Root Directory = frontend`):**
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_ANON_KEY` (Public Anon/Publishable Key เท่านั้น)

### 4.2 ตารางรันอัตโนมัติ (`cron-job.org` + GitHub Actions `on: schedule` สำรอง)
- ตัวกระตุ้นหลัก: **[cron-job.org](https://cron-job.org)** ตั้งเวลา **ทุกวัน 04:15 น. (Asia/Bangkok)** ยิง HTTP `POST` (`workflow_dispatch`) เพื่อเลี่ยงคิวดีเลย์ของ GitHub Actions
  - **URL:** `https://api.github.com/repos/aiy157/AinewsByPP/actions/workflows/daily_news_pipeline.yml/dispatches`
  - **Headers:** `Authorization: Bearer <Fine-Grained PAT with Actions: Read & Write>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: cron-job-org`
  - **Body:** `{"ref":"main","inputs":{"batch_type":"auto","lookback_hours":"28","dry_run":false}}`
- ตัวกระตุ้นสำรอง: GitHub Actions `on: schedule` (`45 21 * * *` = **04:45 น. ICT**) ป้องกันข่าวหยุดอัปเดตกรณี PAT บน `cron-job.org` หมดอายุ (อาศัย `concurrency` และ URL pre-dedup กันข่าวซ้ำอัตโนมัติ)
- **หมายเหตุสำหรับผู้รับช่วงต่อ:** หาก GitHub Fine-Grained PAT หมดอายุ ให้สร้าง PAT ใหม่ (สิทธิ์เฉพาะ repo นี้ + `Actions: Read and write`) แล้วนำไปอัปเดตใน Header ของ `cron-job.org`

### 4.3 การบำรุงรักษา Supabase (Run-Once SQL)
- เมื่อตั้งโปรเจกต์ใหม่: รัน `supabase/schema.sql` ตามด้วย `supabase/security_hardening.sql` ใน **Supabase → SQL Editor**
- ต้นทุนประมาณการ: **~$4–$6 / เดือน** (Anthropic Batch API 50% off + Prompt Caching + URL Pre-Dedup), ส่วน Supabase / GitHub Actions / Vercel / cron-job.org อยู่ที่ **$0 (Free Tier)**

---

## 5. คำสั่งรันและตรวจสอบก่อน Deploy (Verification Commands)

### Frontend (`c:\dev\Ainews\frontend`)
```bash
npm install
npm test          # รัน Automated QA Regression Suite (6 suites / 15 invariants)
npx tsc --noEmit  # ตรวจ TypeScript strict
npm run build     # Production build -> frontend/dist
npm run preview   # พรีวิว production build ที่ http://localhost:4173
```

### Backend Pipeline (`c:\dev\Ainews`)
```bash
# ตรวจ Syntax ทุกไฟล์สำคัญ
.venv\Scripts\python -m py_compile pipeline/main.py pipeline/schemas.py pipeline/prompts.py pipeline/config.py pipeline/ai_processor/batch_client.py pipeline/ai_processor/openai_compat_client.py pipeline/ai_processor/list_models.py pipeline/ai_processor/stage1_haiku.py pipeline/ai_processor/stage2_opus.py pipeline/db/supabase_client.py pipeline/db/check_connection.py pipeline/ingestion/rss_fetcher.py pipeline/ingestion/community_rumor_fetcher.py pipeline/ingestion/deduplicator.py pipeline/ingestion/http_safety.py

# ดูรายชื่อ Model ID จริงจาก Adaption Labs / active provider (ฟรี $0)
.venv\Scripts\python -m pipeline.ai_processor.list_models

# ทดสอบการเชื่อมต่อ Supabase + API key + Model ID resolution (ฟรี $0)
.venv\Scripts\python -m pipeline.db.check_connection

# ทดสอบดึงข่าวสดและภาพปก (ฟรี $0 ไม่เรียก AI API และไม่เขียน DB)
.venv\Scripts\python -m pipeline.main --dry-run

# รัน Production เต็มระบบ
.venv\Scripts\python -m pipeline.main

# รันย้อนหลังแยกวันตามเวลาไทย (พรีวิวฟรี $0 ก่อนด้วย --dry-run)
.venv\Scripts\python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25 --dry-run
.venv\Scripts\python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25
```

---

## 6. ประวัติการอัปเดตสำคัญ (Changelog Highlights)
- **v2.5.2 (2 ม.ค. 2027 — 4-Source Image Extractor & Deterministic Recovery):** แก้ครบ 5 สาเหตุภาพหาย: (1) `http_safety.py` รองรับ `allow_partial_stream=True` + cross-chunk `stop_marker` กัน `Content-Length > 64 KB` บล็อก DeepMind/GitHub/บล็อกใหญ่; (2) `image_extractor.py` ขยาย `<head>` เป็น 256 KB + JSON-LD + ตาม `extra_source_urls` ของ HN + ดึง ArXiv HTML Figure 1; (3) `stage1_haiku.py` & `stage2_opus.py` กู้คืน `image_url` จริงอัตโนมัติเมื่อ LLM ลืมหรือแก้ URL เพี้ยน (เช่น Blognone `2027/2027-01`); (4) เพิ่ม `pipeline/db/backfill_images.py` และเติมภาพจริงย้อนหลัง 21 วันลง Supabase; (5) `NewsCard.tsx` / `ReaderModal.tsx` / `urlSafety.ts` แสดง skeleton fade-in และ `object-contain bg-white` สำหรับแผนภาพ ArXiv + ขัดเกลา 4 ข่าววันนี้ (`DChord`, `AlphaBelief`, `Simon Willison`, `Microsoft AI 15 คำทำนาย`)
- **v2.5.1 (2 ม.ค. 2027 — Full Audit Remediation & Campaign Thailand-Time Separation):** ซ่อมครบทั้ง Backend/DB/Frontend หลังการประเมิน 4-Agent Audit: (1) `prompts.py v2.5.0` + `stage2_opus.py` แบ่ง Chunk `<=6`/รอบ, จำกัด ArXiv `<=6`/วัน, บล็อก CJK/Cyrillic และพาดหัวอังกฤษล้วน, กันแปล `เร็ว 0.x เท่า`, ตรวจ provenance กันแต่งเรื่องเปิดโค้ดสาธารณะ; (2) `http_safety.py` + `rss_fetcher.py` + `community_rumor_fetcher.py` ดึงเนื้อหาจริงสำหรับ RSS หัวข้อเปล่าและลิงก์ HN; (3) `campaign_fetcher.py` + `campaign_extractor.py` + `CampaignsView.tsx` เปลี่ยนเวลาไทยเป็น **เวลาเริ่ม–สิ้นสุด** (แคมเปญ) และ **เวลารีเซ็ต** (รีเซ็ต Token), แยก **`กำลังมีผล / รอรีเซ็ต`** ออกจาก **`รีเซ็ตแล้ว / หมดเวลา`**, กรองข่าวลือ/โค้ดหลุด/สรุปหลายรอบ + semantic `±36h` dedup; (4) ซ่อมข้อมูลจริงใน Supabase (ลบอักษรจีน/รัสเซียเหลือ `0`, แก้ `Assayer`, 6 เปเปอร์ ArXiv, 3 ข่าวลือ, 2 ข่าวซ้ำ, อัปเกรด DeepMind/HF, เหลือ `token_campaigns` 7 รายการยืนยันสะอาด); (5) แก้ Mobile tap targets `44px`, Dropdown `z-50`/width, `TabNavigation` 1280px & auto-scroll, `?saved=1`+tab collision, `?week=` preserve, ป้าย TechCrunch/ArXiv, แบ่งย่อหน้ายาวใน `ReaderModal`, และขยาย `researchGlossary.ts`
- **v2.5.0 (26 ธ.ค. 2026 — Multi-Provider OpenAI-Compatible Support):** เพิ่ม `OpenAICompatRunner` (`pipeline/ai_processor/openai_compat_client.py`), ตัวสลับ `AI_PROVIDER` (`openai_compat` ค่าเริ่มต้น Adaption Labs: Stage 1 `qwen4-35b-a3b` + Stage 2 `qwen-SEA-LION-v5-397b-a17b-plus` โดยยังเก็บ `anthropic` ไว้เป็น fallback), ระบบ auto-resolve Model ID จาก `GET /models`, SSE Streaming + ตัด `<think>...</think>`, สคริปต์ `pipeline/ai_processor/list_models.py`, อัปเดต `check_connection.py`, `.env.example`, และ `.github/workflows/daily_news_pipeline.yml` โดยคง Guardrails Stage 1/2 และ Rumor Graduation ครบ 100%
- **v2.4.2 (2 ธ.ค. 2026 — QA Round 6 Final Polish):** ปิดรายการสุดท้าย `QA-R6-MIN-01` (หลังรอบ 6 ได้ `9.7/10` และยืนยัน Rumor Graduation ทำงานจริงบน Anthropic): เพิ่ม `researchGlossary.ts` + กล่อง `เข้าใจง่ายใน 1 ประโยค` และ `ศัพท์เทคนิคในบทความนี้` ใน `ReaderModal.tsx` (ทำงานได้ทันทีทั้งงานวิจัยเก่าใน DB อย่าง `TesseraKV`/`JS²` และข่าวใหม่), อัปเกรด `prompts.py` เป็น `v2.4.2` เพิ่มหัวข้อบังคับ `เข้าใจง่ายใน 1 ประโยค:` + วงเล็บอธิบายศัพท์วิจัยครั้งแรกที่ปรากฏในหมวด `benchmarks_testing` พร้อม Gate 2 check
- **v2.3.2 (1 ธ.ค. 2026 — QA Round 4 Polish + HN Backfill):** ปิดครบทั้ง 4 ข้อ Minor จาก `Qa_test04.md` (รัน Backfill ลิงก์บทความต้นทาง HN บน Production DB ผ่าน endpoint `tags=story,story_<id>`, เปลี่ยนแท็กบริษัทบน `NewsCard` เป็น pill เล็กไร้จุด `·` ลอยบน `360px`, ย่อปุ่มสัปดาห์จอมือถือ `<640px` เป็น `W49 · 30 พ.ย.–6 ธ.ค.`, เสริมกฎคำเชื่อมประโยคที่ 2 ใน `tldr_th` และพาดหัวภาษาไทยเข้าใจง่ายใน `prompts.py`)
- **v2.3.1 (1 ธ.ค. 2026 — QA Round 3 + Official Rumor Graduation):** ปิดบั๊ก `Qa_test03_final.md` ครบทุกข้อ (สลับธีมแบบ Atomic 1-Frame ผ่าน `useLayoutEffect` + `html.theme-switching` แก้สีค้าง >1.2 วิ, แก้โลโก้ `AINEWS` โดนตัดบนจอ `360px`, ซ่อนยอดบางส่วนบน `W48` ด้วย `กำลังโหลด...` ระหว่าง Hydrate, แสดง `tldr_th` เต็มจบประโยคบน Hero Card, แยกป้าย `บทความต้นทาง` vs `กระทู้คอมมูนิตี้` ใน `ReaderModal`), แก้บั๊ก `stage1_haiku.py` ที่ตัด `extra_source_urls`, ขยาย Rumor Graduation เป็น 30 วัน + Asymmetric URL Pre-Dedup + Deterministic URL-overlap Graduation, และเพิ่มสคริปต์ `pipeline/db/backfill_rumor_sources.py`
- **v2.3 (ธ.ค. 2026 — Handover Ready):** ปิดบั๊ก QA ครบทุกชุด (`Qa_test01.md` 15/15 + รอบก่อนหน้า 3 รอบ, `0` Console Error, `0` HTTP 4xx/5xx): คำนวณสัปดาห์/ช่วงวันตาม `published_at` เวลาไทยทั้งหน้าเว็บและ Pipeline, จัดลำดับ URL > localStorage, Custom `EditorialSelect`, แท็บเลื่อนได้ด้วย `ResizeObserver`, Mobile Filter Drawer กะทัดรัด, การ์ด `<a href>` รองรับ Middle-click, ลิงก์ความโปร่งใสใน Footer + `FooterInfoModal`, ป้ายพรีปรินต์ ArXiv ครบ 100%, และชุด `npm test` Regression Suite
- **v2.2 (พ.ย. 2026):** ยกระดับสู่ Daily Sonnet 5.5 + 3-Way Rumor-vs-Verified Graduation + Security Hardening เต็มระบบ (CI/CD, SSRF, CSP, RLS, XSS, XML Escaping) + Brand Logo & SVG Favicon
