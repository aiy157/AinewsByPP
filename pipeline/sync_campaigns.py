"""
Standalone CLI to fetch, extract (with Thailand ICT time conversion), and upsert
AI Token Quota Resets & Promotional Campaigns into `public.token_campaigns`.

Usage:
  # Preview matched free signals at $0 AI cost and zero DB writes:
  python -m pipeline.sync_campaigns --lookback-days 30 --dry-run

  # Extract and upsert last 30 days into Supabase:
  python -m pipeline.sync_campaigns --lookback-days 30
"""

from __future__ import annotations

import argparse
import logging
import sys
from datetime import datetime, timedelta
from typing import Set

from pipeline.ai_processor.batch_client import create_llm_runner
from pipeline.ai_processor.campaign_extractor import extract_token_campaigns
from pipeline.config import UTC_TZ, load_config
from pipeline.db.supabase_client import AinewsSupabaseClient
from pipeline.ingestion.campaign_fetcher import fetch_campaign_signals
from pipeline.ingestion.deduplicator import canonicalize_url

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("ainews.sync_campaigns")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Sync AI token quota resets & promo campaigns into Supabase."
    )
    parser.add_argument(
        "--lookback-days",
        type=int,
        default=30,
        help="How many days back to scan free sources (default: 30, max: 60).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Fetch and list candidate signals without calling LLM or writing to Supabase ($0).",
    )
    parser.add_argument(
        "--provider",
        choices=["auto", "openai_compat", "anthropic"],
        default="auto",
        help="Optional AI provider override (default: auto from AI_PROVIDER / .env).",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    lookback_days = max(1, min(60, int(args.lookback_days)))
    cfg = load_config(override_provider=args.provider)

    window_end_utc = datetime.now(UTC_TZ)
    window_start_utc = window_end_utc - timedelta(days=lookback_days)

    logger.info(
        "CAMPAIGN SYNC START | mode=%s | provider=%s | model=%s | lookback=%dd",
        "DRY-RUN" if args.dry_run else "PRODUCTION",
        cfg.ai_provider,
        cfg.stage2_model,
        lookback_days,
    )

    signals = fetch_campaign_signals(
        config=cfg,
        window_start_utc=window_start_utc,
        window_end_utc=window_end_utc,
    )

    existing_urls: Set[str] = set()
    existing_slugs: Set[str] = set()
    existing_summaries = []
    db: AinewsSupabaseClient | None = None

    if not args.dry_run:
        db = AinewsSupabaseClient(cfg.supabase_url, cfg.supabase_service_role_key)
        existing_summaries = db.fetch_existing_campaign_summaries(days=max(60, lookback_days + 15))
        existing_urls, existing_slugs = db.fetch_existing_campaign_context(days=max(60, lookback_days + 15))
    elif cfg.supabase_url and cfg.supabase_service_role_key and "your-project-id" not in cfg.supabase_url:
        try:
            db = AinewsSupabaseClient(cfg.supabase_url, cfg.supabase_service_role_key)
            existing_summaries = db.fetch_existing_campaign_summaries(days=max(60, lookback_days + 15))
            existing_urls, existing_slugs = db.fetch_existing_campaign_context(days=max(60, lookback_days + 15))
        except Exception:
            pass

    new_signals = [s for s in signals if canonicalize_url(s.url) not in existing_urls]
    logger.info(
        "Signals after DB URL dedup: %d new / %d total (already in DB: %d).",
        len(new_signals),
        len(signals),
        len(signals) - len(new_signals),
    )

    if args.dry_run:
        print(f"\n=== DRY-RUN CAMPAIGN SIGNALS ({len(new_signals)} new / {len(signals)} total) ===")
        for idx, sig in enumerate(new_signals, start=1):
            print(f"{idx:2d}. [{sig.published_at_ict[:16]} ICT] ({sig.source_name}) {sig.title}")
            print(f"    {sig.url}")
        return 0

    if not new_signals:
        logger.info("Zero new campaign/reset signals to extract.")
        return 0

    runner = create_llm_runner(cfg)
    campaigns = extract_token_campaigns(
        runner=runner,
        config=cfg,
        signals=new_signals,
        existing_slugs=existing_slugs,
        existing_campaigns=existing_summaries,
    )

    assert db is not None
    saved = db.upsert_token_campaigns(campaigns)
    logger.info("CAMPAIGN SYNC DONE | extracted=%d | saved=%d", len(campaigns), saved)
    return 0


if __name__ == "__main__":
    sys.exit(main())
