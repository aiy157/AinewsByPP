"""
Chronological Day-by-Day Historical Backfill Runner (Asia/Bangkok ICT calendar days).

Fetches and processes one ICT calendar day at a time from oldest to newest so that:
  - Every article keeps its exact original published_at, week_id, and batch_type.
  - Dedup uses URL sets across the full window (never duplicating already-published news),
    while Stage 2 `<prior_published_topics>` only sees topics published on or before that day
    (so older days never see future headlines or graduate/delete future rumors).
  - public.pipeline_runs rows for the active daily cycle are NOT overwritten.

Usage:
  # Preview per-day counts with $0 AI cost and zero DB writes:
  python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25 --dry-run

  # Run live chronological backfill:
  python -m pipeline.backfill_days --start-date 2026-12-15 --end-date 2026-12-25
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from pipeline.config import ICT_TZ, PROJECT_ROOT, UTC_TZ, resolve_batch_type_and_window
from pipeline.main import run_pipeline

logger = logging.getLogger("ainews.backfill_days")

MAX_BACKFILL_DAYS = 60


def build_ict_day_windows(
    start_date_str: str,
    end_date_str: str,
    now_utc: Optional[datetime] = None,
) -> List[Tuple[str, datetime, datetime]]:
    """
    Returns chronological list of (YYYY-MM-DD, day_start_utc, day_end_utc) windows
    aligned strictly to Asia/Bangkok (ICT, UTC+7) calendar days: 00:00:00 -> 23:59:59 ICT.
    Future days are skipped; an in-progress current day is clamped to `now_utc`.
    """
    start_d = date.fromisoformat(start_date_str.strip())
    end_d = date.fromisoformat(end_date_str.strip())
    if start_d > end_d:
        raise ValueError(
            f"start_date ({start_d.isoformat()}) must be on or before end_date ({end_d.isoformat()})."
        )
    span_days = (end_d - start_d).days + 1
    if span_days > MAX_BACKFILL_DAYS:
        raise ValueError(
            f"Date range spans {span_days} days, exceeding safety limit ({MAX_BACKFILL_DAYS} days)."
        )

    ref_utc = (now_utc or datetime.now(UTC_TZ)).astimezone(UTC_TZ)
    windows: List[Tuple[str, datetime, datetime]] = []

    current = start_d
    while current <= end_d:
        day_start_utc = datetime(
            current.year, current.month, current.day, 0, 0, 0, tzinfo=ICT_TZ
        ).astimezone(UTC_TZ)
        day_end_utc = datetime(
            current.year, current.month, current.day, 23, 59, 59, tzinfo=ICT_TZ
        ).astimezone(UTC_TZ)

        if day_start_utc < ref_utc:
            clamped_end = min(day_end_utc, ref_utc)
            if day_start_utc < clamped_end:
                windows.append((current.isoformat(), day_start_utc, clamped_end))
        current += timedelta(days=1)

    return windows


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Chronological ICT day-by-day backfill runner for Ainews."
    )
    parser.add_argument(
        "--start-date",
        required=True,
        help="Start calendar date in Asia/Bangkok ICT (YYYY-MM-DD, inclusive).",
    )
    parser.add_argument(
        "--end-date",
        required=True,
        help="End calendar date in Asia/Bangkok ICT (YYYY-MM-DD, inclusive).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Fetch live RSS/HN/Lobste.rs and preview per-day counts ($0 AI cost, no DB writes).",
    )
    parser.add_argument(
        "--provider",
        choices=["auto", "openai_compat", "anthropic"],
        default="auto",
        help="Optional AI provider override (default: auto from AI_PROVIDER / .env).",
    )
    parser.add_argument(
        "--skip-og-images",
        action="store_true",
        help="Skip Tier-2 HTTP og:image fallback fetching.",
    )
    parser.add_argument(
        "--pause-seconds",
        type=float,
        default=3.0,
        help="Seconds to pause between days in live mode (default: 3.0; skipped in --dry-run).",
    )
    parser.add_argument(
        "--stop-on-error",
        action="store_true",
        help="Abort immediately if any day returns a non-zero exit code.",
    )
    return parser.parse_args()


def _print_summary_table(rows: List[Dict[str, Any]], dry_run: bool) -> None:
    print("\n" + "=" * 96)
    mode_label = "DRY-RUN PREVIEW ($0 AI/DB COST)" if dry_run else "PRODUCTION BACKFILL"
    print(f"AINEWS DAY-BY-DAY BACKFILL SUMMARY | {mode_label}")
    print("=" * 96)
    if dry_run:
        header = (
            f"{'Date (ICT)':<12} {'Week':<9} {'Cycle':<8} {'Exit':<5} "
            f"{'Verified':>8} {'Rumor':>6} {'Dropped':>8} {'Chunks':>7} {'Est S1 Tok':>11}"
        )
        print(header)
        print("-" * len(header))
        tot_v = tot_r = tot_d = tot_c = tot_t = 0
        for r in rows:
            print(
                f"{r['date']:<12} {r['week_id']:<9} {r['batch_type']:<8} {r['exit_code']:<5} "
                f"{r['verified']:>8} {r['rumor']:>6} {r['dropped']:>8} {r['chunks']:>7} {r['est_tokens']:>11}"
            )
            tot_v += r["verified"]
            tot_r += r["rumor"]
            tot_d += r["dropped"]
            tot_c += r["chunks"]
            tot_t += r["est_tokens"]
        print("-" * len(header))
        print(
            f"{'TOTAL':<12} {'':<9} {'':<8} {'':<5} "
            f"{tot_v:>8} {tot_r:>6} {tot_d:>8} {tot_c:>7} {tot_t:>11}"
        )
    else:
        header = f"{'Date (ICT)':<12} {'Week':<9} {'Cycle':<8} {'Exit':<5} {'Status':<10}"
        print(header)
        print("-" * len(header))
        for r in rows:
            status = "OK" if r["exit_code"] == 0 else "FAILED"
            print(f"{r['date']:<12} {r['week_id']:<9} {r['batch_type']:<8} {r['exit_code']:<5} {status:<10}")
    print("=" * 96)


def main() -> int:
    args = parse_args()
    windows = build_ict_day_windows(args.start_date, args.end_date)
    if not windows:
        print("No valid past/current ICT day windows to process.", file=sys.stderr)
        return 1

    preview_path = PROJECT_ROOT / "pipeline" / "data" / "dry_run_preview.json"
    dedup_days = max(30, len(windows) + 7)
    summary_rows: List[Dict[str, Any]] = []
    any_failed = False

    for idx, (date_str, start_utc, end_utc) in enumerate(windows, start=1):
        week_id, batch_type, _, _ = resolve_batch_type_and_window(
            now_utc=end_utc,
            custom_lookback_hours=1,
        )
        logger.info(
            "[Backfill %d/%d] Processing ICT day %s (%s / %s) ...",
            idx,
            len(windows),
            date_str,
            week_id,
            batch_type,
        )

        exit_code = run_pipeline(
            dry_run=args.dry_run,
            batch_type_arg="auto",
            skip_og_images=args.skip_og_images,
            provider_arg=args.provider,
            window_start_utc_override=start_utc,
            window_end_utc_override=end_utc,
            dedup_lookback_days_override=dedup_days,
            record_run_audit=False,
        )
        if exit_code != 0:
            any_failed = True

        row: Dict[str, Any] = {
            "date": date_str,
            "week_id": week_id,
            "batch_type": batch_type,
            "exit_code": exit_code,
            "verified": 0,
            "rumor": 0,
            "dropped": 0,
            "chunks": 0,
            "est_tokens": 0,
        }
        if args.dry_run and preview_path.exists():
            try:
                data = json.loads(preview_path.read_text(encoding="utf-8"))
                summary = data.get("summary") or {}
                row["verified"] = int(summary.get("verified_items") or 0)
                row["rumor"] = int(summary.get("rumor_items") or 0)
                row["dropped"] = int(summary.get("dropped_already_published_urls") or 0)
                row["chunks"] = int(summary.get("stage1_chunks") or 0)
                row["est_tokens"] = int(summary.get("estimated_stage1_input_tokens") or 0)
            except Exception as exc:
                logger.warning("Could not read dry-run preview JSON for %s: %s", date_str, exc)

        summary_rows.append(row)

        if exit_code != 0 and args.stop_on_error:
            logger.error("Aborting backfill due to --stop-on-error on %s.", date_str)
            break

        if not args.dry_run and idx < len(windows) and args.pause_seconds > 0:
            time.sleep(args.pause_seconds)

    _print_summary_table(summary_rows, dry_run=args.dry_run)
    return 1 if any_failed else 0


if __name__ == "__main__":
    sys.exit(main())
