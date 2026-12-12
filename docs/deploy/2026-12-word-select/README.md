# 배포 기록: 단어 선택 듣기 · Forvo · 단어 뜻 별도 한도 (2026-12-12)

운영 프로젝트: french_lab `xwbcpanispdyrchddnzi` (rent-manager는 건드리지 않음)

## 무엇을 배포했나

| 대상 | 이전 | 이후 |
|---|---|---|
| DB 마이그레이션 | 0001–0024 | **0025_word_lookup** 추가 (추가 전용) |
| Edge Function `roleplay` | v2 (= 커밋 c1cc753 소스, 이 폴더 `functions/`에 백업) | **v3** (커밋 041a987) |
| 프런트엔드 (GitHub Pages) | c1cc753 | 041a987 |

0025가 추가한 것: `ai_rate_limits.daily_word_lookups`(기본 300), `ai_daily_usage.word_lookups_count`(기본 0), `word_lookup_cache` 테이블(RLS, 본인 조회만), `increment_word_lookup()`(service_role만 실행), `ai_usage_log` feature에 `word_lookup` 허용. 기존 행은 바꾸지 않습니다.

## 실행 순서와 결과

| # | 단계 | 결과 |
|---|---|---|
| 1 | `npx supabase projects list`로 대상 확인 | french_lab ✅ |
| 2 | 운영 roleplay v2 소스 다운로드 → `functions/` | c1cc753과 동일(줄바꿈 제외) ✅ |
| 3 | `01_precheck_readonly.sql` (조회 전용) | 0025 객체 모두 없음, feature 제약 = 0018 목록 ✅ |
| 4 | 모의 적용 (`begin` + 0025 + `rollback`) | 오류 없음, 적용 후에도 객체 없음 ✅ |
| 5 | 실제 적용 (`begin` + 0025 + `commit`) | 객체 4개 생성 ✅ |
| 6 | 데이터 보존 확인 (행 수 전/후) | ai_usage_log 110, ai_daily_usage 9, ai_rate_limits 1, lemmas 15, expressions 32, review_states 44 — 변화 없음 ✅ |
| 7 | 보안 확인 | word_lookup_cache RLS on, 정책 1개, authenticated/anon은 increment_word_lookup 실행 불가 ✅ |
| 8 | `functions deploy roleplay --use-api --yes` | v3 ACTIVE ✅ |
| 9 | 스모크 테스트 | OPTIONS 200, 인증 없음 401 ✅ |
| 10 | main 푸시 → Actions (typecheck·test·build·deploy) | 성공 ✅ |
| 11 | 운영 사이트 | 200, 새 번들(Forvo·단어 패널 코드 포함), 모바일·PC 로그인 화면 오류 없음 ✅ |

로그인이 필요한 화면(단어 패널, AI 뜻 분석, 단어장 추가)은 운영 사이트에서 직접 확인하지 못했습니다 (Google 로그인 필요).

## 롤백

문제 유형별로 필요한 것만 되돌립니다. 0025는 추가 전용이라 **함수·프런트엔드만 되돌려도 이전 버전이 그대로 동작**합니다.

| 문제 | 방법 |
|---|---|
| AI 비용·오류 | Kill Switch: `npx supabase db query --remote=xwbcpanispdyrchddnzi "update ai_system_config set ai_enabled = false" --yes` |
| 단어 뜻 분석만 막기 | `update ai_rate_limits set daily_word_lookups = 0` (역할극 AI는 영향 없음) |
| 프런트엔드 | `git revert 041a987 && git push origin main` → Pages가 이전 화면으로 재배포 |
| roleplay 함수 | `npx supabase functions deploy roleplay --remote=xwbcpanispdyrchddnzi --use-api --yes --workdir docs/deploy/2026-12-word-select/functions` (백업한 v2 소스) |
| DB 0025 (함수를 v2로 되돌린 **뒤에만**) | 모의: `begin` + `rollback_0025.sql` 내용 + `rollback` → 실제: `npx supabase db query --remote=xwbcpanispdyrchddnzi --file docs/deploy/2026-12-word-select/rollback_0025.sql --yes` |

`rollback_0025.sql`은 PGlite 마이그레이션 테스트(supabase/tests/migrations.test.ts)에서 실행해 보았고, 되돌린 뒤 0025를 다시 적용할 수 있음도 확인했습니다. `supabase db push`는 사용하지 않습니다 (schema_migrations 테이블이 없어 0001부터 다시 실행됨).
