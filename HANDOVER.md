# เอกสารส่งต่องานโปรเจกต์ AINEWS (`HANDOVER.md`)

> **วันที่จัดทำเอกสาร:** 1 ธันวาคม 2026  
> **สถานะโปรเจกต์ปัจจุบัน:** **อยู่ในช่วงทดสอบและแก้ไข (Testing, QA & Fixing Phase)** — ระบบทั้งหมดขึ้น Production จริงและทำงานอัตโนมัติรายวันแล้ว ผ่าน Black-Box QA ครบทุกจุด Critical (2/2) และ Major (7/7) ในรอบล่าสุด (`0 FAIL`, `0 Console Error`, `0 HTTP 4xx/5xx`) เหลือเพียงงานตรวจสอบ/ขัดเกลารอบเก็บตก (Optional Polish + ตรวจผล Pipeline รอบใหม่ + ยืนยัน SQL ฝั่ง DB)  
> **Production URL:** https://ainews-by-pp.vercel.app  
> **GitHub Repository:** https://github.com/aiy157/AinewsByPP (branch `main`)

---

## 1. กฎเหล็กและข้อห้ามของเจ้าของโปรเจกต์ (Mandatory Rules — อ่านก่อนแตะโค้ด!)

ผู้รับช่วงต่อ (ทั้งนักพัฒนาและ AI Agent) **ต้องปฏิบัติตามกฎต่อไปนี้อย่างเคร่งครัดทุกครั้ง:**

1. **ห้ามแตะ / ห้ามดู / ห้ามอ่าน / ห้ามแก้ไขไฟล์ `.env` เด็ดขาด** — ห้ามเปิดดู `grep` `cat` `type` หรือเขียนทับไฟล์ `.env` ทุกกรณี และห้ามนำ Secret/API Key/Token ใส่ในโค้ด เอกสาร หรือ Git Commit
2. **ห้ามลบหรือแก้ไขโฟลเดอร์ `.agents/skills/`** — มี Agent Skills ที่เจ้าของงานติดตั้งไว้ใช้งาน (`frontend-design-direction` และ `agent-architecture-audit`) ต้องเก็บไว้คงเดิมเสมอ
3. **ห้ามตัดสินใจเองเรื่อง Product / UX / Scope** — หากมีทางเลือกที่มีผลต่อหน้าตา การทำงาน พฤติกรรมผู้ใช้ หรือการลบข้อมูลจริง ให้เสนอตัวเลือกพร้อมคำแนะนำแล้ว **ถามยืนยันจากเจ้าของงานก่อนลงมือแก้ทุกครั้ง**
4. **ห้ามรัน Pipeline Production (`python -m pipeline.main`) โดยไม่ได้รับอนุญาต** — เพราะมีการเรียก Anthropic API ที่เสียค่าใช้จ่ายจริง ให้ใช้ `--dry-run` (ฟรี `$0`) หรือชุด Unit Test แทน ยกเว้นเจ้าของงานสั่งให้รันจริง
5. **สภาพแวดล้อมเครื่องพัฒนา (Windows):**
   - ใช้ `cmd /c` สำหรับคำสั่ง Terminal และหลีกเลี่ยง Interactive Prompts
   - Python ใช้ Virtual Environment ที่ `c:\dev\Ainews\.venv\Scripts\python.exe`
   - Frontend อยู่ที่ `c:\dev\Ainews\frontend` (Node/npm/Vite)

---

## 2. ภาพรวมโปรเจกต์และสถาปัตยกรรมปัจจุบัน

**AINEWS** คือเว็บวารสารวิเคราะห์และสรุปข่าววงการ AI ภาษาไทยรายวันอัตโนมัติ แบ่งระบบเป็น 3 ชั้น:

```text
[cron-job.org] ทุกวัน 04:15 น. (Asia/Bangkok)
   │  HTTP POST -> GitHub REST API workflow_dispatch
   ▼
[GitHub Actions] .github/workflows/daily_news_pipeline.yml
   ├── Pipe 1: pipeline/ingestion/rss_fetcher.py
   │     • 15 RSS Feeds (บล็อกทางการค่ายหลัก + ArXiv cs.AI/CL/LG + TechCrunch/The Verge/Blognone)
   │     • Cap 125 ชิ้น · Lookback 28 ชม. · ผ่าน SSRF Guard (http_safety.py, 5 MB cap, allowed_link_domains)
   │     • พาดหัวสื่อที่ไม่เป็นทางการซึ่งขึ้นต้น [ลือ]/[Rumor]/Leak: ถูกคัดเข้า status='rumor' อัตโนมัติ
   ├── Pipe 2: pipeline/ingestion/community_rumor_fetcher.py
   │     • Hacker News Official Algolia API + Lobste.rs AI Feed (+ Optional Reddit OAuth2)
   │     • Cap 25 ชิ้น · แนบลิงก์บทความต้นทางใน extra_source_urls คู่กับกระทู้พูดคุย
   ├── Image Extraction: pipeline/ingestion/image_extractor.py (ฟรี 100%)
   │     • 3 ด่าน: RSS media -> <head> og:image (ผ่าน http_safety) -> NULL (ไม่ใส่รูป stock ปลอม)
   ├── Zero-Cost Pre-Dedup: pipeline/ingestion/deduplicator.py + supabase_client.py
   │     • อ่านบริบท `verified` 7 วัน + `rumor` 30 วันแบบแยกชุด URL (`PublishedDedupContext`)
   │     • Asymmetric Pre-Dedup: ข่าว `verified` ไม่ถูกบล็อกโดย `rumor` เก่า (ให้ข่าวทางการเข้ามากลืน/ลบข่าวลือได้เสมอ) และตัด late rumor ที่ลิงก์ข่าว `verified` แล้วทิ้งฟรี
   ├── Stage 1: pipeline/ai_processor/stage1_haiku.py (ค่าเริ่มต้น AI_PROVIDER=openai_compat: Adaption Labs qwen4-35b-a3b | fallback anthropic: claude-haiku-5-5)
   │     • ผ่าน `LLMRunner` (`OpenAICompatRunner` SSE streaming + auto Model ID resolution จาก `GET /models` + ตัด `<think>`, หรือ `AnthropicBatchRunner` + Option 3B Fallback)
   │     • แยก verified / rumor เด็ดขาด (<= 25 ชิ้น / 100k tokens ต่อ chunk) + XML Sandbox + Gate 1 Whitelist (รวมและคง `extra_source_urls` แบบ deterministic)
   ├── Stage 2: pipeline/ai_processor/stage2_opus.py (ค่าเริ่มต้น AI_PROVIDER=openai_compat: Adaption Labs qwen-SEA-LION-v5-397b-a17b-plus | fallback anthropic: claude-sonnet-5-5)
   │     • Prompt v2.4.2 + เทียบข่าวลือ/ข่าวจริง 3 ทาง (ย้อนหลัง 30 วันสำหรับข่าวลือ) + ลบข่าวลือเก่าเมื่อมีข่าวทางการยืนยันทั้งแบบ semantic (`superseded_rumor_slugs`) และ exact canonical URL overlap (ล็อก UUID)
   │     • หัวข้อภาษาไทยปรับตามหมวด 3–5 หัวข้อ (ห้าม N/A filler, `benchmarks_testing` เพิ่ม `เข้าใจง่ายใน 1 ประโยค:`) · ปี ค.ศ. เท่านั้น · ปลอด Markdown ดิบ + Gate 2
   └── DB Write: pipeline/db/supabase_client.py + pipeline/schemas.py
         • derive_ict_week_and_cycle() คำนวณ week_id & batch_type รายชิ้นจาก published_at เวลาไทย
         • กัน URL ซ้ำใน Batch เดียวกัน + Upsert idempotent ลง public.news_items + บันทึก public.pipeline_runs
   ▼
[Supabase PostgreSQL 15+] (public.news_items Read-Only ผ่าน RLS + public.pipeline_runs Backend Only)
   ▼
[Vercel Frontend] frontend/ (React 18 + TypeScript + Vite + Tailwind CSS · Auto-Deploy จาก branch main)
```

---

## 3. ประวัติการพัฒนาและตัดสินใจสำคัญตั้งแต่เริ่มต้น (12 พ.ย. – 1 ธ.ค. 2026)

| ช่วงเวลา | Commit หลัก | สิ่งที่ทำและการตัดสินใจสำคัญของเจ้าของงาน |
| :--- | :--- | :--- |
| **12–18 พ.ย. 2026** | `636b964` | ออกแบบสถาปัตยกรรม Full-Stack, ยึดเวลาไทย `UTC+7`, ติดตั้ง Agent Skills (`frontend-design-direction`, `agent-architecture-audit`), ตัดสินใจ UI: การ์ดเล็กหน้าแรกคลิกเปิด `ReaderModal`, แบ่งแท็บหมวด, สลับ Light/Dark Mode, เรียง `importance_score`, โหมด `--dry-run` |
| **24 พ.ย. 2026** | `e1eeece` – `f255ce6` | รื้อหน้าเว็บเป็น International Broadsheet (Archival Paper / Graphite), เพิ่มดึงภาพปก 3 ด่าน, วาง Prompt Caching + XML Sandbox + Audit Gates, รองรับ Claude 5.5 Adaptive Thinking (`max_tokens: 40000`), เปลี่ยนมาอัปเดต **รายวันด้วย `claude-sonnet-5-5`** (~`$4–$6/เดือน`) + URL Pre-Dedup + เทียบข่าวลือ/ข่าวจริง 3 ทาง (`superseded_rumor_slugs`) |
| **25–26 พ.ย. 2026** | `2bca620` – `5b0026f` | อัปเกรด Prompt Ultra-Deep v2.2; ย้ายจาก GitHub native cron (ดีเลย์ ~7 ชม.) ไปใช้ **`cron-job.org` 04:15 น. ICT** ยิง `workflow_dispatch`; เพิ่ม **ระบบ 2 โหมด รายวัน / รายสัปดาห์**; สร้าง Brand Logo (`ainews-logo.jpg`) + SVG Favicon + OpenGraph |
| **27 พ.ย. 2026** | `7c42478` | **Blind Security & UX Audit Remediation:** แก้ CI/CD Expression Injection (`CRIT-01`), เพิ่ม `urlSafety.ts` กัน `javascript:` XSS (`HIGH-01`), เพิ่ม `http_safety.py` กัน SSRF + 5MB cap (`HIGH-02`), เพิ่ม `security_hardening.sql` ปิด public read `pipeline_runs` (`HIGH-03`), เสริม Prompt Injection & UUID rumor delete (`HIGH-04`), JWT `role === 'anon'` guard, `vercel.json` CSP, แก้ Tailwind v3 RGB opacity channels, `ErrorBoundary`, `localStorage` safe wrapper, Focus Trap ใน Modal |
| **27 พ.ย. 2026** | `3e51ee0`, `5d715e1`, `a0ebcb2` | **Black-Box QA ชุดที่ 1 (3 รอบ — ปิดครบ 18 + 9 + 2 ข้อ):**<br>- เจ้าของงานยืนยัน 3 กฎหลัก: (1) โหมดรายวันกรองตรงตาม `published_at` เวลาไทย 100%, (2) ใช้ **ปี ค.ศ. (`2026`)** ทั้งเว็บและเนื้อหา, (3) ลบ seed เก่า `2026-W47`<br>- เพิ่มโหลด 2 จังหวะ (24 ข่าวล่าสุด → โหลดคลังเบื้องหลัง) + `BroadsheetSkeleton` (โหลดเร็วขึ้นจาก 5.7 วิ → 1.3 วิ)<br>- เพิ่ม URL Routing + ปุ่ม Back + แชร์ลิงก์, ค้นหาหลายคำ AND ทั้งคลัง, แยกป้าย **`พรีปรินต์ ArXiv · ยังไม่ผ่าน Peer Review`** ครบ 100%, เพิ่มแผง **`อ่านต่อฉบับก่อนหน้า`** เมื่อวันล่าสุดมี < 3 ข่าว, ล้าง filler เก่าในบทความ, ปุ่มมือถือ 44px, เพิ่ม `npm test` (`qa-regression.mjs`) |
| **1 ธ.ค. 2026** | `23845ed`, `b89d10e` | **Black-Box QA ชุดที่ 2 (`Qa_test01.md` 15 ข้อ → ตรวจซ้ำ `Qa_test02_regression.md`):**<br>- เจ้าของงานยืนยัน 2 กฎเพิ่ม: (1) **แสดงปุ่มแท็กบริษัทครบทุกค่ายเหมือนเดิม** แต่เพิ่มคอนทราสต์สถานะ `disabled` ให้อ่านชัดทั้ง Light/Dark Mode, (2) คง **ค้นหาทั้งคลังเป็นค่าเริ่มต้น** พร้อมสวิตช์ `[ทั้งคลัง \| ฉบับนี้]` ติดช่องค้นหาและเปลี่ยนป้าย Dropdown วันที่เป็น `ค้นหาทุกวัน (ทั้งคลัง)`<br>- แก้ `QA-CRIT-01` (คำนวณสัปดาห์/ช่วงวันจาก `published_at` เวลาไทยทั้ง Frontend และ `schemas.py`), `QA-CRIT-02` (`URL > localStorage`), สร้าง `EditorialSelect.tsx` แทน `<select>`, `ResizeObserver` ปุ่มเลื่อนแท็บทุกขนาดจอ, Mobile `ตัวกรอง` Drawer, การ์ด `<a href="?news=...">` รองรับ Middle-click, เพิ่ม `FooterInfoModal.tsx`, เพิ่ม `extra_source_urls` + batch URL dedup ใน Pipeline และอัปเดต `Project detail.md` + `README.md` |
| **1 ธ.ค. 2026 (รอบ 3)** | `78f3171` | **QA Verification รอบที่ 3 (`Qa_test03_final.md`) + เสริม Rumor Graduation & Backfill:**<br>- ปิด `QA-R3-MAJ-01`: สลับธีมแบบ Atomic 1-Frame (`useLayoutEffect` + `html.theme-switching` + ลบ `transition-all` บนการ์ด/ปุ่มเลื่อนแท็บและ `transition` บน `body`)<br>- ปิด `QA-R3-MIN-01`: ล็อก `shrink-0 whitespace-nowrap` ให้โลโก้ `AINEWS` และซ่อนคำ `"บันทึก"` ใต้ `375px` เพื่อให้จอ `360×800` ไม่ตัดตัว `S`<br>- ปิด `QA-R3-MIN-02`: แสดง `กำลังโหลด...` บนวัน/สัปดาห์ขอบตัดระหว่าง Hydrate, แสดง `tldr_th` เต็มบน Hero Card + ปรับ `truncateThaiAtWordBoundary`, แยกป้าย `บทความต้นทาง` vs `กระทู้คอมมูนิตี้` ใน `ReaderModal.tsx`<br>- แก้บั๊ก `stage1_haiku.py` ที่เคยตัด `extra_source_urls` ทิ้ง, ขยาย Rumor-to-Official Graduation เป็น 30 วัน + Asymmetric URL Pre-Dedup + Exact URL Graduation ใน `stage2_opus.py`, เพิ่ม `pipeline/db/backfill_rumor_sources.py`, และรันยืนยัน `security_hardening.sql` ครบ 4/4 บน Production DB |
| **1 ธ.ค. 2026 (รอบ 4)** | `7331ba3`, `6b0269c` | **QA Round 4 Polish (`Qa_test04.md` — คะแนน `9.1/10` → เก็บงาน Minor 4/4):**<br>- ปิด `QA-R4-MIN-01`: รัน `backfill_rumor_sources.py --apply` บน Production DB (อัปเกรดใช้ HN Algolia lightweight endpoint `tags=story,story_<id>`) เติมลิงก์ `บทความต้นทาง` ให้แถวข่าวลือเก่าครบแล้ว<br>- ปิด `QA-R4-MIN-02`: เปลี่ยนชื่อบริษัทบน `NewsCard.tsx` เป็นแท็ก pill เล็ก ไม่มีจุดคั่น `·` ลอยค้างบน `360×800`<br>- ปิด `QA-R4-MIN-03`: เพิ่ม `compactLabel` (`W49 · 30 พ.ย.–6 ธ.ค.`) บน `EditorialSelect.tsx`/`FilterBar.tsx` สำหรับจอมือถือ `<640px` พร้อมจูน padding ให้แสดงครบไม่ตัดคำ<br>- ปิด `QA-R4-MIN-04`: เสริมกฎคำเชื่อมประโยคที่ 2 ใน `tldr_th` และพาดหัวภาษาไทยอ่านง่ายสำหรับ `benchmarks_testing` ใน `prompts.py` |
| **2 ธ.ค. 2026 (รอบ 6)** | `d55278e`, `a5aa3d7`, `b1e681f` | **QA Round 6 Sign-Off (`Qa_test06.md` — คะแนน `9.7/10` → ปิด `QA-R6-MIN-01`):**<br>- ยืนยันผลรอบข่าวใหม่ `1–2 ธ.ค. 2026` บน Production: แบ่งวัน/สัปดาห์ `W49` (28 ข่าว) แม่นยำ 100%, ข่าวลือ Anthropic ถูกอัปเกรด/ลบเป็นข่าวทางการอัตโนมัติไม่ซ้ำซ้อน, และสำนวนเชื่อมประโยคผ่านทุกใบ<br>- ปิด `QA-R6-MIN-01`: เพิ่ม `frontend/src/lib/researchGlossary.ts` + กล่อง `เข้าใจง่ายใน 1 ประโยค` และ `ศัพท์เทคนิคในบทความนี้` ใน `ReaderModal.tsx` (ครอบคลุมทันทีทั้งงานวิจัยเก่าอย่าง `TesseraKV`/`JS²` และข่าวใหม่), อัปเกรด `prompts.py` (`v2.4.2`) เพิ่มหัวข้อบังคับ `เข้าใจง่ายใน 1 ประโยค:` + วงเล็บอธิบายศัพท์วิจัยครั้งแรกที่ปรากฏในหมวด `benchmarks_testing` พร้อม Gate 2 check |
| **2 ม.ค. 2027 (รอบภาพปก)** | *(รอบล่าสุด)* | **4-Source Image Extractor, Deterministic Recovery & Live Backfill:** แก้ 5 สาเหตุภาพหาย (`http_safety.py` partial-stream `<head>` + cross-chunk stop marker, `image_extractor.py` 256 KB + JSON-LD + `extra_source_urls` + ArXiv HTML Figure 1, `stage1_haiku.py`/`stage2_opus.py` กู้คืน `image_url` เมื่อ LLM ทำตก/แก้ URL เพี้ยน, เพิ่ม `pipeline/db/backfill_images.py` เติมภาพจริงย้อนหลัง 21 วันลง Supabase, และ `NewsCard`/`ReaderModal`/`urlSafety.ts` แสดง skeleton fade-in + `object-contain bg-white` สำหรับแผนภาพ ArXiv) + ขัดเกลา 4 ข่าววันนี้ |
| **2 ม.ค. 2027 (รอบแก้ไขใหญ่)** | `926aa6c` | **Full Audit Remediation & Campaign Time/Expiry Separation:**<br>- Backend (`prompts.py v2.5.0`, `stage2_opus.py`, `http_safety.py`, `rss_fetcher.py`, `community_rumor_fetcher.py`, `campaign_fetcher.py`, `campaign_extractor.py`, `supabase_client.py`): แบ่ง Chunk Stage 2 `<=6`/รอบ + จำกัด ArXiv `<=6`/วัน, บล็อก CJK/Cyrillic/พาดหัวอังกฤษล้วน/คำแต่งเปิดโค้ดสาธารณะ/แปล `เร็ว 0.x เท่า`, ดึงเนื้อหาจริงสำหรับ Thin RSS & HN, กรองข่าวลือ/สรุปหลายรอบออกจากหน้าโปรฯ + fuzzy/±36h dedup<br>- Supabase Live Repair: แก้อักษรจีน/รัสเซีย 17 จุดเหลือ `0`, แก้ `Assayer`, ลบคำแต่งเปิดโค้ด 6 เปเปอร์ ArXiv, แปล 3 พาดหัวข่าวลือเป็นไทย, ลบ 2 ข่าวซ้ำ, อัปเกรด DeepMind/Hugging Face จากบล็อกทางการจริง, ล้าง `token_campaigns` เหลือ 7 รายการสะอาด (1 `both` กำลังมีผล + 6 `reset_done`)<br>- Frontend (`CampaignsView.tsx`, `editorialUtils.ts`, `App.tsx`, `Header.tsx`, `TabNavigation.tsx`, `FilterBar.tsx`, `EditorialSelect.tsx`, `ReaderModal.tsx`, `NewsCard.tsx`, `researchGlossary.ts`): แยก **`กำลังมีผล / รอรีเซ็ต`** (ค่าเริ่มต้น) ออกจาก **`รีเซ็ตแล้ว / หมดเวลา`**, แคมเปญแสดง **เวลาเริ่ม–สิ้นสุด** / รีเซ็ตแสดง **เวลารีเซ็ต**, แก้ Mobile tap targets 44px, `z-50` Dropdown, `TabNavigation` 1280px, `?saved=1`+tab, `?week=` preserve, ป้าย TechCrunch/ArXiv, แบ่งย่อหน้ายาวใน `ReaderModal`, ขยาย `researchGlossary.ts` + Suite 10 ใน `qa-regression.mjs` |
| **2 ม.ค. 2027** | `28a62cc`, `8bd6db6` | **Campaigns & Token Quota Reset Tracker (`?tab=campaigns_resets`):** เพิ่ม `supabase/campaigns_schema.sql` (`public.token_campaigns` Read-Only RLS), แหล่งข่าวฟรี (`campaign_fetcher.py`: Google News RSS + TestingCatalog + GitHub Copilot Changelog + HN Algolia + cross-feed), ตัวสกัดแปลงเวลาไทย (`campaign_extractor.py`), `sync_campaigns.py`, Step 6 non-blocking ใน `main.py`, และหน้า `CampaignsView.tsx` (กรอง 3 ทาง `ดูทั้งสอง \| รีเซ็ต Token \| แคมเปญ & โปรฯ` + แสดงเวลาไทย `ICT UTC+7` และ countdown) + Suite 9 ใน `qa-regression.mjs` |
| **26 ธ.ค. 2026 (รอบ 2)** | `ca50aec` | **All News Archive Mode (`?mode=all`):** เพิ่มโหมด **ทั้งหมด** คู่กับ `รายวัน` / `รายสัปดาห์` ใน `FilterBar.tsx`, `Header.tsx`, `editorialUtils.ts`, `types/news.ts` และ `App.tsx` (คง URL precedence `URL > localStorage`, แสดงสรุปจำนวนข่าว/วันในคลัง, และแบ่งโหลดทีละ `+30` ข่าวกัน DOM หน่วง) พร้อมเพิ่ม Suite 8 ใน `qa-regression.mjs` |
| **26 ธ.ค. 2026** | `3f7d09e`, `b0aba61` | **Multi-Provider API Support (Adaption Labs OpenAI-Compatible) & Backfill Runner:**<br>- เพิ่ม `pipeline/ai_processor/openai_compat_client.py` (`OpenAICompatRunner` ใช้ `httpx` + SSE Streaming + auto-resolve Model ID ผ่าน `GET /models` + ตัด `<think>...</think>` + auto-clamp `max_tokens` + retry 429/5xx) และสลับ `AI_PROVIDER` (`openai_compat` ค่าเริ่มต้น: Stage 1 `qwen4-35b-a3b` + Stage 2 `qwen-SEA-LION-v5-397b-a17b-plus`, คง `anthropic` ไว้เป็น fallback)<br>- เพิ่ม `pipeline/ai_processor/list_models.py`, อัปเกรด `check_connection.py`, `main.py` (`--provider`), `.env.example` และ `.github/workflows/daily_news_pipeline.yml` พร้อม offline unit test ผ่านครบ 8/8 |

---

## 4. สถานะปัจจุบันของช่วง "ทดสอบและแก้ไข" (Current QA Status & Pending Work)

### 4.1 ผลตรวจล่าสุด (`Qa_test06.md` — 2 ธ.ค. 2026 บน https://ainews-by-pp.vercel.app/)
- **🟢 PASSED — Production-Ready (`9.7 / 10`):** รอบข่าวใหม่ `1–2 ธ.ค.` (`W49` 28 ข่าว) ผ่านครบทุกจุด, ข่าวลือ Anthropic อัปเกรดเป็นข่าวทางการอัตโนมัติไม่ซ้ำซ้อน, สำนวนบทสรุปลื่นไหล, `0` Critical, `0` Major, `0` Console/Network/Image Errors
- **🔧 ปิดรายการสุดท้าย `QA-R6-MIN-01` แล้ว:** เพิ่ม `researchGlossary.ts` + กล่อง `เข้าใจง่ายใน 1 ประโยค` และ `ศัพท์เทคนิคในบทความนี้` ใน `ReaderModal.tsx` พร้อมอัปเกรด `prompts.py` (`v2.4.2`) บังคับหัวข้อ `เข้าใจง่ายใน 1 ประโยค:` และวงเล็บคำอธิบายศัพท์วิจัยครั้งแรกที่ปรากฏ

### 4.2 งานคงค้างและสิ่งที่ต้องทำต่อในช่วงทดสอบและแก้ไข (Actionable Backlog)

#### A. งานฝั่งข้อมูลและ Operations ที่ต้องยืนยัน / ทำต่อ
1. ~~**รัน `supabase/security_hardening.sql` บน Production DB:**~~ ✅ **เสร็จสมบูรณ์และยืนยันแล้ว (1 ธ.ค. 2026)** (`anon_can_read_runs = false`, `anon_can_write_news = false`, `search_path = ""`, `anon statement_timeout = 3s`)
2. ~~**รันสคริปต์ Backfill ลิงก์บทความต้นทาง HN (`pipeline/db/backfill_rumor_sources.py`):**~~ ✅ **รัน `--apply --prune-confirmed-rumors` บน Production DB เรียบร้อยแล้ว (1 ธ.ค. 2026)**
3. ~~**ตรวจผลรัน Cron รอบใหม่ (04:15 น. ICT):**~~ ✅ **ยืนยันแล้วใน `Qa_test06.md` (2 ธ.ค. 2026)** — แบ่งวัน/สัปดาห์ `W49` ตรง 100%, Rumor Graduation ลบข่าวลือ Anthropic เดิมเมื่อมีแถลงการณ์ทางการทำงานจริง, และสำนวนเชื่อมประโยคลื่นไหลทุกใบ

#### B. งานขัดเกลา UI/UX ที่ยังติดตามผลหลัง Deploy
1. **`QA-R6-MIN-01` (ตรวจสอบกล่อง `เข้าใจง่ายใน 1 ประโยค` จาก Cron รอบถัดไป):** ฝั่ง Frontend แสดงพจนานุกรม `ศัพท์เทคนิคในบทความนี้` บนงานวิจัยเก่า (`TesseraKV`, `JS²`) ทันทีแล้ว ส่วนกล่อง `เข้าใจง่ายใน 1 ประโยค` + วงเล็บอธิบายศัพท์ในเนื้อหาจาก `prompts.py v2.4.2` จะปรากฏอัตโนมัติในงานวิจัยรอบ Cron ถัดไป

#### C. ข้อเสนอแนะการทดสอบรอบต่อไป (Next QA Pass)
- ทดสอบ **Security / RLS Verification** บน Production (ยืนยัน `pipeline_runs` ปิดสิทธิ์ `anon`, ทดลองยิง `INSERT/UPDATE/DELETE` ด้วย anon key ต้องถูกบล็อก, ตรวจ CSP/HSTS headers บน `ainews-by-pp.vercel.app`)
- ทดสอบ **Post-Cron Pipeline Verification** หลังรอบ 04:15 น. วันถัดไป (เช็ก Rumor dual-links, per-item week/cycle ใน DB, และไม่มีข่าวซ้ำข้ามวัน)
- หากแก้ Optional Polish ข้อ B แล้ว ให้รัน `npm test` + `npx tsc --noEmit` + `npm run build` + ทดสอบ Chrome บน `1280×800`, `768×1024`, `375×812` (และ `360×800`), โหมด Light/Dark, และฟอนต์ `ก`/`ก+`/`ก++` ซ้ำ

---

## 5. สัญญาและข้อกำหนดทางเทคนิคที่ห้ามทำลาย (Core Invariants)

1. **Single Source of Truth ด้านวันที่และสัปดาห์:**
   - ทั้งรายวัน, รายสัปดาห์ (`YYYY-WNN`), ต้น/ปลายสัปดาห์ (`midweek` จ.–พฤ. / `weekend` ศ.–อา.) และ Modal ต้องอิง **`published_at` ในโซนเวลา `Asia/Bangkok`** เสมอ (`editorialUtils.ts` + `pipeline/schemas.py`)
   - ใช้ปี **ค.ศ. (`2026`)** ทั่วทั้งเว็บและใน Prompt Stage 2 ห้ามปน พ.ศ.
2. **ลำดับความสำคัญ URL Routing (`URL Query > localStorage > Default`):**
   - Query Parameters ทั้งหมด: `mode`, `date`, `week`, `cycle`, `tab`, `company`, `sort`, `q`, `scope`, `saved`, `news`
   - ลิงก์ `?date=YYYY-MM-DD` ต้องเปิดโหมดรายวันเสมอแม้ `localStorage` จำ `weekly`
   - ลิงก์ `?news=<invalid>` ต้องแสดง Alert และล้างพารามิเตอร์ออกด้วย `replaceState`
   - การคลิกโลโก้ `AINEWS` ต้องรีเซ็ตทุกพารามิเตอร์กลับ `/` (ฉบับล่าสุด)
3. **ป้ายระดับความน่าเชื่อถือ 5 ระดับ (`getNewsTrustInfo` ใน `editorialUtils.ts`):**
   - `official`: `ยืนยันทางการ` (มือถือ: `ทางการ`) — เฉพาะประกาศทางการบริษัท/หน่วยงานที่ไม่ใช่ ArXiv หรือ Code Repo
   - `preprint`: `พรีปรินต์ ArXiv · ยังไม่ผ่าน Peer Review` — ทุกงานวิจัยบน ArXiv/bioRxiv/OpenReview หรือข้อความระบุพรีปรินต์ (ห้ามติดป้ายยืนยันทางการ)
   - `multi_press` / `press`: `รายงานจากสื่อหลายสำนัก` / `สื่อเทคโนโลยี`
   - `press_unconfirmed`: `สื่อรายงาน · รอยืนยัน` — ข่าวสื่อที่อ้างแหล่งข่าวนิรนามหรือมี `[ลือ]`
   - `rumor`: `Rumor Radar · ยังไม่ยืนยันทางการ`
4. **ความคาดหวัง UX ที่เจ้าของงานเลือกไว้แล้ว:**
   - ปุ่มแท็กบริษัทให้ **แสดงครบทุกค่ายเสมอ** (`OpenAI`, `Anthropic`, `Google`, `Meta`, `xAI`, `DeepSeek`, `Open-Source`, `Other`) โดยค่ายที่มี `0` ข่าวต้อง `disabled` และมีคอนทราสต์อ่านชัดทั้ง Light/Dark Mode
   - ช่องค้นหาให้ **ค้นทั้งคลังข่าวเป็นค่าเริ่มต้น** มีสวิตช์ `[ทั้งคลัง | ฉบับนี้]` ติดช่องค้นหา และให้ Dropdown วันที่แสดง `ค้นหาทุกวัน (ทั้งคลัง)` เพื่อไม่ให้ขัดแย้งกัน
   - การ์ดข่าวใช้ stretched `<a href="?news=...">` รองรับ Middle-click / Ctrl+Click เปิดแท็บใหม่
   - บนมือถือ (`< 640px`) ปุ่มควบคุมทั้งหมดต้องมีขนาดแตะ `>= 44px` และฟิลเตอร์รองพับอยู่ในปุ่ม `ตัวกรอง`
5. **Security Invariants:**
   - ฝั่ง Frontend ห้ามรับ `service_role` / `sb_secret_` (`supabase.ts` ตรวจ JWT `role === 'anon'`)
   - ลิงก์และรูปภายนอกฝั่ง Frontend ทุกจุดต้องผ่าน `urlSafety.ts`
   - การดึง HTTP ภายนอกใน Python ทุกจุดต้องผ่าน `pipeline/ingestion/http_safety.py`

---

## 6. แผนผังไฟล์และจุดแก้ไขสำคัญ (Quick File Reference)

| พื้นที่ | ไฟล์สำคัญ |
| :--- | :--- |
| **Frontend Core** | `frontend/src/App.tsx`, `frontend/src/lib/editorialUtils.ts`, `frontend/src/lib/researchGlossary.ts`, `frontend/src/lib/supabase.ts`, `frontend/src/lib/urlSafety.ts`, `frontend/src/types/news.ts` |
| **Frontend UI** | `frontend/src/components/Header.tsx`, `TabNavigation.tsx`, `FilterBar.tsx`, `EditorialSelect.tsx`, `NewsCard.tsx`, `ReaderModal.tsx`, `CampaignsView.tsx`, `FooterInfoModal.tsx`, `BroadsheetSkeleton.tsx`, `RichThaiText.tsx`, `ErrorBoundary.tsx` |
| **Frontend Security & Tests** | `frontend/vercel.json`, `frontend/public/_headers`, `frontend/scripts/qa-regression.mjs` (`npm test`) |
| **Backend Pipeline** | `pipeline/main.py`, `backfill_days.py`, `sync_campaigns.py`, `config.py`, `sources.py`, `schemas.py`, `prompts.py` |
| **Ingestion & Safety** | `pipeline/ingestion/http_safety.py`, `rss_fetcher.py`, `community_rumor_fetcher.py`, `campaign_fetcher.py`, `reddit_fetcher.py`, `image_extractor.py`, `deduplicator.py` |
| **AI & Database** | `pipeline/ai_processor/batch_client.py`, `openai_compat_client.py`, `list_models.py`, `campaign_extractor.py`, `stage1_haiku.py`, `stage2_opus.py`, `pipeline/db/supabase_client.py`, `backfill_rumor_sources.py`, `check_connection.py` |
| **Database & CI/CD** | `supabase/schema.sql`, `supabase/campaigns_schema.sql`, `supabase/security_hardening.sql`, `.github/workflows/daily_news_pipeline.yml`, `.env.example` |
| **Project Docs** | `Project detail.md`, `README.md`, `HANDOVER.md` |

---

## 7. ข้อมูล Operations, Secrets & คำสั่งตรวจสอบ (Handover Ops)

### 7.1 บัญชีและตัวแปรสภาพแวดล้อมที่ต้องส่งมอบ (ไม่ระบุค่าจริงในไฟล์นี้)
- **GitHub Repository Secrets (`Settings → Secrets and variables → Actions`):**
  - `ADAPTION_API_KEY` *(หรือ `OPENAI_COMPAT_API_KEY`)*, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, *(Optional fallback)* `ANTHROPIC_API_KEY`, *(Optional)* `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`
- **GitHub Repository Variables (Optional):**
  - `AI_PROVIDER` (`openai_compat` ค่าเริ่มต้น หรือ `anthropic`), `OPENAI_COMPAT_BASE_URL` (`https://api.prod.adaptionlabs.ai/api/v1`), `STAGE1_MODEL` (`qwen4-35b-a3b` / `claude-haiku-5-5`), `STAGE2_MODEL` (`qwen-SEA-LION-v5-397b-a17b-plus` / `claude-sonnet-5-5`), `STAGE2_THINKING_BUDGET` (`4000`)
- **Vercel (`Root Directory = frontend`, Build `npm run build`, Output `dist`):**
  - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (Public Anon Key เท่านั้น)
- **cron-job.org (ปลุก GitHub Actions ทุกวัน 04:15 น. Asia/Bangkok):**
  - Method: `POST`
  - URL: `https://api.github.com/repos/aiy157/AinewsByPP/actions/workflows/daily_news_pipeline.yml/dispatches`
  - Headers: `Authorization: Bearer <GitHub Fine-Grained PAT (Actions: Read & Write)>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: cron-job-org`
  - Body: `{"ref":"main","inputs":{"batch_type":"auto","lookback_hours":"28","dry_run":false}}`
  - *ข้อควรระวัง:* ตรวจวันหมดอายุของ Fine-Grained PAT ใน `cron-job.org` อยู่เสมอ (มี backup `on: schedule: '45 21 * * *'` = 04:45 น. ICT ใน `.github/workflows/daily_news_pipeline.yml` คอยกันหยุดรันกรณี PAT หมดอายุแล้ว)

### 7.2 คำสั่งตรวจสอบทุกครั้งก่อน Commit / Push
```bash
# 1) Frontend Regression Suite + TypeCheck + Production Build
cd frontend
npm test
npx tsc --noEmit
npm run build

# 2) Backend Syntax Check + Model Listing + Connectivity + Dry-Run ($0 AI/DB Cost)
cd ..
.venv\Scripts\python -m py_compile pipeline/main.py pipeline/schemas.py pipeline/prompts.py pipeline/config.py pipeline/ai_processor/batch_client.py pipeline/ai_processor/openai_compat_client.py pipeline/ai_processor/list_models.py pipeline/ai_processor/stage1_haiku.py pipeline/ai_processor/stage2_opus.py pipeline/db/supabase_client.py pipeline/db/check_connection.py pipeline/ingestion/rss_fetcher.py pipeline/ingestion/community_rumor_fetcher.py pipeline/ingestion/deduplicator.py pipeline/ingestion/http_safety.py
.venv\Scripts\python -m pipeline.ai_processor.list_models
.venv\Scripts\python -m pipeline.db.check_connection
.venv\Scripts\python -m pipeline.main --dry-run
.venv\Scripts\python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25 --dry-run
```
