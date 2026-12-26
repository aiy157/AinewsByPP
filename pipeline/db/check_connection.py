"""
Quick zero-cost diagnostic script to verify:
  1. Supabase connectivity & table existence (news_items, pipeline_runs)
  2. Active AI Provider authentication & model ID verification via zero-token GET /models
Never prints or exposes any secret keys.
"""

from __future__ import annotations

import sys

import anthropic

from pipeline.ai_processor.openai_compat_client import (
    OpenAICompatRunner,
    resolve_model_id,
)
from pipeline.config import load_config
from pipeline.db.supabase_client import AinewsSupabaseClient


def main() -> int:
    cfg = load_config()
    exit_code = 0

    print("=== 1. Supabase Connection Check ===")
    try:
        db = AinewsSupabaseClient(cfg.supabase_url, cfg.supabase_service_role_key)
        for table in ("news_items", "pipeline_runs"):
            resp = db.client.table(table).select("id", count="exact").limit(1).execute()
            print(f"[OK] Table 'public.{table}' is reachable (rows={resp.count}).")
    except Exception as exc:
        print(f"[ERROR] Supabase check failed: {type(exc).__name__}: {exc}")
        exit_code = 1

    print(f"=== 2. AI Provider Auth Check (provider={cfg.ai_provider}, Zero-Token) ===")
    if cfg.ai_provider == "openai_compat":
        print(f"Base URL: {cfg.openai_compat_base_url}")
        if not cfg.openai_compat_api_key:
            print("[WARN] ADAPTION_API_KEY / OPENAI_COMPAT_API_KEY is empty.")
            exit_code = 1
        else:
            try:
                runner = OpenAICompatRunner(
                    api_key=cfg.openai_compat_api_key,
                    base_url=cfg.openai_compat_base_url,
                )
                model_ids = runner.list_models()
                print(f"[OK] OpenAI-compatible API authenticated! Found {len(model_ids)} models: {model_ids}")
                for label, target in (
                    ("STAGE1_MODEL", cfg.stage1_model),
                    ("STAGE2_MODEL", cfg.stage2_model),
                ):
                    try:
                        resolved = resolve_model_id(target, model_ids)
                        print(f"[OK] {label}='{target}' -> resolved to '{resolved}'")
                    except ValueError as model_exc:
                        print(f"[ERROR] {label} resolution failed: {model_exc}")
                        exit_code = 1
            except Exception as exc:
                print(f"[ERROR] OpenAI-compatible auth check failed: {type(exc).__name__}: {exc}")
                exit_code = 1
    else:
        if not cfg.anthropic_api_key:
            print("[WARN] ANTHROPIC_API_KEY is empty.")
            exit_code = 1
        else:
            try:
                client = anthropic.Anthropic(api_key=cfg.anthropic_api_key)
                models = client.models.list(limit=5)
                model_ids = [m.id for m in (models.data or [])]
                print(f"[OK] Anthropic API key authenticated! Sample available models: {model_ids}")
            except Exception as exc:
                print(f"[ERROR] Anthropic API auth check failed: {type(exc).__name__}: {exc}")
                exit_code = 1

    return exit_code


if __name__ == "__main__":
    sys.exit(main())
