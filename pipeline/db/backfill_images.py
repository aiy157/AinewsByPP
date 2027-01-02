"""
Safe Image Backfill CLI for existing `public.news_items` rows missing `image_url`.
Uses 4-source free extraction (`og:image` / `twitter:image` / JSON-LD with partial-stream
<head> + external article URLs for Rumor Radar + ArXiv HTML Figure 1) and verifies
each discovered image returns HTTP 200 with a real `image/*` Content-Type before saving.

Usage:
  # Preview candidates & discovered images ($0 AI cost, zero DB writes):
  python -m pipeline.db.backfill_images --days 21 --dry-run

  # Apply verified images directly to Supabase:
  python -m pipeline.db.backfill_images --days 21 --apply
"""

from __future__ import annotations

import argparse
import logging
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from pipeline.config import UTC_TZ, load_config
from pipeline.db.supabase_client import AinewsSupabaseClient
from pipeline.ingestion.http_safety import safe_stream_get
from pipeline.ingestion.image_extractor import (
    _DISCUSSION_ONLY_HOSTS,
    _is_arxiv_url,
    _is_host_in,
    extract_best_image_for_url,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("ainews.backfill_images")


def _verify_image_reachable(img_url: str, user_agent: str) -> bool:
    """Lightweight partial-stream check confirming image returns 200 OK with image/* MIME."""
    res = safe_stream_get(
        img_url,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            ),
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
        timeout_seconds=8.0,
        max_bytes=4096,
        max_redirects=3,
        allowed_content_types=("image/",),
        allow_partial_stream=True,
        max_header_bytes=20_000_000,
    )
    return bool(res and len(res[1]) >= 40)


def _find_image_for_row(
    row: Dict[str, Any],
    user_agent: str,
) -> Optional[Tuple[str, str]]:
    sources = row.get("source_urls") or []
    ordered: List[Dict[str, Any]] = []
    for s in sources:
        if not isinstance(s, dict) or not s.get("url"):
            continue
        url = str(s["url"]).strip()
        if _is_host_in(url, _DISCUSSION_ONLY_HOSTS):
            continue
        ordered.append(s)

    # Prefer: (1) official non-ArXiv, (2) press/external non-ArXiv, (3) ArXiv HTML figure
    ordered.sort(
        key=lambda s: (
            _is_arxiv_url(str(s["url"])),
            not bool(s.get("is_official")),
        )
    )

    for src in ordered:
        src_url = str(src["url"]).strip()
        extracted = extract_best_image_for_url(
            src_url, user_agent=user_agent, timeout_seconds=8.0
        )
        if not extracted:
            continue
        img_url, fallback_credit = extracted
        if not _verify_image_reachable(img_url, user_agent):
            logger.debug("Skipped unreachable/non-image URL %s for %s", img_url, row["cluster_slug"])
            continue
        if _is_arxiv_url(src_url):
            credit = "ArXiv Paper Figure"
        else:
            raw_title = str(src.get("title") or "").strip()
            credit = (
                raw_title
                if raw_title and not raw_title.startswith("บทความต้นทาง")
                else (urlparse(src_url).hostname or fallback_credit).replace("www.", "")
            )
        return (img_url, credit)
    return None


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Backfill missing image_url values in public.news_items from verified primary sources."
    )
    parser.add_argument("--days", type=int, default=21, help="Lookback days (default: 21).")
    parser.add_argument("--max-items", type=int, default=120, help="Max rows to inspect (default: 120).")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Write verified image_url updates to Supabase (default: dry-run preview).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Explicitly preview without writing to Supabase.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    apply_changes = bool(args.apply and not args.dry_run)
    cfg = load_config()
    db = AinewsSupabaseClient(cfg.supabase_url, cfg.supabase_service_role_key)

    cutoff_iso = (datetime.now(UTC_TZ) - timedelta(days=max(1, args.days))).isoformat()
    rows = (
        db.client.table("news_items")
        .select("id,cluster_slug,status,category,source_urls,published_at")
        .is_("image_url", "null")
        .gte("published_at", cutoff_iso)
        .order("published_at", desc=True)
        .limit(max(1, args.max_items))
        .execute()
        .data
        or []
    )

    logger.info(
        "IMAGE BACKFILL START | mode=%s | days=%d | candidates=%d",
        "APPLY" if apply_changes else "DRY-RUN",
        args.days,
        len(rows),
    )
    if not rows:
        logger.info("No rows missing image_url in the last %d day(s).", args.days)
        return 0

    found_updates: List[Tuple[Dict[str, Any], str, str]] = []

    def _worker(r: Dict[str, Any]) -> Tuple[Dict[str, Any], Optional[Tuple[str, str]]]:
        time.sleep(0.15)  # Polite pacing for arxiv.org/html & publishers
        return r, _find_image_for_row(r, cfg.http_user_agent)

    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(_worker, r) for r in rows]
        for fut in as_completed(futures):
            row, res = fut.result()
            if res:
                img_url, credit = res
                found_updates.append((row, img_url, credit))
                print(f"  [FOUND] {row['cluster_slug']} ({credit}) -> {img_url}")
            else:
                print(f"  [NONE ] {row['cluster_slug']}")

    logger.info(
        "Image backfill discovered %d / %d verified image(s).",
        len(found_updates),
        len(rows),
    )

    if apply_changes and found_updates:
        saved = 0
        for row, img_url, credit in found_updates:
            try:
                db.client.table("news_items").update(
                    {"image_url": img_url, "image_credit": credit}
                ).eq("id", row["id"]).execute()
                saved += 1
            except Exception as exc:
                logger.warning("Failed updating %s: %s", row["cluster_slug"], exc)
        logger.info("Applied %d / %d image update(s) to Supabase.", saved, len(found_updates))
    elif not apply_changes:
        logger.info("DRY-RUN complete. Re-run with --apply to save updates.")

    return 0


if __name__ == "__main__":
    sys.exit(main())
