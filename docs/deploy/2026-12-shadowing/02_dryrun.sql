begin;
-- =============================================================================
-- Migration: 0029_shadowing
-- Purpose  : "Shadowing — 원어민 듣기": the learner opens a REAL native video /
--            audio file and repeats it sentence by sentence or chunk by chunk.
--
--  * The media file itself is NOT stored on the server. It plays from the
--    browser (temporary) or from this device's IndexedDB (saved on device).
--    Only its description (name, size, duration, fingerprint) is stored here,
--    so another device can ask for the same file again.
--  * shadowing_materials : one study material per file
--  * shadowing_segments  : sentences and chunks (parent_id = sentence), each
--                          with real start/end times (or null = not set yet),
--                          the text as first written (STT / subtitle / paste,
--                          never overwritten) and the learner's edited text
--  * shadowing_loops     : saved A-B loops
--  * own daily cap for speech-to-text seconds and for text AI calls
--    (translation / chunking / analysis); cost goes to the shared budget.
--
-- Additive only: three new tables, two columns per usage table with defaults,
-- one function, and the ai_usage_log feature check widened with 'shadowing'
-- (every existing value stays allowed). No existing row is changed.
-- Rollback: docs/deploy/2026-12-shadowing/rollback_0029.sql
-- =============================================================================

create table if not exists public.shadowing_materials (
  id                 uuid primary key,                -- client-generated (idempotent create)
  user_id            uuid not null references auth.users(id) on delete cascade,
  title              text not null check (length(btrim(title)) > 0),
  topic              text,
  media_kind         text not null check (media_kind in ('video', 'audio')),
  file_name          text not null,
  file_size          bigint not null check (file_size >= 0),
  mime_type          text,
  duration_sec       numeric(10, 3),
  fingerprint        text not null,                   -- size + duration + hash of the first/last bytes
  transcript_source  text check (transcript_source in ('manual', 'subtitle', 'paste', 'stt', 'import')),
  stt_model          text,
  stt_at             timestamptz,
  last_position_sec  numeric(10, 3) not null default 0,
  total_study_sec    integer not null default 0 check (total_study_sec >= 0),
  completed          boolean not null default false,
  favorite           boolean not null default false,
  settings           jsonb not null default '{}'::jsonb,  -- speed, repeat count, gap, subtitle mode, mode
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz
);
comment on table public.shadowing_materials is 'Shadowing study material: a native video/audio file kept in the browser or on the device (never uploaded) + its learning state.';

create table if not exists public.shadowing_segments (
  id                uuid primary key,                 -- client-generated
  material_id       uuid not null references public.shadowing_materials(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  parent_id         uuid references public.shadowing_segments(id) on delete cascade,  -- chunk -> its sentence
  kind              text not null check (kind in ('sentence', 'chunk')),
  position          integer not null,
  start_sec         numeric(10, 3),                   -- null = not set (never a guess)
  end_sec           numeric(10, 3),
  timing_source     text not null default 'none' check (timing_source in ('none', 'stt', 'subtitle', 'manual', 'aligned')),
  text_fr           text not null default '',         -- what the learner sees (may be edited)
  text_fr_original  text,                             -- as first written by STT / subtitle / paste; never overwritten
  text_ko           text,
  ko_source         text check (ko_source in ('user', 'subtitle', 'ai')),
  words             jsonb,                            -- STT words [{w, s, e}] inside this sentence (real timestamps)
  uncertain         boolean not null default false,   -- STT not sure (low confidence / possible silence)
  uncertain_note    text,
  listen_count      integer not null default 0 check (listen_count >= 0),
  shadow_count      integer not null default 0 check (shadow_count >= 0),
  favorite          boolean not null default false,
  hard              boolean not null default false,
  done              boolean not null default false,
  analysis          jsonb,                            -- AI colloquial analysis (saved: never asked twice)
  analysis_model    text,
  analyzed_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint shadowing_segments_times check (start_sec is null or end_sec is null or end_sec > start_sec),
  constraint shadowing_segments_chunk_parent check ((kind = 'chunk') = (parent_id is not null))
);
comment on column public.shadowing_segments.timing_source is 'Where start/end come from: stt (speech-to-text word timestamps), subtitle (SRT/VTT/pasted timestamps), manual (learner), aligned (pasted text matched to STT words). Never estimated from text length.';

create index if not exists idx_shadowing_segments_material on public.shadowing_segments (material_id, kind, position);
create index if not exists idx_shadowing_materials_user on public.shadowing_materials (user_id, updated_at desc) where deleted_at is null;

create table if not exists public.shadowing_loops (
  id           uuid primary key,
  material_id  uuid not null references public.shadowing_materials(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  label        text,
  start_sec    numeric(10, 3) not null,
  end_sec      numeric(10, 3) not null,
  created_at   timestamptz not null default now(),
  constraint shadowing_loops_times check (end_sec > start_sec)
);
create index if not exists idx_shadowing_loops_material on public.shadowing_loops (material_id);

drop trigger if exists trg_shadowing_materials_updated_at on public.shadowing_materials;
create trigger trg_shadowing_materials_updated_at before update on public.shadowing_materials
  for each row execute function public.set_updated_at();
drop trigger if exists trg_shadowing_segments_updated_at on public.shadowing_segments;
create trigger trg_shadowing_segments_updated_at before update on public.shadowing_segments
  for each row execute function public.set_updated_at();

-- a segment / loop must belong to a material of the same learner
create or replace function public.shadowing_same_owner() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from public.shadowing_materials m where m.id = new.material_id and m.user_id = new.user_id) then
    raise exception 'shadowing_material_not_owned';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_shadowing_segments_owner on public.shadowing_segments;
create trigger trg_shadowing_segments_owner before insert or update of material_id, user_id on public.shadowing_segments
  for each row execute function public.shadowing_same_owner();
drop trigger if exists trg_shadowing_loops_owner on public.shadowing_loops;
create trigger trg_shadowing_loops_owner before insert or update of material_id, user_id on public.shadowing_loops
  for each row execute function public.shadowing_same_owner();

alter table public.shadowing_materials enable row level security;
alter table public.shadowing_segments enable row level security;
alter table public.shadowing_loops enable row level security;

drop policy if exists "shadowing_materials_own" on public.shadowing_materials;
create policy "shadowing_materials_own" on public.shadowing_materials for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "shadowing_segments_own" on public.shadowing_segments;
create policy "shadowing_segments_own" on public.shadowing_segments for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "shadowing_loops_own" on public.shadowing_loops;
create policy "shadowing_loops_own" on public.shadowing_loops for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---- AI usage: own daily caps, shared money budget --------------------------

alter table public.ai_rate_limits add column if not exists daily_shadowing_stt_seconds int not null default 3600;
alter table public.ai_rate_limits add column if not exists daily_shadowing_ai_calls int not null default 100;
comment on column public.ai_rate_limits.daily_shadowing_stt_seconds is 'Shadowing: seconds of audio sent to speech-to-text per day (separate from speech_seconds of writing practice).';
comment on column public.ai_rate_limits.daily_shadowing_ai_calls is 'Shadowing: translation / chunking / analysis requests per day. Saved results are reused for free.';

alter table public.ai_daily_usage add column if not exists shadowing_stt_seconds int not null default 0;
alter table public.ai_daily_usage add column if not exists shadowing_ai_calls int not null default 0;

alter table public.ai_usage_log drop constraint if exists ai_usage_log_feature_check;
alter table public.ai_usage_log add constraint ai_usage_log_feature_check
  check (feature in ('expression_analysis', 'conversation', 'stt', 'tts', 'ocr', 'lemma_analysis', 'writing_practice', 'prompt_admin', 'word_lookup', 'shadowing'));

create or replace function public.increment_shadowing_usage(p_user_id uuid, p_stt_seconds int, p_ai_calls int, p_cost_usd numeric) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := current_date;
  v_month date := date_trunc('month', current_date)::date;
begin
  insert into public.ai_daily_usage (user_id, usage_date, shadowing_stt_seconds, shadowing_ai_calls, estimated_cost_usd)
  values (p_user_id, v_today, p_stt_seconds, p_ai_calls, p_cost_usd)
  on conflict (user_id, usage_date) do update set
    shadowing_stt_seconds = ai_daily_usage.shadowing_stt_seconds + excluded.shadowing_stt_seconds,
    shadowing_ai_calls    = ai_daily_usage.shadowing_ai_calls + excluded.shadowing_ai_calls,
    estimated_cost_usd    = ai_daily_usage.estimated_cost_usd + excluded.estimated_cost_usd,
    updated_at            = now();

  insert into public.ai_monthly_usage (usage_month, user_id, estimated_cost_usd)
  values (v_month, p_user_id, p_cost_usd)
  on conflict (usage_month, user_id) do update set
    estimated_cost_usd = ai_monthly_usage.estimated_cost_usd + excluded.estimated_cost_usd,
    updated_at         = now();
end;
$$;

revoke execute on function public.increment_shadowing_usage(uuid, int, int, numeric) from public, anon, authenticated;
grant execute on function public.increment_shadowing_usage(uuid, int, int, numeric) to service_role;
select count(*) as shadowing_tables_in_tx from information_schema.tables where table_schema='public' and table_name like 'shadowing_%';
rollback;
