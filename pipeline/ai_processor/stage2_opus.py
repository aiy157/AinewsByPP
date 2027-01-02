"""
Stage 2 Processor: claude-sonnet-5-5 (default; supports Opus/Sonnet 5.5 Adaptive Thinking)
Wired directly to `pipeline.prompts`:
  - Cache-friendly static system prompt (`cache_control: {"type": "ephemeral"}`)
  - XML-sandboxed `<prior_published_topics>` (7-day cross-day dedup) & `<stage1_clusters>`
  - Deterministic Gate 2 audit (`parse_and_audit_stage2`) checking provenance,
    status isolation, 5-dimension Thai prefix contract, and zero Markdown leakage
"""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Set, Tuple

from urllib.parse import urlparse

from pipeline.ai_processor.batch_client import (
    BatchExecutionResult,
    LLMRunner,
)
from pipeline.config import PROJECT_ROOT, PipelineConfig
from pipeline.ingestion.deduplicator import canonicalize_url
from pipeline.ingestion.http_safety import is_official_domain
from pipeline.prompts import (
    PLAIN_SUMMARY_PREFIX,
    PriorPublishedTopic,
    _META_FEED_CONFESSION_RE,
    _PUBLIC_RELEASE_CLAIM_TH_RE,
    build_stage2_message_params,
    has_foreign_script,
    has_public_release_evidence,
    parse_and_audit_stage2,
    thai_char_ratio,
)
from pipeline.schemas import (
    BatchType,
    SourceUrlItem,
    Stage1ClusterItem,
    Stage2EditorialOutput,
    Stage2NewsItem,
)

logger = logging.getLogger(__name__)

_COMMUNITY_DISCUSSION_HOSTS = frozenset(
    {"news.ycombinator.com", "lobste.rs", "reddit.com", "old.reddit.com"}
)
_MAX_CLUSTERS_PER_STAGE2_CALL = 6
_MAX_ARXIV_CLUSTERS_PER_RUN = 6
_MAX_RUMOR_CLUSTERS_PER_RUN = 8


def _is_community_thread_url(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower().removeprefix("www.")
    return host in _COMMUNITY_DISCUSSION_HOSTS or host.endswith(".reddit.com")


def _is_arxiv_cluster(cluster: Stage1ClusterItem) -> bool:
    return any("arxiv.org" in (s.url or "").lower() for s in (cluster.source_urls or []))


def _strip_accidental_markdown(text: str) -> str:
    """Deterministic plain-text cleanup if the model accidentally emitted bold/code markdown."""
    cleaned = re.sub(r"\*\*([^*\n]+)\*\*", r"\1", text)
    cleaned = re.sub(r"__([^_\n]+)__", r"\1", cleaned)
    cleaned = re.sub(r"`([^`\n]+)`", r"\1", cleaned)
    return cleaned.strip()


def _fix_inverted_speed_phrases(text: str) -> str:
    """Replaces literal 'เร็ว 0.XX เท่า' (<1.0x latency inverted into speed) with accurate Thai."""
    return re.sub(
        r"เร็ว\s+(0\.\d+)\s*เท่า",
        r"ลดเวลาประมวลผลเหลือ \1 เท่า",
        text,
    )


def _select_and_chunk_stage1_clusters(
    clusters: List[Stage1ClusterItem],
    max_per_call: int = _MAX_CLUSTERS_PER_STAGE2_CALL,
    max_arxiv: int = _MAX_ARXIV_CLUSTERS_PER_RUN,
    max_rumors: int = _MAX_RUMOR_CLUSTERS_PER_RUN,
) -> List[List[Stage1ClusterItem]]:
    """
    Caps ArXiv preprints & rumors and splits Stage 1 clusters into small <=6-cluster chunks
    so Stage 2 stays sharp, avoids batch fatigue, and prevents cross-item hallucination contagion.
    """
    non_arxiv_verified = [
        c for c in clusters if c.status == "verified" and not _is_arxiv_cluster(c)
    ]
    arxiv_verified = [
        c for c in clusters if c.status == "verified" and _is_arxiv_cluster(c)
    ][:max_arxiv]
    rumor_clusters = [c for c in clusters if c.status == "rumor"][:max_rumors]

    ordered = non_arxiv_verified + arxiv_verified + rumor_clusters
    if not ordered:
        return []
    return [ordered[i : i + max_per_call] for i in range(0, len(ordered), max_per_call)]


def _sanitize_stage2_item_text(
    item: Stage2NewsItem,
    matched_clusters: List[Stage1ClusterItem],
) -> Stage2NewsItem:
    """Applies deterministic cleanup (Markdown, inverted speed, meta-confessions, fabricated ArXiv releases)."""
    clean_title = _fix_inverted_speed_phrases(_strip_accidental_markdown(item.title_th))
    clean_tldr = _fix_inverted_speed_phrases(_strip_accidental_markdown(item.tldr_th))
    clean_bullets = [
        _fix_inverted_speed_phrases(_strip_accidental_markdown(b))
        for b in item.summary_bullets
    ]
    clean_facts = [
        kf.model_copy(
            update={
                "label": _strip_accidental_markdown(kf.label),
                "value": _fix_inverted_speed_phrases(_strip_accidental_markdown(kf.value)),
            }
        )
        for kf in item.key_facts
        if not _META_FEED_CONFESSION_RE.search(f"{kf.label} {kf.value}")
    ]

    # Strip fabricated public code/model release claims on ArXiv papers lacking Stage 1 evidence
    if (
        item.status == "verified"
        and item.category == "benchmarks_testing"
        and matched_clusters
        and not any(has_public_release_evidence(c) for c in matched_clusters)
    ):
        clean_tldr = re.sub(
            r"\s*(?:ทั้งนี้)?โค้ดและ(?:โมเดล|การลงทะเบียน|ข้อมูล)?ทั้งหมดเปิดเผยสาธารณะ[^。\n]*",
            "",
            clean_tldr,
        ).strip()
        filtered_bullets: List[str] = []
        for b in clean_bullets:
            if (
                b.startswith("การเปิดเผยโค้ดและข้อจำกัดการทดลอง:")
                and _PUBLIC_RELEASE_CLAIM_TH_RE.search(b)
                and len(b) < 200
            ):
                logger.warning(
                    "[Stage2-CodeGate] Dropping fabricated code-release stub on '%s': %s",
                    item.cluster_slug,
                    b,
                )
                continue
            b_clean = re.sub(
                r"\s*(?:ทั้งนี้)?โค้ดและ(?:โมเดล|การลงทะเบียน|ข้อมูล)?ทั้งหมดเปิดเผยสาธารณะ[^。\n]*",
                "",
                b,
            ).strip()
            filtered_bullets.append(b_clean)
        if len(filtered_bullets) >= 3:
            clean_bullets = filtered_bullets

    # Drop tiny stub bullets (<65 char body) except mandatory 1-sentence plain summary
    pruned_bullets: List[str] = []
    for b in clean_bullets:
        if b.startswith(PLAIN_SUMMARY_PREFIX):
            pruned_bullets.append(b)
            continue
        colon_idx = b.find(":")
        body = b[colon_idx + 1 :].strip() if colon_idx != -1 else b
        if len(body) < 65:
            continue
        pruned_bullets.append(b)
    if len(pruned_bullets) >= 3:
        clean_bullets = pruned_bullets

    return item.model_copy(
        update={
            "title_th": clean_title,
            "tldr_th": clean_tldr,
            "summary_bullets": clean_bullets,
            "key_facts": clean_facts,
        }
    )


def _item_has_foreign_script(item: Stage2NewsItem) -> bool:
    texts = [
        item.title_th,
        item.tldr_th,
        *(kf.label for kf in item.key_facts),
        *(kf.value for kf in item.key_facts),
        *item.summary_bullets,
    ]
    return any(has_foreign_script(t) for t in texts)


def run_stage2_opus(
    runner: LLMRunner,
    config: PipelineConfig,
    week_id: str,
    batch_type: BatchType,
    stage1_clusters: List[Stage1ClusterItem],
    midweek_published_headlines: List[Dict[str, Any]],
    window_start_ict: str = "",
    window_end_ict: str = "",
) -> Tuple[List[Stage2NewsItem], List[str], BatchExecutionResult]:
    """
    Executes Stage 2 (Chief Thai Editor) via the active LLM runner using
    `pipeline.prompts.build_stage2_message_params`, then audits and code-gates
    all curated Thai briefs and superseded rumor slugs.
    """
    stage_label = f"Stage2-{config.stage2_model}"
    if not stage1_clusters:
        logger.warning("[%s] No Stage 1 clusters available. Skipping Stage 2.", stage_label)
        return [], [], BatchExecutionResult()

    # Pass all recently published DB rows (last N days) for cross-day anti-duplication
    prior_topics: List[PriorPublishedTopic] = []
    if midweek_published_headlines:
        for row in midweek_published_headlines:
            try:
                prior_topics.append(
                    PriorPublishedTopic(
                        cluster_slug=str(row.get("cluster_slug") or ""),
                        status=row.get("status") if row.get("status") in ("verified", "rumor") else "verified",
                        company_tags=list(row.get("company_tags") or []),
                        title_th=str(row.get("title_th") or ""),
                        tldr_th=str(row.get("tldr_th") or ""),
                    )
                )
            except Exception:
                continue

    chunks = _select_and_chunk_stage1_clusters(stage1_clusters)
    if not chunks:
        logger.warning("[%s] No eligible clusters after capping. Skipping Stage 2.", stage_label)
        return [], [], BatchExecutionResult()

    requests: List[Dict[str, Any]] = []
    for idx, chunk_clusters in enumerate(chunks, start=1):
        params = build_stage2_message_params(
            week_id=week_id,
            batch_type=batch_type,
            stage1_clusters=chunk_clusters,
            window_start_ict=window_start_ict,
            window_end_ict=window_end_ict,
            prior_published_topics=prior_topics,
            model=config.stage2_model,
            max_tokens=48000,
            thinking_budget_tokens=config.stage2_thinking_budget,
            enable_cache=False,
        )
        custom_id = f"stage2-{week_id}-{batch_type}-c{idx}"
        requests.append({"custom_id": custom_id, "params": params})

    logger.info(
        "[%s] Splitting %d Stage 1 clusters into %d chunk(s) (max %d/chunk, arxiv_cap=%d).",
        stage_label,
        sum(len(c) for c in chunks),
        len(chunks),
        _MAX_CLUSTERS_PER_STAGE2_CALL,
        _MAX_ARXIV_CLUSTERS_PER_RUN,
    )

    exec_result = runner.execute_batch_with_fallback(
        requests=requests,
        timeout_seconds=config.batch_stage2_timeout_seconds,
        poll_interval_seconds=config.batch_poll_interval_seconds,
        stage_label=stage_label,
    )

    all_raw_outputs: List[str] = []
    merged_items: List[Stage2NewsItem] = []
    merged_superseded: List[str] = []
    all_audits_ok = True

    for idx, (req, chunk_clusters) in enumerate(zip(requests, chunks), start=1):
        cid = req["custom_id"]
        raw_output = exec_result.outputs.get(cid, "")
        if not raw_output:
            logger.warning("[%s] Empty output for chunk %s.", stage_label, cid)
            continue
        all_raw_outputs.append(raw_output)
        try:
            chunk_validated, chunk_audit = parse_and_audit_stage2(
                raw_output,
                chunk_clusters,
                expected_week_id=week_id,
                expected_batch_type=batch_type,
            )
        except Exception as parse_exc:
            logger.warning("[%s] Failed parsing chunk %s: %s", stage_label, cid, parse_exc)
            all_audits_ok = False
            continue

        if chunk_audit.warnings:
            for w in chunk_audit.warnings:
                logger.warning("[Stage2-Audit:%s] WARN: %s", cid, w)
        if not chunk_audit.is_valid:
            all_audits_ok = False
            for e in chunk_audit.errors:
                logger.warning("[Stage2-Audit:%s] ERROR (applying code-gates): %s", cid, e)

        merged_items.extend(chunk_validated.items)
        merged_superseded.extend(chunk_validated.superseded_rumor_slugs)

    if not all_raw_outputs:
        raise RuntimeError(f"[{stage_label}] Received empty output from AI provider API across all chunks.")

    # Save raw paid Stage 2 output immediately to gitignored pipeline/data/
    try:
        dump_dir = PROJECT_ROOT / "pipeline" / "data"
        dump_dir.mkdir(parents=True, exist_ok=True)
        (dump_dir / "last_stage2_raw.json").write_text(
            "\n\n---CHUNK---\n\n".join(all_raw_outputs), encoding="utf-8"
        )
    except Exception:
        pass

    validated = Stage2EditorialOutput(
        week_id=week_id,
        batch_type=batch_type,
        items=merged_items,
        superseded_rumor_slugs=list(dict.fromkeys(merged_superseded)),
    )
    audit_ok = all_audits_ok

    # Whitelists from Stage 1 for strict provenance & status-isolated code-gating
    valid_images_by_status: Dict[str, Dict[str, Optional[str]]] = {
        "verified": {},
        "rumor": {},
    }
    url_to_statuses: Dict[str, Set[str]] = {}
    url_to_clusters: Dict[str, List[Stage1ClusterItem]] = {}
    url_to_stage1_image: Dict[Tuple[str, str], Tuple[str, Optional[str], bool]] = {}
    rumor_companion_articles: Dict[str, List[SourceUrlItem]] = {}
    for c in stage1_clusters:
        has_official_src = any(s.is_official for s in c.source_urls)
        if c.image_url:
            valid_images_by_status[c.status][c.image_url] = c.image_credit
        for src in c.source_urls:
            url_to_statuses.setdefault(src.url, set()).add(c.status)
            url_to_clusters.setdefault(src.url, []).append(c)
            if c.image_url:
                key = (c.status, src.url)
                existing_meta = url_to_stage1_image.get(key)
                if existing_meta is None or (has_official_src and not existing_meta[2]):
                    url_to_stage1_image[key] = (
                        c.image_url,
                        c.image_credit,
                        has_official_src,
                    )
        if c.status == "rumor" and len(c.source_urls) >= 2:
            ext_articles = [s for s in c.source_urls if not _is_community_thread_url(s.url)]
            if ext_articles:
                for s in c.source_urls:
                    if _is_community_thread_url(s.url):
                        rumor_companion_articles.setdefault(s.url, []).extend(ext_articles)

    # Protect already-published rows in the same (week_id, batch_type) from silent upsert overwrite
    existing_same_bucket_slugs: Set[str] = {
        str(row.get("cluster_slug") or "")
        for row in (midweek_published_headlines or [])
        if row.get("week_id") == week_id
        and row.get("batch_type") == batch_type
        and row.get("cluster_slug")
    }

    final_items: List[Stage2NewsItem] = []
    seen_slugs: Set[str] = set()
    kept_rumors = 0
    max_rumors_per_run = 3

    for item in validated.items:
        candidate_slug = item.cluster_slug
        if candidate_slug in seen_slugs:
            continue

        # Never allow a new run (or prompt injection) to overwrite an already-published DB row
        if candidate_slug in existing_same_bucket_slugs:
            if item.status == "rumor":
                logger.warning(
                    "[Stage2-CodeGate] Dropping rumor reusing existing published slug '%s'.",
                    candidate_slug,
                )
                continue
            # Disambiguate follow-up verified updates safely so prior verified row stays intact
            suffix_idx = 2
            new_slug = f"{candidate_slug}-update"
            while new_slug in existing_same_bucket_slugs or new_slug in seen_slugs:
                new_slug = f"{candidate_slug}-update-{suffix_idx}"
                suffix_idx += 1
            logger.info(
                "[Stage2-CodeGate] Disambiguated follow-up slug '%s' -> '%s' to protect existing row.",
                candidate_slug,
                new_slug,
            )
            candidate_slug = new_slug

        # Enforce hard rumor cap in code (<= 3 per cycle)
        if item.status == "rumor" and kept_rumors >= max_rumors_per_run:
            logger.info(
                "[Stage2-CodeGate] Skipping extra rumor '%s' (cap=%d reached).",
                candidate_slug,
                max_rumors_per_run,
            )
            continue

        # Keep only verbatim source URLs belonging to the same status & re-enforce is_official deterministically
        clean_sources: List[SourceUrlItem] = []
        seen_item_urls: Set[str] = set()
        for src in item.source_urls:
            if item.status not in url_to_statuses.get(src.url, set()) or src.url in seen_item_urls:
                continue
            enforced_official = (
                False if item.status == "rumor" else is_official_domain(src.url)
            )
            clean_sources.append(src.model_copy(update={"is_official": enforced_official}))
            seen_item_urls.add(src.url)

        # Preserve companion external article URLs for Rumor Radar threads if Stage 2 omitted them
        if item.status == "rumor":
            for src in list(clean_sources):
                for ext in rumor_companion_articles.get(src.url, []):
                    if ext.url not in seen_item_urls:
                        clean_sources.append(ext.model_copy(update={"is_official": False}))
                        seen_item_urls.add(ext.url)

        if not clean_sources:
            logger.warning("[Stage2-CodeGate] Dropping '%s' due to zero valid matching source_urls.", candidate_slug)
            continue

        # Sort official citations first; for rumors place external original articles before community threads
        if item.status == "rumor":
            clean_sources.sort(key=lambda s: _is_community_thread_url(s.url))
        else:
            clean_sources.sort(key=lambda s: not s.is_official)

        # Status-isolated image URL + Stage-1 whitelisted credit (with deterministic recovery)
        status_image_map = valid_images_by_status.get(item.status, {})
        safe_image_url = item.image_url if item.image_url in status_image_map else None
        safe_image_credit = (
            status_image_map.get(safe_image_url) or item.image_credit
            if safe_image_url
            else None
        )
        if safe_image_url is None:
            s1_candidates = [
                url_to_stage1_image[(item.status, src.url)]
                for src in clean_sources
                if (item.status, src.url) in url_to_stage1_image
            ]
            if s1_candidates:
                s1_candidates.sort(key=lambda meta: not meta[2])
                safe_image_url, safe_image_credit, _ = s1_candidates[0]
                logger.info(
                    "[Stage2-CodeGate] Recovered Stage 1 image_url for '%s'.",
                    candidate_slug,
                )
        enforced_category = None if item.status == "rumor" else item.category

        # Collect matching Stage 1 clusters for provenance-based hallucination checks
        matched_s1_clusters: List[Stage1ClusterItem] = []
        for src in clean_sources:
            matched_s1_clusters.extend(url_to_clusters.get(src.url, []))

        sanitized_item = _sanitize_stage2_item_text(
            item.model_copy(
                update={
                    "cluster_slug": candidate_slug,
                    "category": enforced_category,
                    "image_url": safe_image_url,
                    "image_credit": safe_image_credit,
                    "source_urls": clean_sources,
                }
            ),
            matched_s1_clusters,
        )

        # Hard language-purity gates: drop CJK/Cyrillic leaks or English-only headlines
        if _item_has_foreign_script(sanitized_item):
            logger.error(
                "[Stage2-CodeGate] Dropping '%s' due to leaked CJK/Cyrillic script characters.",
                candidate_slug,
            )
            continue
        if thai_char_ratio(sanitized_item.title_th) < 0.12:
            logger.error(
                "[Stage2-CodeGate] Dropping '%s' due to non-Thai headline (ratio=%.2f): %s",
                candidate_slug,
                thai_char_ratio(sanitized_item.title_th),
                sanitized_item.title_th[:100],
            )
            continue

        seen_slugs.add(candidate_slug)
        if item.status == "rumor":
            kept_rumors += 1

        final_items.append(sanitized_item)

    # Quadruple-locked deterministic gate for superseded rumor graduation:
    # 1) Only when today's batch emits verified items
    # 2) Only slugs/URLs belonging to known prior status='rumor' rows (mapped to exact row UUIDs)
    # 3) Company tag overlap required for LLM-suggested slugs when both sides have specific non-'Other' tags
    #    (plus deterministic exact canonical URL overlap graduation)
    # 4) Hard cap per run <= min(6, len(verified_items_out) * 2)
    prior_rumors_by_slug: Dict[str, List[Dict[str, Any]]] = {}
    prior_rumors_by_url: Dict[str, List[Dict[str, Any]]] = {}
    for row in (midweek_published_headlines or []):
        slug = str(row.get("cluster_slug") or "")
        if row.get("status") == "rumor" and slug:
            prior_rumors_by_slug.setdefault(slug, []).append(row)
            for canon_url in (row.get("canonical_urls") or []):
                if canon_url:
                    prior_rumors_by_url.setdefault(str(canon_url), []).append(row)

    verified_items_out = [i for i in final_items if i.status == "verified"]
    verified_specific_tags: Set[str] = {
        tag
        for item in verified_items_out
        for tag in item.company_tags
        if tag != "Other"
    }
    verified_canon_urls: Set[str] = {
        canonicalize_url(src.url)
        for item in verified_items_out
        for src in item.source_urls
    }
    max_deletions = min(6, len(verified_items_out) * 2)
    validated_superseded_rumors: List[str] = []

    if max_deletions > 0:
        # 1) Deterministic exact canonical URL match between a new verified item and an old rumor
        for v_url in verified_canon_urls:
            for row in prior_rumors_by_url.get(v_url, []):
                target_ref = str(row.get("id") or row.get("cluster_slug") or "")
                if target_ref and target_ref not in validated_superseded_rumors:
                    validated_superseded_rumors.append(target_ref)
                    logger.info(
                        "[Stage2-CodeGate] Deterministically graduating prior rumor '%s' via exact verified URL match (%s).",
                        row.get("cluster_slug"),
                        v_url,
                    )
                if len(validated_superseded_rumors) >= max_deletions:
                    break
            if len(validated_superseded_rumors) >= max_deletions:
                break

        # 2) Stage 2 semantic graduation slugs (strictly gated against prior rumor rows + company tags)
        for slug in validated.superseded_rumor_slugs:
            if len(validated_superseded_rumors) >= max_deletions:
                break
            matched_rows = prior_rumors_by_slug.get(slug)
            if not matched_rows:
                logger.warning(
                    "[Stage2-CodeGate] Ignoring unknown/non-rumor superseded_rumor_slug '%s'.",
                    slug,
                )
                continue
            for row in matched_rows:
                rumor_tags = {t for t in (row.get("company_tags") or []) if t != "Other"}
                if rumor_tags and verified_specific_tags and not (rumor_tags & verified_specific_tags):
                    logger.warning(
                        "[Stage2-CodeGate] Blocking rumor graduation '%s' due to company_tag mismatch (%s vs %s).",
                        slug,
                        rumor_tags,
                        verified_specific_tags,
                    )
                    continue
                target_ref = str(row.get("id") or slug)
                if target_ref not in validated_superseded_rumors:
                    validated_superseded_rumors.append(target_ref)
                if len(validated_superseded_rumors) >= max_deletions:
                    break

    logger.info(
        "[%s] Curated %d final Thai briefs (verified=%d, rumor=%d, superseded_rumors=%d, in=%d, out=%d, fallback=%s, audit_ok=%s).",
        stage_label,
        len(final_items),
        sum(1 for i in final_items if i.status == "verified"),
        sum(1 for i in final_items if i.status == "rumor"),
        len(validated_superseded_rumors),
        exec_result.input_tokens,
        exec_result.output_tokens,
        exec_result.used_fallback,
        audit_ok,
    )
    return final_items, validated_superseded_rumors, exec_result


# Readable alias for daily Sonnet/Opus Stage 2 editor
run_stage2_editor = run_stage2_opus
