import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  Inbox,
  Newspaper,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  ALL_COMPANIES,
  CampaignTypeFilter,
  CompanyTag,
  CycleFilter,
  DayOption,
  NewsItem,
  PageTabId,
  SortOrder,
  TokenCampaignItem,
  VERIFIED_CATEGORIES,
  ViewMode,
} from './types/news';
import {
  fetchInitialNewsItems,
  fetchRemainingArchiveItems,
  fetchTokenCampaigns,
} from './lib/supabase';
import {
  buildArticleHref,
  buildUrlFromState,
  formatCompactWeekLabelCE,
  formatShortWeekLabelCE,
  formatThaiDateCE,
  formatWeekLabelCE,
  getCampaignLiveStatus,
  getIsoWeekAndCycleFromDayKey,
  getItemPublishedCycle,
  getItemPublishedDay,
  getItemPublishedWeekId,
  getNewsTrustInfo,
  matchesSearchTokens,
  normalizeSearchTokens,
  parseTimestamp,
  parseUrlState,
  SearchScope,
} from './lib/editorialUtils';
import { Header } from './components/Header';
import { FilterBar, WeekOption } from './components/FilterBar';
import { TabNavigation } from './components/TabNavigation';
import { FontScale, NewsCard } from './components/NewsCard';
import { ReaderModal } from './components/ReaderModal';
import { BroadsheetSkeleton } from './components/BroadsheetSkeleton';
import { FooterInfoModal, FooterInfoTab } from './components/FooterInfoModal';
import { CampaignsView } from './components/CampaignsView';

function safeGetStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / strict privacy mode errors gracefully
  }
}

export const App: React.FC = () => {
  // Parse initial URL state once: URL Query > localStorage > Default
  const initialUrlState = useMemo(() => {
    const savedMode = safeGetStorage('ainews_view_mode');
    const fallbackMode: ViewMode =
      savedMode === 'weekly' || savedMode === 'daily' || savedMode === 'all'
        ? savedMode
        : 'daily';
    return parseUrlState(window.location.search, fallbackMode);
  }, []);

  // 1. Theme State: Archival Paper Light default, atomic 1-frame switch (zero transition desync)
  const [isDark, setIsDark] = useState<boolean>(() => {
    const saved = safeGetStorage('ainews_theme_v2');
    return saved ? saved === 'dark' : false;
  });

  const themeRafRef = useRef<{ raf1: number | null; raf2: number | null }>({
    raf1: null,
    raf2: null,
  });

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (themeRafRef.current.raf1 !== null) {
      window.cancelAnimationFrame(themeRafRef.current.raf1);
      themeRafRef.current.raf1 = null;
    }
    if (themeRafRef.current.raf2 !== null) {
      window.cancelAnimationFrame(themeRafRef.current.raf2);
      themeRafRef.current.raf2 = null;
    }

    // Suppress all CSS color/background transitions for the toggle frame so every surface & text flips atomically
    root.classList.add('theme-switching');
    if (isDark) {
      root.classList.add('dark');
      safeSetStorage('ainews_theme_v2', 'dark');
    } else {
      root.classList.remove('dark');
      safeSetStorage('ainews_theme_v2', 'light');
    }

    // Force synchronous style recalc while transitions are disabled so new CSS custom properties commit immediately
    void window.getComputedStyle(root).color;
    void root.offsetHeight;

    themeRafRef.current.raf1 = window.requestAnimationFrame(() => {
      themeRafRef.current.raf1 = null;
      themeRafRef.current.raf2 = window.requestAnimationFrame(() => {
        themeRafRef.current.raf2 = null;
        root.classList.remove('theme-switching');
      });
    });

    return () => {
      if (themeRafRef.current.raf1 !== null) {
        window.cancelAnimationFrame(themeRafRef.current.raf1);
        themeRafRef.current.raf1 = null;
      }
      if (themeRafRef.current.raf2 !== null) {
        window.cancelAnimationFrame(themeRafRef.current.raf2);
        themeRafRef.current.raf2 = null;
      }
    };
  }, [isDark]);

  // 2. Reading Preferences & Bookmarks
  const [fontScale, setFontScale] = useState<FontScale>(() => {
    const saved = safeGetStorage('ainews_font_scale');
    return saved === 'normal' || saved === 'large' || saved === 'xlarge'
      ? saved
      : 'normal';
  });

  useEffect(() => {
    safeSetStorage('ainews_font_scale', fontScale);
  }, [fontScale]);

  const [readerItem, setReaderItem] = useState<NewsItem | null>(null);
  const [pendingNewsSlug, setPendingNewsSlug] = useState<string | null>(
    initialUrlState.newsSlug
  );
  const [missingNewsNotice, setMissingNewsNotice] = useState<string | null>(
    null
  );
  const [footerInfoTab, setFooterInfoTab] = useState<FooterInfoTab | null>(
    null
  );
  const [showOnlyBookmarked, setShowOnlyBookmarked] = useState<boolean>(
    initialUrlState.saved
  );

  const [bookmarkedIds, setBookmarkedIds] = useState<string[]>(() => {
    try {
      const raw = safeGetStorage('ainews_bookmarks');
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === 'string')
        : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    safeSetStorage('ainews_bookmarks', JSON.stringify(bookmarkedIds));
  }, [bookmarkedIds]);

  const handleToggleBookmark = useCallback((id: string) => {
    setBookmarkedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }, []);

  // 3. Data State (2-Phase Progressive Fetch: fast initial edition + silent archive hydration + campaigns)
  const [allNews, setAllNews] = useState<NewsItem[]>([]);
  const [tokenCampaigns, setTokenCampaigns] = useState<TokenCampaignItem[]>([]);
  const [campaignsTableMissing, setCampaignsTableMissing] = useState<boolean>(false);
  const [dataSource, setDataSource] = useState<'supabase' | 'mock'>('mock');
  const [statusNotice, setStatusNotice] = useState<string | undefined>(
    undefined
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [archiveHydrating, setArchiveHydrating] = useState<boolean>(false);

  // 4. Filter, Search, Sort & Tab States (URL-synchronized)
  const [viewMode, setViewMode] = useState<ViewMode>(initialUrlState.viewMode);
  const [selectedDay, setSelectedDay] = useState<string>(initialUrlState.day);
  const [selectedWeek, setSelectedWeek] = useState<string>(
    initialUrlState.week
  );
  const [selectedCycle, setSelectedCycle] = useState<CycleFilter>(
    initialUrlState.cycle
  );
  const [sortOrder, setSortOrder] = useState<SortOrder>(
    initialUrlState.sortOrder
  );
  const [selectedCompany, setSelectedCompany] = useState<CompanyTag | 'ALL'>(
    initialUrlState.company
  );
  const [searchQuery, setSearchQuery] = useState<string>(initialUrlState.q);
  const [searchScope, setSearchScope] = useState<SearchScope>(
    initialUrlState.searchScope
  );
  const [activeTab, setActiveTab] = useState<PageTabId>(initialUrlState.tab);
  const [campaignTypeFilter, setCampaignTypeFilter] =
    useState<CampaignTypeFilter>(initialUrlState.campaignType);
  const [visibleLimit, setVisibleLimit] = useState<number>(30);
  const [visibleRumorLimit, setVisibleRumorLimit] = useState<number>(15);

  const navSourceRef = useRef<'init' | 'push' | 'replace' | 'pop'>('init');
  const loadGenRef = useRef<number>(0);

  useEffect(() => {
    safeSetStorage('ainews_view_mode', viewMode);
  }, [viewMode]);

  useEffect(() => {
    setVisibleLimit(30);
    setVisibleRumorLimit(15);
  }, [
    viewMode,
    activeTab,
    selectedCompany,
    sortOrder,
    searchQuery,
    showOnlyBookmarked,
    selectedDay,
    selectedWeek,
    selectedCycle,
  ]);

  const loadData = useCallback(async () => {
    const gen = ++loadGenRef.current;
    setLoading(true);
    setArchiveHydrating(false);

    const [initial, campaignsRes] = await Promise.all([
      fetchInitialNewsItems(),
      fetchTokenCampaigns(),
    ]);
    if (loadGenRef.current !== gen) return;

    setAllNews(initial.items);
    setDataSource(initial.source);
    setStatusNotice(initial.errorMessage);
    setTokenCampaigns(campaignsRes.items);
    setCampaignsTableMissing(Boolean(campaignsRes.tableMissing));

    const initialDays = Array.from(
      new Set(initial.items.map((i) => getItemPublishedDay(i)).filter(Boolean))
    )
      .sort()
      .reverse();
    if (initialDays.length > 0) {
      setSelectedDay((prev) => {
        if (prev && initialDays.includes(prev)) return prev;
        // Preserve URL-requested older date while Phase-2 archive is hydrating
        if (prev && initial.hasMoreArchive) return prev;
        return initialDays[0];
      });
    }

    const initialWeeks = Array.from(
      new Set(initial.items.map((i) => getItemPublishedWeekId(i)).filter(Boolean))
    )
      .sort()
      .reverse();
    if (initialWeeks.length > 0) {
      setSelectedWeek((prev) => {
        if (prev && initialWeeks.includes(prev)) return prev;
        if (prev && initial.hasMoreArchive) return prev;
        return initialWeeks[0];
      });
    }

    setLoading(false);

    // Phase 2: Silently hydrate remaining archive rows in the background
    if (initial.hasMoreArchive && initial.source === 'supabase') {
      setArchiveHydrating(true);
      const older = await fetchRemainingArchiveItems(initial.items.length);
      if (loadGenRef.current !== gen) return;

      if (older.length > 0) {
        setAllNews((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          const merged = [...prev];
          for (const item of older) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
      }
      setArchiveHydrating(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Derived Day & Week lists — 100% grounded in published_at in Asia/Bangkok (single source of truth)
  const availableDays = useMemo<DayOption[]>(() => {
    const countMap = new Map<string, number>();
    for (const item of allNews) {
      const key = getItemPublishedDay(item);
      if (!key) continue;
      countMap.set(key, (countMap.get(key) ?? 0) + 1);
    }
    return Array.from(countMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, count]) => ({
        key,
        label: formatThaiDateCE(key),
        count,
      }));
  }, [allNews]);

  const availableWeeks = useMemo<WeekOption[]>(() => {
    const countMap = new Map<string, number>();
    for (const item of allNews) {
      const weekId = getItemPublishedWeekId(item);
      if (!weekId) continue;
      countMap.set(weekId, (countMap.get(weekId) ?? 0) + 1);
    }
    return Array.from(countMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([id, count]) => ({
        id,
        label: formatWeekLabelCE(id),
        shortLabel: formatShortWeekLabelCE(id),
        compactLabel: formatCompactWeekLabelCE(id),
        count,
      }));
  }, [allNews]);

  const latestDay = availableDays[0]?.key ?? '';
  const latestWeek = availableWeeks[0]?.id ?? '';

  // Once archive hydration finishes, validate URL-requested day/week fallback cleanly
  useEffect(() => {
    if (loading || archiveHydrating) return;
    if (availableDays.length > 0) {
      const validDayKeys = new Set(availableDays.map((d) => d.key));
      if (!selectedDay || !validDayKeys.has(selectedDay)) {
        setSelectedDay(availableDays[0].key);
      }
    }
    if (availableWeeks.length > 0) {
      const validWeekIds = new Set(availableWeeks.map((w) => w.id));
      if (!selectedWeek || !validWeekIds.has(selectedWeek)) {
        setSelectedWeek(availableWeeks[0].id);
      }
    }
  }, [
    loading,
    archiveHydrating,
    availableDays,
    availableWeeks,
    selectedDay,
    selectedWeek,
  ]);

  // Open deep-linked article (?news=<slug>) or show clear notice & clean URL if invalid
  useEffect(() => {
    if (!pendingNewsSlug || allNews.length === 0) return;
    const match = allNews.find(
      (item) =>
        item.cluster_slug === pendingNewsSlug || item.id === pendingNewsSlug
    );
    if (match) {
      setReaderItem(match);
      setMissingNewsNotice(null);
      setPendingNewsSlug(null);
    } else if (!loading && !archiveHydrating) {
      setMissingNewsNotice(
        'ไม่พบบทความตามลิงก์ที่ระบุ หรือบทความอาจถูกนำออกจากระบบแล้ว'
      );
      navSourceRef.current = 'replace';
      setPendingNewsSlug(null);
    }
  }, [pendingNewsSlug, allNews, loading, archiveHydrating]);

  // Browser Back / Forward navigation handler
  useEffect(() => {
    const handlePopState = () => {
      navSourceRef.current = 'pop';
      const parsed = parseUrlState(window.location.search, 'daily');
      setViewMode(parsed.viewMode);
      if (parsed.day) {
        setSelectedDay(parsed.day);
      } else if (latestDay) {
        setSelectedDay(latestDay);
      }
      if (parsed.week) {
        setSelectedWeek(parsed.week);
      } else if (latestWeek) {
        setSelectedWeek(latestWeek);
      }
      setSelectedCycle(parsed.cycle);
      setSortOrder(parsed.sortOrder);
      setSearchScope(parsed.searchScope);
      setActiveTab(parsed.tab);
      setCampaignTypeFilter(parsed.campaignType);
      setSelectedCompany(parsed.company);
      setSearchQuery(parsed.q);
      setShowOnlyBookmarked(parsed.saved);

      if (parsed.newsSlug) {
        const match = allNews.find(
          (i) => i.cluster_slug === parsed.newsSlug || i.id === parsed.newsSlug
        );
        if (match) {
          setReaderItem(match);
          setPendingNewsSlug(null);
        } else {
          setPendingNewsSlug(parsed.newsSlug);
        }
      } else {
        setReaderItem(null);
        setPendingNewsSlug(null);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [allNews, latestDay, latestWeek]);

  // Synchronize view state to URL query string & Browser History stack
  useEffect(() => {
    if (loading) return;
    const nextUrl = buildUrlFromState(
      {
        viewMode,
        day: selectedDay,
        week: selectedWeek,
        cycle: selectedCycle,
        sortOrder,
        searchScope,
        tab: activeTab,
        campaignType: campaignTypeFilter,
        company: selectedCompany,
        q: searchQuery,
        saved: showOnlyBookmarked,
        newsSlug: readerItem?.cluster_slug ?? pendingNewsSlug,
      },
      latestDay,
      latestWeek
    );
    const currentUrl = window.location.pathname + window.location.search;
    const mode = navSourceRef.current;
    navSourceRef.current = 'replace';

    if (nextUrl === currentUrl || mode === 'pop') return;

    try {
      if (mode === 'push') {
        window.history.pushState(null, '', nextUrl);
      } else {
        window.history.replaceState(null, '', nextUrl);
      }
    } catch {
      // Ignore history API restrictions in embedded frames
    }
  }, [
    loading,
    viewMode,
    selectedDay,
    selectedWeek,
    selectedCycle,
    sortOrder,
    searchScope,
    activeTab,
    campaignTypeFilter,
    selectedCompany,
    searchQuery,
    showOnlyBookmarked,
    readerItem,
    pendingNewsSlug,
    latestDay,
    latestWeek,
  ]);

  // Navigation action wrappers (clear stale missing-article banner whenever navigating)
  const handleSelectViewMode = useCallback(
    (mode: ViewMode) => {
      navSourceRef.current = 'push';
      setMissingNewsNotice(null);
      if (mode === 'weekly' && selectedDay) {
        const weekFromDay = getIsoWeekAndCycleFromDayKey(selectedDay)?.weekId;
        if (weekFromDay && availableWeeks.some((w) => w.id === weekFromDay)) {
          setSelectedWeek(weekFromDay);
        }
      }
      setViewMode(mode);
    },
    [availableWeeks, selectedDay]
  );

  const handleSelectDay = useCallback((day: string) => {
    navSourceRef.current = 'push';
    setMissingNewsNotice(null);
    setSelectedDay(day);
  }, []);

  const handleSelectWeek = useCallback((week: string) => {
    navSourceRef.current = 'push';
    setMissingNewsNotice(null);
    setSelectedWeek(week);
  }, []);

  const handleSelectCycle = useCallback((cycle: CycleFilter) => {
    navSourceRef.current = 'push';
    setMissingNewsNotice(null);
    setSelectedCycle(cycle);
  }, []);

  const handleSelectSortOrder = useCallback((order: SortOrder) => {
    navSourceRef.current = 'push';
    setSortOrder(order);
  }, []);

  const handleSelectSearchScope = useCallback((scope: SearchScope) => {
    navSourceRef.current = 'push';
    setSearchScope(scope);
  }, []);

  const handleSelectTab = useCallback((tab: PageTabId) => {
    navSourceRef.current = 'push';
    setMissingNewsNotice(null);
    if (tab === 'campaigns_resets') {
      setShowOnlyBookmarked(false);
    }
    setActiveTab(tab);
  }, []);

  const handleSelectCampaignType = useCallback((ctype: CampaignTypeFilter) => {
    navSourceRef.current = 'push';
    setCampaignTypeFilter(ctype);
  }, []);

  const handleSelectCompany = useCallback((company: CompanyTag | 'ALL') => {
    navSourceRef.current = 'push';
    setMissingNewsNotice(null);
    setSelectedCompany(company);
  }, []);

  const handleSearchChange = useCallback((q: string) => {
    navSourceRef.current = 'replace';
    setMissingNewsNotice(null);
    setSearchQuery(q);
  }, []);

  const handleToggleShowOnlyBookmarked = useCallback(() => {
    navSourceRef.current = 'push';
    setMissingNewsNotice(null);
    setShowOnlyBookmarked((prev) => {
      const next = !prev;
      if (next) {
        setActiveTab('overview');
        setSelectedCompany('ALL');
      }
      return next;
    });
  }, []);

  const handleOpenReader = useCallback((item: NewsItem) => {
    navSourceRef.current = 'push';
    setPendingNewsSlug(null);
    setMissingNewsNotice(null);
    setReaderItem(item);
  }, []);

  const handleCloseReader = useCallback(() => {
    navSourceRef.current = 'push';
    setPendingNewsSlug(null);
    setReaderItem(null);
  }, []);

  const handleSwitchReaderStory = useCallback((item: NewsItem) => {
    navSourceRef.current = 'replace';
    setPendingNewsSlug(null);
    setReaderItem(item);
  }, []);

  // Valid bookmarked IDs existing in loaded dataset
  const activeBookmarkedCount = useMemo(() => {
    if (allNews.length === 0) return 0;
    const validIdSet = new Set(allNews.map((item) => item.id));
    return bookmarkedIds.filter((id) => validIdSet.has(id)).length;
  }, [allNews, bookmarkedIds]);

  const searchTokens = useMemo(
    () => normalizeSearchTokens(searchQuery),
    [searchQuery]
  );
  const isSearchActive = searchTokens.length > 0;
  const isGlobalSearchActive =
    isSearchActive && searchScope === 'all' && !showOnlyBookmarked;

  // ============================================================================
  // SINGLE SOURCE OF TRUTH FILTERING & COUNTS (100% Asia/Bangkok published_at)
  // ============================================================================

  const itemsInCurrentScope = useMemo(() => {
    return allNews.filter((item) => {
      if (showOnlyBookmarked) {
        if (!bookmarkedIds.includes(item.id)) return false;
      } else if (!isGlobalSearchActive && viewMode !== 'all') {
        if (viewMode === 'daily') {
          if (selectedDay && getItemPublishedDay(item) !== selectedDay) {
            return false;
          }
        } else {
          if (selectedWeek && getItemPublishedWeekId(item) !== selectedWeek) {
            return false;
          }
          if (
            selectedCycle !== 'all' &&
            getItemPublishedCycle(item) !== selectedCycle
          ) {
            return false;
          }
        }
      }

      if (isSearchActive && !matchesSearchTokens(item, searchTokens)) {
        return false;
      }

      return true;
    });
  }, [
    allNews,
    showOnlyBookmarked,
    bookmarkedIds,
    isGlobalSearchActive,
    viewMode,
    selectedDay,
    selectedWeek,
    selectedCycle,
    isSearchActive,
    searchTokens,
  ]);

  const itemsInScopeForActiveTab = useMemo(() => {
    if (activeTab === 'overview') return itemsInCurrentScope;
    if (activeTab === 'rumor_radar') {
      return itemsInCurrentScope.filter((i) => i.status === 'rumor');
    }
    return itemsInCurrentScope.filter(
      (i) => i.status === 'verified' && i.category === activeTab
    );
  }, [itemsInCurrentScope, activeTab]);

  const companyCounts = useMemo(() => {
    const counts: Record<string, number> = {
      ALL: itemsInScopeForActiveTab.length,
    };
    for (const c of ALL_COMPANIES) {
      counts[c] = 0;
    }
    for (const item of itemsInScopeForActiveTab) {
      for (const tag of item.company_tags) {
        counts[tag] = (counts[tag] ?? 0) + 1;
      }
    }
    return counts;
  }, [itemsInScopeForActiveTab]);

  const filteredAndSortedItems = useMemo(() => {
    const matched = itemsInCurrentScope.filter((item) => {
      if (selectedCompany === 'ALL') return true;
      return item.company_tags.includes(selectedCompany);
    });

    return [...matched].sort((a, b) => {
      const timeDiff =
        parseTimestamp(b.published_at) - parseTimestamp(a.published_at);
      if (sortOrder === 'latest') {
        if (timeDiff !== 0) return timeDiff;
        return b.importance_score - a.importance_score;
      }
      if (b.importance_score !== a.importance_score) {
        return b.importance_score - a.importance_score;
      }
      return timeDiff;
    });
  }, [itemsInCurrentScope, selectedCompany, sortOrder]);

  const verifiedItems = useMemo(
    () => filteredAndSortedItems.filter((i) => i.status === 'verified'),
    [filteredAndSortedItems]
  );

  const rumorItems = useMemo(
    () => filteredAndSortedItems.filter((i) => i.status === 'rumor'),
    [filteredAndSortedItems]
  );

  const { activeCampaignCount, archivedCampaignCount } = useMemo(() => {
    const nowMs = Date.now();
    let act = 0;
    let arc = 0;
    for (const c of tokenCampaigns) {
      if (getCampaignLiveStatus(c, nowMs, 'all').isArchived) arc += 1;
      else act += 1;
    }
    return { activeCampaignCount: act, archivedCampaignCount: arc };
  }, [tokenCampaigns]);

  const tabCounts = useMemo<Record<PageTabId, number>>(() => {
    return {
      overview: filteredAndSortedItems.length,
      models_updates: verifiedItems.filter(
        (i) => i.category === 'models_updates'
      ).length,
      benchmarks_testing: verifiedItems.filter(
        (i) => i.category === 'benchmarks_testing'
      ).length,
      partnerships_deals: verifiedItems.filter(
        (i) => i.category === 'partnerships_deals'
      ).length,
      policy_rules: verifiedItems.filter((i) => i.category === 'policy_rules')
        .length,
      rumor_radar: rumorItems.length,
      campaigns_resets: activeCampaignCount,
    };
  }, [verifiedItems, rumorItems, filteredAndSortedItems, activeCampaignCount]);

  const activeVerifiedCategoryMeta = useMemo(
    () => VERIFIED_CATEGORIES.find((c) => c.id === activeTab),
    [activeTab]
  );

  const currentTabVerifiedItems = useMemo(() => {
    if (!activeVerifiedCategoryMeta) return [];
    return verifiedItems.filter(
      (i) => i.category === activeVerifiedCategoryMeta.id
    );
  }, [verifiedItems, activeVerifiedCategoryMeta]);

  const visibleVerifiedCount = activeVerifiedCategoryMeta
    ? currentTabVerifiedItems.length
    : activeTab === 'rumor_radar'
    ? 0
    : verifiedItems.length;

  const visibleRumorCount = activeVerifiedCategoryMeta ? 0 : rumorItems.length;

  const isFilteredSummary =
    activeTab !== 'overview' ||
    selectedCompany !== 'ALL' ||
    isSearchActive ||
    showOnlyBookmarked;

  // Prevent flashing "พบ 0 รายการ" or wrong latest date while Phase-2 archive is hydrating a deep-linked older date/week/search
  const isWaitingForArchiveData =
    archiveHydrating &&
    !showOnlyBookmarked &&
    ((viewMode === 'daily' &&
      Boolean(selectedDay) &&
      !availableDays.some((d) => d.key === selectedDay)) ||
      (viewMode === 'weekly' &&
        Boolean(selectedWeek) &&
        !availableWeeks.some((w) => w.id === selectedWeek)) ||
      (isSearchActive && visibleVerifiedCount + visibleRumorCount === 0));

  const isEffectiveLoading = loading || isWaitingForArchiveData;

  const isViewingLatestEdition =
    !showOnlyBookmarked &&
    !isGlobalSearchActive &&
    (viewMode === 'all'
      ? true
      : viewMode === 'daily'
      ? !selectedDay || selectedDay === latestDay
      : !selectedWeek || selectedWeek === latestWeek);

  const hasMultipleGlobalDays = availableDays.length > 1;
  const isItemInLatestDay = (item: NewsItem): boolean =>
    (viewMode === 'weekly' ||
      viewMode === 'all' ||
      showOnlyBookmarked ||
      isGlobalSearchActive) &&
    hasMultipleGlobalDays &&
    getItemPublishedDay(item) === latestDay;

  const displayedVerifiedItems = useMemo(
    () =>
      viewMode === 'all' ? verifiedItems.slice(0, visibleLimit) : verifiedItems,
    [viewMode, verifiedItems, visibleLimit]
  );

  const displayedRumorItems = useMemo(
    () =>
      viewMode === 'all'
        ? rumorItems.slice(0, visibleRumorLimit)
        : rumorItems,
    [viewMode, rumorItems, visibleRumorLimit]
  );

  const displayedTabVerifiedItems = useMemo(
    () =>
      viewMode === 'all'
        ? currentTabVerifiedItems.slice(0, visibleLimit)
        : currentTabVerifiedItems,
    [viewMode, currentTabVerifiedItems, visibleLimit]
  );

  const displayedTabRumorItems = useMemo(
    () => (viewMode === 'all' ? rumorItems.slice(0, visibleLimit) : rumorItems),
    [viewMode, rumorItems, visibleLimit]
  );

  const leadVerifiedStory = verifiedItems[0] ?? null;
  const leadTrustInfo = useMemo(
    () => (leadVerifiedStory ? getNewsTrustInfo(leadVerifiedStory) : null),
    [leadVerifiedStory]
  );

  const previousDayOption = useMemo<DayOption | null>(() => {
    if (availableDays.length < 2) return null;
    const idx = availableDays.findIndex((d) => d.key === selectedDay);
    if (idx >= 0) return availableDays[idx + 1] ?? null;
    return availableDays[1] ?? null;
  }, [availableDays, selectedDay]);

  const previousDayPreviewItems = useMemo<NewsItem[]>(() => {
    if (!previousDayOption) return [];
    return allNews
      .filter(
        (item) =>
          item.status === 'verified' &&
          getItemPublishedDay(item) === previousDayOption.key
      )
      .sort((a, b) => {
        if (b.importance_score !== a.importance_score) {
          return b.importance_score - a.importance_score;
        }
        return parseTimestamp(b.published_at) - parseTimestamp(a.published_at);
      })
      .slice(0, 4);
  }, [allNews, previousDayOption]);

  const showQuietDayContinuation =
    viewMode === 'daily' &&
    !showOnlyBookmarked &&
    !isSearchActive &&
    selectedCompany === 'ALL' &&
    filteredAndSortedItems.length > 0 &&
    filteredAndSortedItems.length < 3 &&
    Boolean(previousDayOption);

  const activeViewableList = useMemo(() => {
    if (activeVerifiedCategoryMeta) return currentTabVerifiedItems;
    if (activeTab === 'rumor_radar') return rumorItems;
    const ordered: NewsItem[] = [];
    if (leadVerifiedStory) ordered.push(leadVerifiedStory);
    for (const cat of VERIFIED_CATEGORIES) {
      ordered.push(
        ...verifiedItems.filter(
          (i) => i.category === cat.id && i.id !== leadVerifiedStory?.id
        )
      );
    }
    ordered.push(...rumorItems);
    return ordered;
  }, [
    activeVerifiedCategoryMeta,
    currentTabVerifiedItems,
    activeTab,
    rumorItems,
    leadVerifiedStory,
    verifiedItems,
  ]);

  const readerIndex = useMemo(() => {
    if (!readerItem) return -1;
    return activeViewableList.findIndex((i) => i.id === readerItem.id);
  }, [readerItem, activeViewableList]);

  const hasActiveFilters =
    selectedCompany !== 'ALL' ||
    isSearchActive ||
    (viewMode === 'weekly' && selectedCycle !== 'all') ||
    showOnlyBookmarked;

  const resetAllFilters = useCallback(() => {
    navSourceRef.current = 'push';
    setSelectedCompany('ALL');
    setSearchQuery('');
    setSelectedCycle('all');
    setShowOnlyBookmarked(false);
    setSearchScope('all');
  }, []);

  // Clicking logo resets ALL params including date/week/mode/sort cleanly back to "/" (latest edition)
  const handleGoHome = useCallback(() => {
    navSourceRef.current = 'push';
    setViewMode('daily');
    if (latestDay) setSelectedDay(latestDay);
    if (latestWeek) setSelectedWeek(latestWeek);
    setSelectedCycle('all');
    setSortOrder('latest');
    setSearchScope('all');
    setActiveTab('overview');
    setCampaignTypeFilter('all');
    setShowOnlyBookmarked(false);
    setSelectedCompany('ALL');
    setSearchQuery('');
    setReaderItem(null);
    setPendingNewsSlug(null);
    setMissingNewsNotice(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [latestDay, latestWeek]);

  const currentPeriodLabel =
    viewMode === 'all'
      ? 'คลังข่าวทั้งหมด'
      : viewMode === 'daily'
      ? selectedDay
        ? `ฉบับ ${formatThaiDateCE(selectedDay)}`
        : 'ฉบับรายวัน'
      : selectedWeek
      ? formatWeekLabelCE(selectedWeek)
      : 'มุมมองรายสัปดาห์';

  const editionBadgeLabel =
    activeTab === 'campaigns_resets'
      ? `แคมเปญ & รีเซ็ต · กำลังมีผล ${activeCampaignCount} · ประวัติ ${archivedCampaignCount}`
      : showOnlyBookmarked
      ? `ที่บันทึกไว้ · ${activeBookmarkedCount} ข่าว`
      : isGlobalSearchActive
      ? `ค้นหาทั้งคลัง · พบ ${filteredAndSortedItems.length} ข่าว`
      : viewMode === 'all'
      ? `คลังข่าวทั้งหมด · ${allNews.length}${archiveHydrating ? '+' : ''} ข่าว`
      : viewMode === 'daily'
      ? `ฉบับรายวัน · ${selectedDay ? formatThaiDateCE(selectedDay) : '—'}`
      : selectedWeek
      ? formatWeekLabelCE(selectedWeek)
      : 'รายสัปดาห์';

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink-primary">
      {/* Masthead */}
      <Header
        isDark={isDark}
        onToggleTheme={() => setIsDark((prev) => !prev)}
        dataSource={dataSource}
        loading={isEffectiveLoading}
        isViewingLatestEdition={isViewingLatestEdition}
        visibleVerifiedCount={visibleVerifiedCount}
        visibleRumorCount={visibleRumorCount}
        isFilteredSummary={isFilteredSummary}
        viewMode={viewMode}
        editionBadgeLabel={editionBadgeLabel}
        fontScale={fontScale}
        onChangeFontScale={setFontScale}
        bookmarkedCount={activeBookmarkedCount}
        showOnlyBookmarked={showOnlyBookmarked}
        onToggleShowOnlyBookmarked={handleToggleShowOnlyBookmarked}
        onGoHome={handleGoHome}
        isCampaignsTab={activeTab === 'campaigns_resets'}
        activeCampaignCount={activeCampaignCount}
        archivedCampaignCount={archivedCampaignCount}
      />

      {/* Responsive Broadsheet Section Tabs */}
      <TabNavigation
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        counts={tabCounts}
        loading={isEffectiveLoading}
        countScopeNote={
          showOnlyBookmarked
            ? 'ยอดในรายการที่บันทึกไว้'
            : isSearchActive || selectedCompany !== 'ALL'
            ? 'ยอดตามตัวกรองปัจจุบัน'
            : viewMode === 'all'
            ? 'ยอดทั้งคลังข่าว'
            : viewMode === 'daily'
            ? 'ยอดทั้งฉบับรายวัน'
            : 'ยอดทั้งสัปดาห์'
        }
      />

      {/* Main Content Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-5 sm:space-y-6">
        {/* Missing Deep-Linked Article Notice (?news=invalid) */}
        {missingNewsNotice && (
          <div
            role="alert"
            className="px-4 py-2.5 rounded-md bg-rumor-surface border border-rumor-border/70 text-xs text-ink-primary flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rumor shrink-0" />
              <span>{missingNewsNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setMissingNewsNotice(null)}
              aria-label="ปิดการแจ้งเตือน"
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 text-ink-muted hover:text-ink-primary rounded shrink-0"
            >
              <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            </button>
          </div>
        )}

        {/* Saved Bookmarks Cross-Edition Banner */}
        {showOnlyBookmarked && activeTab !== 'campaigns_resets' && (
          <div className="px-4 py-2.5 rounded-md bg-editorial-soft border border-editorial/30 text-xs text-ink-secondary flex flex-wrap items-center justify-between gap-3">
            <span>
              กำลังแสดง
              <strong className="text-ink-primary font-semibold">
                ข่าวที่บันทึกไว้ทั้งหมดทุกวัน/สัปดาห์
              </strong>{' '}
              ({activeBookmarkedCount} รายการ)
            </span>
            <button
              type="button"
              onClick={handleToggleShowOnlyBookmarked}
              className="font-semibold text-editorial hover:underline shrink-0"
            >
              กลับไปดูข่าวตามปกติ
            </button>
          </div>
        )}

        {/* Active Search Scope Indicator Banner (suppressed from showing 0 while hydrating archive) */}
        {isSearchActive && !showOnlyBookmarked && activeTab !== 'campaigns_resets' && (
          <div className="px-4 py-2.5 rounded-md bg-surface border border-rule-strong text-xs text-ink-secondary flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-editorial shrink-0" />
              <span className="break-words">
                ค้นหา <strong className="text-ink-primary">“{searchQuery.trim()}”</strong>{' '}
                {searchScope === 'all' ? (
                  <>
                    ใน<strong className="text-ink-primary">คลังข่าวทั้งหมด</strong>
                  </>
                ) : (
                  <>
                    เฉพาะ<strong className="text-ink-primary">{currentPeriodLabel}</strong>
                  </>
                )}{' '}
                {isEffectiveLoading ? (
                  <span className="text-ink-muted">— กำลังค้นหาในคลังข่าวย้อนหลัง...</span>
                ) : (
                  <>
                    — พบ{' '}
                    <strong className="text-editorial tabular-nums">
                      {visibleVerifiedCount + visibleRumorCount}
                    </strong>{' '}
                    รายการ
                    {archiveHydrating && (
                      <span className="text-ink-muted ml-1.5">
                        (กำลังโหลดข่าวย้อนหลังเพิ่ม...)
                      </span>
                    )}
                  </>
                )}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {viewMode !== 'all' && (
                <button
                  type="button"
                  onClick={() =>
                    handleSelectSearchScope(
                      searchScope === 'all' ? 'period' : 'all'
                    )
                  }
                  className="h-8 px-2.5 rounded border border-rule bg-canvas text-ink-primary font-medium hover:border-rule-strong transition-colors"
                >
                  {searchScope === 'all'
                    ? `จำกัดเฉพาะ${currentPeriodLabel}`
                    : 'ค้นหาทั้งคลังข่าว'}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleSearchChange('')}
                className="font-semibold text-editorial hover:underline"
              >
                ล้างคำค้นหา
              </button>
            </div>
          </div>
        )}

        {/* Optional Connection Fallback Notice */}
        {statusNotice && (
          <div className="px-4 py-2 rounded-md bg-rumor-surface border border-rumor-border/60 text-xs text-ink-secondary flex items-center justify-between gap-3">
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-1 font-semibold text-ink-primary hover:underline shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              <span>ลองใหม่</span>
            </button>
          </div>
        )}

        {/* Streamlined Utility Filter Bar (hidden on Campaigns & Resets page) */}
        {activeTab !== 'campaigns_resets' && (
          <FilterBar
            loading={isEffectiveLoading}
            archiveHydrating={archiveHydrating}
            showOnlyBookmarked={showOnlyBookmarked}
            isGlobalSearchActive={isGlobalSearchActive}
            totalArchiveCount={allNews.length}
            totalArchiveDays={availableDays.length}
            viewMode={viewMode}
            onSelectViewMode={handleSelectViewMode}
            availableDays={availableDays}
            selectedDay={selectedDay}
            onSelectDay={handleSelectDay}
            availableWeeks={availableWeeks}
            selectedWeek={selectedWeek}
            onSelectWeek={handleSelectWeek}
            selectedCycle={selectedCycle}
            onSelectCycle={handleSelectCycle}
            sortOrder={sortOrder}
            onSelectSortOrder={handleSelectSortOrder}
            selectedCompany={selectedCompany}
            onSelectCompany={handleSelectCompany}
            searchQuery={searchQuery}
            onSearchChange={handleSearchChange}
            searchScope={searchScope}
            onSearchScopeChange={handleSelectSearchScope}
            companyCounts={companyCounts}
          />
        )}

        {activeTab === 'campaigns_resets' ? (
          <CampaignsView
            campaigns={tokenCampaigns}
            loading={loading}
            tableMissing={campaignsTableMissing}
            typeFilter={campaignTypeFilter}
            onTypeFilterChange={handleSelectCampaignType}
            fontScale={fontScale}
          />
        ) : isEffectiveLoading ? (
          <BroadsheetSkeleton />
        ) : (
          <>
            {/* ==============================================================
                TAB VIEW 1: OVERVIEW (Front-Page Editorial Broadsheet 85/15)
               ============================================================== */}
            {activeTab === 'overview' && (
              <>
                {filteredAndSortedItems.length === 0 ? (
                  <EmptyState
                    viewMode={viewMode}
                    hasActiveFilters={hasActiveFilters}
                    showOnlyBookmarked={showOnlyBookmarked}
                    activeBookmarkedCount={activeBookmarkedCount}
                    isSearchActive={isSearchActive}
                    searchQuery={searchQuery.trim()}
                    searchScope={searchScope}
                    currentPeriodLabel={currentPeriodLabel}
                    isDedicatedTab={false}
                    onResetFilters={resetAllFilters}
                    onGoHome={handleGoHome}
                    onSwitchToWeekly={() => handleSelectViewMode('weekly')}
                    onExpandSearchToAll={() => handleSelectSearchScope('all')}
                    onShowAllBookmarks={() => {
                      navSourceRef.current = 'push';
                      setActiveTab('overview');
                      setSelectedCompany('ALL');
                      setSearchQuery('');
                    }}
                  />
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                    {/* Left Primary Column (~75-80% Desktop Width): Verified News */}
                    <div className="lg:col-span-8 xl:col-span-9 space-y-10">
                      {verifiedItems.length === 0 && rumorItems.length > 0 && (
                        <div className="p-6 rounded-lg border border-dashed border-rule-strong bg-surface/60 text-center space-y-1.5">
                          <p className="text-sm font-semibold text-ink-primary">
                            ไม่พบข่าวหลักที่ตรงกับเงื่อนไขที่เลือก
                          </p>
                          <p className="text-xs text-ink-secondary">
                            แต่พบ <strong className="text-rumor">{rumorItems.length} ประเด็น</strong> ในคอลัมน์ Rumor Radar ด้านขวา
                          </p>
                        </div>
                      )}

                      {/* Lead Feature Story */}
                      {leadVerifiedStory && leadTrustInfo && (
                        <section
                          aria-label={
                            viewMode === 'all'
                              ? 'ข่าวเด่นในคลังทั้งหมด'
                              : viewMode === 'daily'
                              ? 'ข่าวเด่นประจำวัน'
                              : 'ข่าวเด่นประจำสัปดาห์'
                          }
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-4 border-b border-rule-strong">
                            <span className="text-[11px] font-bold uppercase tracking-widest text-editorial">
                              {showOnlyBookmarked
                                ? 'ข่าวเด่นในรายการที่บันทึกไว้'
                                : isGlobalSearchActive
                                ? 'ข่าวเด่นจากผลการค้นหา'
                                : viewMode === 'all'
                                ? sortOrder === 'importance'
                                  ? 'ข่าวเด่นสำคัญที่สุดในคลังทั้งหมด'
                                  : 'ข่าวเด่นล่าสุดในคลังทั้งหมด'
                                : viewMode === 'daily'
                                ? 'ข่าวเด่นประจำวัน'
                                : 'ข่าวเด่นประจำสัปดาห์'}
                            </span>
                            <span
                              title={leadTrustInfo.tooltip}
                              className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                                leadTrustInfo.tier === 'official'
                                  ? 'text-verified'
                                  : leadTrustInfo.tier === 'preprint'
                                  ? 'text-editorial'
                                  : leadTrustInfo.tier === 'press_unconfirmed'
                                  ? 'text-rumor'
                                  : 'text-ink-muted'
                              }`}
                            >
                              {leadTrustInfo.tier === 'official' ? (
                                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                              ) : leadTrustInfo.tier === 'preprint' ? (
                                <BookOpen className="w-3.5 h-3.5 shrink-0" />
                              ) : leadTrustInfo.tier === 'press_unconfirmed' ? (
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <Newspaper className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span>{leadTrustInfo.fullLabel}</span>
                            </span>
                          </div>
                          <NewsCard
                            item={leadVerifiedStory}
                            featured
                            isLatestBatch={isItemInLatestDay(leadVerifiedStory)}
                            isBookmarked={bookmarkedIds.includes(
                              leadVerifiedStory.id
                            )}
                            onToggleBookmark={handleToggleBookmark}
                            onOpenReader={handleOpenReader}
                            fontScale={fontScale}
                          />
                        </section>
                      )}

                      {/* 4 Verified Categories */}
                      {VERIFIED_CATEGORIES.map((cat) => {
                        const catItems = displayedVerifiedItems.filter(
                          (i) =>
                            i.category === cat.id &&
                            i.id !== leadVerifiedStory?.id
                        );
                        if (catItems.length === 0) return null;

                        return (
                          <section key={cat.id} className="space-y-4">
                            <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-rule-strong">
                              <div className="flex items-baseline gap-2.5">
                                <h2 className="font-heading text-base sm:text-lg font-bold text-ink-primary">
                                  {cat.titleTh}
                                </h2>
                                <span className="text-[11px] text-ink-muted uppercase tracking-wider hidden sm:inline">
                                  {cat.titleEn}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleSelectTab(cat.id)}
                                className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-0 px-2 -mr-2 sm:px-0 sm:mr-0 text-xs font-semibold text-editorial hover:underline shrink-0"
                              >
                                <span>ดูทั้งหมวด</span>
                                <ArrowRight className="w-3 h-3" />
                              </button>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                              {catItems.map((item) => (
                                <NewsCard
                                  key={item.id}
                                  item={item}
                                  isLatestBatch={isItemInLatestDay(item)}
                                  isBookmarked={bookmarkedIds.includes(item.id)}
                                  onToggleBookmark={handleToggleBookmark}
                                  onOpenReader={handleOpenReader}
                                  fontScale={fontScale}
                                />
                              ))}
                            </div>
                          </section>
                        );
                      })}

                      {viewMode === 'all' &&
                        displayedVerifiedItems.length < verifiedItems.length && (
                          <div className="pt-2 flex flex-col items-center gap-2">
                            <p className="text-xs text-ink-muted tabular-nums">
                              กำลังแสดง {displayedVerifiedItems.length} จาก{' '}
                              {verifiedItems.length} ข่าวหลัก
                            </p>
                            <button
                              type="button"
                              onClick={() => setVisibleLimit((prev) => prev + 30)}
                              className="inline-flex items-center justify-center min-h-[44px] sm:min-h-0 sm:h-9 px-5 rounded-md border border-rule-strong bg-surface text-xs font-semibold text-ink-primary hover:border-editorial hover:text-editorial transition-colors"
                            >
                              แสดงข่าวเพิ่มเติม (+30 ข่าว)
                            </button>
                          </div>
                        )}

                      {/* Quiet-Day Continuation Panel: clear path to yesterday's full edition */}
                      {showQuietDayContinuation && previousDayOption && (
                        <section
                          aria-label="อ่านต่อฉบับก่อนหน้า"
                          className="rounded-lg border border-rule bg-surface p-5 sm:p-6 space-y-4"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-rule">
                            <div className="space-y-1">
                              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-editorial">
                                <Calendar className="w-3.5 h-3.5 shrink-0" />
                                <span>อ่านต่อฉบับก่อนหน้า</span>
                              </div>
                              <p className="text-sm font-semibold text-ink-primary">
                                ฉบับวันที่ {formatThaiDateCE(selectedDay)} มี {filteredAndSortedItems.length} ข่าว — ดูฉบับวันที่ {previousDayOption.label} ({previousDayOption.count} ข่าว)
                              </p>
                              <p className="text-xs text-ink-muted">
                                ข่าว AI ฝั่งสหรัฐฯ และยุโรปส่วนใหญ่จะทยอยเผยแพร่ช่วงดึกถึงเช้าวันถัดไป
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleSelectDay(previousDayOption.key)}
                                className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-0 sm:h-9 px-4 rounded-md text-xs font-semibold bg-ink-primary text-canvas hover:opacity-90 transition-opacity"
                              >
                                <span>
                                  ดูฉบับ {previousDayOption.label} ({previousDayOption.count} ข่าว)
                                </span>
                                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectViewMode('weekly')}
                                className="inline-flex items-center min-h-[44px] sm:min-h-0 sm:h-9 px-3.5 rounded-md text-xs font-semibold border border-rule-strong bg-canvas text-ink-primary hover:bg-subtle transition-colors"
                              >
                                ดูรวมทั้งสัปดาห์
                              </button>
                            </div>
                          </div>

                          {previousDayPreviewItems.length > 0 && (
                            <div className="space-y-2">
                              <p className="text-[11px] font-semibold text-ink-muted">
                                ข่าวเด่นจากฉบับวันที่ {previousDayOption.label} (คลิกอ่านได้ทันที)
                              </p>
                              <div className="divide-y divide-rule/70">
                                {previousDayPreviewItems.map((prevItem) => {
                                  const catMeta = VERIFIED_CATEGORIES.find(
                                    (c) => c.id === prevItem.category
                                  );
                                  return (
                                    <a
                                      key={prevItem.id}
                                      href={buildArticleHref(prevItem.cluster_slug)}
                                      onClick={(e) => {
                                        if (
                                          e.metaKey ||
                                          e.ctrlKey ||
                                          e.shiftKey ||
                                          e.altKey ||
                                          e.button !== 0
                                        ) {
                                          return;
                                        }
                                        e.preventDefault();
                                        handleOpenReader(prevItem);
                                      }}
                                      className="w-full py-2.5 text-left flex items-start justify-between gap-3 group hover:bg-subtle/40 -mx-2 px-2 rounded transition-colors"
                                    >
                                      <div className="min-w-0 space-y-0.5">
                                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                                          <span className="font-semibold text-editorial">
                                            {catMeta?.titleTh ?? 'ข่าว AI'}
                                          </span>
                                          <span aria-hidden="true">·</span>
                                          <span>{prevItem.company_tags.join(' / ')}</span>
                                          <span aria-hidden="true">·</span>
                                          <span>{formatThaiDateCE(prevItem.published_at)}</span>
                                        </div>
                                        <p className="text-xs sm:text-[13.5px] font-semibold text-ink-primary group-hover:text-editorial transition-colors leading-snug">
                                          {prevItem.title_th}
                                        </p>
                                      </div>
                                      <ArrowRight className="w-3.5 h-3.5 text-ink-muted group-hover:text-editorial shrink-0 mt-1 transition-transform group-hover:translate-x-0.5" />
                                    </a>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </section>
                      )}
                    </div>

                    {/* Right Isolated Column: Rumor Radar */}
                    <aside
                      aria-label="Rumor Radar"
                      className="lg:col-span-4 xl:col-span-3 lg:sticky lg:top-20 space-y-4"
                    >
                      <div className="pb-2 border-b-2 border-dashed border-rumor-border flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-rumor">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <h2 className="font-heading text-sm font-bold uppercase tracking-wider">
                            Rumor Radar
                          </h2>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSelectTab('rumor_radar')}
                          className="inline-flex items-center min-h-[44px] sm:min-h-0 px-2 -mr-2 sm:px-0 sm:mr-0 text-xs sm:text-[11px] font-semibold text-rumor hover:underline shrink-0"
                        >
                          เปิดหน้าเฉพาะ &rarr;
                        </button>
                      </div>

                      <p className="text-xs text-ink-muted leading-relaxed">
                        สัญญาณข่าวลือและเบาะแสจาก{' '}
                        <span className="text-ink-secondary font-medium">
                          Hacker News
                        </span>{' '}
                        ·{' '}
                        <span className="text-ink-secondary font-medium">
                          Lobste.rs
                        </span>{' '}
                        และคอมมูนิตี้นักพัฒนา AI แยกออกจากข่าวหลักอย่างชัดเจน ยังไม่ยืนยันทางการ
                      </p>

                      {rumorItems.length === 0 ? (
                        <div className="p-5 rounded-lg border border-dashed border-rumor-border/60 bg-rumor-surface/50 text-xs text-ink-muted text-center">
                          {hasActiveFilters
                            ? 'ไม่พบข่าวลือที่ตรงกับตัวกรองที่เลือก'
                            : viewMode === 'all'
                            ? 'ยังไม่มีข่าวลือในคลังข่าว'
                            : viewMode === 'daily'
                            ? selectedDay === latestDay
                              ? 'วันนี้ยังไม่มีข่าวลือ'
                              : `วันที่ ${formatThaiDateCE(selectedDay)} ยังไม่มีข่าวลือ`
                            : 'สัปดาห์นี้ยังไม่มีข่าวลือ'}
                        </div>
                      ) : (
                        <div className="space-y-3.5">
                          {displayedRumorItems.map((item) => (
                            <NewsCard
                              key={item.id}
                              item={item}
                              isLatestBatch={isItemInLatestDay(item)}
                              isBookmarked={bookmarkedIds.includes(item.id)}
                              onToggleBookmark={handleToggleBookmark}
                              onOpenReader={handleOpenReader}
                              fontScale={fontScale}
                            />
                          ))}
                          {viewMode === 'all' &&
                            displayedRumorItems.length < rumorItems.length && (
                              <button
                                type="button"
                                onClick={() =>
                                  setVisibleRumorLimit((prev) => prev + 15)
                                }
                                className="w-full min-h-[44px] sm:min-h-0 sm:h-9 px-3 rounded-md border border-dashed border-rumor-border bg-rumor-surface/60 text-xs font-semibold text-rumor hover:bg-rumor-surface transition-colors tabular-nums"
                              >
                                แสดงข่าวลือเพิ่ม ({displayedRumorItems.length}/
                                {rumorItems.length})
                              </button>
                            )}
                        </div>
                      )}
                    </aside>
                  </div>
                )}
              </>
            )}

            {/* ==============================================================
                TAB VIEW 2: DEDICATED SINGLE VERIFIED CATEGORY PAGE
               ============================================================== */}
            {activeVerifiedCategoryMeta && (
              <section className="space-y-5">
                <div className="pb-3 border-b border-rule-strong flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
                  <div>
                    <h2 className="font-heading text-xl sm:text-2xl font-bold text-ink-primary">
                      {activeVerifiedCategoryMeta.titleTh}
                    </h2>
                    <p className="text-xs sm:text-sm text-ink-secondary mt-0.5">
                      {activeVerifiedCategoryMeta.descriptionTh}
                    </p>
                  </div>
                  <span className="text-xs font-medium text-ink-muted tabular-nums shrink-0">
                    {currentTabVerifiedItems.length} ข่าวในหมวดนี้
                  </span>
                </div>

                {currentTabVerifiedItems.length === 0 ? (
                  <EmptyState
                    viewMode={viewMode}
                    hasActiveFilters={hasActiveFilters}
                    showOnlyBookmarked={showOnlyBookmarked}
                    activeBookmarkedCount={activeBookmarkedCount}
                    isSearchActive={isSearchActive}
                    searchQuery={searchQuery.trim()}
                    searchScope={searchScope}
                    currentPeriodLabel={currentPeriodLabel}
                    isDedicatedTab
                    onResetFilters={resetAllFilters}
                    onGoHome={handleGoHome}
                    onSwitchToWeekly={() => handleSelectViewMode('weekly')}
                    onExpandSearchToAll={() => handleSelectSearchScope('all')}
                    onShowAllBookmarks={() => {
                      navSourceRef.current = 'push';
                      setActiveTab('overview');
                      setSelectedCompany('ALL');
                      setSearchQuery('');
                    }}
                  />
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                      {displayedTabVerifiedItems.map((item) => (
                        <NewsCard
                          key={item.id}
                          item={item}
                          isLatestBatch={isItemInLatestDay(item)}
                          isBookmarked={bookmarkedIds.includes(item.id)}
                          onToggleBookmark={handleToggleBookmark}
                          onOpenReader={handleOpenReader}
                          fontScale={fontScale}
                        />
                      ))}
                    </div>
                    {viewMode === 'all' &&
                      displayedTabVerifiedItems.length <
                        currentTabVerifiedItems.length && (
                        <div className="pt-4 flex flex-col items-center gap-2">
                          <p className="text-xs text-ink-muted tabular-nums">
                            กำลังแสดง {displayedTabVerifiedItems.length} จาก{' '}
                            {currentTabVerifiedItems.length} ข่าว
                          </p>
                          <button
                            type="button"
                            onClick={() => setVisibleLimit((prev) => prev + 30)}
                            className="inline-flex items-center justify-center min-h-[44px] sm:min-h-0 sm:h-9 px-5 rounded-md border border-rule-strong bg-surface text-xs font-semibold text-ink-primary hover:border-editorial hover:text-editorial transition-colors"
                          >
                            แสดงข่าวเพิ่มเติม (+30 ข่าว)
                          </button>
                        </div>
                      )}
                  </>
                )}
              </section>
            )}

            {/* ==============================================================
                TAB VIEW 3: DEDICATED RUMOR RADAR PAGE
               ============================================================== */}
            {activeTab === 'rumor_radar' && (
              <section className="space-y-5">
                <div className="pb-3 border-b-2 border-dashed border-rumor-border flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-rumor">
                      <AlertTriangle className="w-5 h-5 shrink-0" />
                      <h2 className="font-heading text-xl sm:text-2xl font-bold">
                        Rumor Radar — ข่าวลือและข้อมูลหลุดจากคอมมูนิตี้
                      </h2>
                    </div>
                    <p className="text-xs sm:text-sm text-ink-secondary">
                      รวบรวมข่าวลือ เบาะแส และข้อมูลหลุดจาก Hacker News, Lobste.rs และคอมมูนิตี้นักพัฒนา AI โดยยังไม่ผ่านการยืนยันอย่างเป็นทางการ
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-rumor tabular-nums shrink-0">
                    {rumorItems.length} ประเด็น
                  </span>
                </div>

                {rumorItems.length === 0 ? (
                  <EmptyState
                    viewMode={viewMode}
                    hasActiveFilters={hasActiveFilters}
                    showOnlyBookmarked={showOnlyBookmarked}
                    activeBookmarkedCount={activeBookmarkedCount}
                    isSearchActive={isSearchActive}
                    searchQuery={searchQuery.trim()}
                    searchScope={searchScope}
                    currentPeriodLabel={currentPeriodLabel}
                    isDedicatedTab
                    onResetFilters={resetAllFilters}
                    onGoHome={handleGoHome}
                    onSwitchToWeekly={() => handleSelectViewMode('weekly')}
                    onExpandSearchToAll={() => handleSelectSearchScope('all')}
                    onShowAllBookmarks={() => {
                      navSourceRef.current = 'push';
                      setActiveTab('overview');
                      setSelectedCompany('ALL');
                      setSearchQuery('');
                    }}
                  />
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                      {displayedTabRumorItems.map((item) => (
                        <NewsCard
                          key={item.id}
                          item={item}
                          isLatestBatch={isItemInLatestDay(item)}
                          isBookmarked={bookmarkedIds.includes(item.id)}
                          onToggleBookmark={handleToggleBookmark}
                          onOpenReader={handleOpenReader}
                          fontScale={fontScale}
                        />
                      ))}
                    </div>
                    {viewMode === 'all' &&
                      displayedTabRumorItems.length < rumorItems.length && (
                        <div className="pt-4 flex flex-col items-center gap-2">
                          <p className="text-xs text-ink-muted tabular-nums">
                            กำลังแสดง {displayedTabRumorItems.length} จาก{' '}
                            {rumorItems.length} ประเด็น
                          </p>
                          <button
                            type="button"
                            onClick={() => setVisibleLimit((prev) => prev + 30)}
                            className="inline-flex items-center justify-center min-h-[44px] sm:min-h-0 sm:h-9 px-5 rounded-md border border-dashed border-rumor-border bg-rumor-surface/60 text-xs font-semibold text-rumor hover:bg-rumor-surface transition-colors"
                          >
                            แสดงข่าวเพิ่มเติม (+30 ข่าว)
                          </button>
                        </div>
                      )}
                  </>
                )}
              </section>
            )}
          </>
        )}
      </main>

      {/* Broadsheet Reader Modal */}
      <ReaderModal
        item={readerItem}
        onClose={handleCloseReader}
        isBookmarked={readerItem ? bookmarkedIds.includes(readerItem.id) : false}
        onToggleBookmark={handleToggleBookmark}
        fontScale={fontScale}
        onChangeFontScale={setFontScale}
        hasPrev={readerIndex > 0}
        hasNext={
          readerIndex >= 0 && readerIndex < activeViewableList.length - 1
        }
        onPrev={() => {
          if (readerIndex > 0) {
            handleSwitchReaderStory(activeViewableList[readerIndex - 1]);
          }
        }}
        onNext={() => {
          if (readerIndex >= 0 && readerIndex < activeViewableList.length - 1) {
            handleSwitchReaderStory(activeViewableList[readerIndex + 1]);
          }
        }}
      />

      {/* Editorial Transparency & Corrections Info Modal */}
      <FooterInfoModal
        activeSection={footerInfoTab}
        onClose={() => setFooterInfoTab(null)}
        onSwitchSection={setFooterInfoTab}
      />

      {/* Quiet Editorial Colophon Footer with Transparency Links */}
      <footer className="border-t border-rule mt-14 py-6 text-xs text-ink-muted">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-3 text-center md:text-left">
          <div className="flex flex-wrap items-center justify-center md:justify-start gap-2">
            <span className="font-masthead font-bold text-ink-primary tracking-tight text-sm">
              AINEWS
            </span>
            <span aria-hidden="true">·</span>
            <span>อัปเดตอัตโนมัติทุกเช้า</span>
            <span aria-hidden="true" className="hidden sm:inline">
              ·
            </span>
            <span className="hidden sm:inline">
              สรุปและตรวจสอบแหล่งที่มาอัตโนมัติจากประกาศทางการและสื่อเทคโนโลยีด้าน AI
            </span>
          </div>

          <nav
            aria-label="ข้อมูลความโปร่งใสและการติดต่อ"
            className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 shrink-0"
          >
            <button
              type="button"
              onClick={() => setFooterInfoTab('about')}
              className="hover:text-ink-primary underline-offset-4 hover:underline transition-colors py-1"
            >
              เกี่ยวกับ AINEWS
            </button>
            <button
              type="button"
              onClick={() => setFooterInfoTab('methodology')}
              className="hover:text-ink-primary underline-offset-4 hover:underline transition-colors py-1"
            >
              แหล่งข่าว & เกณฑ์ตรวจสอบ
            </button>
            <button
              type="button"
              onClick={() => setFooterInfoTab('corrections')}
              className="hover:text-ink-primary underline-offset-4 hover:underline transition-colors py-1"
            >
              แจ้งแก้ไข / ติดต่อ
            </button>
            <a
              href="https://github.com/aiy157/AinewsByPP/issues"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink-primary underline-offset-4 hover:underline transition-colors py-1"
            >
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
};

interface EmptyStateProps {
  viewMode: ViewMode;
  hasActiveFilters: boolean;
  showOnlyBookmarked: boolean;
  activeBookmarkedCount: number;
  isSearchActive: boolean;
  searchQuery: string;
  searchScope: SearchScope;
  currentPeriodLabel: string;
  isDedicatedTab: boolean;
  onResetFilters: () => void;
  onGoHome: () => void;
  onSwitchToWeekly: () => void;
  onExpandSearchToAll: () => void;
  onShowAllBookmarks: () => void;
}

const EmptyState: React.FC<EmptyStateProps> = ({
  viewMode,
  hasActiveFilters,
  showOnlyBookmarked,
  activeBookmarkedCount,
  isSearchActive,
  searchQuery,
  searchScope,
  currentPeriodLabel,
  isDedicatedTab,
  onResetFilters,
  onGoHome,
  onSwitchToWeekly,
  onExpandSearchToAll,
  onShowAllBookmarks,
}) => {
  const hasSavedElsewhere = showOnlyBookmarked && activeBookmarkedCount > 0;

  let heading: string;
  let description: string;

  if (showOnlyBookmarked) {
    if (hasSavedElsewhere) {
      heading = 'ไม่พบข่าวที่บันทึกไว้ในหมวดหรือตัวกรองนี้';
      description = `คุณมีข่าวที่บันทึกไว้ทั้งหมด ${activeBookmarkedCount} รายการในหมวดอื่น`;
    } else {
      heading = 'ยังไม่มีข่าวที่บันทึกไว้';
      description = 'กดไอคอนบุ๊กมาร์กบนการ์ดข่าวใดก็ได้เพื่อเก็บไว้อ่านภายหลัง';
    }
  } else if (isSearchActive) {
    heading =
      searchScope === 'all'
        ? `ไม่พบข่าวที่ตรงกับ “${searchQuery}” ในคลังข่าวทั้งหมด`
        : `ไม่พบข่าวที่ตรงกับ “${searchQuery}” ใน${currentPeriodLabel}`;
    description =
      searchScope === 'all'
        ? 'ลองใช้คำค้นหาที่สั้นลง หรือตรวจสอบการสะกดชื่อโมเดล/บริษัท'
        : 'ลองขยายขอบเขตไปค้นหาในคลังข่าวทั้งหมด หรือล้างตัวกรองค่ายที่เลือกอยู่';
  } else if (hasActiveFilters) {
    heading = `ไม่พบข่าวที่ตรงกับเงื่อนไขที่เลือกใน${currentPeriodLabel}`;
    description = 'ลองล้างตัวกรองค่าย AI หรือสลับดูแบบรายสัปดาห์';
  } else {
    heading = `ยังไม่มีข่าวในหมวดนี้สำหรับ${currentPeriodLabel}`;
    description =
      viewMode === 'daily'
        ? 'ลองสลับเป็นมุมมองรายสัปดาห์ เปลี่ยนวันที่ หรือกลับไปดูหน้าแรกทั้งหมด'
        : 'ลองสลับสัปดาห์ด้านบน หรือกลับไปดูหน้าแรกทั้งหมด';
  }

  return (
    <div className="py-16 px-4 rounded-lg border border-dashed border-rule-strong text-center space-y-2.5 bg-surface/50">
      <Inbox className="w-7 h-7 text-ink-muted mx-auto" />
      <p className="text-sm font-semibold text-ink-primary">{heading}</p>
      <p className="text-xs text-ink-muted">{description}</p>
      <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
        {hasSavedElsewhere && (
          <button
            type="button"
            onClick={onShowAllBookmarks}
            className="inline-flex items-center min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 rounded-md text-xs font-semibold bg-ink-primary text-canvas hover:opacity-90 transition-opacity"
          >
            ดูข่าวที่บันทึกไว้ทั้งหมด ({activeBookmarkedCount})
          </button>
        )}
        {isSearchActive && searchScope === 'period' && !showOnlyBookmarked && (
          <button
            type="button"
            onClick={onExpandSearchToAll}
            className="inline-flex items-center min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 rounded-md text-xs font-semibold bg-editorial text-white dark:text-slate-950 hover:opacity-90 transition-opacity"
          >
            ค้นหาในคลังข่าวทั้งหมด
          </button>
        )}
        {hasActiveFilters && !hasSavedElsewhere && (
          <button
            type="button"
            onClick={onResetFilters}
            className="inline-flex items-center min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 rounded-md text-xs font-semibold bg-ink-primary text-canvas hover:opacity-90 transition-opacity"
          >
            ล้างตัวกรองทั้งหมด
          </button>
        )}
        {viewMode === 'daily' && !showOnlyBookmarked && !isSearchActive && (
          <button
            type="button"
            onClick={onSwitchToWeekly}
            className="inline-flex items-center min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 rounded-md text-xs font-semibold border border-rule-strong bg-surface text-ink-primary hover:bg-subtle transition-colors"
          >
            สลับดูแบบรายสัปดาห์
          </button>
        )}
        {isDedicatedTab && (
          <button
            type="button"
            onClick={onGoHome}
            className="inline-flex items-center min-h-[40px] sm:min-h-0 sm:h-8 px-3.5 rounded-md text-xs font-semibold border border-rule-strong bg-surface text-ink-primary hover:bg-subtle transition-colors"
          >
            กลับหน้าแรกทั้งหมด
          </button>
        )}
      </div>
    </div>
  );
};
