// matchTarget / pickCatalogHits / parseShopCatalog 자체검증
import fs from "node:fs";
import assert from "node:assert/strict";

const src = fs.readFileSync("dist/supreme-cop.latest.user.js", "utf8");
const ph = fs.readFileSync("panel.src.html", "utf8");

const grab = (code, re, label) => {
  const m = code.match(re);
  assert.ok(m, "추출 실패: " + label);
  return m[0];
};

const body = [
  grab(src, /\/\* catalog-parse \*\/[\s\S]*?\n  \}\n/, "parseShopCatalog"),
  grab(src, /  function extractHandles\(text\) \{[\s\S]*?\n  \}\n/, "extractHandles"),
  grab(src, /\/\* restock-diff \*\/[\s\S]*?\n  \}\n/, "collectCandidates"),
  grab(src, /\/\* baseline-update \*\/[\s\S]*?\n  \}\n/, "updateBaselineAfterPoll"),
  grab(src, /\/\* match-helpers \*\/[\s\S]*?function matchTarget\(title, handle, color\) \{[\s\S]*?\n  \}\n/, "matchTarget"),
  grab(src, /\/\* target-parse \*\/[\s\S]*?\n  \}\n/, "parseTargetLine"),
  grab(src, /\/\* norm-size \*\/[\s\S]*?\n  \}\n/, "normSize"),
  grab(src, /  function chooseVariant\(variants, tg\) \{[\s\S]*?\n  \}\n/, "chooseVariant"),
  grab(src, /  function pickCatalogHits\(products\) \{[\s\S]*?\n  \}\n/, "pickCatalogHits"),
].join("\n");

const mk = (CFG) => new Function("CFG", body + "\nreturn { parseShopCatalog, collectCandidates, updateBaselineAfterPoll, parseTargetLine, matchTarget, chooseVariant, pickCatalogHits, normSize };")(CFG);

const CFG = { targets: [
  { kw: ["box", "logo"], handles: ["h-black"], sizes: ["L"], exclude: [], anySize: false },
  { kw: ["new", "era", "beanie", "black"], handles: [], sizes: [], exclude: [], anySize: true },
]};
const { parseShopCatalog, matchTarget, pickCatalogHits } = mk(CFG);

// 1. 핸들 타깃: 제목이 같아도 다른 색(handle)은 안 잡힌다
assert.equal(matchTarget("Supreme Box Logo Hoodie", "h-black"), CFG.targets[0]);
assert.equal(matchTarget("Supreme Box Logo Hoodie", "h-white"), null);

// 2. 키워드 + 색상 + ® 기호 정규화
assert.equal(matchTarget("New Era® Box Logo Beanie", "zzz", "Black"), CFG.targets[1]);
assert.equal(matchTarget("New Era® Box Logo Beanie", "zzz", "Pink"), null);
assert.equal(matchTarget("Supreme Tee", "zzz", "Black"), null);

// 3. 우선순위: 앞 타깃이 먼저
CFG.targets.unshift({ kw: ["beanie"], handles: [], sizes: [], exclude: [], anySize: true });
assert.equal(matchTarget("New Era® Box Logo Beanie", "zzz", "Black"), CFG.targets[0]);

// 4. pickCatalogHits: style 중복 방지 + 우선순위 + X-Large 매칭 + 최대 3개
const mk2 = mk({ targets: [
  { kw: ["washed", "box", "logo"], handles: [], sizes: ["X-Large", "L"], exclude: [], anySize: false },
  { kw: ["washed", "box", "logo"], handles: [], sizes: ["L"], exclude: [], anySize: false }, // 같은 style 중복 차단 대상
  { kw: ["beanie", "black"], handles: [], sizes: ["OS"], exclude: [], anySize: false },
]});
const catalog = [
  { handle: "bogo-red", title: "Washed Box Logo Hooded Sweatshirt", color: "Red", style: "SW1",
    variants: [{ id: "1", title: "XLarge", available: false }, { id: "2", title: "Large", available: true }] },
  { handle: "bogo-blk", title: "Washed Box Logo Hooded Sweatshirt", color: "Black", style: "SW1",
    variants: [{ id: "3", title: "XLarge", available: true }] },
  { handle: "beanie-blk", title: "New Era® Box Logo Beanie", color: "Black", style: "BN1",
    variants: [{ id: "4", title: "One Size", available: true }] },
];
const wins = mk2.pickCatalogHits(catalog);
assert.equal(wins.length, 2, "같은 style SW1 은 1개만 선택되어야 함");
assert.equal(wins[0].h, "bogo-red");
assert.equal(wins[0].pick.id, "2");
assert.equal(wins[1].h, "beanie-blk");
assert.equal(wins[1].pick.id, "4");

// 5. 명시적 핸들 타깃 2줄은 같은 style 이라도 색별로 2개 허용
const mk3 = mk({ targets: [
  { kw: ["box"], handles: ["bogo-red"], sizes: ["L"], exclude: [], anySize: false },
  { kw: ["box"], handles: ["bogo-blk"], sizes: ["XL"], exclude: [], anySize: false },
]});
const wins3 = mk3.pickCatalogHits(catalog);
assert.equal(wins3.length, 2);
assert.deepEqual(wins3.map((w) => w.pick.id), ["2", "3"]);

// 6. parseShopCatalog 정상 파싱 + fallback + 패널 파서 검증
const fakeHtml = `<html><script id="products-json">{"allProductsCount":1,"products":[{"title":"Washed Box Logo Hooded Sweatshirt","handle":"h1","color":"Black","style":"SW1","price":24800000,"image":"//shop.supreme.com/a.jpg","available":true,"variants":[{"id":999,"title":"XLarge","available":true}]}]}</script></html>`;
const parsedUs = parseShopCatalog(fakeHtml);
assert.equal(parsedUs.hasCatalog, true);
assert.equal(parsedUs.products.length, 1);
assert.equal(parsedUs.products[0].variants[0].id, "999");

const fb = parseShopCatalog(`<html>"products":[{"handle":"a1"},{"handle":"a1"},{"handle":"a2"}]</html>`);
assert.equal(fb.hasCatalog, false);
assert.deepEqual(fb.handles, ["a1", "a2"]);

const phParse = new Function(
  grab(ph, /function extractHandles\(text\)\{[\s\S]*?\n\}/, "ph extractHandles") + "\n" +
  grab(ph, /function parseShopCatalog\(text\)\{[\s\S]*?\n\}/, "ph parseShopCatalog") +
  "\nreturn parseShopCatalog;"
)();
const parsedPh = phParse(fakeHtml);
assert.equal(parsedPh.hasCatalog, true);
assert.equal(parsedPh.items[0].img, "https://shop.supreme.com/a.jpg");
assert.equal(parsedPh.items[0].price, 248000);

// 7. parseShopCatalog 빈 카탈로그(Week1 프리드랍) 허용 + available 누락 시 fallback + 객체 image 방어
const emptyCat = parseShopCatalog(`<html><script id="products-json">{"products":[]}</script></html>`);
assert.equal(emptyCat.hasCatalog, true);
assert.equal(emptyCat.products.length, 0);

const brokenAvail = parseShopCatalog(`<html><script id="products-json">{"products":[{"handle":"h1","title":"X","variants":[{"id":1,"title":"L"}]}]}</script></html>`);
assert.equal(brokenAvail.hasCatalog, false, "available 없는 products-json 은 fallback 으로 내려야 함");

const objImgHtml = `<html><script id="products-json">{"products":[{"title":"Tee","handle":"h1","image":{"src":"//cdn.example/x.jpg"},"variants":[{"id":1,"title":"L","available":true}]}]}</script></html>`;
const parsedObjImg = phParse(objImgHtml);
assert.equal(parsedObjImg.hasCatalog, true);
assert.equal(parsedObjImg.items[0].img, "https://cdn.example/x.jpg");

// 8. collectCandidates: 리스탁 시 기준선에 있던 기존 재고 variant 는 제외하고 새로 재입고된 variant 만 전달
const { collectCandidates } = mk(CFG);
const seen = new Set(["h-base"]);
const availSeen = new Map([["h-base", new Set(["v-L"])]]);
const { freshProds, restockProds } = collectCandidates([
  { handle: "h-base", title: "Hoodie", available: true, variants: [
    { id: "v-L", title: "Large", available: true },
    { id: "v-S", title: "Small", available: true },
  ]},
], seen, availSeen);
assert.equal(freshProds.length, 0);
assert.equal(restockProds.length, 1);
assert.deepEqual(restockProds[0].variants.map((v) => v.id), ["v-S"]);

// 9. P0 #2: 422 OOS 실패 시 미시도 사이즈(XL) 및 백업 컬러(같은 style)가 기준선에 오염되지 않고 다음 폴링에서 즉시 시도됨
{
  // 9a. 단일 컬러웨이: r-L 422 OOS -> 다음 폴링에서 미시도 r-XL 즉시 선택
  const mk4a = mk({ targets: [
    { kw: ["box", "logo", "red"], handles: [], sizes: ["L", "XL"], exclude: [], anySize: false },
  ]});
  const snapA = {
    hasCatalog: true,
    handles: ["bogo-red"],
    products: [
      { handle: "bogo-red", title: "Box Logo Hooded Sweatshirt", color: "Red", style: "SW1", available: true,
        variants: [{ id: "r-L", title: "Large", available: true }, { id: "r-XL", title: "XLarge", available: true }] },
    ],
  };
  const sSeenA = new Set(), sAvailA = new Map();
  const candA1 = mk4a.collectCandidates(snapA.products, sSeenA, sAvailA);
  const listA1 = candA1.freshProds.concat(candA1.restockProds);
  const winsA1 = mk4a.pickCatalogHits(listA1);
  assert.equal(winsA1[0].pick.id, "r-L");
  mk4a.updateBaselineAfterPoll(snapA, listA1, winsA1, { added: 0, oosIds: new Set(["r-L"]), retryIds: new Set() }, sSeenA, sAvailA, (p) => !!mk4a.matchTarget(p.title, p.handle, p.color));
  assert.equal(sAvailA.get("bogo-red").has("r-L"), true);
  assert.equal(sAvailA.get("bogo-red").has("r-XL"), false, "미시도 XL 은 오염 금지");
  const candA2 = mk4a.collectCandidates(snapA.products, sSeenA, sAvailA);
  const winsA2 = mk4a.pickCatalogHits(candA2.freshProds.concat(candA2.restockProds));
  assert.equal(winsA2.length, 1);
  assert.equal(winsA2[0].pick.id, "r-XL");

  // 9b. 동일 style 멀티 컬러웨이: bogo-red(L) 422 OOS 후 백업 컬러 bogo-blk 와 남은 r-XL 모두 순차 시도 가능
  const mk4 = mk({ targets: [
    { kw: ["box", "logo"], handles: [], sizes: ["L", "XL"], exclude: [], anySize: false },
  ]});
  const snap = {
    hasCatalog: true,
    handles: ["bogo-red", "bogo-blk"],
    products: [
      { handle: "bogo-red", title: "Box Logo Hooded Sweatshirt", color: "Red", style: "SW1", available: true,
        variants: [{ id: "r-L", title: "Large", available: true }, { id: "r-XL", title: "XLarge", available: true }] },
      { handle: "bogo-blk", title: "Box Logo Hooded Sweatshirt", color: "Black", style: "SW1", available: true,
        variants: [{ id: "b-L", title: "Large", available: true }] },
    ],
  };
  const sSeen = new Set(), sAvail = new Map();
  const c1 = mk4.collectCandidates(snap.products, sSeen, sAvail);
  const cand1 = c1.freshProds.concat(c1.restockProds);
  const wins1 = mk4.pickCatalogHits(cand1);
  assert.equal(wins1[0].pick.id, "r-L");
  mk4.updateBaselineAfterPoll(snap, cand1, wins1, { added: 0, oosIds: new Set(["r-L"]), retryIds: new Set() }, sSeen, sAvail, (p) => !!mk4.matchTarget(p.title, p.handle, p.color));
  assert.equal(sSeen.has("bogo-blk"), false, "미시도 백업 컬러는 오염 금지");

  const c2 = mk4.collectCandidates(snap.products, sSeen, sAvail);
  const cand2 = c2.freshProds.concat(c2.restockProds);
  const wins2 = mk4.pickCatalogHits(cand2);
  assert.equal(wins2.length, 1);
  assert.equal(wins2[0].pick.id, "b-L");

  mk4.updateBaselineAfterPoll(snap, cand2, wins2, { added: 0, oosIds: new Set(["b-L"]), retryIds: new Set() }, sSeen, sAvail, (p) => !!mk4.matchTarget(p.title, p.handle, p.color));
  const c3 = mk4.collectCandidates(snap.products, sSeen, sAvail);
  const wins3 = mk4.pickCatalogHits(c3.freshProds.concat(c3.restockProds));
  assert.equal(wins3.length, 1);
  assert.equal(wins3[0].pick.id, "r-XL");
}

// 10. normSize O/S & Default Title
{
  const { normSize } = mk(CFG);
  assert.equal(normSize("O/S"), "os");
  assert.equal(normSize("Default Title"), "os");
}

console.log("matchTarget + pickCatalogHits + parseShopCatalog + restock-diff + oos-fallback ok");
