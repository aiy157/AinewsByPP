"""
Supabase PostgreSQL Client for Ainews Pipeline.
Uses SUPABASE_SERVICE_ROLE_KEY (bypasses RLS for server-side writes while Frontend remains public read-only).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set, Tuple

from supabase import Client, create_client

from pipeline.ingestion.deduplicator import canonicalize_url
from pipeline.schemas import (
    BatchType,
    Stage2NewsItem,
    TokenCampaignItem,
    to_supabase_campaign_row,
    to_supabase_row,
)

logger = logging.getLogger(__name__)


@dataclass
class PublishedDedupContext:
    """Published DB context separating verified vs rumor URLs and loading 30-day active rumors."""

    topics: List[Dict[str, Any]] = field(default_factory=list)
    verified_urls: Set[str] = field(default_factory=set)
    rumor_urls: Set[str] = field(default_factory=set)

    @property
    def all_urls(self) -> Set[str]:
        return self.verified_urls | self.rumor_urls


class AinewsSupabaseClient:
    def __init__(self, url: str, service_role_key: str) -> None:
        if not url or not service_role_key or "your-project-id" in url:
            raise ValueError(
                "Supabase credentials are missing or still placeholders. "
                "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env or GitHub Secrets."
            )
        self.client: Client = create_client(url, service_role_key)

    def fetch_published_dedup_context(
        self,
        days: int = 7,
        rumor_days: int = 30,
        limit: int = 120,
        rumor_limit: int = 60,
        reference_end_utc: Optional[datetime] = None,
    ) -> PublishedDedupContext:
        """
        Fetches recently published items for daily anti-duplication & official rumor graduation:
          1. Recent 'verified' stories from the past `days` (default 7d) -> populates `verified_urls`.
          2. Active 'rumor' stories from the past `rumor_days` (default 30d) -> populates `rumor_urls`
             and passes older rumors to Stage 2 so official launches arriving 2-4 weeks later
             still automatically graduate & remove the stale rumor.
        Keeps verified_urls and rumor_urls separate so a prior rumor NEVER blocks a later
        verified/official announcement from entering the pipeline.
        When `reference_end_utc` is supplied (historical day-by-day backfill), future rows
        after `reference_end_utc` still populate URL dedup sets (blocking duplicates against
        already-published newer days) while being excluded from `topics` so Stage 2 never sees
        future headlines or graduates/deletes a future rumor.
        """
        ctx = PublishedDedupContext()
        anchor_utc = (reference_end_utc or datetime.now(timezone.utc)).astimezone(timezone.utc)
        verified_cutoff_iso = (anchor_utc - timedelta(days=days)).isoformat()
        verified_topic_cutoff_utc = anchor_utc - timedelta(days=min(days, 7))
        rumor_cutoff_iso = (anchor_utc - timedelta(days=max(days, rumor_days))).isoformat()
        effective_limit = max(limit, 400) if reference_end_utc is not None else limit
        effective_rumor_limit = max(rumor_limit, 150) if reference_end_utc is not None else rumor_limit
        select_cols = (
            "id, week_id, batch_type, cluster_slug, status, company_tags, "
            "title_th, tldr_th, source_urls, published_at"
        )
        seen_ids: Set[str] = set()

        def _parse_row_published_utc(published_at_val: Any) -> Optional[datetime]:
            raw = str(published_at_val or "").strip()
            if not raw:
                return None
            try:
                dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return dt.astimezone(timezone.utc)
            except Exception:
                return None

        def _ingest_rows(rows: List[Dict[str, Any]]) -> None:
            for row in rows:
                row_id = str(row.get("id") or "")
                if row_id and row_id in seen_ids:
                    continue
                if row_id:
                    seen_ids.add(row_id)

                row_status = "rumor" if row.get("status") == "rumor" else "verified"
                row_canon_urls: List[str] = []
                for src in row.get("source_urls") or []:
                    raw_url = src.get("url") if isinstance(src, dict) else None
                    if raw_url:
                        canon = canonicalize_url(str(raw_url))
                        row_canon_urls.append(canon)
                        if row_status == "verified":
                            ctx.verified_urls.add(canon)
                        else:
                            ctx.rumor_urls.add(canon)

                row_dt_utc = _parse_row_published_utc(row.get("published_at"))
                if reference_end_utc is not None and (
                    row_dt_utc is None or row_dt_utc > anchor_utc
                ):
                    continue
                if (
                    row_status == "verified"
                    and row_dt_utc is not None
                    and row_dt_utc < verified_topic_cutoff_utc
                ):
                    continue

                ctx.topics.append(
                    {
                        "id": row_id,
                        "week_id": row.get("week_id", ""),
                        "batch_type": row.get("batch_type", ""),
                        "cluster_slug": row.get("cluster_slug", ""),
                        "status": row_status,
                        "company_tags": row.get("company_tags") or [],
                        "title_th": row.get("title_th", ""),
                        "tldr_th": row.get("tldr_th", ""),
                        "canonical_urls": row_canon_urls,
                    }
                )

        try:
            v_resp = (
                self.client.table("news_items")
                .select(select_cols)
                .eq("status", "verified")
                .gte("published_at", verified_cutoff_iso)
                .order("published_at", desc=True)
                .limit(effective_limit)
                .execute()
            )
            _ingest_rows(v_resp.data or [])

            r_resp = (
                self.client.table("news_items")
                .select(select_cols)
                .eq("status", "rumor")
                .gte("published_at", rumor_cutoff_iso)
                .order("published_at", desc=True)
                .limit(effective_rumor_limit)
                .execute()
            )
            _ingest_rows(r_resp.data or [])

            logger.info(
                "Loaded dedup context: %d verified (%dd, %d URLs) + %d active rumors (%dd, %d URLs).",
                sum(1 for t in ctx.topics if t["status"] == "verified"),
                days,
                len(ctx.verified_urls),
                sum(1 for t in ctx.topics if t["status"] == "rumor"),
                max(days, rumor_days),
                len(ctx.rumor_urls),
            )
            return ctx
        except Exception as exc:
            logger.warning("Could not fetch published dedup context: %s", exc)
            return PublishedDedupContext()

    def fetch_recent_published_context(
        self,
        days: int = 7,
        limit: int = 120,
    ) -> Tuple[List[Dict[str, Any]], Set[str]]:
        """Backward-compatible wrapper returning (topics, all_published_urls)."""
        ctx = self.fetch_published_dedup_context(days=days, rumor_days=30, limit=limit)
        return ctx.topics, ctx.all_urls

    def delete_superseded_rumors(
        self,
        rumor_slugs: List[str],
        rumor_ids: Optional[List[str]] = None,
    ) -> int:
        """
        Safely deletes stale status='rumor' rows whose story has now been officially
        confirmed by a new status='verified' brief. Double-locked to status='rumor' ONLY
        and scoped strictly to exact UUIDs when provided (never touching older weeks).
        """
        clean_ids = [rid.strip() for rid in (rumor_ids or []) if rid and rid.strip()]
        clean_slugs = [s.strip() for s in rumor_slugs if s and s.strip()]
        if not clean_ids and not clean_slugs:
            return 0

        try:
            query = self.client.table("news_items").delete().eq("status", "rumor")
            if clean_ids:
                query = query.in_("id", clean_ids)
            else:
                query = query.in_("cluster_slug", clean_slugs)
            resp = query.execute()
            deleted = len(resp.data or [])
            logger.info(
                "Removed %d superseded rumor item(s) now confirmed as verified: %s",
                deleted,
                clean_ids or clean_slugs,
            )
            return deleted
        except Exception as exc:
            logger.warning(
                "Failed removing superseded rumors %s: %s",
                clean_ids or clean_slugs,
                exc,
            )
            return 0

    def fetch_midweek_headlines(self, week_id: str) -> List[Dict[str, Any]]:
        """
        Fetches already-published Wednesday ('midweek') headlines and URLs for the same week_id
        so Sunday's 'weekend' run avoids summarizing duplicate news.
        """
        try:
            resp = (
                self.client.table("news_items")
                .select("cluster_slug, status, company_tags, title_th, tldr_th")
                .eq("week_id", week_id)
                .eq("batch_type", "midweek")
                .execute()
            )
            rows = resp.data or []
            logger.info(
                "Loaded %d midweek headlines from Supabase for cross-cycle dedup (week_id=%s).",
                len(rows),
                week_id,
            )
            return rows
        except Exception as exc:
            logger.warning("Could not fetch midweek headlines for %s: %s", week_id, exc)
            return []

    def upsert_news_items(
        self,
        week_id: str,
        batch_type: BatchType,
        items: List[Stage2NewsItem],
        existing_verified_urls: Optional[Set[str]] = None,
    ) -> int:
        """Idempotently upserts curated news items into public.news_items with strict URL & key dedup."""
        if not items:
            logger.warning("No news items to upsert into Supabase.")
            return 0

        # Sort highest importance first so duplicate URLs/keys retain the strongest brief
        ordered_items = sorted(items, key=lambda x: x.importance_score, reverse=True)
        seen_keys: Set[Tuple[str, str, str]] = set()
        seen_primary_urls: Set[str] = set()
        prior_verified = set(existing_verified_urls or set())
        payload: List[Dict[str, Any]] = []

        for item in ordered_items:
            row = to_supabase_row(week_id, batch_type, item)
            conflict_key = (row["week_id"], row["batch_type"], row["cluster_slug"])
            if conflict_key in seen_keys:
                continue

            item_urls = [
                canonicalize_url(str(src.get("url") or ""))
                for src in (row.get("source_urls") or [])
                if isinstance(src, dict) and src.get("url")
            ]
            if item_urls and all(u in seen_primary_urls for u in item_urls):
                logger.info(
                    "Skipped duplicate-URL item '%s' (all source URLs already covered in batch).",
                    row["cluster_slug"],
                )
                continue
            if (
                row.get("status") == "verified"
                and prior_verified
                and item_urls
                and all(u in prior_verified for u in item_urls)
            ):
                logger.info(
                    "Skipped cross-day duplicate verified item '%s' (all URLs already published).",
                    row["cluster_slug"],
                )
                continue

            seen_keys.add(conflict_key)
            seen_primary_urls.update(item_urls)
            payload.append(row)

        if not payload:
            return 0

        resp = (
            self.client.table("news_items")
            .upsert(payload, on_conflict="week_id,batch_type,cluster_slug")
            .execute()
        )
        saved_count = len(resp.data or [])
        logger.info(
            "Upserted %d news items into Supabase (run week_id=%s, batch_type=%s).",
            saved_count,
            week_id,
            batch_type,
        )
        return saved_count

    def record_pipeline_run(
        self,
        week_id: str,
        batch_type: BatchType,
        window_start_utc: datetime,
        window_end_utc: datetime,
        raw_items_fetched: int,
        stage1_clusters_count: int,
        final_news_count: int,
        stage1_used_fallback: bool,
        stage2_used_fallback: bool,
        stage1_input_tokens: int,
        stage1_output_tokens: int,
        stage2_input_tokens: int,
        stage2_output_tokens: int,
        estimated_cost_usd: float,
        run_status: str,
        started_at: datetime,
        completed_at: Optional[datetime] = None,
        error_message: Optional[str] = None,
    ) -> None:
        """Upserts execution metadata into public.pipeline_runs (also keeps Free Tier DB active)."""
        row = {
            "week_id": week_id,
            "batch_type": batch_type,
            "window_start_utc": window_start_utc.isoformat(),
            "window_end_utc": window_end_utc.isoformat(),
            "raw_items_fetched": raw_items_fetched,
            "stage1_clusters_count": stage1_clusters_count,
            "final_news_count": final_news_count,
            "stage1_used_fallback": stage1_used_fallback,
            "stage2_used_fallback": stage2_used_fallback,
            "stage1_input_tokens": stage1_input_tokens,
            "stage1_output_tokens": stage1_output_tokens,
            "stage2_input_tokens": stage2_input_tokens,
            "stage2_output_tokens": stage2_output_tokens,
            "estimated_cost_usd": round(estimated_cost_usd, 4),
            "run_status": run_status,
            "error_message": error_message,
            "started_at": started_at.isoformat(),
            "completed_at": completed_at.isoformat() if completed_at else None,
        }
        try:
            self.client.table("pipeline_runs").upsert(
                row, on_conflict="week_id,batch_type"
            ).execute()
            logger.info(
                "Recorded pipeline_runs audit entry (status=%s, est_cost=$%.4f).",
                run_status,
                estimated_cost_usd,
            )
        except Exception as exc:
            logger.error("Failed recording pipeline_runs metadata: %s", exc)

    def fetch_existing_campaign_summaries(
        self,
        days: int = 60,
        limit: int = 200,
    ) -> List[Dict[str, Any]]:
        """
        Loads recent campaign metadata (`campaign_slug`, `provider`, `event_type`,
        `title_th`, `published_at`, `starts_at`, `ends_at`, `reset_at`) for semantic dedup.
        """
        cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
        try:
            resp = (
                self.client.table("token_campaigns")
                .select(
                    "campaign_slug, provider, event_type, title_th, "
                    "published_at, starts_at, ends_at, reset_at, source_urls"
                )
                .gte("published_at", cutoff_iso)
                .order("published_at", desc=True)
                .limit(limit)
                .execute()
            )
            return list(resp.data or [])
        except Exception as exc:
            logger.warning(
                "Could not query public.token_campaigns summaries (run supabase/campaigns_schema.sql if missing): %s",
                exc,
            )
            return []

    def fetch_existing_campaign_context(
        self,
        days: int = 60,
        limit: int = 200,
    ) -> Tuple[Set[str], Set[str]]:
        """
        Loads already-stored canonical source URLs and campaign_slugs from
        `public.token_campaigns` to prevent duplicate campaign extraction.
        Fails gracefully if the table has not been created yet.
        """
        seen_urls: Set[str] = set()
        seen_slugs: Set[str] = set()
        rows = self.fetch_existing_campaign_summaries(days=days, limit=limit)
        for row in rows:
            slug = str(row.get("campaign_slug") or "").strip()
            if slug:
                seen_slugs.add(slug)
            for src in row.get("source_urls") or []:
                raw_url = src.get("url") if isinstance(src, dict) else None
                if raw_url:
                    seen_urls.add(canonicalize_url(str(raw_url)))
        logger.info(
            "Loaded campaign dedup context: %d slug(s), %d URL(s).",
            len(seen_slugs),
            len(seen_urls),
        )
        return seen_urls, seen_slugs

    def upsert_token_campaigns(self, items: List[TokenCampaignItem]) -> int:
        """Idempotently upserts extracted token reset & campaign rows into public.token_campaigns."""
        if not items:
            return 0
        payload: List[Dict[str, Any]] = []
        seen_slugs: Set[str] = set()
        for item in items:
            row = to_supabase_campaign_row(item)
            slug = row["campaign_slug"]
            if slug in seen_slugs:
                continue
            seen_slugs.add(slug)
            payload.append(row)

        if not payload:
            return 0

        try:
            resp = (
                self.client.table("token_campaigns")
                .upsert(payload, on_conflict="campaign_slug")
                .execute()
            )
            saved = len(resp.data or [])
            logger.info("Upserted %d campaign/reset item(s) into public.token_campaigns.", saved)
            return saved
        except Exception as exc:
            logger.warning(
                "Failed upserting public.token_campaigns (run supabase/campaigns_schema.sql in Supabase SQL Editor): %s",
                exc,
            )
            return 0
