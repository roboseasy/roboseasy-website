// 채용 지원서 입력 규칙 — 지원서 화면(/career/apply)과 /api/career-apply 가 같은 기준을 쓴다.
// 브라우저 번들에도 들어가므로 비밀값·서버 전용 값(수신자, API 키 등)을 여기에 두지 않는다.
// 클라이언트 검사는 안내용이고 우회할 수 있다 — 서버(career-apply.server.mjs)가 같은 함수로 다시 검사한다.
//
// 용량은 1000 단위(1MB = 1,000,000 bytes)로 계산·표시한다 (OS 파일 탐색기 표기와 맞춤).
// Netlify 동기 함수는 요청 본문 6MB 이지만 파일 업로드 같은 바이너리 본문은 Base64 로 인코딩돼
// 실효 한도가 약 4.5MB 다 (docs.netlify.com/build/functions/configuration). 첨부 합계 4MB 에
// 텍스트 필드·multipart 경계 여유를 더한 MAX_REQUEST_BYTES 가 그 안쪽에 있어야 한다.

const MB = 1_000_000;

export const CAREER_FILE_POLICY = {
  resume: { label: '이력서', exts: ['pdf'], mimes: ['application/pdf'], maxBytes: 3 * MB },
  portfolio: {
    label: '포트폴리오',
    exts: ['pdf', 'png', 'jpg', 'jpeg'],
    mimes: ['application/pdf', 'image/png', 'image/jpeg'],
    maxBytes: 4 * MB,
  },
  totalMaxBytes: 4 * MB,
};

/** 요청 본문 전체 상한 — 첨부 합계와 별개. 넘으면 서버가 본문을 파싱하지 않고 거부한다 */
export const MAX_REQUEST_BYTES = 4.2 * MB;

/** 텍스트 항목 최대 길이 — 지원서 input maxlength 도 이 값을 쓴다 */
export const MAX_LEN = { name: 50, phone: 20, email: 100, region: 30, portfolioUrl: 500, fileName: 150 };

/**
 * 운영 온라인 접수가 열려 있는지 — 운영 발송 모드가 아직 없어 항상 false.
 * 공고·상세·하단 바의 지원 버튼 문구가 이 값을 따른다 (false 면 '지원서 미리보기'와 접수 준비 중 안내).
 * 서버의 최종 차단(production 은 항상 disabled)과 별개로 화면 안내만 정한다. 운영 모드를 추가할 때 함께 바꾼다.
 */
export const CAREER_ONLINE_APPLY_OPEN = false;

/**
 * 지원서 동의 문구 판 — 동의 문구를 바꾸면 반드시 함께 올린다.
 * 화면이 표시한 판을 함께 보내고, 서버는 CAREER_CONSENT_ACCEPTED 에 없는 판이면 재동의를 요구한다.
 */
export const CAREER_CONSENT_VERSION = '2026-12-10';
/** 서버가 받는 동의 문구 판 — 문구를 바꾸면 이전 판을 빼서 이전 화면으로 낸 동의를 받지 않는다 */
export const CAREER_CONSENT_ACCEPTED = [CAREER_CONSENT_VERSION];

/** 서버로 보내는 FormData 항목 — 이 밖의 항목이 오면 서버가 거부한다. website 는 허니팟 */
export const CAREER_FORM_FIELDS = {
  text: ['position', 'name', 'phone', 'email', 'region', 'portfolioUrl', 'consent', 'consentVersion', 'requestId', 'submittedAt', 'website'],
  file: ['resume', 'portfolio'],
};

/**
 * 서버 응답 코드별 요청 ID 처리 — 발송됐을 수 있는 결과 뒤에 새 ID 로 다시 보내면 중복 발송된다.
 *  - keep: 같은 ID·같은 최초 제출 시각으로 재시도 (입력을 바꿔도 유지 — 서버·Resend 가 내용 불일치를 거부)
 *  - ask:  이미 발송됐을 수 있음 — 지원자가 '새 지원서로 제출'을 직접 눌러야 새 ID
 *  - renew: 이번 시도는 발송되지 않았음이 확실 — 이전 시도도 확실하면 다음 제출은 새 ID
 *  - free: 발송 시도 전 단계에서 끝남 — 이전 상태(결과 불명 포함)를 그대로 둔다
 * 모르는 코드·코드 없는 응답(플랫폼 오류 페이지, 규격 외 JSON)은 결과를 알 수 없으므로 keep
 * @returns {'keep'|'ask'|'renew'|'free'}
 */
const FREE_CODES = ['invalid', 'bad_request', 'rejected', 'forbidden', 'too_large', 'unsupported_media_type', 'rate_limited', 'disabled', 'unavailable', 'consent_outdated'];
export function requestIdAction(code) {
  if (['request_id_reused', 'request_expired'].includes(code)) return 'ask';
  if (code === 'send_rejected') return 'renew';
  if (FREE_CODES.includes(code)) return 'free';
  return 'keep';
}

// ─── 화면의 요청 상태 — 제출 시점 스냅샷 기준 ───
// requestId·submittedAt: 그 지원서 요청의 ID 와 최초 제출 시각(재시도에도 그대로 — 서버 중복 판정과 Resend 멱등키의 기준)
// snapshot: 마지막으로 보낸 입력·첨부 요약. unsure: 그 요청이 발송됐는지 모르는 상태
// 입력 이벤트로는 상태를 바꾸지 않는다 — 전송 중에 입력을 고쳐도 진행 중인 요청 정보가 사라지지 않는다
export const NO_REQUEST = Object.freeze({ requestId: '', submittedAt: 0, snapshot: '', unsure: false });

/**
 * 제출 직전 — 이어 쓸지 새로 만들지. 결과가 불명확하면 내용이 바뀌어도 이어 쓰고(서버가 다른 내용이면 거부),
 * 확실한 상태에서 내용이 바뀌었으면 새 요청으로 만든다. fresh() 는 { requestId, submittedAt } 를 돌려준다
 */
export function requestForSubmit(state, snapshot, fresh) {
  if (state.requestId && (state.unsure || state.snapshot === snapshot)) return { ...state, snapshot };
  return { ...fresh(), snapshot, unsure: false };
}

/** 응답 뒤 상태. ok 는 서버가 접수 결과를 확정해 준 경우만, code 는 응답 코드(연결 실패·읽을 수 없는 응답은 '') */
export function requestAfterResponse(state, { ok, code }) {
  if (ok) return { ...state, unsure: false };
  const action = requestIdAction(code);
  if (action === 'keep' || action === 'ask') return { ...state, unsure: true };
  if (action === 'renew' && !state.unsure) return NO_REQUEST;
  return state;
}

/** <input accept> 값 — 파일 선택 창만 거른다. 드래그 앤 드롭은 통과하므로 checkFile 로 다시 검사한다 */
export const acceptOf = (kind) => {
  const p = CAREER_FILE_POLICY[kind];
  return [...p.exts.map((e) => `.${e}`), ...p.mimes].join(',');
};

export const formatBytes = (n) => (n >= MB ? `${+(n / MB).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1000))}KB`);

// 마지막 확장자만 본다 — '이력서.pdf.exe' 는 exe 로 판정된다
const extOf = (name) => (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();

// 제어문자·줄바꿈·유니코드 줄 구분자·방향 제어문자(RLO 로 확장자를 뒤집어 보이게 하는 수법)
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
export const hasUnsafeChars = (v) => UNSAFE_CHARS.test(v);

// 실행·스크립트로 해석될 수 있는 확장자 — 'cv.exe.pdf' 처럼 중간에 끼워 넣은 다중 확장자 우회를 막는다
const RISKY_EXTS = new Set([
  'exe', 'com', 'bat', 'cmd', 'scr', 'msi', 'dll', 'js', 'mjs', 'vbs', 'vbe', 'jse', 'wsf', 'ps1', 'sh',
  'jar', 'hta', 'html', 'htm', 'svg', 'php', 'lnk', 'reg', 'app', 'dmg', 'iso', 'zip', 'rar', '7z',
]);

/** 파일 이름 자체의 안전성 — 오류 문구, 통과하면 '' */
export function checkFileName(name) {
  if (!name || name.length > MAX_LEN.fileName) return `파일 이름은 ${MAX_LEN.fileName}자 이내여야 합니다. 파일 이름을 줄여 다시 첨부해 주세요.`;
  if (hasUnsafeChars(name) || /[\\/]/.test(name) || name.includes('..') || name.startsWith('.')) {
    return '파일 이름에 사용할 수 없는 문자가 있습니다. 파일 이름을 바꿔 다시 첨부해 주세요.';
  }
  const inner = name.split('.').slice(1, -1).map((e) => e.toLowerCase());
  if (inner.some((e) => RISKY_EXTS.has(e))) return '확장자가 여러 개인 파일은 첨부할 수 없습니다. 파일 이름을 바꿔 다시 첨부해 주세요.';
  return '';
}

/**
 * 파일 한 개 검사(이름·형식·크기). other 는 함께 첨부된 다른 파일(합산 용량 계산용).
 * 실제 내용(시그니처)은 detectFileType 으로 서버에서 따로 본다.
 * @returns {string} 오류 문구, 통과하면 ''
 */
export function checkFile(kind, file, other) {
  const p = CAREER_FILE_POLICY[kind];
  const allowed = p.exts.map((e) => e.toUpperCase()).filter((e) => e !== 'JPEG').join(', ');
  const nameErr = checkFileName(file.name);
  if (nameErr) return nameErr;
  if (!p.exts.includes(extOf(file.name)) || (file.type && !p.mimes.includes(file.type))) {
    return `${p.label}는 ${allowed} 파일만 첨부할 수 있습니다. 선택한 파일: ${file.name}`;
  }
  if (file.size === 0) return `빈 파일입니다. 내용이 있는 ${p.label} 파일을 다시 선택해 주세요.`;
  if (file.size > p.maxBytes) {
    return `${p.label} 파일은 최대 ${formatBytes(p.maxBytes)}까지 첨부할 수 있습니다. 선택한 파일은 ${formatBytes(file.size)}입니다.`;
  }
  const total = file.size + (other?.size ?? 0);
  if (total > CAREER_FILE_POLICY.totalMaxBytes) {
    return `첨부파일 합계가 ${formatBytes(CAREER_FILE_POLICY.totalMaxBytes)}를 넘습니다(현재 ${formatBytes(total)}). 용량이 큰 포트폴리오는 아래 포트폴리오 링크로 제출해 주세요.`;
  }
  return '';
}

/**
 * 파일 앞부분 바이트(시그니처)로 실제 형식을 판별한다. 확장자만 바꾼 파일을 걸러내지만,
 * 형식이 맞는 파일 안의 악성 내용까지 검사하지는 않는다.
 * @param {Uint8Array} head 파일 앞부분 (PDF 판별에 최대 1024바이트 사용)
 * @returns {'pdf'|'png'|'jpeg'|''}
 */
export function detectFileType(head) {
  const starts = (sig) => sig.every((b, i) => head[i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (starts([0xff, 0xd8, 0xff])) return 'jpeg';
  // PDF 는 '%PDF-' 가 처음 1024바이트 안에 있으면 유효로 본다 (Acrobat 기준)
  const pdf = [0x25, 0x50, 0x44, 0x46, 0x2d];
  for (let i = 0; i + pdf.length <= Math.min(head.length, 1024); i++) {
    if (pdf.every((b, j) => head[i + j] === b)) return 'pdf';
  }
  return '';
}

/** 확장자 → 시그니처 형식 (jpg/jpeg → jpeg) */
export const typeOfExt = (name) => ({ pdf: 'pdf', png: 'png', jpg: 'jpeg', jpeg: 'jpeg' })[extOf(name)] ?? '';

// 메일 헤더(Reply-To)에 그대로 들어가므로 따옴표·꺾쇠·쉼표·세미콜론·콜론·역슬래시·괄호도 막는다
export const isEmail = (v) => /^[^\s@<>"',;:\\()[\]]+@[^\s@<>"',;:\\()[\].]+(\.[^\s@<>"',;:\\()[\].]+)+$/.test(v);

// 국내 휴대전화·유선(0으로 시작 9~11자리) 또는 +82 표기. 공백·하이픈·괄호는 허용한다.
export function isPhone(v) {
  if (!/^[\d\s()+-]+$/.test(v)) return false;
  const d = v.replace(/[\s()-]/g, '');
  return /^0\d{8,10}$/.test(d) || /^\+82\d{8,10}$/.test(d);
}

/** https 주소만 허용. 계정 정보(user:pass@)가 들어간 주소는 거부한다. 서버는 이 주소에 접속하지 않는다 */
export function isHttpsUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password;
  } catch {
    return false;
  }
}

const tooLong = (k, v) => v.length > MAX_LEN[k];

/**
 * 입력값 전체 검사. 오류가 있는 항목만 { 항목: 문구 } 로 돌려준다.
 * @param {{name:string, phone:string, email:string, region:string, position:string,
 *   positions:string[], resume:{name:string,size:number,type:string}|null,
 *   portfolio:{name:string,size:number,type:string}|null, portfolioUrl:string, consent:boolean}} v
 */
export function validateApplication(v) {
  const e = {};
  const name = v.name.trim();
  if (!name) e.name = '이름을 입력해 주세요.';
  else if (tooLong('name', name)) e.name = `이름은 ${MAX_LEN.name}자 이내로 입력해 주세요.`;
  else if (hasUnsafeChars(name) || /[<>]/.test(name)) e.name = '이름에 사용할 수 없는 문자가 있습니다.';

  const phone = v.phone.trim();
  if (!phone) e.phone = '연락처를 입력해 주세요.';
  else if (tooLong('phone', phone) || !isPhone(phone)) e.phone = '연락처 형식이 올바르지 않습니다. 예: 010-1234-5678';

  const email = v.email.trim();
  if (!email) e.email = '이메일을 입력해 주세요.';
  else if (tooLong('email', email) || !isEmail(email)) e.email = '이메일 형식이 올바르지 않습니다. 예: name@example.com';

  // 거주 지역은 시·도와 시·군·구까지만 받는다 — 번지·동·호수 같은 상세 주소는 숫자가 들어가므로 숫자를 거부한다
  const region = v.region.trim();
  if (tooLong('region', region)) e.region = `거주 지역은 시·구까지만 ${MAX_LEN.region}자 이내로 입력해 주세요.`;
  else if (hasUnsafeChars(region) || /[<>]/.test(region)) e.region = '거주 지역에 사용할 수 없는 문자가 있습니다.';
  else if (/[0-9０-９]/.test(region)) e.region = '상세 주소 없이 시·구까지만 입력해 주세요. 예: 서울시 강남구';

  if (!v.position) e.position = '지원할 직무를 선택해 주세요.';
  else if (!v.positions.includes(v.position)) e.position = '채용 중인 직무를 다시 선택해 주세요.';

  if (!v.resume) e.resume = '이력서 파일(PDF)을 첨부해 주세요.';
  else {
    // 합산 초과는 포트폴리오 쪽에만 표시한다 (링크 제출 안내가 그쪽에 맞다)
    const msg = checkFile('resume', v.resume, null);
    if (msg) e.resume = msg;
  }
  if (v.portfolio) {
    const msg = checkFile('portfolio', v.portfolio, v.resume);
    if (msg) e.portfolio = msg;
  }

  const url = v.portfolioUrl.trim();
  if (url && (tooLong('portfolioUrl', url) || !isHttpsUrl(url))) e.portfolioUrl = 'https:// 로 시작하는 전체 주소를 입력해 주세요.';

  if (!v.consent) e.consent = '개인정보 수집 및 이용에 동의해야 지원할 수 있습니다.';
  return e;
}
