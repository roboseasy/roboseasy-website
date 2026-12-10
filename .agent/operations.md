# Operations — 배포·테스트·운영

로컬 개발부터 배포·운영까지의 절차와 주의사항. (구 tech-stack·workflows·known-issues의 운영 관련 내용 통합)

## 로컬 개발

```bash
npm install            # 의존성 설치 (최초 1회)
npm run dev            # http://localhost:4321 — 수정 시 자동 리로드
npm run build          # dist/ 생성 (정적 페이지 + SSR Functions)
# npm run preview 는 이 설정(output: 'hybrid' + netlify 어댑터)에서 지원되지 않는다 — npm run dev 또는 빌드 뒤 dist/ 를 정적 서빙
```

- **Node 20 LTS** 필요 (`.nvmrc`) — nvm 있으면 `nvm use`. 시스템 Node 18.20.8+면 Astro 4가 동작은 하지만 Netlify 빌드는 Node 20
- Astro 4로 핀됨 (`astro@^4.16.19`) — Astro 5는 Node 20+ 강제라 업그레이드 시 로컬 환경 먼저 확인

## 커밋 규칙

| Prefix | 용도 |
| --- | --- |
| `FEAT:` | 새 기능 / 새 페이지 |
| `ADD:` | 콘텐츠·리소스 추가 (이미지, docs 페이지 등) |
| `UPDATE:` | 기존 기능/UI 개선 |
| `FIX:` | 버그 수정 |
| `REFACTOR:` | 동작 변경 없는 코드 정리 |
| `DOCS:` | 문서/주석 변경 |
| `CHORE:` | 설정·메타데이터 변경 |

제목은 영어로 간결하게 (예: `FEAT: Add LeKiwi assembly guide`).

## 배포

main 브랜치 푸시 → Netlify가 자동으로 `npm run build` 실행 후 `dist/` 배포.

```bash
git push origin main
```

- 빌드 시간 보통 30초~1분, Netlify 대시보드에서 로그 확인
- `netlify.toml`: build command·publish·NODE_VERSION·`included_files`(견적서 엑셀 템플릿) 정의
- **알려진 빌드 경고(무시 가능)**: `@astrojs/netlify`의 "assets" experimental 경고 — 동작 무관한 업스트림 노이즈

## 환경변수 (Netlify Site configuration)

| 변수 | 용도 | 미설정 시 |
|---|---|---|
| `RESEND_API_KEY` | 회사 Resend 키. 문의 메일과 **채용 메일(test·live)이 같은 키**를 쓴다 | 빌드는 통과, 런타임에 폼 전송 실패 · 채용은 발송 중단 |
| `QUOTE_FROM` | 문의 메일 발신 주소. **채용 메일(test·live)도 같은 값을 발신 주소로 쓴다** — `@roboseasy.ai` 주소 하나여야 함(표시 이름 허용) | 문의 전송 실패 · 채용 발송 중단 |
| `QUOTE_TO` | 문의 메일 수신 주소 — **채용은 읽지 않는다** (채용 수신자는 모드별로 코드에 고정) | 문의 전송 실패 |
| `CAREER_MODE` | 채용 지원 API 모드 — `disabled`(기본)·`mock`·`test`·`live`. 그 밖의 값은 disabled. 켜지는 곳은 아래 "모드별 발송 설정" | disabled — 접수·발송 차단 |
| `CAREER_TEST_TOKEN` | **test 모드 접근 인증 토큰 (Deploy Previews 컨텍스트에만)** — 32~256자, 공백 없는 영문·숫자·기호(예: `openssl rand -hex 32` 결과). test 모드는 이 값과 같은 `x-career-test-token` 헤더가 있는 요청에만 열린다. 비밀값(Secret)으로 등록. Production 에는 넣지 않는다. 로컬 `npm run dev` 에서 test 를 쓸 때도 필요(셸이나 `.env` 에 가상 토큰) | test 모드가 누구에게도 열리지 않음(disabled) |
| `CAREER_FROM` / `CAREER_TO` | **로컬 개인 Resend 계정 예외 전용** — 로컬 `npm run dev` 에서 `CAREER_FROM=onboarding@resend.dev` 일 때만 `CAREER_TO`(그 계정 가입 이메일)로 보낸다. Netlify 에는 넣지 않는다 | 영향 없음 |

### 비밀값이 빌드 산출물에 들어가는 문제 (Astro 4)

- Astro 4 는 SSR 코드의 `import.meta.env` 를 빌드 때 치환한다 (`node_modules/astro/dist/vite-plugin-env`). 그 변수가 빌드 시점 `process.env` 에 있으면 런타임 `process.env.X` 조회로 바뀌지만, **`.env` 파일에만 있으면 값이 문자열 그대로 번들에 박힌다.** 파일에 env 객체를 통째로 쓰는 표현(`import.meta.env[key]` 등)이 있으면 그 파일에 이름이 나오는 변수 전부가 대상이다
- Netlify 빌드는 `.env` 가 없고 사이트 환경변수가 `process.env` 로 들어오므로 런타임 조회가 된다. **문제는 `.env` 가 있는 로컬에서 `npm run build` 할 때**다 — `.netlify/build`·`.netlify/v1` 의 함수 번들에 키가 평문으로 남는다 (git 제외 폴더지만, 로컬 빌드 결과를 `netlify deploy` 로 올리면 그대로 배포된다)
- 채용 API(`career-apply.ts`)와 문의 API(`contact.ts`)는 환경변수를 **요청 시점에만** 읽는다: Netlify 함수는 `process.env`, 로컬 개발 서버는 Vite `loadEnv` 로 `.env` 를 직접 읽는다(셸에서 준 값이 우선). 그래서 로컬 빌드여도 키·발신·수신 주소가 번들에 들어가지 않는다. 두 파일에는 env 객체 통째 표현을 주석에서도 쓰지 않는다 — 새 API 를 만들 때도 같은 방식을 따른다
- 로컬 빌드 결과물로 수동 배포(`netlify deploy`)하지 않는다 — 배포는 Git 연동 빌드만 쓴다
- `.env` 는 git 제외(`.env*`)이고 권한은 `600` 으로 둔다

**문의 API 런타임 조회 전환 (Codex C1) — 코드 수정 완료(2026-12-10), 배포·키 교체 남음**

- 예전: `contact.ts` 가 env 객체를 통째로 읽고(`[key]`) 모듈 최상단에서 Resend 객체를 만들어, `.env` 가 있는 곳에서 빌드하면 `RESEND_API_KEY`·`QUOTE_FROM`·`QUOTE_TO` 가 `contact.astro.mjs` 에 문자열로 박혔다. 2026-12 작업 중 실제 노출된 키는 이미 교체됨
- 지금: `runtimeEnv()`(개발 서버는 Vite `loadEnv`, 그 밖은 `process.env`)로 POST 처리 때 읽고, Resend 객체도 발송 직전에 만든다. 키가 비면 예전처럼 500 이지만 이제 JSON 응답(`이메일 전송에 실패했습니다.`)으로 돌려준다. 발신·수신·답장 주소·제목·본문·첨부·검증·견적서 생성은 그대로, Netlify 변수 이름도 그대로
- 검증(가짜 값, 네트워크 차단): `.env` 파일 방식·`process.env` 방식 격리 빌드 모두 `.netlify`·`dist` 에서 가짜 키·주소 0건 (수정 전 코드는 같은 조건에서 2파일 검출). 빌드된 함수에 런타임 가짜 값을 넣어 문의 14개 경우(잘못된 요청 6, 정상·구매 견적·Resend 오류, 견적서 다운로드 3, 채용 2)의 응답과 Resend 발송 인자(제목·본문·답장·첨부)가 수정 전과 같고, from/to/키는 런타임 값을 쓰는 것을 확인
- **남은 일 (배포 후)** — ① deploy-preview 에서 담당자가 문의 폼 1건 실제 수신 확인 ② 운영 배포 후 운영 문의 1건 확인 ③ Resend 새 키 발급 → Netlify `RESEND_API_KEY` 교체 → 재배포 → 문의 1건 확인 → 예전 키 폐기 ④ 운영 함수 번들에 키 문자열이 없는지 확인(값은 출력하지 않고 일치 여부만)
- Career 는 같은 키를 쓴다 — 키 교체(③) 뒤에는 문의·채용을 각 1건씩 다시 확인한다. 키 교체는 C1 수정이 운영에 배포된 뒤에만 의미가 있으므로 Career 운영 전환 배포 이후에 해도 된다(보수적으로 하려면 스위치 `false` 로 먼저 배포 → 키 교체 → 스위치 `true` 배포의 두 단계)

## 채용 지원 접수 (/career/apply → /api/career-apply)

### 상태: 운영 접수 닫힘

- **공고 상태(채용 중/마감)와 온라인 접수는 별개다.** 공고는 "채용 중"이어도 `CAREER_ONLINE_APPLY_OPEN = false`(`src/lib/career-apply.mjs`)인 동안 공고의 버튼은 "지원서 작성", 지원서 화면은 "온라인 접수 준비 중"으로 표시하고 제출해도 전송하지 않는다. 이 값을 `true` 로 바꾸는 것은 아래 "운영 전 필수 조건"을 모두 끝낸 뒤 회사 결정으로 한다
- 서버는 화면과 별도로 마지막에 막는다: 빌드 시점 Netlify `CONTEXT`(astro.config.mjs `define`)로 판정해 `mock`·`test` 는 로컬 `npm run dev` 와 deploy-preview·branch-deploy 에서만, `live` 는 production 이면서 `CAREER_ONLINE_APPLY_OPEN = true` 일 때만 켜진다. **지금(스위치 false)은 production 이 어떤 `CAREER_MODE` 여도 disabled.** 상태 조회(GET)가 실패해도 화면은 disabled 로 동작한다
  - `mock`: 서버 검증·메일 생성까지만, 발송 안 함 (API 키 불필요)
  - `test`: 문의와 같은 `RESEND_API_KEY`·`QUOTE_FROM` 으로 `khs0521@roboseasy.ai` 에만 실제 발송. **테스트 토큰(`CAREER_TEST_TOKEN`)이 맞는 요청에만** 열리고, 나머지 방문자에게는 disabled 와 같다
  - `live`: 같은 키·발신으로 `admin@roboseasy.ai` 에만 발송 (운영)
  - 개인 Resend 테스트 계정 예외: **로컬 `npm run dev` 에서만** `CAREER_FROM=onboarding@resend.dev` 이면 `CAREER_TO` 한 곳(Resend 가입 이메일)으로. 미리보기·production 에는 이 예외가 없다

### 모드별 발송 설정 (어느 변수를 읽는가)

`resolveMode`(켜지는 곳)와 `checkMailConfig`(발신·수신)가 정한다. 모드는 서버 환경변수·배포 컨텍스트·코드 스위치로만 정해지고 클라이언트 요청으로 바뀌지 않는다. **문의 API(`contact.ts`)의 발신·수신 설정은 건드리지 않는다** — 채용은 문의와 같은 키·발신 주소를 읽기만 하고, 수신자는 자기 것을 쓴다.

| 모드 | 켜지는 곳 | 키 | 발신 | 수신 |
|---|---|---|---|---|
| `mock` | 로컬·deploy-preview·branch-deploy | 필요 없음 | — (발송 안 함) | — |
| `test` | 로컬·deploy-preview·branch-deploy **+ 테스트 토큰이 맞는 요청만** | `RESEND_API_KEY` | `QUOTE_FROM` | **`khs0521@roboseasy.ai` 고정** (`CAREER_TEST_RECIPIENT`) |
| `test` (로컬 개인 계정 예외) | 로컬 `npm run dev` 만 | `RESEND_API_KEY`(로컬 `.env` 개인 키) | `CAREER_FROM` = `onboarding@resend.dev` | `CAREER_TO` (그 계정 가입 이메일 하나) |
| `live` | **production + 코드 스위치 `CAREER_ONLINE_APPLY_OPEN = true`** 일 때만 | `RESEND_API_KEY` | `QUOTE_FROM` | **`admin@roboseasy.ai` 고정** (`CAREER_LIVE_RECIPIENT`) |

- production 에서는 `mock`·`test` 가 켜지지 않고, 미리보기·로컬에서는 `live` 가 켜지지 않는다. 스위치가 `false`(현재)면 `CAREER_MODE=live` 여도 disabled
- `QUOTE_FROM` 은 `@roboseasy.ai` 주소 하나(표시 이름 허용)여야 한다. 없거나 다른 도메인·여러 주소·줄바꿈이면 다른 값으로 대체하지 않고 발송을 막는다(화면에는 `unavailable`, 로그에는 변수 이름만). **실제 Netlify 의 `QUOTE_FROM` 값은 확인하지 못했다** — 미리보기 GET 응답이 `mode: "test"` 면 통과한 것
- `RESEND_API_KEY` 는 앞뒤 공백을 잘라 쓰고, 비었거나 공백뿐이거나 중간에 공백·줄바꿈이 있으면 설정 오류로 발송하지 않는다
- 수신자는 환경변수로 바뀌지 않는다 — `QUOTE_TO`·`CAREER_TO` 에 다른 값이 있어도 test 는 khs0521, live 는 admin. 수신자를 바꾸려면 상수를 고치는 코드 변경이 필요하다
- test 메일은 제목 `[테스트]`·본문 "테스트 발송" 띠가 붙고, live 메일에는 붙지 않는다. Resend 멱등키·중복 기록은 모드별로 분리(`career-apply/<mode>/<요청 ID>`)
- live 경로는 점검 스크립트에서 `resolveMode(…, true)` 로 스위치를 켠 판정을 주입해 시험한다(가짜 Resend). 격리 빌드에서도 스위치를 켠 복사본으로 발송 경로만 확인했다(네트워크 차단)

### 회사 Resend 실제 발송 테스트 (승인 후, Deploy Preview 에서 토큰 인증으로)

미리보기 URL 은 공개 저장소의 PR 에 노출된다. 그래서 Netlify 사이트 전체의 공개 범위는 그대로 두고, **채용 API 의 test 모드만 테스트 토큰으로 잠근다**:
- 서버: `CAREER_MODE=test` 여도 요청 헤더 `x-career-test-token` 이 `CAREER_TEST_TOKEN` 과 같을 때만 test. 토큰이 없거나 틀리면 GET 은 `disabled`, POST 는 본문을 읽지 않고 503 `disabled` — **인증되지 않은 요청으로는 메일이 나가지 않는다**. 서버에 토큰 설정이 없거나 32자 미만이면 아무도 열 수 없다(로그: 변수 이름만)
- 화면: `/career/apply#test-token=<토큰>` 으로 열면 토큰을 그 탭의 sessionStorage 에만 두고 주소창에서 지운다(# 뒤 값은 서버·Referer 로 가지 않음). 같은 탭에서 채용공고 → 지원서로 이동해도 유지되고, 탭을 닫으면 사라진다
- 토큰을 가진 사람도 보낼 수 있는 곳은 `khs0521@roboseasy.ai` 하나뿐이고 제목에 `[테스트]` 가 붙는다. IP 별·전체 발송 횟수 제한은 그대로

필요 권한: Netlify Owner 또는 Developer(환경변수 편집·재배포). 아래 1·2·6 은 Netlify 설정 변경이라 **회사 담당자가 직접** 한다.

1. **사전 확인** — Project configuration › Environment variables 에서 `RESEND_API_KEY`·`QUOTE_FROM` 이 **Deploy Previews 컨텍스트에도 값이 있고 Scopes 에 Functions 가 포함**됐는지 확인(값은 열람·복사하지 않는다)
2. **토큰·모드 설정 (Deploy Previews 컨텍스트만)** — 터미널에서 `openssl rand -hex 32` 로 만든 64자 값을 `CAREER_TEST_TOKEN`(Secret, Functions 범위, **Deploy Previews 값만**)으로 등록, `CAREER_MODE` 의 Deploy Previews 값을 `disabled` → `test`. **Production 값은 건드리지 않는다**(`CAREER_MODE=disabled`, 토큰 없음). 토큰은 테스트하는 사람만 알고 채팅·PR·이슈에 붙이지 않는다
3. **재배포** — 환경변수는 새 배포부터 적용된다. PR #60 의 Netlify 배포 화면에서 "Retry deploy"(또는 새 커밋 푸시 — 승인 필요)
4. **잠금 확인 (토큰 없이)** — 새 시크릿 창에서 `https://deploy-preview-60--roboseasy.netlify.app/api/career-apply` → `"mode":"disabled"`, `/career/apply` → "온라인 접수 준비 중"이면 외부에는 닫혀 있는 것
5. **테스트 (토큰으로)** — 같은 브라우저 새 탭에서 `https://deploy-preview-60--roboseasy.netlify.app/career/apply#test-token=<토큰>` → 안내가 "[테스트] 테스트 발송 모드"인지 확인(아니면 1·2 설정 문제 — Netlify 함수 로그에 변수 이름이 찍힌다). 그 탭에서 세 직무 공고 → "지원서 작성" → 직무 자동 선택을 확인하고:
   - 유효성: 빈 칸 제출(오류 요약), 잘못된 이메일·연락처, 거주 지역 숫자, http 링크, 이력서 아닌 형식(.docx)·용량 초과 파일 거부
   - 정상: 가상 이름·`@example.com` 이메일·가상 PDF 이력서(+선택 포트폴리오)로 **직무당 1건씩 최대 3건** 제출 → "[테스트] 지원서가 접수되었습니다." 와 Resend 이메일 ID 확인
   - 중복: 성공 직후 같은 내용으로 한 번 더 제출 → "같은 지원서는 한 번만 접수됩니다"(메일 추가 발송 없음)
   - `khs0521@roboseasy.ai` 수신함: 제목 `[테스트] [RoboSEasy 채용] …`, 본문 테스트 띠, 첨부 열람, 답장 주소가 가상 지원자 주소인지 → Resend 대시보드에서 delivered 확인
   - 실패 화면: 접수 닫힘 화면은 4 에서 확인. 발송 실패 화면은 실제 장애를 만들 수 없어 점검 스크립트(가짜 Resend)로만 확인한다
6. **정리** — 테스트 메일 삭제, Deploy Previews 의 `CAREER_MODE` 를 `disabled` 로 되돌리고 `CAREER_TEST_TOKEN` 삭제 → 재배포 → 4 를 다시 해 닫힘 확인
- **로컬 빌드 결과를 `netlify deploy` 로 올리지 않는다**

### 운영 전환 (아래 "운영 전 필수 조건" 완료 + 회사 승인 후)

배포 구조: PR #60 은 `features/career-page` → `develop`. 운영(roboseasy.ai)은 `main` 푸시로 배포된다(위 "배포"). 아래 커밋·병합·Netlify 변경은 각각 승인 후 회사 담당자가 한다.

1. **미리보기 정리 확인** — Deploy Previews 컨텍스트의 `CAREER_MODE` 가 `disabled`, `CAREER_TEST_TOKEN` 삭제(위 테스트 6). Production 컨텍스트에는 토큰이 없어야 한다(있어도 production 에서는 test 가 켜지지 않지만 남길 이유가 없다)
2. **Production 환경변수** — `CAREER_MODE` 의 Production 값만 `live`(Secret 아님, Functions 범위). `RESEND_API_KEY`·`QUOTE_FROM` 은 문의와 같은 값 그대로. 이 단계만으로는 열리지 않는다 — 코드 스위치가 `false` 인 동안 production 은 어떤 `CAREER_MODE` 여도 disabled 라 순서상 먼저 해 둬도 안전하다
3. **운영 전환 커밋 (두 줄)** — ① `src/content/legal/privacy.md` 제13조 `[YYYY년 MM월 DD일]` → 실제 운영 배포일 ② `src/lib/career-apply.mjs` `CAREER_ONLINE_APPLY_OPEN = false` → `true`. 점검 두 개는 스위치 상태를 따라가므로 수정할 필요 없다. 커밋 전 `node src/lib/career-apply.check.mjs && node src/lib/career-apply.server.check.mjs` — 시행일이 자리표시면 실패한다. 커밋 예: `UPDATE: Career 온라인 지원 접수 시작`
4. **미리보기 확인** — 이 커밋의 deploy-preview 에서 공고 버튼이 "지원하기"로 바뀌고, `/api/career-apply` 는 `"mode":"disabled"`(미리보기에서는 live 가 켜지지 않는다)인지 확인
5. **병합·배포** — PR #60 → `develop` 병합 → `develop` → `main` 병합(운영 배포). 이 배포에 문의 API C1 수정·처리방침 개정도 함께 나간다
6. **운영 확인** — 시크릿 창에서 `https://roboseasy.ai/api/career-apply` → `"mode":"live"`, `/career/apply` 안내 "온라인 지원". 회사 담당자가 가상 정보·가상 PDF 로 1건 제출 → "지원서가 접수되었습니다." → `admin@roboseasy.ai` 수신(제목 `[RoboSEasy 채용] …`, `[테스트]` 없음, 첨부 열림) → Resend delivered 확인 → 테스트 메일 삭제. 문의 폼 1건도 확인(C1 배포 확인)
7. **되돌리기** — 가장 빠른 방법: Netlify Production `CAREER_MODE` 를 `disabled` 로 바꾸고 "Trigger deploy"(환경변수는 새 배포부터 적용) → `/api/career-apply` 가 `disabled`, 제출은 503. 화면 버튼까지 되돌리려면 스위치 `false` 커밋을 배포한다. 직전 배포로 "Publish deploy" 해도 된다(C1·처리방침도 같이 되돌아감에 주의)

- 처리 로직 `src/lib/career-apply.server.mjs`, 파일 구조 검사 `src/lib/career-file-inspect.server.mjs`, 화면·서버 공통 규칙 `src/lib/career-apply.mjs` (파일 정책·길이 제한·동의 문구 판 상수는 여기 한 곳)

### 요청 처리 순서와 응답

모드·설정 → 출처 확인 → multipart → IP 별 횟수 → 본문 상한 → 요청 ID·최초 제출 시각 형식 → 허니팟 → 제출 시각 범위 → 입력 검증(채용 중 직무만) → 파일 시그니처·구조 → 동의 문구 판 → 중복 → 메일 생성 → (mock 이면 종료) → 발송 횟수 상한 → 발송

| 응답 | 의미 | 화면의 요청 ID |
|---|---|---|
| 200 `accepted:true` + `emailId` | Resend 가 발송 요청을 받음. **배달 여부는 수신함·Resend 대시보드(Delivered·Bounced)로 확인** | 새로 |
| 200 `duplicate` | 같은 요청 ID·같은 내용 — 다시 보내지 않고 첫 결과(`emailId`)를 돌려줌 | 새로 |
| 504 `send_unknown` | 발송 중 예외·시간 초과(20초) 또는 Resend 가 성공이라면서 이메일 ID 를 주지 않음 — **발송됐는지 알 수 없음** | 유지 (같은 내용으로 재시도) |
| 502 `send_failed` | 일시 오류(429·5xx·상태 없음) | 유지 |
| 502 `send_rejected` | Resend 가 거부(4xx — 키·도메인·수신자·첨부 문제). 재시도해도 같으므로 설정 확인 | 새로 |
| 409 `in_progress` | 같은 요청이 처리 중 | 유지 |
| 409 `request_id_reused` | 같은 요청 ID 에 다른 내용 — 이전 제출이 접수됐을 수 있음 | 지원자가 "새 지원서로 제출"을 누를 때만 새로 |
| 409 `request_expired` | 최초 제출 시각이 30분 넘게 지남(또는 2분 넘게 미래) | 〃 |
| 409 `consent_outdated` | 지원자가 본 동의 문구 판이 서버 허용 목록에 없음 — 동의 체크를 풀고 다시 동의 요청 | 새로 |

- **요청 상태(화면)**: 제출 버튼을 누른 순간의 입력·첨부로 본문을 고정하고, 그 요약(snapshot)으로 요청 상태를 정한다 — 규칙은 `career-apply.mjs` 의 `requestForSubmit`·`requestAfterResponse` 한 곳. 입력 이벤트는 요청 상태를 바꾸지 않으므로 **전송 중에 입력을 고쳐도 진행 중인 요청 ID·최초 제출 시각이 사라지지 않는다**
  - 결과가 확실하면: 같은 내용 재제출은 같은 ID(서버가 `duplicate`), 내용이 바뀌면 새 ID
  - **결과 불명**(`send_unknown`·`send_failed`·`in_progress`·연결 실패·읽을 수 없는 응답·코드 없는 규격 외 JSON·모르는 코드) 뒤에는 이후 429·400·503 같은 "발송 전 단계" 응답이 와도 불명 상태를 유지하고 같은 ID·제출 시각으로만 보낸다. 내용을 고쳐 보내면 서버·Resend 가 `request_id_reused` 로 거부 → "이미 접수됐을 수 있습니다"
  - 새 ID 는 지원자가 "새 지원서로 제출"을 누르고 **중복 접수 가능성 확인 창(confirm)에 동의할 때만** 만든다
- **재시도와 내용 일치**: 메일의 "접수 일시"가 `submittedAt`(GET `serverTime` 으로 보정한 최초 제출 시각)이라 **다른 함수 인스턴스로 재시도해도 메일 내용·멱등키가 같다**. 멱등키는 `career-apply/<모드>/<요청 ID>` — test 와 live 가 같은 Resend 계정을 써도 서로의 결과를 돌려받지 않는다
- **재시도 사이에 메일 내용이 바뀌는 경우**: 공고 제목(콘텐츠 배포)이나 발신 설정이 첫 시도와 재시도 사이에 바뀌면 같은 멱등키에 다른 내용이 되어 Resend 가 409 로 거부한다 → 화면은 "이미 접수됐을 수 있습니다"(자동으로 새 키를 만들지 않음). 첫 시도가 실제로 발송되지 않았다면 지원자가 새 지원서로 다시 내야 한다. **첫 시도의 메일 내용을 인스턴스 간에 보관하려면 공유 저장소가 필요해 운영 전 조건으로 남긴다**
- 중복 판정 지문에는 메일 내용에 영향을 주는 모든 입력(항목 값, 파일 이름·내용, 동의 판, `submittedAt`, 발신·수신 설정)이 들어가고, mock 과 test 는 서로 다른 요청으로 본다
- 시간 초과: **서버 20초 < 브라우저 45초 < Netlify 동기 함수 실행 한도 60초**(docs.netlify.com/build/functions/configuration "Synchronous execution limit 60 seconds", 변경 불가). 서버는 Resend 호출을 20초에 끊고 `send_unknown`(504). 화면은 연결 실패·시간 초과·**본문을 읽을 수 없는 응답(플랫폼 502·504 등)** 이면 "서버 응답을 받지 못했습니다"로 같은 요청 ID 를 유지한다. 어댑터가 만든 SSR 함수에도 같은 한도가 적용되는지, 초과 시 응답 코드는 문서에 없어 **배포 환경에서 확인 필요**

### 입력·동의

- 동의 문구 판: `CAREER_CONSENT_VERSION`(화면 표시·전송), 서버 허용 목록 `CAREER_CONSENT_ACCEPTED`. **문구를 바꾸면 판을 올리고 허용 목록에서 예전 판을 빼야** 예전 화면으로 동의한 제출이 다시 동의를 받는다. 메일에 "지원자가 확인한 동의 문구 판"이 찍힌다
- 거주 지역은 선택, 30자, **숫자 불가**(번지·동·호수 같은 상세 주소 수집 방지) — 화면 안내와 서버 검증이 같은 규칙(`career-apply.mjs`)을 쓴다

### 첨부파일·링크

- **용량**: 첨부 합계 4MB(1000 단위), 요청 본문 상한 4.2MB. Netlify 동기 함수 요청은 6MB 지만 바이너리 본문은 Base64 로 인코딩돼 실효 약 4.5MB 다 (docs.netlify.com/build/functions/configuration). **실제 Netlify 업로드 한도는 배포 환경에서 따로 확인해야 한다** — 로컬 검증은 이 한도를 재현하지 않는다
- **기본 형식 검사** (의존성 없이 Node `zlib` 만): 확장자·MIME·시그니처에 더해
  - PNG: 청크 CRC, IHDR·IDAT·IEND, IEND 뒤 데이터 없음 / JPEG: 마커 순서 SOF→SOS→EOI
  - PDF: 끝 2KB 안 `startxref … %%EOF`, startxref 가 가리키는 곳에 xref 표(또는 xref 스트림 객체), xref 표의 사용 중 항목이 모두 해당 번호 객체를 가리킴 → 가운데 잘림·끼어든 데이터·위치 변조를 거른다. **xref 스트림(PDF 1.5+)은 가리킨 객체가 `/Type /XRef` 스트림인지까지만 보고(일반 객체를 가리키면 손상) 항목은 풀지 않는다**
  - PDF 실행형 요소(JavaScript·Launch·내장 파일·RichMedia·XFA·폼 전송 등)·암호화: **PDF 이름 토큰으로만** 판정한다. 문자열(링크 주소·제목·키워드)·주석·스트림 본문(본문·글꼴·이미지·메타데이터 XML)은 건너뛰므로 `/JS`·`/Sound` 같은 글자가 링크·메타데이터에 있어도 오탐하지 않는다. 객체 스트림(ObjStm, FlateDecode)은 풀어서 같은 방식으로 본다
  - 확인(2026-12): Chrome·Ghostscript 9/10·pdfTeX(객체 스트림·xref 스트림)·cairo·LibreOffice 4·StarOffice·groff·ROOT 로 만든 정상 PDF 20개 통과, 같은 파일로 만든 손상본 16개 거부, Ghostscript 로 만든 JavaScript·Launch·내장 파일 PDF 6개 거부. LibreOffice 최신판·MS Word·한글(HWP)·Adobe 로 만든 PDF 는 이 환경에서 만들 수 없어 **확인하지 못했다**
- **"형식 검사 통과" ≠ "악성코드 없음"**: 위 검사는 위장·손상 파일과 명백한 실행형 PDF 를 거르는 것이지 백신이 아니다. 본문·이미지 압축 스트림 안의 데이터, 렌더러·이미지 디코더 취약점을 노린 파일, 객체 스트림이 아닌 곳에 다른 압축으로 숨긴 내용은 통과할 수 있다. 악성 파일 대응은 아래 열람 절차와 메일 게이트웨이 검사(회사 결정)가 담당한다
- 링크: 메일에 링크 문자열과 **실제 도메인(punycode)** 을 함께 표시한다. 서버는 지원자 링크에 접속·검사하지 않는다
- **열람 절차(제안 — 회사 결정 필요)**: ① 첨부는 메일 클라이언트에서 바로 열지 말고 내려받아 백신(Windows Defender 등) 검사 후 연다 ② PDF 는 브라우저 PDF 뷰어(스크립트 미실행)로 연다 ③ 링크는 표시된 실제 도메인을 확인하고 연다 ④ 의심 파일은 열지 말고 메일을 격리 폴더로 옮긴 뒤 담당자에게 알린다 ⑤ 정식 운영 전에 메일 게이트웨이 첨부 검사(Google Workspace 등) 켜기 여부를 정한다

### 스팸·남용 방지

- **출처 확인**: `Origin` 헤더가 **반드시 있고** 사이트와 같아야 하며, `Sec-Fetch-Site` 가 있으면 `same-origin` 이어야 한다 (없으면 403). 브라우저 폼 제출은 항상 Origin 을 보내므로 정상 지원자는 영향 없음. 단 이 검사는 브라우저가 아닌 스크립트(헤더를 마음대로 넣는 클라이언트)는 막지 못한다
- **신뢰하는 클라이언트 IP**: Astro `clientAddress` = Netlify 함수 `context.ip` 만 쓴다. `X-Forwarded-For` 등 요청 헤더는 위조 가능하므로 쓰지 않는다
- IP 별 요청 10분 8회, 인스턴스 전체 실제 발송 10분 20회(Resend 무료 100/day 보호), 허니팟(화면에 보이지 않는 `website` 칸)이 채워지면 400 `rejected`
- **한계**: 횟수 제한·중복 기록은 **함수 인스턴스 메모리 기준**이라 인스턴스 간 공유되지 않는다 (콜드 스타트·여러 인스턴스면 초기화). 중복 발송은 Resend 멱등키(24시간)가 인스턴스와 무관하게 한 번 더 막지만, **인스턴스 간 공유 저장소 문제는 해결된 것이 아니다**

강화 방안 비교 (도입은 승인 필요 — 이번 작업에서 연동하지 않음):

| 방안 | 비용 | 복잡도 | 현재 구조와의 호환 |
|---|---|---|---|
| Netlify 코드 기반 Rate limiting | 모든 요금제, 프로젝트당 규칙 무료·Personal 2개 / Pro 5개 (docs.netlify.com …/rate-limiting, 2026-12-10 확인) | 낮음 — 설정만 | **Astro 가 만드는 SSR 함수에는 `export const config`(rateLimit)를 넣을 수 없다**(Netlify 문서 명시). 남는 방법은 `netlify.toml` 리다이렉트 규칙의 `[redirects.rate_limit]`(`window_limit`·`window_size` 최대 180초·`aggregate_by = ["ip","domain"]`, 초과 시 429) 인데, 이 규칙이 SSR 함수가 처리하는 `/api/career-apply` 경로에 실제로 걸리는지는 **문서에 없어 미리보기에서 확인해야 한다**. 차단은 최대 10초 늦게 시작. **Edge Function 으로는 가능** — 같은 문서에 Edge Function `export const config = { path, rateLimit: { windowLimit, windowSize, aggregateBy: ["ip","domain"] } }` 예시가 있고, 요청 체인에서 rate limit → edge → 서버리스 함수 순이라 Astro 함수 앞에서 막는다. 본문은 `context.next()` 만 하는 파일 하나(`netlify/edge-functions/`). 미확인: Astro 어댑터 사이트와의 공존, rateLimit 이 `method: "POST"` 만 세는지, 무료·Personal 의 edge 호출 크레딧 소모 — 미리보기에서 확인해야 해 이번 작업에서는 적용하지 않음 (2026-12-10 문서 확인) |
| Cloudflare Turnstile | 무료 | 중간 — 화면 위젯 스크립트 + 서버 siteverify 호출 | Cloudflare 계정·외부 스크립트·외부 호출 추가(외부 서비스 승인 필요). 봇 대량 제출에 가장 효과적 |
| 공유 저장소(Netlify Blobs 등) 기반 횟수 제한·중복 기록 | 요금 공개 기준 불명확 — 확인 필요 | 중간~높음 | 기본은 최종 일관성이라 동시 요청을 완전히 막지 못함(조건부 쓰기 `onlyIfNew` 로 일부 보완). DB 도입 없음 원칙과 충돌 여부 회사 판단 필요 |

권장 순서(제안): 운영 접수 전 Turnstile 또는 Netlify rate limit 중 하나 → 공유 저장소는 중복·남용이 실제로 문제될 때.

### 로그

실제 남는 로그는 다음뿐이다 (값·지원자 정보·파일 이름·API 키 없음):

- `[career-apply] 발송 설정 오류: <설정 문제 종류>` — 모드 조회·제출 시 설정이 맞지 않을 때 (문제 종류만, 값 없음). test 모드인데 `CAREER_TEST_TOKEN` 이 없거나 형식이 틀리면 그 변수 이름으로 남는다 — 토큰이 틀린 요청은 기록하지 않는다
- `[career-apply] 발송 결과 불명 { name: 'timeout' | 'exception' | 'missing_email_id' }`
- `[career-apply] 메일 발송 실패 { kind, name, statusCode }` — kind: conflict·in_progress·rejected·transient
- `[career-apply] Resend 발송 요청 접수 { emailId }` — Resend 대시보드에서 해당 메일을 찾는 용도

지원서·첨부는 서버에 저장되지 않고 수신 메일함이 원본이다. 보유기간: 채용 전형 종료 후 최대 6개월, 목적 달성 시 지원 메일·첨부·별도 저장본을 지체 없이 파기, 인재풀 없음, 채용 담당자만 열람 (개인정보처리방침 제2·3·6·7·9조, 지원서 동의 문구 `2026-12-10` 판). 두 문구가 어긋나지 않는지 `career-apply.check.mjs` 가 확인한다.

### 운영 전 필수 조건 (2026-12-10 기준)

완료: 보유·파기·열람 범위 정책 반영(처리방침·동의 판 `2026-12-10`), C1 코드 수정, 회사 Resend 로 Deploy Preview #60 실제 발송 테스트 성공(test → `khs0521@roboseasy.ai`), live 경로 격리 검증(가짜 Resend: 세 직무 모두 `admin@roboseasy.ai` 만, 테스트 토큰 무관, 중복 1회 발송).

**필수 — 이것이 끝나기 전에는 접수를 열지 않는다**

1. 처리방침 시행일 확정과 변경 고지 방식 — 제13조 2항이 "시행 7일 전 공지"를 약속하므로, 공지 없이 배포일=시행일로 할지 회사가 정한다. 시행일 자리표시는 지금 운영 사이트에도 있다(이번 PR 이전부터)
2. Resend·Netlify 보관 기간 확인 — 동의 문구가 "지원 이메일·첨부·별도 저장본 지체 없이 파기"를 약속한다. Resend 는 메일·로그 30일(Free·Pro·Scale 요금표), 첨부·본문 보관과 개별 삭제 방법은 문서에 없음 → 회사 계정 요금제 확인 + Resend 문의. Netlify 함수 로그는 24시간~7일(요금제), 이 코드는 지원자 정보를 로그에 남기지 않는다
3. `admin@roboseasy.ai` 수신함 — 실제 수신 가능, 열람자(채용 담당자만), 2단계 인증. 미리보기 테스트는 `khs0521@` 로만 했으므로 운영 첫 1건으로 확인한다(운영 전환 6)
4. C1 후속 — 운영 배포 후 Resend 키 교체(위 "문의 API 런타임 조회 전환" 남은 일 ③). Career 는 같은 키를 쓰므로 교체 뒤 문의·채용 각 1건 확인
5. 남용 대책 수용 결정 — 지금 방어: Origin 필수·허니팟·IP 10분 8회·인스턴스 발송 10분 20회(모두 인스턴스 메모리)·Resend 멱등키(24시간, 인스턴스 무관). 분산 대량 제출은 못 막는다(Resend 하루 한도를 소진하면 문의 메일도 막힘). 이 한계를 수용하고 열지, Edge Function rate limit(위 비교표)을 먼저 미리보기에서 시험할지 결정
6. 첨부 열람 절차 — 서버 검사는 형식·구조 검사(PDF 실행형 요소 거부 포함)이지 악성코드 검사가 아니다. 메일 보안 검사(Google Workspace 등)가 켜져 있는지, 첨부는 브라우저 미리보기로 열기 같은 담당자 절차를 정한다

**이후 개선 (열고 나서 해도 됨)**

- Edge Function rate limit 또는 Turnstile, 공유 저장소 — 남용이 실제로 보이면
- 악성코드 검사 서비스 연동 — 유료·외부 서비스라 별도 승인
- 처리방침 제6조 Resend 연락처(`privacy@resend.com`) — Resend 처리방침은 삭제 요청 창구로 `support@resend.com` 을 안내한다. 회사 확인 후 정리
- 발송 실패(`send_failed`) 뒤 내용을 고쳐 다시 내면 "이미 접수됐을 수 있습니다"가 뜨는 보수적 동작 — 중복 발송 방지를 위한 것, 문의가 오면 조정

### 점검

`node src/lib/career-apply.check.mjs` (화면 규칙), `node src/lib/career-apply.server.check.mjs` (서버 — Resend 는 가짜 함수, 네트워크 없음. 응답 유실 후 다른 인스턴스 재시도, 동의 판 불일치, 모드별 중복, 이메일 ID 누락, 파일 구조 검사 포함)

### 공유 카드 (카카오톡·슬랙 미리보기)

- 이미지: `public/img/career_img/og-career.png` (메인·지원서), `og-<공고 slug>.png` (직무별). 1200×630 PNG, 300KB 이하. 핵심 글자와 로고는 가운데 630×630 안에 둔다 (정사각형 썸네일로 잘리는 화면 대비). 모집 인원·급여·고용 형태처럼 바뀌는 조건은 이미지에 넣지 않는다
- **새 공고 추가 시** 아래 스크립트로 `og-<slug>.png` 를 만든다. 없으면 메인 이미지로 대신 나간다 (`[slug].astro`)
- 모든 공고가 마감되면 메인은 WE ARE HIRING 대신 사이트 공통 이미지(`/img/common_img/og-image.png`)로 나간다 (`career/index.astro`)

#### 이미지 생성 — `scripts/career-og.mjs`

공고 JSON 의 `title`·`titleEn` 으로 같은 틀의 이미지를 만든다. 직무명은 마지막 띄어쓰기에서 두 줄로 나뉜다. 로봇팔 그림은 실행 중인 개발 서버의 `/career` 히어로에서 가져오고, 로고는 `public/img/common_img/logo.webp`.

1. 폰트 준비 — 폰트 파일은 저장소에 없다 (사이트는 CDN 으로 불러옴). 로컬에 받아 두고 경로를 환경변수로 준다
   - `OG_FONT_KR`: Pretendard v1.3.9 배포 zip(github.com/orioncactus/pretendard releases)의 `web/variable/woff2/PretendardVariable.woff2`
   - `OG_FONT_EN`: Geist 가변 woff2 (github.com/vercel/geist-font releases). 지금 이미지는 Geist 라틴 가변 woff2 로 만들었다
2. `npm run dev` 실행 (`/career` 가 열려야 함. 포트가 4321 이 아니면 `OG_SOURCE_URL=http://localhost:<포트>/career`)
3. 확인용 — 가운데 630×630 선이 그려진 시안을 public 밖에 만든다
   `OG_FONT_KR=… OG_FONT_EN=… node scripts/career-og.mjs <slug> --guide --out /tmp/og-check`
   제목·영문명·로고가 선 안에 있는지, 영문명이 로봇팔과 겹치지 않는지 본다. 직무명이 길어 넘치면 공고 제목을 줄이거나 스크립트 CSS(`.job h1` 크기)를 조정
4. 반영 — `OG_FONT_KR=… OG_FONT_EN=… node scripts/career-og.mjs <slug>` → `public/img/career_img/og-<slug>.png`. 인자 없이 실행하면 메인(`career`)과 모든 공고를 다시 만든다. 출력에 크기·용량이 찍히고 300KB 를 넘으면 경고

한계: Chrome(`google-chrome`, 다른 경로면 `CHROME_BIN`)이 필요하다. 같은 폰트 파일·Chrome 으로는 기존 4장과 바이트까지 같게 재현됐지만(2026-12-09 확인), 폰트 판·Chrome 판이 다르면 글자 폭이 조금 달라질 수 있어 3번 확인을 거친다. 빌드·배포에는 포함되지 않는 수동 도구다.
- 공유 제목·설명은 `shareTitle`/`shareDescription` 으로 Career 만 따로 짧게 준다 (브라우저 제목·검색 설명은 그대로). `og:site_name`·`og:locale`·이미지 크기·alt 는 `CareerShareMeta` 가 head 슬롯으로 Career 페이지에만 넣는다
- 카카오톡·슬랙은 미리보기를 캐시한다 — 이미지·문구를 바꾸면 배포 후 카카오 공유 디버거에서 캐시 초기화, 슬랙은 링크를 다시 붙여 확인

## 견적 품목·단가 변경

- 단가의 원본은 `src/excel/견적서-자동계산.xlsx`의 **'품목별 구매단가' 시트** 하나다. 문의 페이지 품목 목록(빌드 타임)과 견적서 다운로드·메일 첨부(서버)가 모두 이 시트를 읽는다
- 품목·단가를 바꾸려면 엑셀을 수정해 이 경로에 덮어쓰고 재배포한다 — `contact.astro`에 하드코딩된 목록은 없다
- 견적서 품목 칸은 8행(13~20행)이다. 9번째 품목부터는 엑셀에 들어가지 않는다 (메일 본문에는 전부 들어감)

## 테스트

> 문의 폼·견적서 다운로드는 자동화된 테스트 없음 — 로컬(`npm run dev`)에서 수동 확인. 채용 지원은 위 "채용 지원 접수"의 점검 스크립트 두 개(의존성 없음, Node 20).

## 검증 파일 (건드리지 말 것)

- `public/googlef0b1a1e39ee27640.html` — Google Search Console 소유 인증
- `public/naver7c406803e4247ba3ca91608608d9f54b.html`, `public/naver9135c1ba273dbc0521b00160be932a2f.html` — 네이버 웹마스터 인증
- `public/robots.txt` — 수동 관리, `sitemap-index.xml` 참조 유지
