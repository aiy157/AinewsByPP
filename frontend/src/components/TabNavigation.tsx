import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { PageTabId } from '../types/news';

interface TabNavigationProps {
  activeTab: PageTabId;
  onSelectTab: (tab: PageTabId) => void;
  counts: Record<PageTabId, number>;
  loading?: boolean;
  countScopeNote?: string;
}

const VERIFIED_TABS: Array<{ id: PageTabId; label: string }> = [
  { id: 'overview', label: 'รวมทุกหมวด' },
  { id: 'models_updates', label: 'โมเดล & ระบบ' },
  { id: 'benchmarks_testing', label: 'ผลทดสอบ & วิจัย' },
  { id: 'partnerships_deals', label: 'ดีล & การลงทุน' },
  { id: 'policy_rules', label: 'กฎหมาย & นโยบาย' },
];

export const TabNavigation: React.FC<TabNavigationProps> = ({
  activeTab,
  onSelectTab,
  counts,
  loading = false,
  countScopeNote = 'ยอดรายหมวดของฉบับนี้',
}) => {
  const isRumorActive = activeTab === 'rumor_radar';
  const isCampaignActive = activeTab === 'campaigns_resets';
  const navRef = useRef<HTMLElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollCue = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 6);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 6);
  }, []);

  useEffect(() => {
    updateScrollCue();
    const el = navRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateScrollCue);
      observer.observe(el);
    }
    window.addEventListener('resize', updateScrollCue);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateScrollCue);
    };
  }, [updateScrollCue, loading, counts]);

  const handleScrollBy = (delta: number) => {
    navRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <div className="relative bg-surface border-b border-rule">
      <nav
        ref={navRef}
        onScroll={updateScrollCue}
        aria-label="หมวดหมู่ข่าว"
        className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 md:gap-4 overflow-x-auto no-scrollbar"
      >
        {/* Left: Verified Editorial Beats */}
        <div className="flex items-center gap-0.5 md:gap-1 lg:gap-1.5 shrink-0">
          {VERIFIED_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            const tabCount = counts[tab.id] ?? 0;
            const tabTooltip = `${tab.label}: ${tabCount} ข่าว (${countScopeNote})`;
            return (
              <button
                key={tab.id}
                type="button"
                title={tabTooltip}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelectTab(tab.id)}
                className={`relative h-12 px-2.5 lg:px-3.5 inline-flex items-center gap-1.5 lg:gap-2 text-[13px] lg:text-sm whitespace-nowrap transition-colors ${
                  isActive
                    ? 'font-bold text-ink-primary'
                    : 'font-medium text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <span>{tab.label}</span>
                {loading ? (
                  <span
                    aria-hidden="true"
                    className="w-4 h-3.5 rounded-full bg-subtle animate-pulse"
                  />
                ) : (
                  <span
                    title={tabTooltip}
                    className={`text-[11px] tabular-nums px-1.5 py-0.5 rounded-full ${
                      isActive
                        ? 'bg-editorial text-white dark:text-slate-950 font-semibold'
                        : 'text-ink-muted'
                    }`}
                  >
                    {tabCount}
                  </span>
                )}
                {isActive && (
                  <span className="absolute bottom-0 left-2 right-2 h-[2px] bg-editorial rounded-full" />
                )}
              </button>
            );
          })}
        </div>

        {/* Right: Scope Hint + Dedicated Campaigns/Resets & Rumor Radar Tabs */}
        <div className="flex items-center gap-2 lg:gap-3 shrink-0 pr-8 lg:pr-0">
          {!loading && (
            <span
              title="ตัวเลขบนแต่ละแท็บแสดงยอดข่าวรายหมวดภายใต้ฉบับและตัวกรองค่าย/คำค้นหาปัจจุบัน เพื่อให้สลับดูหมวดอื่นได้สะดวก"
              className="hidden 2xl:inline text-[11px] text-ink-muted whitespace-nowrap"
            >
              {`ตัวเลขแท็บ = ${countScopeNote}`}
            </span>
          )}
          <div className="flex items-center pl-2.5 lg:pl-3 border-l border-rule shrink-0">
            <button
              type="button"
              title={`แคมเปญ & รีเซ็ต Token: ${counts.campaigns_resets ?? 0} รายการ (รวมทั้งหมดไม่แยกวัน)`}
              aria-current={isCampaignActive ? 'page' : undefined}
              onClick={() => onSelectTab('campaigns_resets')}
              className={`relative h-12 px-2 lg:px-3 inline-flex items-center gap-1.5 text-[13px] lg:text-sm whitespace-nowrap transition-colors ${
                isCampaignActive
                  ? 'font-bold text-verified'
                  : 'font-semibold text-verified/85 hover:text-verified'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>โปรฯ & รีเซ็ต Token</span>
              {loading ? (
                <span
                  aria-hidden="true"
                  className="w-4 h-3.5 rounded-full bg-subtle animate-pulse"
                />
              ) : (
                <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded-full bg-verified/15 text-verified font-bold">
                  {counts.campaigns_resets ?? 0}
                </span>
              )}
              {isCampaignActive && (
                <span className="absolute bottom-0 left-2 right-2 h-[2px] bg-verified rounded-full" />
              )}
            </button>
          </div>
          <div className="flex items-center pl-2 lg:pl-2.5 border-l border-rule shrink-0">
            <button
              type="button"
              title={`Rumor Radar: ${counts.rumor_radar ?? 0} ประเด็น (${countScopeNote})`}
              aria-current={isRumorActive ? 'page' : undefined}
              onClick={() => onSelectTab('rumor_radar')}
              className={`relative h-12 px-2 lg:px-3 inline-flex items-center gap-1.5 lg:gap-2 text-[13px] lg:text-sm whitespace-nowrap transition-colors ${
                isRumorActive
                  ? 'font-bold text-rumor'
                  : 'font-semibold text-rumor/85 hover:text-rumor'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Rumor Radar</span>
              {loading ? (
                <span
                  aria-hidden="true"
                  className="w-4 h-3.5 rounded-full bg-rumor-soft animate-pulse"
                />
              ) : (
                <span className="text-[11px] tabular-nums px-1.5 py-0.5 rounded-full bg-rumor-soft text-rumor font-bold">
                  {counts.rumor_radar ?? 0}
                </span>
              )}
              {isRumorActive && (
                <span className="absolute bottom-0 left-2 right-2 h-[2px] bg-rumor rounded-full" />
              )}
            </button>
          </div>
        </div>
      </nav>

      {/* Viewport-agnostic horizontal scroll arrows (shows on mobile, tablet 768px, narrow desktop 853px whenever tabs overflow) */}
      {canScrollLeft && (
        <div className="absolute inset-y-0 left-0 flex items-center pl-1 pr-6 bg-gradient-to-r from-surface via-surface/95 to-transparent">
          <button
            type="button"
            onClick={() => handleScrollBy(-200)}
            aria-label="เลื่อนดูหมวดหมู่ก่อนหน้า"
            className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-rule bg-surface/95 text-ink-secondary shadow-sm hover:text-ink-primary active:scale-95 transition-[color,transform]"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {canScrollRight && (
        <div className="absolute inset-y-0 right-0 flex items-center pl-6 pr-1 bg-gradient-to-l from-surface via-surface/95 to-transparent">
          <button
            type="button"
            onClick={() => handleScrollBy(200)}
            aria-label="เลื่อนดูหมวดหมู่ถัดไป"
            className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-rule bg-surface/95 text-ink-secondary shadow-sm hover:text-ink-primary active:scale-95 transition-[color,transform]"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
