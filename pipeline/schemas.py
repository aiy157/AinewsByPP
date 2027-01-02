"""
End-to-End Data Contracts & JSON Schemas for the Ainews Pipeline (v2.3).
Supports:
  - Optional external image_url & image_credit extracted from RSS / og:image
  - Optional companion extra_source_urls (e.g. external article linked from HN / Lobste.rs)
  - Executive TL;DR (tldr_th) & Quick-scan Key Facts Strip (key_facts)
  - Category-adaptive 3-to-5 Section Deep-Dive Thai Briefs (summary_bullets)
  - Per-item Asia/Bangkok ISO week_id & midweek/weekend cycle derivation (`derive_ict_week_and_cycle`)
Ensures strict schema alignment across:
  Ingestion (RSS/Community) -> Stage 1 (Haiku 5.5) -> Stage 2 (Sonnet 5.5) -> Supabase -> React Frontend
"""

from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, Tuple
import re
from urllib.parse import urlparse
from zoneinfo import ZoneInfo
from pydantic import BaseModel, Field, field_validator, model_validator

_ICT_TZ = ZoneInfo("Asia/Bangkok")

# ==============================================================================
# 1. Shared Domain Literals & Constants
# ==============================================================================

BatchType = Literal["midweek", "weekend"]
NewsStatus = Literal["verified", "rumor"]
VerifiedCategory = Literal[
    "models_updates",
    "benchmarks_testing",
    "partnerships_deals",
    "policy_rules",
]
CompanyTag = Literal[
    "OpenAI",
    "Anthropic",
    "Google",
    "Meta",
    "xAI",
    "DeepSeek",
    "Open-Source",
    "Other",
]

VALID_COMPANY_TAGS: List[str] = [
    "OpenAI",
    "Anthropic",
    "Google",
    "Meta",
    "xAI",
    "DeepSeek",
    "Open-Source",
    "Other",
]

VALID_VERIFIED_CATEGORIES: List[str] = [
    "models_updates",
    "benchmarks_testing",
    "partnerships_deals",
    "policy_rules",
]


# ==============================================================================
# 2. Shared Sub-Models (Sources & Key Facts Strip)
# ==============================================================================

class SourceUrlItem(BaseModel):
    title: str = Field(..., min_length=1, description="Source name, e.g. 'OpenAI Blog', 'TechCrunch', 'r/LocalLLaMA'")
    url: str = Field(..., min_length=8, description="Direct HTTP/HTTPS URL to the original source")
    is_official: bool = Field(
        default=False,
        description="True if official company blog or ArXiv paper; False if press/media or Reddit thread",
    )

    @field_validator("url")
    @classmethod
    def validate_http_url(cls, v: str) -> str:
        cleaned = v.strip()
        if any(ch in cleaned for ch in ("\r", "\n", "\x00")):
            raise ValueError("URL contains control characters")
        parsed = urlparse(cleaned)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
            raise ValueError("Source URL must be a valid http(s) URL")
        return cleaned


def _sanitize_optional_image_url(value: Any) -> Optional[str]:
    if not value or not isinstance(value, str):
        return None
    cleaned = value.strip()
    if any(ch in cleaned for ch in ("\r", "\n", "\x00")):
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        return None
    return cleaned


class KeyFactItem(BaseModel):
    label: str = Field(..., min_length=1, max_length=120, description="Short Thai metric label e.g. 'ลดต้นทุน Input'")
    value: str = Field(..., min_length=1, max_length=200, description="Concise metric/spec value e.g. 'สูงสุด 75%'")


def _normalize_slug(value: Any) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(value or "").lower()).strip("-")
    return s or "ai-news-item"


def _normalize_company_tags(value: Any) -> List[str]:
    if not isinstance(value, list) or not value:
        return ["Other"]
    valid_lookup = {tag.lower(): tag for tag in VALID_COMPANY_TAGS}
    result: List[str] = []
    for raw in value:
        key = str(raw or "").strip().lower()
        mapped = valid_lookup.get(key, "Other")
        if mapped not in result:
            result.append(mapped)
    return result or ["Other"]


# ==============================================================================
# 3. Ingestion Layer Schema (Python RSS & Reddit Scraper Output)
# ==============================================================================

class RawScrapedItem(BaseModel):
    raw_id: str = Field(..., description="SHA-256 hash of canonical URL or GUID")
    status: NewsStatus = Field(..., description="Locked at source: 'verified' (RSS) or 'rumor' (Reddit)")
    source_name: str = Field(..., description="Feed or subreddit name")
    is_official_source: bool = Field(..., description="Whether the source is an official blog/research repo")
    default_company_tag: CompanyTag = Field(default="Other")
    title: str = Field(..., description="Original article or Reddit thread title")
    url: str = Field(..., description="Canonical link")
    image_url: Optional[str] = Field(
        default=None,
        description="Direct external image URL extracted from RSS media/enclosure, Reddit preview, or og:image",
    )
    image_credit: Optional[str] = Field(
        default=None,
        description="Attribution label for the extracted image (usually the source name)",
    )
    published_at_utc: str = Field(..., description="ISO-8601 UTC timestamp")
    published_at_ict: str = Field(..., description="ISO-8601 Asia/Bangkok (+07:00) timestamp")
    raw_content: str = Field(..., description="Cleaned text snippet/summary from RSS or Reddit selftext")
    engagement_hint: Optional[str] = Field(
        default=None,
        description="Optional Reddit score/comments or flair metadata (e.g. 'score=340, comments=85, flair=Rumor')",
    )
    extra_source_urls: List[SourceUrlItem] = Field(
        default_factory=list,
        description="Optional companion verified URLs from the same item (e.g. external article discussed on Hacker News/Lobste.rs)",
    )


# ==============================================================================
# 4. Stage 1 Schema: Haiku 5.5 (Lossless Deep Fact Extraction & Clustering)
# ==============================================================================

class Stage1ClusterItem(BaseModel):
    cluster_slug: str = Field(
        ...,
        pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$",
        description="Unique kebab-case identifier for the story topic",
    )
    status: NewsStatus = Field(
        ...,
        description="Strictly preserved from input items ('verified' or 'rumor'). Never mix verified and rumor.",
    )
    company_tags: List[CompanyTag] = Field(
        ...,
        min_length=1,
        description="List of involved AI companies from the allowed enum list",
    )
    canonical_title_en: str = Field(
        ...,
        description="Concise English headline representing the merged story cluster",
    )
    image_url: Optional[str] = Field(
        default=None,
        description="Best verified external image URL chosen from merged source items (preferring official source image)",
    )
    image_credit: Optional[str] = Field(
        default=None,
        description="Source name credit for image_url",
    )
    extracted_facts: List[str] = Field(
        ...,
        min_length=1,
        max_length=15,
        description=(
            "5 to 10 lossless, in-depth factual points covering: (1) background/context, "
            "(2) technical specs/architecture, (3) exact benchmarks/pricing/numbers, "
            "(4) availability/licensing/rollout schedule, and (5) industry impact/caveats."
        ),
    )
    source_urls: List[SourceUrlItem] = Field(
        ...,
        min_length=1,
        description="All deduplicated URLs supporting this story, with official links first",
    )
    latest_published_at_utc: str = Field(
        ...,
        description="Most recent ISO-8601 UTC timestamp among the merged articles in this cluster",
    )

    @field_validator("cluster_slug", mode="before")
    @classmethod
    def sanitize_slug(cls, v: Any) -> str:
        return _normalize_slug(v)

    @field_validator("company_tags", mode="before")
    @classmethod
    def sanitize_company_tags(cls, v: Any) -> List[str]:
        return _normalize_company_tags(v)

    @field_validator("image_url", mode="before")
    @classmethod
    def sanitize_image_url(cls, v: Any) -> Optional[str]:
        return _sanitize_optional_image_url(v)


class Stage1BatchOutput(BaseModel):
    clusters: List[Stage1ClusterItem] = Field(
        ...,
        description="Deduplicated and lossless fact-extracted news clusters ready for Stage 2",
    )


# ==============================================================================
# 5. Stage 2 Schema: Opus 5.5 (Ultra-Detailed 5-Dimension Thai Editorial Brief)
# ==============================================================================

class Stage2NewsItem(BaseModel):
    cluster_slug: str = Field(
        ...,
        pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$",
        description="Unique kebab-case slug identifier carried over or unified from Stage 1",
    )
    status: NewsStatus = Field(
        ...,
        description="'verified' for main news beats, 'rumor' for isolated Rumor Radar",
    )
    category: Optional[VerifiedCategory] = Field(
        default=None,
        description=(
            "Required for status='verified' ('models_updates', 'benchmarks_testing', "
            "'partnerships_deals', 'policy_rules'). MUST be null for status='rumor'."
        ),
    )
    company_tags: List[CompanyTag] = Field(
        ...,
        min_length=1,
        description="One or more AI company tags",
    )
    image_url: Optional[str] = Field(
        default=None,
        description="Passed through directly from Stage 1 cluster if present; NULL if no real source image exists",
    )
    image_credit: Optional[str] = Field(
        default=None,
        description="Passed through from Stage 1 when image_url is set",
    )
    title_th: str = Field(
        ...,
        min_length=5,
        max_length=400,
        description="Authoritative, clear Thai headline summarizing the core development",
    )
    tldr_th: str = Field(
        ...,
        min_length=10,
        max_length=1000,
        description="1 to 2 crisp Thai sentences giving an immediate executive summary for preview cards & reader lead",
    )
    key_facts: List[KeyFactItem] = Field(
        default_factory=list,
        max_length=6,
        description="3 to 4 structured key facts/metrics for the quick-scan strip at the top of the reader view",
    )
    summary_bullets: List[str] = Field(
        ...,
        min_length=3,
        max_length=6,
        description=(
            "Exactly 5 ultra-detailed Thai sections (each 2-4 comprehensive sentences) prefixed with clear labels: "
            "Verified -> 'ที่มาและบริบท:', 'เจาะลึกสเปกและกลไกเทคนิค:', 'ตัวเลขและผลเปรียบเทียบ:', "
            "'การเข้าถึงและเงื่อนไขการใช้งาน:', 'ผลกระทบและข้อสังเกตที่ควรรู้:' | "
            "Rumor -> 'จุดเริ่มต้นของเบาะแส:', 'รายละเอียดสเปกที่หลุดออกมา:', 'หลักฐานและบริบทแวดล้อม:', "
            "'ผลกระทบที่คาดการณ์:', 'ระดับความน่าเชื่อถือและข้อควรระวัง:'"
        ),
    )
    source_urls: List[SourceUrlItem] = Field(
        ...,
        min_length=1,
        description="Deduplicated official and reference links",
    )
    importance_score: int = Field(
        default=5,
        ge=1,
        le=10,
        description="Editorial importance score (1-10) for sorting inside each category/zone",
    )
    published_at: str = Field(
        ...,
        description="ISO-8601 timestamp of the news item",
    )

    @field_validator("cluster_slug", mode="before")
    @classmethod
    def sanitize_slug(cls, v: Any) -> str:
        return _normalize_slug(v)

    @field_validator("company_tags", mode="before")
    @classmethod
    def sanitize_company_tags(cls, v: Any) -> List[str]:
        return _normalize_company_tags(v)

    @field_validator("image_url", mode="before")
    @classmethod
    def sanitize_image_url(cls, v: Any) -> Optional[str]:
        return _sanitize_optional_image_url(v)

    @model_validator(mode="after")
    def validate_status_and_category(self) -> "Stage2NewsItem":
        if self.status == "verified" and self.category is None:
            raise ValueError("Verified news items MUST specify a valid category.")
        if self.status == "rumor" and self.category is not None:
            self.category = None
        return self


class Stage2EditorialOutput(BaseModel):
    week_id: str = Field(..., pattern=r"^\d{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$")
    batch_type: BatchType
    items: List[Stage2NewsItem] = Field(
        default_factory=list,
        description="Final curated 5-dimension Thai news briefs (verified across 4 categories + 0-3 top rumors)",
    )
    superseded_rumor_slugs: List[str] = Field(
        default_factory=list,
        description=(
            "Exact cluster_slug values of prior status='rumor' topics from <prior_published_topics> "
            "that are now officially confirmed or superseded by a 'verified' item in this run. "
            "The pipeline removes these obsolete rumors from Supabase to avoid Rumor+Verified duplicates."
        ),
    )

    @field_validator("superseded_rumor_slugs", mode="before")
    @classmethod
    def sanitize_superseded_slugs(cls, v: Any) -> List[str]:
        if not isinstance(v, list):
            return []
        cleaned: List[str] = []
        for raw in v:
            slug = _normalize_slug(raw)
            if slug and slug != "ai-news-item" and slug not in cleaned:
                cleaned.append(slug)
        return cleaned


# ==============================================================================
# 6. Supabase Database Row Payload Helper
# ==============================================================================

def derive_ict_week_and_cycle(
    published_at_iso: str,
    fallback_week_id: str,
    fallback_batch_type: BatchType,
) -> Tuple[str, BatchType]:
    """
    Computes canonical ISO week_id (Mon-Sun) and batch_type ('midweek' Mon-Thu vs
    'weekend' Fri-Sun) strictly from the item's published_at timestamp in Asia/Bangkok.
    Prevents Sunday items from leaking into next week's W+1 or Thursday items splitting cycles.
    """
    raw = (published_at_iso or "").strip()
    if not raw:
        return fallback_week_id, fallback_batch_type
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_ICT_TZ)
        dt_ict = dt.astimezone(_ICT_TZ)
        iso_year, iso_week, iso_dow = dt_ict.isocalendar()
        derived_week = f"{iso_year}-W{iso_week:02d}"
        derived_batch: BatchType = "midweek" if iso_dow <= 4 else "weekend"
        return derived_week, derived_batch
    except Exception:
        return fallback_week_id, fallback_batch_type


def to_supabase_row(week_id: str, batch_type: BatchType, item: Stage2NewsItem) -> Dict[str, Any]:
    """Converts a validated Stage2NewsItem into a dict matching public.news_items columns."""
    item_week_id, item_batch_type = derive_ict_week_and_cycle(
        item.published_at,
        fallback_week_id=week_id,
        fallback_batch_type=batch_type,
    )
    return {
        "week_id": item_week_id,
        "batch_type": item_batch_type,
        "status": item.status,
        "category": item.category if item.status == "verified" else None,
        "company_tags": item.company_tags,
        "image_url": item.image_url,
        "image_credit": item.image_credit if item.image_url else None,
        "title_th": item.title_th.strip(),
        "tldr_th": item.tldr_th.strip(),
        "key_facts": [kf.model_dump() for kf in item.key_facts],
        "summary_bullets": [b.strip() for b in item.summary_bullets],
        "source_urls": [s.model_dump() for s in item.source_urls],
        "importance_score": item.importance_score,
        "cluster_slug": item.cluster_slug,
        "published_at": item.published_at,
    }


# ==============================================================================
# 7. Token Quota Resets & AI Campaigns Schema (`public.token_campaigns`)
# ==============================================================================

CampaignEventType = Literal["token_reset", "campaign", "both"]


class RawCampaignSignal(BaseModel):
    raw_id: str = Field(..., description="SHA-256 hash of canonical URL")
    source_name: str = Field(..., description="Publisher or feed name")
    is_official_source: bool = Field(default=False)
    title: str = Field(..., min_length=1)
    url: str = Field(..., min_length=8)
    published_at_utc: str
    published_at_ict: str
    raw_content: str = Field(default="")


def _clean_optional_text(value: Any) -> Optional[str]:
    if value is None:
        return None
    cleaned = str(value).strip()
    if not cleaned or cleaned.lower() in ("null", "none", "n/a", "-"):
        return None
    return cleaned


def _clean_optional_iso(value: Any) -> Optional[str]:
    cleaned = _clean_optional_text(value)
    if not cleaned:
        return None
    try:
        dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_ICT_TZ)
        return dt.isoformat()
    except Exception:
        return None


class TokenCampaignItem(BaseModel):
    campaign_slug: str = Field(
        ...,
        pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$",
        description="Unique kebab-case identifier for idempotent upsert",
    )
    event_type: CampaignEventType = Field(
        ...,
        description="'token_reset', 'campaign', or 'both'",
    )
    provider: str = Field(
        ...,
        min_length=1,
        max_length=60,
        description="AI provider name e.g. 'Anthropic', 'OpenAI', 'Google', 'Cursor', 'GitHub Copilot'",
    )
    affected_plans: str = Field(
        default="ผู้ใช้ทั่วไป",
        min_length=1,
        max_length=120,
        description="Concise Thai/English plan scope e.g. 'Pro / Max / Team'",
    )
    title_th: str = Field(..., min_length=5, max_length=320)
    summary_th: str = Field(..., min_length=10, max_length=1200)
    benefit_highlight: str = Field(..., min_length=2, max_length=160)
    conditions_th: Optional[str] = Field(default=None, max_length=800)
    thai_time_summary: str = Field(
        ...,
        min_length=4,
        max_length=400,
        description="Thailand time (Asia/Bangkok ICT UTC+7) summary in Common Era",
    )
    starts_at: Optional[str] = None
    ends_at: Optional[str] = None
    reset_at: Optional[str] = None
    is_official: bool = Field(default=False)
    source_urls: List[SourceUrlItem] = Field(..., min_length=1)
    published_at: str = Field(..., description="ISO-8601 publication timestamp")

    @field_validator("campaign_slug", mode="before")
    @classmethod
    def sanitize_campaign_slug(cls, v: Any) -> str:
        return _normalize_slug(v)

    @field_validator("conditions_th", mode="before")
    @classmethod
    def sanitize_conditions(cls, v: Any) -> Optional[str]:
        return _clean_optional_text(v)

    @field_validator("starts_at", "ends_at", "reset_at", mode="before")
    @classmethod
    def sanitize_optional_timestamps(cls, v: Any) -> Optional[str]:
        return _clean_optional_iso(v)

    @field_validator("affected_plans", mode="before")
    @classmethod
    def sanitize_plans(cls, v: Any) -> str:
        cleaned = _clean_optional_text(v)
        return cleaned[:120] if cleaned else "ผู้ใช้ทั่วไป"

    @field_validator("provider", mode="before")
    @classmethod
    def sanitize_provider(cls, v: Any) -> str:
        cleaned = _clean_optional_text(v)
        return cleaned[:60] if cleaned else "Other"


class CampaignExtractionOutput(BaseModel):
    campaigns: List[TokenCampaignItem] = Field(default_factory=list)


def to_supabase_campaign_row(item: TokenCampaignItem) -> Dict[str, Any]:
    """Converts a validated TokenCampaignItem into a dict matching public.token_campaigns."""
    return {
        "campaign_slug": item.campaign_slug,
        "event_type": item.event_type,
        "provider": item.provider.strip(),
        "affected_plans": item.affected_plans.strip(),
        "title_th": item.title_th.strip(),
        "summary_th": item.summary_th.strip(),
        "benefit_highlight": item.benefit_highlight.strip(),
        "conditions_th": item.conditions_th.strip() if item.conditions_th else None,
        "thai_time_summary": item.thai_time_summary.strip(),
        "starts_at": item.starts_at,
        "ends_at": item.ends_at,
        "reset_at": item.reset_at,
        "is_official": item.is_official,
        "source_urls": [s.model_dump() for s in item.source_urls],
        "published_at": item.published_at,
    }
