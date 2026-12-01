"""
One-Time / Maintenance Utility: Backfill Original Article Links for Existing Rumor Radar Rows
via Hacker News Official Algolia API + Audit Rumors Already Confirmed by Official/Verified News.

Usage (defaults to safe DRY-RUN with zero database writes):
  # 1) Preview missing original article links & rumors overlapping verified/official stories
  python -m pipeline.db.backfill_rumor_sources

  # 2) Write backfilled original article URLs to Supabase public.news_items (status='rumor' only)
  python -m pipeline.db.backfill_rumor_sources --apply

  # 3) Also remove existing rumor rows whose source URL exactly matches an existing verified row
  python -m pipeline.db.backfill_rumor_sources --apply --prune-confirmed-rumors
"""

from __future__ import annotations

import argparse
import json
import logging
import re
import sys
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from urllib.parse import parse_qs, urlparse

from pipeline.config import load_config
from pipeline.db.supabase_client import AinewsSupabaseClient
from pipeline.ingestion.deduplicator import canonicalize_url
from pipeline.ingestion.http_safety import (
    is_official_domain,
    safe_stream_get,
    validate_public_http_url,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("ainews.backfill_rumors")

_COMMUNITY_HOSTS = frozenset(
    {"news.ycombinator.com", "lobste.rs", "reddit.com", "old.reddit.com"}
)
_TOKEN_RE = re.compile(r"[a-z0-9]{3,}", re.IGNORECASE)
_STOP_WORDS = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "that",
        "this",
        "news",
        "model",
        "models",
        "new",
        "update",
        "updates",
        "rumor",
        "leak",
        "report",
        "system",
        "using",
        "into",
        "over",
        "after",
    }
)


@dataclass
class BackfillPlan:
    rumor_id: str
    cluster_slug: str
    title_th: str
    hn_item_id: Optional[str] = None
    discovered_article_url: Optional[str] = None
    discovered_article_title: Optional[str] = None
    updated_source_urls: Optional[List[Dict[str, Any]]] = None
    exact_verified_match: Optional[Dict[str, Any]] = None
    fuzzy_verified_candidates: List[Dict[str, Any]] = field(default_factory=list)


def is_community_host(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower().removeprefix("www.")
    except ValueError:
        return False
    return host in _COMMUNITY_HOSTS or host.endswith(".reddit.com")


def extract_hn_item_id(url: str) -> Optional[str]:
    """Extracts numeric Hacker News objectID from https://news.ycombinator.com/item?id=<ID>."""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return None
    host = (parsed.hostname or "").lower().removeprefix("www.")
    if host != "news.ycombinator.com" or parsed.path.rstrip("/") != "/item":
        return None
    item_ids = parse_qs(parsed.query).get("id") or []
    if item_ids and item_ids[0].isdigit():
        return item_ids[0]
    return None


def fetch_hn_item_external_url(
    item_id: str,
    user_agent: str,
    timeout_seconds: float = 10.0,
) -> Optional[str]:
    """
    Queries HN Official Algolia lightweight story endpoint (`tags=story,story_<id>`)
    via SSRF-guarded http_safety.safe_stream_get (~1 KB response, skips huge comment trees).
    """
    if not item_id.isdigit():
        return None
    endpoint = "https://hn.algolia.com/api/v1/search"
    fetched = safe_stream_get(
        endpoint,
        headers={"User-Agent": user_agent, "Accept": "application/json"},
        params={"tags": f"story,story_{item_id}", "hitsPerPage": 1},
        timeout_seconds=timeout_seconds,
        max_bytes=200_000,
        max_redirects=2,
        allowed_content_types=("application/json",),
    )
    if not fetched:
        return None
    _, payload_bytes = fetched
    try:
        data = json.loads(payload_bytes.decode("utf-8"))
    except Exception:
        return None
    hits = data.get("hits") or []
    if not hits or not isinstance(hits[0], dict):
        return None
    ext_url = str(hits[0].get("url") or "").strip()
    if not ext_url or not validate_public_http_url(ext_url, resolve_dns=False):
        return None
    if is_community_host(ext_url):
        return None
    return ext_url


def _extract_topic_tokens(row: Dict[str, Any]) -> Set[str]:
    raw = " ".join(
        [
            str(row.get("cluster_slug") or "").replace("-", " "),
            str(row.get("title_th") or ""),
            str(row.get("tldr_th") or ""),
        ]
    )
    return {t.lower() for t in _TOKEN_RE.findall(raw) if t.lower() not in _STOP_WORDS}


def build_rumor_backfill_plans(
    rumor_rows: Sequence[Dict[str, Any]],
    verified_rows: Sequence[Dict[str, Any]],
    *,
    user_agent: str,
    fetch_external_fn=fetch_hn_item_external_url,
) -> List[BackfillPlan]:
    """
    Computes deterministic backfill plans and verified/official overlap checks
    for all existing status='rumor' rows without mutating the database.
    """
    verified_by_canon_url: Dict[str, Dict[str, Any]] = {}
    verified_index: List[Tuple[Dict[str, Any], Set[str], Set[str], bool]] = []

    for v_row in verified_rows:
        v_sources = v_row.get("source_urls") or []
        has_official = any(
            isinstance(s, dict) and (s.get("is_official") or is_official_domain(str(s.get("url") or "")))
            for s in v_sources
        )
        for src in v_sources:
            if isinstance(src, dict) and src.get("url"):
                canon = canonicalize_url(str(src["url"]))
                # Prefer official verified row if multiple verified rows share a URL
                if canon not in verified_by_canon_url or has_official:
                    verified_by_canon_url[canon] = v_row
        v_tags = {t for t in (v_row.get("company_tags") or []) if t != "Other"}
        v_tokens = _extract_topic_tokens(v_row)
        verified_index.append((v_row, v_tags, v_tokens, has_official))

    plans: List[BackfillPlan] = []
    for r_row in rumor_rows:
        rumor_id = str(r_row.get("id") or "")
        slug = str(r_row.get("cluster_slug") or "")
        title_th = str(r_row.get("title_th") or "")
        existing_sources: List[Dict[str, Any]] = [
            dict(s) for s in (r_row.get("source_urls") or []) if isinstance(s, dict) and s.get("url")
        ]

        plan = BackfillPlan(rumor_id=rumor_id, cluster_slug=slug, title_th=title_th)

        has_external_article = any(
            not is_community_host(str(s.get("url") or "")) for s in existing_sources
        )
        hn_id: Optional[str] = None
        for s in existing_sources:
            hn_id = extract_hn_item_id(str(s.get("url") or ""))
            if hn_id:
                break
        plan.hn_item_id = hn_id

        # 1) Backfill external article link from HN Algolia if missing
        if hn_id and not has_external_article:
            ext_url = fetch_external_fn(hn_id, user_agent)
            if ext_url:
                ext_canon = canonicalize_url(ext_url)
                existing_canons = {canonicalize_url(str(s["url"])) for s in existing_sources}
                if ext_canon not in existing_canons:
                    ext_host = (urlparse(ext_url).hostname or "").lower().removeprefix("www.")
                    ext_title = f"บทความต้นทาง ({ext_host})" if ext_host else "บทความต้นทาง"
                    plan.discovered_article_url = ext_url
                    plan.discovered_article_title = ext_title
                    plan.updated_source_urls = [
                        {"title": ext_title, "url": ext_url, "is_official": False},
                        *existing_sources,
                    ]

        # 2) Exact canonical URL overlap check against existing verified/official stories
        candidate_urls = [
            canonicalize_url(str(s["url"])) for s in (plan.updated_source_urls or existing_sources)
        ]
        for c_url in candidate_urls:
            if c_url in verified_by_canon_url:
                plan.exact_verified_match = verified_by_canon_url[c_url]
                break

        # 3) Advisory heuristic check for official/verified stories sharing company + >=2 English topic tokens
        if plan.exact_verified_match is None:
            r_tags = {t for t in (r_row.get("company_tags") or []) if t != "Other"}
            r_tokens = _extract_topic_tokens(r_row)
            for v_row, v_tags, v_tokens, has_official in verified_index:
                if not has_official:
                    continue
                if r_tags and v_tags and not (r_tags & v_tags):
                    continue
                shared = r_tokens & v_tokens
                if len(shared) >= 2:
                    plan.fuzzy_verified_candidates.append(
                        {
                            "verified_slug": v_row.get("cluster_slug"),
                            "verified_title_th": v_row.get("title_th"),
                            "shared_tokens": sorted(shared),
                        }
                    )

        plans.append(plan)

    return plans


def execute_backfill(
    db: AinewsSupabaseClient,
    plans: Sequence[BackfillPlan],
    *,
    apply: bool = False,
    prune_confirmed_rumors: bool = False,
) -> Dict[str, int]:
    """Logs dry-run preview or applies safe status='rumor' scoped updates/deletions."""
    backfill_targets = [
        p for p in plans if p.updated_source_urls and not (prune_confirmed_rumors and p.exact_verified_match)
    ]
    exact_confirmed = [p for p in plans if p.exact_verified_match is not None]
    fuzzy_advisories = [p for p in plans if p.fuzzy_verified_candidates]

    logger.info("================ RUMOR BACKFILL & AUDIT SUMMARY ================")
    logger.info("Total status='rumor' rows scanned      : %d", len(plans))
    logger.info("Missing HN original article links found: %d", len(backfill_targets))
    logger.info("Exact URL overlap with verified news   : %d", len(exact_confirmed))
    logger.info("Advisory official-topic matches        : %d (manual review only)", len(fuzzy_advisories))

    for p in backfill_targets:
        logger.info(
            "  [BACKFILL] slug=%s | HN=%s -> +%s (%s)",
            p.cluster_slug,
            p.hn_item_id,
            p.discovered_article_title,
            p.discovered_article_url,
        )

    for p in exact_confirmed:
        v_match = p.exact_verified_match or {}
        logger.info(
            "  [CONFIRMED-URL] rumor=%s overlaps verified=%s ('%s')",
            p.cluster_slug,
            v_match.get("cluster_slug"),
            v_match.get("title_th"),
        )

    for p in fuzzy_advisories:
        for cand in p.fuzzy_verified_candidates[:2]:
            logger.info(
                "  [REVIEW-OFFICIAL] rumor=%s may be confirmed by official=%s (tokens=%s)",
                p.cluster_slug,
                cand["verified_slug"],
                ",".join(cand["shared_tokens"]),
            )

    updated_count = 0
    pruned_count = 0

    if not apply:
        logger.info("Mode: DRY-RUN (0 database changes). Re-run with --apply to commit updates.")
        return {
            "scanned": len(plans),
            "backfilled": 0,
            "pruned": 0,
            "candidates_backfill": len(backfill_targets),
            "candidates_prune": len(exact_confirmed),
        }

    for p in backfill_targets:
        try:
            resp = (
                db.client.table("news_items")
                .update({"source_urls": p.updated_source_urls})
                .eq("id", p.rumor_id)
                .eq("status", "rumor")
                .execute()
            )
            if resp.data:
                updated_count += 1
        except Exception as exc:
            logger.warning("Failed updating source_urls for rumor %s: %s", p.cluster_slug, exc)

    if prune_confirmed_rumors and exact_confirmed:
        ids_to_delete = [p.rumor_id for p in exact_confirmed if p.rumor_id]
        pruned_count = db.delete_superseded_rumors([], rumor_ids=ids_to_delete)

    logger.info(
        "APPLIED: updated_source_urls=%d, pruned_confirmed_rumors=%d.",
        updated_count,
        pruned_count,
    )
    return {
        "scanned": len(plans),
        "backfilled": updated_count,
        "pruned": pruned_count,
        "candidates_backfill": len(backfill_targets),
        "candidates_prune": len(exact_confirmed),
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Backfill Hacker News original article URLs for Rumor Radar & audit confirmed rumors."
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Write backfilled source_urls to Supabase (default: safe dry-run preview).",
    )
    parser.add_argument(
        "--prune-confirmed-rumors",
        action="store_true",
        help="With --apply, delete existing status='rumor' rows whose URL exactly matches an existing verified row.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    cfg = load_config()
    db = AinewsSupabaseClient(cfg.supabase_url, cfg.supabase_service_role_key)

    select_cols = "id, cluster_slug, status, company_tags, title_th, tldr_th, source_urls, published_at"
    rumor_rows = (
        db.client.table("news_items")
        .select(select_cols)
        .eq("status", "rumor")
        .order("published_at", desc=True)
        .limit(500)
        .execute()
        .data
        or []
    )
    verified_rows = (
        db.client.table("news_items")
        .select(select_cols)
        .eq("status", "verified")
        .order("published_at", desc=True)
        .limit(1000)
        .execute()
        .data
        or []
    )

    plans = build_rumor_backfill_plans(
        rumor_rows=rumor_rows,
        verified_rows=verified_rows,
        user_agent=cfg.http_user_agent,
    )
    execute_backfill(
        db=db,
        plans=plans,
        apply=args.apply,
        prune_confirmed_rumors=args.prune_confirmed_rumors,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
