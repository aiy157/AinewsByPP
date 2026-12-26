"""
OpenAI-Compatible Chat Completions Runner (Adaption Labs / vLLM / SGLang / OpenAI gateways).
Implements the exact same `execute_batch_with_fallback(...) -> BatchExecutionResult` contract
as `AnthropicBatchRunner` so Stage 1 & Stage 2 keep 100% of their deterministic Gate 1/Gate 2
audits, provenance whitelists, and 30-day rumor graduation logic untouched.

Key reliability features:
  - Auto-validates & canonically resolves model IDs once via `GET /models` (handles case/slug
    variations and fails fast with a list of live model IDs if misconfigured).
  - Translates Anthropic-style `params` (system block list, messages, max_tokens) to strict
    OpenAI `/chat/completions` payloads while stripping Anthropic-only keys (`thinking`,
    `output_config`, `cache_control`).
  - SSE streaming (`stream=True`) by default to prevent reverse-proxy 524/idle read timeouts
    during long 397B Thai generations, with automatic fallback if a gateway rejects
    `stream_options` or returns non-streaming JSON.
  - Deterministically strips `<think>...</think>` / `<thought>...</thought>` reasoning blocks
    before passing output to `extract_json_payload()`.
  - Exponential backoff retry for transient 429/5xx/network errors; zero hidden LLM repair loops.
"""

from __future__ import annotations

import json
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx

from pipeline.ai_processor.batch_client import BatchExecutionResult
from pipeline.config import DEFAULT_OPENAI_COMPAT_BASE_URL, estimate_tokens

logger = logging.getLogger(__name__)

_THINK_BLOCK_RE = re.compile(
    r"<(?:think|thinking|thought)>.*?</(?:think|thinking|thought)>",
    re.DOTALL | re.IGNORECASE,
)
_UNCLOSED_THINK_OPEN_RE = re.compile(
    r"^\s*<(?:think|thinking|thought)>",
    re.IGNORECASE,
)
_MAX_TOKENS_HINT_RE = re.compile(
    r"(?:<=|at most|maximum(?:\s+allowed)?(?:\s+is)?|limit(?:\s+of|\s+is)?|exceeds?(?:\s+the)?(?:\s+limit)?(?:\s+of)?)\s*(\d{3,6})",
    re.IGNORECASE,
)
_RETRYABLE_STATUS_CODES = frozenset({408, 429, 500, 502, 503, 504, 520, 522, 524})


def normalize_model_key(model_id: str) -> str:
    """Canonical lowercase alphanumeric key for fuzzy-free slug/display-name matching."""
    return re.sub(r"[^a-z0-9]+", "", (model_id or "").lower())


def resolve_model_id(requested_model: str, available_models: List[str]) -> str:
    """
    Deterministically resolves `requested_model` against the live `/models` catalog.
    Resolution precedence (stops at first unique match; never guesses ambiguously):
      1. Exact string match
      2. Case-insensitive exact match
      3. Unique case-insensitive suffix match after `/` (e.g. org/model-id)
      4. Unique canonical alphanumeric match against full ID or `/` suffix
    """
    cleaned = (requested_model or "").strip()
    if not available_models or not cleaned:
        return cleaned

    if cleaned in available_models:
        return cleaned

    lower_target = cleaned.lower()
    lower_matches = [m for m in available_models if m.lower() == lower_target]
    if len(lower_matches) == 1:
        return lower_matches[0]

    suffix_target = lower_target.rsplit("/", 1)[-1]
    suffix_matches = [
        m for m in available_models if m.lower().rsplit("/", 1)[-1] == suffix_target
    ]
    if len(suffix_matches) == 1:
        return suffix_matches[0]

    canon_target = normalize_model_key(cleaned)
    canon_suffix_target = normalize_model_key(suffix_target)
    canon_matches = [
        m
        for m in available_models
        if normalize_model_key(m) == canon_target
        or normalize_model_key(m.rsplit("/", 1)[-1]) == canon_suffix_target
    ]
    if len(canon_matches) == 1:
        return canon_matches[0]

    preview = ", ".join(available_models[:25])
    if len(available_models) > 25:
        preview += f", ... (+{len(available_models) - 25} more)"
    raise ValueError(
        f"Requested model '{cleaned}' was not found in GET /models. "
        f"Available model IDs: [{preview}]"
    )


def strip_thinking_tags(text: str) -> str:
    """
    Removes inline `<think>...</think>` / `<thinking>...</thinking>` / `<thought>...</thought>`
    blocks emitted by reasoning models before deterministic JSON extraction.
    """
    if not text:
        return ""
    cleaned = _THINK_BLOCK_RE.sub("", text).strip()
    if _UNCLOSED_THINK_OPEN_RE.match(cleaned):
        logger.warning(
            "[OpenAICompat] Detected unclosed <think> block in model output "
            "(reasoning likely hit max_tokens before emitting final JSON)."
        )
    return cleaned


def _flatten_content(content: Any) -> str:
    """Normalizes string or content-block list into plain text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: List[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict):
                block_type = block.get("type")
                if block_type in (None, "text", "output_text", "input_text"):
                    text_val = block.get("text")
                    if text_val:
                        parts.append(str(text_val))
        return "\n".join(parts)
    return str(content)


def anthropic_params_to_openai_payload(
    params: Dict[str, Any],
    *,
    resolved_model: str,
    max_tokens_cap: int = 32768,
    stream: bool = True,
    include_stream_usage: bool = True,
    json_mode: bool = False,
    temperature: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Converts Stage 1 / Stage 2 Anthropic-shaped `params` into a clean standard
    OpenAI `/chat/completions` JSON request body.
    """
    messages: List[Dict[str, str]] = []

    system_raw = params.get("system")
    system_text = _flatten_content(system_raw).strip()
    if system_text:
        messages.append({"role": "system", "content": system_text})

    for msg in params.get("messages") or []:
        role = str(msg.get("role") or "user")
        content_text = _flatten_content(msg.get("content"))
        messages.append({"role": role, "content": content_text})

    requested_max_tokens = int(params.get("max_tokens") or max_tokens_cap)
    effective_max_tokens = max(1024, min(requested_max_tokens, max_tokens_cap))

    payload: Dict[str, Any] = {
        "model": resolved_model,
        "messages": messages,
        "max_tokens": effective_max_tokens,
    }
    if temperature is not None:
        payload["temperature"] = temperature
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    if stream:
        payload["stream"] = True
        if include_stream_usage:
            payload["stream_options"] = {"include_usage": True}

    return payload


def _extract_max_tokens_limit_from_error(
    error_body: str,
    current_max_tokens: int,
) -> Optional[int]:
    """
    If an OpenAI-compatible gateway returns HTTP 400 because `max_tokens` exceeds the
    model's completion ceiling, extracts a safe lower bound to retry once cleanly.
    """
    lower = (error_body or "").lower()
    if "max_tokens" not in lower and "max_completion_tokens" not in lower:
        return None

    for match in _MAX_TOKENS_HINT_RE.finditer(error_body):
        candidate = int(match.group(1))
        if 2048 <= candidate < current_max_tokens:
            return candidate

    if current_max_tokens > 16384:
        return 16384
    if current_max_tokens > 8192:
        return 8192
    return None


def _parse_non_stream_response(data: Dict[str, Any]) -> Tuple[str, int, int, Optional[str]]:
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("OpenAI-compatible response contained zero choices.")
    first = choices[0] or {}
    message = first.get("message") or {}
    raw_content = _flatten_content(message.get("content"))
    finish_reason = first.get("finish_reason")

    usage = data.get("usage") or {}
    prompt_tokens = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    return raw_content, prompt_tokens, completion_tokens, finish_reason


def _validate_base_url(base_url: str) -> str:
    cleaned = (base_url or "").strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme == "https" and parsed.netloc:
        return cleaned
    if parsed.scheme == "http" and (parsed.hostname in ("localhost", "127.0.0.1")):
        return cleaned
    raise ValueError(
        f"Invalid OPENAI_COMPAT_BASE_URL='{base_url}'. Must be an https:// URL (or http://localhost)."
    )


class OpenAICompatRunner:
    """
    OpenAI-compatible HTTP runner powered by `httpx` (zero extra SDK dependencies).
    Works out of the box with Adaption Labs (`https://api.prod.adaptionlabs.ai/api/v1`)
    and any standard OpenAI `/v1/chat/completions` provider.
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_OPENAI_COMPAT_BASE_URL,
        *,
        max_tokens_cap: int = 32768,
        request_timeout_seconds: int = 600,
        stream: bool = True,
        json_mode: bool = False,
        temperature: Optional[float] = None,
        max_concurrency: int = 1,
        max_retries: int = 4,
    ) -> None:
        if not api_key:
            raise ValueError(
                "ADAPTION_API_KEY (or OPENAI_COMPAT_API_KEY) is missing. "
                "Set it in .env or GitHub Secrets."
            )
        self.api_key = api_key.strip()
        self.base_url = _validate_base_url(base_url)
        self.max_tokens_cap = max(2048, int(max_tokens_cap))
        self.request_timeout_seconds = max(30, int(request_timeout_seconds))
        self.stream = bool(stream)
        self.json_mode = bool(json_mode)
        self.temperature = temperature
        self.max_concurrency = max(1, min(4, int(max_concurrency)))
        self.max_retries = max(0, int(max_retries))

        self._available_models: Optional[List[str]] = None
        self._resolved_model_cache: Dict[str, str] = {}

    def _headers(self) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }

    def list_models(self, timeout_seconds: float = 20.0) -> List[str]:
        """Queries `GET {base_url}/models` and returns available model IDs."""
        url = f"{self.base_url}/models"
        with httpx.Client(timeout=httpx.Timeout(connect=15.0, read=timeout_seconds, write=15.0, pool=15.0)) as client:
            resp = client.get(url, headers={"Authorization": f"Bearer {self.api_key}"})

        if resp.status_code in (401, 403):
            raise RuntimeError(
                f"Authentication failed on GET {url} (HTTP {resp.status_code}). "
                "Check ADAPTION_API_KEY / OPENAI_COMPAT_API_KEY."
            )
        resp.raise_for_status()

        body = resp.json()
        entries: Any = []
        if isinstance(body, dict):
            entries = body.get("data") or body.get("models") or []
        elif isinstance(body, list):
            entries = body

        model_ids: List[str] = []
        for entry in entries:
            if isinstance(entry, str) and entry.strip():
                model_ids.append(entry.strip())
            elif isinstance(entry, dict):
                mid = str(entry.get("id") or entry.get("model") or "").strip()
                if mid:
                    model_ids.append(mid)
        return model_ids

    def _ensure_model_resolved(self, requested_model: str) -> str:
        if requested_model in self._resolved_model_cache:
            return self._resolved_model_cache[requested_model]

        if self._available_models is None:
            try:
                self._available_models = self.list_models()
                logger.info(
                    "[OpenAICompat] Loaded %d model(s) from %s/models",
                    len(self._available_models),
                    self.base_url,
                )
            except RuntimeError:
                raise
            except Exception as exc:
                logger.warning(
                    "[OpenAICompat] GET /models unavailable (%s); using requested model ID '%s' verbatim.",
                    exc,
                    requested_model,
                )
                self._available_models = []

        resolved = resolve_model_id(requested_model, self._available_models)
        if resolved != requested_model:
            logger.info(
                "[OpenAICompat] Resolved model '%s' -> '%s' via GET /models",
                requested_model,
                resolved,
            )
        self._resolved_model_cache[requested_model] = resolved
        return resolved

    def execute_batch_with_fallback(
        self,
        requests: List[Dict[str, Any]],
        timeout_seconds: int,
        poll_interval_seconds: int = 30,
        stage_label: str = "stage",
    ) -> BatchExecutionResult:
        """
        Executes Stage 1 / Stage 2 request list against `POST {base_url}/chat/completions`.
        Matches `AnthropicBatchRunner.execute_batch_with_fallback` signature seamlessly.
        """
        _ = poll_interval_seconds  # unused for synchronous/streaming chat completions
        if not requests:
            return BatchExecutionResult()

        # Fail fast: resolve & validate every distinct requested model ID before sending prompts
        unique_models = {
            str(req["params"].get("model") or "").strip()
            for req in requests
            if req.get("params")
        }
        for model_name in sorted(unique_models):
            if model_name:
                self._ensure_model_resolved(model_name)

        effective_read_timeout = min(self.request_timeout_seconds, max(60, int(timeout_seconds)))
        result = BatchExecutionResult(used_fallback=False, batch_id=None)

        logger.info(
            "[%s] Executing %d request(s) via OpenAI-compatible API (%s, stream=%s, concurrency=%d)...",
            stage_label,
            len(requests),
            self.base_url,
            self.stream,
            min(self.max_concurrency, len(requests)),
        )

        errors: Dict[str, str] = {}

        if self.max_concurrency <= 1 or len(requests) == 1:
            for req in requests:
                cid = req["custom_id"]
                try:
                    text, in_tok, out_tok = self._execute_single_request(
                        custom_id=cid,
                        params=req["params"],
                        read_timeout=effective_read_timeout,
                        stage_label=stage_label,
                    )
                    result.outputs[cid] = text
                    result.input_tokens += in_tok
                    result.output_tokens += out_tok
                except Exception as exc:
                    errors[cid] = f"{type(exc).__name__}: {exc}"
                    logger.error("[%s] Request custom_id=%s failed: %s", stage_label, cid, exc)
                    if len(requests) == 1:
                        raise
        else:
            with ThreadPoolExecutor(max_workers=min(self.max_concurrency, len(requests))) as pool:
                future_map = {
                    pool.submit(
                        self._execute_single_request,
                        custom_id=req["custom_id"],
                        params=req["params"],
                        read_timeout=effective_read_timeout,
                        stage_label=stage_label,
                    ): req["custom_id"]
                    for req in requests
                }
                for fut in as_completed(future_map):
                    cid = future_map[fut]
                    try:
                        text, in_tok, out_tok = fut.result()
                        result.outputs[cid] = text
                        result.input_tokens += in_tok
                        result.output_tokens += out_tok
                    except Exception as exc:
                        errors[cid] = f"{type(exc).__name__}: {exc}"
                        logger.error("[%s] Request custom_id=%s failed: %s", stage_label, cid, exc)

        if not result.outputs:
            raise RuntimeError(
                f"[{stage_label}] All {len(requests)} OpenAI-compatible request(s) failed: {errors}"
            )

        return result

    def _execute_single_request(
        self,
        *,
        custom_id: str,
        params: Dict[str, Any],
        read_timeout: int,
        stage_label: str,
    ) -> Tuple[str, int, int]:
        requested_model = str(params.get("model") or "").strip()
        resolved_model = self._ensure_model_resolved(requested_model)

        use_stream = self.stream
        include_stream_usage = True
        use_json_mode = self.json_mode
        max_tokens_cap = self.max_tokens_cap
        endpoint = f"{self.base_url}/chat/completions"

        timeout_cfg = httpx.Timeout(
            connect=20.0,
            read=float(read_timeout),
            write=60.0,
            pool=20.0,
        )

        last_exc: Optional[Exception] = None
        compat_adjustments = 0

        attempt = 0
        while attempt <= self.max_retries:
            payload = anthropic_params_to_openai_payload(
                params,
                resolved_model=resolved_model,
                max_tokens_cap=max_tokens_cap,
                stream=use_stream,
                include_stream_usage=include_stream_usage,
                json_mode=use_json_mode,
                temperature=self.temperature,
            )

            started = time.monotonic()
            try:
                raw_text, in_tok, out_tok, finish_reason = self._send_http_request(
                    endpoint=endpoint,
                    payload=payload,
                    timeout_cfg=timeout_cfg,
                    use_stream=use_stream,
                )

                elapsed = time.monotonic() - started
                cleaned_text = strip_thinking_tags(raw_text)

                if in_tok == 0:
                    prompt_chars = "".join(m.get("content", "") for m in payload["messages"])
                    in_tok = estimate_tokens(prompt_chars)
                if out_tok == 0 and raw_text:
                    out_tok = estimate_tokens(raw_text)

                if finish_reason == "length":
                    logger.warning(
                        "[%s] custom_id=%s hit finish_reason='length' (out=%d, max_tokens=%d, elapsed=%.1fs).",
                        stage_label,
                        custom_id,
                        out_tok,
                        payload["max_tokens"],
                        elapsed,
                    )
                else:
                    logger.info(
                        "[%s] custom_id=%s succeeded (model=%s, in=%d, out=%d, finish=%s, elapsed=%.1fs).",
                        stage_label,
                        custom_id,
                        resolved_model,
                        in_tok,
                        out_tok,
                        finish_reason or "unknown",
                        elapsed,
                    )

                if not cleaned_text:
                    raise RuntimeError(
                        f"Model '{resolved_model}' returned empty content (finish_reason={finish_reason})."
                    )
                return cleaned_text, in_tok, out_tok

            except httpx.HTTPStatusError as http_exc:
                status = http_exc.response.status_code
                body_snippet = (http_exc.response.text or "")[:400].replace("\n", " ")

                # Deterministic parameter-compatibility retries for HTTP 400/422 (at most 3 adjustments)
                if status in (400, 422) and compat_adjustments < 3:
                    lower_body = body_snippet.lower()
                    if use_stream and include_stream_usage and "stream_options" in lower_body:
                        logger.warning(
                            "[%s] Gateway rejected stream_options; retrying without stream_options.",
                            stage_label,
                        )
                        include_stream_usage = False
                        compat_adjustments += 1
                        continue
                    if use_stream and not include_stream_usage and "stream" in lower_body:
                        logger.warning(
                            "[%s] Gateway rejected streaming; retrying with stream=False.",
                            stage_label,
                        )
                        use_stream = False
                        compat_adjustments += 1
                        continue
                    if use_json_mode and "response_format" in lower_body:
                        logger.warning(
                            "[%s] Gateway rejected response_format; retrying without json_mode.",
                            stage_label,
                        )
                        use_json_mode = False
                        compat_adjustments += 1
                        continue
                    clamped = _extract_max_tokens_limit_from_error(
                        body_snippet, payload["max_tokens"]
                    )
                    if clamped is not None and clamped < max_tokens_cap:
                        logger.warning(
                            "[%s] Gateway capped max_tokens (%d -> %d); retrying with lower ceiling.",
                            stage_label,
                            payload["max_tokens"],
                            clamped,
                        )
                        max_tokens_cap = clamped
                        compat_adjustments += 1
                        continue

                if status not in _RETRYABLE_STATUS_CODES or attempt >= self.max_retries:
                    raise RuntimeError(
                        f"HTTP {status} from {endpoint} (model={resolved_model}): {body_snippet}"
                    ) from http_exc

                retry_after_raw = http_exc.response.headers.get("Retry-After", "")
                try:
                    wait_seconds = min(90.0, max(2.0, float(retry_after_raw)))
                except ValueError:
                    wait_seconds = min(60.0, 5.0 * (2**attempt))

                logger.warning(
                    "[%s] custom_id=%s received HTTP %d (attempt %d/%d). Retrying in %.1fs...",
                    stage_label,
                    custom_id,
                    status,
                    attempt + 1,
                    self.max_retries + 1,
                    wait_seconds,
                )
                last_exc = http_exc
                attempt += 1
                time.sleep(wait_seconds)

            except (httpx.TimeoutException, httpx.TransportError) as net_exc:
                if attempt >= self.max_retries:
                    raise RuntimeError(
                        f"Network/timeout error calling {endpoint} (model={resolved_model}): {net_exc}"
                    ) from net_exc
                wait_seconds = min(60.0, 5.0 * (2**attempt))
                logger.warning(
                    "[%s] custom_id=%s transport error (%s, attempt %d/%d). Retrying in %.1fs...",
                    stage_label,
                    custom_id,
                    type(net_exc).__name__,
                    attempt + 1,
                    self.max_retries + 1,
                    wait_seconds,
                )
                last_exc = net_exc
                attempt += 1
                time.sleep(wait_seconds)

        raise RuntimeError(f"Exhausted retries for custom_id={custom_id}: {last_exc}")

    def _send_http_request(
        self,
        *,
        endpoint: str,
        payload: Dict[str, Any],
        timeout_cfg: httpx.Timeout,
        use_stream: bool,
    ) -> Tuple[str, int, int, Optional[str]]:
        with httpx.Client(timeout=timeout_cfg) as client:
            if not use_stream:
                resp = client.post(endpoint, headers=self._headers(), json=payload)
                resp.raise_for_status()
                return _parse_non_stream_response(resp.json())

            with client.stream("POST", endpoint, headers=self._headers(), json=payload) as resp:
                if resp.status_code >= 400:
                    resp.read()
                    resp.raise_for_status()

                content_type = (resp.headers.get("content-type") or "").lower()
                if "application/json" in content_type and "text/event-stream" not in content_type:
                    resp.read()
                    return _parse_non_stream_response(resp.json())

                chunks: List[str] = []
                prompt_tokens = 0
                completion_tokens = 0
                finish_reason: Optional[str] = None

                for raw_line in resp.iter_lines():
                    if not raw_line:
                        continue
                    line = raw_line.strip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if not data_str or data_str == "[DONE]":
                        if data_str == "[DONE]":
                            break
                        continue
                    try:
                        event = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue

                    usage = event.get("usage")
                    if isinstance(usage, dict):
                        prompt_tokens = int(
                            usage.get("prompt_tokens") or usage.get("input_tokens") or prompt_tokens
                        )
                        completion_tokens = int(
                            usage.get("completion_tokens")
                            or usage.get("output_tokens")
                            or completion_tokens
                        )

                    choices = event.get("choices") or []
                    if not choices:
                        continue
                    choice0 = choices[0] or {}
                    if choice0.get("finish_reason"):
                        finish_reason = str(choice0["finish_reason"])
                    delta = choice0.get("delta") or {}
                    delta_content = _flatten_content(delta.get("content"))
                    if delta_content:
                        chunks.append(delta_content)

                return "".join(chunks), prompt_tokens, completion_tokens, finish_reason
