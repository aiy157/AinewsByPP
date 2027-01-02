import React, { useEffect, useState } from 'react';
import {
  X,
  ShieldCheck,
  AlertTriangle,
  ExternalLink,
  Copy,
  Check,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  FileText,
  Link2,
  Newspaper,
  BookOpen,
  Lightbulb,
  ChevronDown,
} from 'lucide-react';
import {
  NewsItem,
  VERIFIED_CATEGORIES,
  VerifiedCategory,
} from '../types/news';
import { getSafeExternalUrl, getSafeImageUrl, isPaperDiagramImageUrl } from '../lib/urlSafety';
import {
  buildShareableArticleUrl,
  cleanLegacySectionBody,
  formatThaiDateCE,
  formatWeekLabelCE,
  getItemPublishedWeekId,
  getNewsTrustInfo,
  isEmptyTemplateFillerBody,
  isPreprintSource,
  localizeSectionHeading,
} from '../lib/editorialUtils';
import { extractResearchGlossaryTerms } from '../lib/researchGlossary';
import { RichThaiText, stripRumorPrefix } from './RichThaiText';
import { FontScale } from './NewsCard';

interface ReaderModalProps {
  item: NewsItem | null;
  onClose: () => void;
  isBookmarked: boolean;
  onToggleBookmark: (id: string) => void;
  fontScale: FontScale;
  onChangeFontScale: (scale: FontScale) => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
}

const CATEGORY_LABELS: Record<VerifiedCategory, string> = {
  models_updates: 'เปิดตัวโมเดล & อัปเดตระบบ',
  benchmarks_testing: 'ผลทดสอบ & งานวิจัยเด่น',
  partnerships_deals: 'ดีลธุรกิจ & การลงทุน',
  policy_rules: 'กฎหมาย & นโยบาย AI',
};

function splitSectionTitleAndBody(rawBullet: string): {
  sectionTitle: string | null;
  sectionBody: string;
} {
  const colonIdx = rawBullet.indexOf(':');
  if (colonIdx > 2 && colonIdx <= 46) {
    const before = rawBullet.slice(0, colonIdx);
    const after = rawBullet.slice(colonIdx + 1);
    const isUrlColon =
      after.startsWith('//') || /^https?$/i.test(before.trim());
    const isTimeColon = /\d$/.test(before) && /^\d/.test(after);
    if (!isUrlColon && !isTimeColon) {
      return {
        sectionTitle: before.trim(),
        sectionBody: after.trim(),
      };
    }
  }
  return {
    sectionTitle: null,
    sectionBody: rawBullet,
  };
}

const COMMUNITY_DISCUSSION_HOSTS = new Set([
  'news.ycombinator.com',
  'lobste.rs',
  'reddit.com',
  'old.reddit.com',
]);

/**
 * Splits long single-block Thai paragraphs (>360 chars) into 2 airy balanced
 * paragraphs at the space closest to the midpoint so ReaderModal never reads
 * like a solid 5–6 line wall of text.
 */
function splitLongThaiParagraph(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= 360) return [trimmed];
  const mid = Math.floor(trimmed.length / 2);
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 110; i < trimmed.length - 110; i += 1) {
    if (trimmed[i] !== ' ') continue;
    const prev = trimmed[i - 1];
    const next = trimmed[i + 1];
    // Avoid splitting right after a colon or short bullet connector
    if (prev === ':' || next === '(') continue;
    const dist = Math.abs(i - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  if (bestIdx === -1) return [trimmed];
  const first = trimmed.slice(0, bestIdx).trim();
  const second = trimmed.slice(bestIdx + 1).trim();
  if (first.length < 90 || second.length < 90) return [trimmed];
  return [first, second];
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function isCommunityDiscussionUrl(url: string): boolean {
  const host = getHostname(url).toLowerCase();
  return COMMUNITY_DISCUSSION_HOSTS.has(host) || host.endsWith('.reddit.com');
}

async function copyTextToClipboard(payload: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(payload);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export const ReaderModal: React.FC<ReaderModalProps> = ({
  item,
  onClose,
  isBookmarked,
  onToggleBookmark,
  fontScale,
  onChangeFontScale,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
}) => {
  const [copiedMode, setCopiedMode] = useState<'none' | 'summary' | 'link'>(
    'none'
  );
  const [imageFailed, setImageFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [glossaryExpanded, setGlossaryExpanded] = useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);

  // Reset image error, copy state, glossary toggle & scroll position whenever switching stories
  useEffect(() => {
    setImageFailed(false);
    setImageLoaded(false);
    setCopiedMode('none');
    setGlossaryExpanded(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [item?.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Move focus into dialog on open & restore trigger focus on close
  const isOpen = Boolean(item);
  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      previousFocusRef.current?.focus?.();
    };
  }, [isOpen]);

  // Lock background scroll, trap Tab focus, and bind safe keyboard shortcuts
  useEffect(() => {
    if (!item) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (isEditable) return;

      if (e.key === 'ArrowLeft' && hasPrev && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && hasNext && onNext) {
        e.preventDefault();
        onNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [item, onClose, hasPrev, hasNext, onPrev, onNext]);

  if (!item) return null;

  const isRumor = item.status === 'rumor';
  const trustInfo = getNewsTrustInfo(item);
  const safeImageUrl = getSafeImageUrl(item.image_url, true);
  const isDiagramImage = isPaperDiagramImageUrl(safeImageUrl);
  const hasVisibleImage = Boolean(safeImageUrl && !imageFailed);
  const safeSourceLinks = item.source_urls
    .map((s) => ({ ...s, safeUrl: getSafeExternalUrl(s.url) }))
    .filter((s): s is typeof s & { safeUrl: string } => s.safeUrl !== null);
  const officialLinks = safeSourceLinks.filter((s) => s.is_official);
  const referenceLinks = safeSourceLinks
    .filter((s) => !s.is_official)
    .sort((a, b) => {
      if (!isRumor) return 0;
      return (
        Number(isCommunityDiscussionUrl(a.safeUrl)) -
        Number(isCommunityDiscussionUrl(b.safeUrl))
      );
    });

  const categoryLabel =
    item.category && CATEGORY_LABELS[item.category]
      ? CATEGORY_LABELS[item.category]
      : VERIFIED_CATEGORIES[0].titleTh;

  // Map legacy generic headings by category, clean robotic N/A clauses & hide empty N/A sections
  const parsedSections = item.summary_bullets.map((raw) => {
    const { sectionTitle, sectionBody } = splitSectionTitleAndBody(raw);
    return {
      sectionTitle: localizeSectionHeading(sectionTitle, item.category),
      sectionBody: cleanLegacySectionBody(sectionBody),
      rawBody: sectionBody,
    };
  });
  const nonEmptySections = parsedSections.filter(
    (sec) => !isEmptyTemplateFillerBody(sec.rawBody)
  );
  const allValidSections =
    nonEmptySections.length >= 2 ? nonEmptySections : parsedSections;

  // Extract dedicated 1-sentence plain-Thai summary section (QA-R6-MIN-01) for prominent callout rendering
  const plainSummarySection = allValidSections.find(
    (sec) =>
      sec.sectionTitle === 'เข้าใจง่ายใน 1 ประโยค' ||
      sec.sectionTitle === 'สรุปภาษาคน'
  );
  const sectionsToRender = plainSummarySection
    ? allValidSections.filter((sec) => sec !== plainSummarySection)
    : allValidSections;

  // Contextual plain-Thai glossary for research articles (benchmarks_testing)
  const isResearchArticle = !isRumor && item.category === 'benchmarks_testing';
  const matchedGlossaryTerms = isResearchArticle
    ? extractResearchGlossaryTerms(item, 6)
    : [];
  const visibleGlossaryTerms = glossaryExpanded
    ? matchedGlossaryTerms
    : matchedGlossaryTerms.slice(0, 4);

  const triggerCopyFeedback = (mode: 'summary' | 'link') => {
    setCopiedMode(mode);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedMode('none');
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleCopyLink = async () => {
    const shareUrl = buildShareableArticleUrl(item.cluster_slug);
    const ok = await copyTextToClipboard(shareUrl);
    if (ok) triggerCopyFeedback('link');
  };

  const handleCopySummary = async () => {
    const cleanTitle = stripRumorPrefix(item.title_th);
    const shareUrl = buildShareableArticleUrl(item.cluster_slug);
    const keyFactsText =
      item.key_facts && item.key_facts.length > 0
        ? [
            'สรุปข้อมูลสำคัญ:',
            ...item.key_facts.map((kf) => `- ${kf.label}: ${kf.value}`),
            '',
          ]
        : [];

    const lines = [
      isRumor ? `[Rumor Radar / ยังไม่ยืนยัน] ${cleanTitle}` : cleanTitle,
      '',
      item.tldr_th,
      '',
      ...(plainSummarySection
        ? [`เข้าใจง่ายใน 1 ประโยค: ${plainSummarySection.sectionBody}`, '']
        : []),
      ...keyFactsText,
      ...sectionsToRender.map((sec) =>
        sec.sectionTitle ? `• ${sec.sectionTitle}: ${sec.sectionBody}` : `• ${sec.sectionBody}`
      ),
      '',
      `อ่านบน AINEWS: ${shareUrl}`,
      'แหล่งอ้างอิง:',
      ...safeSourceLinks.map((s) => `- ${s.title}: ${s.safeUrl}`),
    ];

    const ok = await copyTextToClipboard(lines.join('\n'));
    if (ok) triggerCopyFeedback('summary');
  };

  const proseSizeClass =
    fontScale === 'xlarge'
      ? 'text-[19px] leading-[2.05]'
      : fontScale === 'large'
      ? 'text-[17.5px] leading-[1.98]'
      : 'text-[16px] leading-[1.92]';

  const standfirstSizeClass =
    fontScale === 'xlarge'
      ? 'text-[19.5px] leading-[1.85]'
      : fontScale === 'large'
      ? 'text-[18px] leading-[1.82]'
      : 'text-[16.5px] leading-[1.78]';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title_th}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6 bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`animate-modal-reveal relative w-full max-w-[780px] max-h-[92dvh] flex flex-col rounded-xl shadow-2xl border overflow-hidden focus:outline-none ${
          isRumor
            ? 'bg-rumor-surface border-rumor-border'
            : 'bg-surface border-rule'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Minimal Reader Toolbar (Close button pinned top-right on mobile; >=44px touch targets) */}
        <div className="shrink-0 px-3 sm:px-8 py-2 sm:py-3 border-b border-rule flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-3 bg-surface/95 backdrop-blur">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs min-w-0">
              {isRumor ? (
                <span className="inline-flex items-center gap-1.5 font-bold text-rumor">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Rumor Radar · ยังไม่ยืนยันทางการ</span>
                </span>
              ) : (
                <>
                  <span
                    data-trust-tier={trustInfo.tier}
                    title={trustInfo.tooltip}
                    className="inline-flex items-center gap-1.5 font-semibold"
                  >
                    {trustInfo.tier === 'official' ? (
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-verified" />
                    ) : trustInfo.tier === 'preprint' ? (
                      <BookOpen className="w-3.5 h-3.5 shrink-0 text-editorial" />
                    ) : trustInfo.tier === 'press_unconfirmed' ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rumor" />
                    ) : (
                      <Newspaper className="w-3.5 h-3.5 shrink-0 text-ink-muted" />
                    )}
                    <span className="text-editorial">{categoryLabel}</span>
                  </span>
                  {trustInfo.tier === 'preprint' && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-editorial/25 bg-editorial-soft text-editorial text-[10.5px] font-semibold">
                      พรีปรินต์ ArXiv
                    </span>
                  )}
                </>
              )}
            </div>

            {/* Mobile Top-Right Close Button (pinned permanently) */}
            <button
              type="button"
              onClick={onClose}
              aria-label="ปิดหน้าต่าง"
              title="ปิดหน้าต่าง (Esc)"
              className="sm:hidden inline-flex items-center justify-center w-11 h-11 rounded-md text-ink-muted hover:text-ink-primary hover:bg-subtle transition-colors shrink-0 -mr-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-1.5 shrink-0">
            {/* Font Scale */}
            <div
              className="inline-flex items-center min-h-[44px] sm:min-h-0 sm:h-7 rounded border border-rule bg-canvas p-0 sm:p-0.5 overflow-hidden"
              role="group"
              aria-label="ปรับขนาดตัวอักษร"
            >
              {(['normal', 'large', 'xlarge'] as FontScale[]).map((scale, idx) => {
                const label = idx === 0 ? 'ก' : idx === 1 ? 'ก+' : 'ก++';
                return (
                  <button
                    key={scale}
                    type="button"
                    aria-pressed={fontScale === scale}
                    onClick={() => onChangeFontScale(scale)}
                    className={`h-11 sm:h-6 min-w-[36px] sm:min-w-0 px-2 sm:rounded text-[11px] font-semibold transition-colors ${
                      fontScale === scale
                        ? 'bg-ink-primary text-canvas'
                        : 'text-ink-muted hover:text-ink-primary'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              {/* Share Direct Link */}
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                aria-label={
                  copiedMode === 'link'
                    ? 'คัดลอกลิงก์บทความแล้ว'
                    : 'คัดลอกลิงก์บทความ'
                }
                title={
                  copiedMode === 'link'
                    ? 'คัดลอกลิงก์บทความแล้ว'
                    : 'คัดลอกลิงก์บทความเพื่อแชร์'
                }
                className="inline-flex items-center justify-center gap-1.5 min-w-[44px] h-11 sm:min-w-0 sm:h-7 px-2.5 rounded text-xs font-medium border border-rule bg-canvas hover:border-rule-strong text-ink-secondary hover:text-ink-primary transition-colors"
              >
                {copiedMode === 'link' ? (
                  <>
                    <Check className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-verified" />
                    <span className="hidden sm:inline">คัดลอกลิงก์แล้ว</span>
                  </>
                ) : (
                  <>
                    <Link2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">แชร์ลิงก์</span>
                  </>
                )}
              </button>

              {/* Copy Summary */}
              <button
                type="button"
                onClick={() => void handleCopySummary()}
                aria-label={
                  copiedMode === 'summary'
                    ? 'คัดลอกบทสรุปแล้ว'
                    : 'คัดลอกบทสรุปข่าว'
                }
                title={
                  copiedMode === 'summary'
                    ? 'คัดลอกบทสรุปแล้ว'
                    : 'คัดลอกบทสรุปข่าว'
                }
                className="inline-flex items-center justify-center gap-1.5 min-w-[44px] h-11 sm:min-w-0 sm:h-7 px-2.5 rounded text-xs font-medium border border-rule bg-canvas hover:border-rule-strong text-ink-secondary hover:text-ink-primary transition-colors"
              >
                {copiedMode === 'summary' ? (
                  <>
                    <Check className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-verified" />
                    <span className="hidden sm:inline">คัดลอกแล้ว</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">คัดลอก</span>
                  </>
                )}
              </button>

              {/* Bookmark */}
              <button
                type="button"
                onClick={() => onToggleBookmark(item.id)}
                aria-pressed={isBookmarked}
                aria-label={isBookmarked ? 'นำออกจากที่บันทึกไว้' : 'บันทึกข่าวนี้'}
                title={isBookmarked ? 'นำออกจากที่บันทึกไว้' : 'บันทึกข่าวนี้'}
                className={`inline-flex items-center justify-center gap-1.5 min-w-[44px] h-11 sm:min-w-0 sm:h-7 px-2.5 rounded text-xs font-medium border transition-colors ${
                  isBookmarked
                    ? 'bg-editorial text-white border-editorial dark:text-slate-950'
                    : 'border-rule bg-canvas hover:border-rule-strong text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <Bookmark
                  className={`w-4 h-4 sm:w-3.5 sm:h-3.5 ${isBookmarked ? 'fill-current' : ''}`}
                />
                <span className="hidden sm:inline">
                  {isBookmarked ? 'บันทึกแล้ว' : 'บันทึก'}
                </span>
              </button>

              {/* Desktop Close Button */}
              <button
                type="button"
                onClick={onClose}
                aria-label="ปิดหน้าต่าง"
                title="ปิดหน้าต่าง (Esc)"
                className="hidden sm:inline-flex items-center justify-center w-8 h-8 rounded text-ink-muted hover:text-ink-primary hover:bg-subtle transition-colors ml-0.5"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Editorial Article Body */}
        <div
          ref={scrollRef}
          className="editorial-scroll overscroll-contain flex-1 overflow-y-auto px-5 sm:px-10 py-7 sm:py-9"
        >
          {/* Article Metadata Line (Unified Common Era & Human-Readable Week) */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted mb-3.5">
            {item.company_tags.length > 0 && (
              <>
                <span className="font-bold text-ink-primary">
                  {item.company_tags.join(' · ')}
                </span>
                <span aria-hidden="true" className="text-rule-strong">
                  /
                </span>
              </>
            )}
            <span>{formatThaiDateCE(item.published_at)}</span>
            <span aria-hidden="true" className="text-rule-strong">
              /
            </span>
            <span>{formatWeekLabelCE(getItemPublishedWeekId(item))}</span>
            {!isRumor && (
              <>
                <span aria-hidden="true" className="text-rule-strong">
                  /
                </span>
                <span
                  className={
                    trustInfo.tier === 'official'
                      ? 'text-verified font-medium'
                      : trustInfo.tier === 'press_unconfirmed'
                      ? 'text-rumor font-medium'
                      : 'text-ink-secondary font-medium'
                  }
                >
                  {trustInfo.fullLabel}
                </span>
              </>
            )}
          </div>

          {/* Layer 1A: Authoritative Headline */}
          <h2 className="thai-headline break-words text-[22px] sm:text-[29px] font-bold text-ink-primary leading-[1.4] mb-4">
            <RichThaiText text={item.title_th} variant="headline" />
          </h2>

          {/* Layer 1B: Executive TL;DR Standfirst */}
          {item.tldr_th && (
            <p
              className={`thai-prose break-words font-medium text-ink-primary/90 mb-6 ${standfirstSizeClass}`}
            >
              {item.tldr_th}
            </p>
          )}

          {/* Editorial Caution Strip for Unconfirmed Rumors OR Unconfirmed Press Scoops */}
          {isRumor && (
            <div className="mb-6 pl-4 py-2.5 pr-4 border-l-2 border-rumor bg-rumor-soft text-xs sm:text-[13px] text-ink-secondary leading-relaxed">
              <strong className="text-rumor font-semibold">
                หมายเหตุบรรณาธิการ:
              </strong>{' '}
              ประเด็นนี้รวบรวมจากคอมมูนิตี้นักพัฒนา AI (Hacker News / Lobste.rs / คอมมูนิตี้อิสระ) และยังไม่มีประกาศยืนยันอย่างเป็นทางการจากบริษัทผู้พัฒนา
            </div>
          )}

          {!isRumor && trustInfo.tier === 'press_unconfirmed' && (
            <div className="mb-6 pl-4 py-2.5 pr-4 border-l-2 border-rumor bg-rumor-soft text-xs sm:text-[13px] text-ink-secondary leading-relaxed">
              <strong className="text-rumor font-semibold">
                หมายเหตุแหล่งข่าว:
              </strong>{' '}
              ข่าวนี้เป็นรายงานจากสื่อเทคโนโลยีโดยอ้างแหล่งข่าวภายนอก ยังไม่มีคำแถลงยืนยันอย่างเป็นทางการจากบริษัทหรือหน่วยงานที่เกี่ยวข้อง
            </div>
          )}

          {!isRumor && trustInfo.tier === 'preprint' && (
            <div className="mb-6 pl-4 py-2.5 pr-4 border-l-2 border-editorial bg-editorial-soft text-xs sm:text-[13px] text-ink-secondary leading-relaxed">
              <strong className="text-editorial font-semibold">
                หมายเหตุงานวิจัย (ArXiv พรีปรินต์):
              </strong>{' '}
              สรุปจากเอกสารงานวิจัยต้นฉบับที่ผู้วิจัยเผยแพร่บน ArXiv ซึ่งอาจยังไม่ผ่านกระบวนการตรวจสอบโดยผู้เชี่ยวชาญ (Peer Review)
            </div>
          )}

          {/* Layer 1C: Optional Real Source Image (16:9 Full Width with Credit Caption) */}
          {hasVisibleImage && (
            <figure className="mb-7 space-y-2">
              <div
                className={`relative aspect-[16/9] w-full rounded-lg overflow-hidden border border-rule ${
                  isDiagramImage ? 'bg-white p-2' : 'bg-subtle'
                }`}
              >
                {!imageLoaded && (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-subtle animate-pulse"
                  />
                )}
                <img
                  src={safeImageUrl!}
                  alt={item.title_th}
                  referrerPolicy="no-referrer"
                  onError={() => setImageFailed(true)}
                  onLoad={(e) => {
                    if (
                      e.currentTarget.naturalWidth < 40 ||
                      e.currentTarget.naturalHeight < 40
                    ) {
                      setImageFailed(true);
                      return;
                    }
                    setImageLoaded(true);
                  }}
                  className={`w-full h-full transition-opacity duration-300 ${
                    isDiagramImage ? 'object-contain' : 'object-cover'
                  } ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
                />
              </div>
              {item.image_credit && (
                <figcaption className="text-[11px] text-ink-muted text-right">
                  แหล่งที่มาของภาพ: {item.image_credit}
                </figcaption>
              )}
            </figure>
          )}

          {/* Layer 1D: Plain-Thai 1-Sentence Takeaway Callout (for research articles when provided) */}
          {plainSummarySection && (
            <div
              aria-label="เข้าใจง่ายใน 1 ประโยค"
              className="mb-6 p-4 rounded-lg border border-editorial/25 bg-editorial-soft space-y-1"
            >
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-editorial">
                <Lightbulb className="w-3.5 h-3.5 shrink-0" />
                <span>เข้าใจง่ายใน 1 ประโยค</span>
              </div>
              <p className={`thai-prose break-words text-ink-primary ${proseSizeClass}`}>
                {plainSummarySection.sectionBody}
              </p>
            </div>
          )}

          {/* Layer 2: Key Facts Quick-Scan Strip (Never clips labels/values on large scale) */}
          {item.key_facts && item.key_facts.length > 0 && (
            <div
              aria-label="สรุปข้อเท็จจริงและตัวเลขสำคัญ"
              className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 py-4 px-4 mb-6 rounded-lg border ${
                isRumor
                  ? 'bg-rumor-soft border-rumor-border/50'
                  : 'bg-canvas/80 border-rule'
              }`}
            >
              {item.key_facts.map((fact, idx) => (
                <div key={idx} className="space-y-0.5 min-w-0">
                  <div
                    className={`font-medium text-ink-muted break-words ${
                      fontScale === 'xlarge' ? 'text-xs' : 'text-[11px]'
                    }`}
                  >
                    {fact.label}
                  </div>
                  <div
                    className={`font-bold text-ink-primary leading-snug break-words ${
                      fontScale === 'xlarge'
                        ? 'text-sm'
                        : 'text-xs sm:text-[13px]'
                    }`}
                  >
                    {fact.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Layer 2B: Contextual Plain-Thai Glossary for Research Papers (works for all old & new ArXiv items) */}
          {matchedGlossaryTerms.length > 0 && (
            <aside
              aria-label="คำอธิบายศัพท์เทคนิคในงานวิจัยนี้"
              className="mb-8 rounded-lg border border-rule bg-canvas/70 px-4 py-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-primary">
                  <BookOpen className="w-3.5 h-3.5 text-editorial shrink-0" />
                  <span>ศัพท์เทคนิคในบทความนี้ (อธิบายแบบเข้าใจง่าย)</span>
                </div>
                {matchedGlossaryTerms.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setGlossaryExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-editorial hover:underline shrink-0"
                  >
                    <span>
                      {glossaryExpanded
                        ? 'ย่อรายการ'
                        : `ดูเพิ่มอีก ${matchedGlossaryTerms.length - 4} คำ`}
                    </span>
                    <ChevronDown
                      className={`w-3 h-3 transition-transform ${
                        glossaryExpanded ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                )}
              </div>
              <dl className="divide-y divide-rule/60">
                {visibleGlossaryTerms.map((entry) => (
                  <div
                    key={entry.id}
                    className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-2"
                  >
                    <dt className="text-xs font-bold text-editorial shrink-0">
                      {entry.term}:
                    </dt>
                    <dd
                      className={`thai-prose text-ink-secondary leading-relaxed ${
                        fontScale === 'xlarge'
                          ? 'text-[15px]'
                          : fontScale === 'large'
                          ? 'text-[13.5px]'
                          : 'text-xs'
                      }`}
                    >
                      {entry.explanationTh}
                    </dd>
                  </div>
                ))}
              </dl>
            </aside>
          )}

          {/* Layer 3: Editorial Deep-Dive Sections */}
          <div className="space-y-6 mb-9">
            {sectionsToRender.map(({ sectionTitle, sectionBody }, idx) => (
              <section
                key={idx}
                className="space-y-1.5 pb-5 border-b border-rule/70 last:border-b-0 last:pb-0"
              >
                {sectionTitle && (
                  <h3
                    className={`font-heading text-xs sm:text-[13.5px] font-bold tracking-wide ${
                      isRumor ? 'text-rumor' : 'text-editorial'
                    }`}
                  >
                    {sectionTitle}
                  </h3>
                )}
                <div className="space-y-2.5">
                  {splitLongThaiParagraph(sectionBody).map((para, pIdx) => (
                    <p
                      key={pIdx}
                      className={`thai-prose break-words text-ink-secondary ${proseSizeClass}`}
                    >
                      <RichThaiText text={para} variant="prose" />
                    </p>
                  ))}
                </div>
              </section>
            ))}
          </div>

          {/* Layer 4: Authoritative Citations & Primary Sources Table */}
          {safeSourceLinks.length > 0 && (
            <div className="pt-6 border-t border-rule space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-ink-primary">
                <FileText className="w-3.5 h-3.5 text-ink-muted" />
                <span>แหล่งข้อมูลและเอกสารอ้างอิง</span>
              </div>

              <div className="divide-y divide-rule border border-rule rounded-lg bg-canvas/60 overflow-hidden">
                {officialLinks.map((src, i) => {
                  const isPreprint = isPreprintSource(src);
                  return (
                    <a
                      key={`off-${i}`}
                      href={src.safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-3 px-4 py-3 sm:py-2.5 hover:bg-subtle/70 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                            isPreprint
                              ? 'bg-editorial-soft text-editorial'
                              : 'bg-verified-soft text-verified'
                          }`}
                        >
                          {isPreprint ? 'พรีปรินต์ ArXiv' : 'แหล่งทางการ'}
                        </span>
                        <span className="text-xs font-semibold text-ink-primary truncate">
                          {src.title}
                        </span>
                        <span className="hidden sm:inline text-[11px] text-ink-muted truncate">
                          {getHostname(src.safeUrl)}
                        </span>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    </a>
                  );
                })}

                {referenceLinks.map((src, i) => {
                  const isCommunityThread =
                    isRumor && isCommunityDiscussionUrl(src.safeUrl);
                  const isRumorOriginalArticle = isRumor && !isCommunityThread;
                  return (
                    <a
                      key={`ref-${i}`}
                      href={src.safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-3 px-4 py-3 sm:py-2.5 hover:bg-subtle/70 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                            isCommunityThread
                              ? 'bg-rumor-soft text-rumor'
                              : isRumorOriginalArticle
                              ? 'bg-editorial-soft text-editorial'
                              : 'bg-subtle text-ink-secondary'
                          }`}
                        >
                          {isCommunityThread
                            ? 'กระทู้คอมมูนิตี้'
                            : isRumorOriginalArticle
                            ? 'บทความต้นทาง'
                            : 'สื่ออ้างอิง'}
                        </span>
                        <span className="text-xs font-medium text-ink-primary truncate">
                          {src.title}
                        </span>
                        <span className="hidden sm:inline text-[11px] text-ink-muted truncate">
                          {getHostname(src.safeUrl)}
                        </span>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-ink-muted shrink-0" />
                    </a>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Bottom Story Switcher */}
        <div className="shrink-0 px-4 sm:px-8 py-2.5 sm:py-3 border-t border-rule bg-surface/95 flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={!hasPrev}
            onClick={onPrev}
            className={`inline-flex items-center gap-1 min-h-[44px] sm:min-h-0 sm:h-8 px-3 rounded text-xs font-semibold transition-colors ${
              hasPrev
                ? 'text-ink-primary hover:bg-subtle'
                : 'text-ink-muted/40 cursor-not-allowed'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
            <span>ข่าวก่อนหน้า</span>
          </button>

          <span className="hidden sm:inline text-[11px] text-ink-muted">
            &larr; / &rarr; สลับข่าว · Esc ปิด
          </span>

          <button
            type="button"
            disabled={!hasNext}
            onClick={onNext}
            className={`inline-flex items-center gap-1 min-h-[44px] sm:min-h-0 sm:h-8 px-3 rounded text-xs font-semibold transition-colors ${
              hasNext
                ? 'text-ink-primary hover:bg-subtle'
                : 'text-ink-muted/40 cursor-not-allowed'
            }`}
          >
            <span>ข่าวถัดไป</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
