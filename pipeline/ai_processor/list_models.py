"""
Zero-cost CLI utility to inspect live model IDs from the configured AI provider
(Adaption Labs / OpenAI-compatible `/models` or Anthropic `models.list`) and
verify exact resolution of STAGE1_MODEL and STAGE2_MODEL before running the pipeline.

Usage:
  python -m pipeline.ai_processor.list_models
  python -m pipeline.ai_processor.list_models --provider openai_compat
  python -m pipeline.ai_processor.list_models --provider anthropic
"""

from __future__ import annotations

import argparse
import sys

import anthropic

from pipeline.ai_processor.openai_compat_client import (
    OpenAICompatRunner,
    resolve_model_id,
)
from pipeline.config import load_config


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="List live available model IDs from the configured AI provider."
    )
    parser.add_argument(
        "--provider",
        choices=["auto", "openai_compat", "anthropic"],
        default="auto",
        help="Optional AI provider override (default: from AI_PROVIDER / .env).",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    cfg = load_config(override_provider=args.provider)

    print(f"Active AI Provider : {cfg.ai_provider}")
    print(f"Configured Stage 1 : {cfg.stage1_model}")
    print(f"Configured Stage 2 : {cfg.stage2_model}")

    if cfg.ai_provider == "openai_compat":
        print(f"Base URL           : {cfg.openai_compat_base_url}")
        if not cfg.openai_compat_api_key:
            print(
                "[ERROR] Missing ADAPTION_API_KEY (or OPENAI_COMPAT_API_KEY) in .env.",
                file=sys.stderr,
            )
            return 1
        try:
            runner = OpenAICompatRunner(
                api_key=cfg.openai_compat_api_key,
                base_url=cfg.openai_compat_base_url,
            )
            models = runner.list_models()
        except Exception as exc:
            print(f"[ERROR] Failed fetching GET /models: {type(exc).__name__}: {exc}", file=sys.stderr)
            return 1

        print(f"\nAvailable Model IDs ({len(models)}):")
        for idx, mid in enumerate(models, start=1):
            print(f"  {idx:2d}. {mid}")

        exit_code = 0
        print("\nModel Resolution Check:")
        for label, target in (("STAGE1_MODEL", cfg.stage1_model), ("STAGE2_MODEL", cfg.stage2_model)):
            try:
                resolved = resolve_model_id(target, models)
                status = "EXACT MATCH" if resolved == target else f"RESOLVED -> {resolved}"
                print(f"  [OK] {label}: '{target}' ({status})")
            except ValueError as exc:
                print(f"  [ERROR] {label}: {exc}", file=sys.stderr)
                exit_code = 1
        return exit_code

    # Anthropic provider
    if not cfg.anthropic_api_key:
        print("[ERROR] Missing ANTHROPIC_API_KEY in .env.", file=sys.stderr)
        return 1
    try:
        client = anthropic.Anthropic(api_key=cfg.anthropic_api_key)
        resp = client.models.list(limit=30)
        models = [m.id for m in (resp.data or [])]
        print(f"\nAvailable Anthropic Model IDs ({len(models)}):")
        for idx, mid in enumerate(models, start=1):
            print(f"  {idx:2d}. {mid}")
        return 0
    except Exception as exc:
        print(f"[ERROR] Failed listing Anthropic models: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
