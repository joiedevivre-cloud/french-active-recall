-- Rollback for 0028: drops the shared usage-profile cache (rebuildable data only).
-- Redeploy the previous roleplay function first (it does not use the table).
begin;
drop table if exists public.expression_usage_profiles;
commit;
