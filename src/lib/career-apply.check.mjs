// 지원서 검증 규칙 자체 점검 — 실행: node src/lib/career-apply.check.mjs (의존성 없음)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAREER_CONSENT_ACCEPTED, CAREER_CONSENT_VERSION, CAREER_ONLINE_APPLY_OPEN, checkFile, checkFileName, detectFileType, formatBytes, isPhone, isEmail, isHttpsUrl, NO_REQUEST, requestAfterResponse, requestForSubmit, requestIdAction, validateApplication } from './career-apply.mjs';

const MB = 1_000_000; // 1000 단위
const f = (name, size, type = '') => ({ name, size, type });

assert.ok(isPhone('010-1234-5678') && isPhone('01012345678') && isPhone('02-123-4567') && isPhone('+82 10 1234 5678'));
assert.ok(!isPhone('1234') && !isPhone('010-1234-567a') && !isPhone('010-12'));
assert.ok(isEmail('a@b.co') && !isEmail('a@b') && !isEmail('a b@c.com') && !isEmail('a@.com'));
assert.ok(isHttpsUrl('https://behance.net/x') && !isHttpsUrl('http://behance.net/x') && !isHttpsUrl('behance.net/x') && !isHttpsUrl('javascript:alert(1)'));
assert.ok(!isEmail('a"b@c.com') && !isEmail('a@b.com\r\nBcc: x@y.z'));

assert.equal(checkFile('resume', f('cv.pdf', MB, 'application/pdf')), '');
assert.equal(formatBytes(3 * MB), '3MB');
assert.equal(formatBytes(2.5 * MB), '2.5MB');
assert.equal(formatBytes(50000), '50KB');
assert.equal(formatBytes(3_600_021), '3.6MB', '탐색기 표기와 같은 1000 단위');
assert.equal(checkFileName('cv.exe.pdf').length > 0, true);
assert.equal(checkFileName('홍길동_이력서_v2.final.pdf'), '', '위험하지 않은 중간 점은 허용');
assert.equal(detectFileType(Buffer.from('%PDF-1.7')), 'pdf');
assert.equal(detectFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg');
assert.equal(detectFileType(Buffer.from('PK\x03\x04')), '');
assert.match(checkFile('resume', f('cv.docx', MB)), /PDF 파일만/);
assert.match(checkFile('resume', f('cv.pdf.exe', MB)), /PDF 파일만/);
assert.match(checkFile('resume', f('cv.pdf', MB, 'image/png')), /PDF 파일만/);
assert.match(checkFile('resume', f('cv.pdf', 3 * MB + 1)), /최대 3MB/);
assert.match(checkFile('resume', f('cv.pdf', 0)), /빈 파일/);
assert.equal(checkFile('portfolio', f('p.JPG', MB, 'image/jpeg')), '');
assert.match(checkFile('portfolio', f('p.gif', MB)), /PDF, PNG, JPG 파일만/);
assert.match(checkFile('portfolio', f('p.pdf', 2 * MB), f('cv.pdf', 2 * MB + 1)), /합계가 4MB/);

const ok = {
  name: '홍길동', phone: '010-0000-0000', email: 'test@example.com', region: '', position: 'designer',
  positions: ['designer'], resume: f('cv.pdf', MB), portfolio: null, portfolioUrl: '', consent: true,
};
assert.deepEqual(validateApplication(ok), {}, '포트폴리오 파일·링크 없이도 통과');
assert.deepEqual(Object.keys(validateApplication({ ...ok, name: ' ', phone: '', email: '', position: '', resume: null, consent: false })).sort(),
  ['consent', 'email', 'name', 'phone', 'position', 'resume']);
assert.ok(validateApplication({ ...ok, position: 'closed-job' }).position, '채용 중이 아닌 직무 거부');
assert.ok(validateApplication({ ...ok, portfolioUrl: 'notaurl' }).portfolioUrl);
assert.ok(validateApplication({ ...ok, name: '홍\n길동' }).name, '줄바꿈 거부');
const big = validateApplication({ ...ok, resume: f('cv.pdf', 2.5 * MB), portfolio: f('p.pdf', 2 * MB) });
assert.ok(!big.resume && big.portfolio, '합산 초과는 포트폴리오에만 표시');

// 거주 지역 — 시·구까지만 (숫자가 들어간 상세 주소 거부)
assert.ok(!validateApplication({ ...ok, region: '서울특별시 강남구' }).region);
assert.ok(validateApplication({ ...ok, region: '서울시 강남구 테헤란로 123' }).region);
assert.ok(validateApplication({ ...ok, region: '가'.repeat(31) }).region);

// 동의 문구 판 — 현재 판만 받는다
assert.deepEqual(CAREER_CONSENT_ACCEPTED, [CAREER_CONSENT_VERSION]);
// 운영 접수는 아직 열지 않는다 — 열 때 이 단언과 서버 운영 모드를 함께 바꾼다
assert.equal(CAREER_ONLINE_APPLY_OPEN, false);

// 응답별 요청 ID 처리 — 발송됐을 수 있으면 자동으로 새 ID 를 만들지 않는다
for (const c of ['send_failed', 'send_unknown', 'network_error', 'in_progress']) assert.equal(requestIdAction(c), 'keep', c);
for (const c of ['request_id_reused', 'request_expired']) assert.equal(requestIdAction(c), 'ask', c);
assert.equal(requestIdAction('send_rejected'), 'renew');
for (const c of ['invalid', 'disabled', 'too_large', 'rate_limited', 'unavailable', 'consent_outdated', 'bad_request', 'forbidden']) assert.equal(requestIdAction(c), 'free', c);
for (const c of ['', 'whatever', 'internal_error']) assert.equal(requestIdAction(c), 'keep', `모르는 코드 ${JSON.stringify(c)} 는 결과 불명`);

// ─── 요청 상태 — Codex N1 재현 시나리오 ───
{
  let n = 0;
  const fresh = () => ({ requestId: `id-${++n}`, submittedAt: 1000 * n });
  const A = 'snapshot-A', B = 'snapshot-B';
  const first = () => requestForSubmit(NO_REQUEST, A, fresh);

  // ① 전송 중 입력 수정 → 504(send_unknown). 입력 이벤트는 상태를 바꾸지 않으므로 응답 뒤에도 같은 요청 — 수정본 재시도도 같은 ID·시각
  let s = first();
  s = requestAfterResponse(s, { ok: false, code: 'send_unknown' });
  let r = requestForSubmit(s, B, fresh);
  assert.deepEqual([r.requestId, r.submittedAt, r.unsure], ['id-1', 1000, true], '① 504 뒤 수정본 재시도');

  // ② 결과 불명 → 재시도 → 429(rate_limited). 429 는 발송 전 단계라 '불명' 상태를 풀지 않는다
  s = requestAfterResponse(r, { ok: false, code: 'rate_limited' });
  assert.equal(s.unsure, true, '② 429 가 불명 상태를 지우지 않음');
  r = requestForSubmit(s, A, fresh);
  assert.deepEqual([r.requestId, r.submittedAt], ['id-1', 1000], '② 429 뒤에도 같은 ID');
  // 400·422·503 같은 다른 '발송 전' 응답도 마찬가지
  for (const code of ['invalid', 'bad_request', 'unavailable', 'consent_outdated', 'send_rejected']) {
    assert.equal(requestForSubmit(requestAfterResponse(s, { ok: false, code }), B, fresh).requestId, 'id-1', code);
  }

  // ③ 결과 불명 → 규격 외 JSON 502({error:'x'} — code 없음) → 불명 유지
  s = requestAfterResponse(first(), { ok: false, code: '' });
  assert.equal(s.unsure, true, '③ 규격 외 응답은 결과 불명');
  assert.equal(requestForSubmit(s, B, fresh).requestId, s.requestId, '③ 같은 ID');

  // 확실한 상태: 같은 내용이면 같은 ID(중복 클릭·재제출 → 서버가 duplicate), 내용이 바뀌면 새 ID
  s = requestAfterResponse(first(), { ok: true, code: '' });
  assert.equal(requestForSubmit(s, A, fresh).requestId, s.requestId);
  assert.notEqual(requestForSubmit(s, B, fresh).requestId, s.requestId);
  // 불명 뒤 수정본이 접수되면(ok) 그 수정본이 기준 — 같은 수정본 재제출은 같은 ID
  s = requestAfterResponse(requestForSubmit(requestAfterResponse(first(), { ok: false, code: 'send_unknown' }), B, fresh), { ok: true, code: '' });
  assert.equal(requestForSubmit(s, B, fresh).requestId, s.requestId, '접수된 수정본 기준');
  // 발송 거부가 확실하고 이전 시도도 확실하면 새 ID, 검증 오류(free)는 상태 유지
  assert.deepEqual(requestAfterResponse(first(), { ok: false, code: 'send_rejected' }), NO_REQUEST);
  s = first();
  assert.deepEqual(requestAfterResponse(s, { ok: false, code: 'invalid' }), s);
}
// 지원서 동의 문구와 개인정보처리방침의 채용 보유·파기 정책이 같은 내용인지 (한쪽만 바뀌는 것 방지)
{
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const policy = read('../content/legal/privacy.md');
  const form = read('../pages/career/apply.astro');
  for (const s of ['채용 전형 종료 후', '최대 6개월', '지체 없이 파기', '인재풀', '보존 의무', '채용 담당자']) {
    assert.ok(policy.includes(s) && form.includes(s), `처리방침·지원서 모두에 "${s}"`);
  }
  assert.ok(!/draft|초안|미확정/.test(CAREER_CONSENT_VERSION) && !form.includes('미확정'), '동의 판·화면에 초안 표시 없음');
  // 운영 접수를 여는 커밋에서는 처리방침 시행일(제13조)이 실제 날짜여야 한다 — 자리표시가 남아 있으면 이 점검이 실패한다
  if (CAREER_ONLINE_APPLY_OPEN) assert.ok(!/\[YYYY/.test(policy), '개인정보처리방침 시행일(제13조)을 정식 배포일로 채운 뒤 접수를 연다');
}
console.log('career-apply: all checks passed');
