// 공개 주소에만 새 제품명을 쓴다. 상품 id 와 문서 폴더(category)는 CMS·이미지 경로와 묶여 있어 옛 이름을 유지한다.
// 여기를 바꾸면 public/_redirects 에 옛 주소 → 새 주소 규칙과 public/admin/config.yml 의 id 패턴도 함께 고친다.
// 일반 객체 대신 Map 을 쓴다 — 객체는 'constructor' 같은 id 에서 상속 속성이 나온다.
const PRODUCT_SLUGS = new Map([
  ['a-ba-max', 'so-arm101-max'],
  ['a-go', 'lekiwi'],
  ['dual-a-ba', 'dual-so-arm101'],
]);
const DOC_DIRS = new Map([
  ['a-ba', 'so-arm101'],
  ['a-go', 'lekiwi'],
  ['dual-a-ba', 'dual-so-arm101'],
]);

/**
 * 상품 id → /products/ 뒤에 붙는 주소
 * @param {string} id
 * @returns {string}
 */
export const productSlug = (id) => PRODUCT_SLUGS.get(id) ?? id;

/**
 * 문서 entry.slug → /docs/ 뒤에 붙는 주소 (index.md 는 카테고리 루트)
 * @param {string} entrySlug
 * @returns {string}
 */
export function docSlug(entrySlug) {
  const [dir, ...rest] = entrySlug.replace(/\/index$/, '').split('/');
  return [DOC_DIRS.get(dir) ?? dir, ...rest].join('/');
}

/**
 * 공개 주소가 잘못되거나 겹치는 상품을 찾는다. 겹치면 빌드는 되면서 한 상품의 페이지만 조용히 사라진다.
 * @param {Array<{ id: string; name?: string }>} products
 * @returns {string[]} 사람이 읽는 오류 메시지 목록 (비어 있으면 통과)
 */
export function productPathErrors(products) {
  /** @type {string[]} */
  const errors = [];
  /** @type {Map<string, string>} */
  const names = new Map();
  for (const { id, name = '이름 없음' } of products) {
    const owner = [...PRODUCT_SLUGS].find(([, slug]) => slug === id)?.[0];
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,50}$/.test(id)) {
      errors.push(`"${id}" (${name}): 영문 소문자·숫자·하이픈만, 1~50자여야 함`);
    } else if (owner) {
      errors.push(`"${id}" (${name}): 기존 상품 "${owner}"의 공개 주소 /products/${id} 와 겹침`);
    } else if (names.has(id)) {
      errors.push(`"${id}" (${name}): 다른 상품(${names.get(id)})과 식별자가 같음`);
    } else {
      names.set(id, name);
    }
  }
  return errors;
}
