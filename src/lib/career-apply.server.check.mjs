// 채용 지원 API 서버 로직 점검 — 실행: node src/lib/career-apply.server.check.mjs (의존성·네트워크 없음)
// Resend 는 가짜 send 함수로 바꿔 끼운다. 실제 API 키·실제 메일을 쓰지 않는다. 모든 지원자 정보는 가상값이다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { CAREER_LIVE_RECIPIENT, CAREER_TEST_RECIPIENT, CAREER_TEST_TOKEN_HEADER, RESEND_SANDBOX_SENDER, SUBMIT_WINDOW_MS, buildCareerEmail, checkMailConfig, createCareerApplyHandler, resolveMode, testAccess } from './career-apply.server.mjs';
import { CAREER_CONSENT_VERSION, CAREER_ONLINE_APPLY_OPEN } from './career-apply.mjs';
import { _test as inspectInternals, inspectFileStructure } from './career-file-inspect.server.mjs';

const POSITIONS = [
  { id: 'business-operations', title: '경영지원 매니저', titleEn: 'Business Operations Manager', status: 'open' },
  { id: 'marketing', title: '홍보·마케팅 매니저', titleEn: 'Marketing & Communications Manager', status: 'open' },
  { id: 'designer', title: '디자이너', titleEn: 'Brand & Content Designer', status: 'open' },
  { id: 'closed-job', title: '마감 직무', titleEn: 'Closed', status: 'closed' },
];
// test 모드 접근 토큰 (가상값) — 미리보기에서 실제 발송은 이 토큰을 가진 요청만
const TEST_TOKEN = 'local-check-token-0123456789abcdefghij';
const TEST_ENV = {
  CAREER_MODE: 'test',
  CAREER_TEST_TOKEN: TEST_TOKEN,
  QUOTE_FROM: 'RoboSEasy <noreply@roboseasy.ai>', // 문의 API 와 같은 발신 변수 (가상값)
  RESEND_API_KEY: 're_dummy_key_for_local_tests', // 가짜 값 — send 가 가짜라 쓰이지 않는다
};
const ORIGIN = 'http://localhost:3003';
const PII = ['테스트지원자', '010-0000-0000', 'applicant@example.com', 'cv.pdf', 'portfolio.png'];

// 구조 검사를 통과하는 최소 형식의 가짜 파일 (내용은 의미 없음)
// PDF: 객체 1개 + body + 공백 채움 + 그 객체를 가리키는 xref 표. body 는 latin1 문자열(바이너리 가능)
const pdfBytes = (n, body = '') => {
  const head = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${body}\n`;
  const tail = (at) => `xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  const at = Math.max(head.length, n - tail(n).length);
  return Buffer.from(head + ' '.repeat(at - head.length) + tail(at), 'latin1');
};
// PDF 1.5+: xref 표 대신 xref 스트림(2 0 obj, /Type /XRef). extra 는 사전에 덧붙일 항목, body 는 그 앞에 넣을 객체
const xrefStmPdf = (extra = '', body = '') => {
  const head = `%PDF-1.5\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${body}\n`;
  const at = head.length;
  const rows = Buffer.from([0, 0, 0, 255, 1, 0, 9, 0, 1, at >> 8, at & 255, 0]).toString('latin1'); // W [1 2 1]
  return `${head}2 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Root 1 0 R${extra} /Length ${rows.length} >>\nstream\n${rows}\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`;
};
// 객체 스트림(ObjStm) — 압축된 객체 안에 내용을 숨긴 PDF
const objStm = (inner, filter = '/FlateDecode') => {
  const data = deflateSync(Buffer.from(`3 0 ${inner}`, 'latin1')).toString('latin1');
  return `2 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter ${filter} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj`;
};
const chunk = (type, data) => {
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(inspectInternals.crc32(td));
  return Buffer.concat([len, td, crc]);
};
const ihdr = Buffer.from([0, 0, 0, 10, 0, 0, 0, 10, 8, 2, 0, 0, 0]); // 10x10 RGB
const pngBytes = (n) => Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', Buffer.alloc(Math.max(1, n - 57))), chunk('IEND', Buffer.alloc(0)),
]);
// JPEG: SOI, APP0, SOF0, SOS, 스캔 데이터, EOI
const seg = (m, data) => { const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(data.length + 2, 2); return Buffer.concat([h, data]); };
const jpegBytes = () => Buffer.concat([
  Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
  seg(0xc0, Buffer.from([8, 0, 10, 0, 10, 1, 1, 0x11, 0])), seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
  Buffer.alloc(200, 0x55), Buffer.from([0xff, 0xd9]),
]);
const file = (bytes, name, type) => new File([bytes], name, { type });
const resumePdf = (n = 50_000) => file(pdfBytes(n), 'cv.pdf', 'application/pdf');

// 브라우저는 같은 요청 ID 에 늘 같은 최초 제출 시각을 보낸다 — 기본값도 실행 내내 고정
const RUN_STARTED = String(Date.now());
function form(over = {}) {
  const v = {
    position: 'designer', name: '테스트지원자', phone: '010-0000-0000', email: 'applicant@example.com',
    region: '', portfolioUrl: '', consent: 'true', consentVersion: CAREER_CONSENT_VERSION,
    requestId: randomUUID(), submittedAt: RUN_STARTED, website: '', resume: resumePdf(), ...over,
  };
  const fd = new FormData();
  for (const [k, val] of Object.entries(v)) if (val !== undefined) fd.append(k, val);
  return fd;
}
const AUTH = { [CAREER_TEST_TOKEN_HEADER]: TEST_TOKEN };
// 기본으로 테스트 토큰을 붙인다 (live·mock 은 토큰과 무관). 토큰 없는 요청은 headers 로 덮어 시험한다
const post = (body, headers = {}) =>
  new Request(`${ORIGIN}/api/career-apply`, { method: 'POST', body, headers: { origin: ORIGIN, ...AUTH, ...headers } });
const get = (headers = AUTH) => new Request(`${ORIGIN}/api/career-apply`, { headers });

function setup({ env = TEST_ENV, context = 'local', sendImpl, rateLimit, now, sendCap, sendTimeoutMs, modeOf } = {}) {
  const calls = [];
  const send = async (payload, options) => {
    calls.push({ payload, options });
    return sendImpl ? sendImpl(payload, options) : { data: { id: 'email_mock_1' }, error: null };
  };
  const h = createCareerApplyHandler({ getPositions: async () => POSITIONS, send, ...(rateLimit && { rateLimit }), ...(now && { now }), ...(sendCap && { sendCap }), ...(sendTimeoutMs && { sendTimeoutMs }), ...(modeOf && { modeOf }) });
  const submit = async (req, ip = '127.0.0.1') => {
    const res = await h.submit(req, { env, deployContext: context, ip });
    return { res, body: await res.json() };
  };
  return { h, calls, submit };
}

// console.error 로 개인정보가 새지 않는지 확인하기 위해 가로챈다
const logged = [];
const origError = console.error;
const origInfo = console.info;
console.error = console.info = (...a) => logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));

let n = 0;
const test = async (name, fn) => {
  try {
    await fn();
    n++;
  } catch (e) {
    console.error = origError;
    console.info = origInfo;
    console.error(`✗ ${name}`);
    throw e;
  }
};

// ─── 모드 ───
await test('모드 판정', () => {
  assert.equal(resolveMode(undefined, 'local'), 'disabled');
  assert.equal(resolveMode('', 'local'), 'disabled');
  assert.equal(resolveMode('unknown', 'local'), 'disabled', '알 수 없는 값은 차단');
  assert.equal(resolveMode(' TEST ', 'local'), 'test');
  assert.equal(resolveMode('mock', 'deploy-preview'), 'mock');
  assert.equal(resolveMode('test', 'production'), 'disabled', 'production 에서는 항상 차단');
  assert.equal(resolveMode('test', ''), 'disabled', '컨텍스트를 모르면 차단');
});

await test('발송 설정 검사 — 문의와 같은 QUOTE_FROM, test 수신자는 khs0521 고정', () => {
  const problem = (env, ctx = 'local') => checkMailConfig(env, ctx).problem;
  assert.deepEqual(checkMailConfig(TEST_ENV, 'deploy-preview'), { problem: '', from: TEST_ENV.QUOTE_FROM, to: CAREER_TEST_RECIPIENT });
  assert.equal(checkMailConfig({ ...TEST_ENV, QUOTE_FROM: 'contact@roboseasy.ai' }, 'deploy-preview').problem, '', '표시 이름 없는 다른 회사 주소도 허용');
  assert.match(problem({ ...TEST_ENV, RESEND_API_KEY: '' }), /RESEND_API_KEY/);
  // 수신자는 환경변수로 바뀌지 않는다 — 문의 수신자(QUOTE_TO)·CAREER_TO 가 있어도 khs0521
  for (const extra of [{ QUOTE_TO: 'admin@roboseasy.ai' }, { CAREER_TO: 'someone@example.com' }, { QUOTE_TO: 'a@example.com', CAREER_TO: 'b@example.com' }]) {
    assert.equal(checkMailConfig({ ...TEST_ENV, ...extra }, 'deploy-preview').to, CAREER_TEST_RECIPIENT, JSON.stringify(extra));
  }
  for (const from of ['', 'Evil <noreply@evil.com>', 'a <noreply@roboseasy.ai>\r\nBcc: x@y.z', 'noreply@roboseasy.ai.evil.com', 'noreply@roboseasy.ai, x@evil.com', 'not-an-email']) {
    assert.match(problem({ ...TEST_ENV, QUOTE_FROM: from }), /QUOTE_FROM/, JSON.stringify(from));
  }
  const { QUOTE_FROM: _, ...noFrom } = TEST_ENV;
  assert.match(problem(noFrom), /QUOTE_FROM/, '없으면 다른 값으로 대체하지 않음');
  assert.match(problem({ ...noFrom, CAREER_FROM: 'noreply@roboseasy.ai' }), /QUOTE_FROM/, 'CAREER_FROM 은 대체 발신이 아님');
});

await test('GET 은 모드와 서버 시각만 알려준다', async () => {
  const { h } = setup({ now: () => 1_765_000_000_000 });
  const r = await h.status({ env: TEST_ENV, deployContext: 'local', request: get() });
  assert.deepEqual(await r.json(), { ok: true, mode: 'test', serverTime: 1_765_000_000_000 });
  assert.match(r.headers.get('cache-control'), /no-store/);
  const bad = await h.status({ env: { ...TEST_ENV, RESEND_API_KEY: '' }, deployContext: 'local', request: get() });
  assert.equal((await bad.json()).mode, 'disabled', '설정이 빠진 test 는 disabled 로 알린다');
});

await test('test 모드 접근 인증 — 토큰이 맞는 요청만 test, 나머지는 disabled 와 같게', async () => {
  assert.equal(testAccess(TEST_ENV, TEST_TOKEN), 'ok');
  for (const bad of [undefined, null, '', 'wrong', TEST_TOKEN.slice(0, -1), `${TEST_TOKEN}x`, ` ${TEST_TOKEN}`]) assert.equal(testAccess(TEST_ENV, bad), 'denied', JSON.stringify(bad));
  for (const t of [undefined, '', 'short-token', 'a'.repeat(31), `${'a'.repeat(20)} ${'b'.repeat(20)}`, 'ㄱ'.repeat(40)]) {
    assert.equal(testAccess({ ...TEST_ENV, CAREER_TEST_TOKEN: t }, t), 'unconfigured', `서버 토큰 ${JSON.stringify(t)} — 같은 값을 보내도 열리지 않음`);
  }
  for (const ctx of ['local', 'deploy-preview', 'branch-deploy']) {
    for (const [label, headers] of [['토큰 없음', {}], ['틀린 토큰', { [CAREER_TEST_TOKEN_HEADER]: 'x'.repeat(40) }]]) {
      const { h, calls, submit } = setup({ context: ctx });
      assert.equal((await (await h.status({ env: TEST_ENV, deployContext: ctx, request: get(headers) })).json()).mode, 'disabled', `${ctx} GET ${label}`);
      const r = await submit(post(form(), { [CAREER_TEST_TOKEN_HEADER]: '', ...headers }));
      assert.equal(r.res.status, 503, `${ctx} POST ${label}`);
      assert.equal(r.body.code, 'disabled');
      assert.equal(calls.length, 0, '발송 없음');
    }
    const ok = setup({ context: ctx });
    assert.equal((await (await ok.h.status({ env: TEST_ENV, deployContext: ctx, request: get() })).json()).mode, 'test', ctx);
    assert.equal((await ok.submit(post(form()))).res.status, 200, ctx);
    assert.equal(ok.calls.length, 1);
    assert.deepEqual(ok.calls[0].payload.to, [CAREER_TEST_RECIPIENT]);
  }
  // 서버에 토큰 설정이 없으면 미리보기 test 는 아무도 열 수 없다 (로그에는 변수 이름만)
  const { CAREER_TEST_TOKEN: _t, ...noToken } = TEST_ENV;
  const nt = setup({ env: noToken, context: 'deploy-preview' });
  const before = logged.length;
  assert.equal((await (await nt.h.status({ env: noToken, deployContext: 'deploy-preview', request: get() })).json()).mode, 'disabled');
  assert.equal((await nt.submit(post(form()))).body.code, 'disabled');
  assert.equal(nt.calls.length, 0);
  assert.ok(logged.slice(before).some((l) => l.includes('CAREER_TEST_TOKEN')), '설정 오류는 변수 이름으로 기록');
  // mock(발송 없음)은 토큰 없이도 동작, production 은 토큰이 있어도 test 불가
  assert.equal((await (await setup().h.status({ env: { ...noToken, CAREER_MODE: 'mock' }, deployContext: 'deploy-preview', request: get({}) })).json()).mode, 'mock');
  const prod = setup({ context: 'production' });
  assert.equal((await (await prod.h.status({ env: TEST_ENV, deployContext: 'production', request: get() })).json()).mode, 'disabled');
  assert.equal((await prod.submit(post(form()))).res.status, 503);
  assert.equal(prod.calls.length, 0);
});

// ─── 정상 요청 ───
await test('이력서만 첨부 (test 모드, 가짜 Resend)', async () => {
  const { calls, submit } = setup();
  const { res, body } = await submit(post(form()));
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.deepEqual(body, { ok: true, mode: 'test', accepted: true, emailId: 'email_mock_1' }, '요청 접수(accepted) — 배달 완료(delivered)라고 하지 않는다');
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.equal(calls.length, 1);
  const { payload, options } = calls[0];
  assert.deepEqual(payload.to, [CAREER_TEST_RECIPIENT]);
  assert.equal(payload.from, TEST_ENV.QUOTE_FROM);
  assert.equal(payload.replyTo, 'applicant@example.com');
  assert.equal(payload.subject, '[테스트] [RoboSEasy 채용] 디자이너 - 테스트지원자');
  assert.equal(payload.attachments.length, 1);
  assert.equal(payload.attachments[0].filename, '이력서_테스트지원자.pdf');
  assert.equal(payload.attachments[0].contentType, 'application/pdf');
  assert.equal(Buffer.from(payload.attachments[0].content, 'base64').subarray(0, 5).toString(), '%PDF-');
  assert.match(options.idempotencyKey, /^career-apply\/test\/[0-9a-f-]{36}$/);
  assert.match(payload.html, /미입력/, '거주 지역 미입력 표시');
  assert.match(payload.html, /미제출/, '포트폴리오 링크 미제출 표시');
  assert.match(payload.text, /지원 직무: 디자이너/);
  assert.ok(!/<img|<script|https?:\/\/(?!roboseasy)/i.test(payload.html.replace(/mailto:[^"]+/g, '')), '외부 이미지·스크립트·외부 링크 없음');
});

await test('이력서 + 포트폴리오 파일', async () => {
  const { calls, submit } = setup();
  const { res } = await submit(post(form({ portfolio: file(pngBytes(500_000), 'portfolio.png', 'image/png') })));
  assert.equal(res.status, 200);
  const att = calls[0].payload.attachments;
  assert.deepEqual(att.map((a) => [a.filename, a.contentType]), [['이력서_테스트지원자.pdf', 'application/pdf'], ['포트폴리오_테스트지원자.png', 'image/png']]);
});

await test('이력서 + 포트폴리오 링크, 거주 지역 입력', async () => {
  const { calls, submit } = setup();
  const { res } = await submit(post(form({ portfolioUrl: 'https://example.com/portfolio?a=1&b=2', region: '서울시 관악구' })));
  assert.equal(res.status, 200);
  assert.match(calls[0].payload.html, /href="https:\/\/example\.com\/portfolio\?a=1&amp;b=2"/);
  assert.match(calls[0].payload.html, /서울시 관악구/);
});

await test('직무 3개 각각 — 직무명은 서버 콘텐츠에서', async () => {
  for (const p of POSITIONS.filter((x) => x.status === 'open')) {
    const { calls, submit } = setup();
    const { res } = await submit(post(form({ position: p.id })));
    assert.equal(res.status, 200, p.id);
    assert.ok(calls[0].payload.subject.includes(`] ${p.title} - `), p.id);
  }
});

await test('mock 모드는 발송하지 않는다', async () => {
  const { calls, submit } = setup({ env: { CAREER_MODE: 'mock' } });
  const { res, body } = await submit(post(form()));
  assert.equal(res.status, 200);
  assert.deepEqual(body, { ok: true, mode: 'mock', accepted: false });
  assert.equal(calls.length, 0);
});

// ─── 차단 ───
await test('disabled 모드 직접 호출 — 본문을 읽지 않고 거부', async () => {
  const cases = [[{}, 'local'], [{ CAREER_MODE: 'disabled' }, 'local'], [{ CAREER_MODE: 'live' }, 'local'], ...(CAREER_ONLINE_APPLY_OPEN ? [] : [[{ ...TEST_ENV, CAREER_MODE: 'live' }, 'production']]), [TEST_ENV, 'production'], [TEST_ENV, '']];
  for (const [env, deployContext] of cases) {
    const { calls, h } = setup({ env });
    const req = post(form());
    const res = await h.submit(req, { env, deployContext, ip: '1.1.1.1' });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'disabled');
    assert.equal(req.bodyUsed, false, '본문 미사용');
    assert.equal(calls.length, 0);
  }
});

await test('환경변수 누락 — 발송 중단', async () => {
  for (const missing of ['RESEND_API_KEY', 'QUOTE_FROM']) {
    const env = { ...TEST_ENV, [missing]: '' };
    const { calls, submit } = setup({ env });
    const { res, body } = await submit(post(form()));
    assert.equal(res.status, 503, missing);
    assert.equal(body.code, 'unavailable');
    assert.equal(calls.length, 0);
    assert.ok(!JSON.stringify(body).includes(missing), '응답에 내부 설정 이름 노출 안 함');
  }
});

await test('수신자 변경 시도 — 요청 항목으로도, 환경변수로도 불가', async () => {
  const { calls, submit } = setup();
  for (const extra of ['to', 'from', 'replyTo', 'cc', 'mode', 'CAREER_TO', 'QUOTE_TO', 'QUOTE_FROM']) {
    const fd = form();
    fd.append(extra, 'attacker@example.com');
    const { res, body } = await submit(post(fd));
    assert.equal(res.status, 400, extra);
    assert.equal(body.code, 'bad_request');
  }
  assert.equal(calls.length, 0);
  // 환경변수에 다른 수신자가 있어도 test 는 khs0521 로만 보낸다
  const other = setup({ env: { ...TEST_ENV, CAREER_TO: 'attacker@example.com', QUOTE_TO: 'admin@roboseasy.ai' } });
  assert.equal((await other.submit(post(form()))).res.status, 200);
  assert.deepEqual(other.calls.map((c) => c.payload.to), [[CAREER_TEST_RECIPIENT]]);
});

await test('잘못된 Content-Type', async () => {
  const { submit } = setup();
  const req = new Request(`${ORIGIN}/api/career-apply`, { method: 'POST', body: JSON.stringify({ name: 'x' }), headers: { origin: ORIGIN, ...AUTH, 'content-type': 'application/json' } });
  const { res, body } = await submit(req);
  assert.equal(res.status, 415);
  assert.equal(body.code, 'unsupported_media_type');
});

await test('다른 출처에서 온 요청', async () => {
  const { submit } = setup();
  assert.equal((await submit(post(form(), { origin: 'https://evil.example' }))).res.status, 403);
});

await test('요청 본문 크기 — Content-Length 로 파싱 전 거부, 스트림도 상한에서 중단', async () => {
  const { submit } = setup();
  const big = new Request(`${ORIGIN}/api/career-apply`, {
    method: 'POST', body: 'x', headers: { origin: ORIGIN, ...AUTH, 'content-type': 'multipart/form-data; boundary=abc', 'content-length': '5000000' },
  });
  assert.equal((await submit(big)).res.status, 413);
  const streamed = post(form({ resume: resumePdf(2_900_000), portfolio: file(pdfBytes(1_400_000), 'p.pdf', 'application/pdf') }));
  const { res, body } = await submit(streamed);
  assert.equal(res.status, 413, '합계 4.3MB 본문은 4.2MB 요청 상한 초과');
  assert.equal(body.code, 'too_large');
});

await test('구조 이상 — 중복 항목, 텍스트/파일 뒤바뀜, 요청 ID 없음, 깨진 본문', async () => {
  const { submit } = setup();
  const dup = form();
  dup.append('name', '두번째');
  assert.equal((await submit(post(dup))).res.status, 400);
  const twoResumes = form();
  twoResumes.append('resume', resumePdf());
  assert.equal((await submit(post(twoResumes))).res.status, 400, '이력서 2개');
  assert.equal((await submit(post(form({ name: file(Buffer.from('x'), 'n.txt', 'text/plain') })))).res.status, 400);
  assert.equal((await submit(post(form({ resume: 'not-a-file' })))).res.status, 400);
  assert.equal((await submit(post(form({ requestId: 'abc' })))).res.status, 400);
  assert.equal((await submit(post(form({ requestId: undefined })))).res.status, 400);
  const broken = new Request(`${ORIGIN}/api/career-apply`, { method: 'POST', body: '--abc\r\ngarbage', headers: { origin: ORIGIN, ...AUTH, 'content-type': 'multipart/form-data; boundary=abc' } });
  assert.equal((await submit(broken)).res.status, 400);
});

await test('허니팟', async () => {
  const { calls, submit } = setup();
  const { res, body } = await submit(post(form({ website: 'http://spam.example' })));
  assert.equal(res.status, 400);
  assert.equal(body.code, 'rejected');
  assert.equal(calls.length, 0);
});

// ─── 값 검증 (422 + 항목별 오류) ───
const expectInvalid = async (over, field, pattern) => {
  const { calls, submit } = setup();
  const { res, body } = await submit(post(form(over)));
  assert.equal(res.status, 422, `${field}: ${JSON.stringify(body)}`);
  assert.equal(body.code, 'invalid');
  assert.ok(body.fields[field], `${field} 오류 없음: ${JSON.stringify(body.fields)}`);
  if (pattern) assert.match(body.fields[field], pattern);
  assert.equal(calls.length, 0);
};

await test('필수값 누락', async () => {
  await expectInvalid({ name: '' }, 'name');
  await expectInvalid({ phone: '   ' }, 'phone');
  await expectInvalid({ email: undefined }, 'email');
  await expectInvalid({ position: '' }, 'position');
  await expectInvalid({ resume: undefined }, 'resume');
  await expectInvalid({ consent: undefined }, 'consent');
  await expectInvalid({ consent: 'false' }, 'consent');
  await expectInvalid({ consent: 'on' }, 'consent');
});

await test('형식 오류', async () => {
  await expectInvalid({ email: 'applicant@example' }, 'email');
  await expectInvalid({ email: 'a"b@example.com' }, 'email');
  await expectInvalid({ phone: '010-12' }, 'phone');
  await expectInvalid({ phone: '010-0000-0000-0000-0000' }, 'phone');
  await expectInvalid({ portfolioUrl: 'http://example.com' }, 'portfolioUrl', /https/);
  await expectInvalid({ portfolioUrl: 'javascript:alert(1)' }, 'portfolioUrl');
  await expectInvalid({ portfolioUrl: 'https://user:pass@example.com' }, 'portfolioUrl');
  await expectInvalid({ name: 'x'.repeat(51) }, 'name');
  await expectInvalid({ region: '서'.repeat(31) }, 'region');
  await expectInvalid({ region: '서울시 강남구 테헤란로 123' }, 'region', /시·구까지만/);
  await expectInvalid({ region: '서울 101동 ２호' }, 'region', /시·구까지만/);
});

await test('직무 — 없는 직무, 마감 직무, 잘못된 ID', async () => {
  await expectInvalid({ position: 'ceo' }, 'position');
  await expectInvalid({ position: 'closed-job' }, 'position');
  await expectInvalid({ position: '../designer' }, 'position');
});

await test('제어문자·줄바꿈 — 헤더 인젝션 시도', async () => {
  await expectInvalid({ name: '테스트\r\nBcc: attacker@example.com' }, 'name');
  await expectInvalid({ email: 'applicant@example.com\r\nBcc: attacker@example.com' }, 'email');
  await expectInvalid({ region: '서울\u0000' }, 'region');
  await expectInvalid({ name: '테스트\u202e' }, 'name');
});

await test('파일 — 빈 파일, 형식, 시그니처, 크기, 이름', async () => {
  await expectInvalid({ resume: file(Buffer.alloc(0), 'cv.pdf', 'application/pdf') }, 'resume', /빈 파일/);
  await expectInvalid({ resume: file(Buffer.from('docx'), 'cv.docx', '') }, 'resume', /PDF 파일만/);
  await expectInvalid({ resume: file(pngBytes(1000), 'cv.pdf', 'application/pdf') }, 'resume', /실제 내용/);
  await expectInvalid({ resume: file(Buffer.from('MZ\x90\x00 not a pdf'), 'cv.pdf', 'application/pdf') }, 'resume', /실제 내용/);
  await expectInvalid({ resume: file(pdfBytes(1000), 'cv.pdf', 'application/x-msdownload') }, 'resume', /PDF 파일만/);
  await expectInvalid({ portfolio: file(pdfBytes(1000), 'p.png', 'image/png') }, 'portfolio', /실제 내용/);
  await expectInvalid({ portfolio: file(Buffer.from('GIF89a'), 'p.gif', 'image/gif') }, 'portfolio');
  await expectInvalid({ resume: resumePdf(3_000_001) }, 'resume', /최대 3MB/);
  await expectInvalid({ resume: resumePdf(2_500_000), portfolio: file(pngBytes(1_600_000), 'p.png', 'image/png') }, 'portfolio', /합계가 4MB/);
  await expectInvalid({ resume: file(pdfBytes(1000), 'cv.exe.pdf', 'application/pdf') }, 'resume', /확장자가 여러 개/);
  await expectInvalid({ resume: file(pdfBytes(1000), '..cv.pdf', 'application/pdf') }, 'resume', /사용할 수 없는 문자/);
  await expectInvalid({ resume: file(pdfBytes(1000), 'cv\u202efdp.pdf', 'application/pdf') }, 'resume', /사용할 수 없는 문자/);
  await expectInvalid({ resume: file(pdfBytes(1000), `${'가'.repeat(150)}.pdf`, 'application/pdf') }, 'resume', /150자/);
});

await test('파일 구조 — 손상·덧붙인 데이터·PDF 실행 요소 (악성코드 검사는 아님)', async () => {
  await expectInvalid({ resume: file(Buffer.from('%PDF-1.4\n' + ' '.repeat(500)), 'cv.pdf', 'application/pdf') }, 'resume', /손상/);
  await expectInvalid({ resume: file(pdfBytes(2000, '1 0 obj <</S /JavaScript /JS (app.alert(1))>> endobj'), 'cv.pdf', 'application/pdf') }, 'resume', /동작 요소/);
  await expectInvalid({ resume: file(pdfBytes(2000, '<</Type /EmbeddedFile>>'), 'cv.pdf', 'application/pdf') }, 'resume', /동작 요소/);
  await expectInvalid({ resume: file(pdfBytes(2000, '<</Encrypt 5 0 R>>'), 'cv.pdf', 'application/pdf') }, 'resume', /보호된 PDF/);
  await expectInvalid({ portfolio: file(Buffer.concat([pngBytes(1000), Buffer.from('PK\x03\x04')]), 'p.png', 'image/png') }, 'portfolio', /끝에 다른 데이터/);
  const badCrc = pngBytes(1000); badCrc[40] ^= 0xff;
  await expectInvalid({ portfolio: file(badCrc, 'p.png', 'image/png') }, 'portfolio', /손상/);
  await expectInvalid({ portfolio: file(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]), 'p.jpg', 'image/jpeg') }, 'portfolio', /손상/);
  // 정상 구조는 통과
  const { res } = await setup().submit(post(form({ portfolio: file(jpegBytes(), 'p.jpg', 'image/jpeg') })));
  assert.equal(res.status, 200, 'JPEG 정상 구조');
  assert.equal(inspectFileStructure('jpeg', jpegBytes()), '');
  assert.equal(inspectFileStructure('png', pngBytes(500)), '');
  assert.equal(inspectFileStructure('pdf', pdfBytes(500)), '');
});

await test('PDF 검사 — 문자열·링크·메타데이터는 오탐하지 않고, 이름 토큰·객체 스트림·손상 xref 는 잡는다 (N2)', () => {
  const pdf = (body) => inspectFileStructure('pdf', pdfBytes(3000, body));
  // 정상 문서에 흔한 글자 — 링크 주소·제목·키워드·주석·16진 문자열·스트림 본문(메타데이터 XML 등)
  for (const body of [
    '4 0 obj << /Type /Annot /Subtype /Link /A << /S /URI /URI (https://example.com/JS/Sound/Movie) >> >> endobj',
    '5 0 obj << /Title (Sound /JavaScript \\(Launch\\) /EmbeddedFiles) /Keywords (/XFA /SubmitForm) >> endobj',
    '% /JavaScript /Launch 주석',
    '6 0 obj << /Title <2F4A53> >> endobj',
    '7 0 obj << /Type /Metadata /Length 40 >>\nstream\n<dc:title>/JS /Launch /JavaScript</dc:title>\nendstream\nendobj',
    objStm('<< /S /URI /URI (https://example.com/JavaScript/JS) >>'),
  ]) assert.equal(pdf(body), '', body.slice(0, 50));
  // 실행형 요소 — 이스케이프·객체 스트림 안
  assert.match(pdf('8 0 obj << /S /J#61vaScript /J#53 (x) >> endobj'), /동작 요소/);
  assert.match(pdf('9 0 obj << /OpenAction << /S /Launch /F (a.exe) >> >> endobj'), /동작 요소/);
  assert.match(pdf(objStm('<< /S /JavaScript /JS (app.alert(1)) >>')), /동작 요소/);
  assert.match(pdf(objStm('<< /S /URI >>', '[/ASCII85Decode /FlateDecode]')), /복잡/);
  assert.match(pdf('trailer << /Encrypt 5 0 R >>'), /보호된 PDF/);
  // 손상 — startxref 위치 틀림, 가운데가 잘리거나 끼어들어 객체 위치가 어긋남, %%EOF 없음
  const ok = pdfBytes(3000);
  const s = ok.toString('latin1');
  const bump = s.replace(/startxref\n(\d+)/, (_, n) => `startxref\n${Number(n) + 37}`);
  assert.match(inspectFileStructure('pdf', Buffer.from(bump, 'latin1')), /손상/, 'startxref 틀림');
  assert.match(inspectFileStructure('pdf', Buffer.concat([ok.subarray(0, 60), ok.subarray(260)])), /손상/, '가운데 잘림');
  assert.match(inspectFileStructure('pdf', Buffer.concat([ok.subarray(0, 9), Buffer.from('garbage '), ok.subarray(9)])), /손상/, '객체 앞 끼어듦');
  assert.match(inspectFileStructure('pdf', ok.subarray(0, ok.length - 7)), /손상/, '%%EOF 없음');
});

await test('PDF xref 스트림 — 정상 PDF 1.5+ 는 통과, startxref 가 xref 스트림이 아닌 객체를 가리키면 손상', () => {
  const check = (s) => inspectFileStructure('pdf', Buffer.from(s, 'latin1'));
  const at = (s, n) => s.replace(/startxref\n\d+/, `startxref\n${n}`);
  // 정상 — 기본, 사전 붙여 쓰기·중첩 사전(/DecodeParms)·/ID, 객체 스트림과 함께
  assert.equal(check(xrefStmPdf()), '', '기본 xref 스트림');
  assert.equal(check(xrefStmPdf(' /DecodeParms << /Columns 4 /Predictor 12 >> /ID [<AB12><AB12>] /Info 1 0 R')), '', '중첩 사전·ID');
  assert.equal(check(xrefStmPdf().replace('/Type /XRef', '/Type/XRef')), '', '붙여 쓴 /Type/XRef');
  assert.equal(check(xrefStmPdf('', objStm('<< /S /URI /URI (https://example.com) >>'))), '', '객체 스트림 + xref 스트림');
  // 손상 — 일반 객체(카탈로그)·객체 스트림·본문에만 /Type /XRef 글자가 있는 스트림을 가리킴, 범위 밖
  assert.match(check(at(xrefStmPdf(), 9)), /손상/, '일반 객체를 가리킴');
  const withObjStm = xrefStmPdf('', objStm('<< /S /URI >>'));
  assert.match(check(at(withObjStm, withObjStm.indexOf('2 0 obj'))), /손상/, '객체 스트림을 가리킴');
  const decoy = xrefStmPdf('', '3 0 obj\n<< /Length 12 >>\nstream\n/Type /XRef\nendstream\nendobj');
  assert.match(check(at(decoy, decoy.indexOf('3 0 obj'))), /손상/, '스트림 본문에만 /Type /XRef');
  assert.match(check(xrefStmPdf().replace('/Type /XRef', '/Type /XRefStm')), /손상/, '/XRef 가 아닌 이름');
  assert.match(check(at(xrefStmPdf(), 99999)), /손상/, '범위 밖');
});

await test('HTML 인젝션 — 메일 본문에서 이스케이프', async () => {
  const { calls, submit } = setup();
  const name = `O'Brien "Q" & 테스트`;
  const url = 'https://example.com/?q=<script>alert(1)</script>';
  const { res } = await submit(post(form({ name, region: '서울 & "관악"', portfolioUrl: url })));
  assert.equal(res.status, 200);
  const { html, subject } = calls[0].payload;
  assert.ok(!html.includes('<script>'), 'script 태그가 그대로 들어가지 않음');
  assert.ok(html.includes('O&#39;Brien &quot;Q&quot; &amp; 테스트'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(subject, `[테스트] [RoboSEasy 채용] 디자이너 - ${name}`, '제목은 이스케이프하지 않은 평문(헤더)');
  await expectInvalid({ name: '<b>테스트</b>' }, 'name');
});

// ─── 중복·재시도·실패 ───
await test('같은 요청 재제출 — 한 번만 발송', async () => {
  const { calls, submit } = setup();
  const id = randomUUID();
  const resume = resumePdf();
  const first = await submit(post(form({ requestId: id, resume })));
  const again = await submit(post(form({ requestId: id, resume })));
  assert.equal(first.res.status, 200);
  assert.equal(again.res.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(calls.length, 1);
  const changed = await submit(post(form({ requestId: id, resume, name: '다른지원자' })));
  assert.equal(changed.res.status, 409, '같은 ID 로 내용이 바뀌면 거부');
  assert.equal(changed.body.code, 'request_id_reused');
});

await test('동시 중복 클릭 — 처리 중이면 409', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { calls, submit } = setup({ sendImpl: async () => { await gate; return { data: { id: 'x' }, error: null }; } });
  const id = randomUUID();
  const resume = resumePdf();
  const a = submit(post(form({ requestId: id, resume })));
  await new Promise((r) => setTimeout(r, 20));
  const b = await submit(post(form({ requestId: id, resume })));
  assert.equal(b.res.status, 409);
  assert.equal(b.body.code, 'in_progress');
  release();
  assert.equal((await a).res.status, 200);
  assert.equal(calls.length, 1);
});

await test('메일 발송 실패 — 내부 오류 숨김, 같은 ID 로 재시도 가능, 로그에 개인정보 없음', async () => {
  let failNext = true;
  const { calls, submit } = setup({
    sendImpl: async () => (failNext
      ? { data: null, error: { name: 'application_error', statusCode: 500, message: 'upstream rejected applicant@example.com' } }
      : { data: { id: 'ok' }, error: null }),
  });
  const id = randomUUID();
  const resume = resumePdf();
  const r1 = await submit(post(form({ requestId: id, resume })));
  assert.equal(r1.res.status, 502);
  assert.deepEqual(Object.keys(r1.body).sort(), ['code', 'message', 'ok', 'retryable']);
  assert.ok(!JSON.stringify(r1.body).includes('upstream'), 'Resend 원문 비노출');
  failNext = false;
  const r2 = await submit(post(form({ requestId: id, resume })));
  assert.equal(r2.res.status, 200, '재시도 성공');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.idempotencyKey, calls[1].options.idempotencyKey, '재시도는 같은 멱등키');

  const thrown = setup({ sendImpl: async () => { throw new TypeError('fetch failed for applicant@example.com'); } });
  const rt = await thrown.submit(post(form()));
  assert.equal(rt.res.status, 504, '네트워크 예외는 결과 불명');
  assert.equal(rt.body.code, 'send_unknown');
});

// ─── 개인 Resend 테스트 계정 (onboarding@resend.dev) — 로컬 개발 서버 전용 예외 ───
const SANDBOX_ENV = {
  CAREER_MODE: 'test',
  CAREER_TEST_TOKEN: TEST_TOKEN,
  CAREER_FROM: `RoboSEasy Careers <${RESEND_SANDBOX_SENDER}>`,
  CAREER_TO: 'resend-owner@example.com', // 가상 — 실제로는 Resend 가입 이메일
  RESEND_API_KEY: 're_dummy_key_for_local_tests',
};

await test('공용 발신 주소는 로컬 개발 서버에서만, 수신자는 CAREER_TO 하나', async () => {
  assert.deepEqual(checkMailConfig(SANDBOX_ENV, 'local'), { problem: '', from: SANDBOX_ENV.CAREER_FROM, to: 'resend-owner@example.com' });
  assert.deepEqual(checkMailConfig({ ...SANDBOX_ENV, CAREER_FROM: RESEND_SANDBOX_SENDER }, 'local').problem, '', '표시 이름 없이도 허용');
  for (const ctx of ['deploy-preview', 'branch-deploy', 'production', '', 'dev']) {
    assert.match(checkMailConfig(SANDBOX_ENV, ctx).problem, /QUOTE_FROM/, `${ctx} — 예외 없이 회사 발신 설정이 필요`);
  }
  assert.equal(checkMailConfig({ ...SANDBOX_ENV, QUOTE_FROM: TEST_ENV.QUOTE_FROM }, 'deploy-preview').to, CAREER_TEST_RECIPIENT, '미리보기에서는 CAREER_TO 를 쓰지 않음');
  assert.match(checkMailConfig(SANDBOX_ENV, 'local', 'live').problem, /QUOTE_FROM/, 'live 에는 예외 없음');
  for (const to of ['', 'a@example.com,b@example.com', 'a@example.com b@example.com', 'a@example.com;b@example.com', 'not-an-email', 'a@example.com\r\nBcc: x@y.z']) {
    assert.match(checkMailConfig({ ...SANDBOX_ENV, CAREER_TO: to }, 'local').problem, /CAREER_TO/, JSON.stringify(to));
  }
  // 공용 발신이 아닌 값이면 예외가 적용되지 않는다 → QUOTE_FROM 이 없으니 발송 안 함
  assert.match(checkMailConfig({ ...SANDBOX_ENV, CAREER_FROM: 'onboarding@resend.dev.evil.com' }, 'local').problem, /QUOTE_FROM/, '비슷한 도메인 차단');
  assert.match(checkMailConfig({ ...SANDBOX_ENV, CAREER_FROM: 'other@resend.dev' }, 'local').problem, /QUOTE_FROM/, 'resend.dev 의 다른 주소 차단');
});

await test('공용 발신 — 로컬에서 CAREER_TO 로만 발송, 미리보기·production 에서는 발송 안 함', async () => {
  const local = setup({ env: SANDBOX_ENV, context: 'local' });
  assert.equal((await (await local.h.status({ env: SANDBOX_ENV, deployContext: 'local', request: get() })).json()).mode, 'test');
  const fd = form();
  fd.append('to', 'attacker@example.com');
  assert.equal((await local.submit(post(fd))).res.status, 400, '클라이언트가 수신자를 넣으면 거부');
  const { res, body } = await local.submit(post(form()));
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(local.calls.length, 1);
  assert.deepEqual(local.calls[0].payload.to, ['resend-owner@example.com']);
  assert.equal(local.calls[0].payload.from, SANDBOX_ENV.CAREER_FROM);
  assert.equal(local.calls[0].payload.replyTo, 'applicant@example.com', '지원자 이메일은 답장 주소로만 쓰이고 수신자가 되지 않는다');

  for (const ctx of ['deploy-preview', 'branch-deploy']) {
    const p = setup({ env: SANDBOX_ENV, context: ctx });
    assert.equal((await (await p.h.status({ env: SANDBOX_ENV, deployContext: ctx, request: get() })).json()).mode, 'disabled', ctx);
    const r = await p.submit(post(form()));
    assert.equal(r.res.status, 503, ctx);
    assert.equal(r.body.code, 'unavailable');
    assert.equal(p.calls.length, 0);
  }
  const prod = setup({ env: SANDBOX_ENV, context: 'production' });
  const r = await prod.submit(post(form()));
  assert.equal(r.body.code, 'disabled', 'production 은 항상 disabled');
  assert.equal(prod.calls.length, 0);
});

// ─── 멱등키·재시도 — 가짜 Resend 가 실제 멱등 규칙(같은 키+같은 내용만 허용)을 흉내 낸다 ───
function fakeResend({ failFirst = 0 } = {}) {
  const store = new Map(); // idempotencyKey → { body, response }
  let failures = failFirst;
  return async (payload, { idempotencyKey }) => {
    const body = JSON.stringify(payload);
    const hit = store.get(idempotencyKey);
    if (hit) return hit.body === body ? hit.response : { data: null, error: { name: 'invalid_idempotent_request', statusCode: 409 } };
    if (failures-- > 0) return { data: null, error: { name: 'application_error', statusCode: 500 } }; // 저장 전 실패
    const response = { data: { id: `email_${store.size + 1}` }, error: null };
    store.set(idempotencyKey, { body, response });
    return response;
  };
}

await test('실패 후 재시도 — 시간이 지나도 같은 멱등키·같은 메일 내용', async () => {
  let clock = Date.parse('2026-12-09T05:30:00Z');
  const { calls, submit } = setup({ now: () => clock, sendImpl: fakeResend({ failFirst: 1 }) });
  const id = randomUUID();
  const resume = resumePdf();
  const submittedAt = String(clock);
  const r1 = await submit(post(form({ requestId: id, resume, submittedAt })));
  assert.equal(r1.res.status, 502);
  clock += 95_000; // 1분 35초 뒤 재시도 — 접수 시각이 바뀌면 Resend 가 거부한다
  const r2 = await submit(post(form({ requestId: id, resume, submittedAt })));
  assert.equal(r2.res.status, 200, JSON.stringify(r2.body));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.idempotencyKey, `career-apply/test/${id}`);
  assert.equal(calls[1].options.idempotencyKey, calls[0].options.idempotencyKey);
  assert.equal(JSON.stringify(calls[1].payload), JSON.stringify(calls[0].payload), '메일 내용(제목·본문·첨부) 완전히 동일');
  assert.ok(calls[0].payload.text.includes('14:30:00 (KST)'), '첫 시도의 접수 시각 유지');
  const r3 = await submit(post(form({ requestId: id, resume, submittedAt })));
  assert.deepEqual(r3.body, { ok: true, mode: 'test', duplicate: true, emailId: 'email_1' }, '성공 뒤 재전송은 다시 보내지 않음');
  assert.equal(calls.length, 2);
});

await test('인스턴스 교체 + 응답 유실 — 같은 요청 ID 재시도는 한 번만 발송 (H2)', async () => {
  // Resend 는 접수했지만 응답이 유실된 상황. 브라우저는 같은 ID·같은 최초 제출 시각으로 재시도하고 다른 인스턴스가 받는다
  const resend = fakeResend();
  let lose = true;
  const lossy = async (payload, opts) => {
    const r = await resend(payload, opts);
    if (lose) { lose = false; throw new TypeError('socket hang up'); }
    return r;
  };
  let clockA = Date.parse('2026-12-09T05:30:00Z');
  let clockB = clockA + 7 * 60_000; // 7분 뒤, 메모리를 공유하지 않는 다른 인스턴스
  const a = setup({ now: () => clockA, sendImpl: lossy });
  const b = setup({ now: () => clockB, sendImpl: lossy });
  const id = randomUUID();
  const resume = resumePdf();
  const submittedAt = String(clockA);
  const ra = await a.submit(post(form({ requestId: id, resume, submittedAt })));
  assert.equal(ra.res.status, 504);
  assert.equal(ra.body.code, 'send_unknown', '응답 유실은 결과 불명 — 성공·실패로 단정하지 않는다');
  const rb = await b.submit(post(form({ requestId: id, resume, submittedAt })));
  assert.equal(rb.res.status, 200, JSON.stringify(rb.body));
  assert.equal(rb.body.emailId, 'email_1', 'Resend 가 이전 응답을 그대로 돌려줌 — 새로 발송하지 않음');
  assert.equal(JSON.stringify(a.calls[0].payload), JSON.stringify(b.calls[0].payload), '인스턴스가 달라도 메일 내용 동일');
});

await test('같은 요청 ID 에 파일 이름만 바뀌면 거부 — 지문에 파일 이름 포함 (H2)', async () => {
  const { calls, submit } = setup();
  const id = randomUUID();
  const bytes = pdfBytes(5000);
  const submittedAt = String(Date.now());
  assert.equal((await submit(post(form({ requestId: id, submittedAt, resume: file(bytes, 'cv.pdf', 'application/pdf') })))).res.status, 200);
  const r = await submit(post(form({ requestId: id, submittedAt, resume: file(bytes, 'cv-final.pdf', 'application/pdf') })));
  assert.equal(r.res.status, 409);
  assert.equal(r.body.code, 'request_id_reused');
  assert.equal(calls.length, 1);
  // 다른 인스턴스로 가면 Resend 가 내용 불일치로 거부 → 같은 코드
  const other = setup({ sendImpl: async () => ({ data: null, error: { name: 'invalid_idempotent_request', statusCode: 409 } }) });
  const ro = await other.submit(post(form()));
  assert.equal(ro.res.status, 409);
  assert.equal(ro.body.code, 'request_id_reused');
  assert.ok(!JSON.stringify(ro.body).includes('idempotent'), 'Resend 오류 이름 비노출');
  const c = setup({ sendImpl: async () => ({ data: null, error: { name: 'concurrent_idempotent_requests', statusCode: 409 } }) });
  assert.equal((await c.submit(post(form()))).body.code, 'in_progress');
});

await test('mock 과 test 의 중복 상태 분리 (M1)', async () => {
  const { h, calls } = setup();
  const id = randomUUID();
  const resume = resumePdf();
  const submittedAt = String(Date.now());
  const call = async (env) => (await h.submit(post(form({ requestId: id, resume, submittedAt })), { env, deployContext: 'local', ip: '1.2.3.4' })).json();
  assert.deepEqual(await call({ CAREER_MODE: 'mock' }), { ok: true, mode: 'mock', accepted: false });
  const t = await call(TEST_ENV);
  assert.equal(t.accepted, true, 'mock 결과를 test 결과로 재사용하지 않는다');
  assert.equal(calls.length, 1);
});

await test('Resend 응답 분류 — ID 없음·거절·일시 오류·시간 초과 (M1)', async () => {
  // 이메일 ID 없는 성공 응답은 결과 불명
  let noId = true;
  const r1 = setup({ sendImpl: async () => (noId ? { data: {}, error: null } : { data: { id: 'email_x' }, error: null }) });
  const id = randomUUID();
  const resume = resumePdf();
  const submittedAt = String(Date.now());
  const a = await r1.submit(post(form({ requestId: id, resume, submittedAt })));
  assert.equal(a.res.status, 504);
  assert.equal(a.body.code, 'send_unknown');
  noId = false;
  const a2 = await r1.submit(post(form({ requestId: id, resume, submittedAt })));
  assert.equal(a2.body.emailId, 'email_x', '같은 ID 재시도로 결과 확인');
  // 인증·설정 오류(403)는 재시도해도 같은 결과 — 발송되지 않았음이 확실
  const rej = await setup({ sendImpl: async () => ({ data: null, error: { name: 'validation_error', statusCode: 403 } }) }).submit(post(form()));
  assert.equal(rej.res.status, 502);
  assert.equal(rej.body.code, 'send_rejected');
  assert.equal(rej.body.retryable, undefined);
  for (const err of [{ name: 'rate_limit_exceeded', statusCode: 429 }, { name: 'internal_server_error', statusCode: 500 }]) {
    const r = await setup({ sendImpl: async () => ({ data: null, error: err }) }).submit(post(form()));
    assert.equal(r.body.code, 'send_failed', err.name);
    assert.equal(r.body.retryable, true);
  }
  // 응답이 오지 않으면 서버 상한에서 끊고 결과 불명으로 알린다
  const slow = setup({ sendTimeoutMs: 30, sendImpl: () => new Promise(() => {}) });
  const s1 = await slow.submit(post(form()));
  assert.equal(s1.res.status, 504);
  assert.equal(s1.body.code, 'send_unknown');
});

await test('최초 제출 시각 — 형식·허용 범위', async () => {
  const { calls, submit } = setup();
  assert.equal((await submit(post(form({ submittedAt: undefined })))).res.status, 400);
  assert.equal((await submit(post(form({ submittedAt: 'yesterday' })))).res.status, 400);
  const old = await submit(post(form({ submittedAt: String(Date.now() - SUBMIT_WINDOW_MS - 1000) })));
  assert.equal(old.res.status, 409);
  assert.equal(old.body.code, 'request_expired');
  const future = await submit(post(form({ submittedAt: String(Date.now() + 10 * 60_000) })));
  assert.equal(future.body.code, 'request_expired');
  assert.equal(calls.length, 0);
});

await test('동의 문구 판 — 화면이 표시한 판을 검증 (H5)', async () => {
  const { calls, submit } = setup();
  for (const v of ['draft-2025-01-01 (이전 문구)', '', undefined]) {
    const r = await submit(post(form({ consentVersion: v })));
    assert.equal(r.res.status, 409, String(v));
    assert.equal(r.body.code, 'consent_outdated');
    assert.match(r.body.fields.consent, /새로고침/);
  }
  assert.equal(calls.length, 0);
  const ok = await submit(post(form()));
  assert.equal(ok.res.status, 200);
  assert.ok(calls[0].payload.html.includes(`지원자가 확인한 동의 문구 판: ${CAREER_CONSENT_VERSION}`.replace(/[()]/g, (c) => c)), '메일에 판 기록');
});

await test('출처 — Origin 없음·교차 사이트 거부 (H3)', async () => {
  const { calls, submit } = setup();
  const noOrigin = new Request(`${ORIGIN}/api/career-apply`, { method: 'POST', body: form(), headers: AUTH });
  assert.equal((await submit(noOrigin)).res.status, 403, 'Origin 없는 직접 호출');
  assert.equal((await submit(post(form(), { 'sec-fetch-site': 'cross-site' }))).res.status, 403);
  assert.equal((await submit(post(form(), { 'sec-fetch-site': 'same-origin' }))).res.status, 200);
  assert.equal(calls.length, 1);
});

await test('인스턴스 전체 발송 상한 (H3)', async () => {
  const { calls, submit } = setup({ sendCap: { max: 2, windowMs: 60_000 } });
  assert.equal((await submit(post(form()), '1.1.1.1')).res.status, 200);
  assert.equal((await submit(post(form()), '2.2.2.2')).res.status, 200);
  const third = await submit(post(form()), '3.3.3.3');
  assert.equal(third.res.status, 429, 'IP 가 달라도 인스턴스 전체 상한');
  assert.equal(calls.length, 2);
});

await test('요청 횟수 제한 (인스턴스 메모리)', async () => {
  const { submit } = setup({ rateLimit: { max: 2, windowMs: 60_000 } });
  assert.equal((await submit(post(form()), '9.9.9.9')).res.status, 200);
  assert.equal((await submit(post(form()), '9.9.9.9')).res.status, 200);
  const third = await submit(post(form()), '9.9.9.9');
  assert.equal(third.res.status, 429);
  assert.equal((await submit(post(form()), '8.8.8.8')).res.status, 200, '다른 IP 는 별도');
});

await test('메일 템플릿 — 텍스트 버전과 필수 구성', () => {
  const mail = buildCareerEmail({
    mode: 'test',
    position: POSITIONS[0],
    fields: { name: '테스트지원자', phone: '010-0000-0000', email: 'applicant@example.com', region: '', portfolioUrl: '' },
    files: { resume: { originalName: 'cv.pdf', size: 1_000_000, filename: '이력서_테스트지원자.pdf' }, portfolio: null },
    submittedAt: new Date('2026-12-09T05:30:00Z'),
    consentVersion: CAREER_CONSENT_VERSION,
    requestId: '00000000-0000-4000-8000-000000000000',
  });
  for (const s of ['RoboSEasy Careers', '신규 입사 지원서', '지원 직무', '이름', '연락처', '이메일', '거주 지역', '접수 일시', '포트폴리오 링크', '첨부파일', '개인정보 수집 및 이용 동의']) {
    assert.ok(mail.html.includes(s), `HTML: ${s}`);
  }
  assert.ok(mail.html.includes('2026. 12. 09. 14:30:00 (KST)'), 'KST 변환');
  assert.ok(mail.text.includes('접수 일시: 2026. 12. 09. 14:30:00 (KST)'));
  assert.ok(mail.text.includes('포트폴리오: 미첨부'));
  assert.ok(mail.html.includes('악성코드 검사는 하지 않았습니다'));
  // 외부 링크는 실제 도메인을 따로 보여준다 — 키릴 문자 'а' 로 흉내 낸 도메인은 퓨니코드로 드러난다
  const linked = buildCareerEmail({
    mode: 'test', position: POSITIONS[0], files: { resume: null, portfolio: null },
    fields: { name: 'x', phone: '010-0000-0000', email: 'a@example.com', region: '', portfolioUrl: 'https://ex\u0430mple.com/p' },
    submittedAt: new Date(), consentVersion: CAREER_CONSENT_VERSION, requestId: '00000000-0000-4000-8000-000000000000',
  });
  assert.match(linked.html, /도메인: xn--/);
  assert.match(linked.text, /도메인: xn--/);
  assert.match(linked.html, /접속하거나 검사하지 않았습니다/);
});

// ─── 운영(live) 발송 — 문의 API 의 RESEND_API_KEY·QUOTE_FROM 재사용, 수신자는 admin@roboseasy.ai 고정 ───
// 모든 값은 가상. live 는 production + 코드 스위치(CAREER_ONLINE_APPLY_OPEN)로만 켜진다 — 스위치는 resolveMode 세 번째 인자로 시험한다.
const LIVE_ENV = {
  RESEND_API_KEY: 're_dummy_key_for_local_tests',
  QUOTE_FROM: 'RoboSEasy <noreply@roboseasy.ai>',
  QUOTE_TO: 'contact-inbox@example.com', // 문의 수신자 (가상) — 채용은 읽지 않는다
};
const PERSONAL = { CAREER_FROM: `Test <${RESEND_SANDBOX_SENDER}>`, CAREER_TO: 'resend-owner@example.com' };

await test('live 설정 — QUOTE_FROM 으로 보내고 수신자는 admin 고정 (QUOTE_TO·CAREER_* 미사용)', () => {
  const live = (env, ctx = 'production') => checkMailConfig(env, ctx, 'live');
  assert.deepEqual(live(LIVE_ENV), { problem: '', from: LIVE_ENV.QUOTE_FROM, to: CAREER_LIVE_RECIPIENT });
  assert.equal(live({ ...LIVE_ENV, QUOTE_FROM: 'noreply@roboseasy.ai' }).problem, '', '표시 이름 없이도 허용');
  const { QUOTE_TO: _, ...noTo } = LIVE_ENV;
  assert.equal(live(noTo).to, CAREER_LIVE_RECIPIENT, 'QUOTE_TO 가 없어도 수신자는 admin');
  assert.equal(live({ ...LIVE_ENV, ...PERSONAL }).to, CAREER_LIVE_RECIPIENT, '개인 테스트 설정이 운영 경로로 새지 않음');
  for (const k of ['RESEND_API_KEY', 'QUOTE_FROM']) {
    assert.notEqual(live({ ...LIVE_ENV, [k]: '' }).problem, '', `${k} 누락 차단`);
  }
  for (const from of ['noreply@roboseasy.ai.evil.com', 'noreply@evil.com', RESEND_SANDBOX_SENDER, 'a <noreply@roboseasy.ai>\r\nBcc: x@y.z']) {
    assert.match(live({ ...LIVE_ENV, QUOTE_FROM: from }).problem, /QUOTE_FROM/, JSON.stringify(from));
  }
  // 모드 외 값은 발송 설정이 없다
  for (const m of ['mock', 'disabled', '']) assert.notEqual(checkMailConfig({ ...TEST_ENV, ...LIVE_ENV }, 'local', m).problem, '', m);
});

await test('live 켜짐 조건 — production + 코드 스위치 둘 다일 때만', async () => {
  for (const ctx of ['production', 'deploy-preview', 'branch-deploy', 'local', '']) {
    assert.equal(resolveMode('live', ctx), CAREER_ONLINE_APPLY_OPEN && ctx === 'production' ? 'live' : 'disabled', `현재 스위치 ${ctx}`);
    assert.equal(resolveMode('live', ctx, false), 'disabled', ctx);
  }
  assert.equal(resolveMode('live', 'production', true), 'live');
  assert.equal(resolveMode(' LIVE ', 'production', true), 'live');
  for (const ctx of ['deploy-preview', 'branch-deploy', 'local', '', 'dev']) assert.equal(resolveMode('live', ctx, true), 'disabled', `스위치 켜짐이어도 ${ctx} 는 차단`);
  assert.equal(resolveMode('live', 'production', 'true'), 'disabled', '불리언 true 만 인정');
  for (const m of ['test', 'mock']) assert.equal(resolveMode(m, 'production', true), 'disabled', `production 에서 ${m} 는 계속 차단`);
  // 지금 코드 그대로의 핸들러 — production 에서 test·mock 은 항상, live 는 스위치가 꺼져 있으면 발송 안 함
  for (const CAREER_MODE of CAREER_ONLINE_APPLY_OPEN ? ['test', 'mock'] : ['live', 'test', 'mock']) {
    const env = { ...TEST_ENV, ...LIVE_ENV, CAREER_MODE };
    const { h, calls, submit } = setup({ env, context: 'production' });
    assert.equal((await (await h.status({ env, deployContext: 'production' })).json()).mode, 'disabled', CAREER_MODE);
    const { res, body } = await submit(post(form()));
    assert.equal(res.status, 503, CAREER_MODE);
    assert.equal(body.code, 'disabled');
    assert.equal(calls.length, 0);
  }
});

await test('live 경로(스위치 켠 상태 주입) — admin 으로 발송, 테스트 표시 없음, 설정 오류면 발송 안 함', async () => {
  const env = { ...LIVE_ENV, ...PERSONAL, CAREER_MODE: 'live' };
  const opened = (raw, ctx) => resolveMode(raw, ctx, true);
  const { h, calls, submit } = setup({ env, context: 'production', modeOf: opened });
  assert.equal((await (await h.status({ env, deployContext: 'production' })).json()).mode, 'live');
  const { res, body } = await submit(post(form()));
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.accepted, true);
  assert.equal(body.mode, 'live');
  assert.equal(calls.length, 1);
  const { payload, options } = calls[0];
  assert.equal(payload.from, LIVE_ENV.QUOTE_FROM);
  assert.deepEqual(payload.to, [CAREER_LIVE_RECIPIENT]);
  assert.equal(payload.replyTo, 'applicant@example.com');
  assert.ok(!JSON.stringify(payload).includes(PERSONAL.CAREER_TO), '개인 테스트 수신자 미사용');
  assert.ok(!JSON.stringify(payload).includes(LIVE_ENV.QUOTE_TO), '문의 수신자 미사용');
  assert.equal(payload.subject, '[RoboSEasy 채용] 디자이너 - 테스트지원자', 'live 제목에는 [테스트] 없음');
  assert.ok(!payload.html.includes('테스트 발송') && !payload.text.includes('테스트 발송'), 'live 본문에 테스트 표시 없음');
  assert.ok(options.idempotencyKey.startsWith('career-apply/live/'));
  assert.ok(payload.attachments.length >= 1, '첨부 유지');
  // 클라이언트가 수신자를 바꾸려 하면 거부
  const fd = form(); fd.append('to', 'attacker@example.com');
  assert.equal((await submit(post(fd))).res.status, 400);
  assert.equal(calls.length, 1);
  // 설정 누락·불일치 — 발송 안 함, 화면엔 unavailable 만
  for (const bad of [{ QUOTE_FROM: '' }, { RESEND_API_KEY: '' }, { QUOTE_FROM: 'noreply@evil.com' }]) {
    const e2 = { ...env, ...bad };
    const s2 = setup({ env: e2, context: 'production', modeOf: opened });
    assert.equal((await (await s2.h.status({ env: e2, deployContext: 'production' })).json()).mode, 'disabled', JSON.stringify(bad));
    const r2 = await s2.submit(post(form()));
    assert.equal(r2.res.status, 503, JSON.stringify(bad));
    assert.equal(r2.body.code, 'unavailable');
    assert.ok(!JSON.stringify(r2.body).includes('QUOTE'), '응답에 설정 이름 노출 안 함');
    assert.equal(s2.calls.length, 0);
  }
  // 스위치를 켜도 미리보기에서 live 로 두면 발송 안 함
  const pv = setup({ env, context: 'deploy-preview', modeOf: opened });
  assert.equal((await pv.submit(post(form()))).res.status, 503);
  assert.equal(pv.calls.length, 0);
});

await test('live·test 중복 기록 분리 — 같은 요청 ID 라도 모드가 다르면 별개', async () => {
  const env = { ...TEST_ENV, ...LIVE_ENV };
  let m = 'test';
  const { calls, submit } = setup({ env, context: 'local', modeOf: () => m });
  const fd = () => form({ requestId: '11111111-1111-4111-8111-111111111111' });
  assert.equal((await submit(post(fd()))).res.status, 200);
  m = 'live';
  assert.equal((await submit(post(fd()))).res.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.payload.to[0]), [CAREER_TEST_RECIPIENT, CAREER_LIVE_RECIPIENT]);
  // Resend 멱등키도 모드별 — 같은 계정이어도 test 결과가 live 요청에 돌아오지 않는다 (N3)
  assert.deepEqual(calls.map((c) => c.options.idempotencyKey), ['career-apply/test/11111111-1111-4111-8111-111111111111', 'career-apply/live/11111111-1111-4111-8111-111111111111']);
});

await test('재시도 사이에 공고 제목·발신 설정이 바뀌면 — 새 멱등키를 만들지 않고 "접수됐을 수 있음"으로 (N3)', async () => {
  // 첫 시도는 Resend 가 접수했지만 응답 유실 → 배포로 공고 제목이 바뀐 다른 인스턴스가 재시도를 받음
  const resend = fakeResend();
  let lose = true;
  const lossy = async (payload, opts) => { const r = await resend(payload, opts); if (lose) { lose = false; throw new TypeError('socket hang up'); } return r; };
  const id = randomUUID();
  const fd = () => form({ requestId: id });
  const a = setup({ sendImpl: lossy });
  assert.equal((await a.submit(post(fd()))).body.code, 'send_unknown');
  const renamed = POSITIONS.map((p) => (p.id === 'designer' ? { ...p, title: '브랜드 디자이너' } : p));
  const bCalls = [];
  const b = createCareerApplyHandler({ getPositions: async () => renamed, send: async (payload, o) => { bCalls.push(o); return resend(payload, o); } });
  const r = await b.submit(post(fd()), { env: TEST_ENV, deployContext: 'local', ip: '127.0.0.1' });
  const body = await r.json();
  assert.equal(r.status, 409);
  assert.equal(body.code, 'request_id_reused', '화면은 ask — 자동으로 새 ID 를 만들지 않음');
  assert.equal(bCalls[0].idempotencyKey, `career-apply/test/${id}`, '같은 멱등키로 시도 (새 키 생성 없음)');
  // 발신 설정이 바뀐 경우도 같음
  const c = createCareerApplyHandler({ getPositions: async () => POSITIONS, send: resend });
  const r2 = await c.submit(post(fd()), { env: { ...TEST_ENV, QUOTE_FROM: 'Other Name <noreply@roboseasy.ai>' }, deployContext: 'local', ip: '127.0.0.1' });
  assert.equal((await r2.json()).code, 'request_id_reused');
});

await test('API 키 형식 — 공백뿐·중간 공백·줄바꿈은 설정 오류로 차단 (N4)', async () => {
  for (const key of ['', '   ', '\t\n', 're_abc def', 're_abc\nX-Evil: 1', undefined]) {
    for (const [env, mode] of [[TEST_ENV, 'test'], [LIVE_ENV, 'live']]) {
      assert.match(checkMailConfig({ ...env, RESEND_API_KEY: key }, 'local', mode).problem, /RESEND_API_KEY/, `${mode} ${JSON.stringify(key)}`);
    }
    const { calls, submit } = setup({ env: { ...TEST_ENV, RESEND_API_KEY: key } });
    const { res, body } = await submit(post(form()));
    assert.equal(res.status, 503, JSON.stringify(key));
    assert.equal(body.code, 'unavailable');
    assert.equal(calls.length, 0);
  }
  assert.equal(checkMailConfig({ ...TEST_ENV, RESEND_API_KEY: '  re_dummy_key_for_local_tests\n' }, 'local').problem, '', '앞뒤 공백·줄바꿈만 있으면 허용(라우트가 잘라서 보낸다)');
  // 같은 회사 키·발신으로 모드만 바꾸면 수신자가 전환된다 (test → khs0521, live → admin)
  assert.equal(checkMailConfig(LIVE_ENV, 'production', 'live').to, CAREER_LIVE_RECIPIENT);
  assert.equal(checkMailConfig(LIVE_ENV, 'deploy-preview', 'test').to, CAREER_TEST_RECIPIENT);
});

await test('로그에 개인정보·API 키 없음', () => {
  assert.ok(logged.length > 0, '실패 경로에서 로그가 남아야 점검 의미가 있다');
  const all = logged.join('\n');
  for (const s of [...PII, TEST_ENV.RESEND_API_KEY, TEST_TOKEN, 'upstream rejected']) assert.ok(!all.includes(s), `로그에 '${s}' 포함`);
});

console.error = origError;
console.info = origInfo;
console.log(`career-apply.server: ${n} checks passed (logged lines: ${logged.length})`);
