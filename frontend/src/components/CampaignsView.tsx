import React, { useMemo, useState } from 'react';
import {
  Clock,
  ExternalLink,
  Gift,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Newspaper,
  Inbox,
} from 'lucide-react';
import { CampaignTypeFilter, TokenCampaignItem } from '../types/news';
import {
  formatThaiDateCE,
  formatThaiDateTimeCE,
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

const TYPE_OPTIONS: Array<{ id: CampaignTypeFilter; label: string }> = [
  { id: 'all', label: 'ดูทั้งสอง' },
  { id: 'token_reset', label: 'รีเซ็ต Token' },
  { id: 'campaign', label: 'แคมเปญ & โปรฯ' },
];

const BODY_SCALE_CLASS: Record<FontScale, string> = {
  normal: 'text-[13.5px]',
  large: 'text-[15px]',
  xlarge: 'text-[16px]',
};

export const CampaignsView: React.FC<CampaignsViewProps> = ({
  campaigns,
  loading,
  tableMissing,
  typeFilter,
  onTypeFilterChange,
  fontScale,
}) => {
  const [selectedProvider, setSelectedProvider] = useState<string>('ALL');
  const [showExpired, setShowExpired] = useState<boolean>(true);

  const enriched = useMemo(() => {
    const nowMs = Date.now();
    return campaigns.map((item) => ({
      item,
      live: getCampaignLiveStatus(item, nowMs),
    }));
  }, [campaigns]);

  // 3-way filter counts (`both` appears in both token_reset and campaign)
  const typeCounts = useMemo(() => {
    let tokenReset = 0;
    let campaign = 0;
    for (const { item } of enriched) {
      if (item.event_type === 'token_reset' || item.event_type === 'both') {
        tokenReset += 1;
      }
      if (item.event_type === 'campaign' || item.event_type === 'both') {
        campaign += 1;
      }
    }
    return {
      all: enriched.length,
      token_reset: tokenReset,
      campaign,
    };
  }, [enriched]);

  const providers = useMemo(() => {
    const countMap = new Map<string, number>();
    for (const { item } of enriched) {
      countMap.set(item.provider, (countMap.get(item.provider) ?? 0) + 1);
    }
    return Array.from(countMap.entries()).sort((a, b) => b[1] - a[1]);
  }, [enriched]);

  const filtered = useMemo(() => {
    const list = enriched.filter(({ item, live }) => {
      if (typeFilter === 'token_reset') {
        if (item.event_type !== 'token_reset' && item.event_type !== 'both') {
          return false;
        }
      } else if (typeFilter === 'campaign') {
        if (item.event_type !== 'campaign' && item.event_type !== 'both') {
          return false;
        }
      }
      if (selectedProvider !== 'ALL' && item.provider !== selectedProvider) {
        return false;
      }
      if (!showExpired && live.key === 'expired') {
        return false;
      }
      return true;
    });

    // Prioritize active/upcoming/recent_reset items first, then newest published_at
    const rank: Record<string, number> = {
      active: 0,
      recent_reset: 1,
      upcoming: 2,
      info: 3,
      expired: 4,
    };
    return list.sort((a, b) => {
      const rDiff = (rank[a.live.key] ?? 9) - (rank[b.live.key] ?? 9);
      if (rDiff !== 0) return rDiff;
      return Date.parse(b.item.published_at) - Date.parse(a.item.published_at);
    });
  }, [enriched, typeFilter, selectedProvider, showExpired]);

  return (
    <section aria-label="แคมเปญและการรีเซ็ต Token" className="space-y-5">
      {/* Header */}
      <div className="pb-3.5 border-b-2 border-verified/50 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-verified">
            <RefreshCw className="w-5 h-5 shrink-0" />
            <h2 className="font-heading text-xl sm:text-2xl font-bold text-ink-primary">
              แคมเปญ & รีเซ็ต Token ทุกค่าย AI
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-ink-secondary">
            รวมประกาศรีเซ็ตโควตาก่อนหมดสัปดาห์ โบนัสใช้เพิ่ม 2x และเครดิตฟรีจากทุกค่าย — แปลงเป็น{' '}
            <strong className="text-ink-primary font-semibold">
              เวลาไทย (Asia/Bangkok · UTC+7)
            </strong>{' '}
            ทั้งหมด
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted shrink-0">
          <Clock className="w-3.5 h-3.5 text-verified shrink-0" />
          <span className="tabular-nums">{filtered.length} รายการ</span>
        </span>
      </div>

      {/* Controls: 3-Way Type Filter + Status Filter + Provider Pills */}
      <div className="pb-3.5 border-b border-rule space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          {/* Primary 3-way filter */}
          <div
            className="inline-flex flex-wrap sm:flex-nowrap min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule self-start overflow-hidden"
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
                  className={`h-11 sm:h-full px-3 text-xs sm:rounded transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                    active
                      ? 'bg-ink-primary text-canvas font-semibold shadow-sm'
                      : 'text-ink-secondary hover:text-ink-primary font-medium'
                  }`}
                >
                  {opt.id === 'token_reset' && <RefreshCw className="w-3 h-3 shrink-0" />}
                  {opt.id === 'campaign' && <Gift className="w-3 h-3 shrink-0" />}
                  <span>{opt.label}</span>
                  {!loading && (
                    <span className="tabular-nums opacity-80">
                      {typeCounts[opt.id]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Active-only vs All toggle */}
          <div
            className="inline-flex min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule self-start overflow-hidden"
            role="group"
            aria-label="กรองสถานะแคมเปญ"
          >
            <button
              type="button"
              aria-pressed={!showExpired}
              onClick={() => setShowExpired(false)}
              className={`h-11 sm:h-full px-3 text-xs sm:rounded transition-colors whitespace-nowrap ${
                !showExpired
                  ? 'bg-surface text-ink-primary font-semibold shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary font-medium'
              }`}
            >
              กำลังมีผล / ล่าสุด
            </button>
            <button
              type="button"
              aria-pressed={showExpired}
              onClick={() => setShowExpired(true)}
              className={`h-11 sm:h-full px-3 text-xs sm:rounded transition-colors whitespace-nowrap ${
                showExpired
                  ? 'bg-surface text-ink-primary font-semibold shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary font-medium'
              }`}
            >
              รวมที่สิ้นสุดแล้ว
            </button>
          </div>
        </div>

        {/* Dynamic Provider Filter Strip */}
        {providers.length > 0 && (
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
              ทุกค่าย <span className="tabular-nums opacity-80 ml-1">{campaigns.length}</span>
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
          {[0, 1, 2, 3].map((i) => (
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
        <div className="py-14 px-4 rounded-lg border border-dashed border-rule-strong bg-surface/60 text-center space-y-2">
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
        <div className="py-14 px-4 rounded-lg border border-dashed border-rule-strong bg-surface/60 text-center space-y-2">
          <Inbox className="w-7 h-7 text-ink-muted mx-auto" />
          <p className="text-sm font-semibold text-ink-primary">
            {campaigns.length === 0
              ? 'ยังไม่มีรายการแคมเปญหรือการรีเซ็ต Token ในระบบ'
              : 'ไม่พบรายการที่ตรงกับตัวกรองที่เลือก'}
          </p>
          <p className="text-xs text-ink-muted">
            {campaigns.length === 0
              ? 'ระบบจะอัปเดตอัตโนมัติทุกเช้าเวลา 04:15 น. เมื่อมีประกาศรีเซ็ตโควตาหรือโปรฯ ใหม่'
              : 'ลองสลับตัวกรองเป็น "ดูทั้งสอง" หรือเปิดดู "รวมที่สิ้นสุดแล้ว"'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
          {filtered.map(({ item, live }) => {
            const isExpired = live.key === 'expired';
            const showResetBadge =
              item.event_type === 'token_reset' || item.event_type === 'both';
            const showCampaignBadge =
              item.event_type === 'campaign' || item.event_type === 'both';

            const statusClasses =
              live.key === 'active'
                ? 'bg-verified/15 text-verified border-verified/35'
                : live.key === 'recent_reset'
                ? 'bg-verified/15 text-verified border-verified/35'
                : live.key === 'upcoming'
                ? 'bg-editorial-soft text-editorial border-editorial/30'
                : 'bg-subtle text-ink-muted border-rule';

            return (
              <article
                key={item.id}
                className={`rounded-lg border bg-surface p-4 sm:p-5 flex flex-col gap-3.5 transition-[border-color,box-shadow] ${
                  isExpired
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
                      <span className="opacity-85 tabular-nums">
                        · {live.remainingLabel}
                      </span>
                    )}
                  </span>
                </div>

                {/* Title & Benefit Highlight */}
                <div className="space-y-2">
                  <h3 className="font-heading text-base sm:text-[17px] font-bold text-ink-primary leading-snug">
                    {item.title_th}
                  </h3>
                  <div className="inline-flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-verified/10 border border-verified/25 text-xs font-semibold text-verified">
                    <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{item.benefit_highlight}</span>
                  </div>
                </div>

                {/* Prominent Thailand Time Box */}
                <div className="rounded-md border border-rule bg-canvas px-3 py-2.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-secondary">
                    <Clock className="w-3.5 h-3.5 text-verified shrink-0" />
                    <span>เวลาไทย (ICT · UTC+7)</span>
                  </div>
                  <p className="text-xs sm:text-[13px] font-semibold text-ink-primary leading-relaxed">
                    {item.thai_time_summary}
                  </p>
                  {(item.reset_at || item.starts_at || item.ends_at) && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-rule/60 text-[11px] text-ink-muted tabular-nums">
                      {item.reset_at && (
                        <span>
                          รีเซ็ต: <strong className="text-ink-secondary">{formatThaiDateTimeCE(item.reset_at)}</strong>
                        </span>
                      )}
                      {item.starts_at && (
                        <span>
                          เริ่ม: <strong className="text-ink-secondary">{formatThaiDateTimeCE(item.starts_at)}</strong>
                        </span>
                      )}
                      {item.ends_at && (
                        <span>
                          สิ้นสุด: <strong className="text-ink-secondary">{formatThaiDateTimeCE(item.ends_at)}</strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Summary & Conditions */}
                <div className={`space-y-1.5 text-ink-secondary leading-relaxed ${BODY_SCALE_CLASS[fontScale]}`}>
                  <p>{item.summary_th}</p>
                  {item.conditions_th && (
                    <p className="text-xs text-ink-muted border-l-2 border-rule-strong pl-2.5">
                      <strong className="text-ink-secondary font-semibold">เงื่อนไข:</strong>{' '}
                      {item.conditions_th}
                    </p>
                  )}
                </div>

                {/* Footer: Plans + Source Verification + Links */}
                <div className="mt-auto pt-3 border-t border-rule/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2 text-ink-muted">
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
                    <span>· {formatThaiDateCE(item.published_at)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {item.source_urls.slice(0, 2).map((src, idx) => {
                      const safeUrl = getSafeExternalUrl(src.url);
                      if (!safeUrl) return null;
                      return (
                        <a
                          key={`${item.id}-src-${idx}`}
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-editorial font-semibold hover:underline"
                        >
                          <span className="truncate max-w-[140px]">{src.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      );
                    })}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
