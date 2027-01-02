import {
  ALL_COMPANIES,
  BatchType,
  CampaignTypeFilter,
  CompanyTag,
  CycleFilter,
  NewsItem,
  PageTabId,
  SortOrder,
  SourceUrlItem,
  TokenCampaignItem,
  ViewMode,
} from '../types/news';

const THAI_SHORT_MONTHS = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
] as const;

export function parseTimestamp(isoString?: string): number {
  if (!isoString) return 0;
  const ms = Date.parse(isoString);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Extracts canonical YYYY-MM-DD in Asia/Bangkok (UTC+7) using Gregorian year.
 */
export function getThaiDayKey(isoString?: string): string {
  const ms = parseTimestamp(isoString);
  if (!ms) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Bangkok',
      calendar: 'gregory',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(ms));
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback below
  }
  return (isoString ?? '').slice(0, 10);
}

/**
 * Daily edition grouping key: strictly anchored to the item's actual publication date
 * (published_at in Asia/Bangkok) so selecting Day X displays 100% Day X articles.
 */
export function getItemPublishedDay(item: NewsItem): string {
  return getThaiDayKey(item.published_at);
}

/**
 * Computes canonical ISO-8601 week ID ("YYYY-WNN", Mon-Sun) and cycle
 * ('midweek' Mon-Thu vs 'weekend' Fri-Sun) strictly from an Asia/Bangkok YYYY-MM-DD key.
 * Single source of truth across Daily, Weekly, Cycle, and ReaderModal metadata.
 */
export function getIsoWeekAndCycleFromDayKey(dayKey: string): {
  weekId: string;
  cycle: BatchType;
} | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }

  const d = new Date(Date.UTC(year, month - 1, day));
  const isoDow = d.getUTCDay() || 7; // Mon=1 .. Sun=7
  const cycle: BatchType = isoDow <= 4 ? 'midweek' : 'weekend';

  // ISO-8601 week belongs to the year containing its Thursday
  const thu = new Date(d.getTime() + (4 - isoDow) * 86_400_000);
  const isoYear = thu.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const isoWeek = Math.ceil(((thu.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);

  return {
    weekId: `${isoYear}-W${String(isoWeek).padStart(2, '0')}`,
    cycle,
  };
}

export function getItemPublishedWeekId(item: NewsItem): string {
  const dayKey = getItemPublishedDay(item);
  return getIsoWeekAndCycleFromDayKey(dayKey)?.weekId ?? item.week_id;
}

export function getItemPublishedCycle(item: NewsItem): BatchType {
  const dayKey = getItemPublishedDay(item);
  return getIsoWeekAndCycleFromDayKey(dayKey)?.cycle ?? item.batch_type;
}

/**
 * Formats a YYYY-MM-DD key or ISO timestamp into deterministic Thai Common Era (ค.ศ.)
 * e.g. "27 พ.ย. 2026" — guarantees zero Buddhist/Common Era mixing across browsers.
 */
export function formatThaiDateCE(isoOrDayKey?: string): string {
  if (!isoOrDayKey) return '—';
  const dayKey = /^\d{4}-\d{2}-\d{2}$/.test(isoOrDayKey)
    ? isoOrDayKey
    : getThaiDayKey(isoOrDayKey);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) return isoOrDayKey;

  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthLabel = THAI_SHORT_MONTHS[monthIdx];
  if (!monthLabel || !Number.isFinite(year) || !Number.isFinite(day)) {
    return isoOrDayKey;
  }
  return `${day} ${monthLabel} ${year}`;
}

/**
 * Formats an ISO timestamp into deterministic Thailand Time (Asia/Bangkok, ICT UTC+7)
 * with Common Era year, e.g. "3 ม.ค. 2027 · 14:59 น. ICT".
 */
export function formatThaiDateTimeCE(isoString?: string | null): string {
  if (!isoString) return '—';
  const ms = parseTimestamp(isoString);
  if (!ms) return '—';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bangkok',
      calendar: 'gregory',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const y = Number(parts.find((p) => p.type === 'year')?.value);
    const mIdx = Number(parts.find((p) => p.type === 'month')?.value) - 1;
    const d = Number(parts.find((p) => p.type === 'day')?.value);
    const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
    const monthLabel = THAI_SHORT_MONTHS[mIdx];
    if (monthLabel && Number.isFinite(y) && Number.isFinite(d)) {
      return `${d} ${monthLabel} ${y} · ${hh}:${mm} น. ICT`;
    }
  } catch {
    // Fallback below
  }
  return formatThaiDateCE(isoString);
}

/**
 * Formats an ISO timestamp into deterministic Thailand Time (Asia/Bangkok, ICT UTC+7)
 * WITHOUT trailing "ICT" (for use inside boxes already labeled `เวลาไทย (ICT · UTC+7)`).
 */
export function formatThaiTimeClockCE(isoString?: string | null): string {
  if (!isoString) return '—';
  const ms = parseTimestamp(isoString);
  if (!ms) return '—';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bangkok',
      calendar: 'gregory',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const y = Number(parts.find((p) => p.type === 'year')?.value);
    const mIdx = Number(parts.find((p) => p.type === 'month')?.value) - 1;
    const d = Number(parts.find((p) => p.type === 'day')?.value);
    const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
    const monthLabel = THAI_SHORT_MONTHS[mIdx];
    if (monthLabel && Number.isFinite(y) && Number.isFinite(d)) {
      return `${d} ${monthLabel} ${y} · ${hh}:${mm} น.`;
    }
  } catch {
    // Fallback below
  }
  return formatThaiDateCE(isoString);
}

export interface CampaignLiveStatus {
  key: 'active' | 'upcoming' | 'upcoming_reset' | 'reset_done' | 'expired';
  label: string;
  remainingLabel?: string;
  isArchived: boolean;
  campaignSubStatus?: {
    isActive: boolean;
    label: string;
    remainingLabel?: string;
  };
  resetSubStatus?: {
    isUpcoming: boolean;
    label: string;
    remainingLabel?: string;
  };
}

function formatThaiDuration(diffMs: number): string {
  const totalMinutes = Math.max(1, Math.floor(diffMs / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return hours > 0 ? `เหลืออีก ${days} วัน ${hours} ชม.` : `เหลืออีก ${days} วัน`;
  }
  if (hours > 0) {
    return `เหลืออีก ${hours} ชม. ${minutes} นาที`;
  }
  return `เหลืออีก ${minutes} นาที`;
}

/**
 * Computes real-time Thai campaign / reset status relative to current wall-clock time.
 * Strictly separates active/upcoming items (`isArchived: false`) from already-reset
 * or expired items (`isArchived: true`).
 */
export function getCampaignLiveStatus(
  item: Pick<
    TokenCampaignItem,
    'event_type' | 'starts_at' | 'ends_at' | 'reset_at' | 'published_at'
  >,
  nowMs: number = Date.now(),
  filterMode: CampaignTypeFilter = 'all'
): CampaignLiveStatus {
  const startMs = parseTimestamp(item.starts_at ?? undefined);
  const endMs = parseTimestamp(item.ends_at ?? undefined);
  const resetMs = parseTimestamp(item.reset_at ?? undefined);
  const pubMs = parseTimestamp(item.published_at);

  const computeCampaignPart = (): {
    key: 'active' | 'upcoming' | 'expired';
    isActive: boolean;
    label: string;
    remainingLabel?: string;
  } => {
    if (endMs && endMs < nowMs) {
      return { key: 'expired', isActive: false, label: 'หมดเวลาแล้ว' };
    }
    if (startMs && startMs > nowMs) {
      return {
        key: 'upcoming',
        isActive: true,
        label: 'กำลังจะเริ่ม',
        remainingLabel: formatThaiDuration(startMs - nowMs).replace('เหลืออีก', 'เริ่มใน'),
      };
    }
    if (endMs && endMs >= nowMs) {
      return {
        key: 'active',
        isActive: true,
        label: 'กำลังมีผล',
        remainingLabel: formatThaiDuration(endMs - nowMs),
      };
    }
    const ageDays = pubMs ? (nowMs - pubMs) / 86_400_000 : 999;
    if (ageDays <= 14) {
      return { key: 'active', isActive: true, label: 'กำลังมีผล' };
    }
    return { key: 'expired', isActive: false, label: 'หมดเวลาแล้ว' };
  };

  const computeResetPart = (): {
    isUpcoming: boolean;
    label: string;
    remainingLabel?: string;
  } => {
    if (resetMs && resetMs > nowMs) {
      return {
        isUpcoming: true,
        label: 'รอรีเซ็ต',
        remainingLabel: formatThaiDuration(resetMs - nowMs).replace('เหลืออีก', 'ในอีก'),
      };
    }
    return {
      isUpcoming: false,
      label: 'รีเซ็ตแล้ว',
    };
  };

  if (item.event_type === 'token_reset') {
    const r = computeResetPart();
    return {
      key: r.isUpcoming ? 'upcoming_reset' : 'reset_done',
      label: r.label,
      remainingLabel: r.remainingLabel,
      isArchived: !r.isUpcoming,
      resetSubStatus: r,
    };
  }

  if (item.event_type === 'campaign') {
    const c = computeCampaignPart();
    return {
      key: c.key,
      label: c.label,
      remainingLabel: c.remainingLabel,
      isArchived: !c.isActive,
      campaignSubStatus: c,
    };
  }

  // event_type === 'both': track campaign and reset independently
  const c = computeCampaignPart();
  const r = computeResetPart();
  if (filterMode === 'token_reset') {
    return {
      key: r.isUpcoming ? 'upcoming_reset' : 'reset_done',
      label: r.label,
      remainingLabel: r.remainingLabel,
      isArchived: !r.isUpcoming,
      campaignSubStatus: c,
      resetSubStatus: r,
    };
  }

  const anyActive = c.isActive || r.isUpcoming;
  return {
    key: c.isActive ? c.key : r.isUpcoming ? 'upcoming_reset' : 'expired',
    label: c.isActive ? c.label : r.isUpcoming ? r.label : 'หมดเวลาแล้ว',
    remainingLabel: c.isActive ? c.remainingLabel : r.remainingLabel,
    isArchived: !anyActive,
    campaignSubStatus: c,
    resetSubStatus: r,
  };
}

/**
 * Converts ISO week ID ("2026-W48") into reader-friendly Thai range in Common Era:
 * e.g. "สัปดาห์ที่ 48 (23–29 พ.ย. 2026)"
 */
export function formatWeekLabelCE(weekId?: string): string {
  if (!weekId) return '—';
  const match = /^(\d{4})-W(\d{2})$/.exec(weekId.trim());
  if (!match) return weekId;

  const isoYear = Number(match[1]);
  const isoWeek = Number(match[2]);
  if (!Number.isFinite(isoYear) || !Number.isFinite(isoWeek) || isoWeek < 1 || isoWeek > 53) {
    return weekId;
  }

  // ISO week 1 always contains Jan 4; compute Monday of isoWeek in UTC
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7; // Mon=1..Sun=7
  const week1Mon = new Date(jan4.getTime() - (jan4Dow - 1) * 86_400_000);
  const start = new Date(week1Mon.getTime() + (isoWeek - 1) * 7 * 86_400_000);
  const end = new Date(start.getTime() + 6 * 86_400_000);

  const sDay = start.getUTCDate();
  const sMonth = THAI_SHORT_MONTHS[start.getUTCMonth()];
  const sYear = start.getUTCFullYear();

  const eDay = end.getUTCDate();
  const eMonth = THAI_SHORT_MONTHS[end.getUTCMonth()];
  const eYear = end.getUTCFullYear();

  let rangeText: string;
  if (sYear === eYear && sMonth === eMonth) {
    rangeText = `${sDay}–${eDay} ${eMonth} ${eYear}`;
  } else if (sYear === eYear) {
    rangeText = `${sDay} ${sMonth}–${eDay} ${eMonth} ${eYear}`;
  } else {
    rangeText = `${sDay} ${sMonth} ${sYear}–${eDay} ${eMonth} ${eYear}`;
  }

  return `สัปดาห์ที่ ${isoWeek} (${rangeText})`;
}

/**
 * Compact single-line week label for desktop dropdown triggers (e.g. "สัปดาห์ 48 · 23–29 พ.ย. 2026")
 */
export function formatShortWeekLabelCE(weekId?: string): string {
  if (!weekId) return '—';
  const full = formatWeekLabelCE(weekId);
  const match = /^สัปดาห์ที่ (\d+) \((.+)\)$/.exec(full);
  if (!match) return full;
  return `สัปดาห์ ${match[1]} · ${match[2]}`;
}

/**
 * Ultra-compact week label for narrow mobile (<640px) triggers (e.g. "W49 · 30 พ.ย.–6 ธ.ค.")
 * Keeps week number + full date range completely readable on 360px screens.
 */
export function formatCompactWeekLabelCE(weekId?: string): string {
  if (!weekId) return '—';
  const full = formatWeekLabelCE(weekId);
  const match = /^สัปดาห์ที่ (\d+) \((.+)\)$/.exec(full);
  if (!match) return full;
  const rangeNoYear = match[2].replace(/\s+\d{4}/g, '').trim();
  return `W${match[1]} · ${rangeNoYear}`;
}

// ============================================================================
// Trust Level / Source Verification Classifier
// ============================================================================

export type TrustTier =
  | 'official'
  | 'preprint'
  | 'multi_press'
  | 'press'
  | 'press_unconfirmed'
  | 'rumor';

export interface TrustBadgeInfo {
  tier: TrustTier;
  shortLabel: string;
  fullLabel: string;
  tooltip: string;
}

const PRESS_RUMOR_TITLE_RE = /^\s*\[(?:ลือ|ข่าวลือ|rumor|leak)\]/i;
const ANONYMOUS_RUMOR_BODY_RE =
  /(?:แหล่งข่าว(?:นิรนาม|ไม่เปิดเผยชื่อ|วงใน)|ยังไม่(?:มี|ได้รับ)คำยืนยัน(?:อย่างเป็นทางการ|ทางการ)|ข่าวลือ)/u;
const PREPRINT_TEXT_RE =
  /(?:พรีปรินต์|preprint|ยังไม่ผ่าน(?:การ)?รีวิว|ยังไม่ผ่าน\s*peer\s*review|บน\s*arxiv|จาก\s*arxiv|เผยแพร่บน\s*arxiv)/i;

const CODE_HOST_DOMAINS = new Set([
  'github.com',
  'huggingface.co',
  'gitlab.com',
]);

function isCodeRepoSource(src: SourceUrlItem): boolean {
  try {
    const host = new URL(src.url).hostname.toLowerCase().replace(/^www\./, '');
    return CODE_HOST_DOMAINS.has(host);
  } catch {
    return false;
  }
}

export function isPreprintSource(src: SourceUrlItem): boolean {
  const titleLower = (src.title ?? '').toLowerCase();
  if (titleLower.includes('arxiv') || titleLower.includes('preprint')) {
    return true;
  }
  try {
    const host = new URL(src.url).hostname.toLowerCase().replace(/^www\./, '');
    return (
      host === 'arxiv.org' ||
      host.endsWith('.arxiv.org') ||
      host === 'biorxiv.org' ||
      host.endsWith('.biorxiv.org') ||
      host === 'medrxiv.org' ||
      host.endsWith('.medrxiv.org') ||
      host === 'openreview.net' ||
      host.endsWith('.openreview.net')
    );
  } catch {
    return false;
  }
}

export function getNewsTrustInfo(item: NewsItem): TrustBadgeInfo {
  if (item.status === 'rumor') {
    return {
      tier: 'rumor',
      shortLabel: 'Rumor Radar',
      fullLabel: 'ข่าวลือจากคอมมูนิตี้ · ยังไม่ยืนยันทางการ',
      tooltip: 'ประเด็นจากคอมมูนิตี้นักพัฒนา ยังไม่มีประกาศยืนยันอย่างเป็นทางการ',
    };
  }

  const hasLabOfficialAnnouncement = item.source_urls.some(
    (s) => s.is_official && !isPreprintSource(s) && !isCodeRepoSource(s)
  );
  const hasPreprintUrl = item.source_urls.some((s) => isPreprintSource(s));
  const fullTextScan = [
    item.title_th ?? '',
    item.tldr_th ?? '',
    ...(item.summary_bullets ?? []).slice(0, 2),
  ].join(' ');
  const mentionsPreprint = PREPRINT_TEXT_RE.test(fullTextScan);

  // Only classify as ArXiv preprint when source actually links to a preprint repository
  // (or has zero source URLs and explicitly cites ArXiv), never mislabeling TechCrunch/press articles.
  if (!hasLabOfficialAnnouncement && (hasPreprintUrl || (item.source_urls.length === 0 && mentionsPreprint))) {
    return {
      tier: 'preprint',
      shortLabel: 'พรีปรินต์ ArXiv · ยังไม่ผ่าน Peer Review',
      fullLabel: 'พรีปรินต์บน ArXiv · ยังไม่ผ่าน Peer Review',
      tooltip:
        'งานวิจัยพรีปรินต์บน ArXiv เผยแพร่โดยผู้วิจัยโดยตรง ยังไม่ผ่านการตรวจสอบโดยผู้เชี่ยวชาญ (Peer Review)',
    };
  }

  const hasAnyOfficial = item.source_urls.some(
    (s) => s.is_official && !isPreprintSource(s)
  );
  if (hasAnyOfficial) {
    return {
      tier: 'official',
      shortLabel: 'ยืนยันทางการ',
      fullLabel: 'ยืนยันจากแหล่งข่าวทางการ',
      tooltip: 'อ้างอิงโดยตรงจากประกาศทางการของบริษัทหรือหน่วยงานที่เกี่ยวข้อง',
    };
  }

  const bodyScan = [item.tldr_th ?? '', ...(item.summary_bullets ?? []).slice(0, 2)].join(' ');
  const isPressUnconfirmed =
    PRESS_RUMOR_TITLE_RE.test(item.title_th) ||
    ANONYMOUS_RUMOR_BODY_RE.test(bodyScan);

  if (isPressUnconfirmed) {
    return {
      tier: 'press_unconfirmed',
      shortLabel: 'สื่อรายงาน · รอยืนยัน',
      fullLabel: 'รายงานจากสื่อ · ยังไม่ยืนยันทางการ',
      tooltip: 'รายงานจากสื่อเทคโนโลยีโดยอ้างแหล่งข่าว ยังไม่มีคำยืนยันอย่างเป็นทางการจากบริษัท',
    };
  }

  if (item.source_urls.length >= 2) {
    return {
      tier: 'multi_press',
      shortLabel: 'สื่อหลายสำนัก',
      fullLabel: 'รายงานจากสื่อหลายสำนัก',
      tooltip: `รายงานตรงกันจากสื่อเทคโนโลยี ${item.source_urls.length} สำนัก`,
    };
  }

  return {
    tier: 'press',
    shortLabel: 'สื่อเทคโนโลยี',
    fullLabel: 'รายงานจากสื่อเทคโนโลยี',
    tooltip: 'รายงานจากสื่อเทคโนโลยีชั้นนำ',
  };
}

// ============================================================================
// Source Display Helpers (Clean Names & Human-Readable Counts)
// ============================================================================

export function cleanSourceDisplayName(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  if (!trimmed) return '';
  // Strip verbose parenthetical pipeline tags like "(Community Buzz)" or "(Flair: Rumor/Leak)"
  const stripped = trimmed
    .replace(/\s*\((?:Community Buzz|Flair:[^)]*|AI\s*\/\s*ML|Unofficial Mirror)\)\s*/gi, '')
    .trim();
  return stripped || trimmed;
}

export function formatSourceSummary(sourceUrls: SourceUrlItem[]): {
  primaryName: string;
  primaryFullTitle: string;
  countLabel: string | null;
} | null {
  if (!sourceUrls || sourceUrls.length === 0) return null;
  const primary = sourceUrls.find((s) => s.is_official) ?? sourceUrls[0];
  const primaryName = cleanSourceDisplayName(primary.title);
  const countLabel =
    sourceUrls.length > 1 ? `${sourceUrls.length} แหล่งข่าว` : null;
  return {
    primaryName,
    primaryFullTitle: primary.title,
    countLabel,
  };
}

// ============================================================================
// Multi-Word AND Search Normalization & Matching
// ============================================================================

export function normalizeSearchTokens(rawQuery: string): string[] {
  const normalized = rawQuery.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return [];
  return normalized.split(' ').filter(Boolean);
}

export function matchesSearchTokens(item: NewsItem, tokens: string[]): boolean {
  if (tokens.length === 0) return true;

  const haystack = [
    item.title_th,
    item.tldr_th ?? '',
    ...(item.key_facts ?? []).flatMap((kf) => [kf.label, kf.value]),
    ...(item.summary_bullets ?? []),
    ...(item.company_tags ?? []),
    ...(item.source_urls ?? []).map((s) => s.title),
    item.cluster_slug ?? '',
  ]
    .join(' ')
    .toLowerCase();

  return tokens.every((token) => haystack.includes(token));
}

// ============================================================================
// Boilerplate Section Filter & Legacy Heading Normalizer (pre-v2.3 DB rows)
// ============================================================================

const EMPTY_TEMPLATE_FILLER_RE =
  /(?:เรื่องนี้|ข่าวนี้|กรณีนี้|ประเด็นนี้|รายงานนี้)?[^。\n]{0,60}(?:ไม่ใช่การเปิดตัว(?:สินค้า|ผลิตภัณฑ์|โมเดล)|ไม่มีการเปิดตัวสินค้า|ไม่เกี่ยวข้องกับการใช้งานผลิตภัณฑ์)[^。\n]{0,160}(?:ไม่มีช่องทางเข้าถึง|ไม่มีไลเซนส์|ไม่ระบุช่องทาง|ไม่มีเงื่อนไขการใช้งาน|ไม่มีรายละเอียดสเปก|ไม่มีสเปกทางเทคนิค)/u;

const LEADING_NA_CLAUSE_RE =
  /^(?:(?:เนื่องจาก|แม้ว่า)?(?:เรื่องนี้|ข่าวนี้|กรณีนี้|ประเด็นนี้|รายงานนี้)[^。\n]{0,140}?(?:ไม่ใช่การเปิดตัว(?:สินค้า|ผลิตภัณฑ์|โมเดล)|ไม่มีสเปกทางเทคนิคโดยตรง)[^。\n]{0,90}?(?:แต่|อย่างไรก็ตาม|จึง|ทว่า|โดย))(?:\s*)/u;

const INLINE_NOT_PRODUCT_DISCLAIMER_RE =
  /\s*(?:โดย)?ไม่ใช่การเปิดตัว(?:สินค้า|ผลิตภัณฑ์|โมเดล)(?:ใหม่)?(?:\s*(?:จึง|เลย)?ไม่(?:มี|ระบุ)(?:สเปก|ข้อมูลสเปก|รายละเอียดสเปก|ช่องทางเข้าถึง|ไลเซนส์|เงื่อนไขการใช้งาน)[^。\n]{0,60})?/gu;

export function isEmptyTemplateFillerBody(sectionBody: string): boolean {
  const trimmed = sectionBody.trim();
  if (trimmed.length > 340) return false;
  return EMPTY_TEMPLATE_FILLER_RE.test(trimmed);
}

export function cleanLegacySectionBody(sectionBody: string): string {
  const trimmed = sectionBody.trim();
  let cleaned = trimmed.replace(LEADING_NA_CLAUSE_RE, '').trim();
  cleaned = cleaned
    .replace(INLINE_NOT_PRODUCT_DISCLAIMER_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Only apply if substantial content remains after removing the robotic disclaimer
  return cleaned.length >= 60 ? cleaned : trimmed;
}

const LEGACY_HEADING_BY_CATEGORY: Record<string, Record<string, string>> = {
  policy_rules: {
    'ที่มาและบริบท': 'ที่มาและบริบทนโยบาย',
    'เจาะลึกสเปกและกลไกเทคนิค': 'สาระสำคัญและขอบเขตการบังคับใช้',
    'ตัวเลขและผลเปรียบเทียบ': 'ไทม์ไลน์ กลุ่มเป้าหมาย และตัวเลขสำคัญ',
    'การเข้าถึงและเงื่อนไขการใช้งาน': 'ท่าทีผู้เกี่ยวข้องและช่องทางปฏิบัติตาม',
    'ผลกระทบและข้อสังเกตที่ควรรู้': 'ผลกระทบต่ออุตสาหกรรมและข้อสังเกตที่ควรรู้',
  },
  partnerships_deals: {
    'ที่มาและบริบท': 'ที่มาและบริบทดีล',
    'เจาะลึกสเปกและกลไกเทคนิค': 'รายละเอียดข้อตกลงและขอบเขต',
    'ตัวเลขและผลเปรียบเทียบ': 'มูลค่า ตัวเลข และไทม์ไลน์',
    'การเข้าถึงและเงื่อนไขการใช้งาน': 'โครงสร้างการดำเนินงานและคู่สัญญา',
    'ผลกระทบและข้อสังเกตที่ควรรู้': 'ผลกระทบต่อตลาดและข้อสังเกตที่ควรรู้',
  },
  benchmarks_testing: {
    'ที่มาและบริบท': 'ที่มาและโจทย์วิจัย',
    'เจาะลึกสเปกและกลไกเทคนิค': 'ระเบียบวิธีและกลไกหลัก',
    'ตัวเลขและผลเปรียบเทียบ': 'ผลทดสอบและตัวเลขเปรียบเทียบ',
    'การเข้าถึงและเงื่อนไขการใช้งาน': 'การเปิดเผยโค้ดและข้อจำกัดการทดลอง',
  },
};

export function localizeSectionHeading(
  sectionTitle: string | null,
  category: NewsItem['category']
): string | null {
  if (!sectionTitle || !category) return sectionTitle;
  const mapping = LEGACY_HEADING_BY_CATEGORY[category];
  if (!mapping) return sectionTitle;
  return mapping[sectionTitle] ?? sectionTitle;
}

// ============================================================================
// Thai Word/Clause-Boundary Teaser Truncation (prevents mid-word & dangling endings)
// ============================================================================

const DANGLING_THAI_END_RE =
  /(?:\s*(?:จาก|ของ|ที่|และ|หรือ|แต่|ใน|กับ|ว่า|เพื่อ|โดย|เป็น|ซึ่ง|อัน|จน|ให้|ต่อ|ด้าน|เรื่อง|รวมถึง|สำหรับ|ผ่าน|บน|ตาม|อย่าง|เช่น|ตั้งแต่|แหล่งข่าว|รายงาน|ระบุ|พบว่า|กล่าวว่า))+$/u;

const NEXT_CLAUSE_VERB_START_RE =
  /^(?:รายงาน|ระบุ|เผย|เปิดเผย|กล่าว|ชี้|อ้าง|เสริม|คาด|พบว่า|เตือน|ตั้งข้อสังเกต|อธิบาย|ยืนยัน|ปฏิเสธ|เตรียม|ประกาศ|วางแผน|กำลัง|ได้|จะ|อาจ|ยัง)/u;

const TRAILING_STRANDED_SUBJECT_RE =
  /\s+(?:The\s+Verge|Financial\s+Times|Ars\s+Technica|MIT\s+Technology\s+Review|Hacker\s+News|[A-Z][A-Za-z0-9.&-]{1,24})$/;

export function truncateThaiAtWordBoundary(
  text: string,
  maxChars: number
): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length <= maxChars) return trimmed;

  // Prefer snapping to a clean Thai sentence/clause space if one exists in the last ~38% of budget
  const minClauseLen = Math.floor(maxChars * 0.62);
  const slice = trimmed.slice(0, maxChars);
  const lastSpaceIdx = slice.lastIndexOf(' ');
  if (lastSpaceIdx >= minClauseLen) {
    let rawCandidate = slice.slice(0, lastSpaceIdx).trimEnd();
    const remainder = trimmed.slice(lastSpaceIdx).trimStart();

    // If the token right before the space is an English/media subject introducing the next Thai clause
    // (e.g. "...ในบัญชี TechCrunch รายงานว่า..."), step back before that subject cleanly.
    if (
      NEXT_CLAUSE_VERB_START_RE.test(remainder) &&
      TRAILING_STRANDED_SUBJECT_RE.test(rawCandidate)
    ) {
      const steppedBack = rawCandidate
        .replace(TRAILING_STRANDED_SUBJECT_RE, '')
        .trimEnd();
      if (steppedBack.length >= Math.floor(maxChars * 0.45)) {
        rawCandidate = steppedBack;
      }
    }

    const candidate = rawCandidate
      .replace(/[.,;:—–-]+$/, '')
      .replace(DANGLING_THAI_END_RE, '')
      .trimEnd();
    if (candidate.length >= Math.floor(maxChars * 0.45)) {
      return `${candidate}…`;
    }
  }

  try {
    const IntlWithSegmenter = Intl as typeof Intl & {
      Segmenter?: new (
        locale: string,
        opts: { granularity: 'word' }
      ) => { segment: (s: string) => Iterable<{ segment: string; index: number }> };
    };
    if (IntlWithSegmenter.Segmenter) {
      const seg = new IntlWithSegmenter.Segmenter('th', { granularity: 'word' });
      let acc = '';
      for (const part of seg.segment(trimmed)) {
        if (acc.length + part.segment.length > maxChars) {
          break;
        }
        acc += part.segment;
      }
      const cleanAcc = acc
        .trimEnd()
        .replace(/[.,;:—–-]+$/, '')
        .replace(DANGLING_THAI_END_RE, '')
        .trimEnd();
      if (cleanAcc.length >= Math.floor(maxChars * 0.5)) {
        return `${cleanAcc}…`;
      }
    }
  } catch {
    // Fallback below
  }

  return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

// ============================================================================
// URL Query Routing Helpers (History / Back / Refresh / Shareable Article)
// Priority contract: URL Query > localStorage > Default
// ============================================================================

export type SearchScope = 'all' | 'period';

const VALID_TABS = new Set<PageTabId>([
  'overview',
  'models_updates',
  'benchmarks_testing',
  'partnerships_deals',
  'policy_rules',
  'rumor_radar',
  'campaigns_resets',
]);

const VALID_COMPANIES = new Set<CompanyTag | 'ALL'>(['ALL', ...ALL_COMPANIES]);

export interface UrlViewState {
  viewMode: ViewMode;
  day: string;
  week: string;
  cycle: CycleFilter;
  sortOrder: SortOrder;
  searchScope: SearchScope;
  tab: PageTabId;
  campaignType: CampaignTypeFilter;
  company: CompanyTag | 'ALL';
  q: string;
  saved: boolean;
  newsSlug: string | null;
}

export function parseUrlState(search: string, defaultViewMode: ViewMode): UrlViewState {
  const params = new URLSearchParams(search);

  const rawDay = params.get('date') ?? '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : '';

  const rawWeek = params.get('week') ?? '';
  const week = /^\d{4}-W\d{2}$/.test(rawWeek) ? rawWeek : '';

  const rawCycle = params.get('cycle');
  const cycle: CycleFilter =
    rawCycle === 'midweek' || rawCycle === 'weekend' ? rawCycle : 'all';

  // Strict precedence: explicit URL params (?mode=, ?date=, ?week=, ?cycle=) override localStorage
  const rawMode = params.get('mode');
  let viewMode: ViewMode;
  if (rawMode === 'daily' || rawMode === 'weekly' || rawMode === 'all') {
    viewMode = rawMode;
  } else if (day) {
    viewMode = 'daily';
  } else if (week || cycle !== 'all') {
    viewMode = 'weekly';
  } else {
    viewMode = defaultViewMode;
  }

  const rawSort = params.get('sort');
  const sortOrder: SortOrder =
    rawSort === 'importance' ? 'importance' : 'latest';

  const rawScope = params.get('scope');
  const searchScope: SearchScope = rawScope === 'period' ? 'period' : 'all';

  const rawTab = params.get('tab') as PageTabId | null;
  const tab: PageTabId = rawTab && VALID_TABS.has(rawTab) ? rawTab : 'overview';

  const rawCtype = params.get('ctype');
  const campaignType: CampaignTypeFilter =
    rawCtype === 'token_reset' || rawCtype === 'campaign' ? rawCtype : 'all';

  const rawCompany = params.get('company') as CompanyTag | 'ALL' | null;
  const company: CompanyTag | 'ALL' =
    rawCompany && VALID_COMPANIES.has(rawCompany) ? rawCompany : 'ALL';

  const q = params.get('q') ?? '';
  const saved = tab === 'campaigns_resets' ? false : params.get('saved') === '1';

  const rawNews = (params.get('news') ?? '').trim();
  const newsSlug = /^[a-z0-9-]+$/i.test(rawNews) ? rawNews : null;

  return {
    viewMode,
    day,
    week,
    cycle,
    sortOrder,
    searchScope,
    tab,
    campaignType,
    company,
    q,
    saved,
    newsSlug,
  };
}

export function buildUrlFromState(
  state: UrlViewState,
  latestDay: string,
  _latestWeek: string
): string {
  const params = new URLSearchParams();

  if (state.saved && state.tab !== 'campaigns_resets') {
    params.set('saved', '1');
  } else if (state.tab !== 'campaigns_resets') {
    if (state.viewMode === 'all') {
      params.set('mode', 'all');
    } else if (state.viewMode === 'weekly') {
      params.set('mode', 'weekly');
      if (state.week) {
        params.set('week', state.week);
      }
      if (state.cycle !== 'all') {
        params.set('cycle', state.cycle);
      }
    } else if (state.day && state.day !== latestDay) {
      params.set('date', state.day);
    }
  }

  if (state.tab !== 'overview') {
    params.set('tab', state.tab);
  }
  if (state.tab === 'campaigns_resets' && state.campaignType !== 'all') {
    params.set('ctype', state.campaignType);
  }
  if (state.company !== 'ALL' && state.tab !== 'campaigns_resets') {
    params.set('company', state.company);
  }
  if (state.sortOrder !== 'latest') {
    params.set('sort', state.sortOrder);
  }
  if (state.q.trim().length > 0) {
    params.set('q', state.q.trim());
    if (state.searchScope !== 'all') {
      params.set('scope', state.searchScope);
    }
  }
  if (state.newsSlug) {
    params.set('news', state.newsSlug);
  }

  const qs = params.toString();
  const basePath = window.location.pathname || '/';
  return qs ? `${basePath}?${qs}` : basePath;
}

export function buildArticleHref(slug: string): string {
  return `?news=${encodeURIComponent(slug)}`;
}

export function buildShareableArticleUrl(slug: string): string {
  try {
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('news', slug);
    return url.toString();
  } catch {
    return `?news=${encodeURIComponent(slug)}`;
  }
}
