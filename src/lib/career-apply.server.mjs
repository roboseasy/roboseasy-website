// 채용 지원 접수 서버 로직 — /api/career-apply 가 쓴다. 서버 전용: 브라우저 코드에서 import 하지 않는다.
// 직무 목록·메일 발송 함수·시계를 주입받아 Astro 없이 Node 에서 그대로 시험할 수 있다
// (career-apply.server.check.mjs).
//
// 개인정보 원칙: 지원서와 첨부파일은 요청 처리 중 메모리에만 있고 저장하지 않는다.
// 로그에는 오류 종류·상태 코드와 Resend 이메일 ID 만 남기고 이름·연락처·이메일·파일 이름·본문은 남기지 않는다.

import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CAREER_CONSENT_ACCEPTED,
  CAREER_FILE_POLICY,
  CAREER_FORM_FIELDS,
  CAREER_ONLINE_APPLY_OPEN,
  MAX_REQUEST_BYTES,
  detectFileType,
  formatBytes,
  hasUnsafeChars,
  isEmail,
  typeOfExt,
  validateApplication,
} from './career-apply.mjs';
import { inspectFileStructure } from './career-file-inspect.server.mjs';

// 채용 메일은 문의 API 와 같은 회사 Resend 키(RESEND_API_KEY)·발신 주소(QUOTE_FROM)로 보낸다.
// 수신자는 환경변수가 아니라 모드로 정해진다 — 문의 수신자(QUOTE_TO)는 읽지 않는다.
/** test 모드(미리보기) 수신자 */
export const CAREER_TEST_RECIPIENT = 'khs0521@roboseasy.ai';
/** live 모드(운영) 수신자 — 회사 관리자 메일함 */
export const CAREER_LIVE_RECIPIENT = 'admin@roboseasy.ai';
const SENDER_DOMAIN = 'roboseasy.ai';
/** Resend 공용 테스트 발신 주소 — 도메인 인증 없이 쓸 수 있지만 그 Resend 계정의 가입 이메일로만 배달된다 */
export const RESEND_SANDBOX_SENDER = 'onboarding@resend.dev';

/** 최초 제출 후 같은 요청 ID 로 재시도할 수 있는 시간. 넘으면 새 지원서로 다시 제출해야 한다 */
export const SUBMIT_WINDOW_MS = 30 * 60_000;
const FUTURE_SKEW_MS = 2 * 60_000; // 브라우저가 서버 시각 기준으로 보정해도 남는 오차 허용
/** Resend 응답 대기 상한 — 넘으면 '결과 불명'. 서버 20초 < 브라우저 대기 45초 < Netlify 동기 함수 실행 한도 60초 순서를 지킨다 */
export const SEND_TIMEOUT_MS = 20_000;

// mock·test 는 로컬 개발 서버('local' — astro dev 에서만 정해짐)와 Netlify 미리보기(deploy-preview·branch-deploy)에서만 켜진다.
// live(운영 접수)는 production 배포 + 코드 스위치 CAREER_ONLINE_APPLY_OPEN = true 일 때만 켜진다 — 환경변수만으로는 열 수 없다.
// 그 밖(컨텍스트를 모름, production 의 mock·test 등)은 CAREER_MODE 값과 무관하게 disabled 다.
const NON_PRODUCTION_CONTEXTS = new Set(['local', 'deploy-preview', 'branch-deploy']);
const SENDING = new Set(['test', 'live']);

/**
 * 발송 모드 결정. 클라이언트 요청·쿼리로는 바뀌지 않고 서버 환경변수·배포 컨텍스트·코드 스위치로만 정해진다.
 * @param {boolean} [applyOpen] 운영 접수 코드 스위치 (점검에서만 바꿔 넣는다)
 * @returns {'disabled'|'mock'|'test'|'live'}
 */
export function resolveMode(rawMode, deployContext, applyOpen = CAREER_ONLINE_APPLY_OPEN) {
  const m = String(rawMode ?? '').trim().toLowerCase();
  if (m === 'live') return applyOpen === true && deployContext === 'production' ? 'live' : 'disabled';
  if (m !== 'mock' && m !== 'test') return 'disabled';
  return NON_PRODUCTION_CONTEXTS.has(deployContext) ? m : 'disabled';
}

// test 모드 접근 인증 — 미리보기 URL 은 공개 PR 에 노출되므로, test(실제 발송)는 테스트 토큰을 가진 요청에만 열린다.
// 토큰은 서버 환경변수 CAREER_TEST_TOKEN(32자 이상, 공백 없음)과 요청 헤더가 같아야 한다. 토큰 설정이 없거나 다르면 disabled 로 응답한다
// — 인증되지 않은 방문자에게는 접수가 닫힌 화면과 같게 보이고, 본문을 읽지도 메일을 보내지도 않는다. mock(발송 없음)·live(운영)는 토큰과 무관하다.
export const CAREER_TEST_TOKEN_HEADER = 'x-career-test-token';
const TEST_TOKEN = /^[\x21-\x7e]{32,256}$/;
const sha256 = (v) => createHash('sha256').update(String(v)).digest();
/** @returns {'ok'|'denied'|'unconfigured'} */
export function testAccess(env, presented) {
  const want = String(env.CAREER_TEST_TOKEN ?? '').trim();
  if (!TEST_TOKEN.test(want)) return 'unconfigured';
  // 길이가 달라도 같은 시간이 걸리도록 해시끼리 비교한다
  return presented && timingSafeEqual(sha256(want), sha256(presented)) ? 'ok' : 'denied';
}

/** 'Name <addr>' 또는 'addr' 에서 주소만 꺼낸다 */
const addressOf = (v) => (/<([^<>]+)>\s*$/.exec(v)?.[1] ?? v).trim();

/**
 * 발송 설정 검사. 누락·불일치면 다른 값으로 대체하지 않고 발송을 막는다.
 * - test·live 공통: 키 RESEND_API_KEY, 발신 QUOTE_FROM(문의 API 와 같은 값, @roboseasy.ai 주소 하나 — 표시 이름 허용)
 *   수신은 모드로 고정 — test 는 CAREER_TEST_RECIPIENT, live 는 CAREER_LIVE_RECIPIENT. QUOTE_TO·CAREER_TO 는 쓰지 않는다
 * - 예외(test 만): 로컬 개발 서버에서 CAREER_FROM 이 Resend 공용 발신(onboarding@resend.dev, 개인 테스트 계정)이면
 *   그 계정 가입 이메일인 CAREER_TO 한 곳으로 보낸다. 미리보기·production 에서는 이 예외가 없다
 * @returns {{problem: string, from: string, to: string}} problem 은 로그용 설명(값·개인정보 없음), 통과하면 ''
 */
export function checkMailConfig(env, deployContext, mode = 'test') {
  const bad = (problem) => ({ problem, from: '', to: '' });
  if (!SENDING.has(mode)) return bad('발송 모드가 아님');
  // 빈 값·공백뿐인 값·중간에 공백·줄바꿈이 있는 값은 키가 아니다 (그대로 보내면 인증 헤더가 깨져 '결과 불명'으로 잘못 분류된다)
  if (!/^\S+$/.test((env.RESEND_API_KEY ?? '').trim())) return bad('RESEND_API_KEY 없음 또는 형식 오류');
  const sandbox = (env.CAREER_FROM ?? '').trim();
  if (mode === 'test' && deployContext === 'local' && sandbox && !hasUnsafeChars(sandbox) && addressOf(sandbox).toLowerCase() === RESEND_SANDBOX_SENDER) {
    const to = (env.CAREER_TO ?? '').trim().toLowerCase();
    if (hasUnsafeChars(to) || !isEmail(to)) return bad('CAREER_TO 가 이메일 주소 하나가 아님');
    return { problem: '', from: sandbox, to };
  }
  const from = (env.QUOTE_FROM ?? '').trim();
  const fromAddr = addressOf(from).toLowerCase();
  if (!from || hasUnsafeChars(from) || !isEmail(fromAddr) || !fromAddr.endsWith(`@${SENDER_DOMAIN}`)) return bad(`QUOTE_FROM 없음 또는 @${SENDER_DOMAIN} 주소가 아님`);
  return { problem: '', from, to: mode === 'live' ? CAREER_LIVE_RECIPIENT : CAREER_TEST_RECIPIENT };
}

const NO_STORE = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store, max-age=0',
  'x-content-type-options': 'nosniff',
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: NO_STORE });
// message 는 화면에서 code 별 제목 아래에 붙는다 — 제목을 되풀이하지 않는다
const fail = (status, code, message, extra = {}) => json(status, { ok: false, code, message, ...extra });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BAD_FORM = '지원서 형식이 올바르지 않습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.';

/** 본문을 상한까지만 읽는다. Content-Length 가 크면 읽지 않고, 스트림이 상한을 넘으면 중단한다 */
async function readBodyLimited(request, max) {
  const len = request.headers.get('content-length');
  if (len !== null && (!/^\d+$/.test(len) || Number(len) > max)) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const KST = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

// 메일 HTML 에 들어가는 모든 지원자 입력값은 이 함수를 거친다 (속성값 포함이라 따옴표까지 처리)
export const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// 메일 제목 헤더용 — 제어문자·줄바꿈을 공백으로 바꿔 헤더 인젝션을 막는다
// eslint-disable-next-line no-control-regex
const headerSafe = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();

// 첨부파일 이름은 원본 대신 서버가 만든다 — 경로·예약 문자를 없앤 이름 + 판별된 실제 형식의 확장자
const fileSafe = (s) => s.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 30) || '지원자';
const EXT_OF_TYPE = { pdf: 'pdf', png: 'png', jpeg: 'jpg' };
const MIME_OF_TYPE = { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg' };

/**
 * 담당자용 메일 생성. 입력값은 모두 검증을 통과한 값이어야 한다.
 * 같은 입력이면 항상 같은 결과를 낸다 — 재시도 때 Resend 멱등키와 내용이 함께 일치해야 하므로 현재 시각을 쓰지 않는다.
 * @param {{mode:string, position:{title:string,titleEn:string}, fields:object, files:object,
 *   submittedAt:Date, consentVersion:string, requestId:string}} p
 * @returns {{subject:string, html:string, text:string}}
 */
export function buildCareerEmail({ mode, position, fields, files, submittedAt, consentVersion, requestId }) {
  const when = `${KST.format(submittedAt)} (KST)`;
  // live 만 실제 지원서다 — mock·test 메일에는 제목·본문에 테스트 표시를 붙인다
  const isTest = mode !== 'live';
  const subject = headerSafe(`${isTest ? '[테스트] ' : ''}[RoboSEasy 채용] ${position.title} - ${fields.name}`);
  const url = fields.portfolioUrl;
  // 링크의 실제 목적지 — URL 이 국제화 도메인을 퓨니코드(xn--)로 바꿔 주므로 비슷하게 생긴 문자로 속인 주소가 드러난다
  const host = url ? new URL(url).hostname : '';
  const LINK_NOTE = '지원자가 입력한 외부 링크입니다. 서버는 이 링크에 접속하거나 검사하지 않았습니다. 도메인을 확인한 뒤 여세요.';
  const fileLine = (label, f) => (f ? `${label}: ${f.originalName} (${formatBytes(f.size)}) → 첨부 ${f.filename}` : `${label}: 미첨부`);

  const rows = [
    ['지원 직무', `${esc(position.title)} <span style="color:#6b7280;">(${esc(position.titleEn)})</span>`],
    ['이름', esc(fields.name)],
    ['연락처', esc(fields.phone)],
    ['이메일', `<a href="mailto:${esc(fields.email)}" style="color:#5b21b6;">${esc(fields.email)}</a>`],
    ['거주 지역', fields.region ? esc(fields.region) : '<span style="color:#6b7280;">미입력</span>'],
    ['접수 일시', `${esc(when)}<br /><span style="color:#6b7280;font-size:12px;">최초 제출 시각 — 재시도해도 바뀌지 않습니다 (서버 시각과 30분 이내인지 확인)</span>`],
    ['포트폴리오 링크', url
      ? `<strong>도메인: ${esc(host)}</strong><br /><a href="${esc(url)}" style="color:#5b21b6;word-break:break-all;">${esc(url)}</a><br /><span style="color:#b45309;font-size:12px;">${LINK_NOTE}</span>`
      : '<span style="color:#6b7280;">미제출</span>'],
  ];
  const fileRows = [['이력서', files.resume], ['포트폴리오', files.portfolio]]
    .map(([label, f]) => `<tr><td style="padding:8px 12px;width:96px;color:#374151;font-weight:600;border-bottom:1px solid #e5e7eb;">${label}</td><td style="padding:8px 12px;color:#111827;border-bottom:1px solid #e5e7eb;">${
      f ? `${esc(f.originalName)} <span style="color:#6b7280;">(${formatBytes(f.size)})</span><br /><span style="color:#6b7280;font-size:12px;">첨부 파일명: ${esc(f.filename)}</span>` : '<span style="color:#6b7280;">미첨부</span>'
    }</td></tr>`).join('');
  const td = (k, v) => `<tr><td style="padding:10px 12px;width:120px;color:#374151;font-weight:600;background:#f9fafb;border-bottom:1px solid #e5e7eb;vertical-align:top;">${k}</td><td style="padding:10px 12px;color:#111827;border-bottom:1px solid #e5e7eb;">${v}</td></tr>`;

  const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width" /><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:'Malgun Gothic','Apple SD Gothic Neo',Arial,sans-serif;font-size:14px;line-height:1.6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e5e7eb;">
  <tr><td style="padding:20px 24px;background:#171717;color:#ffffff;font-size:16px;font-weight:700;">RoboSEasy Careers</td></tr>
${isTest ? `  <tr><td style="padding:12px 24px;background:#fef3c7;color:#78350f;font-weight:700;">테스트 발송 (${esc(mode)}) — 실제 채용 지원서가 아닙니다.</td></tr>\n` : ''}  <tr><td style="padding:24px 24px 8px;">
    <h1 style="margin:0 0 4px;font-size:20px;color:#111827;">신규 입사 지원서</h1>
    <p style="margin:0;color:#4b5563;">${esc(position.title)} 직무에 새 지원서가 접수되었습니다. 이 메일에 답장하면 지원자에게 회신됩니다.</p>
  </td></tr>
  <tr><td style="padding:16px 24px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-collapse:collapse;">${rows.map(([k, v]) => td(k, v)).join('')}</table>
  </td></tr>
  <tr><td style="padding:8px 24px 0;"><h2 style="margin:0 0 8px;font-size:15px;color:#111827;">첨부파일</h2>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-collapse:collapse;">${fileRows}</table>
    <p style="margin:8px 0 0;color:#b45309;font-size:12px;">서버는 파일 형식·구조만 확인했고 <strong>악성코드 검사는 하지 않았습니다.</strong> 열기 전에 메일·백신 검사 결과를 확인하고, 의심되면 열지 말고 보안 담당자에게 알려 주세요.</p>
  </td></tr>
  <tr><td style="padding:16px 24px 24px;"><h2 style="margin:0 0 8px;font-size:15px;color:#111827;">개인정보 수집 및 이용 동의</h2>
    <p style="margin:0;color:#111827;">동의함 · ${esc(when)}<br /><span style="color:#6b7280;font-size:12px;">지원자가 확인한 동의 문구 판: ${esc(consentVersion)}</span></p>
  </td></tr>
  <tr><td style="padding:12px 24px;background:#f9fafb;color:#6b7280;font-size:12px;border-top:1px solid #e5e7eb;">요청 ID ${esc(requestId)} · 로보시지 채용 지원서(/career/apply)에서 발송된 메일입니다.</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    'RoboSEasy Careers — 신규 입사 지원서',
    ...(isTest ? [`※ 테스트 발송 (${mode}) — 실제 채용 지원서가 아닙니다.`] : []),
    '',
    `지원 직무: ${position.title} (${position.titleEn})`,
    `이름: ${fields.name}`,
    `연락처: ${fields.phone}`,
    `이메일: ${fields.email}`,
    `거주 지역: ${fields.region || '미입력'}`,
    `접수 일시: ${when} (최초 제출 시각)`,
    url ? `포트폴리오 링크: ${url}\n  도메인: ${host}\n  ※ ${LINK_NOTE}` : '포트폴리오 링크: 미제출',
    '',
    '[첨부파일]',
    fileLine('이력서', files.resume),
    fileLine('포트폴리오', files.portfolio),
    '※ 파일 형식·구조만 확인했으며 악성코드 검사는 하지 않았습니다. 열기 전 백신 검사를 확인하세요.',
    '',
    `[개인정보 수집 및 이용 동의] 동의함 · ${when} · 지원자가 확인한 문구 판: ${consentVersion}`,
    '',
    `요청 ID ${requestId}`,
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');

  return { subject, html, text };
}

/** Resend 오류 분류 — 발송되지 않았음이 확실한 거절인지, 다시 보내도 되는 일시 오류인지 */
function classifySendError(error) {
  const name = error?.name;
  const status = Number(error?.statusCode) || 0;
  if (name === 'invalid_idempotent_request') return 'conflict'; // 같은 키로 다른 내용이 이미 처리됨 — 발송됐을 수 있다
  if (name === 'concurrent_idempotent_requests') return 'in_progress';
  if (status === 429 || status >= 500 || !status) return 'transient';
  return 'rejected'; // 400·401·403·422 등 — 인증·설정·내용 오류. 같은 요청을 다시 보내도 결과가 같다
}

const withTimeout = (promise, ms) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'timeout' })), ms); }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * 요청 처리기 생성. 요청 제한·중복 방지 상태는 이 처리기(=함수 인스턴스)의 메모리에만 있다.
 * Netlify 에서는 인스턴스가 여러 개일 수 있어 인스턴스 간 공유되지 않는다 — 1차 방어선일 뿐이다.
 * 인스턴스가 바뀌어도 같은 요청 ID 의 메일 내용이 같도록 접수 시각은 브라우저가 보낸 최초 제출 시각(서버 시각으로 보정)을 쓴다.
 *
 * @param {{
 *   getPositions: () => Promise<{id:string,title:string,titleEn:string,status:string}[]>,
 *   send: (payload: object, options: {idempotencyKey: string}) => Promise<{data?: any, error?: any}>,
 *   now?: () => number,
 *   rateLimit?: {max: number, windowMs: number},
 *   sendCap?: {max: number, windowMs: number},
 *   sendTimeoutMs?: number,
 * }} deps
 */
export function createCareerApplyHandler({
  getPositions,
  send,
  now = () => Date.now(),
  rateLimit = { max: 8, windowMs: 10 * 60_000 },
  sendCap = { max: 20, windowMs: 10 * 60_000 },
  sendTimeoutMs = SEND_TIMEOUT_MS,
  // 점검 전용 — 모드 판정을 바꿔 끼워 live 경로를 가짜 Resend 로 시험할 때만 쓴다. API 라우트는 넘기지 않는다
  modeOf = resolveMode,
}) {
  const hits = new Map(); // ip → 요청 시각 목록
  const sends = []; // 이 인스턴스의 실제 발송 시도 시각 — IP 와 무관한 전체 상한
  // `${mode}:${requestId}` → { state: 'pending'|'done'|'failed'|'unknown'|'rejected', fingerprint, at, emailId }
  const seen = new Map();
  const SEEN_TTL = 24 * 60 * 60_000; // Resend 멱등키 보관 기간과 같게

  // 이 요청에 적용할 모드 — test 는 테스트 토큰이 맞을 때만, 아니면 disabled
  const modeFor = (env, deployContext, request) => {
    const mode = modeOf(env.CAREER_MODE, deployContext);
    if (mode !== 'test') return mode;
    const access = testAccess(env, request?.headers.get(CAREER_TEST_TOKEN_HEADER));
    if (access === 'unconfigured') console.error('[career-apply] 발송 설정 오류: CAREER_TEST_TOKEN 없음 또는 형식 오류(32자 이상, 공백 없음)');
    return access === 'ok' ? 'test' : 'disabled';
  };

  const prune = (t) => {
    for (const [k, list] of hits) {
      const kept = list.filter((x) => t - x < rateLimit.windowMs);
      if (kept.length) hits.set(k, kept);
      else hits.delete(k);
    }
    while (sends.length && t - sends[0] >= sendCap.windowMs) sends.shift();
    for (const [k, v] of seen) if (t - v.at > SEEN_TTL) seen.delete(k);
    while (seen.size > 2000) seen.delete(seen.keys().next().value);
  };

  /** GET — 화면이 접수 가능 여부를 알 수 있도록 모드와 서버 시각만 알려준다 (수신자·설정은 노출하지 않음) */
  const status = ({ env, deployContext, request }) => {
    let mode = modeFor(env, deployContext, request);
    const { problem } = SENDING.has(mode) ? checkMailConfig(env, deployContext, mode) : { problem: '' };
    if (problem) {
      console.error(`[career-apply] 발송 설정 오류: ${problem}`);
      mode = 'disabled';
    }
    return json(200, { ok: true, mode, serverTime: now() });
  };

  /** POST — 지원서 검증 후 mock 은 메일 생성까지, test 는 테스트 수신자, live 는 회사 관리자 수신자에게 실제 발송 */
  const submit = async (request, { env, deployContext, ip }) => {
    // 1. 모드 — disabled 면 본문을 읽지 않는다
    const mode = modeFor(env, deployContext, request);
    if (mode === 'disabled') return fail(503, 'disabled', '현재 온라인 지원 접수가 열려 있지 않습니다. 지원서는 전송되지 않았습니다.');
    const config = SENDING.has(mode) ? checkMailConfig(env, deployContext, mode) : null;
    if (config?.problem) {
      console.error(`[career-apply] 발송 설정 오류: ${config.problem}`);
      return fail(503, 'unavailable', '지원서는 전송되지 않았습니다. 잠시 후 다시 시도해 주세요.', { retryable: true });
    }

    // 2. 출처·형식 — 본문 파싱 전. 브라우저는 POST 에 Origin 을 항상 붙인다(없으면 스크립트 직접 호출로 본다)
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if (!origin || origin !== new URL(request.url).origin || (fetchSite && fetchSite !== 'same-origin')) {
      return fail(403, 'forbidden', '허용되지 않은 요청입니다.');
    }
    if (!/^multipart\/form-data;\s*boundary=/i.test(request.headers.get('content-type') ?? '')) {
      return fail(415, 'unsupported_media_type', BAD_FORM);
    }

    // 3. 요청 횟수 제한 (인스턴스 메모리 기준). IP 는 플랫폼이 준 값(Netlify context.ip)만 쓴다
    const t = now();
    prune(t);
    const key = ip || 'unknown';
    const list = hits.get(key) ?? [];
    if (list.length >= rateLimit.max) {
      return fail(429, 'rate_limited', '짧은 시간에 요청이 많았습니다. 10분 뒤 다시 시도해 주세요. 지원서는 전송되지 않았습니다.', { retryable: true });
    }
    hits.set(key, [...list, t]);

    const body = await readBodyLimited(request, MAX_REQUEST_BYTES).catch(() => undefined);
    if (body === null) {
      return fail(413, 'too_large', `요청 용량이 너무 큽니다. 첨부파일 합계를 ${formatBytes(CAREER_FILE_POLICY.totalMaxBytes)} 이하로 줄이거나 포트폴리오는 링크로 제출해 주세요.`);
    }
    let fd;
    try {
      if (body === undefined) throw new Error();
      fd = await new Response(body, { headers: { 'content-type': request.headers.get('content-type') } }).formData();
    } catch {
      return fail(400, 'bad_request', '지원서를 읽지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.');
    }

    // 4. 구조 — 허용된 항목만, 항목마다 한 번만, 텍스트/파일 종류 일치
    const textKeys = new Set(CAREER_FORM_FIELDS.text);
    const fileKeys = new Set(CAREER_FORM_FIELDS.file);
    for (const k of new Set(fd.keys())) {
      const values = fd.getAll(k);
      const isText = textKeys.has(k);
      if ((!isText && !fileKeys.has(k)) || values.length !== 1 || (typeof values[0] === 'string') !== isText) {
        return fail(400, 'bad_request', BAD_FORM);
      }
    }
    const text = (k) => (fd.get(k) ?? '').toString();
    const requestId = text('requestId');
    const submittedAt = Number(text('submittedAt'));
    if (!UUID.test(requestId) || !/^\d{13}$/.test(text('submittedAt'))) return fail(400, 'bad_request', BAD_FORM);
    // 허니팟 — 화면에 보이지 않는 칸이 채워져 있으면 자동 입력 프로그램으로 본다
    if (text('website') !== '') return fail(400, 'rejected', '요청을 처리할 수 없습니다.');
    // 최초 제출 시각은 브라우저가 서버 시각으로 보정해 보낸다 — 재시도 허용 시간을 넘었거나 미래면 받지 않는다
    if (submittedAt < t - SUBMIT_WINDOW_MS || submittedAt > t + FUTURE_SKEW_MS) {
      return fail(409, 'request_expired', '처음 제출한 지 오래되어 같은 요청으로 다시 보낼 수 없습니다. 이전 제출이 이미 접수됐을 수 있습니다. 확인 후 필요하면 새 지원서로 제출해 주세요.');
    }

    // 5. 값 검증 — 화면과 같은 규칙, 직무는 서버 콘텐츠 기준(채용 중인 직무만)
    const positions = (await getPositions()).filter((p) => p.status === 'open');
    const resume = fd.get('resume');
    const portfolio = fd.get('portfolio');
    const fields = {
      name: text('name').trim(),
      phone: text('phone').trim(),
      email: text('email').trim(),
      region: text('region').trim(),
      position: text('position'),
      portfolioUrl: text('portfolioUrl').trim(),
    };
    const errors = validateApplication({
      ...fields,
      positions: positions.map((p) => p.id),
      resume: resume ?? null,
      portfolio: portfolio ?? null,
      consent: text('consent') === 'true',
    });

    // 6. 파일 실제 내용 — 시그니처가 확장자와 같은 형식이고, 그 형식의 구조를 갖춰야 한다 (악성코드 검사는 아님)
    const files = {};
    for (const [kind, file] of [['resume', resume], ['portfolio', portfolio]]) {
      if (!file || errors[kind]) continue;
      const bytes = Buffer.from(await file.arrayBuffer());
      const actual = detectFileType(bytes.subarray(0, 1024));
      if (!actual || actual !== typeOfExt(file.name)) {
        errors[kind] = `${CAREER_FILE_POLICY[kind].label} 파일의 실제 내용이 ${typeOfExt(file.name).toUpperCase() || '허용된'} 형식이 아닙니다. 확장자만 바꾼 파일은 첨부할 수 없습니다.`;
        continue;
      }
      const structure = inspectFileStructure(actual, bytes);
      if (structure) {
        errors[kind] = `${CAREER_FILE_POLICY[kind].label}: ${structure}`;
        continue;
      }
      files[kind] = { bytes, actual, originalName: file.name, size: file.size };
    }
    if (Object.keys(errors).length) {
      return fail(422, 'invalid', '입력 내용을 확인해 주세요.', { fields: errors });
    }
    // 동의는 지원자 화면에 표시된 문구 판 기준 — 문구가 바뀐 뒤 예전 화면에서 낸 동의는 받지 않는다
    const consentVersion = text('consentVersion');
    if (!CAREER_CONSENT_ACCEPTED.includes(consentVersion)) {
      return fail(409, 'consent_outdated', '개인정보 동의 문구가 변경되었습니다.', {
        fields: { consent: '동의 문구가 바뀌었습니다. 페이지를 새로고침해 바뀐 문구를 확인한 뒤 다시 동의해 주세요. (새로고침하면 입력 내용과 첨부파일을 다시 넣어야 합니다)' },
      });
    }

    // 7. 중복 — 메일 내용에 영향을 주는 모든 입력(파일 이름·내용, 동의 판, 최초 제출 시각)과 발송 설정까지 지문에 넣는다.
    //    mock·test 는 서로 다른 요청으로 본다
    const fp = createHash('sha256');
    for (const k of ['position', 'name', 'phone', 'email', 'region', 'portfolioUrl']) fp.update(`${k}=${fields[k]}\n`);
    fp.update(`consentVersion=${consentVersion}\nsubmittedAt=${submittedAt}\nfrom=${config?.from ?? ''}\nto=${config?.to ?? ''}\n`);
    for (const k of ['resume', 'portfolio']) {
      const f = files[k];
      fp.update(f ? `${k}:${f.originalName}:${f.bytes.length}\n` : `${k}:none\n`);
      if (f) fp.update(f.bytes);
    }
    const fingerprint = fp.digest('hex');
    const seenKey = `${mode}:${requestId}`;
    const prev = seen.get(seenKey);
    if (prev && prev.fingerprint !== fingerprint) {
      return fail(409, 'request_id_reused', '같은 지원서 요청으로 다른 내용이 들어왔습니다. 이전 제출이 이미 접수됐을 수 있습니다. 확인 후 필요하면 새 지원서로 제출해 주세요.');
    }
    if (prev?.state === 'pending') return fail(409, 'in_progress', '같은 지원서를 처리하고 있습니다. 잠시 후 같은 내용으로 다시 제출하면 결과를 확인할 수 있습니다.');
    if (prev?.state === 'done') return json(200, { ok: true, mode, duplicate: true, ...(prev.emailId && { emailId: prev.emailId }) });
    const at = prev?.at ?? t;

    // 8. 메일 생성 — 직무명은 서버 콘텐츠에서. 같은 입력이면 같은 메일이 나온다
    const position = positions.find((p) => p.id === fields.position);
    const who = fileSafe(fields.name);
    const attach = (label, f) => f && { ...f, filename: `${label}_${who}.${EXT_OF_TYPE[f.actual]}` };
    const mailFiles = { resume: attach('이력서', files.resume), portfolio: attach('포트폴리오', files.portfolio) };
    const mail = buildCareerEmail({ mode, position, fields, files: mailFiles, submittedAt: new Date(submittedAt), consentVersion, requestId });

    if (mode === 'mock') {
      seen.set(seenKey, { state: 'done', fingerprint, at });
      return json(200, { ok: true, mode, accepted: false });
    }

    // 9. 발송 — 모드별 서버 설정(checkMailConfig)의 발신·수신자로만. 발신·수신·답장 주소는 클라이언트가 바꿀 수 없다
    if (sends.length >= sendCap.max) {
      return fail(429, 'rate_limited', '지금은 요청이 많으니 잠시 후 다시 시도해 주세요. 지원서는 전송되지 않았습니다.', { retryable: true });
    }
    sends.push(t);
    seen.set(seenKey, { state: 'pending', fingerprint, at });
    const mark = (state, extra = {}) => seen.set(seenKey, { state, fingerprint, at, ...extra });

    let result;
    try {
      result = await withTimeout(
        send(
          {
            from: config.from,
            to: [config.to],
            replyTo: fields.email,
            subject: mail.subject,
            html: mail.html,
            text: mail.text,
            attachments: Object.values(mailFiles).filter(Boolean).map((f) => ({
              filename: f.filename,
              content: f.bytes.toString('base64'),
              contentType: MIME_OF_TYPE[f.actual],
            })),
            tags: [{ name: 'category', value: 'career_apply' }, { name: 'mode', value: mode }],
          },
          // 모드별로 분리 — 같은 Resend 계정에서 test 와 live 가 같은 요청 ID 를 써도 서로의 결과를 돌려받지 않는다
          { idempotencyKey: `career-apply/${mode}/${requestId}` },
        ),
        sendTimeoutMs,
      );
    } catch (err) {
      // 네트워크 오류·시간 초과 — Resend 에 도달했는지 알 수 없다. 같은 요청 ID 로 다시 보내면 멱등키가 중복을 막는다
      mark('unknown');
      console.error('[career-apply] 발송 결과 불명', { name: err?.name === 'timeout' ? 'timeout' : 'exception' });
      return fail(504, 'send_unknown', '이미 접수됐을 수 있습니다. 같은 내용으로 다시 제출하면 중복 없이 처리됩니다.', { retryable: true });
    }

    const error = result?.error;
    if (error || !result) {
      const kind = classifySendError(error);
      console.error('[career-apply] 메일 발송 실패', { kind, name: error?.name, statusCode: error?.statusCode });
      if (kind === 'conflict') {
        mark('failed');
        return fail(409, 'request_id_reused', '이 지원서는 이미 접수되었을 수 있습니다. 수신 여부를 확인한 뒤 필요할 때만 새 지원서로 제출해 주세요.');
      }
      if (kind === 'in_progress') {
        mark('unknown');
        return fail(409, 'in_progress', '같은 지원서를 처리하고 있습니다. 잠시 후 같은 내용으로 다시 제출하면 결과를 확인할 수 있습니다.');
      }
      if (kind === 'rejected') {
        mark('rejected');
        return fail(502, 'send_rejected', '일시적인 문제가 발생했습니다. 지원서는 전송되지 않았습니다. 잠시 후 다시 시도해 주세요.');
      }
      mark('failed');
      return fail(502, 'send_failed', '일시적인 문제가 발생했습니다. 잠시 후 같은 내용으로 다시 제출해 주세요.', { retryable: true });
    }

    // Resend 가 이메일 ID 를 주지 않았으면 접수 여부를 알 수 없다 — 성공으로 보지 않는다
    const emailId = typeof result.data?.id === 'string' && result.data.id ? result.data.id : '';
    if (!emailId) {
      mark('unknown');
      console.error('[career-apply] 발송 결과 불명', { name: 'missing_email_id' });
      return fail(504, 'send_unknown', '이미 접수됐을 수 있습니다. 같은 내용으로 다시 제출하면 중복 없이 처리됩니다.', { retryable: true });
    }
    mark('done', { emailId });
    // Resend 가 발송 요청을 받았다는 뜻일 뿐 배달 완료가 아니다 — 배달 여부는 Resend 대시보드(Emails)·수신함에서 확인
    console.info('[career-apply] Resend 발송 요청 접수', { emailId });
    return json(200, { ok: true, mode, accepted: true, emailId });
  };

  return { status, submit };
}
