// 공개 주소 매핑 자체 점검 — 실행: node src/lib/publicPath.check.mjs (의존성 없음)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { docSlug, productPathErrors, productSlug } from './publicPath.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const { products } = JSON.parse(read('../data/products.json'));

// 기존 상품·문서 주소
const MAPPED = { 'a-ba-max': 'so-arm101-max', 'a-go': 'lekiwi', 'dual-a-ba': 'dual-so-arm101' };
for (const [id, slug] of Object.entries(MAPPED)) assert.equal(productSlug(id), slug);
assert.equal(docSlug('a-ba/index'), 'so-arm101');
assert.equal(docSlug('a-go/web-dashboard'), 'lekiwi/web-dashboard');
assert.equal(docSlug('dual-a-ba'), 'dual-so-arm101');
assert.equal(docSlug('physical-labs/install'), 'physical-labs/install');

// 매핑에 없는 id 는 그대로 — 객체 상속 속성 이름도 문자열로 나와야 한다
for (const id of ['open-gripper', 'new-kit', 'prototype', ...Object.getOwnPropertyNames(Object.prototype)]) {
  assert.equal(productSlug(id), id);
  assert.equal(docSlug(id), id);
  assert.equal(docSlug(`${id}/page`), `${id}/page`);
}

// 현재 상품 데이터는 오류가 없고 공개 주소가 서로 다르다
assert.deepEqual(productPathErrors(products), []);
assert.equal(new Set(products.map((p) => productSlug(p.id))).size, products.length);

const errorsFor = (id) => productPathErrors([...products, { id, name: '시험' }]);
for (const id of ['new-kit', 'constructor', 'prototype', 'a'.repeat(50)]) assert.deepEqual(errorsFor(id), [], id);
for (const id of [undefined, null, 1, '', 'toString', '__proto__', 'a/b', 'a b', '한글', 'a'.repeat(51)]) assert.match(errorsFor(id).join(), /1~50자/, String(id));
for (const [id, slug] of Object.entries(MAPPED)) assert.match(errorsFor(slug).join(), new RegExp(`"${id}"의 공개 주소`));
for (const { id } of products) assert.match(errorsFor(id).join(), /식별자가 같음/, id);

// CMS 입력 패턴도 같은 id 를 허용·차단한다 (중복은 CMS 가 못 막아 빌드에서 잡는다)
const cms = new RegExp(read('../../public/admin/config.yml').match(/name: id, .*?pattern: \['(.*?)', /)[1]);
for (const id of ['new-kit', 'constructor', 'prototype', '', 'toString', 'a/b', 'a'.repeat(51), ...Object.values(MAPPED)]) {
  assert.equal(cms.test(id), errorsFor(id).length === 0, id);
}

// 사이트맵 제외 목록이 상세 페이지와 같은 매핑을 쓴다
assert.match(read('../../astro.config.mjs'), /category === 'addon'\)\.map\(\(p\) => `\/products\/\$\{productSlug\(p\.id\)\}\/`\)/);

console.log('publicPath: all checks passed');
