// 타깃 파서, 사이즈 정규화, 지연 계산, 원격 슬롯, 패널 JS 구문 자체검증
// 실행: node scripts/selftest.mjs
import fs from "node:fs";
import assert from "node:assert/strict";

const us = fs.readFileSync("dist/supreme-cop.latest.user.js", "utf8");
const ph = fs.readFileSync("panel.src.html", "utf8");
const build = (src, re, name, args = []) => {
  const m = src.match(re);
  assert.ok(m, "함수 추출 실패: " + name);
  return new Function(...args, m[0] + `\nreturn ${name};`);
};

// 1. 패널 인라인 스크립트 JS 구문 체크
const scriptM = ph.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptM, "panel.src.html <script> 추출 실패");
new Function(scriptM[1]);

const parseUs = build(us, /\/\* target-parse \*\/[\s\S]*?\n  \}\n/, "parseTargetLine")();
const parsePh = build(ph, /const SIZE_RE[\s\S]*?function parseTgt\(line\)\{[\s\S]*?\n\}/, "parseTgt")();
const normUs = build(us, /\/\* norm-size \*\/[\s\S]*?\n  \}\n/, "normSize")();
const normPh = build(ph, /function normSize\(s\)\{[\s\S]*?\n\}/, "normSize")();

const cases = [
  ["nike|air force,10.5", ["nike", "air force"], ["10.5"]],
  ["nike,air force,10.5", ["nike", "air force"], ["10.5"]],   // 구형 형식
  ["nike air force", ["nike air force"], []],
  ["nike,air force", ["nike", "air force"], []],             // 구형, 사이즈 없음
  ["hoodie, L|XL", ["hoodie"], ["L", "XL"]],
  ["hoodie,X-Large|M", ["hoodie"], ["X-Large", "M"]],
  ["hoodie,XX-Large|2XL", ["hoodie"], ["XX-Large", "2XL"]],
  ["nike,airforce,10.5", ["nike", "airforce"], ["10.5"]],     // 구형, 한 단어 키워드
  ["box,One Size", ["box"], ["One Size"]],
  ["hoodie,s|m|l", ["hoodie"], ["s", "m", "l"]],
  ["cap,7 1/2|7 3/8", ["cap"], ["7 1/2", "7 3/8"]],
];

for (const [line, kw, sizes] of cases) {
  const a = parseUs(line);
  assert.deepEqual(a && { kw: a.kw, sizes: a.sizes }, { kw, sizes }, "us: " + line);
  const p = parsePh(line);
  assert.deepEqual(p && { kw: p.kw, sizes: p.sizes }, { kw, sizes }, "panel: " + line);
}
assert.equal(parseUs(""), null);
assert.equal(parseUs(",,"), null);
assert.equal(parseUs("nike|air force,10.5").anySize, false);
assert.equal(parseUs("nike air force").anySize, true);
assert.equal(parseUs("tee,xl").sizes[0], "xl");

// 핸들(색) 그룹: 세미콜론 3그룹 형식
const h1 = parseUs("nike|air force;ucf-bzl-ulzmtfi;10.5");
assert.deepEqual({ kw: h1.kw, h: h1.handles, s: h1.sizes }, { kw: ["nike", "air force"], h: ["ucf-bzl-ulzmtfi"], s: ["10.5"] });
const h2 = parseUs("box;h1|h2");
assert.deepEqual({ h: h2.handles, s: h2.sizes, any: h2.anySize }, { h: ["h1", "h2"], s: [], any: true });
assert.equal(h2.kw[0], "box");
assert.equal(parseUs(";;10.5"), null);

// 직렬화 왕복
for (const [line] of cases) {
  const t = parseUs(line);
  const again = parseUs(`${t.kw.join(",")},${t.sizes.join("|")}`);
  assert.deepEqual({ kw: again.kw, sizes: again.sizes }, { kw: t.kw, sizes: t.sizes }, "round-trip: " + line);
}

// 2. normSize 양쪽 일치 및 X-Large / XX-Large / One Size / 분수 모자 사이즈 검증
const sizePairs = [
  ["X-Large", "xl"], ["XLarge", "xl"], ["XL", "xl"],
  ["XX-Large", "xxl"], ["XXLarge", "xxl"], ["2XL", "xxl"], ["2X-Large", "xxl"],
  ["X-Small", "xs"], ["Small", "s"], ["Medium", "m"], ["Large", "l"],
  ["One Size", "os"], ["OS", "os"], ["O/S", "os"], ["Default Title", "os"], ["N/A", "os"],
  ["US 10.5", "10.5"], ["10.5", "10.5"], ["7 1/2", "71/2"],
];
for (const [raw, expect] of sizePairs) {
  assert.equal(normUs(raw), expect, "normUs: " + raw);
  assert.equal(normPh(raw), expect, "normPh: " + raw);
}

// 3. delayFor(0) 경계 검증
const mkDelay = build(us, /\/\* delay-for \*\/[\s\S]*?\n  \};\n/, "delayFor", ["CFG"]);
const dFastZero = mkDelay({ rampAtMs: Date.now() - 1000, atcDelayMs: 10000, checkoutDelayMs: 10000, atcDelayFastMs: 0, checkoutDelayFastMs: 0 });
assert.equal(dFastZero("atc"), 0, "fast 0ms 는 10000ms 로 튀면 안 됨");
assert.equal(dFastZero("checkout"), 0);
const dSlow = mkDelay({ rampAtMs: Date.now() + 60000, atcDelayMs: 10000, checkoutDelayMs: 8000, atcDelayFastMs: 0, checkoutDelayFastMs: 2500 });
assert.equal(dSlow("atc"), 10000);
assert.equal(dSlow("checkout"), 8000);
const dNoRampZero = mkDelay({ rampAtMs: 0, atcDelayMs: 0, checkoutDelayMs: 0, atcDelayFastMs: 2500, checkoutDelayFastMs: 2500 });
assert.equal(dNoRampZero("atc"), 0);

// 4. myState 원격 슬롯 targets 수신 및 구형 호환 검증
const mkMyState = build(us, /\/\* my-state \*\/[\s\S]*?\n  \}\n/, "myState", ["MARKET"]);
const msKR = mkMyState("KR");
const msUS = mkMyState("US");
const stNew = { arm: true, market: "KR", ts: 200, byMarket: { KR: { arm: true, ts: 200, targets: ["box|logo;;L"] }, US: { arm: false, ts: 100, targets: [] } }, targets: ["box|logo;;L"] };
assert.deepEqual(msKR(stNew).targets, ["box|logo;;L"]);
assert.deepEqual(msUS(stNew).targets, []);
const stLegacy = { arm: true, market: "KR", ts: 300, byMarket: { KR: { arm: true, ts: 300 } }, targets: ["legacy;;XL"] };
assert.deepEqual(msKR(stLegacy).targets, ["legacy;;XL"]);
assert.equal(msUS(stLegacy), null);

// 5. computeTiming: 드랍 전 폴링만 램프(8000->900), 담기/체크아웃은 즉시(350), 제출 최소 체류 2200ms
const computeTiming = build(ph, /\/\* compute-timing \*\/[\s\S]*?\n\}/, "computeTiming")();
const NOW = 1_700_000_000_000;
const tPre30m = computeTiming(NOW, NOW + 1800e3, 350, 350, 8000, 25, false, 900, 2200);
assert.equal(tPre30m.pollMs, 8000, "드랍 30분 전 폴링은 8초 완만");
assert.equal(tPre30m.pollFastMs, 900);
assert.equal(tPre30m.atcDelayMs, 350, "조기 드랍이어도 담기 지연은 8초로 튀면 안 됨");
assert.equal(tPre30m.minSubmitMs, 2200);
assert.equal(tPre30m.rampAtMs, NOW + 1800e3 - 15000);
const tStandby3h = computeTiming(NOW, NOW + 3 * 3600e3, 350, 350, 8000, 25, true, 900, 2200);
assert.equal(tStandby3h.pollMs, 8000);
assert.equal(tStandby3h.rampAtMs, NOW + 3 * 3600e3 - 15000);
const tPost5m = computeTiming(NOW, NOW + 7 * 86400e3 - 300e3, 0, 0, 8000, 25, false, 900, 2200);
assert.equal(tPost5m.pollMs, 900, "드랍 직후 재실행은 8초 완만 금지");
assert.equal(tPost5m.rampAtMs, NOW);
const tMidWeek = computeTiming(NOW, NOW + 3 * 86400e3, 0, 350, 8000, 25, false, 900, 2200);
assert.equal(tMidWeek.pollMs, 900);
assert.equal(tMidWeek.rampAtMs, 0);

// 5b. nextPollDelay: T-15초 전환 경계 늦잠 방지 + 정각 10초 골든 버스트(850ms) + 0ms 루프 방어
const mkPollDelay = build(us, /\/\* poll-delay \*\/[\s\S]*?\n  \}\n/, "nextPollDelay", ["CFG", "jit", "nextDropUtc"]);
const pdPre = mkPollDelay({ rampAtMs: NOW + 60000, pollMs: 8000, pollFastMs: 1200 }, (ms) => ms, () => NOW + 75000);
assert.equal(pdPre(NOW), 8000);
const pdEdge = mkPollDelay({ rampAtMs: NOW + 2500, pollMs: 8000, pollFastMs: 1200 }, (ms) => ms, () => NOW + 17500);
assert.equal(pdEdge(NOW), 2500, "T-15초 2.5초 전이면 8초 자지 말고 정확히 2.5초 후 기상");
const pdZeroJit = mkPollDelay({ rampAtMs: NOW + 60000, pollMs: 8000, pollFastMs: 1200 }, () => 0, () => NOW + 75000);
assert.equal(pdZeroJit(NOW), 50, "극단 지터에서도 0ms 바쁜 루프 금지");
const pdFast = mkPollDelay({ rampAtMs: NOW - 100, pollMs: 8000, pollFastMs: 1200 }, (ms) => ms, () => NOW + 14900);
assert.equal(pdFast(NOW), 1200);
const pdBurstWake = mkPollDelay({ rampAtMs: NOW - 12500, pollMs: 8000, pollFastMs: 1200 }, (ms) => ms, () => NOW + 2500);
assert.equal(pdBurstWake(NOW), 500, "T-2.5초 시점에는 T-2초 버스트 시작에 맞춰 정확히 500ms 후 기상");
const pdBurst = mkPollDelay({ rampAtMs: NOW - 15000, pollMs: 8000, pollFastMs: 1200 }, (ms) => ms, () => NOW);
const bMs = pdBurst(NOW);
assert.ok(bMs >= 750 && bMs <= 1030, `정각 T-0초 골든 버스트는 ~850ms 여야 함 (실제 ${bMs})`);
const pdFastZero = mkPollDelay({ rampAtMs: NOW - 100, pollMs: 8000, pollFastMs: 0 }, (ms) => ms, () => NOW + 14900);
assert.equal(pdFastZero(NOW), 150, "pollFastMs=0 이 1200 으로 튀지 않고 150 하한 적용");

// 6. armWithScript standby:false, preload iframe top-guard, document-start configFromHash, US PayPal/Submit 가드
assert.match(ph, /function armWithScript\(\)[\s\S]*?standby:\s*false/);
assert.match(us, /if \(window !== window\.top\) return;/);
assert.match(us, /const fromPanel = configFromHash\(\);[\s\S]*?if \(location\.pathname\.startsWith\("\/checkouts\/"\)\)/);
assert.match(us, /wallet=PAY_WITH_PAYPAL/);
assert.match(ph, /async function checkout\(it, v, autoSubmit, shouldAbort\)[\s\S]*?const hash = "#cop="[\s\S]*?withBuyer !== baseCart/);
assert.match(ph, /await checkout\(it, v, true, \(\) => gen !== S\.watchGen\);/);

// 7. SUBMIT_RE: 숨은 단독 "Submit" 및 Express 지갑("Pay with Shop Pay") 거부, 실제 결제 버튼 허용
const subRe = build(us, /\/\* submit-re \*\/\n[^\n]+/, "SUBMIT_RE")();
assert.equal(subRe.test("Submit"), false, "단독 Submit 숨은 버튼에 걸리면 안 됨");
assert.equal(subRe.test("주문 요약"), false, "한국어 주문 요약 버튼에 걸리면 안 됨");
assert.equal(subRe.test("Pay with Shop Pay"), false, "Express 지갑 버튼에 걸리면 안 됨");
assert.equal(subRe.test("Pay with Google Pay"), false);
assert.equal(subRe.test("process payment$70.00"), true);
assert.equal(subRe.test("Pay now"), true);
assert.equal(subRe.test("결제하기"), true);

// 8. selectZone / zoneMatches: 대소문자/풀네임("de", "DE", "Delaware") 매칭 + 목록 외 값 거부
const mkZone = build(us, /\/\* zone-select \*\/[\s\S]*?function selectZone[\s\S]*?\n  \}\n/, "{ selectZone, zoneMatches }", ["setNative"]);
const fakeSel = { value: "", options: [{ value: "CA", text: "California" }, { value: "DE", text: "Delaware" }, { value: "NY", text: "New York" }] };
const { selectZone, zoneMatches } = mkZone((el, v) => { el.value = v; });
assert.equal(selectZone(fakeSel, "de"), true);
assert.equal(fakeSel.value, "DE");
assert.equal(zoneMatches(fakeSel, "Delaware"), true);
fakeSel.value = "";
assert.equal(zoneMatches(fakeSel, "DE"), false);
assert.equal(selectZone(fakeSel, "Delaware"), true);
assert.equal(fakeSel.value, "DE");
assert.equal(selectZone(fakeSel, "KR-11"), false, "목록에 없는 주 코드로 기존 선택을 덮어쓰면 안 됨");
assert.equal(fakeSel.value, "DE");

// 9. shippingAutoSelected: US 단일 Standard $10 통과, 로딩/오류/프로모션/미선택 라디오 거부
const shipAuto = build(us, /\/\* ship-auto \*\/[\s\S]*?\n  \}\n/, "shippingAutoSelected")();
const mkBox = ({ txt = "", busy = false, checked = false, radios = 0 }) => ({
  textContent: txt,
  closest: (s) => (busy && s.includes("aria-busy") ? {} : null),
  querySelector: (s) => {
    if (busy && s.includes("aria-busy")) return {};
    if (checked && s.includes("checked")) return {};
    return null;
  },
  querySelectorAll: () => Array.from({ length: radios }, () => ({})),
});
assert.equal(shipAuto(mkBox({ txt: "Choose a shipping method Standard $10.00" })), true);
assert.equal(shipAuto(mkBox({ txt: "Choose a shipping methodFree shipping over $250Free" })), true, "US $250+ 무료배송 단일 옵션 통과");
assert.equal(shipAuto(mkBox({ txt: "Choose a shipping method Standard $10.00", busy: true })), false);
assert.equal(shipAuto(mkBox({ txt: "Standard shipping is not available for this address" })), false);
assert.equal(shipAuto(mkBox({ txt: "Free shipping over $250" })), false);
assert.equal(shipAuto(mkBox({ txt: "Enter your shipping address to view available shipping methods." })), false);
assert.equal(shipAuto(mkBox({ txt: "Standard $10.00", radios: 2, checked: false })), false);
assert.equal(shipAuto(mkBox({ txt: "Standard $10.00", radios: 2, checked: true })), true);

// 10. findShipOption: 바깥 wrapper div 대신 실제 radio 우선 선택
const findShipOpt = build(us, /\/\* ship-pick \*\/[\s\S]*?\n  \}\n/, "findShipOption")();
const radioA = { id: "r1", offsetParent: {}, textContent: "", closest: () => ({ textContent: "Standard $10.00" }) };
const outerDiv = { id: "outer", offsetParent: {}, textContent: "Standard $10.00", contains: (x) => x === innerDiv };
const innerDiv = { id: "inner", offsetParent: {}, textContent: "Standard $10.00", contains: () => false };
assert.equal(findShipOpt({ querySelectorAll: (s) => s.includes("radio") ? [radioA] : [outerDiv, innerDiv] }), radioA);
assert.equal(findShipOpt({ querySelectorAll: (s) => s.includes("radio") ? [] : [outerDiv, innerDiv] }), innerDiv);

// 11. findPaypalBtn: disabled 버튼 및 shadow disabled 버튼은 클릭하지 않고 null 반환
const findPp = build(us, /\/\* paypal-btn \*\/[\s\S]*?\n  \}\n/, "findPaypalBtn")();
const mkBtn = (disabled, ariaDisabled) => ({ disabled, getAttribute: (k) => (k === "aria-disabled" ? ariaDisabled : null) });
const disDirect = mkBtn(true, null);
const enDirect = mkBtn(false, null);
const disInner = mkBtn(true, null);
const enInner = mkBtn(false, null);
const pbDis = { disabled: false, getAttribute: () => null, shadowRoot: { querySelector: () => disInner } };
const pbEn = { disabled: false, getAttribute: () => null, shadowRoot: { querySelector: () => enInner } };
assert.equal(findPp({ querySelector: (s) => s.includes("process payment") ? disDirect : enDirect }), null, "disabled direct 버튼이면 폴백 금지");
assert.equal(findPp({ querySelector: (s) => s.includes("process payment") ? enDirect : null }), enDirect);
assert.equal(findPp({ querySelector: (s) => s === "paypal-button" ? pbDis : null }), null, "disabled shadow 버튼이면 호스트 클릭 금지");
assert.equal(findPp({ querySelector: (s) => s === "paypal-button" ? pbEn : null }), enInner);

// 12. panel-helper.user.js v2.8.0 구문 + /checkouts/cn/ 독립 팝업 + MutationObserver + PayPal 수동 체크
const helper = fs.readFileSync("dist/panel-helper.user.js", "utf8");
new Function(helper);
assert.match(helper, /@version\s+2\.8\.0/);
assert.match(helper, /@match\s+http:\/\/localhost\/\*/);
assert.match(helper, /@match\s+https:\/\/www\.paypal\.com\/\*/);
assert.match(helper, /window\.__COP_HELPER_VER__\s*=\s*"2\.8\.0"/);
assert.match(helper, /\/checkouts\/cn\//);
assert.match(helper, /copcheckout_/);
assert.match(helper, /postedOk/);
assert.match(helper, /new MutationObserver/);
assert.match(helper, /localStorage\.removeItem\("cop\.pw"\)/);
assert.match(helper, /cop-ppcheck/);
assert.match(helper, /__cop:\s*"paypal-session"/);
assert.match(helper, /ALLOWED_PANEL_ORIGIN/);

// 13. 패널 DEF_DELAY 초기화 순서(TDZ 부팅 크래시 방지) + v1->v2 마이그레이션 + presets 초기화 + 유저스크립트 loadCfg v4.7->v4.8 마이그레이션
const panelBootM = ph.match(/const DEF_DELAY[\s\S]*?const S = \{[\s\S]*?\};[\s\S]*?\/\* panel-load \*\/[\s\S]*?\n\}/);
assert.ok(panelBootM, "DEF_DELAY 가 const S = { cfg: load() } 보다 먼저 선언되어야 함");
const runPanelBoot = (stored) => new Function("LS", "localStorage", panelBootM[0] + "\nreturn S.cfg;")(
  "cop.app.v1",
  { getItem: () => stored },
);
const pFresh = runPanelBoot(null);
assert.equal(pFresh.delay.atc, 120);
assert.equal(pFresh.delay.pollFast, 1200);
assert.equal(pFresh.delay.minSubmit, 1800);
assert.deepEqual(pFresh.presets, { KR: {}, US: {} }, "신규 부팅 시 presets 기본 객체 초기화");
const pMig = runPanelBoot(JSON.stringify({ delay: { atc: 2500, chk: 2500, pollFast: 900, jit: 25 } }));
assert.equal(pMig.delay.atc, 120, "구버전 기본값은 v4 극한 타이밍(120/1200/1800)으로 마이그레이션");
assert.equal(pMig.delay.chk, 120);
assert.equal(pMig.delay.pollFast, 1200);
const pMigV3 = runPanelBoot(JSON.stringify({ delay: { v: 3, atc: 350, chk: 350, pollFast: 1500, minSubmit: 2200, jit: 25 } }));
assert.equal(pMigV3.delay.atc, 120);
assert.equal(pMigV3.delay.pollFast, 1200);
assert.equal(pMigV3.delay.minSubmit, 1800);
const pCustom = runPanelBoot(JSON.stringify({ delay: { v: 4, atc: 2500, chk: 2500, pollFast: 900, jit: 10 }, presets: { US: { "OR": { m: { zone: "OR" } } } } }));
assert.equal(pCustom.delay.atc, 2500, "v4 에서 사용자가 직접 설정한 2500 은 유지");
assert.equal(pCustom.delay.pollFast, 900, "v4 에서 사용자가 직접 설정한 900 은 유지");
assert.equal(pCustom.presets.US.OR.m.zone, "OR", "저장된 presets 보존");

const loadCfgFn = build(us, /\/\* load-cfg \*\/[\s\S]*?\n  \}\n/, "loadCfg", ["DEFAULT_CFG", "LS", "localStorage"]);
const DEF_US = { payment: { usMethod: "card" }, pollMs: 8000, pollFastMs: 1200, atcDelayMs: 120, checkoutDelayMs: 120, atcDelayFastMs: 120, checkoutDelayFastMs: 120, preload: false, preloadMs: 450, minSubmitMs: 1800, cfgVer: 6 };
const uMig = loadCfgFn(DEF_US, "k", { getItem: () => JSON.stringify({ pollMs: 200, pollFastMs: 120, atcDelayMs: 2500, checkoutDelayMs: 2500, atcDelayFastMs: 0, checkoutDelayFastMs: 0, preload: true, preloadMs: 700 }) })();
assert.deepEqual({ pollMs: uMig.pollMs, pollFastMs: uMig.pollFastMs, atc: uMig.atcDelayMs, chk: uMig.checkoutDelayMs, preload: uMig.preload, pre: uMig.preloadMs, ver: uMig.cfgVer },
  { pollMs: 8000, pollFastMs: 1200, atc: 120, chk: 120, preload: false, pre: 450, ver: 6 });
const uMigV5 = loadCfgFn(DEF_US, "k", { getItem: () => JSON.stringify({ cfgVer: 5, pollFastMs: 1500, atcDelayMs: 350, checkoutDelayMs: 350, minSubmitMs: 2200 }) })();
assert.equal(uMigV5.pollFastMs, 1200);
assert.equal(uMigV5.atcDelayMs, 120);
assert.equal(uMigV5.minSubmitMs, 1800);
assert.equal(uMigV5.cfgVer, 6);
const uCustomV6 = loadCfgFn(DEF_US, "k", { getItem: () => JSON.stringify({ cfgVer: 6, preload: true, pollMs: 200, pollFastMs: 900, atcDelayMs: 350 }) })();
assert.equal(uCustomV6.preload, true, "v6 사용자가 명시적으로 켠 preload:true 는 유지");
assert.equal(uCustomV6.atcDelayMs, 350);

// 14. 패널 보안/프로토콜 가드: innerHTML 0건, strict postMessage origin, syncOnly 페이로드, 필수 ID 보존
assert.equal(/\.\s*innerHTML\s*=/.test(ph), false, "panel.src.html 에 innerHTML 대입 금지 (XSS 방지)");
assert.match(ph, /ev\.origin === "https:\/\/www\.paypal\.com" && d\.__cop === "paypal-session"/);
assert.match(ph, /\(ev\.origin === "https:\/\/shop\.supreme\.com" \|\| ev\.origin === "https:\/\/us\.supreme\.com"\) && d\.__cop === "cop-synced"/);
assert.match(ph, /\(ev\.origin === "https:\/\/shop\.supreme\.com" \|\| ev\.origin === "https:\/\/us\.supreme\.com"\) && d\.__cop === "cop-captcha"/);
assert.match(ph, /function preSyncStore\(\)[\s\S]*?syncOnly:\s*true/);
for (const reqId of ["mKR", "mUS", "geo", "pollStat", "btnLock", "btnScript", "secDrop", "dropItems", "items", "targets", "tgtChips", "btnArm", "btnWatch", "btnStop", "btnStandby", "btnRemoteArm", "btnRemoteStop", "email", "firstName", "lastName", "address1", "city", "zone", "postalCode", "phone", "usPayMethod", "cardNumber", "cardExp", "cardCvv", "cardName", "ghToken", "log", "bnGeo", "cop-cockpit"]) {
  assert.ok(ph.includes(`id="${reqId}"`), `panel.src.html 필수 ID 누락: ${reqId}`);
}

// 15. supreme-cop.latest.user.js v4.9.6: 극한 타이밍 + US 카드 직결/PayPal 선택 + syncOnly/checkout/captcha/safe-preload 가드
assert.match(us, /@version\s+4\.9\.9/);
assert.match(us, /preload:\s*false/);
assert.match(us, /cfgVer:\s*6/);
assert.match(us, /function wantsUsCard\(/);
assert.match(us, /function notifyCaptcha\(/);
assert.match(us, /waitUntil\(\(\) => !hasCaptcha\(\), 300000, 300\)/);
assert.match(us, /if \(!hasCaptcha\(\)\)\s*\{\s*notifyCaptcha\(false, "복귀"\)/);
assert.match(us, /sleep\(30 \+ Math\.floor\(Math\.random\(\) \* 35\)\)/);
assert.match(us, /if \(okPaypal === true\)/);
assert.match(us, /ev\.origin !== "https:\/\/checkout\.pci\.shopifyinc\.com"/);
assert.match(us, /ev\.origin !== "https:\/\/checkout\.shopify\.com"/);
assert.match(us, /PARENT_ORIGIN_RE\.test\(ev\.origin\)/);
assert.match(us, /else if \(STATE\.syncOnly\)/);
assert.match(us, /AbortSignal\.timeout\(t\)/);
assert.match(us, /window\.name !== d\.wallet \+ "-iframe"/);
assert.match(us, /address2:\s*\(CFG\.profile && CFG\.profile\.address2\) \|\| ""/);
assert.match(us, /PayPal 버튼 자동클릭 실패/);

const mkConfigHash = build(us, /const ALLOWED_RETURN_ORIGIN[\s\S]*?\/\* config-hash \*\/[\s\S]*?\n  \}\n/, "configFromHash", [
  "location", "CFG", "STATE", "MARKET", "saveCfg", "history", "log", "window", "sessionStorage",
]);
const b64urlEnc = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
{
  const posted = [];
  const logs = [];
  let saved = 0;
  const CFG = { profile: {}, payment: {}, targets: [], autoSubmit: false, standby: true, pollMs: 8000, pollFastMs: 900, rampAtMs: 123456 };
  const STATE = { syncOnly: false };
  const hashObj = {
    profile: { email: "u@example.com", address1: "123 Main St" },
    targets: [{ kw: ["box", "logo"], sizes: ["L"] }],
    syncOnly: true,
    standby: false,
    autoSubmit: true,
    pollMs: 900,
    rampAtMs: 0,
    returnOrigin: "https://evil.example.com",
  };
  const runHash = mkConfigHash(
    { hash: "#cop=" + b64urlEnc(hashObj), pathname: "/pages/shop", search: "" },
    CFG, STATE, "US", () => { saved++; }, { replaceState: () => {} }, (m) => logs.push(m),
    { opener: { postMessage: (msg, orig) => posted.push({ msg, orig }) } },
    { setItem: () => {} },
  );
  assert.equal(runHash(), true);
  assert.equal(STATE.syncOnly, true, "syncOnly 플래그 설정");
  assert.equal(saved, 1, "saveCfg 호출");
  assert.equal(CFG.standby, true, "syncOnly 는 기존 standby 값을 덮어쓰면 안 됨");
  assert.equal(CFG.autoSubmit, false, "syncOnly 는 기존 autoSubmit 값을 덮어쓰면 안 됨");
  assert.equal(CFG.pollMs, 8000, "syncOnly 는 기존 pollMs 램프 값을 덮어쓰면 안 됨");
  assert.equal(CFG.rampAtMs, 123456, "syncOnly 는 기존 rampAtMs 를 덮어쓰면 안 됨");
  assert.equal(CFG.profile.email, "u@example.com");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].msg.__cop, "cop-synced");
  assert.equal(posted[0].msg.market, "US");
  assert.equal(posted[0].orig, "https://kimtaegi85.github.io", "비허용 returnOrigin 은 프로덕션 origin 으로 폴백");

  // MCP /checkouts/cn/... 라우트에서는 cop.onceAutoSubmit 을 sessionStorage 에 보존해야 리다이렉트/새로고침 후에도 autoSubmit 유지
  const ss = {};
  const CFG2 = { profile: {}, payment: {}, targets: [], autoSubmit: false, standby: false };
  const STATE2 = { syncOnly: false };
  const runChkHash = mkConfigHash(
    { hash: "#cop=" + b64urlEnc({ profile: { email: "u@example.com" }, autoSubmit: true }), pathname: "/checkouts/cn/abc123", search: "?key=k1" },
    CFG2, STATE2, "US", () => {}, { replaceState: () => {} }, () => {}, {}, { setItem: (k, v) => { ss[k] = v; } },
  );
  assert.equal(runChkHash(), true);
  assert.equal(CFG2.autoSubmit, true);
  assert.equal(ss["cop.onceAutoSubmit"], "1", "/checkouts/cn/ 에서도 onceAutoSubmit 보존");
}

// 15b. evalRemoteState (P0 #1): 낡은 state.json(arm:false) 이 갓 ARM 된 탭을 6초 뒤 자동 DISARM 하면 안 됨
const evalRemote = build(us, /\/\* remote-eval \*\/[\s\S]*?\n  \}\n/, "evalRemoteState")();
{
  const boot = 1_700_000_100_000;
  const c1 = { remoteTs: 0, primed: false, armed: true, armedFromPanel: true, bootTs: boot, now: boot + 6000 };
  assert.equal(evalRemote({ arm: false, ts: boot - 300_000 }, c1), "stale", ">90s 낡은 arm:false 는 armed 상태여도 무시");
  const c2 = { remoteTs: 0, primed: false, armed: true, armedFromPanel: true, bootTs: boot, now: boot + 6000 };
  assert.equal(evalRemote({ arm: false, ts: boot - 20_000 }, c2), "stale", "패널 ARM 직전(20s 전) 원격 STOP 도 무시");
  assert.equal(evalRemote({ arm: false, ts: boot + 12_000 }, c2), "disarm", "패널 ARM 이후 원격 STOP 은 즉시 DISARM");
  const c3 = { remoteTs: 0, primed: false, armed: false, armedFromPanel: false, bootTs: boot, now: boot + 6000 };
  assert.equal(evalRemote({ arm: true, ts: boot - 120_000 }, c3), "stale", "스탠바이 90s+ 낡은 arm:true 는 무시");
}

// 15c. hasCaptcha (P0 #3) & nextDropUtc (P2 #10): 캡차 감지 및 분 단위 정밀도
const hasCap = build(us, /\/\* captcha-detect \*\/[\s\S]*?\n  \}\n/, "hasCaptcha")();
assert.equal(hasCap({ querySelector: () => null }, "/checkpoint"), true);
assert.equal(hasCap({ querySelector: (s) => (s.includes("hcaptcha") ? {} : null) }, "/checkouts/cn/1"), true);
assert.equal(hasCap({ querySelector: () => null }, "/checkouts/cn/1"), false);

// 15d. v4.9.3: notifyCaptcha(false, "복귀") + submitInFlight/aria-busy 단일제출 가드 + /checkpoint 에서 cop.onceAutoSubmit 보존
{
  const notifyFn = build(us, /let captchaTitleIv[\s\S]*?function notifyCaptcha[\s\S]*?\n  \}\n/, "notifyCaptcha", [
    "window", "document", "location", "MARKET",
  ]);
  const capMsgs = [];
  const runNotify = notifyFn(
    { opener: { closed: false, postMessage: (m, orig) => capMsgs.push({ m, orig }) } },
    { title: "Checkout" },
    { pathname: "/checkouts/cn/abc" },
    "US",
  );
  runNotify(false, "복귀");
  assert.equal(capMsgs.length, 1);
  assert.equal(capMsgs[0].m.__cop, "cop-captcha");
  assert.equal(capMsgs[0].m.active, false);
  assert.equal(capMsgs[0].m.label, "복귀");
  assert.equal(capMsgs[0].orig, "https://kimtaegi85.github.io");

  const subGuardMatch = us.match(/\/\* submit-guard \*\/[\s\S]*?\/\* \/submit-guard \*\//);
  assert.ok(subGuardMatch, "submit-guard 블록 추출 실패");
  const mkSubmitGuard = new Function(
    "cands", "hasCaptcha", "waitCaptchaClear", "log", "tgSend", "beep", "sleep", "location", "sessionStorage", "document", "MARKET",
    `return (async () => {\n${subGuardMatch[0]}\n})();`,
  );
  const mkBtnSim = (text, onClick) => {
    const attrs = {};
    return {
      textContent: text,
      disabled: false,
      clicks: 0,
      getAttribute: (k) => attrs[k] ?? null,
      setAttribute: (k, v) => { attrs[k] = v; },
      click() { this.clicks++; if (onClick) onClick(this); },
    };
  };
  const runGuard = async ({ b1Hook, b2Hook, capSeq = [], startPath = "/checkouts/cn/abc", waitOk = true }) => {
    const store = { "cop.onceAutoSubmit": "1" };
    const loc = { pathname: startPath };
    let capIdx = 0;
    const hasCapSim = () => {
      if (capIdx < capSeq.length) return capSeq[capIdx++];
      return /^\/(checkpoint|challenge)(\/|$)/.test(loc.pathname);
    };
    const b1 = mkBtnSim("Pay now", (self) => b1Hook && b1Hook(self, loc));
    const b2 = mkBtnSim("Pay now 2", (self) => b2Hook && b2Hook(self, loc));
    await mkSubmitGuard(
      [b1, b2],
      hasCapSim,
      async () => waitOk,
      () => {}, () => {}, () => {},
      async () => {},
      loc,
      { removeItem: (k) => { delete store[k]; }, getItem: (k) => store[k] ?? null },
      { querySelectorAll: () => [] },
      "US",
    );
    return { b1, b2, store, loc };
  };

  // Case A: 클릭 후 aria-busy="true" -> 두 번째 버튼 클릭 안 함 + checkout 내에서는 onceAutoSubmit 유지
  const rBusy = await runGuard({ b1Hook: (b) => b.setAttribute("aria-busy", "true") });
  assert.equal(rBusy.b1.clicks, 1);
  assert.equal(rBusy.b2.clicks, 0, "aria-busy 상태면 후속 버튼 클릭 금지");
  assert.equal(rBusy.store["cop.onceAutoSubmit"], "1");

  // Case B: 클릭 후 /checkpoint 리다이렉트 -> cop.onceAutoSubmit 보존
  const rChk = await runGuard({ b1Hook: (_b, loc) => { loc.pathname = "/checkpoint"; } });
  assert.equal(rChk.b1.clicks, 1);
  assert.equal(rChk.b2.clicks, 0);
  assert.equal(rChk.store["cop.onceAutoSubmit"], "1", "/checkpoint 리다이렉트 시 cop.onceAutoSubmit 보존 필수");

  // Case C: 클릭 후 /checkouts/cn/abc/thank_you 또는 /thank_you -> cop.onceAutoSubmit 제거
  const rTy1 = await runGuard({ b1Hook: (_b, loc) => { loc.pathname = "/checkouts/cn/abc/thank_you"; } });
  assert.equal(rTy1.b1.clicks, 1);
  assert.equal(rTy1.store["cop.onceAutoSubmit"], undefined, "thank_you 도달 시 cop.onceAutoSubmit 제거");
  const rTy2 = await runGuard({ b1Hook: (_b, loc) => { loc.pathname = "/thank_you"; } });
  assert.equal(rTy2.store["cop.onceAutoSubmit"], undefined, "비-체크아웃 주문완료 경로 시 cop.onceAutoSubmit 제거");

  // Case D: 버튼이 busy/disabled 가 아니어도 submitInFlight 가 중복 클릭 차단
  const rDup = await runGuard({});
  assert.equal(rDup.b1.clicks, 1);
  assert.equal(rDup.b2.clicks, 0, "submitInFlight 가 동일 런 내 2번째 버튼 클릭 차단");

  // Case E: 제출 전 캡차 타임아웃 시 0클릭 + cop.onceAutoSubmit 보존
  const rCapFail = await runGuard({ capSeq: [true], waitOk: false });
  assert.equal(rCapFail.b1.clicks, 0);
  assert.equal(rCapFail.b2.clicks, 0);
  assert.equal(rCapFail.store["cop.onceAutoSubmit"], "1");
}

const nextDropUs = build(us, /\/\* next-drop-utc \*\/[\s\S]*?\n  \}\n/, "nextDropUtc")();
{
  const sample = Date.parse("2026-12-01T12:34:55Z");
  const drop = nextDropUs(sample);
  assert.equal(drop % 60000, 0, "nextDropUtc 는 초 단위 오차 없이 정각 분(:00.000)에 맞춰져야 함");
  assert.ok(drop > sample && drop - sample < 7 * 86400e3);
}

const mkRawJson = build(us, /function isRawJsonPage\(\) \{[\s\S]*?\n  \}\n/, "isRawJsonPage", ["document", "location"]);
assert.equal(mkRawJson({ contentType: "application/json" }, { pathname: "/meta.json" })(), true);
assert.equal(mkRawJson({ contentType: "text/html" }, { pathname: "/meta.json" })(), true);
assert.equal(mkRawJson({ contentType: "text/html" }, { pathname: "/cart.js" })(), true);
assert.equal(mkRawJson({ contentType: "text/html" }, { pathname: "/pages/shop" })(), false);

const checkProf = build(us, /\/\* preflight-check \*\/[\s\S]*?\n  \}\n/, "checkProfileReadiness")();
const okUS = checkProf({ email: "a@b.com", firstName: "T", lastName: "K", postalCode: "19720", address1: "1 St", city: "New Castle", zone: "DE", phone: "3025551234" }, "US");
assert.equal(okUS.ok, true);
const badUS = checkProf({ email: "bad", firstName: "T", lastName: "K", postalCode: "123", address1: "1 St", city: "NY", zone: "Delaware", phone: "" }, "US");
assert.equal(badUS.ok, false);
assert.ok(badUS.missing.includes("전화"));
assert.ok(badUS.warnings.includes("US 주코드 2자리"));
assert.ok(badUS.warnings.includes("US 우편번호 5자리"));

// 16. EU 선행 실측 파서(fetch-droplist.mjs) + 당일 fresh 판정 및 Virgil/Box Logo 자동 매칭(panel.src.html)
const fdSrc = fs.readFileSync("scripts/fetch-droplist.mjs", "utf8");
const parseEu = build(fdSrc, /\/\* eu-parse \*\/[\s\S]*?\nfunction parseEuSellout[\s\S]*?\n\}\n/, "parseEuSellout")();
const fakeEuHtml = `
  <div class="st-row" data-item="a"><img src="https://cdn.example/1.jpg"><div class="st-row-info"><span class="st-row-name">Supreme&reg;/Virgil Abloh Box Logo Hooded Sweatshirt</span><span class="st-row-meta"><span>White</span><span>XLarge</span></span></div><span class="st-row-time"><span class="time-badge">25s</span></span></div>
  <div class="st-row" data-item="a"><img src="https://cdn.example/1.jpg"><div class="st-row-info"><span class="st-row-name">Supreme&reg;/Virgil Abloh Box Logo Hooded Sweatshirt</span><span class="st-row-meta"><span>White</span><span>XXLarge</span></span></div><span class="st-row-time"><span class="time-badge">14s</span></span></div>
  <div class="st-row" data-item="b"><img src="https://cdn.example/2.jpg"><div class="st-row-info"><span class="st-row-name">Washed Box Logo Hooded Sweatshirt</span><span class="st-row-meta"><span>Black</span><span>Large</span></span></div><span class="st-row-time"><span class="time-badge">1m 10s</span></span></div>
  <div class="st-row" data-item="c"><img src="https://cdn.example/3.jpg"><div class="st-row-info"><span class="st-row-name">Supreme&reg;/The North Face&reg; Bones Hooded Fleece Jacket</span><span class="st-row-meta"><span>Woodland Camo</span><span>XXLarge</span></span></div><span class="st-row-time"><span class="time-badge">22s</span></span></div>
`;
const euParsed = parseEu(fakeEuHtml);
assert.equal(euParsed.length, 3, "동일 (name, color) 은 하나로 병합");
assert.equal(euParsed[0].fastest, "14s", "최단 품절순 정렬");
assert.equal(euParsed[0].name, "Supreme®/Virgil Abloh Box Logo Hooded Sweatshirt");
assert.equal(euParsed[0].color, "White");
assert.ok(euParsed[1].kw.endsWith("|woodland|camo"), "긴 협업 상품명에서도 2단어 색상이 잘리지 않고 유지되어야 함");

const mkEuMatch = build(ph, /\/\* eu-match \*\/[\s\S]*?\nfunction matchEuTargets[\s\S]*?\n\}\n/, "{ isEuDropFresh, matchEuTargets }", ["parseTgt", "normText", "kwOf"]);
const kwOfPh = build(ph, /function kwOf\(name\)\{[\s\S]*?\n\}/, "kwOf")();
const normTextPh = build(ph, /function normText\(s\)\{[\s\S]*?\n\}/, "normText")();
const { isEuDropFresh, matchEuTargets } = mkEuMatch(parsePh, normTextPh, kwOfPh);
assert.equal(isEuDropFresh("2026-12-03", Date.parse("2026-12-03T16:00:00Z")), true, "목요일 US 드랍 직전(EU +5h)은 당일 실측으로 판정");
assert.equal(isEuDropFresh("2026-11-27", Date.parse("2026-12-01T12:00:00Z")), false, "지난주 EU 실측은 자동 반영 차단");
// Virgil Abloh 가 Washed Box Logo (White) 로 올라온 경우도 자동 매칭 확인
const euCaseA = [
  { name: "New Era® Box Logo Beanie", color: "White", fastest: "9s", fastestSec: 9, kw: "new|era|box|logo|beanie|white" },
  { name: "Washed Box Logo Hooded Sweatshirt", color: "White", fastest: "16s", fastestSec: 16, kw: "washed|box|logo|hooded|sweatshirt|white" },
];
const mA = matchEuTargets(["virgil|box|logo;;L|XL"], euCaseA);
assert.equal(mA.length, 1);
assert.equal(mA[0].line, "washed|box|logo|hooded|sweatshirt|white;;L|XL");
const mA2 = matchEuTargets(["box|logo|white;;L|XL"], euCaseA);
assert.equal(mA2[0].line, "washed|box|logo|hooded|sweatshirt|white;;L|XL", "의류 사이즈(L|XL) 타깃은 더 빨리 품절된 Beanie 를 오매칭하면 안 됨");
// 별도 Pan-African 타이틀 + 비니 동시 출현 시 각각 정확 매칭 확인
const euCaseB = [
  { name: "Pan-African Flag Box Logo Sweatshirt", color: "White", fastest: "12s", fastestSec: 12, kw: "pan-african|flag|box|logo|sweatshirt|white" },
  { name: "Virgil Abloh Beanie", color: "Black", fastest: "20s", fastestSec: 20, kw: "virgil|abloh|beanie|black" },
];
const mB = matchEuTargets(["virgil|abloh;;L|XL", "virgil|beanie;;"], euCaseB);
assert.equal(mB.length, 2);
assert.equal(mB[0].line, "pan-african|flag|box|logo|sweatshirt|white;;L|XL");
assert.equal(mB[1].line, "virgil|abloh|beanie|black;;");

// 17. ext-us-proxy v1.1.0: host:port:user:pass 파서 + hcaptcha 동일 US IP 라우팅 + PayPal DIRECT + fail-closed 검증
const bgSrc = fs.readFileSync("ext-us-proxy/background.js", "utf8");
const extFns = build(bgSrc, /function isValidHost[\s\S]*?function buildPac[\s\S]*?\n\}/, "{ parseProxyEntry, buildPac }")();
const ep1 = extFns.parseProxyEntry("us1.proxymobile.net:12345:myuser:my:pass:word");
assert.deepEqual(ep1, { host: "us1.proxymobile.net", port: 12345, username: "myuser", password: "my:pass:word" });
const ep2 = extFns.parseProxyEntry("http://u1:p1@45.12.34.56:8080");
assert.deepEqual(ep2, { host: "45.12.34.56", port: 8080, username: "u1", password: "p1" });
assert.equal(extFns.parseProxyEntry("127.0.0.1:9"), null, "루프백 프록시 차단");
assert.equal(extFns.parseProxyEntry("localhost:8080"), null, "localhost 프록시 차단");
assert.equal(extFns.parseProxyEntry("999.1.1.1:80"), null, "잘못된 IPv4 옥텟 차단");
const pacJs = extFns.buildPac([ep1]);
assert.ok(!pacJs.includes("myuser") && !pacJs.includes("my:pass:word"), "PAC 스크립트에 비밀번호 노출 금지");
assert.ok(pacJs.includes("PROXY us1.proxymobile.net:12345; PROXY 127.0.0.1:9"), "fail-closed blackhole 포함");
const evalPac = new Function("dnsDomainIs", pacJs + "; return FindProxyForURL;")((h, d) => h === d.slice(1) || h.endsWith(d));
assert.ok(evalPac("https://us.supreme.com/pages/shop", "us.supreme.com").startsWith("PROXY us1.proxymobile.net:12345"));
assert.ok(evalPac("https://api.hcaptcha.com/check", "api.hcaptcha.com").startsWith("PROXY us1.proxymobile.net:12345"));
assert.equal(evalPac("https://www.paypal.com/signin", "www.paypal.com"), "DIRECT");
assert.match(bgSrc, /chrome\.webRequest\.onAuthRequired\.addListener/);
assert.match(bgSrc, /if \(n > 2\)/, "HTTP 407 무한 재시도 루프 가드 필수");

// 18. Safe Preload (v4.9.4 체크포인트 선풀이: 더미 선택, 프로브 분류, 팝업 탭 격리, 결제차단 가드)
const plFns = build(
  us,
  /\/\* safe-preload \*\/[\s\S]*?function classifyPreloadProbe[\s\S]*?\n  \}\n/,
  "{ PRELOAD_WIN_NAME, PRELOAD_KEY, isPreloadTab, pickDummyVariant, classifyPreloadProbe }",
  ["productMatchesTarget", "looksQueued"]
)(
  (p, tg) => {
    const t = ((p.title || "") + " " + (p.color || "")).toLowerCase();
    return (tg.kw || []).every((k) => t.includes(k.toLowerCase()));
  },
  (st, tx) => st === 429 || st === 503 || /in the queue|high traffic/i.test(tx)
);
const plProds = [
  { title: "Washed Box Logo Hooded Sweatshirt", color: "White", price: 168, variants: [{ id: "100", title: "L", available: true }] },
  { title: "Expensive Jacket", color: "Black", price: 398, variants: [{ id: "200", title: "L", available: true }] },
  { title: "Hanes Crew Socks", color: "White", price: 24, variants: [{ id: "300", title: "OS", available: true }] },
  { title: "OOS Sticker", color: "Red", price: 5, variants: [{ id: "400", title: "OS", available: false }] },
];
const dummyPick = plFns.pickDummyVariant(plProds, [{ kw: ["box", "logo", "hooded"] }]);
assert.equal(dummyPick.vid, "300", "타깃·품절 제외 후 최저가 재고 상품 선택 필수");
assert.equal(plFns.classifyPreloadProbe("https://us.supreme.com/checkpoint?return_to=%2Fcheckout", 200, ""), "checkpoint");
assert.equal(plFns.classifyPreloadProbe("https://us.supreme.com/checkouts/cn/abc", 200, '<iframe src="https://hcaptcha.com/x">'), "checkpoint");
assert.equal(plFns.classifyPreloadProbe("https://us.supreme.com/throttle/queue", 200, ""), "queue");
assert.equal(plFns.classifyPreloadProbe("https://us.supreme.com/checkouts/cn/abc", 200, "<html>ok</html>"), "checkout_open");
assert.equal(plFns.classifyPreloadProbe("https://us.supreme.com/checkouts/cn/abc/en-us", 403, "<!DOCTYPE html><html><body>Request Forbidden</body>"), "checkout_open", "Shopify Checkout One 의 fetch 403 도 /checkouts/ 도달이면 미오픈 판정 필수");
assert.equal(plFns.classifyPreloadProbe("https://us.supreme.com/checkouts/cn/abc", 500, ""), "error");
assert.equal(plFns.isPreloadTab({ hash: "#cop-preload=1" }, "", { getItem: () => null }), true);
assert.equal(plFns.isPreloadTab({ hash: "" }, "cop-preload-win", { getItem: () => null }), true);
assert.equal(plFns.isPreloadTab({ hash: "" }, "", { getItem: (k) => (k === "cop.preloadMode" ? "1" : null) }), true);
assert.equal(plFns.isPreloadTab({ hash: "" }, "", { getItem: () => null }), false);
assert.ok(
  us.indexOf("if (isPreloadTab())") > 0 && us.indexOf("if (isPreloadTab())") < us.indexOf('if (location.pathname.startsWith("/checkouts/"))'),
  "Safe Preload 팝업은 /checkouts/ 자동결제 라우트보다 앞에서 격리되어야 함"
);

// 19. 블랙박스 플라이트 로그 (v4.9.9: 페이지 이동·리다이렉트 전 구간 localStorage 영속 기록 + 500건 상한)
const recFlight = build(us, /\/\* flight-log \*\/[\s\S]*?\n  \}\n/, "recordFlight", ["FLIGHT_KEY", "FLIGHT_MAX", "MARKET", "location"])(
  "cop.flightLog.v1", 3, "US", { pathname: "/checkpoint" }
);
{
  const bag = {};
  const mockSt = { getItem: (k) => bag[k] || null, setItem: (k, v) => { bag[k] = v; } };
  recFlight("page_boot", { preloadTab: false }, mockSt);
  recFlight("preload_probe", { n: 1, kind: "checkpoint" }, mockSt);
  recFlight("atc", { status: 200, ok: true }, mockSt);
  recFlight("paypal_click", { ok: true }, mockSt);
  const arr = JSON.parse(bag["cop.flightLog.v1"]);
  assert.equal(arr.length, 3, "FLIGHT_MAX 상한 초과 시 오래된 항목부터 잘라야 함");
  assert.equal(arr[0].ev, "preload_probe");
  assert.equal(arr[2].ev, "paypal_click");
  assert.equal(arr[2].path, "/checkpoint");
  assert.ok(/^\d{2}:\d{2}:\d{2}\.\d{3}$/.test(arr[2].kst), "KST 밀리초 타임스탬프 형식 확인");
}

console.log(`selftest ok (${cases.length} target cases, ${sizePairs.length} sizes, delayFor, myState, timing, boot/migrations, US checkout/PayPal/shipping/helper v2.8/syncOnly/remote-eval/captcha/ext-auth/preflight/security/EU-auto/safe-preload/flight-log guards, panel syntax)`);
