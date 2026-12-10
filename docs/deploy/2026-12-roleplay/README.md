# Simulation orale 배포 기록 및 운영 검증 가이드 (2026-12-10)

대상 프로젝트: **french_lab** (`xwbcpanispdyrchddnzi`, us-west-2, production)
같은 계정의 `rent-manager` 프로젝트는 건드리지 않습니다.

이 문서는 실제로 진행한 배포 결과와 아직 사람이 해야 하는 운영 검증을 함께 정리합니다.
**표시 규칙:** ✅ = 실제로 실행해서 확인함, ⬜ = 아직 검증하지 않음.

---

## 1. 실제 배포 결과 (2026-12-10 실행)

| 순서 | 단계 | 실행 내용 | 결과 |
|---|---|---|---|
| 1 | 운영 프로젝트 확인 | `npx supabase projects list`로 french_lab 확인 (README의 ref와 일치) | ✅ |
| 2 | 백업 | 아래 2절 참고. 플랫폼 백업과 PITR이 없어 직접 백업함 | ✅ |
| 3 | 사전 점검 (조회만) | `01_precheck_readonly.sql` 실행: 0022~0024 미적용, 중간 실패로 남은 테이블 없음, 새 제약 위반 행 0개, 0021까지 적용 확인 | ✅ |
| 4a | 운영 DB 모의 적용 | 0022→0023→0024를 한 트랜잭션에서 실행한 뒤 `ROLLBACK`. 성공했고, 이후 변경 없음을 확인 | ✅ |
| 4b | 마이그레이션 적용 | 0022, 0023, 0024를 각각 `begin; … commit;`으로 실행 | ✅ |
| 5 | 적용 후 검증 | 아래 표 참고 | ✅ |
| 6 | Edge Function 배포 | `roleplay` v1 → v2 (사용 로그 추가), `analyze-lemma` v6 → v7 | ✅ |
| 7 | 프런트엔드 배포 | `git push origin main`(79f4892..5bdb31c), GitHub Actions 실행 [48553126601](https://github.com/joiedevivre-cloud/french-active-recall/actions/runs/48553126601) 성공 (typecheck, 601개 테스트, build, Pages 배포 모두 통과). 실제 사이트에 새 번들 반영 확인 | ✅ |
| 8 | 실제 AI 호출 테스트 | 로그인 세션이 필요해서 진행하지 못함 → 5절 | ⬜ |
| 9 | 실제 TTS·마이크 테스트 | 실제 기기가 필요해서 진행하지 못함 → 4절 | ⬜ |
| 10 | 기존 기능 회귀 테스트 | 자동 테스트만 통과. 실제 화면 회귀 테스트는 6절 | ⬜ (수동 부분) |

### 적용 후 검증 결과 (운영 DB)
- **객체 생성:** 새 테이블 14개, 컬럼, 함수가 모두 생성됨 (`01_precheck_readonly.sql`을 다시 실행해 absent 0개).
- **기존 데이터 보존:** 행 수가 배포 전과 같음. expressions 32, expression_examples 29, review_states 44, review_attempts 9, lemmas 15, lemma_usages 25, ai_rate_limits 1.
- **RLS:** 40개 테이블 모두 활성화. 새 테이블에는 소유자 전용 정책이 4개씩 있음 (lemma_analysis_runs와 lemma_validation_log는 조회 정책 1개만).
- **RLS 실제 격리 테스트:** `03_rls_isolation_test.sql`을 실행했고, 항상 롤백되도록 만든 테스트임.
  - 결과: `all=PASS`
  - 다른 사용자가 할 수 없음을 확인한 것: 조회, 수정, 삭제, 다른 사람의 대화를 참조하는 삽입(42501), 다른 사용자 ID로 삽입(42501). 서버 전용 테이블은 클라이언트에 보이지 않음.
  - 테스트 행은 남지 않음 (dialogues, turns, sessions 모두 0).
- **Edge Function:** `roleplay`, `analyze-lemma` 모두 인증이 없으면 401, anon key만 있으면 401 `invalid_or_expired_token`, CORS 사전 요청은 200.
- **Service Role 권한:**
  - Edge Function은 service role로 DB에 쓰기 때문에 RLS를 거치지 않음.
  - 그래서 함수 코드가 대화, 세션, 핵심 표현이 호출한 사용자 소유인지 직접 확인함 (`ownedDialogue` 등, `.eq('user_id', userId)`).
  - 이 확인 로직은 코드 검토와 단위 테스트로만 확인함. 실제 사용자 토큰으로 남의 ID를 넣어 보는 테스트는 ⬜.

---

## 2. 백업 및 롤백 계획

### 이번에 만든 백업 (`data-private/backups/2026-12-10-pre-roleplay/`, git 제외 폴더)
| 파일 | 내용 |
|---|---|
| `data_public.json` | public 스키마 26개 테이블, 전체 322행 (JSON) |
| `schema_catalog.json` | 컬럼 300, 제약 121, 정책 53, 함수 47(정의 전문), 인덱스 75, 트리거 13 |
| `functions/supabase/functions/analyze-lemma/` | 배포되어 있던 analyze-lemma v6 소스. 커밋 79f4892와 동일함을 확인 |

- `supabase db dump`는 Docker가 필요해서 이 PC에서 실행할 수 없었습니다. 그래서 조회 전용 SQL로 위 파일을 만들었습니다.
- Docker가 있는 PC에서는 다음 명령으로 pg_dump 형식 백업을 추가로 만들 수 있습니다.
  ```bash
  npx supabase db dump --remote=xwbcpanispdyrchddnzi -f schema.sql
  npx supabase db dump --remote=xwbcpanispdyrchddnzi --data-only -f data.sql
  ```

### 마이그레이션 의존성
```
0021(적용돼 있던 마지막) ─► 0022 (단어장 sense, review_attempts.attempt_type 확장)
                       └─► 0023 (역할극 테이블, expressions.source_type +roleplay, ai_rate_limits.daily_roleplay_calls)
                                └─► 0024 (0023 테이블에 컬럼·트리거·RLS 강화)
프런트엔드(오늘 복습 usage 카드) ─ 0022 필요 / Simulation orale 화면 ─ 0023·0024 필요
roleplay 함수 ─ 0023·0024 필요 / analyze-lemma sense_analysis ─ 0022 필요
```

### 실패 처리와 트랜잭션
- 세 파일 모두 DDL만 있어서 트랜잭션 안에서 실행할 수 있습니다. 실제로 `begin; … commit;`으로 감싸 실행했습니다.
- 중간에 실패하면 전체가 자동 롤백되어 일부만 생성된 상태가 남지 않습니다.
- 0022는 `if not exists`라서 다시 실행해도 안전합니다.
- 0023과 0024는 `create table`이라서 이미 적용된 상태에서 다시 실행하면 "already exists"로 실패하고, 이때도 롤백됩니다.
  - 다시 실행하기 전에는 반드시 `01_precheck_readonly.sql`로 적용 여부를 확인하세요.
  - `supabase db push`는 사용 금지입니다. 이 프로젝트에는 `supabase_migrations.schema_migrations` 테이블이 없어서 0001부터 다시 실행됩니다.

### 롤백: 학습 데이터를 지우지 않는 방법이 기본입니다
| 상황 | 기본 대응 (데이터 보존) | 명령 |
|---|---|---|
| AI 비용이나 오류 문제 | AI 전체 일시 중지 (Kill Switch) | `npx supabase db query --remote=xwbcpanispdyrchddnzi "update ai_system_config set ai_enabled = false"` |
| 새 화면 문제 | 프런트엔드만 이전 버전으로 되돌림. DB의 새 테이블과 데이터는 그대로 남음 | 빠른 방법: `gh run rerun 46811151365` (79f4892 빌드를 다시 배포). 정식 방법: `git revert <커밋> && git push` |
| analyze-lemma 문제 | 이전 소스(v6)를 다시 배포 | `git worktree add ../fl-v6 79f4892 && npx supabase functions deploy analyze-lemma --remote=xwbcpanispdyrchddnzi --use-api --workdir ../fl-v6` |
| roleplay 함수 문제 | 함수를 지우지 말고 Kill Switch 사용 (이전 버전 없음, 신규 함수) | 위 Kill Switch 명령 |
| 스키마를 꼭 되돌려야 할 때 (최후 수단) | ① 해당 테이블을 JSON으로 내보냄 ② 행 수가 0인지 확인 ③ 그 다음에만 drop | 0022 끝의 주석 ROLLBACK 블록 참고. 0023·0024 테이블에 사용자 데이터가 있으면 drop하지 말고 forward fix(새 마이그레이션)로 해결 |

- 프런트엔드를 되돌려도 0022~0024는 그대로 두면 됩니다.
  - 새 컬럼은 기본값이 있고, 기존 앱은 새 테이블을 참조하지 않습니다.
  - 따라서 이전 프런트엔드도 정상 동작합니다.
- 프런트엔드를 다시 올리면 학습 데이터가 그대로 이어집니다.

---

## 3. 배포 절차 (다음 배포 때 재사용)

| # | 단계 | 명령 | 성공 기준 | 실패 시 |
|---|---|---|---|---|
| 1 | 프로젝트 확인 | `npx supabase projects list` | 대상이 french_lab `xwbcpanispdyrchddnzi`인지 확인 | 중단 |
| 2 | 백업 | 2절의 JSON 백업 쿼리 (조회 전용) 또는 Docker가 있으면 `db dump` | 파일 생성, 행 수 기록 | 중단 |
| 3 | 사전 점검 | `npx supabase db query --remote=xwbcpanispdyrchddnzi --read-only --file docs/deploy/2026-12-roleplay/01_precheck_readonly.sql` | 적용할 객체가 absent, 위반 행 0 | present면 해당 파일은 건너뜀. 위반 행이 있으면 데이터 확인 후 결정 |
| 4 | 모의 적용 | `begin;` + 마이그레이션 + `rollback;` 파일을 `--yes`로 실행 | 오류 없음 | 오류 내용 수정 후 다시 실행 |
| 5 | 적용 | 파일마다 `begin;`+마이그레이션+`commit;` | 각 파일 `rows: []` | 자동 롤백되므로 원인 수정 후 4부터 다시 |
| 6 | 적용 후 검증 | 3번 SQL 다시 실행 + `03_rls_isolation_test.sql` | absent 0, 행 수 동일, `all=PASS` | 2절 롤백 표 참고 |
| 7 | 함수 배포 | `npx supabase functions deploy <name> --remote=xwbcpanispdyrchddnzi --use-api` | `functions list`에서 버전 증가, 401·CORS 스모크 테스트 통과 | 이전 소스로 다시 배포 |
| 8 | 프런트엔드 배포 | `git push origin main` → `gh run watch` | Actions 성공, 사이트 번들 교체 | `gh run rerun <이전 run>` |
| 9 | AI·음성·회귀 테스트 | 4, 5, 6절 | 체크리스트 통과 | Kill Switch, 프런트엔드 롤백 |

---

## 4. 실제 음성 기능 검증 체크리스트 (⬜ 전부 미검증)

E2E 테스트에서는 TTS를 끄고 텍스트 입력으로 대신 확인했습니다. 아래 항목은 **실제 기기에서** 확인해야 합니다.
**테스트 기기:** ① Android Chrome ② Windows Chrome 또는 Edge ③ (가능하면) iOS Safari

| # | 항목 | 확인 방법 | 통과 기준 | Android | 데스크톱 |
|---|---|---|---|---|---|
| V1 | fr-CA / fr-FR 음성 선택 | 듣기·발음 화면 → 음성 설정에서 fr-CA 우선, fr-FR 우선을 번갈아 선택 | 선택한 억양으로 재생. fr-CA 음성이 없는 기기에서는 "캐나다 프랑스어 음성이 없어…" 안내 표시 | ⬜ | ⬜ |
| V2 | 핵심 표현 TTS | Expressions clés에서 🔊 누르기 | 해당 표현만 1회 재생 | ⬜ | ⬜ |
| V3 | 전체 스크립트 TTS | 듣기 화면에서 전체 재생 | 대사 순서대로, 역할별 음성으로 끝까지 재생 | ⬜ | ⬜ |
| V4 | 선택 문장 반복 | 한 문장만 선택해 반복 | 선택한 문장만 반복, 다른 문장으로 넘어가지 않음 | ⬜ | ⬜ |
| V5 | 무제한 반복 | 반복 횟수를 무한으로 설정 | 중지할 때까지 계속 재생, 문장 사이 간격 유지 | ⬜ | ⬜ |
| V6 | 재생 속도 | 0.75x, 1x 등 변경 후 재생 | 속도 차이가 들림, 설정이 새로고침 후에도 유지 | ⬜ | ⬜ |
| V7 | 반복 중지 | 반복 재생 중 중지 | 1초 안에 소리가 멈추고, 다시 시작되지 않음 | ⬜ | ⬜ |
| V8 | 페이지 이동 시 중지 | 재생 중 다른 메뉴로 이동, 뒤로 가기 | 이동하는 즉시 소리가 멈춤 | ⬜ | ⬜ |
| V9 | 마이크 권한 | 처음 녹음 버튼 누르기, 권한 거부 후 다시 시도 | 권한 요청 표시. 거부하면 안내 문구가 나오고 앱이 멈추지 않음 | ⬜ | ⬜ |
| V10 | 프랑스어 음성 인식 | "Je vois flou de loin." 말하기 | 인식 결과가 프랑스어로 표시되고 직접 고칠 수 있음 | ⬜ | ⬜ |
| V11 | 발언 종료 감지 | 실시간 모드, 무음 시간 0(수동)과 2~3초 설정 | 0이면 "답변 완료"를 눌러야만 제출. 설정하면 해당 무음 후 제출 | ⬜ | ⬜ |
| V12 | 생각하는 동안 넘어가지 않음 | "euh…" 하고 5초 멈춘 뒤 이어서 말하기 | 추임새만으로는 제출되지 않고 같은 질문 유지 | ⬜ | ⬜ |
| V13 | 교정 문장 반복 중 질문 유지 | 틀린 답 → 교정 문장을 2~3번 말하기 | "교정 문장 연습 중" 표시, AI가 다음 질문을 하지 않음, 답변 기록이 늘지 않음 | ⬜ | ⬜ |
| V14 | 음성 답변 저장 | 녹음으로 답하고 새로고침 | 답변이 기록되고(인식 원문은 transcript_raw), 같은 위치에서 이어짐 | ⬜ | ⬜ |
| V15 | 브라우저 호환성 | 위 항목을 각 브라우저에서 | 지원하지 않는 기능은 안내 후 텍스트 입력으로 대체 | ⬜ | ⬜ |

---

## 5. 실제 AI 연동 검증 계획 (⬜ 전부 미검증)

**조건:**
- 로그인한 실제 사용자 세션이 필요합니다. 이 PC에서는 Google 로그인을 대신할 수 없어 진행하지 못했습니다.
- 현재 설정은 모델 `gpt-4o-mini`, 하루 예산 $0.50, 월 예산 $5.00, 역할극 하루 150회입니다.
- 테스트 전후로 `04_ai_usage_readonly.sql`을 실행하세요.
  - 이 쿼리로 호출 수, 입력·출력 토큰, 비용, 실패 사유, 중복 저장, 남아 있는 잠금을 확인할 수 있습니다.
  - roleplay v2부터 모든 호출이 `ai_usage_log`(feature=`conversation`)에 기록됩니다.

| # | 항목 | 방법 | 통과 기준 | AI 호출 | 출력 상한 (토큰) |
|---|---|---|---|---|---|
| A1 | 교재 이미지 분석 | 스크립트 등록 → 사진 1장 | 대사, 화자, 번역이 생성되고 원문 칸에 사진 텍스트가 그대로 들어감 | 1 | 14,000 |
| A2 | 여러 장 이미지 | 사진 2~3장(순서 섞기) | 페이지 순서대로 합쳐지고, 순서를 재구성했으면 `reorder_note_ko` 표시 | 1 | 14,000 |
| A3 | PDF 전체 | 2쪽 이상 PDF | 모든 쪽의 대사가 포함되고 빠진 쪽이 없음 | 1 | 14,000 |
| A4 | 원문 보존 | A1~A3 결과 확인 후 대사 수정 시도 | 원문(original_text)은 바뀌지 않고, 수정은 검토본과 수정 이력으로 저장 | 0 | – |
| A5 | 대화 순서 재구성 | 순서가 섞인 입력 | 질문과 답이 짝이 맞고, 재구성 안내 표시 | (A2에 포함) | – |
| A6 | 핵심 표현 추출 | 분석 결과 저장 | 원문 문장과 연결된 핵심 표현 생성 (source_sentence_fr이 원문과 일치) | (A1에 포함) | – |
| A7 | 응용 예문 | 핵심 표현 → 예문 생성 | 요청한 개수만큼 생성되고 `AI` 배지 표시, 다시 눌러도 같은 문장이 중복 저장되지 않음 | 1 | 2,500 |
| A8 | 주제별 증상 표현 | 주제 어휘 → 생성 | 기존 어휘와 중복 없음 | 1 | 5,000 |
| A9 | 답변 분석 | 역할극에서 일부러 틀린 답 ("J'ai tendance de…") | 교정, 오류 유형, 오답 노트 기록 (같은 오류는 횟수만 증가) | 1 | 1,500 |
| A10 | 자연스러운 대체 표현 | 교정 방식 "교정 + 자연스러운 표현" | 대체 표현 1개 이상, 원문과 맞는 답은 오류로 기록하지 않음 | 1 | 1,500 |
| A11 | 학습 결과 평가 | 역할극 완료 | 6개 기준 점수, CEFR 추정, "학습용 추정치" 안내 | 1 | 4,000 |
| A12 | 사용 한도 초과 | (테스트 계정) `update ai_rate_limits set daily_roleplay_calls = 1` 후 2회 호출, 끝나면 150으로 복구 | 두 번째 호출이 429 `daily_limit_exceeded`, 화면에 한국어 안내 | 1 | – |
| A13 | API 오류·타임아웃 | Kill Switch(`ai_enabled=false`) 상태로 호출 / 비행기 모드로 호출 | 503 → "AI 기능이 일시 중지…", 네트워크 오류 → "인터넷 연결을 확인…". `failed` 로그 기록 | 0~1 | – |
| A14 | 중복 요청 방지 | 피드백 대기 중 버튼 연타 / 두 탭에서 동시에 | 두 번째 요청이 429 `concurrent_request_limit`, 잠금이 0으로 해제, 답변 중복 0 | 1 | – |

**예상 사용량:** 실제 수치는 A 테스트 후 `04` 쿼리로 확인하세요.
- **전체 테스트 1회:** 이미지·PDF 분석을 포함해 약 15~25회 호출합니다.
- **gpt-4o-mini 요금:** 입력 $0.15/1M 토큰, 출력 $0.60/1M 토큰.
- **텍스트 호출:** 1회에 보통 $0.001 미만입니다.
- **이미지 분석:** 고해상도 이미지는 입력 토큰이 크게 늘어서 이미지 1장에 수만 토큰이 될 수 있습니다. 하루 예산 $0.50 안에서 측정하세요.

---

## 6. 기존 기능 회귀 테스트 (실제 사이트, ⬜)

자동 테스트는 통과했습니다. 아래는 실제 사이트에서 직접 확인해야 하는 항목입니다.

- [ ] 로그인 → 홈 → 표현 저장(붙여넣기 저장, AI 일괄 분석)
- [ ] 오늘 복습: 기존 표현 카드 + **새 쓰임(usage) 카드** 평가 저장 (0022 attempt_type)
- [ ] 단어장 상세: 기존 분석 표시, 새 sense 분석 (analyze-lemma v7)
- [ ] 문장 만들기·말하기 훈련(/practice), 작문 훈련(/today)
- [ ] 더보기 → Simulation orale 10개 화면 진입

---

## 7. Git 커밋 구성 (main, 푸시 완료)

| 커밋 | 내용 | 종류 |
|---|---|---|
| fa94c1b | Edge Function 6개의 클라이언트 타입 수정 (타입만 변경, 런타임 동일) | Edge Function |
| d47fc54 | 단어장 v3 sense 분석: 0022, analyze-lemma, lemmaClient | 기존 작업 (단어장) |
| 5240e4b | 오늘 복습 usage 카드 | 기존 작업 (복습) |
| 05f941b | 역할극 DB 0023, 0024 | 마이그레이션 |
| 8aacc0f | roleplay Edge Function | Edge Function |
| 879e4ff | Simulation orale 10개 화면 (+ 답변 띄어쓰기 버그 수정) | 역할극 프런트엔드 |
| b8b357d | PGlite 마이그레이션 테스트 + Playwright E2E | 테스트 |
| 5bdb31c | admin-prompts 테스트를 타입 수정에 맞게 갱신 | 테스트 |
| 2ee396d | roleplay AI 호출 사용 로그 | Edge Function |
