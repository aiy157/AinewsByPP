import React, { useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import {
  ALL_COMPANIES,
  CompanyTag,
  CycleFilter,
  DayOption,
  SortOrder,
  ViewMode,
} from '../types/news';
import { SearchScope } from '../lib/editorialUtils';
import { EditorialSelect, EditorialSelectOption } from './EditorialSelect';

export interface WeekOption {
  id: string;
  label: string;
  shortLabel: string;
  compactLabel: string;
  count: number;
}

interface FilterBarProps {
  loading?: boolean;
  archiveHydrating?: boolean;
  showOnlyBookmarked: boolean;
  isGlobalSearchActive: boolean;
  totalArchiveCount: number;
  totalArchiveDays: number;
  viewMode: ViewMode;
  onSelectViewMode: (mode: ViewMode) => void;
  availableDays: DayOption[];
  selectedDay: string;
  onSelectDay: (day: string) => void;
  availableWeeks: WeekOption[];
  selectedWeek: string;
  onSelectWeek: (week: string) => void;
  selectedCycle: CycleFilter;
  onSelectCycle: (cycle: CycleFilter) => void;
  sortOrder: SortOrder;
  onSelectSortOrder: (order: SortOrder) => void;
  selectedCompany: CompanyTag | 'ALL';
  onSelectCompany: (company: CompanyTag | 'ALL') => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searchScope: SearchScope;
  onSearchScopeChange: (scope: SearchScope) => void;
  companyCounts: Record<string, number>;
}

const VIEW_MODES: Array<{ id: ViewMode; label: string }> = [
  { id: 'daily', label: 'รายวัน' },
  { id: 'weekly', label: 'รายสัปดาห์' },
  { id: 'all', label: 'ทั้งหมด' },
];

const CYCLES: Array<{ id: CycleFilter; label: string; shortLabel: string }> = [
  { id: 'all', label: 'รวมทั้งสัปดาห์', shortLabel: 'ทั้งสัปดาห์' },
  { id: 'midweek', label: 'ต้นสัปดาห์ (จ.–พฤ.)', shortLabel: 'จ.–พฤ.' },
  { id: 'weekend', label: 'ปลายสัปดาห์ (ศ.–อา.)', shortLabel: 'ศ.–อา.' },
];

const SORT_OPTIONS: Array<{ id: SortOrder; label: string }> = [
  { id: 'latest', label: 'ล่าสุดก่อน' },
  { id: 'importance', label: 'สำคัญสุดก่อน' },
];

export const FilterBar: React.FC<FilterBarProps> = ({
  loading = false,
  archiveHydrating = false,
  showOnlyBookmarked,
  isGlobalSearchActive,
  totalArchiveCount,
  totalArchiveDays,
  viewMode,
  onSelectViewMode,
  availableDays,
  selectedDay,
  onSelectDay,
  availableWeeks,
  selectedWeek,
  onSelectWeek,
  selectedCycle,
  onSelectCycle,
  sortOrder,
  onSelectSortOrder,
  selectedCompany,
  onSelectCompany,
  searchQuery,
  onSearchChange,
  searchScope,
  onSearchScopeChange,
  companyCounts,
}) => {
  // Collapse secondary filters (Sort, Weekly Cycle, Company Chips) on mobile by default
  // so Lead Briefing appears immediately above the fold on 375x812 screens
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [showZeroCountCompanies, setShowZeroCountCompanies] = useState(false);

  const activeCompanies = ALL_COMPANIES.filter(
    (c) => loading || (companyCounts[c] ?? 0) > 0 || selectedCompany === c
  );
  const zeroCompanies = ALL_COMPANIES.filter(
    (c) => !loading && (companyCounts[c] ?? 0) === 0 && selectedCompany !== c
  );
  const visibleCompanies = showZeroCountCompanies
    ? ALL_COMPANIES
    : activeCompanies;

  const activeMobileFilterCount =
    (selectedCompany !== 'ALL' ? 1 : 0) +
    (sortOrder !== 'latest' ? 1 : 0) +
    (viewMode === 'weekly' && selectedCycle !== 'all' ? 1 : 0);

  // While Phase-2 archive is hydrating, the oldest loaded day/week straddles the 24-row boundary
  // and holds only a partial count; show "กำลังโหลด..." until full archive arrives.
  const dayOptions: EditorialSelectOption[] = availableDays.map((day, idx) => {
    const isPartialBoundary =
      archiveHydrating && idx === availableDays.length - 1;
    const countLabel = isPartialBoundary ? 'กำลังโหลด...' : `${day.count} ข่าว`;
    return {
      value: day.key,
      label: day.label,
      badge: idx === 0 ? `ล่าสุด · ${countLabel}` : countLabel,
    };
  });

  const weekOptions: EditorialSelectOption[] = availableWeeks.map(
    (week, idx) => {
      const isPartialBoundary =
        archiveHydrating && idx === availableWeeks.length - 1;
      const countLabel = isPartialBoundary
        ? 'กำลังโหลด...'
        : `${week.count} ข่าว`;
      return {
        value: week.id,
        label: week.shortLabel,
        compactLabel: isPartialBoundary
          ? `${week.compactLabel} (…)`: week.compactLabel,
        badge: idx === 0 ? `ล่าสุด · ${countLabel}` : countLabel,
      };
    }
  );

  const hasSearchText = searchQuery.trim().length > 0;
  const companyTagSum = ALL_COMPANIES.reduce(
    (sum, c) => sum + (companyCounts[c] ?? 0),
    0
  );

  return (
    <section
      aria-label="ตัวกรองข่าว"
      className="pb-3.5 sm:pb-4 border-b border-rule space-y-2.5 sm:space-y-3"
    >
      {/* Row 1: Primary Mode, Period Selector, Mobile Drawer Toggle, Desktop Sort & Search */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-2 sm:gap-2.5 flex-wrap">
        {/* Compact Mobile Row 1A: Mode stacked cleanly above Period on <sm (zero 140px truncation) */}
        {!showOnlyBookmarked && (
          <div className="order-1 flex flex-col sm:flex-row sm:flex-nowrap items-stretch sm:items-center gap-1.5 sm:gap-2 w-full lg:w-auto">
            {/* Primary 3-Mode Switcher: Daily vs Weekly vs All Archive */}
            <div
              className={`grid grid-cols-3 w-full sm:w-auto sm:inline-flex min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule shrink-0 overflow-hidden transition-opacity ${
                isGlobalSearchActive && viewMode !== 'all' ? 'opacity-65' : ''
              }`}
              role="group"
              aria-label="เลือกระบบการแสดงข่าว รายวัน รายสัปดาห์ หรือทั้งหมด"
            >
              {VIEW_MODES.map((mode) => {
                const active = viewMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectViewMode(mode.id)}
                    className={`h-11 sm:h-full px-2 sm:px-3 text-xs sm:rounded transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-ink-primary text-canvas font-semibold shadow-sm'
                        : 'text-ink-secondary hover:text-ink-primary font-medium'
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>

            {/* Custom Single-Line Period Dropdown (no wrapper opacity so listbox z-50 stays solid!) */}
            <div className="w-full sm:flex-none sm:w-64 lg:w-[290px] shrink-0">
              {loading ? (
                <div
                  aria-hidden="true"
                  className="w-full h-11 sm:h-9 rounded-md border border-rule bg-subtle animate-pulse"
                />
              ) : viewMode === 'all' ? (
                <div
                  aria-label="ขอบเขตการแสดงข่าว"
                  className="w-full h-11 sm:h-9 px-3 rounded-md border border-rule bg-subtle/60 text-xs text-ink-secondary flex items-center justify-between gap-2 min-w-0"
                >
                  <span className="font-medium text-ink-primary whitespace-nowrap">
                    คลังข่าวทั้งหมด
                  </span>
                  <span className="text-[11px] text-ink-muted tabular-nums whitespace-nowrap shrink-0">
                    {archiveHydrating
                      ? 'กำลังโหลด...'
                      : `${totalArchiveCount} ข่าว · ${totalArchiveDays} วัน`}
                  </span>
                </div>
              ) : viewMode === 'daily' ? (
                <EditorialSelect
                  value={selectedDay}
                  options={dayOptions}
                  onChange={onSelectDay}
                  ariaLabel="เลือกวันที่"
                  placeholder="เลือกวันที่"
                  muted={isGlobalSearchActive}
                  overrideDisplayLabel={
                    isGlobalSearchActive ? 'ค้นหาทุกวัน (ทั้งคลัง)' : undefined
                  }
                  footerNote={
                    archiveHydrating ? 'กำลังโหลดวันย้อนหลังเพิ่มเติม...' : undefined
                  }
                />
              ) : (
                <EditorialSelect
                  value={selectedWeek}
                  options={weekOptions}
                  onChange={onSelectWeek}
                  ariaLabel="เลือกสัปดาห์"
                  placeholder="เลือกสัปดาห์"
                  muted={isGlobalSearchActive}
                  overrideDisplayLabel={
                    isGlobalSearchActive ? 'ค้นหาทุกสัปดาห์ (ทั้งคลัง)' : undefined
                  }
                  footerNote={
                    archiveHydrating ? 'กำลังโหลดสัปดาห์ย้อนหลังเพิ่มเติม...' : undefined
                  }
                />
              )}
            </div>
          </div>
        )}

        {/* Cycle Segmented Control (appears BELOW search/toggle on mobile so thumb target never jumps!) */}
        {!showOnlyBookmarked && viewMode === 'weekly' && (
          <div
            className={`order-3 lg:order-2 ${
              mobileFiltersOpen ? 'flex' : 'hidden sm:inline-flex'
            } flex-wrap sm:flex-nowrap min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule shrink-0 self-start max-w-full overflow-hidden transition-opacity ${
              isGlobalSearchActive ? 'opacity-65' : ''
            }`}
            role="group"
            aria-label="เลือกช่วงของสัปดาห์"
          >
            {CYCLES.map((cycle) => {
              const active = selectedCycle === cycle.id;
              return (
                <button
                  key={cycle.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectCycle(cycle.id)}
                  className={`flex-1 sm:flex-none h-11 sm:h-full px-2.5 text-xs font-medium sm:rounded transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-surface text-ink-primary font-semibold shadow-sm'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <span className="sm:hidden">{cycle.shortLabel}</span>
                  <span className="hidden sm:inline">{cycle.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Sort Order Segmented Control (appears BELOW search/toggle on mobile!) */}
        <div
          className={`order-4 lg:order-3 ${
            mobileFiltersOpen || showOnlyBookmarked
              ? 'inline-flex'
              : 'hidden sm:inline-flex'
          } min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule shrink-0 self-start overflow-hidden`}
          role="group"
          aria-label="เรียงลำดับข่าว"
        >
          {SORT_OPTIONS.map((opt) => {
            const active = sortOrder === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectSortOrder(opt.id)}
                className={`h-11 sm:h-full px-3 sm:px-2.5 text-xs font-medium sm:rounded transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-surface text-ink-primary font-semibold shadow-sm'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Search Input + Inline Scope Toggle + Mobile Drawer Toggle (order-2 on mobile keeps toggle anchored!) */}
        <div className="order-2 lg:order-4 flex items-center gap-1.5 flex-1 min-w-[200px] w-full lg:w-auto">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              inputMode="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="ค้นหาข่าว โมเดล บริษัท..."
              aria-label="ค้นหาข่าวในคลังทั้งหมด"
              className="w-full h-11 sm:h-9 pl-8 pr-9 text-xs rounded-md border border-rule bg-surface text-ink-primary placeholder:text-ink-muted focus:outline-none focus:border-editorial transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="ล้างคำค้นหา"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-8 h-8 sm:w-6 sm:h-6 text-ink-muted hover:text-ink-primary rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Inline Search Scope Switcher directly beside Search box (hidden in All Archive mode) */}
          {hasSearchText && !showOnlyBookmarked && viewMode !== 'all' && (
            <div
              className="inline-flex min-h-[44px] sm:min-h-0 sm:h-9 p-0 sm:p-0.5 rounded-md bg-subtle border border-rule shrink-0 overflow-hidden"
              role="group"
              aria-label="ขอบเขตการค้นหา"
            >
              <button
                type="button"
                aria-pressed={searchScope === 'all'}
                onClick={() => onSearchScopeChange('all')}
                className={`h-11 sm:h-full px-2.5 text-[11px] font-semibold sm:rounded transition-colors whitespace-nowrap ${
                  searchScope === 'all'
                    ? 'bg-editorial text-white dark:text-slate-950'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                ทั้งคลัง
              </button>
              <button
                type="button"
                aria-pressed={searchScope === 'period'}
                onClick={() => onSearchScopeChange('period')}
                className={`h-11 sm:h-full px-2.5 text-[11px] font-semibold sm:rounded transition-colors whitespace-nowrap ${
                  searchScope === 'period'
                    ? 'bg-editorial text-white dark:text-slate-950'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                ฉบับนี้
              </button>
            </div>
          )}
          {/* Mobile-only Expandable Secondary Filter Drawer Toggle (inline beside Search = 1 compact row) */}
          {!showOnlyBookmarked && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((prev) => !prev)}
              aria-expanded={mobileFiltersOpen}
              aria-label="เปิดหรือซ่อนตัวกรองเพิ่มเติม"
              className={`sm:hidden inline-flex items-center justify-center gap-1.5 h-11 px-3 rounded-md border text-xs font-semibold shrink-0 transition-colors ${
                mobileFiltersOpen || activeMobileFilterCount > 0
                  ? 'border-editorial bg-editorial-soft text-editorial'
                  : 'border-rule bg-surface text-ink-secondary'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>ตัวกรอง</span>
              {activeMobileFilterCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-editorial text-white dark:text-slate-950 text-[10px] leading-none tabular-nums">
                  {activeMobileFilterCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Company / Source Tag Filter Strip (all companies visible with accessible disabled contrast) */}
      <div
        className={`${
          mobileFiltersOpen ? 'flex' : 'hidden sm:flex'
        } flex-wrap items-center gap-1.5`}
        role="group"
        aria-label="กรองตามองค์กรหรือกลุ่มเทคโนโลยี"
      >
        <button
          type="button"
          aria-pressed={selectedCompany === 'ALL'}
          title="จำนวนข่าวไม่ซ้ำทั้งหมด (ข่าว 1 ชิ้นอาจมีมากกว่า 1 แท็กค่าย ผลรวมรายค่ายจึงอาจมากกว่ายอดรวม)"
          onClick={() => onSelectCompany('ALL')}
          className={`min-h-[44px] sm:min-h-0 sm:h-7 px-3 sm:px-2.5 rounded-full text-xs transition-colors border ${
            selectedCompany === 'ALL'
              ? 'bg-ink-primary text-canvas border-ink-primary font-semibold'
              : 'bg-surface text-ink-secondary border-rule hover:border-rule-strong hover:text-ink-primary'
          }`}
        >
          ทั้งหมด
          {!loading && (
            <span className="tabular-nums opacity-80 ml-1">
              {companyCounts['ALL'] ?? 0}
            </span>
          )}
        </button>

        {visibleCompanies.map((company) => {
          const count = companyCounts[company] ?? 0;
          const isSelected = selectedCompany === company;
          const isDisabled = !loading && count === 0 && !isSelected;

          return (
            <button
              key={company}
              type="button"
              disabled={isDisabled}
              aria-pressed={isSelected}
              title={
                isDisabled
                  ? `ยังไม่มีข่าว ${company} ในรายการที่เลือก`
                  : `กรองเฉพาะข่าว ${company} (ข่าว 1 ชิ้นอาจอยู่ได้หลายแท็ก)`
              }
              onClick={() => onSelectCompany(company)}
              className={`min-h-[44px] sm:min-h-0 sm:h-7 px-3 sm:px-2.5 rounded-full text-xs transition-colors border ${
                isSelected
                  ? 'bg-ink-primary text-canvas border-ink-primary font-semibold'
                  : isDisabled
                  ? 'bg-subtle/75 text-ink-muted border-dashed border-rule-strong cursor-not-allowed'
                  : 'bg-surface text-ink-secondary border-rule hover:border-rule-strong hover:text-ink-primary'
              }`}
            >
              {company}
              {!loading && (
                <span className="tabular-nums ml-1">{count}</span>
              )}
            </button>
          );
        })}

        {!loading && zeroCompanies.length > 0 && (
          <button
            type="button"
            onClick={() => setShowZeroCountCompanies((prev) => !prev)}
            className="min-h-[44px] sm:min-h-0 sm:h-7 px-2.5 rounded-full text-[11px] font-medium border border-dashed border-rule-strong text-ink-muted hover:text-ink-primary transition-colors"
          >
            {showZeroCountCompanies
              ? 'ซ่อนค่ายที่ไม่มีข่าว'
              : `ค่ายอื่น (+${zeroCompanies.length})`}
          </button>
        )}

        {!loading && companyTagSum > (companyCounts['ALL'] ?? 0) && (
          <span
            title="ข่าว 1 ชิ้นสามารถติดแท็กได้มากกว่า 1 ค่าย เช่น OpenAI และ Open-Source"
            className="text-[11px] text-ink-muted ml-1 hidden sm:inline"
          >
            (1 ข่าวอาจมีหลายแท็ก)
          </span>
        )}
      </div>
    </section>
  );
};
