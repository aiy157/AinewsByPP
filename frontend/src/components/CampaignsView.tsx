import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  ExternalLink,
  Gift,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Newspaper,
  Inbox,
  Archive,
} from 'lucide-react';
import { CampaignTypeFilter, SourceUrlItem, TokenCampaignItem } from '../types/news';
import {
  formatThaiDateCE,
  formatThaiTimeClockCE,
  getCampaignLiveStatus,
} from '../lib/editorialUtils';
import { getSafeExternalUrl } from '../lib/urlSafety';
import { FontScale } from './NewsCard';

interface CampaignsViewProps {
  campaigns: TokenCampaignItem[];
  loading: boolean;
  tableMissing: boolean;
  typeFilter: CampaignTypeFilter;
  onTypeFilterChange: (filter: CampaignTypeFilter) => void;
  fontScale: FontScale;
}

const TYPE_OPTIONS: Array<{ id: CampaignTypeFilter; label: string; shortLabel: string }> = [
  { id: 'all', label: 'ดูทั้งสอง', shortLabel: 'ทั้งหมด' },
  { id: 'token_reset', label: 'รีเซ็ต Token', shortLabel: 'รีเซ็ต' },
  { id: 'campaign', label: 'แคมเปญ & โปรฯ', shortLabel: 'แคมเปญ' },
];

const HEADLINE_SCALE_CLASS: Record<FontScale, string> = {
  normal: 'text-[15.5px] sm:text-[17px]',
  large: 'text-[17px] sm:text-[18.5px]',
  xlarge: 'text-[18.5px] sm:text-[20px]',
};

const BODY_SCALE_CLASS: Record<FontScale, string> = {
  normal: 'text-[13.5px] leading-[1.78]',
  large: 'text-[15px] leading-[1.82]',
  xlarge: 'text-[16.5px] leading-[1.86]',
};

const TIME_SCALE_CLASS: Record<FontScale, string> = {
  normal: 'text-xs sm:text-[13px]',
  large: 'text-[13.5px] sm:text-sm',
  xlarge: 'text-sm sm:text-[15px]',
};

function matchesTypeFilter(item: TokenCampaignItem, filter: CampaignTypeFilter): boolean {
  if (filter === 'token_reset') {
    return item.event_type === 'token_reset' || item.event_type === 'both';
  }
  if (filter === 'campaign') {
    return item.event_type === 'campaign' || item.event_type === 'both';
  }
  return true;
}

function stripRedundantIctLabel(text: string): string {
  return text
    .replace(/\s*\((?:เวลาไทย(?:\s*ICT)?|ICT(?:\s*·?\s*UTC\+7)?)\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function deduplicateSources(sources: SourceUrlItem[]): Array<SourceUrlItem & { safeUrl: string }> {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const result: Array<SourceUrlItem & { safeUrl: string }> = [];
  for (const src of sources) {
    const safeUrl = getSafeExternalUrl(src.url);
    if (!safeUrl || seenUrls.has(safeUrl)) continue;
    const normTitle = (src.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9ก-๛]+/g, ' ')
      .trim()
      .slice(0, 60);
    if (normTitle && seenTitles.has(normTitle)) continue;
    seenUrls.add(safeUrl);
    if (normTitle) seenTitles.add(normTitle);
    result.push({ ...src, safeUrl });
  }
  return result;
}

export const CampaignsView: React.FC<CampaignsViewProps> = ({
  campaigns,
  loading,
  tableMissing,
  typeFilter,
  onTypeFilterChange,
  fontScale,
}) => {
  const [selectedProvider, setSelectedProvider] = useState<string>('ALL');
  // Strictly separate active/upcoming items (default) from already-reset/expired history
  const [statusTab, setStatusTab] = useState<'active' | 'archived'>('active');

  const enriched = useMemo(() => {
    const nowMs = Date.now();
    return campaigns.map((item) => ({
      item,
      live: getCampaignLiveStatus(item, nowMs, typeFilter),
    }));
  }, [campaigns, typeFilter]);

  // Counts for the 2-way active vs archived separation (scoped to active typeFilter)
  const { activeCount, archivedCount } = useMemo(() => {
    let act = 0;
    let arc = 0;
    for (const { item, live } of enriched) {
      if (!matchesTypeFilter(item, typeFilter)) continue;
      if (live.isArchived) arc += 1;
      else act += 1;
    }
    return { activeCount: act, archivedCount: arc };
  }, [enriched, typeFilter]);

  // 3-way type counts scoped to the current statusTab so numbers always match visible cards
  const typeCounts = useMemo(() => {
    let all = 0;
    let tokenReset = 0;
    let campaign = 0;
    const nowMs = Date.now();
    for (const item of campaigns) {
      const statusAll = getCampaignLiveStatus(item, nowMs, 'all');
      const statusReset = getCampaignLiveStatus(item, nowMs, 'token_reset');
      const wantArchived = statusTab === 'archived';
      if (statusAll.isArchived === wantArchived) {
        all += 1;
        if (item.event_type === 'campaign' || item.event_type === 'both') {
          campaign += 1;
        }
      }
      if (
        (item.event_type === 'token_reset' || item.event_type === 'both') &&
        statusReset.isArchived === wantArchived
      ) {
        tokenReset += 1;
      }
    }
    return { all, token_reset: tokenReset, campaign };
  }, [campaigns, statusTab]);

  // Items matching BOTH typeFilter AND statusTab (used for dynamic provider chips)
  const scopedByTypeAndStatus = useMemo(() => {
    const wantArchived = statusTab === 'archived';
    return enriched.filter(
      ({ item, live }) =>
        matchesTypeFilter(item, typeFilter) && live.isArchived === wantArchived
    );
  }, [enriched, typeFilter, statusTab]);

  const providers = useMemo(() => {
    const countMap = new Map<string, number>();
    for (const { item } of scopedByTypeAndStatus) {
      countMap.set(item.provider, (countMap.get(item.provider) ?? 0) + 1);
    }
    return Array.from(countMap.entries()).sort((a, b) => b[1] - a[1]);
  }, [scopedByTypeAndStatus]);

  // Auto-reset provider filter if current provider disappears after switching tab/type
  useEffect(() => {
    if (
      selectedProvider !== 'ALL' &&
      !providers.some(([prov]) => prov === selectedProvider)
    ) {
      setSelectedProvider('ALL');
    }
  }, [providers, selectedProvider]);

  const filtered = useMemo(() => {
    const list = scopedByTypeAndStatus.filter(
      ({ item }) => selectedProvider === 'ALL' || item.provider === selectedProvider
    );

    const rank: Record<string, number> = {
      active: 0,
      upcoming_reset: 1,
      upcoming: 2,
      reset_done: 3,
      expired: 4,
    };
    return list.sort((a, b) => {
      const rDiff = (rank[a.live.key] ?? 9) - (rank[b.live.key] ?? 9);
      if (rDiff !== 0) return rDiff;
      const aRef = Date.parse(a.item.reset_at || a.item.ends_at || a.item.published_at);
      const bRef = Date.parse(b.item.reset_at || b.item.ends_at || b.item.published_at);
      return bRef - aRef;
    });
  }, [scopedByTypeAndStatus, selectedProvider]);

  return (
    <section aria-label="แคมเปญและการรีเซ็ต Token" className="space-y-3.5 sm:space-y-5">
      {/* Compact Header */}
      <div className="pb-2.5 sm:pb-3.5 border-b-2 border-verified/50 flex flex-col sm:flex-row sm:items-end justify-between gap-1.5 sm:gap-2">
        <div className="space-y-0.5 sm:space-y-1">
          <div className="flex items-center gap-2 text-verified">
            <RefreshCw className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
            <h2 className="font-heading text-lg sm:text-2xl font-bold text-ink-primary">
              แคมเปญ & รีเซ็ต Token ทุกค่าย AI
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-ink-secondary leading-snug">
            แคมเปญแสดง <strong className="text-ink-primary font-semibold">เวลาเริ่ม–สิ้นสุด</strong> · รีเซ็ตแสดง{' '}
            <strong className="text-ink-primary font-semibold">เวลารีเซ็ต</strong> (เวลาไทย UTC+7)
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted shrink-0">
          <Clock className="w-3.5 h-3.5 text-verified shrink-0" />
          <span className="tabular-nums">{filtered.length} รายการ</span>
        </span>
      </div>

      {/* Controls: Active/Archived Split + 3-Way Type Filter + Dynamic Provider Pills */}
      <div className="pb-3 border-b border-rule space-y-2.5 sm:space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-2.5">
          {/* Primary 3-way type filter (`grid-cols-3` avoids broken 2-row wrap on 360px/375px) */}
          <div
            className="grid grid-cols-3 w-full sm:w-auto sm:inline-flex min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule overflow-hidden"
            role="group"
            aria-label="กรองประเภทแคมเปญหรือการรีเซ็ต Token"
          >
            {TYPE_OPTIONS.map((opt) => {
              const active = typeFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onTypeFilterChange(opt.id)}
                  className={`h-11 sm:h-full px-1.5 sm:px-3 text-[11.5px] sm:text-xs sm:rounded transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                    active
                      ? 'bg-ink-primary text-canvas font-semibold shadow-sm'
                      : 'text-ink-secondary hover:text-ink-primary font-medium'
                  }`}
                >
                  {opt.id === 'token_reset' && <RefreshCw className="w-3 h-3 shrink-0 hidden sm:inline" />}
                  {opt.id === 'campaign' && <Gift className="w-3 h-3 shrink-0 hidden sm:inline" />}
                  <span className="sm:hidden">{opt.shortLabel}</span>
                  <span className="hidden sm:inline">{opt.label}</span>
                  {!loading && (
                    <span className="tabular-nums opacity-80">
                      {typeCounts[opt.id]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Strict Separation: Active/Upcoming vs Already-Reset/Expired */}
          <div
            className="grid grid-cols-2 w-full sm:w-auto sm:inline-flex min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule overflow-hidden"
            role="group"
            aria-label="แยกสถานะกำลังมีผลออกจากรายการที่รีเซ็ตหรือหมดเวลาแล้ว"
          >
            <button
              type="button"
              aria-pressed={statusTab === 'active'}
              onClick={() => setStatusTab('active')}
              className={`h-11 sm:h-full px-2 sm:px-3 text-[11.5px] sm:text-xs sm:rounded transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                statusTab === 'active'
                  ? 'bg-surface text-verified font-semibold shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary font-medium'
              }`}
            >
              <span className="truncate">กำลังมีผล / รอรีเซ็ต</span>
              {!loading && (
                <span className="tabular-nums opacity-80">({activeCount})</span>
              )}
            </button>
            <button
              type="button"
              aria-pressed={statusTab === 'archived'}
              onClick={() => setStatusTab('archived')}
              className={`h-11 sm:h-full px-2 sm:px-3 text-[11.5px] sm:text-xs sm:rounded transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1 ${
                statusTab === 'archived'
                  ? 'bg-surface text-ink-primary font-semibold shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary font-medium'
              }`}
            >
              <Archive className="w-3 h-3 shrink-0 hidden sm:inline" />
              <span className="truncate">รีเซ็ตแล้ว / หมดเวลา</span>
              {!loading && (
                <span className="tabular-nums opacity-80">({archivedCount})</span>
              )}
            </button>
          </div>
        </div>

        {/* Dynamic Provider Filter Strip (strictly scoped to active type + status) */}
        {providers.length > 1 && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="กรองตามค่าย AI"
          >
            <button
              type="button"
              aria-pressed={selectedProvider === 'ALL'}
              onClick={() => setSelectedProvider('ALL')}
              className={`min-h-[44px] sm:min-h-0 sm:h-7 px-3 sm:px-2.5 rounded-full text-xs transition-colors border ${
                selectedProvider === 'ALL'
                  ? 'bg-ink-primary text-canvas border-ink-primary font-semibold'
                  : 'bg-surface text-ink-secondary border-rule hover:border-rule-strong hover:text-ink-primary'
              }`}
            >
              ทุกค่าย <span className="tabular-nums opacity-80 ml-1">{scopedByTypeAndStatus.length}</span>
            </button>
            {providers.map(([prov, count]) => {
              const active = selectedProvider === prov;
              return (
                <button
                  key={prov}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedProvider(prov)}
                  className={`min-h-[44px] sm:min-h-0 sm:h-7 px-3 sm:px-2.5 rounded-full text-xs transition-colors border ${
                    active
                      ? 'bg-ink-primary text-canvas border-ink-primary font-semibold'
                      : 'bg-surface text-ink-secondary border-rule hover:border-rule-strong hover:text-ink-primary'
                  }`}
                >
                  {prov} <span className="tabular-nums opacity-80 ml-1">{count}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Loading / Empty / Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[0, 1].map((i) => (
            <div
              key={i}
              aria-hidden="true"
              className="h-56 rounded-lg border border-rule bg-surface p-5 animate-pulse space-y-3"
            >
              <div className="h-4 w-36 rounded bg-subtle" />
              <div className="h-5 w-4/5 rounded bg-subtle" />
              <div className="h-12 w-full rounded bg-subtle" />
              <div className="h-10 w-full rounded bg-subtle" />
            </div>
          ))}
        </div>
      ) : tableMissing ? (
        <div className="py-12 px-4 rounded-lg border border-dashed border-rule-strong bg-surface/60 text-center space-y-2">
          <Inbox className="w-7 h-7 text-ink-muted mx-auto" />
          <p className="text-sm font-semibold text-ink-primary">
            ยังไม่ได้สร้างตาราง <code className="text-editorial">public.token_campaigns</code> ใน Supabase
          </p>
          <p className="text-xs text-ink-muted max-w-lg mx-auto">
            เปิด Supabase Dashboard → SQL Editor แล้วรันไฟล์{' '}
            <code className="text-ink-secondary">supabase/campaigns_schema.sql</code> 1 ครั้ง
            จากนั้นรัน <code className="text-ink-secondary">pipeline.sync_campaigns</code> เพื่อดึงข้อมูลรอบแรก
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="py-12 px-4 rounded-lg border border-dashed border-rule-strong bg-surface/60 text-center space-y-3">
          <Inbox className="w-7 h-7 text-ink-muted mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-ink-primary">
              {statusTab === 'active'
                ? typeFilter === 'token_reset'
                  ? 'ยังไม่มีรอบรีเซ็ต Token ที่รอถึงเวลาในขณะนี้'
                  : 'ยังไม่มีแคมเปญหรือรอบรีเซ็ตที่กำลังมีผลในขณะนี้'
                : 'ยังไม่มีรายการที่รีเซ็ตแล้วหรือหมดเวลาแล้ว'}
            </p>
            <p className="text-xs text-ink-muted">
              {statusTab === 'active'
                ? 'รายการที่รีเซ็ตไปแล้วหรือหมดเขตแล้วถูกแยกเก็บไว้ในแท็บประวัติ'
                : 'ลองสลับตัวกรองประเภทด้านบน'}
            </p>
          </div>
          {statusTab === 'active' && archivedCount > 0 && (
            <button
              type="button"
              onClick={() => setStatusTab('archived')}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-0 sm:h-9 px-4 rounded-md border border-rule-strong bg-surface text-xs font-semibold text-ink-primary hover:border-editorial hover:text-editorial transition-colors"
            >
              <Archive className="w-3.5 h-3.5 shrink-0" />
              <span>ดูประวัติที่รีเซ็ตแล้ว / หมดเวลา ({archivedCount} รายการ)</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
          {filtered.map(({ item, live }) => {
            const isArchived = live.isArchived;
            const showResetBadge =
              item.event_type === 'token_reset' || item.event_type === 'both';
            const showCampaignBadge =
              item.event_type === 'campaign' || item.event_type === 'both';
            const cleanSources = deduplicateSources(item.source_urls);

            const statusClasses =
              live.key === 'active' || live.key === 'upcoming_reset' || live.key === 'upcoming'
                ? live.key === 'upcoming'
                  ? 'bg-editorial-soft text-editorial border-editorial/30'
                  : 'bg-verified/15 text-verified border-verified/35'
                : 'bg-subtle text-ink-muted border-rule';

            const cleanTimeNote = stripRedundantIctLabel(item.thai_time_summary);

            return (
              <article
                key={item.id}
                className={`rounded-lg border bg-surface p-4 sm:p-5 flex flex-col gap-3.5 transition-[border-color,box-shadow] ${
                  isArchived
                    ? 'border-rule opacity-85'
                    : 'border-rule-strong hover:border-verified/60 hover:shadow-sm'
                }`}
              >
                {/* Row 1: Provider + Event Types + Live Status */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-full bg-ink-primary text-canvas text-[11px] font-semibold">
                      {item.provider}
                    </span>
                    {showResetBadge && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-verified/15 text-verified text-[11px] font-semibold">
                        <RefreshCw className="w-3 h-3 shrink-0" />
                        รีเซ็ต Token
                      </span>
                    )}
                    {showCampaignBadge && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-editorial-soft text-editorial text-[11px] font-semibold">
                        <Gift className="w-3 h-3 shrink-0" />
                        แคมเปญ & โปรฯ
                      </span>
                    )}
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold whitespace-nowrap ${statusClasses}`}
                  >
                    <span>{live.label}</span>
                    {live.remainingLabel && (
                      <span className="opacity-90 tabular-nums">
                        · {live.remainingLabel}
                      </span>
                    )}
                  </span>
                </div>

                {/* Title & Benefit Highlight */}
                <div className="space-y-2">
                  <h3
                    className={`thai-headline font-bold text-ink-primary leading-snug ${HEADLINE_SCALE_CLASS[fontScale]}`}
                  >
                    {item.title_th}
                  </h3>
                  <div className="inline-flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-verified/10 border border-verified/25 text-xs font-semibold text-verified">
                    <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{item.benefit_highlight}</span>
                  </div>
                </div>

                {/* Redesigned Thailand Time Box: Start/End for Campaigns, Reset Time for Resets */}
                <div className="rounded-md border border-rule bg-canvas px-3 py-2.5 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-secondary">
                    <Clock className="w-3.5 h-3.5 text-verified shrink-0" />
                    <span>เวลาไทย (ICT · UTC+7)</span>
                  </div>

                  {item.event_type === 'both' ? (
                    <div className="space-y-2">
                      <div className="rounded border border-rule/80 bg-surface/70 px-2.5 py-2 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="text-[11px] font-bold text-editorial">
                            แคมเปญ (เวลาเริ่ม – สิ้นสุด)
                          </span>
                          {live.campaignSubStatus && (
                            <span
                              className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full ${
                                live.campaignSubStatus.isActive
                                  ? 'bg-verified/15 text-verified'
                                  : 'bg-subtle text-ink-muted'
                              }`}
                            >
                              {live.campaignSubStatus.label}
                              {live.campaignSubStatus.remainingLabel
                                ? ` · ${live.campaignSubStatus.remainingLabel}`
                                : ''}
                            </span>
                          )}
                        </div>
                        <div className={`grid grid-cols-1 sm:grid-cols-2 gap-1 tabular-nums text-ink-primary font-semibold ${TIME_SCALE_CLASS[fontScale]}`}>
                          <div>
                            <span className="text-ink-muted font-medium">เริ่ม: </span>
                            {item.starts_at ? formatThaiTimeClockCE(item.starts_at) : 'ตามประกาศ'}
                          </div>
                          <div>
                            <span className="text-ink-muted font-medium">สิ้นสุด: </span>
                            {item.ends_at ? formatThaiTimeClockCE(item.ends_at) : 'ไม่ระบุวันสิ้นสุด'}
                          </div>
                        </div>
                      </div>

                      <div className="rounded border border-rule/80 bg-surface/70 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2">
                        <div className={`tabular-nums text-ink-primary font-semibold ${TIME_SCALE_CLASS[fontScale]}`}>
                          <span className="text-ink-muted font-medium">เวลารีเซ็ต: </span>
                          {item.reset_at ? formatThaiTimeClockCE(item.reset_at) : 'ตามประกาศ'}
                        </div>
                        {live.resetSubStatus && (
                          <span
                            className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full ${
                              live.resetSubStatus.isUpcoming
                                ? 'bg-verified/15 text-verified'
                                : 'bg-subtle text-ink-muted'
                            }`}
                          >
                            {live.resetSubStatus.label}
                          </span>
                        )}
                      </div>
                    </div>
                  ) : item.event_type === 'campaign' ? (
                    <div className={`grid grid-cols-1 sm:grid-cols-2 gap-1.5 tabular-nums text-ink-primary font-semibold ${TIME_SCALE_CLASS[fontScale]}`}>
                      <div>
                        <span className="text-ink-muted font-medium">เวลาเริ่ม: </span>
                        {item.starts_at ? formatThaiTimeClockCE(item.starts_at) : 'ตามประกาศ'}
                      </div>
                      <div>
                        <span className="text-ink-muted font-medium">เวลาสิ้นสุด: </span>
                        {item.ends_at ? formatThaiTimeClockCE(item.ends_at) : 'ไม่ระบุวันสิ้นสุด'}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className={`font-semibold text-ink-primary tabular-nums ${TIME_SCALE_CLASS[fontScale]}`}>
                        <span className="text-ink-muted font-medium">เวลารีเซ็ต: </span>
                        {item.reset_at
                          ? cleanTimeNote.includes('ไม่ระบุเวลาเป๊ะ')
                            ? cleanTimeNote
                            : formatThaiTimeClockCE(item.reset_at)
                          : cleanTimeNote}
                      </p>
                      {item.reset_at &&
                        !cleanTimeNote.includes('ไม่ระบุเวลาเป๊ะ') &&
                        cleanTimeNote.includes('(') && (
                          <p className="text-[11px] text-ink-muted leading-snug">
                            {cleanTimeNote}
                          </p>
                        )}
                    </div>
                  )}
                </div>

                {/* Summary & Conditions */}
                <div className={`thai-prose space-y-1.5 text-ink-secondary ${BODY_SCALE_CLASS[fontScale]}`}>
                  <p>{item.summary_th}</p>
                  {item.conditions_th && (
                    <p className="text-xs sm:text-[13px] text-ink-muted border-l-2 border-rule-strong pl-2.5">
                      <strong className="text-ink-secondary font-semibold">เงื่อนไข:</strong>{' '}
                      {item.conditions_th}
                    </p>
                  )}
                </div>

                {/* Footer: Plans + Verification + Deduplicated Accessible Links */}
                <div className="mt-auto pt-3 border-t border-rule/80 space-y-2.5 text-[11px]">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-ink-muted">
                    <span className="px-2 py-0.5 rounded bg-subtle text-ink-secondary font-medium">
                      แพ็กเกจ: {item.affected_plans}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-medium ${
                        item.is_official ? 'text-verified' : 'text-ink-muted'
                      }`}
                    >
                      {item.is_official ? (
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Newspaper className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{item.is_official ? 'แหล่งทางการ' : 'สื่อเทคโนโลยี'}</span>
                    </span>
                    <span className="tabular-nums">
                      ประกาศ {formatThaiDateCE(item.published_at)}
                    </span>
                  </div>

                  {cleanSources.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {cleanSources.slice(0, 2).map((src, idx) => (
                        <a
                          key={`${item.id}-src-${idx}`}
                          href={src.safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-0 px-3 py-2 sm:px-0 sm:py-0 rounded-md border border-rule sm:border-0 bg-canvas sm:bg-transparent text-editorial font-semibold hover:underline break-words"
                        >
                          <span>{src.title}</span>
                          <ExternalLink className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
