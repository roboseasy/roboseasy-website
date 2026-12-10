// Career 공유 이미지(1200×630 PNG) 생성 — 사용법은 .agent/operations.md "공유 카드" 참고.
//   node scripts/career-og.mjs                       메인 + 모든 공고 → public/img/career_img/
//   node scripts/career-og.mjs designer              지정한 것만 (메인은 'career')
//   node scripts/career-og.mjs --guide --out <dir>   가운데 630×630 선을 그린 확인용 (public 에는 못 씀)
// 필요: 실행 중인 개발 서버(로봇팔 그림을 /career 화면에서 가져옴), Chrome, 로컬 폰트 파일 2개 (환경변수)
//   OG_FONT_KR  Pretendard 가변 폰트 (PretendardVariable.woff2)
//   OG_FONT_EN  Geist 가변 폰트 (woff2)
//   OG_SOURCE_URL  기본 http://localhost:4321/career     CHROME_BIN  기본 google-chrome
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const guide = args.includes('--guide');
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? resolve(args[outIdx + 1]) : join(ROOT, 'public/img/career_img');
const only = args.filter((a, i) => !a.startsWith('--') && (outIdx < 0 || i !== outIdx + 1));
const fail = (msg) => { console.error(`career-og: ${msg}`); process.exit(1); };

if (guide && outIdx < 0) fail('--guide 는 확인용이라 --out <폴더> 를 함께 지정해야 합니다 (public 에 쓰지 않음)');
const fonts = { kr: process.env.OG_FONT_KR, en: process.env.OG_FONT_EN };
for (const [k, f] of Object.entries(fonts)) {
  if (!f || !existsSync(f)) fail(`OG_FONT_${k.toUpperCase()} 폰트 파일이 없습니다: ${f || '(미지정)'} — operations.md 의 폰트 준비 참고`);
}
if (!existsSync(out)) fail(`출력 폴더가 없습니다: ${out}`);

// 로봇팔은 Career 히어로 그림을 그대로 쓴다 — 좌표축 화살표만 긴 영문 직함과 겹쳐 뺀다
const src = process.env.OG_SOURCE_URL ?? 'http://localhost:4321/career';
const page = await fetch(src).then((r) => (r.ok ? r.text() : fail(`${src} 응답 ${r.status}`)), (e) => fail(`${src} 에 접속하지 못했습니다 (npm run dev 실행 필요): ${e.message}`));
const svg = page.match(/<svg[^>]*cr-hero-tech__art[\s\S]*?<\/svg>/)?.[0].replace(/<g [^>]*cr-art__axes[\s\S]*?<\/g>/, '');
if (!svg) fail(`${src} 에서 로봇팔 그림(cr-hero-tech__art)을 찾지 못했습니다`);

// 직무명은 마지막 띄어쓰기에서 두 줄로 나눈다 (예: 홍보·마케팅 / 매니저)
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const twoLines = (t) => { const i = t.lastIndexOf(' '); return i < 0 ? esc(t) : `${esc(t.slice(0, i))}<br>${esc(t.slice(i + 1))}`; };
const dir = join(ROOT, 'src/content/careers');
const items = [
  { id: 'career', cls: 'main', eyebrow: 'WE ARE HIRING', h1: '함께할 동료를<br>찾습니다', sub: '로봇이 더 쉽고, 더 가까워지도록.' },
  ...readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    const d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    return { id: f.slice(0, -5), cls: 'job', eyebrow: 'CAREERS · 채용', h1: twoLines(d.title), sub: esc(d.titleEn) };
  }),
].filter((it) => !only.length || only.includes(it.id));
if (!items.length) fail(`해당 공고가 없습니다: ${only.join(', ')}`);

const url = (p) => pathToFileURL(p).href;
const css = `
@font-face{font-family:P;src:url('${url(fonts.kr)}') format('woff2');font-weight:45 920}
@font-face{font-family:G;src:url('${url(fonts.en)}') format('woff2');font-weight:100 900}
*{margin:0;box-sizing:border-box}
html,body{width:1200px;height:630px;overflow:hidden;background:#171717}
.card{position:relative;width:1200px;height:630px;background:#171717;color:#eee;font-family:P,sans-serif;overflow:hidden}
.dots{position:absolute;inset:0;background-image:radial-gradient(#eee 1px,transparent 1.2px);background-size:24px 24px;opacity:.06}
.glow{position:absolute;right:-140px;top:-170px;width:640px;height:640px;background:radial-gradient(circle,rgba(138,92,245,.24),transparent 65%)}
.art{position:absolute;right:-20px;top:100px;width:470px}
.text{position:absolute;left:330px;top:0;height:520px;width:520px;display:flex;flex-direction:column;justify-content:center}
.eyebrow{align-self:flex-start;font-family:G,P,sans-serif;font-weight:600;font-size:22px;letter-spacing:.14em;color:#c4b5fd;border:1.5px solid rgba(167,139,250,.55);background:rgba(138,92,245,.14);border-radius:999px;padding:7px 18px 7px 16px;margin-bottom:28px;display:flex;align-items:center;gap:10px}
.eyebrow i{width:9px;height:9px;border-radius:50%;background:#a78bfa;box-shadow:0 0 12px #8a5cf5}
h1{font-weight:800;color:#f5f5f5;letter-spacing:-.03em;line-height:1.12}
.main h1{font-size:76px}
.job h1{font-size:90px;letter-spacing:-.035em;line-height:1.08}
.sub{margin-top:24px;font-size:28px;font-weight:500;color:#c4c4c4}
.job .sub{font-family:G,P,sans-serif;font-size:32px;color:#a3a3a3;margin-top:18px;line-height:1.25}
.foot{position:absolute;left:330px;bottom:56px;display:flex;align-items:center;gap:18px;font-family:G,sans-serif;font-weight:500;font-size:22px;color:#a3a3a3}
.foot img{height:40px}
.bar{position:absolute;left:0;right:0;bottom:0;height:6px;background:linear-gradient(90deg,#8a5cf5,#a78bfa 60%,transparent)}
.sq{position:absolute;left:285px;top:0;width:630px;height:630px;outline:2px dashed #22d3ee}`;

const tmp = mkdtempSync(join(tmpdir(), 'career-og-'));
try {
  for (const it of items) {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>${css}</style></head><body><div class="card ${it.cls}">
<div class="dots"></div><div class="glow"></div><div class="art">${svg}</div>
<div class="text"><p class="eyebrow"><i></i>${it.eyebrow}</p><h1>${it.h1}</h1><p class="sub">${it.sub}</p></div>
<div class="foot"><img src="${url(join(ROOT, 'public/img/common_img/logo.webp'))}" alt=""><span>roboseasy.ai/career</span></div><div class="bar"></div>${guide ? '<div class="sq"></div>' : ''}
</div></body></html>`;
    const htmlFile = join(tmp, `${it.id}.html`);
    const png = join(out, `og-${it.id}${guide ? '-guide' : ''}.png`);
    writeFileSync(htmlFile, html);
    execFileSync(process.env.CHROME_BIN ?? 'google-chrome', ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${join(tmp, 'profile')}`, '--window-size=1200,630', '--virtual-time-budget=3000', `--screenshot=${png}`, url(htmlFile)], { stdio: 'ignore' });
    const head = readFileSync(png).subarray(16, 24);
    const [w, h] = [head.readUInt32BE(0), head.readUInt32BE(4)];
    const kb = Math.round(statSync(png).size / 1024);
    if (w !== 1200 || h !== 630) fail(`${png} 크기가 ${w}×${h} 입니다`);
    console.log(`${png}  ${w}×${h}  ${kb}KB${kb > 300 ? '  ⚠ 300KB 초과' : ''}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
