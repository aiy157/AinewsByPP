-- ==============================================================================
-- AINEWS — Token Quota Resets & AI Campaigns Schema (public.token_campaigns)
-- Run once in Supabase Dashboard -> SQL Editor -> New query
-- Idempotent & hardened to match supabase/security_hardening.sql
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.token_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Stable kebab-case identifier used for idempotent upsert
    campaign_slug TEXT NOT NULL UNIQUE,

    -- 'token_reset' (รีเซ็ต Token/โควตา) | 'campaign' (แคมเปญ/โปรฯ/เครดิตฟรี) | 'both'
    event_type TEXT NOT NULL CHECK (event_type IN ('token_reset', 'campaign', 'both')),

    -- AI Lab / Tool Provider (e.g. 'Anthropic', 'OpenAI', 'Google', 'Cursor', 'xAI', 'DeepSeek', 'GitHub Copilot', 'Other')
    provider TEXT NOT NULL CHECK (char_length(trim(provider)) > 0),

    -- Affected plans/tiers in concise Thai (e.g. 'Pro / Max / Team / Enterprise')
    affected_plans TEXT NOT NULL DEFAULT 'ผู้ใช้ทั่วไป',

    -- Thai headline, executive summary, benefit badge, and optional conditions/catch
    title_th TEXT NOT NULL CHECK (char_length(trim(title_th)) > 0),
    summary_th TEXT NOT NULL CHECK (char_length(trim(summary_th)) > 0),
    benefit_highlight TEXT NOT NULL CHECK (char_length(trim(benefit_highlight)) > 0),
    conditions_th TEXT,

    -- Human-readable Thailand time summary (Asia/Bangkok, ICT UTC+7, Common Era)
    thai_time_summary TEXT NOT NULL CHECK (char_length(trim(thai_time_summary)) > 0),

    -- Optional exact ISO-8601 timestamps for live countdowns & status calculation
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    reset_at TIMESTAMPTZ,

    is_official BOOLEAN NOT NULL DEFAULT FALSE,
    source_urls JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_urls) = 'array'),

    published_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast filtering & sorting
CREATE INDEX IF NOT EXISTS idx_token_campaigns_published_at
    ON public.token_campaigns (published_at DESC);

CREATE INDEX IF NOT EXISTS idx_token_campaigns_event_type
    ON public.token_campaigns (event_type);

CREATE INDEX IF NOT EXISTS idx_token_campaigns_provider
    ON public.token_campaigns (provider);

CREATE INDEX IF NOT EXISTS idx_token_campaigns_ends_at
    ON public.token_campaigns (ends_at DESC);

-- Reuse existing public.set_updated_at() trigger helper (create safely if absent)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_token_campaigns_updated_at ON public.token_campaigns;
CREATE TRIGGER trg_token_campaigns_updated_at
    BEFORE UPDATE ON public.token_campaigns
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- Row Level Security: Public Read-Only; Backend service_role only for writes
ALTER TABLE public.token_campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public read access on token_campaigns" ON public.token_campaigns;
CREATE POLICY "Allow public read access on token_campaigns"
    ON public.token_campaigns
    FOR SELECT
    TO anon, authenticated
    USING (true);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON public.token_campaigns
    FROM anon, authenticated;
