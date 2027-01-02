"""
4-Source Zero-Cost Image Extraction Utility:
  - Tier 1: Direct extraction from RSS XML (media:content, media:thumbnail, enclosures, <img>)
            or Reddit Public JSON (preview.images, direct image link).
  - Tier 2A: Partial-stream <head> fetch (up to 256 KB, `allow_partial_stream=True`)
             for og:image, twitter:image, link[rel=image_src], and JSON-LD `image`.
             Automatically follows `extra_source_urls` for HN / Lobste.rs threads.
  - Tier 2B: Official ArXiv HTML Figure 1 extractor (`https://arxiv.org/html/<id>`).
  - Tier 3: Returns None (Frontend gracefully renders a clean text-only editorial card).
"""

from __future__ import annotations

import html
import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

from pipeline.ingestion.http_safety import (
    safe_stream_get,
    validate_public_http_url,
)
from pipeline.schemas import RawScrapedItem

logger = logging.getLogger(__name__)

# Patterns indicating decorative icons/tracking pixels that should NOT be used as hero images
BLOCKED_IMAGE_SUBSTRINGS = (
    "favicon",
    "pixel",
    "tracker",
    "doubleclick",
    "gravatar",
    "emoji",
    "avatar",
    "1x1",
    "spacer",
    "badge",
    "logo-small",
    "feedburner",
    "sprite",
    "blank.gif",
    "placeholder",
)

# Discussion-only community hosts that lack meaningful article hero images
_DISCUSSION_ONLY_HOSTS = (
    "reddit.com",
    "www.reddit.com",
    "old.reddit.com",
    "news.ycombinator.com",
    "lobste.rs",
)

# Exported for backward compatibility
SKIP_OG_DOMAINS = _DISCUSSION_ONLY_HOSTS

_ARXIV_ID_RE = re.compile(
    r"arxiv\.org/(?:abs|html|pdf)/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)",
    re.IGNORECASE,
)


def _is_host_in(url: str, hosts: Tuple[str, ...]) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return True
    if not host:
        return True
    return any(host == d or host.endswith("." + d) for d in hosts)


def _is_arxiv_url(url: str) -> bool:
    return bool(_ARXIV_ID_RE.search(url or ""))


def is_valid_image_url(url: Optional[str]) -> bool:
    if not url or not isinstance(url, str):
        return False
    cleaned = html.unescape(url.strip())
    # Enforce HTTPS-only public image URLs (blocks cleartext http:, data:, javascript:, private IPs)
    if not validate_public_http_url(cleaned, require_https=True, resolve_dns=False):
        return False
    lower = cleaned.lower()
    if any(bad in lower for bad in BLOCKED_IMAGE_SUBSTRINGS):
        return False
    if lower.endswith(".svg") and ("github" in lower or "arxiv" in lower):
        return False
    return True


def extract_image_from_rss_entry(entry: Dict[str, Any], base_url: str = "") -> Optional[str]:
    """Tier 1 (RSS): Inspect media_content, media_thumbnail, enclosures, and HTML <img> tags."""
    # 1. media:content
    for media in entry.get("media_content", []) or []:
        url = media.get("url")
        medium = (media.get("medium") or "").lower()
        mime = (media.get("type") or "").lower()
        if url and (medium == "image" or mime.startswith("image/") or not mime):
            resolved = urljoin(base_url, url)
            if is_valid_image_url(resolved):
                return resolved

    # 2. media:thumbnail
    for thumb in entry.get("media_thumbnail", []) or []:
        url = thumb.get("url")
        if url:
            resolved = urljoin(base_url, url)
            if is_valid_image_url(resolved):
                return resolved

    # 3. enclosures / links with image MIME type
    for enc in entry.get("enclosures", []) or []:
        url = enc.get("href") or enc.get("url")
        mime = (enc.get("type") or "").lower()
        if url and mime.startswith("image/"):
            resolved = urljoin(base_url, url)
            if is_valid_image_url(resolved):
                return resolved

    for link in entry.get("links", []) or []:
        if link.get("rel") == "enclosure" and (link.get("type") or "").startswith("image/"):
            url = link.get("href")
            if url:
                resolved = urljoin(base_url, url)
                if is_valid_image_url(resolved):
                    return resolved

    # 4. First valid <img> inside RSS HTML content / summary
    html_blobs: List[str] = []
    for content_item in entry.get("content", []) or []:
        if isinstance(content_item, dict) and content_item.get("value"):
            html_blobs.append(content_item["value"])
    if entry.get("summary"):
        html_blobs.append(str(entry["summary"]))

    for blob in html_blobs:
        soup = BeautifulSoup(blob[:100_000], "html.parser")
        img_tag = soup.find("img", src=True)
        if img_tag and img_tag.get("src"):
            resolved = urljoin(base_url, html.unescape(str(img_tag["src"]).strip()))
            if is_valid_image_url(resolved):
                return resolved

    return None


def extract_image_from_reddit_post(post_data: Dict[str, Any]) -> Optional[str]:
    """Tier 1 (Reddit JSON): Extract preview image or direct linked image from post metadata."""
    dest_url = post_data.get("url_overridden_by_dest") or post_data.get("url") or ""
    if re.search(r"\.(?:png|jpe?g|webp)(?:\?.*)?$", dest_url, re.IGNORECASE):
        if is_valid_image_url(dest_url):
            return html.unescape(dest_url)

    preview = post_data.get("preview")
    if isinstance(preview, dict):
        images = preview.get("images") or []
        if images and isinstance(images[0], dict):
            source = images[0].get("source") or {}
            src_url = source.get("url")
            if src_url:
                unescaped = html.unescape(src_url)
                if is_valid_image_url(unescaped):
                    return unescaped

    media_meta = post_data.get("media_metadata")
    if isinstance(media_meta, dict):
        for media_obj in media_meta.values():
            if isinstance(media_obj, dict) and media_obj.get("status") == "valid":
                s_obj = media_obj.get("s") or {}
                u = s_obj.get("u") or s_obj.get("gif")
                if u:
                    unescaped = html.unescape(u)
                    if is_valid_image_url(unescaped):
                        return unescaped

    return None


def _extract_jsonld_image(soup: BeautifulSoup, final_url: str) -> Optional[str]:
    for script in soup.find_all("script", attrs={"type": "application/ld+json"}):
        raw_json = (script.string or script.get_text() or "").strip()
        if not raw_json:
            continue
        try:
            payload = json.loads(raw_json[:200_000])
        except Exception:
            continue

        nodes = payload if isinstance(payload, list) else [payload]
        expanded: List[Any] = []
        for node in nodes:
            if isinstance(node, dict):
                expanded.append(node)
                graph = node.get("@graph")
                if isinstance(graph, list):
                    expanded.extend(g for g in graph if isinstance(g, dict))

        for node in expanded:
            if not isinstance(node, dict):
                continue
            img_field = node.get("image")
            candidates: List[str] = []
            if isinstance(img_field, str):
                candidates.append(img_field)
            elif isinstance(img_field, dict):
                if isinstance(img_field.get("url"), str):
                    candidates.append(img_field["url"])
            elif isinstance(img_field, list):
                for entry in img_field:
                    if isinstance(entry, str):
                        candidates.append(entry)
                    elif isinstance(entry, dict) and isinstance(entry.get("url"), str):
                        candidates.append(entry["url"])
            for cand in candidates:
                resolved = urljoin(final_url, html.unescape(cand.strip()))
                if is_valid_image_url(resolved):
                    return resolved
    return None


def fetch_og_image_url(
    article_url: str,
    user_agent: str,
    timeout_seconds: float = 6.0,
) -> Optional[str]:
    """
    Tier 2A Fallback: Stream up to 256 KB of the target HTML page (stopping at </head>
    without rejecting pages whose Content-Length exceeds 256 KB) to extract
    og:image, twitter:image, link[rel=image_src], or JSON-LD image.
    """
    if _is_host_in(article_url, _DISCUSSION_ONLY_HOSTS) or _is_arxiv_url(article_url):
        return None

    try:
        headers = {
            "User-Agent": user_agent,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        }
        result = safe_stream_get(
            article_url,
            headers=headers,
            timeout_seconds=timeout_seconds,
            max_bytes=262_144,
            max_redirects=3,
            stop_marker=b"</head>",
            allowed_content_types=("text/html", "application/xhtml"),
            allow_partial_stream=True,
        )
        if not result:
            return None

        final_url, raw_bytes = result
        raw_html = raw_bytes.decode("utf-8", errors="ignore")
        soup = BeautifulSoup(raw_html, "html.parser")

        meta_selectors = [
            ("meta", {"property": "og:image:secure_url"}),
            ("meta", {"property": "og:image"}),
            ("meta", {"property": "og:image:url"}),
            ("meta", {"name": "twitter:image"}),
            ("meta", {"name": "twitter:image:src"}),
            ("link", {"rel": "image_src"}),
        ]
        for tag, attrs in meta_selectors:
            found = soup.find(tag, attrs=attrs)
            if not found:
                continue
            raw_val = found.get("href") if tag == "link" else found.get("content")
            if raw_val:
                candidate = urljoin(final_url, html.unescape(str(raw_val).strip()))
                if is_valid_image_url(candidate):
                    return candidate

        jsonld_img = _extract_jsonld_image(soup, final_url)
        if jsonld_img:
            return jsonld_img

    except Exception as exc:
        logger.debug("Tier-2A og:image fetch skipped for %s: %s", article_url, exc)

    return None


def fetch_arxiv_figure_image_url(
    arxiv_url: str,
    user_agent: str,
    timeout_seconds: float = 8.0,
) -> Optional[str]:
    """
    Tier 2B Fallback for ArXiv papers: fetches the first meaningful raster <figure> <img>
    from official `https://arxiv.org/html/<paper_id>` (skipping inline math/SVG icons).
    """
    match = _ARXIV_ID_RE.search(arxiv_url or "")
    if not match:
        return None
    paper_id = match.group(1)
    html_url = f"https://arxiv.org/html/{paper_id}"

    try:
        headers = {
            "User-Agent": user_agent,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        }
        result = safe_stream_get(
            html_url,
            headers=headers,
            timeout_seconds=timeout_seconds,
            max_bytes=350_000,
            max_redirects=3,
            allowed_content_types=("text/html", "application/xhtml"),
            allow_partial_stream=True,
        )
        if not result:
            return None

        final_url, raw_bytes = result
        base_url = final_url if final_url.endswith("/") else f"{final_url}/"
        raw_html = raw_bytes.decode("utf-8", errors="ignore")
        soup = BeautifulSoup(raw_html, "html.parser")

        for img in soup.select("figure img[src]"):
            src = html.unescape(str(img.get("src") or "").strip())
            if not src or src.lower().startswith("data:"):
                continue
            classes = " ".join(img.get("class") or []).lower()
            if "ltx_math" in classes or "icon" in classes:
                continue

            # Skip explicitly tiny inline equation/icon images
            for dim_attr in ("width", "height"):
                raw_dim = str(img.get(dim_attr) or "").strip()
                if raw_dim.isdigit() and int(raw_dim) < 120:
                    src = ""
                    break
            if not src:
                continue

            resolved = urljoin(base_url, src)
            path_lower = (urlparse(resolved).path or "").lower()
            if not path_lower.endswith((".png", ".jpg", ".jpeg", ".webp")):
                continue
            if is_valid_image_url(resolved):
                return resolved

    except Exception as exc:
        logger.debug("Tier-2B ArXiv figure fetch skipped for %s: %s", html_url, exc)

    return None


def extract_best_image_for_url(
    url: str,
    user_agent: str,
    timeout_seconds: float = 6.0,
) -> Optional[Tuple[str, str]]:
    """
    Extracts the best verified external HTTPS image for a single URL:
      - `arxiv.org` -> official HTML paper figure (`ArXiv Paper Figure`)
      - other public non-discussion pages -> `<head>` og:image / twitter:image / JSON-LD
    Returns `(image_url, image_credit)` or `None`.
    """
    if not url:
        return None
    if _is_arxiv_url(url):
        fig_url = fetch_arxiv_figure_image_url(
            url, user_agent=user_agent, timeout_seconds=max(timeout_seconds, 8.0)
        )
        return (fig_url, "ArXiv Paper Figure") if fig_url else None

    if _is_host_in(url, _DISCUSSION_ONLY_HOSTS):
        return None

    og_url = fetch_og_image_url(url, user_agent=user_agent, timeout_seconds=timeout_seconds)
    if og_url:
        host = (urlparse(url).hostname or "").replace("www.", "")
        return (og_url, host or "Source Image")
    return None


def _pick_target_url_for_image(item: RawScrapedItem) -> Optional[str]:
    """
    Chooses the best URL to inspect for Tier-2 image extraction.
    For community discussion threads (HN / Lobste.rs), falls back to the first
    external original article in `extra_source_urls`.
    """
    if not _is_host_in(item.url, _DISCUSSION_ONLY_HOSTS):
        return item.url
    for extra in getattr(item, "extra_source_urls", None) or []:
        if extra.url and not _is_host_in(extra.url, _DISCUSSION_ONLY_HOSTS):
            return extra.url
    return None


def enrich_missing_images_with_og(
    items: List[RawScrapedItem],
    user_agent: str,
    timeout_seconds: float = 6.0,
    max_fetches: int = 45,
) -> List[RawScrapedItem]:
    """
    Runs Tier-2A (`og:image` / `twitter:image` / JSON-LD, including HN `extra_source_urls`)
    and Tier-2B (ArXiv official HTML Figure 1) extraction in parallel for items lacking
    a Tier-1 RSS image. Non-ArXiv official/press/external articles are prioritized first.
    """
    target_pairs: List[Tuple[RawScrapedItem, str, bool]] = []
    for item in items:
        if item.image_url is not None:
            continue
        target_url = _pick_target_url_for_image(item)
        if not target_url:
            continue
        target_pairs.append((item, target_url, _is_arxiv_url(target_url)))

    # Prioritize: (1) non-ArXiv official, (2) non-ArXiv press/external, (3) ArXiv figures
    target_pairs.sort(
        key=lambda pair: (pair[2], not pair[0].is_official_source, pair[0].published_at_utc)
    )
    target_pairs = target_pairs[:max_fetches]

    if not target_pairs:
        return items

    logger.info(
        "Running Tier-2 image extraction for %d items (non_arxiv=%d, arxiv=%d)...",
        len(target_pairs),
        sum(1 for _, _, is_ax in target_pairs if not is_ax),
        sum(1 for _, _, is_ax in target_pairs if is_ax),
    )
    id_to_image: Dict[str, Tuple[str, str]] = {}

    def _fetch_one(item: RawScrapedItem, target_url: str, is_ax: bool) -> Optional[Tuple[str, str]]:
        if is_ax:
            fig = fetch_arxiv_figure_image_url(
                target_url, user_agent=user_agent, timeout_seconds=max(timeout_seconds, 8.0)
            )
            return (fig, "ArXiv Paper Figure") if fig else None
        og = fetch_og_image_url(target_url, user_agent=user_agent, timeout_seconds=timeout_seconds)
        if og:
            credit = item.source_name
            if _is_host_in(item.url, _DISCUSSION_ONLY_HOSTS):
                ext_host = (urlparse(target_url).hostname or "").replace("www.", "")
                credit = ext_host or item.source_name
            return (og, credit)
        return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        future_map = {
            pool.submit(_fetch_one, item, target_url, is_ax): item
            for item, target_url, is_ax in target_pairs
        }
        for future in as_completed(future_map):
            item = future_map[future]
            try:
                res = future.result()
                if res:
                    id_to_image[item.raw_id] = res
            except Exception:
                continue

    enriched_count = 0
    updated_items: List[RawScrapedItem] = []
    for item in items:
        if item.raw_id in id_to_image:
            img_url, img_credit = id_to_image[item.raw_id]
            updated_items.append(
                item.model_copy(
                    update={
                        "image_url": img_url,
                        "image_credit": img_credit,
                    }
                )
            )
            enriched_count += 1
        else:
            updated_items.append(item)

    logger.info(
        "Tier-2 image extraction enriched %d / %d targeted items.",
        enriched_count,
        len(target_pairs),
    )
    return updated_items
