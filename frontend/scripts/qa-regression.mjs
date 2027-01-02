/**
 * AINEWS Frontend QA Regression Test Suite (Zero external dependencies, runs on Node 20+).
 * Covers ALL Round 1–4 QA invariants (Qa_test01.md 15/15 defects):
 *   - QA-CRIT-01: Canonical ISO week & midweek/weekend cycle derived strictly from Asia/Bangkok published_at
 *   - QA-CRIT-02: URL Query > localStorage precedence (?date= beats saved weekly mode)
 *   - QA-MAJ-01..07: Single-line EditorialSelect, mobile compact cycles, ResizeObserver tab scroll arrows,
 *                    sort & scope URL persistence + no 0-flash during archive hydration, inline search scope,
 *                    missing ?news= alert, collapsible mobile filter drawer
 *   - QA-MIN-01..06: Zero double select/search icons, live vs archived badge, accessible disabled chip contrast,
 *                    logo reset to /, short search placeholder & wrap-safe modal header, stretched <a> cards for
 *                    Middle-click, transparency Footer links
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');

function readSrc(relPath) {
  return fs.readFileSync(path.join(srcDir, relPath), 'utf8');
}

const utilsSource = readSrc('lib/editorialUtils.ts');
const transpiled = ts
  .transpileModule(utilsSource, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  .outputText.replace(
    /import\s*\{[^}]*ALL_COMPANIES[^}]*\}\s*from\s*['"]\.\.\/types\/news['"];?/,
    "const ALL_COMPANIES = ['OpenAI', 'Anthropic', 'Google', 'Meta', 'xAI', 'DeepSeek', 'Open-Source', 'Other'];"
  );

const dataUrl = `data:text/javascript;base64,${Buffer.from(transpiled, 'utf8').toString('base64')}`;
const utils = await import(dataUrl);

const glossarySource = readSrc('lib/researchGlossary.ts');
const glossaryTranspiled = ts
  .transpileModule(glossarySource, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  .outputText.replace(/import\s*\{[^}]*NewsItem[^}]*\}\s*from\s*['"]\.\.\/types\/news['"];?/, '');
const glossaryUrl = `data:text/javascript;base64,${Buffer.from(glossaryTranspiled, 'utf8').toString('base64')}`;
const glossary = await import(glossaryUrl);

// 1. Common Era dates & ISO week labels
assert.equal(utils.formatThaiDateCE('2026-11-27T04:00:00Z'), '27 พ.ย. 2026');
assert.equal(utils.formatThaiDateCE('2026-11-26'), '26 พ.ย. 2026');
assert.ok(!utils.formatThaiDateCE('2026-11-27').includes('2569'));
assert.equal(utils.formatWeekLabelCE('2026-W48'), 'สัปดาห์ที่ 48 (23–29 พ.ย. 2026)');
assert.equal(utils.formatShortWeekLabelCE('2026-W48'), 'สัปดาห์ 48 · 23–29 พ.ย. 2026');
// QA-R4-MIN-03: Ultra-compact mobile week label keeps full date range on 360px
assert.equal(utils.formatCompactWeekLabelCE('2026-W49'), 'W49 · 30 พ.ย.–6 ธ.ค.');
assert.equal(utils.formatCompactWeekLabelCE('2026-W48'), 'W48 · 23–29 พ.ย.');

// 2. QA-CRIT-01: Exact ISO week & midweek/weekend cycle from Asia/Bangkok publication date
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-30'), { weekId: '2026-W49', cycle: 'midweek' });
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-29'), { weekId: '2026-W48', cycle: 'weekend' });
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-28'), { weekId: '2026-W48', cycle: 'weekend' });
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-27'), { weekId: '2026-W48', cycle: 'weekend' });
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-26'), { weekId: '2026-W48', cycle: 'midweek' });
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-23'), { weekId: '2026-W48', cycle: 'midweek' });
assert.deepEqual(utils.getIsoWeekAndCycleFromDayKey('2026-11-22'), { weekId: '2026-W47', cycle: 'weekend' });

// Verify mis-stamped legacy DB row on Sunday Nov 29 gets corrected to 2026-W48 / weekend
const misStampedNov29 = {
  week_id: '2026-W49',
  batch_type: 'midweek',
  published_at: '2026-11-29T16:30:00Z', // 2026-11-29 23:30 ICT
};
assert.equal(utils.getItemPublishedWeekId(misStampedNov29), '2026-W48');
assert.equal(utils.getItemPublishedCycle(misStampedNov29), 'weekend');

// 3. QA-CRIT-02 & QA-MAJ-04: URL Query > localStorage precedence + sort/scope persistence
const parsedDirectDate = utils.parseUrlState('?date=2026-11-22', 'weekly');
assert.equal(parsedDirectDate.viewMode, 'daily');
assert.equal(parsedDirectDate.day, '2026-11-22');

const parsedDirectWeek = utils.parseUrlState('?week=2026-W48&cycle=weekend', 'daily');
assert.equal(parsedDirectWeek.viewMode, 'weekly');
assert.equal(parsedDirectWeek.week, '2026-W48');
assert.equal(parsedDirectWeek.cycle, 'weekend');

const parsedSortScope = utils.parseUrlState(
  '?date=2026-11-24&tab=policy_rules&company=xAI&sort=importance&q=AI&scope=period',
  'daily'
);
assert.equal(parsedSortScope.sortOrder, 'importance');
assert.equal(parsedSortScope.searchScope, 'period');

// 4. ArXiv preprint classification & trust tiers
const arxivUrlItem = {
  id: '1',
  week_id: '2026-W48',
  batch_type: 'midweek',
  status: 'verified',
  category: 'benchmarks_testing',
  company_tags: ['Open-Source'],
  title_th: 'Partial Routing ให้โมเดลนำมอบงานย่อย',
  tldr_th: 'งานวิจัยนำเสนอวิธี Partial Routing ลดต้นทุน',
  key_facts: [],
  summary_bullets: [],
  source_urls: [
    { title: 'ArXiv cs.AI', url: 'https://arxiv.org/abs/2611.33470', is_official: true },
    { title: 'GitHub Repo', url: 'https://github.com/example/partial', is_official: true },
  ],
  importance_score: 7,
  cluster_slug: 'partial-routing',
  published_at: '2026-11-26T08:00:00Z',
};
const arxivTrust = utils.getNewsTrustInfo(arxivUrlItem);
assert.equal(arxivTrust.tier, 'preprint');
assert.ok(arxivTrust.shortLabel.includes('พรีปรินต์'));
assert.ok(arxivTrust.shortLabel.includes('Peer Review'));
assert.ok(!arxivTrust.shortLabel.includes('ยืนยันทางการ'));

const anonPressItem = {
  ...arxivUrlItem,
  category: 'policy_rules',
  title_th: 'รายงานระบุ Nvidia สั่งผู้ผลิตหยุดส่งเซิร์ฟเวอร์',
  tldr_th: 'TechCrunch และ Blognone อ้างรายงานของ Financial Times ที่อิงแหล่งข่าวนิรนาม 3 ราย',
  source_urls: [
    { title: 'TechCrunch', url: 'https://techcrunch.com/nv', is_official: false },
    { title: 'Blognone', url: 'https://blognone.com/nv', is_official: false },
  ],
};
assert.equal(utils.getNewsTrustInfo(anonPressItem).tier, 'press_unconfirmed');

// 5. Multi-word AND search + legacy cleanup + clean Thai truncation
const tokens = utils.normalizeSearchTokens('  Nvidia   ไทย  ');
assert.deepEqual(tokens, ['nvidia', 'ไทย']);
assert.equal(
  utils.matchesSearchTokens(
    { ...anonPressItem, title_th: 'รายงานระบุ Nvidia สั่งหยุดส่งไปไทยและมาเลเซีย' },
    tokens
  ),
  true
);
const cleanedBody = utils.cleanLegacySectionBody(
  'รายงานนี้เป็นเรื่องห่วงโซ่อุปทานและการปฏิบัติตามกฎส่งออก ไม่ใช่การเปิดตัวผลิตภัณฑ์ โดยครอบคลุมผู้ผลิตเซิร์ฟเวอร์หลักอย่าง Dell และ Supermicro ในเอเชียตะวันออกเฉียงใต้'
);
assert.ok(!cleanedBody.includes('ไม่ใช่การเปิดตัวผลิตภัณฑ์'));
const truncated = utils.truncateThaiAtWordBoundary(
  'OpenAI เผยแพร่โพสต์เสนอจุดเริ่มต้นสำหรับมาตรฐานความปลอดภัย AI ร่วมกัน เพื่อให้มนุษย์ยังคงควบคุมระบบที่ทรงพลังขึ้น แหล่งข่าวยังไม่ระบุรายละเอียดเพิ่มเติม',
  115
);
assert.ok(truncated.endsWith('…'));
assert.ok(!truncated.endsWith('แหล่งข่าว…'), `Should trim dangling ending: ${truncated}`);

// QA-R3-MIN-02: Should strip stranded next-clause English subject before Thai reporting verb
const strandedSubjectTruncated = utils.truncateThaiAtWordBoundary(
  'Google ประกาศการควบคุมใหม่สำหรับ Search Services History ที่ให้ผู้ใช้ปฏิเสธการใช้ข้อมูลฝึกโมเดล AI แต่ยังเก็บประวัติการค้นหาในบัญชี TechCrunch รายงานว่าผู้ใช้ยังต้องตั้งค่าแยกต่างหาก',
  148
);
assert.ok(strandedSubjectTruncated.endsWith('…'));
assert.ok(
  !strandedSubjectTruncated.includes('TechCrunch'),
  `Should not strand next-clause subject TechCrunch: ${strandedSubjectTruncated}`
);

// 6. Component regression checks for Qa_test01.md (15/15) + Qa_test03_final.md (Round 3)
const appSrc = readSrc('App.tsx');
const cssSrc = readSrc('index.css');
const filterSrc = readSrc('components/FilterBar.tsx');
const selectSrc = readSrc('components/EditorialSelect.tsx');
const headerSrc = readSrc('components/Header.tsx');
const cardSrc = readSrc('components/NewsCard.tsx');
const tabSrc = readSrc('components/TabNavigation.tsx');
const modalSrc = readSrc('components/ReaderModal.tsx');

assert.ok(appSrc.includes('getItemPublishedWeekId'), 'App must group weekly by published_at ICT');
assert.ok(appSrc.includes('getItemPublishedCycle'), 'App must group cycle by published_at ICT');
assert.ok(appSrc.includes('isWaitingForArchiveData'), 'App must suppress 0-flash while archive hydrates');
assert.ok(appSrc.includes('missingNewsNotice'), 'App must notify on nonexistent ?news= slug');
assert.ok(appSrc.includes('FooterInfoModal'), 'App must include editorial transparency modal in footer');
assert.ok(appSrc.includes('วันนี้ยังไม่มีข่าวลือ'), 'Missing honest empty Rumor Radar state');

// QA-R3-MAJ-01: Atomic 1-frame theme switch (no desynced CSS variable transitions)
assert.ok(appSrc.includes('useLayoutEffect'), 'App must apply theme in useLayoutEffect before paint');
assert.ok(appSrc.includes("classList.add('theme-switching')"), 'App must suppress transitions atomically during theme toggle');
assert.ok(cssSrc.includes('html.theme-switching'), 'index.css must define html.theme-switching transition reset');
assert.ok(!cssSrc.includes('transition: background-color 180ms ease'), 'body must not lag behind instant surface theme swaps');
assert.ok(!cardSrc.includes('transition-all'), 'NewsCard must not transition background-color via transition-all');

assert.ok(!filterSrc.includes('<select'), 'FilterBar should use EditorialSelect instead of buggy native <select>');
assert.ok(filterSrc.includes('EditorialSelect'), 'FilterBar must render EditorialSelect');
assert.ok(filterSrc.includes('type="text"'), 'Search input must be type="text" to avoid double X icon');
assert.ok(filterSrc.includes('ตัวกรอง'), 'Mobile filter drawer button required');
assert.ok(filterSrc.includes('ทั้งคลัง') && filterSrc.includes('ฉบับนี้'), 'Inline search scope toggle required');
assert.ok(filterSrc.includes('border-dashed border-rule-strong'), 'Disabled company chips need accessible contrast');
// QA-R3-MIN-02 (1): Partial boundary week/day must show loading label during archive hydration
assert.ok(filterSrc.includes('isPartialBoundary') && filterSrc.includes('กำลังโหลด...'), 'FilterBar must hide partial boundary count while archiveHydrating');
assert.ok(selectSrc.includes('aria-haspopup="listbox"'), 'EditorialSelect must be accessible listbox');
// QA-R4-MIN-03: Mobile trigger renders compactLabel without cutting off date range on 360px
assert.ok(selectSrc.includes('mobileDisplayLabel') && selectSrc.includes('sm:hidden'), 'EditorialSelect must support compactLabel on narrow mobile');
assert.ok(filterSrc.includes('week.compactLabel'), 'FilterBar must pass compactLabel for week dropdown');

assert.ok(headerSrc.includes('ฉบับย้อนหลัง'), 'Header must distinguish archived editions from live edition');
// QA-R3-MIN-01: Narrow 360px mobile header must never clip AINEWS logo
assert.ok(headerSrc.includes('whitespace-nowrap shrink-0'), 'Header AINEWS wordmark must stay shrink-0 whitespace-nowrap');
assert.ok(headerSrc.includes('min-[375px]:inline'), 'Header must compact bookmark text below 375px to give AINEWS breathing room');

assert.ok(tabSrc.includes('ResizeObserver'), 'TabNavigation must observe resize for tablet/narrow desktop scroll arrows');
assert.ok(tabSrc.includes('เลื่อนดูหมวดหมู่ถัดไป'), 'TabNavigation must provide scroll arrow when overflowing');

assert.ok(cardSrc.includes('loading="eager"') && cardSrc.includes('fetchPriority="high"'), 'Featured image eager + high');
assert.ok(cardSrc.includes('href={articleHref}'), 'NewsCard must use semantic <a href> for Middle-click support');
assert.ok(cardSrc.includes('>ทางการ<'), 'Mobile shield badge must show readable text label');
// QA-R3-MIN-02 (2b): Hero Card displays complete curated TL;DR without line-clamp-3 chopping
assert.ok(cardSrc.includes('teaserText.length <= 420'), 'Hero Card should display complete TL;DR standfirst');
assert.ok(!cardSrc.includes("normal: 'line-clamp-3'"), 'Hero Card should not line-clamp-3 chop standfirst');
// QA-R4-MIN-02: Company label uses subtle pill tag instead of floating dot separator on 360px wrap
assert.ok(cardSrc.includes('bg-subtle/85 text-ink-secondary'), 'NewsCard should render company label as pill tag without floating middle dot');

assert.ok(modalSrc.includes('getItemPublishedWeekId(item)'), 'ReaderModal must display ICT publication week');
assert.ok(modalSrc.includes('sm:flex-wrap sm:items-center sm:justify-between'), 'ReaderModal toolbar must wrap safely');
// QA-R3-MIN-02 (2a): Rumor Radar modal distinguishes original article vs community discussion thread
assert.ok(modalSrc.includes('บทความต้นทาง') && modalSrc.includes('กระทู้คอมมูนิตี้'), 'ReaderModal must distinguish original article from community thread for rumors');
// QA-R6-MIN-01: Research modal renders plain-Thai 1-sentence callout & contextual jargon glossary
assert.ok(modalSrc.includes('เข้าใจง่ายใน 1 ประโยค'), 'ReaderModal must render dedicated plain-Thai takeaway callout');
assert.ok(modalSrc.includes('ศัพท์เทคนิคในบทความนี้'), 'ReaderModal must render contextual plain-Thai glossary for research articles');

const tesseraTerms = glossary
  .extractResearchGlossaryTerms({
    title_th: 'TesseraKV ลดภาระหน่วยความจำด้วย KV Paging และ co-retrieval',
    tldr_th: 'งานวิจัยวิเคราะห์ Attention Logit และ Query ในแต่ละหัว เพื่อลด VRAM',
    key_facts: [],
    summary_bullets: [],
  })
  .map((e) => e.id);
assert.ok(tesseraTerms.includes('kv-paging'), 'Glossary must match KV Paging');
assert.ok(tesseraTerms.includes('co-retrieval'), 'Glossary must match co-retrieval');
assert.ok(tesseraTerms.includes('attention-logit'), 'Glossary must match Attention Logit');
assert.ok(tesseraTerms.includes('query-per-head'), 'Glossary must match Query ในแต่ละหัว');

const js2Terms = glossary
  .extractResearchGlossaryTerms({
    title_th: 'JS² เร่งความเร็ว Speculative Decoding บน CUDA Graph',
    tldr_th: 'ทดสอบความแม่นยำด้วย pAUROC@20 และป้องกัน Indirect Prompt Injection ระหว่าง Forward Pass',
    key_facts: [],
    summary_bullets: [],
  })
  .map((e) => e.id);
assert.ok(js2Terms.includes('speculative-decoding'), 'Glossary must match Speculative Decoding');
assert.ok(js2Terms.includes('cuda-graph'), 'Glossary must match CUDA Graph');
assert.ok(js2Terms.includes('pauroc'), 'Glossary must match pAUROC@20');
assert.ok(js2Terms.includes('indirect-prompt-injection'), 'Glossary must match Indirect Prompt Injection');

// 8. All News Archive view mode (?mode=all) + URL precedence + progressive load-more pagination
assert.equal(utils.parseUrlState('?mode=all', 'daily').viewMode, 'all');
assert.equal(utils.parseUrlState('?date=2026-12-25', 'all').viewMode, 'daily');
assert.equal(utils.parseUrlState('?week=2026-W52', 'all').viewMode, 'weekly');

const prevWindow = globalThis.window;
globalThis.window = { location: { pathname: '/' } };
try {
  const allUrl = utils.buildUrlFromState(
    {
      viewMode: 'all',
      day: '2026-12-20',
      week: '2026-W51',
      cycle: 'weekend',
      sortOrder: 'latest',
      searchScope: 'period',
      tab: 'overview',
      campaignType: 'all',
      company: 'ALL',
      q: '',
      saved: false,
      newsSlug: null,
    },
    '2026-12-26',
    '2026-W52'
  );
  assert.equal(allUrl, '/?mode=all');

  // 9. Campaigns & Token Quota Reset tracker (?tab=campaigns_resets&ctype=...) + ICT time formatting
  const campParsed = utils.parseUrlState('?tab=campaigns_resets&ctype=token_reset', 'daily');
  assert.equal(campParsed.tab, 'campaigns_resets');
  assert.equal(campParsed.campaignType, 'token_reset');
  const campUrl = utils.buildUrlFromState(
    {
      viewMode: 'daily',
      day: '2026-12-26',
      week: '2026-W52',
      cycle: 'all',
      sortOrder: 'latest',
      searchScope: 'all',
      tab: 'campaigns_resets',
      campaignType: 'campaign',
      company: 'ALL',
      q: '',
      saved: false,
      newsSlug: null,
    },
    '2026-12-26',
    '2026-W52'
  );
  assert.equal(campUrl, '/?tab=campaigns_resets&ctype=campaign');
} finally {
  if (prevWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = prevWindow;
  }
}

assert.equal(utils.formatThaiDateTimeCE('2027-01-03T07:59:00Z'), '3 ม.ค. 2027 · 14:59 น. ICT');
assert.equal(utils.formatThaiTimeClockCE('2027-01-03T07:59:00Z'), '3 ม.ค. 2027 · 14:59 น.');
const nowRef = Date.parse('2027-01-02T15:00:00Z');

// Campaign currently running -> active (isArchived=false)
const bothStatusAll = utils.getCampaignLiveStatus(
  {
    event_type: 'both',
    starts_at: '2026-12-21T19:00:00Z',
    ends_at: '2027-01-04T00:00:00Z',
    reset_at: '2026-12-25T07:59:00Z',
    published_at: '2026-12-21T08:00:00Z',
  },
  nowRef,
  'all'
);
assert.equal(bothStatusAll.key, 'active');
assert.equal(bothStatusAll.isArchived, false);
assert.equal(bothStatusAll.resetSubStatus.isUpcoming, false);

// Same 'both' row viewed under token_reset filter -> reset already happened -> reset_done (isArchived=true)
const bothStatusReset = utils.getCampaignLiveStatus(
  {
    event_type: 'both',
    starts_at: '2026-12-21T19:00:00Z',
    ends_at: '2027-01-04T00:00:00Z',
    reset_at: '2026-12-25T07:59:00Z',
    published_at: '2026-12-21T08:00:00Z',
  },
  nowRef,
  'token_reset'
);
assert.equal(bothStatusReset.key, 'reset_done');
assert.equal(bothStatusReset.isArchived, true);

// Expired campaign -> expired (isArchived=true)
const expCamp = utils.getCampaignLiveStatus(
  {
    event_type: 'campaign',
    starts_at: null,
    ends_at: '2026-12-30T00:00:00Z',
    reset_at: null,
    published_at: '2026-12-20T00:00:00Z',
  },
  nowRef
);
assert.equal(expCamp.key, 'expired');
assert.equal(expCamp.isArchived, true);

// Past token_reset -> reset_done (isArchived=true, strictly separated out!)
const pastReset = utils.getCampaignLiveStatus(
  {
    event_type: 'token_reset',
    starts_at: null,
    ends_at: null,
    reset_at: '2027-01-01T00:00:00Z',
    published_at: '2027-01-01T00:00:00Z',
  },
  nowRef
);
assert.equal(pastReset.key, 'reset_done');
assert.equal(pastReset.isArchived, true);

// Future scheduled token_reset -> upcoming_reset (isArchived=false)
const futureReset = utils.getCampaignLiveStatus(
  {
    event_type: 'token_reset',
    starts_at: null,
    ends_at: null,
    reset_at: '2027-01-03T00:00:00Z',
    published_at: '2027-01-02T12:00:00Z',
  },
  nowRef
);
assert.equal(futureReset.key, 'upcoming_reset');
assert.equal(futureReset.isArchived, false);

// 10. Audit remediation invariants:
// 10a. TechCrunch article mentioning "บน ArXiv" must NOT be stamped as ArXiv preprint
const techCrunchMentioningArxiv = {
  ...arxivUrlItem,
  title_th: 'TechCrunch รายงานงานวิจัยใหม่บน ArXiv',
  tldr_th: 'รายงานเผยแพร่งานวิจัยบน ArXiv และพูดถึงผลทดสอบ',
  source_urls: [
    { title: 'TechCrunch', url: 'https://techcrunch.com/2026/12/31/some-paper/', is_official: false },
  ],
};
assert.equal(utils.getNewsTrustInfo(techCrunchMentioningArxiv).tier, 'press');

// 10b. URL routing preserves ?week=2026-W53 and never emits saved=1 on tab=campaigns_resets
const prevWin10 = globalThis.window;
globalThis.window = { location: { pathname: '/' } };
try {
  assert.equal(
    utils.buildUrlFromState(
      {
        viewMode: 'weekly',
        day: '2027-01-02',
        week: '2026-W53',
        cycle: 'all',
        sortOrder: 'latest',
        searchScope: 'all',
        tab: 'overview',
        campaignType: 'all',
        company: 'ALL',
        q: '',
        saved: false,
        newsSlug: null,
      },
      '2027-01-02',
      '2026-W53'
    ),
    '/?mode=weekly&week=2026-W53'
  );
  assert.equal(
    utils.buildUrlFromState(
      {
        viewMode: 'daily',
        day: '2027-01-02',
        week: '2026-W53',
        cycle: 'all',
        sortOrder: 'latest',
        searchScope: 'all',
        tab: 'campaigns_resets',
        campaignType: 'all',
        company: 'ALL',
        q: '',
        saved: true,
        newsSlug: null,
      },
      '2027-01-02',
      '2026-W53'
    ),
    '/?tab=campaigns_resets'
  );
} finally {
  if (prevWin10 === undefined) delete globalThis.window;
  else globalThis.window = prevWin10;
}
assert.equal(utils.parseUrlState('?saved=1&tab=campaigns_resets', 'daily').saved, false);

// 10c. Expanded glossary covers distilled, perplexity, throughput, non-inferiority
const assayerTerms = glossary
  .extractResearchGlossaryTerms({
    title_th: 'Assayer ส่งโมเดล distilled 0.8B',
    tldr_th: 'วัดค่า perplexity และ throughput พร้อมทดสอบ non-inferiority',
    key_facts: [],
    summary_bullets: [],
  })
  .map((e) => e.id);
assert.ok(assayerTerms.includes('distillation'));
assert.ok(assayerTerms.includes('perplexity'));
assert.ok(assayerTerms.includes('throughput'));
assert.ok(assayerTerms.includes('non-inferiority'));

// 10d. Image loading polish & ArXiv paper diagram rendering invariants
const urlSafetySrc = readSrc('lib/urlSafety.ts');
assert.ok(urlSafetySrc.includes('isPaperDiagramImageUrl'), 'urlSafety must export isPaperDiagramImageUrl');
assert.ok(cardSrc.includes('imageLoaded') && cardSrc.includes('object-contain'), 'NewsCard must render skeleton fade-in and object-contain for ArXiv diagrams');
assert.ok(modalSrc.includes('imageLoaded') && modalSrc.includes('object-contain'), 'ReaderModal must render skeleton fade-in and object-contain for ArXiv diagrams');

const typesSrc = readSrc('types/news.ts');
const supabaseSrc = readSrc('lib/supabase.ts');
const campaignsViewSrc = readSrc('components/CampaignsView.tsx');
assert.ok(typesSrc.includes("'daily' | 'weekly' | 'all'"), "ViewMode must include 'all'");
assert.ok(typesSrc.includes("'campaigns_resets'"), "PageTabId must include 'campaigns_resets'");
assert.ok(filterSrc.includes("{ id: 'all', label: 'ทั้งหมด' }"), 'FilterBar must expose All News mode option');
assert.ok(tabSrc.includes('โปรฯ & รีเซ็ต Token'), 'TabNavigation must expose Campaigns & Token Reset tab');
assert.ok(supabaseSrc.includes('fetchTokenCampaigns'), 'supabase.ts must export fetchTokenCampaigns');
assert.ok(campaignsViewSrc.includes('ดูทั้งสอง') && campaignsViewSrc.includes('รีเซ็ต Token') && campaignsViewSrc.includes('แคมเปญ & โปรฯ'), 'CampaignsView must include 3-way filter');
assert.ok(campaignsViewSrc.includes('กำลังมีผล / รอรีเซ็ต') && campaignsViewSrc.includes('รีเซ็ตแล้ว / หมดเวลา'), 'CampaignsView must separate active vs archived items');
assert.ok(campaignsViewSrc.includes('เวลาเริ่ม') && campaignsViewSrc.includes('เวลาสิ้นสุด') && campaignsViewSrc.includes('เวลารีเซ็ต'), 'CampaignsView must display start/end for campaigns and reset time for resets');
assert.ok(appSrc.includes('แสดงข่าวเพิ่มเติม (+30 ข่าว)'), 'App must paginate All News mode with load-more button');

console.log('ALL FRONTEND QA REGRESSION TESTS PASSED (10/10 suites, Qa_test01–Qa_test06 + All Archive + Campaigns Thailand-time/separation + Audit fixes)!');
