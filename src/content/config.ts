import { defineCollection, z } from 'astro:content';

const programs = defineCollection({
  type: 'data',
  schema: z.object({
    /** 카드/모달 트리거에 쓰이는 식별자 (예: 'sts3215-motor-test') */
    slug: z.string(),
    /** 카드 제목 */
    title: z.string(),
    /** 카드 설명 (\n으로 줄바꿈) */
    description: z.string(),
    /** 썸네일 이미지 (예: '/img/...png') */
    thumbnail: z.string(),
    /** 다운로드 URL (Google Drive 등). 비워두면 다운로드 버튼 숨김 */
    downloadUrl: z.string().url().optional(),
    /** 카드 표시 순서 */
    order: z.number(),
  }),
});

const docs = defineCollection({
  type: 'content',
  schema: z.object({
    /** 페이지 제목 (사이드바·hero에서 사용) */
    title: z.string(),
    /** 카테고리 — 폴더명과 일치. 공개 주소(/docs/...)로는 src/lib/publicPath.mjs 가 바꾼다 */
    category: z.enum(['lerobot-library', 'a-ba', 'a-go', 'dual-a-ba', 'physical-labs']),
    /** 사이드바 그룹 라벨 (예: 'Setup', 'Dataset') */
    group: z.string(),
    /** 카테고리 내 표시 순서 (오름차순) */
    order: z.number(),
    /** SEO description (선택) */
    description: z.string().optional(),
    /**
     * 이전/다음 버튼이 가리킬 같은 카테고리 문서 slug (선택, 예: 'setup-lerobot-ubuntu', 'index').
     * 기본은 order 순서. Ubuntu/Windows 처럼 갈래가 나뉜 문서에서 같은 갈래로 잇고 싶을 때 쓴다.
     */
    prev: z.string().optional(),
    next: z.string().optional(),
  }),
});

const legal = defineCollection({
  type: 'content',
  schema: z.object({
    /** 페이지 제목 (예: '이용약관') */
    title: z.string(),
  }),
});

// 채용 공고 — 파일명이 URL slug (/career/<파일명>). 'apply'는 지원서 경로라 쓰지 않는다.
// 선택 필드는 값을 넣는 순간 상세 페이지에 나타나고, 비워두면 화면에서 숨는다.
const careers = defineCollection({
  type: 'data',
  schema: z.object({
    /** 국문 직무명 (예: '경영지원 매니저') */
    title: z.string(),
    /** 영문 직무명 */
    titleEn: z.string(),
    /** 목록·메타 설명용 한 줄 요약 */
    summary: z.string(),
    /** 상세 페이지 직무 소개 */
    intro: z.string(),
    /** 채용 상태 — 'closed' 면 지원서 직무 목록에서 빠지고 지원 버튼이 비활성화된다 */
    status: z.enum(['open', 'closed']),
    /** 모집 인원 표기 그대로 (예: '0명', '2명') */
    headcount: z.string(),
    /** 주요 업무 */
    responsibilities: z.array(z.string()).min(1),
    /** 목록 표시 순서 */
    order: z.number(),
    // ─── 근무 조건 (값이 있는 항목만 화면에 표시) ───
    employmentType: z.string().optional(),
    experience: z.string().optional(),
    salary: z.string().optional(),
    location: z.string().optional(),
    workDays: z.string().optional(),
    workHours: z.string().optional(),
    deadline: z.string().optional(),
    qualifications: z.array(z.string()).optional(),
    preferred: z.array(z.string()).optional(),
    benefits: z.array(z.string()).optional(),
  }),
});

export const collections = { programs, docs, legal, careers };
