-- Rollback for 0026_example_review: drops only the 4 columns it added.
-- Example rows themselves (text_fr, text_ko, listen_count...) are untouched.
-- Run inside begin/commit; afterwards redeploy the previous roleplay function
-- (docs/deploy/2026-12-example-review/functions/roleplay) so it stops writing them.
begin;
alter table public.roleplay_examples drop constraint if exists roleplay_examples_review_status_check;
alter table public.roleplay_examples drop column if exists details;
alter table public.roleplay_examples drop column if exists reviewed_at;
alter table public.roleplay_examples drop column if exists review;
alter table public.roleplay_examples drop column if exists review_status;
commit;
