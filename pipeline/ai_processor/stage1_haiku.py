"""
Stage 1 Processor: claude-haiku-5-5 (Thinking: Disabled)
Wired directly to `pipeline.prompts`:
  - Cache-friendly static system prompt (`cache_control: {"type": "ephemeral"}`)
  - XML-sandboxed `<untrusted_raw_articles>` with prompt-injection escaping
  - Deterministic Gate 1 audit (`parse_and_audit_stage1`) + code-gated provenance checks
"""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Set, Tuple
from urllib.parse import urlparse

from pipeline.ai_processor.batch_client import (
    BatchExecutionResult,
    LLMRunner,
)
from pipeline.config import PROJECT_ROOT, PipelineConfig, estimate_tokens
from pipeline.ingestion.http_safety import is_official_domain as _is_official_domain
from pipeline.prompts import (
    build_stage1_message_params,
    parse_and_audit_stage1,
)
from pipeline.schemas import (
    NewsStatus,
    RawScrapedItem,
    SourceUrlItem,
    Stage1ClusterItem,
)

logger = logging.getLogger(__name__)


def _recover_truncated_stage1_json(raw_text: str) -> str:
    """
    Deterministic safety net if Stage 1 output ever hits max_tokens mid-cluster:
    rescues every complete cluster object before the truncation point by closing
    the JSON array/object cleanly without calling any LLM.
    """
    cleaned = raw_text.strip()
    start = cleaned.find("{")
    if start == -1:
        return cleaned
    cleaned = cleaned[start:]

    # Try normal parse first
    try:
        json.loads(cleaned)
        return cleaned
    except json.JSONDecodeError:
        pass

    # Find last complete cluster boundary `},{"cluster_slug":` or `}` inside clusters array
    marker = cleaned.rfind('},{"cluster_slug"')
    if marker != -1:
        rescued = cleaned[: marker + 1] + "]}"
        try:
            json.loads(rescued)
            logger.warning(
                "[Stage1-Haiku] Rescued complete clusters from truncated JSON output deterministically."
            )
            return rescued
        except json.JSONDecodeError:
            pass

    return cleaned


def build_token_budgeted_chunks(
    items: List[RawScrapedItem],
    status: NewsStatus,
    max_input_tokens: int = 100_000,
    max_items_per_chunk: int = 25,
) -> List[Tuple[str, NewsStatus, List[RawScrapedItem]]]:
    """
    Splits a single status stream into chunks staying safely below BOTH max_input_tokens
    (reserving 15,000 tokens headroom) AND max_items_per_chunk (25 items) so Stage 1's
    exhaustive lossless JSON dossiers never truncate against max_tokens.
    """
    if not items:
        return []

    effective_budget = max(20_000, max_input_tokens - 15_000)
    chunks: List[Tuple[str, NewsStatus, List[RawScrapedItem]]] = []
    current_batch: List[RawScrapedItem] = []
    current_tokens = 0

    for item in items:
        serialized = json.dumps(item.model_dump(), ensure_ascii=False)
        item_tokens = estimate_tokens(serialized)

        if current_batch and (
            current_tokens + item_tokens > effective_budget
            or len(current_batch) >= max_items_per_chunk
        ):
            chunk_id = f"stage1-{status}-chunk-{len(chunks) + 1}"
            chunks.append((chunk_id, status, current_batch))
            current_batch = [item]
            current_tokens = item_tokens
        else:
            current_batch.append(item)
            current_tokens += item_tokens

    if current_batch:
        chunk_id = f"stage1-{status}-chunk-{len(chunks) + 1}"
        chunks.append((chunk_id, status, current_batch))

    return chunks


def run_stage1_haiku(
    runner: LLMRunner,
    config: PipelineConfig,
    verified_items: List[RawScrapedItem],
    rumor_items: List[RawScrapedItem],
) -> Tuple[List[Stage1ClusterItem], BatchExecutionResult]:
    """
    Executes Stage 1 (lossless clustering & fact extraction) across all token-budgeted
    chunks using `pipeline.prompts.build_stage1_message_params`, then validates & audits
    every returned cluster via `parse_and_audit_stage1`.
    """
    stage_label = f"Stage1-{config.stage1_model}"
    verified_chunks = build_token_budgeted_chunks(
        verified_items, status="verified", max_input_tokens=config.stage1_max_input_tokens_per_chunk
    )
    rumor_chunks = build_token_budgeted_chunks(
        rumor_items, status="rumor", max_input_tokens=config.stage1_max_input_tokens_per_chunk
    )
    all_chunks = verified_chunks + rumor_chunks

    if not all_chunks:
        logger.warning("[Stage 1] No raw items to process.")
        return [], BatchExecutionResult()

    total_chunks = len(all_chunks)
    batch_requests: List[Dict[str, Any]] = []
    chunk_meta_map: Dict[str, Tuple[NewsStatus, List[RawScrapedItem]]] = {}

    for idx, (chunk_id, chunk_status, chunk_items) in enumerate(all_chunks, start=1):
        chunk_meta_map[chunk_id] = (chunk_status, chunk_items)
        params = build_stage1_message_params(
            raw_items=chunk_items,
            chunk_index=idx,
            total_chunks=total_chunks,
            model=config.stage1_model,
            max_tokens=32768,
            enable_cache=True,
        )
        batch_requests.append(
            {
                "custom_id": chunk_id,
                "params": params,
            }
        )

    exec_result = runner.execute_batch_with_fallback(
        requests=batch_requests,
        timeout_seconds=config.batch_stage1_timeout_seconds,
        poll_interval_seconds=config.batch_poll_interval_seconds,
        stage_label=stage_label,
    )

    # Save raw paid Stage 1 outputs immediately to gitignored pipeline/data/
    try:
        dump_dir = PROJECT_ROOT / "pipeline" / "data"
        dump_dir.mkdir(parents=True, exist_ok=True)
        (dump_dir / "last_stage1_raw.json").write_text(
            json.dumps(exec_result.outputs, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception:
        pass

    validated_clusters: List[Stage1ClusterItem] = []

    for chunk_id, raw_output in exec_result.outputs.items():
        expected_status, chunk_items = chunk_meta_map[chunk_id]
        allowed_chunk_urls: Set[str] = set()
        item_companions_by_url: Dict[str, List[SourceUrlItem]] = {}
        url_to_image_meta: Dict[str, Tuple[str, Optional[str], bool]] = {}
        for it in chunk_items:
            allowed_chunk_urls.add(it.url)
            if it.image_url:
                url_to_image_meta[it.url] = (
                    it.image_url,
                    it.image_credit or it.source_name,
                    bool(it.is_official_source),
                )
            extras = getattr(it, "extra_source_urls", None) or []
            if extras:
                item_companions_by_url[it.url] = list(extras)
                for extra in extras:
                    allowed_chunk_urls.add(extra.url)
                    if it.image_url and extra.url not in url_to_image_meta:
                        url_to_image_meta[extra.url] = (
                            it.image_url,
                            it.image_credit or it.source_name,
                            bool(it.is_official_source),
                        )
        allowed_chunk_images: Set[str] = {it.image_url for it in chunk_items if it.image_url}

        try:
            safe_raw_output = _recover_truncated_stage1_json(raw_output)
            parsed, audit = parse_and_audit_stage1(safe_raw_output, chunk_items)

            if audit.warnings:
                for w in audit.warnings:
                    logger.warning("[Stage1-Audit:%s] WARN: %s", chunk_id, w)
            if not audit.is_valid:
                for e in audit.errors:
                    logger.warning("[Stage1-Audit:%s] ERROR (auto-sanitizing): %s", chunk_id, e)

            for cluster in parsed.clusters:
                # Code-gate 1: Strictly enforce locked source status for this chunk
                enforced_status = expected_status

                # Code-gate 2: Whitelist image_url verbatim against scraped chunk images
                safe_image_url = (
                    cluster.image_url
                    if cluster.image_url in allowed_chunk_images
                    else None
                )
                safe_image_credit = cluster.image_credit if safe_image_url else None

                # Code-gate 3: Whitelist source URLs verbatim (including companion extra_source_urls)
                # & deterministically enforce is_official
                clean_sources: List[SourceUrlItem] = []
                seen_src_urls: Set[str] = set()
                for src in cluster.source_urls:
                    if src.url in allowed_chunk_urls and src.url not in seen_src_urls:
                        is_off = (
                            False
                            if enforced_status == "rumor"
                            else _is_official_domain(src.url)
                        )
                        clean_sources.append(src.model_copy(update={"is_official": is_off}))
                        seen_src_urls.add(src.url)

                # Deterministically attach companion external article URLs (e.g. HN/Lobste.rs linked article)
                for src in list(clean_sources):
                    for extra in item_companions_by_url.get(src.url, []):
                        if extra.url not in seen_src_urls:
                            extra_off = (
                                False
                                if enforced_status == "rumor"
                                else _is_official_domain(extra.url)
                            )
                            clean_sources.append(
                                extra.model_copy(update={"is_official": extra_off})
                            )
                            seen_src_urls.add(extra.url)

                if not clean_sources:
                    continue

                clean_sources.sort(key=lambda s: not s.is_official)

                # Deterministic image recovery: if LLM omitted or slightly mutated image_url,
                # recover the verified scraped image from matching source URLs (official first).
                if safe_image_url is None:
                    candidates = [
                        url_to_image_meta[s.url]
                        for s in clean_sources
                        if s.url in url_to_image_meta
                    ]
                    if candidates:
                        candidates.sort(key=lambda meta: not meta[2])
                        safe_image_url, safe_image_credit, _ = candidates[0]
                        logger.info(
                            "[Stage1-CodeGate] Recovered scraped image_url for '%s'.",
                            cluster.cluster_slug,
                        )

                validated_clusters.append(
                    cluster.model_copy(
                        update={
                            "status": enforced_status,
                            "image_url": safe_image_url,
                            "image_credit": safe_image_credit,
                            "source_urls": clean_sources,
                        }
                    )
                )
        except Exception as exc:
            logger.error("[%s] Failed parsing output for %s: %s", stage_label, chunk_id, exc)

    logger.info(
        "[%s] Produced %d validated lossless clusters (in=%d, out=%d, fallback=%s).",
        stage_label,
        len(validated_clusters),
        exec_result.input_tokens,
        exec_result.output_tokens,
        exec_result.used_fallback,
    )
    return validated_clusters, exec_result
