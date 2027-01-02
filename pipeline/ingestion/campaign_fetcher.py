"""
Free Zero-Key Multi-Source Fetcher for AI Token Quota Resets & Campaigns.

Sources (100% free, zero API keys required):
  1. Google News RSS targeted queries (quota resets + 2x/bonus/free-credit promos)
  2. TestingCatalog RSS (https://www.testingcatalog.com/rss/)
  3. GitHub Copilot Official Changelog RSS (https://github.blog/changelog/label/copilot/feed/)
  4. Hacker News Official Algolia API (`hn.algolia.com/api/v1/search_by_date`)
  5. Cross-feed passthrough from the main daily pipeline's Pipe 1 + Pipe 2 raw items

Filters out evergreen SEO/how-to explainer articles (e.g. "When Do ChatGPT Limits Reset?")
so only actual announced resets, promotions, boosts, and free-credit campaigns enter Stage 2.
"""

from __future__ import annotations

import hashlib
import logging
import re
from calendar import timegm
from datetime import datetime
from typing import Dict, List, Optional, Sequence, Set, Tuple
from urllib.parse import urlencode, urlparse

import feedparser
import httpx

from pipeline.config import ICT_TZ, UTC_TZ, PipelineConfig
from pipeline.ingestion.deduplicator import canonicalize_url
from pipeline.ingestion.http_safety import (
    fetch_readable_article_text,
    is_official_domain,
    safe_stream_get,
    validate_public_http_url,
)
from pipeline.schemas import RawCampaignSignal, RawScrapedItem

logger = logging.getLogger(__name__)

# Matches major AI assistants / coding tools / labs
CAMPAIGN_AI_ENTITY_RE = re.compile(
    r"\b(openai|chatgpt|codex|anthropic|claude|google|gemini|antigravity|"
    r"cursor|windsurf|copilot|deepseek|xai|grok|qwen|mistral|perplexity|devin|v0)\b",
    re.IGNORECASE,
)

# Matches actual quota resets, boosts, promo credits, or holiday/limited-time campaigns
CAMPAIGN_EVENT_RE = re.compile(
    r"(?:\b(?:limit|usage|quota|weekly|rate[- ]?limit|token)\s*(?:reset|resets|resetting|boost|boosted|doubled?|bonus)\b|"
    r"\b(?:reset|resets|resetting)\s+(?:your\s+|all\s+|the\s+|claude\s+|codex\s+|cursor\s+|gemini\s+|chatgpt\s+)?(?:usage|limit|limits|quota|token|tokens|weekly)\b|"
    r"\b(?:2x|3x|double[sd]?|triple[sd]?)\s+(?:claude\s+|codex\s+|gemini\s+|chatgpt\s+|cursor\s+|copilot\s+|your\s+)?(?:usage|limit|limits|quota|credits?|tokens?)\b|"
    r"\b(?:free|bonus|promo|promotional|holiday|gift|complimentary|extra)\s+(?:api\s+)?(?:credits?|tokens?|usage|tier|access|months?|trials?)\b|"
    r"\b(?:off[- ]peak|discount(?:ed)?\s+rate|loyalty\s+program|one[- ]time\s+(?:limit\s+)?reset)\b|"
    r"\b(?:plays\s+santa|double\s+claude|free\s+claude\s+code\s+credits)\b|"
    r"(?:รีเซ็ต\s*(?:token|โทเค็น|โควตา|ลิมิต|limit)|แจก\s*(?:เครดิต|token|โทเค็น)|เพิ่มลิมิต|โควตา\s*2\s*เท่า|ใช้ฟรี))",
    re.IGNORECASE,
)

# Rejects evergreen SEO/how-to guide articles that are NOT live reset/campaign announcements
EVERGREEN_GUIDE_RE = re.compile(
    r"(?:\bwhen\s+do\b.*\blimits?\s+reset\b|"
    r"\bhow\s+to\s+(?:get|use|check|fix|bypass|beat|claim)\b|"
    r"\bpricing\s*,?\s*free\s+credits\s+and\s+how\s+to\b|"
    r"\b(?:session|weekly)\s*,?\s*(?:weekly\s+)?and\s+message\s+caps\b|"
    r"\b(?:complete|ultimate|full)\s+guide\b|"
    r"\bexplained\s*:|\bwhat\s+are\s+the\s+limits\b|\bcheat\s*sheet\b|"
    r"\blimit\s+reset\s*:\s*how\s+to\b|"
    r"\bshow\s+hn\s*:|\bask\s+hn\s*:)",
    re.IGNORECASE,
)

# Rejects unannounced leaks/rumors and multi-event recap roundups from live campaign tracker
RUMOR_RECAP_EXCLUDE_RE = re.compile(
    r"(?:\b(?:prepares?|preparing|spotted\s+in\s+code|unconfirmed|unverified|rumor|rumour|"
    r"leaked?|reportedly\s+testing|codename|persimmon)\b|"
    r"\b(?:\d+\s+confirmed|confirmed,\s*\d+(?:st|nd|rd|th)\s+unverified|recap|roundup)\b)",
    re.IGNORECASE,
)

# Rejects Arabic/CJK/Cyrillic aggregators so campaign tracker stays focused on clean EN/TH sources
_FOREIGN_SCRIPT_SIGNAL_RE = re.compile(r"[\u0400-\u04ff\u0600-\u06ff\u4e00-\u9fff\u3400-\u4dbf]")
_GOOGLE_NEWS_QUERIES: Tuple[Tuple[str, str], ...] = (
    (
        "Google News (Quota Reset)",
        '(OpenAI OR Anthropic OR Claude OR Cursor OR Gemini OR ChatGPT OR Codex OR Copilot OR Antigravity OR Windsurf) '
        '("limit reset" OR "usage reset" OR "reset usage" OR "reset limit" OR "quota reset" OR "weekly reset" OR "one-time reset")',
    ),
    (
        "Google News (AI Campaign)",
        '(OpenAI OR Anthropic OR Claude OR Cursor OR Gemini OR ChatGPT OR Codex OR Copilot OR Antigravity OR DeepSeek OR xAI) '
        '("2x usage" OR "double usage" OR "doubles Claude" OR "free credits" OR "bonus credits" OR "bonus usage" OR "holiday" OR "off-peak")',
    ),
)

_EXTRA_CAMPAIGN_RSS_FEEDS: Tuple[Tuple[str, str, bool], ...] = (
    ("TestingCatalog", "https://www.testingcatalog.com/rss/", False),
    ("GitHub Copilot Changelog", "https://github.blog/changelog/label/copilot/feed/", True),
)

_HN_CAMPAIGN_QUERIES: Tuple[str, ...] = (
    "limit reset",
    "usage limit",
    "2x usage",
    "free credits",
    "doubles usage",
)


def _hash_id(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:24]


def _clean_html_text(raw: str, max_chars: int = 1800) -> str:
    text = re.sub(r"<[^>]+>", " ", raw or "")
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_chars:
        text = text[:max_chars].rsplit(" ", 1)[0] + "..."
    return text


def _normalize_title_key(title: str) -> str:
    cleaned = re.sub(r"\s+-\s+[^-]+$", "", title or "").strip().lower()
    return re.sub(r"[^a-z0-9ก-๛]+", " ", cleaned).strip()[:90]


def _title_tokens(title: str) -> Set[str]:
    norm = _normalize_title_key(title)
    return {tok for tok in norm.split() if len(tok) >= 2}


def _are_titles_fuzzy_duplicate(title_a: str, title_b: str, threshold: float = 0.78) -> bool:
    """Detects near-duplicate headlines such as 'kicks of 2027' vs 'kicks off 2027' via Jaccard similarity."""
    tok_a = _title_tokens(title_a)
    tok_b = _title_tokens(title_b)
    if not tok_a or not tok_b:
        return False
    inter = len(tok_a & tok_b)
    union = len(tok_a | tok_b)
    return union > 0 and (inter / union) >= threshold


def is_campaign_or_reset_headline(title: str, content: str = "") -> bool:
    """
    Deterministic filter deciding whether a headline/snippet represents a real
    confirmed AI token reset, quota boost, or promotional campaign (rejecting
    evergreen SEO guides, unannounced code leaks, multi-event recaps, and foreign aggregators).
    """
    clean_title = (title or "").strip()
    if not clean_title:
        return False
    if _FOREIGN_SCRIPT_SIGNAL_RE.search(clean_title):
        return False
    if EVERGREEN_GUIDE_RE.search(clean_title):
        return False
    if RUMOR_RECAP_EXCLUDE_RE.search(clean_title):
        return False
    combined = f"{clean_title} {content or ''}"
    if not CAMPAIGN_AI_ENTITY_RE.search(combined):
        return False
    return bool(CAMPAIGN_EVENT_RE.search(combined))


def _parse_entry_utc(entry: Dict[str, object]) -> Optional[datetime]:
    for key in ("published_parsed", "updated_parsed", "created_parsed"):
        ts_struct = entry.get(key)
        if ts_struct:
            try:
                return datetime.fromtimestamp(timegm(ts_struct), tz=UTC_TZ)  # type: ignore[arg-type]
            except Exception:
                continue
    return None


def _extract_google_news_source_name(entry: Dict[str, object], fallback: str) -> str:
    src = entry.get("source")
    if isinstance(src, dict) and src.get("title"):
        return str(src["title"]).strip()
    title = str(entry.get("title") or "")
    if " - " in title:
        tail = title.rsplit(" - ", 1)[-1].strip()
        if 2 <= len(tail) <= 45:
            return tail
    return fallback


def _fetch_rss_campaign_signals(
    *,
    source_name: str,
    url: str,
    is_official: bool,
    is_google_news: bool,
    window_start_utc: datetime,
    window_end_utc: datetime,
    user_agent: str,
) -> List[RawCampaignSignal]:
    results: List[RawCampaignSignal] = []
    try:
        headers = {
            "User-Agent": user_agent,
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
        }
        fetched = safe_stream_get(
            url,
            headers=headers,
            timeout_seconds=15.0,
            max_bytes=5_000_000,
            max_redirects=3,
        )
        if not fetched:
            return results
        _, content_bytes = fetched
        feed = feedparser.parse(content_bytes)

        for entry in feed.entries:
            pub_utc = _parse_entry_utc(entry)
            if pub_utc is None or not (window_start_utc <= pub_utc <= window_end_utc):
                continue

            title = _clean_html_text(str(entry.get("title") or ""), max_chars=300)
            link = str(entry.get("link") or "").strip()
            if not title or not validate_public_http_url(link, resolve_dns=False):
                continue

            summary_parts: List[str] = []
            for key in ("summary", "description"):
                if entry.get(key):
                    summary_parts.append(str(entry[key]))
            snippet = _clean_html_text(" ".join(summary_parts), max_chars=1600)

            if not is_campaign_or_reset_headline(title, snippet):
                continue

            display_source = (
                _extract_google_news_source_name(entry, source_name)
                if is_google_news
                else source_name
            )
            if _FOREIGN_SCRIPT_SIGNAL_RE.search(display_source):
                continue
            official_flag = is_official or (
                not is_google_news and is_official_domain(link)
            )
            results.append(
                RawCampaignSignal(
                    raw_id=_hash_id(f"camp|{link}"),
                    source_name=display_source,
                    is_official_source=official_flag,
                    title=title,
                    url=link,
                    published_at_utc=pub_utc.isoformat(),
                    published_at_ict=pub_utc.astimezone(ICT_TZ).isoformat(),
                    raw_content=snippet or title,
                )
            )

        logger.info("Campaign RSS %-28s -> %d matched", source_name, len(results))
    except Exception as exc:
        logger.warning("Failed fetching campaign RSS '%s': %s", source_name, exc)
    return results


def _fetch_hn_campaign_signals(
    *,
    window_start_utc: datetime,
    window_end_utc: datetime,
    user_agent: str,
) -> List[RawCampaignSignal]:
    results: List[RawCampaignSignal] = []
    start_ts = int(window_start_utc.timestamp())
    end_ts = int(window_end_utc.timestamp())
    endpoint = "https://hn.algolia.com/api/v1/search_by_date"
    headers = {"User-Agent": user_agent, "Accept": "application/json"}
    seen_ids: Set[str] = set()

    with httpx.Client(timeout=15.0, headers=headers) as client:
        for query in _HN_CAMPAIGN_QUERIES:
            try:
                resp = client.get(
                    endpoint,
                    params={
                        "query": query,
                        "tags": "story",
                        "page": 0,
                        "hitsPerPage": 30,
                        "numericFilters": (
                            f"created_at_i>={start_ts},created_at_i<={end_ts},points>=8"
                        ),
                    },
                )
                resp.raise_for_status()
                for hit in resp.json().get("hits") or []:
                    obj_id = str(hit.get("objectID") or "").strip()
                    if not obj_id or not obj_id.isdigit() or obj_id in seen_ids:
                        continue
                    title = _clean_html_text(str(hit.get("title") or ""), max_chars=300)
                    story_text = _clean_html_text(str(hit.get("story_text") or ""), max_chars=1400)
                    ext_url = str(hit.get("url") or "").strip()
                    hn_url = f"https://news.ycombinator.com/item?id={obj_id}"
                    target_url = (
                        ext_url
                        if ext_url and validate_public_http_url(ext_url, resolve_dns=False)
                        else hn_url
                    )

                    if not is_campaign_or_reset_headline(title, story_text):
                        continue

                    created_ts = hit.get("created_at_i")
                    if not created_ts:
                        continue
                    pub_utc = datetime.fromtimestamp(float(created_ts), tz=UTC_TZ)
                    seen_ids.add(obj_id)

                    body_parts = [story_text] if story_text else [title]
                    if target_url != hn_url:
                        body_parts.append(f"HN discussion: {hn_url}")
                    points = int(hit.get("points") or 0)
                    comments = int(hit.get("num_comments") or 0)
                    body_parts.append(f"(HN points={points}, comments={comments})")

                    results.append(
                        RawCampaignSignal(
                            raw_id=_hash_id(f"camp|hn|{obj_id}"),
                            source_name="Hacker News" if target_url == hn_url else f"HN · {urlparse(target_url).hostname or 'link'}",
                            is_official_source=is_official_domain(target_url),
                            title=title,
                            url=target_url,
                            published_at_utc=pub_utc.isoformat(),
                            published_at_ict=pub_utc.astimezone(ICT_TZ).isoformat(),
                            raw_content=" | ".join(body_parts),
                        )
                    )
            except Exception as exc:
                logger.warning("Failed HN campaign query '%s': %s", query, exc)

    logger.info("Campaign HN Algolia           -> %d matched", len(results))
    return results


def fetch_campaign_signals(
    config: PipelineConfig,
    window_start_utc: datetime,
    window_end_utc: datetime,
    *,
    extra_raw_items: Optional[Sequence[RawScrapedItem]] = None,
    max_signals: int = 40,
) -> List[RawCampaignSignal]:
    """
    Aggregates free, zero-key signals for AI token quota resets & promo campaigns across
    Google News RSS, TestingCatalog, GitHub Copilot Changelog, HN Algolia, and main
    pipeline items passed via `extra_raw_items`.
    """
    lookback_days = max(1, min(60, int((window_end_utc - window_start_utc).total_seconds() // 86400) + 1))
    candidates: List[RawCampaignSignal] = []

    # 1. Google News targeted RSS feeds
    for label, query in _GOOGLE_NEWS_QUERIES:
        gnews_url = (
            "https://news.google.com/rss/search?"
            + urlencode(
                {
                    "q": f"{query} when:{lookback_days}d",
                    "hl": "en-US",
                    "gl": "US",
                    "ceid": "US:en",
                }
            )
        )
        candidates.extend(
            _fetch_rss_campaign_signals(
                source_name=label,
                url=gnews_url,
                is_official=False,
                is_google_news=True,
                window_start_utc=window_start_utc,
                window_end_utc=window_end_utc,
                user_agent=config.http_user_agent,
            )
        )

    # 2. Supplementary free AI news & official changelog feeds
    for label, feed_url, is_off in _EXTRA_CAMPAIGN_RSS_FEEDS:
        candidates.extend(
            _fetch_rss_campaign_signals(
                source_name=label,
                url=feed_url,
                is_official=is_off,
                is_google_news=False,
                window_start_utc=window_start_utc,
                window_end_utc=window_end_utc,
                user_agent=config.http_user_agent,
            )
        )

    # 3. Hacker News official Algolia API
    candidates.extend(
        _fetch_hn_campaign_signals(
            window_start_utc=window_start_utc,
            window_end_utc=window_end_utc,
            user_agent=config.http_user_agent,
        )
    )

    # 4. Cross-feed passthrough from today's main RSS / Community pipeline items
    if extra_raw_items:
        passthrough = 0
        for item in extra_raw_items:
            if not is_campaign_or_reset_headline(item.title, item.raw_content):
                continue
            candidates.append(
                RawCampaignSignal(
                    raw_id=_hash_id(f"camp|pass|{item.url}"),
                    source_name=item.source_name,
                    is_official_source=item.is_official_source or is_official_domain(item.url),
                    title=item.title,
                    url=item.url,
                    published_at_utc=item.published_at_utc,
                    published_at_ict=item.published_at_ict,
                    raw_content=_clean_html_text(item.raw_content, max_chars=1600),
                )
            )
            passthrough += 1
        if passthrough:
            logger.info("Campaign passthrough          -> %d matched from main pipeline", passthrough)

    # Deduplicate by canonical URL, normalized title key, and Jaccard fuzzy title similarity
    candidates.sort(
        key=lambda x: (x.is_official_source, x.published_at_utc),
        reverse=True,
    )
    seen_urls: Set[str] = set()
    seen_titles: Set[str] = set()
    kept_raw_titles: List[str] = []
    unique: List[RawCampaignSignal] = []

    for sig in candidates:
        c_url = canonicalize_url(sig.url)
        t_key = _normalize_title_key(sig.title)
        if c_url in seen_urls or (t_key and t_key in seen_titles):
            continue
        if any(_are_titles_fuzzy_duplicate(sig.title, existing_t) for existing_t in kept_raw_titles):
            continue
        seen_urls.add(c_url)
        if t_key:
            seen_titles.add(t_key)
        kept_raw_titles.append(sig.title)
        unique.append(sig)
        if len(unique) >= max_signals:
            break

    # Fetch direct publisher snippets (skip opaque Google News redirect blobs) when short
    fetched_snippets = 0
    for idx, sig in enumerate(unique):
        if fetched_snippets >= 12:
            break
        if len(sig.raw_content or "") >= 350 or "news.google.com/rss/" in sig.url.lower():
            continue
        fetched_snippets += 1
        snippet = fetch_readable_article_text(
            sig.url,
            user_agent=config.http_user_agent,
            timeout_seconds=10.0,
            max_chars=1800,
        )
        if snippet and len(snippet) > len(sig.raw_content or "") + 80:
            unique[idx] = sig.model_copy(update={"raw_content": snippet})

    logger.info(
        "Campaign fetcher total: %d unique signal(s) from %d raw candidates (lookback=%dd, enriched=%d).",
        len(unique),
        len(candidates),
        lookback_days,
        fetched_snippets,
    )
    return unique
