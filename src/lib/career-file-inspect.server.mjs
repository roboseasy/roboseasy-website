// 채용 첨부파일 구조 검사 — 서버 전용 (node:zlib). 의존성 없이 Node 내장 기능만 쓴다.
//
// 하는 일: 시그니처가 맞는 파일이 실제로 그 형식의 기본 구조를 갖췄는지, PDF 에 실행형 요소 이름이 있는지 본다.
// 하지 않는 일: 백신 검사. 여기를 통과해도 악성 콘텐츠(취약점을 노린 이미지·PDF 등)가 없다는 보장은 아니다.
//   - PDF 는 객체 사전과 객체 스트림(ObjStm)만 본다. 그 밖의 압축 스트림(본문·글꼴·이미지)·xref 스트림 항목은 풀지 않는다
//   - 이미지는 청크·세그먼트 구조만 보고 픽셀 데이터를 해석하지 않는다
import { inflateSync, constants as zc } from 'node:zlib';

const BROKEN = '파일이 손상되었거나 형식이 올바르지 않습니다. 원본 프로그램에서 다시 저장한 파일을 첨부해 주세요.';
const TRAILING = '파일 끝에 다른 데이터가 붙어 있어 받을 수 없습니다. 원본 프로그램에서 다시 저장한 파일을 첨부해 주세요.';
const PDF_ACTIVE = 'PDF 에 스크립트·첨부파일·외부 실행 같은 동작 요소가 들어 있어 받을 수 없습니다. "PDF로 인쇄/저장"으로 다시 만든 파일을 첨부해 주세요.';
const PDF_ENCRYPTED = '암호가 걸리거나 보호된 PDF 는 받을 수 없습니다. 보호를 해제한 PDF 로 다시 저장해 첨부해 주세요.';
const PDF_TOO_COMPLEX = 'PDF 구조가 너무 복잡해 확인할 수 없습니다. "PDF로 인쇄/저장"으로 다시 만든 파일을 첨부해 주세요.';

// ─── PNG: IHDR 로 시작, 모든 청크 CRC 일치, IDAT 존재, IEND 로 끝나고 그 뒤에 데이터 없음 ───
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function inspectPng(b) {
  let off = 8;
  let sawIdat = false;
  for (let first = true; off + 12 <= b.length; first = false) {
    const len = b.readUInt32BE(off);
    const type = b.toString('latin1', off + 4, off + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || off + 12 + len > b.length) return BROKEN;
    if (crc32(b.subarray(off + 4, off + 8 + len)) !== b.readUInt32BE(off + 8 + len)) return BROKEN;
    if (first && (type !== 'IHDR' || len !== 13 || !b.readUInt32BE(off + 8) || !b.readUInt32BE(off + 12))) return BROKEN;
    if (type === 'IDAT') sawIdat = true;
    off += 12 + len;
    if (type === 'IEND') return !sawIdat ? BROKEN : off === b.length ? '' : TRAILING;
  }
  return BROKEN;
}

// ─── JPEG: SOI 뒤 세그먼트 길이가 맞고, SOF(프레임) 뒤 SOS(스캔)가 있고, 그 뒤에 EOI 가 있다 ───
// EOI 뒤 데이터는 허용한다 — 일부 휴대폰 카메라가 정상적으로 덧붙이는 정보가 있다
function inspectJpeg(b) {
  let off = 2;
  let sawFrame = false;
  while (off + 4 <= b.length) {
    if (b[off] !== 0xff) return BROKEN;
    const m = b[off + 1];
    if (m === 0xff) { off += 1; continue; } // 채움 바이트
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { off += 2; continue; } // 길이 없는 마커
    if (m === 0xd9) return BROKEN; // 스캔 전에 끝남
    const len = b.readUInt16BE(off + 2);
    if (len < 2 || off + 2 + len > b.length) return BROKEN;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) sawFrame = true;
    if (m === 0xda) return sawFrame && b.indexOf(Buffer.from([0xff, 0xd9]), off + 2 + len) !== -1 ? '' : BROKEN;
    off += 2 + len;
  }
  return BROKEN;
}

// ─── PDF ───
// 1) 기본 형식: 끝부분 startxref·%%EOF, startxref 가 가리키는 곳에 xref 표(또는 xref 스트림 객체)가 있고,
//    xref 표면 사용 중(n) 항목이 모두 해당 번호의 객체를 가리킨다 — 가운데가 잘리거나 끼어든 파일을 거른다.
//    xref 스트림(PDF 1.5+)은 위치만 보고 항목은 풀지 않는다
// 2) 암호화·실행형 요소: PDF 문법 단위(이름 토큰)로만 본다. 문자열 (…)·<…>, 주석, 스트림 본문(글꼴·이미지·메타데이터 XML)은
//    건너뛰므로 링크 주소·제목·본문 글자에 '/JS' 같은 글자가 있어도 걸리지 않는다. 객체 스트림(ObjStm)은 풀어서 같은 방식으로 본다
// 이 검사는 형식 확인이지 악성코드 검사가 아니다 — 다른 압축 스트림 안의 내용, 렌더러 취약점을 노린 데이터는 보지 않는다
const ACTIVE_NAMES = new Set(['JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia', 'XFA', 'SubmitForm', 'ImportData', 'GoToE', 'Sound', 'Movie']);
const PER_STREAM_MAX = 10_000_000;
const TOTAL_INFLATE_MAX = 30_000_000;
const DELIM = /[\s()<>[\]{}/%]/;
const unescapeName = (n) => n.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** PDF 본문을 토큰 단위로 훑어 이름 토큰을 onName, 스트림을 onStream(사전 텍스트, 본문 시작, 끝) 으로 넘긴다 */
function scanPdf(s, onName, onStream) {
  let objStart = 0;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === '%') { // 주석 — 줄 끝까지
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
    } else if (c === '(') { // 문자열 — 괄호 중첩과 \ 이스케이프
      let depth = 0;
      for (; i < s.length; i++) {
        if (s[i] === '\\') i++;
        else if (s[i] === '(') depth++;
        else if (s[i] === ')' && --depth === 0) { i++; break; }
      }
    } else if (c === '<' && s[i + 1] === '<') { // 사전 시작 — 두 번째 < 를 16진 문자열로 보지 않게 함께 넘긴다
      i += 2;
    } else if (c === '<') { // 16진 문자열
      const j = s.indexOf('>', i);
      i = j === -1 ? s.length : j + 1;
    } else if (c === '/') {
      let j = i + 1;
      while (j < s.length && !DELIM.test(s[j])) j++;
      onName(unescapeName(s.slice(i + 1, j)));
      i = j;
    } else if (s.startsWith('obj', i) && /\s/.test(s[i - 1] ?? ' ') && DELIM.test(s[i + 3] ?? ' ')) {
      objStart = i;
      i += 3;
    } else if (s.startsWith('stream', i) && /[\s>]/.test(s[i - 1] ?? ' ') && (s[i + 6] === '\n' || s[i + 6] === '\r')) {
      const body = i + 6 + (s[i + 6] === '\r' && s[i + 7] === '\n' ? 2 : 1);
      const dict = s.slice(objStart, i);
      // 직접 적힌 /Length 가 맞으면 그 길이를, 아니면 첫 endstream 을 끝으로 본다
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      let end = len ? body + Number(len[1]) : -1;
      if (end < 0 || !/^\s*endstream/.test(s.slice(end, end + 32))) end = s.indexOf('endstream', body);
      if (end === -1) return BROKEN;
      const r = onStream(dict, body, end);
      if (r) return r;
      i = s.indexOf('endstream', end) + 9;
    } else i++;
  }
  return '';
}

/** startxref 가 가리키는 xref 와 그 항목이 실제 객체 위치와 맞는지 */
function checkXref(s) {
  // %%EOF 뒤에 주석 등이 붙는 생성기(CUPS 등)가 있어 끝 2KB 안의 마지막 startxref 를 쓴다
  const m = [...s.slice(-2048).matchAll(/startxref\s+(\d+)\s+%%EOF/g)].pop();
  if (!m) return BROKEN;
  const at = Number(m[1]);
  if (at >= s.length) return BROKEN;
  const rest = s.slice(at, at + 64);
  if (/^\s*\d+\s+\d+\s+obj\b/.test(rest)) {
    // xref 스트림(PDF 1.5+) — 가리킨 객체의 사전(stream 키워드 앞)이 /Type /XRef 여야 한다. 일반 객체를 가리키면 손상
    const obj = s.slice(at, at + 8192);
    const end = /\b(stream|endobj)\b/.exec(obj); // 이 객체 안에서만 본다 — endobj 가 먼저면 스트림이 아님
    return end?.[1] === 'stream' && /\/Type\s*\/XRef\b/.test(obj.slice(0, end.index)) ? '' : BROKEN;
  }
  if (!/^\s*xref\b/.test(rest)) return BROKEN;
  const sec = /^\s*xref\s*/.exec(rest)[0].length;
  let i = at + sec;
  const head = /^(\d+)\s+(\d+)\s*?(?:\r\n|\r|\n| )/y;
  for (;;) {
    head.lastIndex = 0;
    const h = head.exec(s.slice(i, i + 40));
    if (!h) break; // trailer 에 도달
    const [first, count] = [Number(h[1]), Number(h[2])];
    i += h[0].length;
    for (let k = 0; k < count; k++, i += 20) {
      const e = /^(\d{10}) (\d{5}) ([nf])/.exec(s.slice(i, i + 20));
      if (!e) return BROKEN;
      if (e[3] !== 'n') continue;
      const off = Number(e[1]);
      if (!new RegExp(`^\\s*${first + k}\\s+${Number(e[2])}\\s+obj\\b`).test(s.slice(off, off + 40))) return BROKEN;
    }
  }
  return /^\s*trailer\b/.test(s.slice(i, i + 40)) ? '' : BROKEN;
}

function inspectPdf(b) {
  const s = b.toString('latin1');
  const broken = checkXref(s);
  if (broken) return broken;
  let total = 0;
  let found = '';
  const onName = (n) => {
    if (found) return;
    if (n === 'Encrypt') found = PDF_ENCRYPTED;
    else if (ACTIVE_NAMES.has(n)) found = PDF_ACTIVE;
  };
  const r = scanPdf(s, onName, (dict, body, end) => {
    // 객체 스트림 안의 객체는 압축돼 있다 — 풀어서 같은 방식으로 본다 (스트림 본문 자체는 다른 것도 보지 않는다)
    if (!/\/Type\s*\/ObjStm\b/.test(dict)) return '';
    if (!/\/Filter\s*\/FlateDecode\b/.test(dict)) return PDF_TOO_COMPLEX; // 다른·여러 겹 압축은 확인하지 않는다
    let out;
    try {
      out = inflateSync(b.subarray(body, end), { finishFlush: zc.Z_SYNC_FLUSH, maxOutputLength: PER_STREAM_MAX });
    } catch {
      return PDF_TOO_COMPLEX;
    }
    total += out.length;
    if (total > TOTAL_INFLATE_MAX) return PDF_TOO_COMPLEX;
    return scanPdf(out.toString('latin1'), onName, () => BROKEN) || found;
  });
  return r || found;
}

/**
 * 시그니처로 판별한 형식의 구조 검사.
 * @param {'pdf'|'png'|'jpeg'} type detectFileType 결과
 * @param {Buffer} bytes 파일 전체
 * @returns {string} 지원자에게 보여줄 오류 문구, 통과하면 ''
 */
export function inspectFileStructure(type, bytes) {
  if (type === 'png') return inspectPng(bytes);
  if (type === 'jpeg') return inspectJpeg(bytes);
  if (type === 'pdf') return inspectPdf(bytes);
  return BROKEN;
}

export const _test = { crc32 };
