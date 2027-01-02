"""
Shared HTTP, SSRF, URL Scheme, and Official-Domain Security Guards for Ainews Ingestion.
"""

from __future__ import annotations

import ipaddress
import logging
import re
import socket
from typing import Dict, Optional, Sequence, Tuple
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from pipeline.sources import OFFICIAL_DOMAIN_SUFFIXES

logger = logging.getLogger(__name__)

ALLOWED_HTTP_PORTS = {None, 80, 443}


def _is_global_ip(raw_ip: str) -> bool:
    try:
        ip = ipaddress.ip_address(raw_ip)
    except ValueError:
        return False

    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return bool(ip.ipv4_mapped.is_global)
    return bool(ip.is_global)


def validate_public_http_url(
    url: str,
    *,
    require_https: bool = False,
    resolve_dns: bool = True,
) -> bool:
    """
    Validates that a URL is a safe public HTTP(S) target:
      - Restricts scheme (https only when require_https=True, else http/https)
      - Forbids embedded credentials (user:pass@host) and non-standard ports
      - Rejects localhost / internal suffixes and non-global IP literals
      - Optionally resolves DNS and verifies every returned IP is globally routable (anti-SSRF)
    """
    if not url or not isinstance(url, str):
        return False
    cleaned = url.strip()
    if any(ch in cleaned for ch in ("\r", "\n", "\x00")):
        return False

    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False

    allowed_schemes = ("https",) if require_https else ("http", "https")
    if parsed.scheme.lower() not in allowed_schemes:
        return False
    if parsed.username or parsed.password:
        return False
    if parsed.port not in ALLOWED_HTTP_PORTS:
        return False

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or host in ("localhost", "localhost.localdomain"):
        return False
    if host.endswith((".local", ".internal", ".localhost")):
        return False

    # If host is an IP literal, validate it directly; otherwise proceed as a hostname
    try:
        ipaddress.ip_address(host)
        return _is_global_ip(host)
    except ValueError:
        pass

    if not resolve_dns:
        return "." in host

    try:
        port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        if not infos:
            return False
        for _, _, _, _, sockaddr in infos:
            ip_str = str(sockaddr[0])
            if not _is_global_ip(ip_str):
                logger.warning("Blocked non-public IP %s resolved for URL %s", ip_str, cleaned)
                return False
        return True
    except OSError:
        return False


def is_official_domain(url: str) -> bool:
    """
    Deterministically verifies whether a URL belongs to an official AI lab,
    academic repository, or official GitHub org using strict hostname & path matching.
    """
    if not url:
        return False
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return False

    if parsed.scheme.lower() not in ("http", "https"):
        return False

    host = (parsed.hostname or "").lower().rstrip(".")
    path = (parsed.path or "").lower()
    if not host:
        return False

    for entry in OFFICIAL_DOMAIN_SUFFIXES:
        entry_lower = entry.lower()
        if "/" in entry_lower:
            expected_host, expected_org = entry_lower.split("/", 1)
            expected_prefix = f"/{expected_org}"
            if host == expected_host and (
                path == expected_prefix or path.startswith(expected_prefix + "/")
            ):
                return True
        else:
            if host == entry_lower or host.endswith("." + entry_lower):
                return True
    return False


def matches_allowed_domains(url: str, allowed_domains: Sequence[str]) -> bool:
    """Checks that a URL's parsed hostname matches one of the allowed vendor domains."""
    if not allowed_domains:
        return True
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return False
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        return False
    for dom in allowed_domains:
        d = dom.lower().rstrip(".")
        if host == d or host.endswith("." + d):
            return True
    return False


def safe_stream_get(
    url: str,
    *,
    headers: Dict[str, str],
    timeout_seconds: float = 15.0,
    max_bytes: int = 5_000_000,
    max_redirects: int = 3,
    stop_marker: Optional[bytes] = None,
    allowed_content_types: Optional[Tuple[str, ...]] = None,
    params: Optional[Dict[str, object]] = None,
    allow_partial_stream: bool = False,
    max_header_bytes: int = 25_000_000,
) -> Optional[Tuple[str, bytes]]:
    """
    Performs an SSRF-hardened, byte-capped HTTP GET with manual redirect validation.
    Every initial URL and every 30x Location redirect is re-validated against public IPs.
    When `allow_partial_stream=True` or `stop_marker` is set, responses whose
    `Content-Length` exceeds `max_bytes` (up to `max_header_bytes`) are still streamed
    up to `max_bytes` instead of being rejected before reading `<head>`.
    Returns (final_url, content_bytes) or None if rejected/non-2xx/disallowed content type.
    """
    current_url = url.strip()
    current_params = params
    partial_allowed = allow_partial_stream or (stop_marker is not None)
    marker_lower = stop_marker.lower() if stop_marker else None

    with httpx.Client(follow_redirects=False, timeout=timeout_seconds, headers=headers) as client:
        for _ in range(max_redirects + 1):
            if not validate_public_http_url(current_url, resolve_dns=True):
                logger.warning("SSRF guard blocked unsafe request target: %s", current_url)
                return None

            with client.stream("GET", current_url, params=current_params) as resp:
                # Clear query params after the initial request if redirecting
                current_params = None

                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location")
                    if not location:
                        return None
                    current_url = urljoin(current_url, location.strip())
                    continue

                if resp.status_code >= 400:
                    return None

                if allowed_content_types is not None:
                    ctype = (resp.headers.get("content-type") or "").lower()
                    if not any(allowed in ctype for allowed in allowed_content_types):
                        return None

                content_length = resp.headers.get("content-length")
                if content_length and content_length.isdigit():
                    cl_val = int(content_length)
                    header_cap = max(max_bytes, max_header_bytes) if partial_allowed else max_bytes
                    if cl_val > header_cap:
                        logger.warning(
                            "Response Content-Length (%s bytes) exceeds cap (%d) for %s",
                            content_length,
                            header_cap,
                            current_url,
                        )
                        return None

                chunks = []
                total_read = 0
                prev_tail = b""
                for chunk in resp.iter_bytes(chunk_size=8192):
                    if marker_lower:
                        window = (prev_tail + chunk).lower()
                        marker_pos = window.find(marker_lower)
                        if marker_pos != -1:
                            keep_in_chunk = max(0, marker_pos + len(marker_lower) - len(prev_tail))
                            chunks.append(chunk[:keep_in_chunk])
                            break
                        prev_tail = chunk[-len(marker_lower):]
                    chunks.append(chunk)
                    total_read += len(chunk)
                    if total_read >= max_bytes:
                        break

                return current_url, b"".join(chunks)[:max_bytes]

    logger.warning("Exceeded max redirects (%d) for URL: %s", max_redirects, url)
    return None


def fetch_readable_article_text(
    url: str,
    *,
    user_agent: str,
    timeout_seconds: float = 10.0,
    max_bytes: int = 1_500_000,
    max_chars: int = 3500,
) -> Optional[str]:
    """
    SSRF-hardened HTML body extractor for thin-source official blogs, press articles,
    and external links referenced by Hacker News / campaigns.
    Extracts readable text from <article>/<main> paragraphs (skipping nav/footer/script).
    """
    if not validate_public_http_url(url, resolve_dns=False):
        return None
    headers = {
        "User-Agent": user_agent,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,th;q=0.8",
    }
    try:
        fetched = safe_stream_get(
            url,
            headers=headers,
            timeout_seconds=timeout_seconds,
            max_bytes=max_bytes,
            max_redirects=3,
            allowed_content_types=("text/html", "application/xhtml+xml"),
        )
        if not fetched:
            return None
        _, html_bytes = fetched
        soup = BeautifulSoup(html_bytes, "html.parser")
        for tag in soup(["script", "style", "noscript", "nav", "footer", "aside", "header", "svg", "form"]):
            tag.decompose()

        container = soup.find("article") or soup.find("main") or soup.body or soup
        blocks: list[str] = []
        seen_blocks: set[str] = set()
        for el in container.find_all(["h1", "h2", "h3", "p", "li"]):
            txt = re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip()
            if len(txt) < 30 or txt in seen_blocks:
                continue
            seen_blocks.add(txt)
            blocks.append(txt)
            if sum(len(b) for b in blocks) >= max_chars + 400:
                break

        if not blocks:
            return None
        joined = " ".join(blocks)
        joined = re.sub(r"\s+", " ", joined).strip()
        if len(joined) > max_chars:
            joined = joined[:max_chars].rsplit(" ", 1)[0] + "..."
        return joined
    except Exception as exc:
        logger.debug("Thin-source article fetch failed for %s: %s", url, exc)
        return None
