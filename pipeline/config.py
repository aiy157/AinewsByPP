"""
Central Configuration & Strict Timezone/Windowing Management for Ainews Pipeline.
All scheduling and period boundaries strictly follow Asia/Bangkok (ICT, UTC+7).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional, Tuple
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

from pipeline.schemas import BatchType

# Load root .env automatically when running locally
PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")

ICT_TZ = ZoneInfo(os.getenv("TIMEZONE", "Asia/Bangkok"))
UTC_TZ = timezone.utc

DEFAULT_OPENAI_COMPAT_BASE_URL = "https://api.prod.adaptionlabs.ai/api/v1"
DEFAULT_OPENAI_COMPAT_STAGE1_MODEL = "qwen4-35b-a3b"
DEFAULT_OPENAI_COMPAT_STAGE2_MODEL = "qwen-SEA-LION-v5-397b-a17b-plus"
DEFAULT_ANTHROPIC_STAGE1_MODEL = "claude-haiku-5-5"
DEFAULT_ANTHROPIC_STAGE2_MODEL = "claude-sonnet-5-5"


def normalize_ai_provider(
    raw_provider: str,
    *,
    has_openai_compat_key: bool = False,
    has_anthropic_key: bool = False,
) -> str:
    """
    Normalizes AI_PROVIDER into canonical 'openai_compat' or 'anthropic'.
    When unset/auto: prefers 'openai_compat' if ADAPTION_API_KEY/OPENAI_COMPAT_API_KEY
    is present, else 'anthropic' if ANTHROPIC_API_KEY is present, else 'openai_compat'.
    """
    cleaned = (raw_provider or "").strip().lower()
    if cleaned in ("openai_compat", "openai", "adaption", "adaptionlabs", "adaptionlab"):
        return "openai_compat"
    if cleaned in ("anthropic", "claude"):
        return "anthropic"
    if cleaned in ("", "auto"):
        if has_openai_compat_key:
            return "openai_compat"
        if has_anthropic_key:
            return "anthropic"
        return "openai_compat"
    raise ValueError(
        f"Unsupported AI_PROVIDER='{raw_provider}'. Expected 'openai_compat' or 'anthropic'."
    )


@dataclass(frozen=True)
class PipelineConfig:
    # Active AI Provider ('openai_compat' | 'anthropic') & Models
    ai_provider: str
    stage1_model: str
    stage2_model: str
    stage2_thinking_budget: int

    # OpenAI-Compatible API (e.g., Adaption Labs https://api.prod.adaptionlabs.ai/api/v1)
    openai_compat_base_url: str
    openai_compat_api_key: str
    openai_compat_max_tokens: int
    openai_compat_request_timeout_seconds: int
    openai_compat_stream: bool
    openai_compat_json_mode: bool
    openai_compat_temperature: Optional[float]
    openai_compat_max_concurrency: int

    # Anthropic API (Optional / Fallback Provider)
    anthropic_api_key: str

    # Batch API Polling & Fallback Timeouts (Option 3B: total <= 45 mins)
    batch_stage1_timeout_seconds: int
    batch_stage2_timeout_seconds: int
    batch_poll_interval_seconds: int

    # Supabase Credentials
    supabase_url: str
    supabase_service_role_key: str

    # Ingestion Quotas (Decision 2A: 125 Verified + 25 Rumor = 150 total)
    max_verified_items: int
    max_rumor_items: int
    stage1_max_input_tokens_per_chunk: int
    default_lookback_hours: int
    dedup_lookback_days: int

    # Reddit API Credentials (Optional OAuth2 for oauth.reddit.com) & Filter Thresholds
    reddit_client_id: str
    reddit_client_secret: str
    reddit_min_score: int
    reddit_min_comments: int
    http_user_agent: str

    # Image Extraction Caps (Decision A: External URL + og:image fallback)
    enable_og_image_fetch: bool
    og_image_timeout_seconds: float
    og_image_max_fetches: int


def load_config(override_provider: Optional[str] = None) -> PipelineConfig:
    openai_compat_api_key = (
        os.getenv("OPENAI_COMPAT_API_KEY", "").strip()
        or os.getenv("ADAPTION_API_KEY", "").strip()
    )
    anthropic_api_key = os.getenv("ANTHROPIC_API_KEY", "").strip()

    raw_provider = (
        override_provider
        if override_provider and override_provider != "auto"
        else os.getenv("AI_PROVIDER", "")
    )
    ai_provider = normalize_ai_provider(
        raw_provider,
        has_openai_compat_key=bool(openai_compat_api_key),
        has_anthropic_key=bool(anthropic_api_key),
    )

    default_s1 = (
        DEFAULT_OPENAI_COMPAT_STAGE1_MODEL
        if ai_provider == "openai_compat"
        else DEFAULT_ANTHROPIC_STAGE1_MODEL
    )
    default_s2 = (
        DEFAULT_OPENAI_COMPAT_STAGE2_MODEL
        if ai_provider == "openai_compat"
        else DEFAULT_ANTHROPIC_STAGE2_MODEL
    )

    raw_temp = os.getenv("OPENAI_COMPAT_TEMPERATURE", "").strip()
    parsed_temp = float(raw_temp) if raw_temp else None

    openai_compat_base_url = (
        os.getenv("OPENAI_COMPAT_BASE_URL", "").strip()
        or os.getenv("ADAPTION_BASE_URL", "").strip()
        or DEFAULT_OPENAI_COMPAT_BASE_URL
    ).rstrip("/")

    return PipelineConfig(
        ai_provider=ai_provider,
        stage1_model=os.getenv("STAGE1_MODEL", "").strip() or default_s1,
        stage2_model=os.getenv("STAGE2_MODEL", "").strip() or default_s2,
        stage2_thinking_budget=int(os.getenv("STAGE2_THINKING_BUDGET", "4000")),
        openai_compat_base_url=openai_compat_base_url,
        openai_compat_api_key=openai_compat_api_key,
        openai_compat_max_tokens=int(os.getenv("OPENAI_COMPAT_MAX_TOKENS", "48000")),
        openai_compat_request_timeout_seconds=int(
            os.getenv("OPENAI_COMPAT_REQUEST_TIMEOUT_SECONDS", "600")
        ),
        openai_compat_stream=os.getenv("OPENAI_COMPAT_STREAM", "true").lower() == "true",
        openai_compat_json_mode=os.getenv("OPENAI_COMPAT_JSON_MODE", "false").lower() == "true",
        openai_compat_temperature=parsed_temp,
        openai_compat_max_concurrency=max(
            1, min(4, int(os.getenv("OPENAI_COMPAT_MAX_CONCURRENCY", "1")))
        ),
        anthropic_api_key=anthropic_api_key,
        batch_stage1_timeout_seconds=int(os.getenv("BATCH_STAGE1_TIMEOUT_SECONDS", "1200")),
        batch_stage2_timeout_seconds=int(os.getenv("BATCH_STAGE2_TIMEOUT_SECONDS", "1200")),
        batch_poll_interval_seconds=int(os.getenv("BATCH_POLL_INTERVAL_SECONDS", "30")),
        supabase_url=os.getenv("SUPABASE_URL", "").strip(),
        supabase_service_role_key=os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip(),
        max_verified_items=int(os.getenv("MAX_VERIFIED_ITEMS", "125")),
        max_rumor_items=int(os.getenv("MAX_RUMOR_ITEMS", "25")),
        stage1_max_input_tokens_per_chunk=int(
            os.getenv("STAGE1_MAX_INPUT_TOKENS_PER_CHUNK", "100000")
        ),
        default_lookback_hours=int(os.getenv("DEFAULT_LOOKBACK_HOURS", "28")),
        dedup_lookback_days=int(os.getenv("DEDUP_LOOKBACK_DAYS", "7")),
        reddit_client_id=os.getenv("REDDIT_CLIENT_ID", "").strip(),
        reddit_client_secret=os.getenv("REDDIT_CLIENT_SECRET", "").strip(),
        reddit_min_score=int(os.getenv("REDDIT_MIN_SCORE", "20")),
        reddit_min_comments=int(os.getenv("REDDIT_MIN_COMMENTS", "5")),
        http_user_agent=os.getenv(
            "REDDIT_USER_AGENT",
            "Mozilla/5.0 (compatible; AinewsBot/1.0; +https://github.com/ainews)",
        ).strip(),
        enable_og_image_fetch=os.getenv("ENABLE_OG_IMAGE_FETCH", "true").lower() == "true",
        og_image_timeout_seconds=float(os.getenv("OG_IMAGE_TIMEOUT_SECONDS", "5.0")),
        og_image_max_fetches=int(os.getenv("OG_IMAGE_MAX_FETCHES", "45")),
    )


def resolve_batch_type_and_window(
    now_utc: Optional[datetime] = None,
    override_batch_type: Optional[BatchType] = None,
    custom_lookback_hours: Optional[int] = None,
    default_lookback_hours: int = 28,
) -> Tuple[str, BatchType, datetime, datetime]:
    """
    Computes the canonical ISO week_id, batch_type ('midweek' | 'weekend'),
    and exact UTC time window based on Asia/Bangkok (ICT, UTC+7) daily schedule:
      - Daily run (04:15 AM ICT -> finishes by 05:00 AM ICT): default 28h lookback
        (24h cycle + 4h overlap buffer for delayed RSS timestamps, deduped against DB).
      - batch_type stays 'midweek' (Mon-Thu ICT) / 'weekend' (Fri-Sun ICT) to preserve
        full compatibility with Supabase CHECK constraints without DB migrations.
    """
    ref_utc = (now_utc or datetime.now(UTC_TZ)).astimezone(UTC_TZ)
    ref_ict = ref_utc.astimezone(ICT_TZ)

    # Determine batch_type automatically from ICT weekday if not overridden
    # Python weekday(): Mon=0, Tue=1, Wed=2, Thu=3, Fri=4, Sat=5, Sun=6
    if override_batch_type:
        batch_type: BatchType = override_batch_type
    else:
        batch_type = "midweek" if ref_ict.weekday() in (0, 1, 2, 3) else "weekend"

    iso_year, iso_week, _ = ref_ict.isocalendar()
    week_id = f"{iso_year}-W{iso_week:02d}"

    # Determine exact lookback window in UTC
    lookback_hours = (
        custom_lookback_hours
        if custom_lookback_hours is not None
        else default_lookback_hours
    )
    window_end_utc = ref_utc
    window_start_utc = ref_utc - timedelta(hours=lookback_hours)

    return week_id, batch_type, window_start_utc, window_end_utc


def estimate_tokens(text: str) -> int:
    """Conservative fast token estimator (~3.5 chars/token for mixed English/JSON)."""
    return max(1, int(len(text) / 3.5))
