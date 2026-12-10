export const prerender = false;

// 채용 지원 접수 API — 문의(contact.ts)와 환경변수·코드를 공유하지 않는다.
// 처리 로직은 src/lib/career-apply.server.mjs, 여기서는 Astro·Resend·환경변수만 연결한다.
// 발송 모드: CAREER_MODE = disabled(기본) | mock | test(미리보기, CAREER_TEST_TOKEN 인증 요청만) | live(production + CAREER_ONLINE_APPLY_OPEN 일 때만).
// 메일은 문의 API 와 같은 RESEND_API_KEY·QUOTE_FROM 으로 보내고, 수신자는 모드별로 코드에 고정돼 있다 (QUOTE_TO 는 읽지 않음).
//
// 비밀값 원칙: 환경변수는 요청 시점에 서버 런타임에서만 읽는다. 이 파일에는 Astro 의 "env 객체 통째" 표현
// (점 없이 끝나는 import·meta·env 나 대괄호 접근)을 주석에서도 쓰지 않는다 — 그 표현이 있으면 Astro 4 가 빌드 때
// .env 값을 번들에 문자열로 써 넣는다 (node_modules/astro/dist/vite-plugin-env, .agent/operations.md 참고).
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { Resend } from 'resend';
import { createCareerApplyHandler } from '../../lib/career-apply.server.mjs';

type RuntimeEnv = Record<string, string | undefined>;

// Netlify Functions: 사이트 환경변수가 런타임 process.env 로 들어온다.
// 로컬 개발 서버: Astro 는 .env 를 process.env 에 넣지 않으므로 요청마다 Vite loadEnv 로 직접 읽는다
// (셸에서 준 값이 .env 보다 우선). 이 분기는 빌드에서 제거된다.
const runtimeEnv = async (): Promise<RuntimeEnv> => {
  if (import.meta.env.DEV) {
    const { loadEnv } = await import('vite');
    return loadEnv('development', process.cwd(), '');
  }
  return process.env;
};

const careerEnv = async () => {
  const e = await runtimeEnv();
  return {
    CAREER_MODE: e.CAREER_MODE ?? '',
    // 로컬 개인 Resend 계정 예외(onboarding@resend.dev)에서만 쓴다 — checkMailConfig 참고
    CAREER_FROM: e.CAREER_FROM ?? '',
    CAREER_TO: e.CAREER_TO ?? '',
    // test 모드 접근 인증 토큰 (미리보기 전용) — career-apply.server.mjs testAccess
    CAREER_TEST_TOKEN: e.CAREER_TEST_TOKEN ?? '',
    // 문의 API 와 같은 발신 주소 (test·live 공통)
    QUOTE_FROM: e.QUOTE_FROM ?? '',
    RESEND_API_KEY: (e.RESEND_API_KEY ?? '').trim(),
  };
};

// 로컬 개발 서버(astro dev)만 'local' — onboarding@resend.dev 예외는 이 값일 때만 허용된다.
// Netlify 빌드는 빌드 시점의 CONTEXT(astro.config.mjs 의 define). 그 밖(로컬 빌드 산출물 등)은 '' → 어떤 발송 모드도 켜지지 않는다.
const deployContext = import.meta.env.DEV ? 'local' : __CAREER_DEPLOY_CONTEXT__;

const handler = createCareerApplyHandler({
  getPositions: async () =>
    (await getCollection('careers')).map((p) => ({ id: p.id, title: p.data.title, titleEn: p.data.titleEn, status: p.data.status })),
  // API 키는 발송 직전에만 읽는다 — disabled·mock 모드에서는 Resend 객체를 만들지 않는다
  send: async (payload, options) => new Resend((await careerEnv()).RESEND_API_KEY).emails.send(payload as never, options),
});

const clientIp = (ctx: Parameters<APIRoute>[0]): string => {
  try {
    return ctx.clientAddress;
  } catch {
    return '';
  }
};

export const GET: APIRoute = async ({ request }) => handler.status({ env: await careerEnv(), deployContext, request });

export const POST: APIRoute = async (ctx) => handler.submit(ctx.request, { env: await careerEnv(), deployContext, ip: clientIp(ctx) });
