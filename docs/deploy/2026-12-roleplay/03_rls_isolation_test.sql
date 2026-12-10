-- =============================================================================
-- RLS isolation test on the real database. ALWAYS ROLLS BACK: the DO block
-- ends by raising an exception whose message carries the results, so nothing
-- it inserted survives. Needs write consent only because it inserts inside the
-- aborted transaction:
--   npx supabase db query --remote=xwbcpanispdyrchddnzi --yes --file docs/deploy/2026-12-roleplay/03_rls_isolation_test.sql
-- Expected: the command "fails" with  RLS_RESULT: ... all=PASS
-- =============================================================================
do $$
declare
  owner_id  uuid := (select id from auth.users order by created_at limit 1);
  intruder  uuid := gen_random_uuid();          -- a user id that owns nothing
  dlg       uuid := gen_random_uuid();
  turn      uuid := gen_random_uuid();
  seen      int;
  res       text := '';
  ok        boolean := true;
begin
  -- as the table owner: one dialogue + turn belonging to the real user
  insert into public.dialogues (id, user_id, title, roles, input_kind, original_text)
    values (dlg, owner_id, 'rls-test', '[]'::jsonb, 'text', 'x');
  insert into public.dialogue_turns (id, user_id, dialogue_id, sequence, speaker_key, original_text)
    values (turn, owner_id, dlg, 1, 'A', 'x');

  -- become an ordinary signed-in client of ANOTHER user
  perform set_config('request.jwt.claims', json_build_object('sub', intruder, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  select count(*) into seen from public.dialogues where id = dlg;
  res := res || 'select_other_dialogue=' || case when seen = 0 then 'PASS' else 'FAIL' end || '; ';
  ok := ok and seen = 0;

  select count(*) into seen from public.dialogue_turns where dialogue_id = dlg;
  res := res || 'select_other_turns=' || case when seen = 0 then 'PASS' else 'FAIL' end || '; ';
  ok := ok and seen = 0;

  update public.dialogues set title = 'hacked' where id = dlg;
  get diagnostics seen = row_count;
  res := res || 'update_other=' || case when seen = 0 then 'PASS' else 'FAIL' end || '; ';
  ok := ok and seen = 0;

  delete from public.dialogue_turns where id = turn;
  get diagnostics seen = row_count;
  res := res || 'delete_other=' || case when seen = 0 then 'PASS' else 'FAIL' end || '; ';
  ok := ok and seen = 0;

  -- insert under one's own user_id but pointing at someone else's dialogue (0024 hardening)
  begin
    insert into public.roleplay_sessions (id, user_id, dialogue_id, user_role, ai_role, mode)
      values (gen_random_uuid(), intruder, dlg, 'A', 'B', 'guided');
    res := res || 'insert_ref_other_parent=FAIL; ';
    ok := false;
  exception when others then
    res := res || 'insert_ref_other_parent=PASS(' || sqlstate || '); ';
  end;

  -- insert pretending to be the owner
  begin
    insert into public.dialogues (id, user_id, title, roles, input_kind, original_text)
      values (gen_random_uuid(), owner_id, 'spoof', '[]'::jsonb, 'text', 'x');
    res := res || 'insert_as_other_user=FAIL; ';
    ok := false;
  exception when others then
    res := res || 'insert_as_other_user=PASS(' || sqlstate || '); ';
  end;

  -- server-only tables stay closed to clients
  select count(*) into seen from public.ai_rate_limits;
  res := res || 'ai_rate_limits_hidden=' || case when seen = 0 then 'PASS' else 'FAIL' end || '; ';
  ok := ok and seen = 0;

  raise exception 'RLS_RESULT: % all=%', res, case when ok then 'PASS' else 'FAIL' end;
end $$;
