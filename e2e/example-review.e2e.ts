import { test, expect } from './fixtures';
import type { MockDb } from './mockBackend';
import { KEY_EXPRESSIONS } from './seed';

const KE = KEY_EXPRESSIONS[0]; // voir flou de loin (first card on the page)
const scores = (n: number) => ({ grammar: n, meaning: n, naturalness: n, collocation: n, realism: n, translation: n, usage: n, cefr: n });
const review = (status: string, extra: Record<string, unknown> = {}) => ({
  status,
  scores: scores(status === 'pass' ? 95 : 70),
  reason_ko: '',
  corrected_fr: '',
  corrected_ko: '',
  cefr_estimate: 'B1',
  uncertain: false,
  duplicate_of: 0,
  model: 'gpt-4o-mini',
  version: 'review-v1',
  ...extra,
});

function seedReviewed(db: MockDb) {
  db.seed('roleplay_examples', [
    {
      id: 'ex-ok',
      key_expression_id: KE.id,
      kind: 'application',
      text_fr: 'Depuis quelques semaines, je vois flou de loin quand je conduis.',
      text_ko: '몇 주 전부터 운전할 때 멀리 있는 게 흐릿하게 보여요.',
      structure: 'présent + depuis',
      level: 'B1',
      source_type: 'ai',
      listen_count: 2,
      review_status: 'pass',
      review: review('pass'),
      details: { expression_span: 'vois flou de loin' },
    },
    {
      id: 'ex-bad',
      key_expression_id: KE.id,
      kind: 'application',
      text_fr: 'Nous voyons flou de loin nos collations au travail.',
      text_ko: '우리는 직장에서 간식을 멀리서 흐릿하게 본다.',
      structure: 'présent + COD',
      level: 'B1',
      source_type: 'ai',
      listen_count: 5,
      review_status: 'meaning_error',
      review: review('meaning_error', { reason_ko: '"voir flou de loin"은 시력 증상이라 목적어(COD)를 받지 않음', corrected_fr: 'Je vois flou de loin sans mes lunettes.', corrected_ko: '안경이 없으면 멀리 있는 게 흐릿하게 보여요.' }),
    },
    { id: 'ex-old', key_expression_id: KE.id, kind: 'application', text_fr: 'Il voit flou de loin depuis son accident.', text_ko: '그는 사고 이후 멀리 있는 게 흐릿하게 보인다.', level: 'B1', source_type: 'ai' },
  ]);
}

test.beforeEach(async ({ page }) => {
  await page.goto('roleplay/expressions');
  await page.getByRole('button', { name: '자세히 ▾' }).first().click();
});

test('examples show review status, reason, original vs correction, and the key expression highlighted', async ({ page, db }) => {
  seedReviewed(db);
  await page.reload();
  await page.getByRole('button', { name: '자세히 ▾' }).first().click();
  const items = page.getByTestId('example-item');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0).getByTestId('review-badge')).toHaveText('검수 통과');
  await expect(items.nth(1).getByTestId('review-badge')).toHaveText('의미 오류');
  await expect(items.nth(2)).toContainText('검수 전');
  // wrong one: reason + side-by-side comparison open by default
  await expect(items.nth(1).getByTestId('review-details')).toContainText('시력 증상이라');
  await expect(items.nth(1).getByTestId('review-compare')).toContainText('원본');
  await expect(items.nth(1).getByTestId('review-compare')).toContainText('Je vois flou de loin sans mes lunettes.');
  await expect(items.nth(1).getByTestId('review-details')).toContainText('원어민 검증이나 사전 대조를 거친 결과가 아닙니다');
  // key expression highlighted inside the passed sentence
  await expect(items.nth(0).locator('[data-key-expression]')).toHaveText(['vois', 'flou', 'de', 'loin']);
  // only non-passing sentences offer regeneration
  await expect(items.nth(0).getByRole('button', { name: '잘못된 예문 다시 생성' })).toHaveCount(0);
  await expect(items.nth(1).getByRole('button', { name: '잘못된 예문 다시 생성' })).toBeVisible();
});

test('전체 AI 예문 검수 / 재검수 update the status only (text, listening count kept)', async ({ page, db }) => {
  seedReviewed(db);
  db.handlers.reviewExamples = (body) => {
    const ids = (body.exampleIds as string[] | undefined) ?? db.table('roleplay_examples').map((r) => r.id as string);
    const out = db.table('roleplay_examples').filter((r) => ids.includes(r.id as string));
    for (const r of out) Object.assign(r, { review_status: r.id === 'ex-old' ? 'revise' : r.review_status, review: r.id === 'ex-old' ? review('revise', { reason_ko: '조금 딱딱함' }) : r.review });
    return { examples: out };
  };
  await page.reload();
  await page.getByRole('button', { name: '자세히 ▾' }).first().click();
  await page.getByRole('button', { name: '🔍 전체 AI 예문 검수' }).click();
  await expect(page.getByTestId('examples-notice')).toContainText('3개 예문을 다시 검수했습니다 — 2개는 수정이 필요합니다');
  await expect(page.getByTestId('example-item').nth(2).getByTestId('review-badge')).toHaveText('수정 권장');
  const call = db.calls.find((c) => c.action === 'reviewExamples')!;
  expect(call.body.keyExpressionId).toBe(KE.id);
  expect(call.body.exampleIds).toBeUndefined();

  await page.getByTestId('example-item').nth(0).getByRole('button', { name: '재검수' }).click();
  await expect(page.getByTestId('examples-notice')).toContainText('1개 예문을 다시 검수했습니다 — 모두 통과');
  expect(db.calls.filter((c) => c.action === 'reviewExamples').at(-1)!.body.exampleIds).toEqual(['ex-ok']);
  const bad = db.table('roleplay_examples').find((r) => r.id === 'ex-bad')!;
  expect(bad.text_fr).toBe('Nous voyons flou de loin nos collations au travail.');
  expect(bad.listen_count).toBe(5);
});

test('잘못된 예문 다시 생성 shows a proposal first; the sentence changes only after 교체, and 취소 keeps it', async ({ page, db }) => {
  seedReviewed(db);
  const proposal = { text_fr: 'Je vois flou de loin sans mes lunettes.', text_ko: '안경이 없으면 멀리 있는 게 흐릿하게 보여요.', source: 'reviewer_correction', review: review('pass') };
  db.handlers.replaceExample = (body) => {
    const r = db.table('roleplay_examples').find((x) => x.id === body.exampleId)!;
    r.review = { ...(r.review as object), proposal };
    return { proposed: true, example: r, meta: { ai_calls: 1, duration_ms: 1200 } };
  };
  db.handlers.applyExampleProposal = (body) => {
    const r = db.table('roleplay_examples').find((x) => x.id === body.exampleId)! as Record<string, any>;
    const old = { text_fr: r.text_fr, text_ko: r.text_ko, reason_ko: r.review.reason_ko, status: r.review_status };
    Object.assign(r, { text_fr: proposal.text_fr, text_ko: proposal.text_ko, review_status: 'pass', review: { ...proposal.review, previous: old } });
    return { example: r };
  };
  db.handlers.discardExampleProposal = (body) => {
    const r = db.table('roleplay_examples').find((x) => x.id === body.exampleId)! as Record<string, any>;
    const { proposal: _p, ...rest } = r.review;
    r.review = rest;
    return { example: r };
  };
  await page.reload();
  await page.getByRole('button', { name: '자세히 ▾' }).first().click();
  const item = () => page.getByTestId('example-item').nth(1);

  // propose -> nothing changed yet, comparison shown
  await item().getByRole('button', { name: '잘못된 예문 다시 생성' }).click();
  await expect(page.getByTestId('examples-notice')).toContainText('아직 바뀌지 않았습니다');
  await expect(item().getByTestId('proposal')).toContainText('현재 문장');
  await expect(item().getByTestId('proposal')).toContainText('Je vois flou de loin sans mes lunettes.');
  await expect(item().getByTestId('proposal')).toContainText('교체 이유:');
  expect(db.table('roleplay_examples').find((r) => r.id === 'ex-bad')!.text_fr).toBe('Nous voyons flou de loin nos collations au travail.');

  // 취소 keeps the sentence
  await item().getByRole('button', { name: '취소 (기존 유지)' }).click();
  await expect(page.getByTestId('examples-notice')).toContainText('기존 문장을 유지했습니다');
  await expect(item().getByTestId('proposal')).toHaveCount(0);
  expect(db.table('roleplay_examples').find((r) => r.id === 'ex-bad')!.text_fr).toBe('Nous voyons flou de loin nos collations au travail.');

  // propose again -> 교체
  await item().getByRole('button', { name: '잘못된 예문 다시 생성' }).click();
  await item().getByRole('button', { name: '이 문장으로 교체' }).click();
  await expect(page.getByTestId('examples-notice')).toContainText('제안 문장으로 교체했습니다');
  await expect(item().getByTestId('review-badge')).toHaveText('검수 통과');
  await item().getByText('AI 검수 내용').click();
  await expect(item().getByTestId('review-previous')).toContainText('Nous voyons flou de loin nos collations au travail.');
  const row = db.table('roleplay_examples').find((r) => r.id === 'ex-bad')!;
  expect(row.text_fr).toBe('Je vois flou de loin sans mes lunettes.');
  expect(row.listen_count).toBe(5);
  expect(db.table('roleplay_examples')).toHaveLength(3);
});

test('generation reports kept / regenerated / shortfall and topic fit; comparison card shows the new fields', async ({ page, db }) => {
  db.handlers.examples = (body) => {
    expect(body.level).toBe('B2');
    const rows = [
      { text_fr: 'Si je ne mets pas mes lunettes, je vois flou de loin.', text_ko: '안경을 안 쓰면 멀리 있는 게 흐릿해요.', structure: 'si + présent, présent', level: 'B2', review_status: 'pass', review: review('pass'), details: { expression_span: 'vois flou de loin' } },
      {
        kind: 'contrast',
        text_fr: 'Je vois trouble depuis ce matin.',
        text_ko: '오늘 아침부터 눈앞이 뿌옇다.',
        structure: 'voir trouble',
        usage_ko: '눈앞 전체가 흐릴 때',
        difference_ko: '거리와 상관없이 흐림',
        register_ko: '일상',
        topic: 'voir flou / voir trouble',
        review_status: 'pass',
        review: review('pass'),
        details: { expression_fr: 'voir trouble', meaning_ko: '흐리게 보이다', common_error_ko: '“voir troublé” (X)', variety: 'both' },
      },
    ].map((r) => ({ kind: 'application', source_type: 'ai', key_expression_id: body.keyExpressionId, ...r }));
    db.seed('roleplay_examples', rows);
    return {
      examples: db.table('roleplay_examples').slice(-rows.length),
      meta: { requested: 5, kept: 1, shortfall: 4, regenerations: 3, rejected: 6, rejected_summary: '의미 오류 2, 부자연스러운 표현 4', contrast_dropped: 1, ai_calls: 8, duration_ms: 61234, topic_fit: { fits: false, reason_ko: '금융 상황에서는 시력 표현이 자연스럽지 않아 병원 상황으로 바꿨습니다.' }, profile: null },
    };
  };
  await page.getByLabel('난이도').first().selectOption('B2');
  await page.getByRole('button', { name: '비교 카드 포함 생성' }).first().click();
  const notice = page.getByTestId('generation-notice');
  await expect(notice).toContainText('검수 통과 1/5개 저장 · 재생성 3회 · 제외 6개 (의미 오류 2, 부자연스러운 표현 4) · 비교 카드 문장 1개 제외 · AI 호출 8회, 61.2초');
  await expect(notice).toContainText('4개가 부족합니다');
  await expect(notice).toContainText('금융 상황에서는');
  const card = page.getByTestId('contrast-card');
  await expect(card).toContainText('voir trouble');
  await expect(card).toContainText('흐리게 보이다');
  await expect(card).toContainText('자주 하는 오류: “voir troublé” (X)');
  await expect(card).toContainText('상황: 눈앞 전체가 흐릴 때');
});
