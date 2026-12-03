// ==UserScript==
// @name         Supreme Drop Cop (KR/US)
// @namespace    aside.supreme.cop
// @version      4.9.9
// @description  슈프림 드랍 감지 -> 사이즈 선택 -> 카트 담기 -> 체크아웃 자동입력 (KR Global-e / US Shopify)
// @match        https://shop.supreme.com/*
// @match        https://us.supreme.com/*
// @match        https://us-production.myshopify.com/*
// @match        https://checkout.pci.shopifyinc.com/*
// @match        https://checkout.shopify.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/supreme-cop.latest.user.js
// @downloadURL  https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/supreme-cop.latest.user.js
// ==/UserScript==

/*
  ============================================================
  동작 원리 (2026-12 실측 기준, shop.supreme.com)
  ------------------------------------------------------------
  1. 드랍 감지 : /pages/shop 의 <script id="products-json"> 전체를
     JSON 파싱해 148+ 전 상품의 handle/title/color/style/variants 를
     한 번에 얻고 기존 기준선과 diff (신규 상품 + 품절→재입고).
     Keep-Alive 유지 및 상품 페이지(/products/*) 추가 요청 0회.
     (products-json 미존재 시에만 /products/* fallback 워커 사용)
  2. 담기      : 멀티 타깃은 POST /cart/add.js 배치 1회 시도(실패 시 개별),
                 preload 와 atcDelay 를 겹쳐 대기. 막히면 UCP MCP fallback.
  3. 이동/입력 : /checkout 직행 후 MutationObserver 기반으로 배송지·결제수단·
                 카드 iframe(ack)을 최소 대기로 자동입력.
  ============================================================
*/

(function () {
  "use strict";

  const HOST = location.hostname;
  const IS_FRAME = HOST === "checkout.pci.shopifyinc.com";
  // 마켓 판정: us.supreme.com 계열은 US 스토어(별도 Shopify, Global-e 없음)
  const MARKET = (HOST === "us.supreme.com" || HOST.endsWith(".us.supreme.com") ||
                  HOST === "us-production.myshopify.com") ? "US" : "KR";
  const MCP_HOST = MARKET === "US"
    ? "https://us-production.myshopify.com/api/ucp/mcp"
    : "https://hk-production-website.myshopify.com/api/ucp/mcp";

  /* ---------------- 설정 ---------------- */

  const DEFAULT_CFG = {
    targets: [
      // kw: 상품명에 모두 포함되어야 하는 단어(소문자), exclude: 제외 단어
      // sizes: 우선순위대로. anySize:true 면 사이즈 무시하고 첫 재고
      { kw: ["nike", "air force"], exclude: [], sizes: ["10.5", "10", "11", "9.5"], qty: 1, anySize: false },
    ],
    profile: {
      email: "",
      firstName: "",
      lastName: "",
      postalCode: "",
      zone: MARKET === "KR" ? "KR-11" : "", // KR-11 서울, US 는 주 코드(DE 등)
      city: "",
      address1: "",
      address2: "",
      phone: "",
    },
    payment: {
      usMethod: "paypal", // "paypal" (PayPal 원터치 · AVS 안전 기본값) | "card" (US 카드 직결)
      number: "",
      exp: "",          // MM/YY
      cvv: "",
      nameOnCard: "",
      dob: "",          // YYYY-MM-DD
      pin2: "",         // 카드 비밀번호 앞 2자리
      customsCode: "",  // 통관고유부호 P + 12자리
    },
    autoSubmit: false,
    clearCartOnArm: true,
    pollMs: 8000,         // 드랍 전(T-15초 이전) 완만 폴링 (429 local_rate_limited 방지)
    pollFastMs: 1200,     // 드랍 구간(T-15초 이후) 고속 폴링 (정각 T-2~T+8초는 850ms 버스트)
    autoArm: false,
    leadMs: 90000,
    atcDelayMs: 120,      // 감지 직후 담기 지연
    checkoutDelayMs: 120, // 담기 후 /checkout 큐 진입 지연
    minSubmitMs: 1800,    // 체크아웃 페이지 최소 체류(ms, <1.5초 제출 항봇/ghost 방어)
    preload: false,       // 숨은 iframe(/products/*) 기본 비활성 (실제 Chrome 세션 보유로 불필요 중복요청 방지)
    preloadMs: 450,
    standby: false,       // ARM 없이 트리거만 대기
    remote: false,        // 휴대폰 트리거 감시
    remoteUrl: "https://kimtaegi85.github.io/sup-cop/state.json",
    ghToken: "",
    statePath: "https://api.github.com/repos/Kimtaegi85/sup-cop/contents/state.json",
    rampAtMs: 0,          // 이 시각(T-15초)부터 완만 폴링 -> 고속 폴링 전환
    atcDelayFastMs: 120,
    checkoutDelayFastMs: 120,
    jitter: 0.20,
    mcpFallback: true,
    cfgVer: 6,
  };

  const LS = "supremeCopCfg.v2." + MARKET;
  let CFG = loadCfg();

  /* load-cfg */
  function loadCfg() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS) || "{}");
      const c = Object.assign({}, DEFAULT_CFG, raw);
      c.payment = Object.assign({}, DEFAULT_CFG.payment, raw.payment || {});
      // 구버전 기본값 안전 마이그레이션 (v3~v6)
      if ((raw.cfgVer || 0) < 3) {
        if (c.pollMs === 200) c.pollMs = DEFAULT_CFG.pollMs;
        if (c.pollFastMs === 120) c.pollFastMs = DEFAULT_CFG.pollFastMs;
        if (c.atcDelayMs === 2500) c.atcDelayMs = DEFAULT_CFG.atcDelayMs;
        if (c.checkoutDelayMs === 2500) c.checkoutDelayMs = DEFAULT_CFG.checkoutDelayMs;
        if (c.atcDelayFastMs === 0) c.atcDelayFastMs = DEFAULT_CFG.atcDelayFastMs;
        if (c.checkoutDelayFastMs === 0) c.checkoutDelayFastMs = DEFAULT_CFG.checkoutDelayFastMs;
        if (c.preloadMs === 700) c.preloadMs = DEFAULT_CFG.preloadMs;
      }
      if ((raw.cfgVer || 0) < 4 && c.pollFastMs === 900) c.pollFastMs = DEFAULT_CFG.pollFastMs;
      if ((raw.cfgVer || 0) < 5 && c.preload === true) c.preload = false;
      if ((raw.cfgVer || 0) < 6) {
        if (c.pollFastMs === 1500) c.pollFastMs = DEFAULT_CFG.pollFastMs;
        if (c.atcDelayMs === 350) c.atcDelayMs = DEFAULT_CFG.atcDelayMs;
        if (c.checkoutDelayMs === 350) c.checkoutDelayMs = DEFAULT_CFG.checkoutDelayMs;
        if (c.atcDelayFastMs === 350) c.atcDelayFastMs = DEFAULT_CFG.atcDelayFastMs;
        if (c.checkoutDelayFastMs === 350) c.checkoutDelayFastMs = DEFAULT_CFG.checkoutDelayFastMs;
        if (c.minSubmitMs === 2200) c.minSubmitMs = DEFAULT_CFG.minSubmitMs;
      }
      c.cfgVer = 6;
      return c;
    } catch (e) {
      return Object.assign({}, DEFAULT_CFG);
    }
  }
  function saveCfg() {
    try { localStorage.setItem(LS, JSON.stringify(CFG)); } catch (e) {}
  }

  const STATE = {
    armed: false,
    busy: false,
    syncOnly: false,
    preflightBusy: false,
    armGen: 0,
    armedFromPanel: false,
    seen: new Set(),
    availSeen: new Map(), // handle -> Set(variantId) 기준선 시점 재고
    queue: 0,
    queueUntil: 0,
    calibrated: false,
    pollTimer: null,
    pollGen: 0,
    cdTimer: null,
    autoArmTimer: null,
    preloadActive: false,
    preloadGen: 0,
    preloadDirty: false,
    preloadPassed: false,
    preloadPop: null,
    logLines: [],
  };
  const BOOT_TS = Date.now();

  function fetchTimeout(url, opts, ms) {
    const t = ms || 7000;
    const o = opts ? Object.assign({}, opts) : {};
    if (!o.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      o.signal = AbortSignal.timeout(t);
      return fetch(url, o);
    }
    if (!o.signal && typeof AbortController !== "undefined") {
      const c = new AbortController();
      const id = setTimeout(() => c.abort(), t);
      o.signal = c.signal;
      return fetch(url, o).finally(() => clearTimeout(id));
    }
    return fetch(url, o);
  }

  /* ---------------- 유틸 + 블랙박스 플라이트 로그 ---------------- */

  const FLIGHT_KEY = "cop.flightLog.v1";
  const FLIGHT_MAX = 500;

  /* flight-log */
  function recordFlight(ev, data, storage) {
    try {
      const st = storage || (typeof localStorage !== "undefined" ? localStorage : null);
      if (!st) return;
      const now = Date.now();
      const kst = new Date(now).toLocaleTimeString("ko-KR", { hour12: false, timeZone: "Asia/Seoul" }) + "." + String(now % 1000).padStart(3, "0");
      const arr = JSON.parse(st.getItem(FLIGHT_KEY) || "[]");
      arr.push({
        ts: now,
        kst,
        m: typeof MARKET === "string" ? MARKET : "",
        path: typeof location !== "undefined" ? String(location.pathname || "").slice(0, 60) : "",
        ev: String(ev || "ev"),
        d: data != null ? data : undefined,
      });
      if (arr.length > FLIGHT_MAX) arr.splice(0, arr.length - FLIGHT_MAX);
      st.setItem(FLIGHT_KEY, JSON.stringify(arr));
    } catch (e) {}
  }

  function exportFlightLog() {
    try {
      const raw = localStorage.getItem(FLIGHT_KEY) || "[]";
      const blob = new Blob([raw], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `sup-cop-flight-${MARKET}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      log("블랙박스 로그 JSON 다운로드 완료", "ok");
    } catch (e) {}
  }

  function log(msg, cls) {
    const line = `[${new Date().toLocaleTimeString("ko-KR")}] ${msg}`;
    STATE.logLines.push(line);
    if (STATE.logLines.length > 200) STATE.logLines.shift();
    recordFlight("log", { msg: String(msg), cls: cls || "" });
    console.log("[cop]", msg);
    const box = document.getElementById("cop-log");
    if (box) {
      const d = document.createElement("div");
      d.textContent = line;
      if (cls) d.className = cls;
      box.appendChild(d);
      while (box.children.length > 200) box.removeChild(box.firstChild);
      box.scrollTop = box.scrollHeight;
    }
  }

  let audioCtx = null;
  function beep(times) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx || audioCtx.state === "closed") audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const ctx = audioCtx;
      for (let i = 0; i < (times || 1); i++) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.frequency.value = 880 + i * 220;
        g.gain.value = 0.08;
        o.start(ctx.currentTime + i * 0.18);
        o.stop(ctx.currentTime + i * 0.12 + i * 0.18);
      }
    } catch (e) {}
  }

  function flashTitle(text) {
    document.title = text + " — " + document.title;
  }

  function looksQueued(status, text) {
    if (status === 429 || status === 503 || status === 403) return true;
    if (!text) return false;
    const t = text.slice(0, 6000).toLowerCase();
    return /added to the ?queue|in the queue|high traffic|waiting room|you are in line|please wait/.test(t);
  }

  /* ---------------- 1. 드랍 감지 ---------------- */

  function parseRetryAfter(res) {
    const v = res.headers.get("retry-after");
    if (!v) return 0;
    const n = Number(v);
    if (Number.isFinite(n)) return Math.max(0, n * 1000);
    const d = Date.parse(v);
    return Number.isFinite(d) ? Math.max(0, d - Date.now()) : 0;
  }

  /* catalog-parse */
  function parseShopCatalog(html) {
    const tag = html.indexOf('id="products-json"');
    if (tag > -1) {
      const gt = html.indexOf(">", tag);
      const end = gt > -1 ? html.indexOf("</script>", gt + 1) : -1;
      if (gt > -1 && end > gt) {
        try {
          const j = JSON.parse(html.slice(gt + 1, end));
          const list = Array.isArray(j) ? j : (Array.isArray(j && j.products) ? j.products : null);
          if (list !== null) {
            if (!list.length) return { hasCatalog: true, products: [], handles: [] };
            const products = [];
            for (const p of list) {
              if (!p || !p.handle) continue;
              const variants = Array.isArray(p.variants)
                ? p.variants.filter((v) => v && v.id != null).map((v) => ({
                    id: String(v.id),
                    title: String(v.title || v.public_title || v.option1 || ""),
                    available: !!v.available,
                    hasAvail: typeof v.available === "boolean",
                  }))
                : [];
              const rawPrice = p.price != null ? +p.price : (p.variants && p.variants[0] && p.variants[0].price != null ? +p.variants[0].price : NaN);
              products.push({
                handle: String(p.handle),
                title: String(p.title || "").replace(/\s+/g, " ").trim(),
                color: String(p.color || "").trim(),
                style: String(p.style || ""),
                price: Number.isFinite(rawPrice) ? Math.round(rawPrice / 100) : 0,
                available: !!p.available || variants.some((v) => v.available),
                variants,
              });
            }
            if (products.length && products.some((p) => p.variants.some((v) => v.hasAvail))) {
              return { hasCatalog: true, products, handles: products.map((p) => p.handle) };
            }
          }
        } catch (e) {}
      }
    }
    const handles = extractHandles(html);
    return { hasCatalog: false, products: [], handles };
  }

  // /pages/shop 전체를 Keep-Alive 유지하며 읽어 products-json 으로 전 상품 + variants 를 한 번에 획득
  async function readCatalog() {
    let res;
    try {
      res = await fetchTimeout("/pages/shop", { cache: "no-store" }, 7000);
    } catch (e) {
      return { hasCatalog: false, products: [], handles: [], queued: false, error: String(e) };
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return { hasCatalog: false, products: [], handles: [], queued: looksQueued(res.status, text), status: res.status, retryAfter: parseRetryAfter(res) };
    }
    if (looksQueued(res.status, text)) {
      return { hasCatalog: false, products: [], handles: [], queued: true, status: res.status, retryAfter: parseRetryAfter(res) };
    }
    const parsed = parseShopCatalog(text);
    return Object.assign(parsed, { queued: false });
  }

  function extractHandles(text) {
    const out = [];
    const seen = new Set();
    const re = /"handle":"([a-z0-9_-]+)"/g;
    let m;
    while ((m = re.exec(text))) {
      if (!seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); }
    }
    return out;
  }

  function recordBaseline(r, skipVariantIds) {
    for (const h of r.handles) STATE.seen.add(h);
    if (r.hasCatalog) {
      for (const p of r.products) {
        const av = new Set();
        for (const v of p.variants) {
          if (v.available && !(skipVariantIds && skipVariantIds.has(v.id))) av.add(v.id);
        }
        STATE.availSeen.set(p.handle, av);
      }
    }
  }

  /* restock-diff */
  function collectCandidates(products, seen, availSeen) {
    const freshProds = [];
    const restockProds = [];
    for (const p of products) {
      if (!seen.has(p.handle)) {
        freshProds.push(p);
        continue;
      }
      if (!p.available) continue;
      const prevAv = availSeen.get(p.handle);
      if (!prevAv) continue;
      const newAvail = p.variants.filter((v) => v.available && !prevAv.has(v.id));
      if (newAvail.length) restockProds.push(Object.assign({}, p, { variants: newAvail }));
    }
    return { freshProds, restockProds };
  }

  /* baseline-update */
  function updateBaselineAfterPoll(r, candidates, wins, res, seen, availSeen, matchesFn) {
    if (!res || res.added !== 0 || !wins || !wins.length) {
      for (const h of r.handles) seen.add(h);
      if (r.hasCatalog) {
        const skip = res && res.retryIds;
        for (const p of r.products) {
          const av = new Set();
          for (const v of p.variants) {
            if (v.available && !(skip && skip.has(v.id))) av.add(v.id);
          }
          availSeen.set(p.handle, av);
        }
      }
      return;
    }
    // added === 0 (422 OOS 또는 일시 실패): 시도했던 OOS variant 만 기록하고,
    // 같은 상품의 미시도 사이즈(L 실패 후 XL)나 같은 style 의 백업 컬러는 다음 폴링에서 즉시 시도할 수 있게 보존한다.
    const candSet = new Set((candidates || []).map((p) => p.handle));
    const winHandles = new Set(wins.map((w) => w.h));
    const oosIds = res.oosIds || new Set();
    for (const p of r.products) {
      if (!candSet.has(p.handle)) {
        seen.add(p.handle);
        const av = new Set();
        for (const v of p.variants) { if (v.available) av.add(v.id); }
        availSeen.set(p.handle, av);
        continue;
      }
      if (winHandles.has(p.handle)) {
        seen.add(p.handle);
        const prevAv = availSeen.get(p.handle);
        const nextAv = new Set(prevAv || []);
        for (const v of p.variants) {
          if (oosIds.has(v.id)) nextAv.add(v.id);
        }
        availSeen.set(p.handle, nextAv);
        continue;
      }
      if (typeof matchesFn === "function" && !matchesFn(p)) {
        seen.add(p.handle);
        const av = new Set();
        for (const v of p.variants) { if (v.available) av.add(v.id); }
        availSeen.set(p.handle, av);
      }
    }
  }

  async function pollOnce() {
    if (!STATE.armed || STATE.busy) return;
    if (STATE.preloadDirty && !STATE.preloadActive) {
      const drop = typeof nextDropUtc === "function" ? nextDropUtc() : 0;
      const rem = drop - Date.now();
      if (drop > 0 && rem > 0 && rem <= 18000) {
        STATE.preloadDirty = false;
        clearCartVerified(2).then((c) => log(c.ok ? "T-18초 안전장치: 미정리 선풀이 더미 장바구니 비움" : "T-18초 장바구니 확인 필요", c.ok ? "ok" : "warn"));
      }
    }
    if (Date.now() < STATE.queueUntil) return;

    const r = await readCatalog();
    if (!STATE.armed) return;
    if (r.queued) {
      STATE.queue += 1;
      const back = Math.min(4000, 400 * Math.pow(1.7, STATE.queue));
      const ra = Math.min(15000, r.retryAfter || 0);
      const wait = Math.max(back, ra);
      recordFlight("poll_queue", { status: r.status || 0, retryAfter: r.retryAfter || 0, waitMs: Math.round(wait), qCount: STATE.queue });
      if (ra > back) log(`retry-after ${Math.round(ra / 1000)}s 준수`, "q");
      STATE.queueUntil = Date.now() + wait;
      log(`큐 감지 (${r.status || "html"}) → ${Math.round(wait)}ms 대기`, "q");
      return;
    }
    if (r.error) {
      recordFlight("poll_error", { error: String(r.error).slice(0, 120) });
      STATE.queueUntil = Date.now() + 500;
      return;
    }
    STATE.queue = 0;

    if (!STATE.calibrated) {
      if (r.hasCatalog || r.handles.length >= 20) {
        recordBaseline(r);
        STATE.calibrated = true;
        log(`기준선 보정 ${r.handles.length}개` + (r.hasCatalog ? " (카탈로그)" : " (핸들)"));
      }
      return;
    }

    if (r.hasCatalog) {
      const { freshProds, restockProds } = collectCandidates(r.products, STATE.seen, STATE.availSeen);
      const candidates = freshProds.concat(restockProds);
      let wins = [];
      let execRes = null;
      if (candidates.length) {
        wins = pickCatalogHits(candidates);
        if (freshProds.length) {
          recordFlight("drop_fresh_products", {
            freshCount: freshProds.length,
            restockCount: restockProds.length,
            matchedCount: wins.length,
            matched: wins.map((w) => ({ title: w.title, color: w.color, size: w.pick?.title, vid: w.pick?.id })),
            keyItems: freshProds
              .filter((p) => /box|logo|virgil|pan|african|flag|sweat|hood/i.test((p.title || "") + " " + (p.color || "")))
              .map((p) => ({
                title: p.title,
                color: p.color,
                handle: p.handle,
                avail: (p.variants || []).filter((v) => v.available).map((v) => v.title),
              })),
            sampleTitles: freshProds.slice(0, 25).map((p) => `${p.title}${p.color ? " (" + p.color + ")" : ""}`),
          });
        }
        if (wins.length) {
          log(`타깃 ${wins.length}개 매칭 (신규 ${freshProds.length} / 재입고 ${restockProds.length})`, "ok");
          tgSend(`[${MARKET}] 타깃 ${wins.length}개 매칭: ` + wins.map((w) => `${w.title}(${w.color || "-"}) ${w.pick.title}`).join(", "));
          beep(2);
          STATE.busy = true;
          try {
            execRes = await executeWins(wins);
          } finally {
            STATE.busy = false;
          }
        } else if (freshProds.length) {
          log(`신규 ${freshProds.length}개 감지 — 타깃 불일치/품절`, "warn");
        }
      }
      updateBaselineAfterPoll(r, candidates, wins, execRes, STATE.seen, STATE.availSeen, (p) => !!matchTarget(p.title, p.handle, p.color));
      return;
    }

    // Fallback: products-json 없을 때만 핸들 diff -> /products/*
    const fresh = r.handles.filter((h) => !STATE.seen.has(h));
    let retryHandles = null;
    if (fresh.length) {
      log(`신규 상품 ${fresh.length}개 감지 (fallback)`, "ok");
      beep(2);
      STATE.busy = true;
      try {
        const fbRes = await handleNewFallback(fresh);
        retryHandles = fbRes && fbRes.retryHandles ? fbRes.retryHandles : null;
      } finally {
        STATE.busy = false;
      }
    }
    for (const h of r.handles) {
      if (!retryHandles || !retryHandles.has(h)) STATE.seen.add(h);
    }
  }

  /* poll-delay */
  function nextPollDelay(now) {
    let ramp = CFG.rampAtMs;
    let drop = 0;
    if (typeof nextDropUtc === "function") {
      drop = nextDropUtc(now);
      if (!ramp || ramp < now - 3600e3) {
        const rem = drop - now;
        if (drop > 0 && rem > 15000 && rem <= 3 * 3600e3) ramp = drop - 15000;
      }
    }
    const preDrop = !!(ramp && now < ramp);
    if (preDrop) {
      const wait = jit(CFG.pollMs ?? 8000);
      // T-15초 전환 시점을 넘겨서 늦잠 자지 않도록 정확히 rampAtMs 에 맞춰 깨어난다
      return Math.max(50, Math.min(wait, ramp - now));
    }
    // 드랍 정각 골든 10초 구간(T-2초 ~ T+8초): 850ms 단기 버스트 (총 ~11회, 429 안전)
    const burstStart = drop > 0 ? drop - 2000 : (ramp > 0 ? ramp + 13000 : 0);
    const burstEnd = burstStart > 0 ? burstStart + 10000 : 0;
    if (burstStart > 0 && now >= burstStart && now <= burstEnd) {
      return Math.max(150, Math.min(Math.max(150, jit(CFG.pollFastMs ?? 1200)), Math.round(850 * (0.9 + Math.random() * 0.2))));
    }
    const fast = Math.max(150, jit(CFG.pollFastMs ?? 1200));
    if (burstStart > now && burstStart - now < fast) return Math.max(50, burstStart - now);
    return fast;
  }

  function startPolling() {
    stopPolling();
    const gen = ++STATE.pollGen;
    const tick = async () => {
      if (!STATE.armed || gen !== STATE.pollGen) return;
      await pollOnce().catch((e) => log("폴링 오류: " + e.message, "err"));
      if (STATE.armed && gen === STATE.pollGen) {
        STATE.pollTimer = setTimeout(tick, nextPollDelay(Date.now()));
      }
    };
    STATE.pollTimer = setTimeout(tick, 80);
  }
  function stopPolling() {
    STATE.pollGen += 1;
    if (STATE.pollTimer) clearTimeout(STATE.pollTimer);
    STATE.pollTimer = null;
  }

  /* ---------------- 2~4. 매칭 / 담기 / 이동 ---------------- */

  /* match-helpers */
  const normText = (s) => String(s || "").toLowerCase().replace(/[®™]/g, "").replace(/\s+/g, " ").trim();

  function productMatchesTarget(p, tg) {
    const t = normText((p.title || "") + (p.color ? " " + p.color : ""));
    if (tg.exclude && tg.exclude.some((k) => t.includes(normText(k)))) return false;
    if (tg.handles && tg.handles.length) return !!(p.handle && tg.handles.includes(p.handle));
    if (!tg.kw || !tg.kw.length) return false;
    return tg.kw.every((k) => t.includes(normText(k)));
  }

  function matchTarget(title, handle, color) {
    const p = { title, handle, color };
    for (const tg of CFG.targets) {
      if (productMatchesTarget(p, tg)) return tg;
    }
    return null;
  }

  /* target-parse */
  // 줄 형식: "키워드1|키워드2;핸들1|핸들2;사이즈1|사이즈2" (세미콜론 3그룹, 빈 그룹 허용)
  // 핸들이 있으면 그 상품(=색)만 잡고, 없으면 키워드로 제목(+색)을 본다. 구형 "키워드,사이즈" 줄도 읽는다.
  const SIZE_RE = /^(?:\d{1,2}(?:\.\d)?|\d\s+\d\/\d|[23]xl|x{0,3}[sml]|os|one ?size|small|medium|large|x{1,3}-?(?:small|large))$/i;
  function parseTargetLine(line) {
    const raw = String(line || "");
    let kwStr = raw, hStr = "", sizeStr = "";
    if (raw.includes(";")) {
      const g = raw.split(";");
      kwStr = g[0] || ""; hStr = g[1] || ""; sizeStr = g[2] || "";
    } else {
      const vals = raw.split(",").map((s) => s.trim()).filter(Boolean);
      const tail = [];
      while (vals.length > 1) {
        const parts = vals[vals.length - 1].split("|").map((s) => s.trim()).filter(Boolean);
        if (!parts.length || !parts.every((s) => SIZE_RE.test(s))) break;
        tail.unshift(...parts);
        vals.pop();
      }
      kwStr = vals.join("|");
      sizeStr = tail.join("|");
    }
    const list = (s) => s.split("|").map((x) => x.trim()).filter(Boolean);
    const kw = list(kwStr), handles = list(hStr), sizes = list(sizeStr);
    if (!kw.length && !handles.length) return null;
    return { kw, handles, sizes, exclude: [], qty: 1, anySize: !sizes.length };
  }
  const lineOfTarget = (t) => [(t.kw || []).join("|"), (t.handles || []).join("|"), (t.sizes || []).join("|")].join(";");

  /* norm-size */
  function normSize(s) {
    let x = String(s || "").toLowerCase().replace(/[\s\-_]+/g, "");
    x = x.replace(/^us(?=\d)/, "");
    if (x === "xxlarge" || x === "2xlarge" || x === "2xl" || x === "xxl") return "xxl";
    if (x === "xxxlarge" || x === "3xlarge" || x === "3xl" || x === "xxxl") return "xxxl";
    if (x === "xlarge" || x === "xl") return "xl";
    if (x === "xsmall" || x === "xs") return "xs";
    if (x === "small" || x === "s") return "s";
    if (x === "medium" || x === "m") return "m";
    if (x === "large" || x === "l") return "l";
    if (x === "onesize" || x === "os" || x === "o/s" || x === "defaulttitle" || x === "n/a" || x === "na") return "os";
    return x;
  }

  function parseVariants(html) {
    // 상품 페이지에는 "variants":[ 배열이 여러 개 있다.
    // (목록용 / 분석용 / 실제 재고 포함 배열) 뒤에서부터 훑어 "available" 을 가진 배열만 채택한다.
    let cursor = html.length;
    for (let n = 0; n < 8; n++) {
      const i = html.lastIndexOf('"variants":[', cursor);
      if (i < 0) break;
      const parsed = tryVariantsAt(html, i);
      if (parsed.length && parsed.some((v) => v.hasAvail)) return parsed;
      cursor = i - 1;
    }
    return [];
  }

  function tryVariantsAt(html, i) {
    const tail = html.slice(i + '"variants":['.length);
    let depth = 1, end = -1, inStr = false, esc = false;
    for (let k = 0; k < tail.length && k < 200000; k++) {
      const ch = tail[k];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "[") depth++;
      else if (ch === "]") { depth--; if (depth === 0) { end = k; break; } }
    }
    if (end < 0) return [];
    return tail.slice(0, end).split('{"id":').slice(1).map((chunk) => {
      const id = (chunk.match(/^"?(\d+)/) || [])[1];
      const title = (chunk.match(/"title":"([^"]*)"/) || chunk.match(/"public_title":"([^"]*)"/) || [])[1] || "";
      const hasAvail = /"available":(true|false)/.test(chunk);
      const available = /"available":true/.test(chunk);
      return { id, title, available, hasAvail };
    }).filter((v) => v.id);
  }

  function chooseVariant(variants, tg) {
    const avail = variants.filter((v) => v.available);
    if (!avail.length) return null;
    if (tg.anySize) return avail[0];
    for (const want of tg.sizes || []) {
      const wn = normSize(want);
      const hit = avail.find((v) => normSize(v.title) === wn);
      if (hit) return hit;
    }
    return null;
  }

  // 타깃 순서(=우선순위)대로 각 타깃당 1개, 최대 3개 선택. 같은 style 중복 담기 방지(명시적 핸들 타깃은 색별 허용).
  function pickCatalogHits(products) {
    const wins = [];
    const usedHandles = new Set();
    const usedStyles = new Set();
    for (const tg of CFG.targets) {
      if (wins.length >= 3) break;
      const explicitHandle = !!(tg.handles && tg.handles.length);
      for (const p of products) {
        if (usedHandles.has(p.handle)) continue;
        if (!explicitHandle && p.style && usedStyles.has(p.style)) continue;
        if (!productMatchesTarget(p, tg)) continue;
        const pick = chooseVariant(p.variants || [], tg);
        if (!pick) continue;
        usedHandles.add(p.handle);
        if (p.style) usedStyles.add(p.style);
        wins.push({ h: p.handle, title: p.title, color: p.color || "", style: p.style || "", pick, tg });
        break;
      }
    }
    return wins;
  }

  async function handleNewFallback(handles) {
    const queue = handles.slice(0, 30);
    const wantMax = Math.min(3, CFG.targets.length || 1);
    const ctrl = new AbortController();
    const tgHits = [];
    const hitTargets = new Set();
    const retryHandles = new Set();
    let i = 0;
    const worker = async () => {
      while (i < queue.length && !ctrl.signal.aborted) {
        const h = queue[i++];
        try {
          const res = await fetch(`/products/${h}`, { cache: "no-store", signal: ctrl.signal });
          if (!res.ok) { if (res.status === 429 || res.status >= 500) retryHandles.add(h); continue; }
          const html = await res.text();
          if (looksQueued(res.status, html)) { log("상품페이지 큐 응답, 재시도 대기", "q"); retryHandles.add(h); await sleep(600); continue; }
          const title = (html.match(/<title>([^<]*?) - Shop/i) || [])[1] || "";
          const color = (html.match(/"color"\s*:\s*"([^"]+)"/) || [])[1] || "";
          const tg = matchTarget(title, h, color);
          if (!tg || hitTargets.has(tg)) continue;
          const variants = parseVariants(html);
          const pick = chooseVariant(variants, tg);
          if (!pick) { log(`${title} : 원하는 사이즈 재고 없음`, "warn"); continue; }
          log(`매칭 ${title} / ${pick.title}`, "ok");
          hitTargets.add(tg);
          tgHits.push({ h, title, color, pick, tg });
          if (tgHits.length >= wantMax) { ctrl.abort(); return; }
        } catch (e) {
          if (!ctrl.signal.aborted) retryHandles.add(h);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker()]);

    if (!tgHits.length) { log("매칭 결과 없음", "warn"); return { retryHandles }; }
    const wins = tgHits
      .sort((a, b) => CFG.targets.indexOf(a.tg) - CFG.targets.indexOf(b.tg))
      .slice(0, 3);
    const res = await executeWins(wins);
    if (res && res.retryIds && res.retryIds.size) {
      for (const w of wins) {
        if (res.retryIds.has(String(w.pick.id))) retryHandles.add(w.h);
      }
    }
    return { retryHandles };
  }

  async function executeWins(wins) {
    if (!wins.length) return { retryIds: null, oosIds: null, added: 0 };
    // preload 와 atcDelay 를 겹쳐 대기 (멀티 타깃이어도 1회만 대기)
    if (CFG.preload) {
      preloadPages(wins.map((w) => w.h));
    }
    const preWait = CFG.preload ? jit(CFG.preloadMs ?? 450) : 0;
    const atcWait = delayFor("atc") ? jit(delayFor("atc")) : 0;
    const totalWait = Math.max(preWait, atcWait);
    if (totalWait > 0) await sleep(totalWait);
    if (!STATE.armed) { log("STOP됨 — 담기 취소", "warn"); return { retryIds: null, oosIds: null, added: 0 }; }

    let added = 0;
    const retryIds = new Set();
    const oosIds = new Set();
    if (wins.length > 1) {
      const batch = await addBatchToCart(wins);
      if (batch === true) {
        added = wins.length;
      } else {
        // 일부 품절 등으로 배치 실패 시 개별 담기. 이미 세션 카트에 1개라도 담았으면 MCP 전환 금지.
        for (const win of wins) {
          if (!STATE.armed) break;
          const res = await addToCart(win.pick.id, win.tg.qty || 1, added === 0);
          if (res === "nav") { log("MCP 체크아웃으로 이동 — 폴링 종료", "q"); disarmQuiet(); return { retryIds: null, oosIds: null, added: 1 }; }
          if (res === "ok") added++;
          else if (res === "retry") retryIds.add(String(win.pick.id));
          else if (res === "oos") oosIds.add(String(win.pick.id));
        }
      }
    } else {
      const win = wins[0];
      const res = await addToCart(win.pick.id, win.tg.qty || 1, true);
      if (res === "nav") { log("MCP 체크아웃으로 이동 — 폴링 종료", "q"); disarmQuiet(); return { retryIds: null, oosIds: null, added: 1 }; }
      if (res === "ok") added++;
      else if (res === "retry") retryIds.add(String(win.pick.id));
      else if (res === "oos") oosIds.add(String(win.pick.id));
    }
    if (!added) {
      if (retryIds.size) STATE.queueUntil = Date.now() + 1000;
      return { retryIds, oosIds, added: 0 };
    }
    if (!STATE.armed) { log("STOP됨 — 결제로 넘어가지 않음", "warn"); return { retryIds: null, oosIds: null, added }; }
    disarmQuiet();
    await goCheckout();
    return { retryIds: null, oosIds: null, added };
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jit = (ms) => Math.max(0, Math.round(ms * (1 + (Math.random() * 2 - 1) * (CFG.jitter || 0))));
  /* delay-for */
  // 대기열 있는 예약 드랍: 시작은 느리게(10s), 드랍 임박하면 빠르게(2.5s 또는 0)
  const delayFor = (kind) => {
    const fast = !!(CFG.rampAtMs && Date.now() >= CFG.rampAtMs);
    if (kind === "atc") return fast && CFG.atcDelayFastMs != null ? CFG.atcDelayFastMs : (CFG.atcDelayMs ?? 0);
    return fast && CFG.checkoutDelayFastMs != null ? CFG.checkoutDelayFastMs : (CFG.checkoutDelayMs ?? 0);
  };

  // Safe Preload 흉내: 상품 페이지를 숨은 iframe 으로 먼저 열어 픽셀/쿠키를 태운다
  function preloadPages(handles) {
    try {
      document.querySelectorAll(".cop-preload").forEach((el) => el.remove());
      for (const h of handles.slice(0, 3)) {
        const f = document.createElement("iframe");
        f.className = "cop-preload";
        f.src = "/products/" + h;
        f.style.cssText = "position:fixed;width:1px;height:1px;left:-9999px;top:0;border:0;opacity:0.01";
        document.body.appendChild(f);
      }
    } catch (e) {}
  }

  async function addBatchToCart(wins) {
    const items = wins.map((w) => ({ id: Number(w.pick.id), quantity: w.tg.qty || 1 }));
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch("/cart/add.js", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items }),
        });
        const txt = await res.text();
        if (res.ok) {
          log(`배치 담기 성공 (${wins.length}개)`, "ok");
          tgSend(`[${MARKET}] 배치 담기 성공 (${wins.length}개) → 체크아웃 이동`);
          beep(2); flashTitle("ADDED");
          return true;
        }
        if (res.status === 422 || /sold out|cannot add/i.test(txt)) {
          log("배치 담기 일부 불가 → 개별 담기 전환", "warn");
          return false;
        }
        if (looksQueued(res.status, txt)) {
          log(`배치 담기 큐 응답 (${res.status}), 백오프`, "q");
          await sleep(400 * Math.pow(2, attempt));
          continue;
        }
        return false;
      } catch (e) {
        return false;
      }
    }
    return false;
  }

  async function addToCart(variantId, qty, allowMcp) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const t0 = Date.now();
      try {
        const res = await fetch("/cart/add.js", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items: [{ id: Number(variantId), quantity: qty }] }),
        });
        const txt = await res.text();
        const ms = Date.now() - t0;
        if (res.ok) {
          recordFlight("atc", { vid: String(variantId), status: res.status, ms, ok: true });
          log("담기 성공", "ok"); tgSend(`[${MARKET}] 담기 성공 (#${variantId})`); beep(2); flashTitle("ADDED"); return "ok";
        }
        recordFlight("atc", { vid: String(variantId), status: res.status, ms, ok: false, attempt, snippet: txt.slice(0, 140) });

        if (res.status === 422 || /sold out|cannot add/i.test(txt)) { log("담기 실패: 품절/제한 (422)", "err"); return "oos"; }
        if (looksQueued(res.status, txt)) {
          log(`담기 큐 응답 (${res.status}), 백오프`, "q");
          await sleep(500 * Math.pow(2, attempt));
          continue;
        }
        log(`담기 실패 HTTP ${res.status}`, "err");
        await sleep(300);
      } catch (e) {
        log("담기 예외: " + e.message, "err");
        await sleep(300);
      }
    }
    if (allowMcp !== false && CFG.mcpFallback) {
      const m = await mcpAdd([{ id: variantId, qty }]);
      if (m === "nav") return "nav";
    }
    return "retry";
  }

  // /cart/add.js 가 막힐 때: UCP MCP로 익명 카트 생성 후 체크아웃 핸드오프
  const PROFILE = "https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/cart-and-checkout.json";

  async function mcpAdd(items) {
    const list = Array.isArray(items) ? items : [{ id: items, qty: 1 }];
    const baseCart = {
      line_items: list.map((it) => ({ item: { id: `gid://shopify/ProductVariant/${it.id}` }, quantity: it.qty || 1 })),
    };
    const buyer = {};
    if (CFG.profile && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(CFG.profile.email || "")) buyer.email = CFG.profile.email;
    if (CFG.profile && CFG.profile.phone) buyer.phone_number = CFG.profile.phone;
    const callCreate = async (cart) => {
      try {
        const r = await fetchTimeout(MCP_HOST, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "tools/call",
            params: { name: "create_cart", arguments: { meta: { "ucp-agent": { profile: PROFILE } }, cart } },
          }),
        }, 8000);
        const j = await r.json().catch(() => null);
        const raw = j && j.result && j.result.content && j.result.content[0] && j.result.content[0].text;
        return raw ? JSON.parse(raw) : { messages: j && j.error ? [j.error] : ["HTTP " + r.status] };
      } catch (e) {
        return { messages: [e.message] };
      }
    };
    try {
      log("MCP 우회 시도", "q");
      const withBuyer = Object.keys(buyer).length ? Object.assign({}, baseCart, { buyer }) : baseCart;
      let body = await callCreate(withBuyer);
      if (!(body.ucp && body.ucp.status === "success" && body.id) && withBuyer !== baseCart) {
        body = await callCreate(baseCart);
      }
      if (body.ucp && body.ucp.status === "success" && body.id) {
        const m = body.id.match(/Cart\/([^?]+)\?key=([^&]+)/);
        if (m) {
          log("MCP 카트 생성 성공", "ok");
          tgSend(`[${MARKET}] MCP 체크아웃 생성 성공`);
          beep(2);
          location.assign(`/checkouts/cn/${m[1]}?key=${m[2]}`);
          return "nav"; // 이미 이동했으니 goCheckout 이 덮어쓰지 않게
        }
      }
      log("MCP 실패: " + JSON.stringify(body.messages || {}).slice(0, 120), "err");
    } catch (e) {
      log("MCP 예외: " + e.message, "err");
    }
    return false;
  }

  async function goCheckout() {
    const d = delayFor("checkout");
    if (d) await sleep(jit(d));
    location.assign("/checkout");
  }

  /* ---------------- 부팅 ---------------- */

  const ALLOWED_RETURN_ORIGIN = /^https:\/\/kimtaegi85\.github\.io$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

  /* config-hash */
  function configFromHash() {
    const m = location.hash.match(/cop=([A-Za-z0-9_-]+)/);
    if (!m) return false;
    try {
      const bin = atob(m[1].replace(/-/g, "+").replace(/_/g, "/"));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const cfg = JSON.parse(new TextDecoder().decode(bytes));
      const isCheckoutRoute = /^\/(cart|checkouts)\//.test(location.pathname);
      const isSyncOnly = cfg.syncOnly === true && !isCheckoutRoute;
      const prevAuto = CFG.autoSubmit;
      const prevStandby = CFG.standby;
      if (cfg.profile) CFG.profile = Object.assign(CFG.profile, cfg.profile);
      if (cfg.payment) CFG.payment = Object.assign(CFG.payment, cfg.payment);
      if (cfg.targets) CFG.targets = cfg.targets;
      if (typeof cfg.atcDelayMs === "number") CFG.atcDelayMs = cfg.atcDelayMs;
      if (typeof cfg.checkoutDelayMs === "number") CFG.checkoutDelayMs = cfg.checkoutDelayMs;
      if (typeof cfg.minSubmitMs === "number") CFG.minSubmitMs = cfg.minSubmitMs;
      if (typeof cfg.preload === "boolean") CFG.preload = cfg.preload;
      if (typeof cfg.preloadMs === "number") CFG.preloadMs = cfg.preloadMs;
      if (typeof cfg.atcDelayFastMs === "number") CFG.atcDelayFastMs = cfg.atcDelayFastMs;
      if (typeof cfg.checkoutDelayFastMs === "number") CFG.checkoutDelayFastMs = cfg.checkoutDelayFastMs;
      if (typeof cfg.jitter === "number") CFG.jitter = cfg.jitter;
      if (!isSyncOnly) {
        if (typeof cfg.pollMs === "number") CFG.pollMs = cfg.pollMs;
        if (typeof cfg.pollFastMs === "number") CFG.pollFastMs = cfg.pollFastMs;
        if (typeof cfg.rampAtMs === "number") CFG.rampAtMs = cfg.rampAtMs;
        if (typeof cfg.autoSubmit === "boolean" && !isCheckoutRoute) CFG.autoSubmit = cfg.autoSubmit;
        if (typeof cfg.autoArm === "boolean" && !isCheckoutRoute) CFG.autoArm = cfg.autoArm;
        if (typeof cfg.leadMs === "number" && cfg.leadMs >= 0 && !isCheckoutRoute) CFG.leadMs = cfg.leadMs;
        if (typeof cfg.remote === "boolean") CFG.remote = cfg.remote;
        if (!isCheckoutRoute) CFG.standby = !!cfg.standby; // 일반 ARM 시 이전 localStorage 의 standby:true 잔류 방지
        if (cfg.remoteUrl) CFG.remoteUrl = cfg.remoteUrl;
        if (cfg.ghToken) CFG.ghToken = cfg.ghToken;
      }
      saveCfg();
      // 체크아웃/카트 팝업의 autoSubmit 은 현재 탭 메모리에만 적용 (ARM 탭 localStorage 오염 방지)
      if (isCheckoutRoute) {
        CFG.standby = prevStandby;
        CFG.autoSubmit = typeof cfg.autoSubmit === "boolean" ? cfg.autoSubmit : prevAuto;
        if (typeof cfg.autoSubmit === "boolean") {
          try { sessionStorage.setItem("cop.onceAutoSubmit", cfg.autoSubmit ? "1" : "0"); } catch (e) {}
        }
      }
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
      if (isSyncOnly) {
        STATE.syncOnly = true;
        log("패널 설정 캐시 동기화 완료", "ok");
        if (window.opener) {
          const targetOrigin = (typeof cfg.returnOrigin === "string" && ALLOWED_RETURN_ORIGIN.test(cfg.returnOrigin))
            ? cfg.returnOrigin
            : "https://kimtaegi85.github.io";
          try {
            window.opener.postMessage({
              __cop: "cop-synced",
              ok: true,
              market: MARKET,
              hasProfile: Boolean(CFG.profile && CFG.profile.email && CFG.profile.address1),
              targets: Array.isArray(CFG.targets) ? CFG.targets.length : 0,
              ts: Date.now(),
            }, targetOrigin);
          } catch (e) {}
        }
        return true;
      }
      log("패널 설정 수신");
      return true;
    } catch (e) {
      log("해시 설정 파싱 실패: " + e.message, "err");
      return false;
    }
  }

  function syncArmBtn() {
    const b = document.getElementById("cop-arm");
    if (b) {
      b.textContent = STATE.armed ? "STOP" : "ARM";
      b.className = STATE.armed ? "warn" : "arm";
    }
    const dot = document.getElementById("cop-status-dot");
    if (dot) dot.className = "dot" + (STATE.armed ? " on" : "");
    const st = document.getElementById("cop-status-txt");
    if (st) {
      st.textContent = STATE.armed ? "ARMED" : "IDLE";
      st.className = "st" + (STATE.armed ? " on" : "");
    }
  }

  function isBlockedOrCheckoutRoute(path) {
    return /^\/(cart(\/|$)|checkouts\/|checkpoint|challenge|throttle\/)/.test(path || location.pathname);
  }

  function isCatalogRoute(path) {
    const p = path || location.pathname;
    return p === "/pages/shop" || p.startsWith("/collections/") || p === "/";
  }

  async function arm() {
    if (STATE.armed) return;
    STATE.armed = true;
    const myArm = ++STATE.armGen;
    syncArmBtn();
    log("ARM — 감시 시작");
    beep(1);
    if ((!CFG.rampAtMs || CFG.rampAtMs < Date.now() - 3600e3) && typeof nextDropUtc === "function") {
      const drop = nextDropUtc();
      const rem = drop - Date.now();
      if (drop > 0 && rem > 15000 && rem <= 3 * 3600e3) CFG.rampAtMs = drop - 15000;
    }
    if (CFG.clearCartOnArm && !isBlockedOrCheckoutRoute()) {
      let cleared = false;
      let lastSt = "err";
      for (let t = 0; t < 2 && !cleared; t++) {
        try {
          const cr = await fetchTimeout("/cart/clear.js", { method: "POST" }, 7000);
          if (cr.ok) cleared = true;
          else lastSt = "HTTP " + cr.status;
        } catch (e) {
          lastSt = e.message;
        }
      }
      if (!cleared) log(`장바구니 비우기 실패 (${lastSt}) — 계속 진행`, "warn");
    }
    if (!STATE.armed || myArm !== STATE.armGen) return;
    STATE.seen = new Set();
    STATE.availSeen = new Map();
    const r = await readCatalog(); // 전체 카탈로그를 기준선으로 (상품 + 재고 variant 기록)
    if (!STATE.armed || myArm !== STATE.armGen) return;
    if (r.queued) {
      STATE.calibrated = false;
      const wait = Math.max(1000, Math.min(15000, r.retryAfter || 0));
      STATE.queueUntil = Date.now() + wait;
      log(`초기 기준선 큐 응답 (${r.status || "html"}) → ${Math.round(wait)}ms 후 보정`, "q");
    } else if (r.hasCatalog || r.handles.length >= 20) {
      recordBaseline(r);
      STATE.calibrated = true;
      log(`기준 상품 ${STATE.seen.size}개 기록` + (r.hasCatalog ? " (카탈로그)" : " (핸들)"));
    } else {
      STATE.calibrated = false;
      log(`기준 상품 ${r.handles.length}개 — 부족, 다음 정상 응답에서 보정`, "warn");
    }
    startPolling();
  }

  function disarmQuiet() {
    STATE.armed = false;
    STATE.armGen += 1;
    stopPolling();
    syncArmBtn();
  }

  function disarm() {
    disarmQuiet();
    log("DISARM");
  }

  function autoArmLoop() {
    if (STATE.autoArmTimer) { clearInterval(STATE.autoArmTimer); STATE.autoArmTimer = null; }
    if (!CFG.autoArm || !isCatalogRoute() || isBlockedOrCheckoutRoute()) return;
    const bodyTxt = document.body ? document.body.innerText.slice(0, 3000) : "";
    if (looksQueued(200, bodyTxt)) return;
    const next = nextDropUtc();
    const at = next - CFG.leadMs;
    const ms = at - Date.now();
    if (ms <= 0 && ms > -3600e3) { log("드랍 시각 안 — 즉시 ARM"); arm(); return; }
    if (ms > 0 && ms < 25 * 3600e3) {
      log(`자동 ARM 예약: ${new Date(at).toLocaleString("ko-KR")}`, "ok");
      // 단일 장기 setTimeout 대신 3초 벽시계 폴링으로 절전/백그라운드 드리프트 차단
      STATE.autoArmTimer = setInterval(() => {
        if (!CFG.autoArm || STATE.armed) {
          clearInterval(STATE.autoArmTimer);
          STATE.autoArmTimer = null;
          return;
        }
        if (Date.now() >= at) {
          clearInterval(STATE.autoArmTimer);
          STATE.autoArmTimer = null;
          if (isCatalogRoute() && !isBlockedOrCheckoutRoute()) {
            log("예약 시각 도달 → 자동 ARM 시작", "ok");
            arm();
          }
        }
      }, 3000);
    }
  }

  // 다음 목요일 11:00 America/New_York
  /* next-drop-utc */
  function nextDropUtc(nowMs) {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
    });
    let t = typeof nowMs === "number" ? nowMs : Date.now();
    t -= t % 60000;
    const end = t + 9 * 86400e3;
    while (t < end) {
      const p = {};
      for (const part of fmt.formatToParts(new Date(t))) p[part.type] = part.value;
      if (p.weekday === "Thu" && p.hour === "11" && p.minute === "00") return t;
      t += (p.weekday === "Thu" && (p.hour === "10" || p.hour === "11")) ? 60000 : 3600000;
    }
    return 0;
  }

  /* ---------------- 휴대폰 원격 트리거 ---------------- */

  let remoteTs = 0;
  let remoteEtag = "";
  let remoteBusy = false;
  let remoteErrLogged = false;

  async function readState() {
    if (CFG.ghToken) {
      const headers = { authorization: "Bearer " + CFG.ghToken, accept: "application/vnd.github+json" };
      if (remoteEtag) headers["if-none-match"] = remoteEtag;
      const r = await fetchTimeout(CFG.statePath, { cache: "no-store", headers }, 7000);
      if (r.status === 304) { remoteErrLogged = false; return null; }
      if (!r.ok) {
        if (!remoteErrLogged) { remoteErrLogged = true; log(`원격 상태 읽기 실패 (HTTP ${r.status})`, "warn"); }
        return null;
      }
      remoteErrLogged = false;
      const et = r.headers.get("etag");
      const j = await r.json();
      const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob((j.content || "").replace(/\n/g, "")), c => c.charCodeAt(0))));
      if (et) remoteEtag = et;
      return parsed;
    }
    const r = await fetchTimeout(CFG.remoteUrl + "?t=" + Date.now(), { cache: "no-store" }, 7000);
    if (!r.ok) {
      if (!remoteErrLogged) { remoteErrLogged = true; log(`원격 상태 읽기 실패 (HTTP ${r.status})`, "warn"); }
      return null;
    }
    remoteErrLogged = false;
    return await r.json();
  }

  /* my-state */
  // state.json 은 마켓별 슬롯(byMarket)을 우선 읽고, 구형 단일 슬롯 targets 도 호환 폴백한다.
  function myState(st) {
    if (!st) return null;
    const bm = st.byMarket && st.byMarket[MARKET];
    if (bm && typeof bm.ts === "number") {
      const targets = Array.isArray(bm.targets)
        ? bm.targets
        : (st.market === MARKET && Array.isArray(st.targets) ? st.targets : undefined);
      return targets ? Object.assign({}, bm, { targets }) : bm;
    }
    if (st.byMarket) return null; // 마켓별 파일인데 내 슬롯이 없음
    return st.market && st.market !== MARKET ? null : st;
  }

  /* remote-eval */
  function evalRemoteState(st, ctx) {
    if (!st || typeof st.ts !== "number" || st.ts <= ctx.remoteTs) return "skip";
    ctx.remoteTs = st.ts;
    if (!ctx.primed) {
      ctx.primed = true;
      // 첫 읽기가 낡은 상태(>90s)이면 armed 여부와 무관하게 기준점만 잡고 기존 동작을 유지
      if (ctx.now - st.ts > 90000) return "stale";
      if (!st.arm && ctx.armed && ctx.armedFromPanel && st.ts < ctx.bootTs) return "stale";
    }
    if (st.arm && !ctx.armed) return "arm";
    if (!st.arm && ctx.armed) return "disarm";
    return "noop";
  }

  function startRemoteWatch() {
    const rctx = { remoteTs, primed: false, armed: false, armedFromPanel: STATE.armedFromPanel, bootTs: BOOT_TS, now: 0 };
    setInterval(async () => {
      if (remoteBusy) return;
      remoteBusy = true;
      try {
        const st = myState(await readState());
        rctx.remoteTs = remoteTs;
        rctx.armed = STATE.armed;
        rctx.armedFromPanel = STATE.armedFromPanel;
        rctx.now = Date.now();
        const act = evalRemoteState(st, rctx);
        remoteTs = rctx.remoteTs;
        if (act === "stale") {
          log("기존 원격 상태는 낡음 → 기준점만 유지");
          return;
        }
        if (act === "arm") {
          if (Array.isArray(st.targets) && st.targets.length) {
            CFG.targets = st.targets.map(parseTargetLine).filter(Boolean);
            saveCfg();
            const ta = document.getElementById("cop-targets");
            if (ta) ta.value = CFG.targets.map(lineOfTarget).join("\n");
            log("휴대폰 타깃 " + CFG.targets.length + "개 적용", "q");
          }
          log("휴대폰 트리거 수신 → ARM", "q");
          arm();
        } else if (act === "disarm") {
          log("휴대폰 정지 수신 → DISARM", "q");
          disarm();
        }
      } catch (e) {} finally {
        remoteBusy = false;
      }
    }, 6000);
  }

  /* ---------------- 패널 ---------------- */

  function isRawJsonPage() {
    if (document.contentType && document.contentType.toLowerCase().includes("json")) return true;
    if (/\.json$/i.test(location.pathname) || location.pathname === "/cart.js") return true;
    return false;
  }

  /* preflight-check */
  function checkProfileReadiness(prof, market) {
    const p = prof || {};
    const req = [
      ["email", "이메일"],
      ["firstName", "이름"],
      ["lastName", "성"],
      ["postalCode", "우편번호"],
      ["address1", "주소"],
      ["city", "도시"],
      ["zone", "주/도"],
      ["phone", "전화"],
    ];
    const missing = req.filter(([k]) => !String(p[k] || "").trim()).map(([, lbl]) => lbl);
    const warnings = [];
    if (p.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(p.email).trim())) warnings.push("이메일 형식");
    if (market === "US") {
      if (p.zone && !/^[A-Za-z]{2}$/.test(String(p.zone).trim())) warnings.push("US 주코드 2자리");
      if (p.postalCode && !/^\d{5}(-\d{4})?$/.test(String(p.postalCode).trim())) warnings.push("US 우편번호 5자리");
    }
    return { ok: missing.length === 0 && warnings.length === 0, missing, warnings };
  }

  function setHudPill(id, text, state) {
    const p = document.getElementById(id);
    if (!p) return;
    p.textContent = text;
    p.className = "rd-pill" + (state ? " " + state : "");
  }

  function refreshProfilePill() {
    const res = checkProfileReadiness(CFG.profile, MARKET);
    if (res.ok) setHudPill("cop-rd-prof", "Profile · OK", "ok");
    else if (res.missing.length) setHudPill("cop-rd-prof", `Profile · ${res.missing.length}누락`, "err");
    else setHudPill("cop-rd-prof", `Profile · 주의`, "warn");
    return res;
  }

  async function runPreflight() {
    if (STATE.preflightBusy) return;
    STATE.preflightBusy = true;
    const btn = document.getElementById("cop-preflight");
    if (btn) { btn.disabled = true; btn.textContent = "점검 중…"; }
    setHudPill("cop-rd-geo", "IP/Geo · …", "");
    setHudPill("cop-rd-cat", "Catalog · …", "");
    log("=== 사전점검 시작 (읽기 전용) ===", "q");
    try {
      // 1. /meta.json check (마켓 일치 + RTT)
      let geoMsg = "";
      try {
        const t0 = performance.now();
        const r = await fetch("/meta.json?t=" + Date.now(), { cache: "no-store" });
        const rttGeo = Math.round(performance.now() - t0);
        if (!r.ok) {
          setHudPill("cop-rd-geo", `IP/Geo · HTTP${r.status}`, "err");
          geoMsg = `HTTP ${r.status} (${rttGeo}ms)`;
        } else {
          const meta = await r.json().catch(() => null);
          const ships = Array.isArray(meta?.ships_to_countries) ? meta.ships_to_countries : [];
          if (ships.includes(MARKET)) {
            setHudPill("cop-rd-geo", `IP/Geo · ${MARKET} ${rttGeo}ms`, "ok");
            geoMsg = `${MARKET} 정상 (${rttGeo}ms)`;
          } else {
            setHudPill("cop-rd-geo", "IP/Geo · 우회실패", "err");
            geoMsg = `FAIL — ${MARKET} 미포함 (${ships.slice(0, 3).join(",") || "none"}, ${rttGeo}ms) PAC/프록시 확인!`;
          }
        }
      } catch (e) {
        setHudPill("cop-rd-geo", "IP/Geo · 오류", "err");
        geoMsg = "오류: " + e.message;
      }
      log(`점검 [IP/Geo]: ${geoMsg}`, geoMsg.includes("정상") ? "ok" : "err");

      // 2. /pages/shop readCatalog() check
      let catMsg = "";
      const t1 = performance.now();
      const cat = await readCatalog();
      const rttCat = Math.round(performance.now() - t1);
      if (cat.queued) {
        setHudPill("cop-rd-cat", `Catalog · 큐`, "warn");
        catMsg = `큐 감지 (${cat.status || "html"}, ${rttCat}ms)`;
        log(`점검 [Catalog]: ${catMsg}`, "warn");
      } else if (cat.hasCatalog) {
        setHudPill("cop-rd-cat", `Catalog · ${cat.products.length}개`, "ok");
        catMsg = `${cat.products.length}개 상품 (${rttCat}ms)`;
        log(`점검 [Catalog]: ${catMsg}`, "ok");
      } else if (cat.handles && cat.handles.length) {
        setHudPill("cop-rd-cat", `Catalog · 핸들${cat.handles.length}`, "warn");
        catMsg = `products-json 없음, 핸들 ${cat.handles.length}개 (${rttCat}ms)`;
        log(`점검 [Catalog]: ${catMsg}`, "warn");
      } else {
        setHudPill("cop-rd-cat", "Catalog · 실패", "err");
        catMsg = cat.error ? cat.error : `응답 실패 (${cat.status || "-"}, ${rttCat}ms)`;
        log(`점검 [Catalog]: ${catMsg}`, "err");
      }

      // 3. /cart.js check
      try {
        const t2 = performance.now();
        const cr = await fetch("/cart.js?t=" + Date.now(), { cache: "no-store" });
        const rttCart = Math.round(performance.now() - t2);
        if (cr.ok) {
          const cj = await cr.json().catch(() => ({}));
          const cnt = typeof cj.item_count === "number" ? cj.item_count : "?";
          log(`점검 [Cart]: 200 OK (담긴 수량 ${cnt}개, ${rttCart}ms)`, "ok");
        } else {
          log(`점검 [Cart]: HTTP ${cr.status} (${rttCart}ms)`, "warn");
        }
      } catch (e) {
        log(`점검 [Cart]: 오류 (${e.message})`, "err");
      }

      // 4. Profile/Shipping check
      const prof = refreshProfilePill();
      if (prof.ok) {
        log(`점검 [Profile]: ${MARKET} 필수 필드 8종 OK (타깃 ${CFG.targets.length}개)`, "ok");
      } else {
        const parts = [];
        if (prof.missing.length) parts.push("누락: " + prof.missing.join(", "));
        if (prof.warnings.length) parts.push("형식: " + prof.warnings.join(", "));
        log(`점검 [Profile]: ${parts.join(" / ")}`, prof.missing.length ? "err" : "warn");
      }
    } finally {
      STATE.preflightBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = "사전점검"; }
    }
  }

  function formatDropCountdown(targetMs) {
    if (!targetMs) return "T---:--:--";
    const diff = targetMs - Date.now();
    if (diff <= 0) return "T-00:00:00";
    const sec = Math.floor(diff / 1000);
    const hh = String(Math.floor(sec / 3600)).padStart(2, "0");
    const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    return `T-${hh}:${mm}:${ss}`;
  }

  function renderPanel() {
    if (isRawJsonPage() || document.getElementById("cop-panel") || !document.head || !document.body) return;
    const css = document.createElement("style");
    css.textContent = `
      #cop-panel{position:fixed;right:14px;bottom:14px;z-index:2147483647;width:302px;
        font:11.5px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
        background:#0b0c0f;color:#e6e8ee;border:1px solid #242731;border-radius:10px;
        box-shadow:0 12px 34px rgba(0,0,0,.65);overflow:hidden}
      #cop-panel .hd{display:flex;align-items:center;gap:6px;padding:7px 9px;background:#12141a;
        border-bottom:1px solid #1f222b;cursor:move;user-select:none}
      #cop-panel .dot{width:7px;height:7px;border-radius:50%;background:#525866;flex:none}
      #cop-panel .dot.on{background:#22c55e;box-shadow:0 0 8px #22c55e}
      #cop-panel .hd b{font-size:11px;letter-spacing:.08em;color:#f3f4f6}
      #cop-panel #cop-market{font-size:10px;font-weight:700;padding:1px 5px;border-radius:4px;background:#1d4ed8;color:#fff}
      #cop-panel #cop-cd{margin-left:auto;font:10.5px/1.2 ui-monospace,Menlo,monospace;color:#9ca3af;
        background:#090a0d;border:1px solid #20232c;border-radius:4px;padding:2px 5px}
      #cop-panel #cop-cd.soon{color:#fbbf24;border-color:#574011}
      #cop-panel #cop-cd.hot{color:#f87171;border-color:#611c1c}
      #cop-panel .st{font-size:9.5px;font-weight:700;letter-spacing:.04em;color:#7f8796}
      #cop-panel .st.on{color:#4ade80}
      #cop-panel #cop-min{padding:1px 6px;font-size:11px;line-height:1.3;min-width:22px}
      #cop-panel .bd{padding:8px 9px;max-height:72vh;overflow:auto}
      #cop-panel .rd-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-bottom:7px}
      #cop-panel .rd-pill{font-size:10px;text-align:center;padding:3px 4px;border-radius:5px;
        background:#13161d;border:1px solid #252a36;color:#9aa1b0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #cop-panel .rd-pill.ok{color:#4ade80;border-color:#1c472d;background:#0c1c13}
      #cop-panel .rd-pill.warn{color:#fbbf24;border-color:#523b12;background:#1d1609}
      #cop-panel .rd-pill.err{color:#f87171;border-color:#5b1f1f;background:#210c0c}
      #cop-panel .row{display:flex;gap:5px;margin-top:5px}
      #cop-panel .row button{flex:1}
      #cop-panel button{background:#181b22;color:#dce0e8;border:1px solid #2c313d;border-radius:6px;
        padding:5px 7px;font-size:11px;font-weight:600;cursor:pointer;transition:border-color .15s}
      #cop-panel button:hover{border-color:#4b5563}
      #cop-panel button:disabled{opacity:.5;cursor:wait}
      #cop-panel button.arm{background:#166534;border-color:#22c55e;color:#fff}
      #cop-panel button.on{background:#0f5132;border-color:#198754;color:#d1fae5}
      #cop-panel button.warn{background:#991b1b;border-color:#ef4444;color:#fff}
      #cop-panel #cop-edit-wrap{display:none;margin-top:7px;padding-top:7px;border-top:1px solid #1f222b}
      #cop-panel label{display:block;margin:5px 0 2px;color:#8c93a3;font-size:10.5px}
      #cop-panel input[type=text],#cop-panel input[type=password],#cop-panel textarea{
        width:100%;box-sizing:border-box;background:#060709;color:#eee;border:1px solid #262a35;
        border-radius:5px;padding:4px 6px;font:11px/1.35 ui-monospace,Menlo,monospace}
      #cop-panel .g2{display:grid;grid-template-columns:1fr 1fr;gap:4px}
      #cop-log{height:105px;overflow:auto;background:#060709;border:1px solid #1d2028;border-radius:6px;
        padding:5px 6px;margin-top:7px;font:10px/1.45 ui-monospace,Menlo,monospace;color:#8fd}
      #cop-log .err{color:#f87171}#cop-log .warn{color:#fbbf24}#cop-log .q{color:#7dd3fc}#cop-log .ok{color:#4ade80}
    `;
    document.head.appendChild(css);

    const el = document.createElement("div");
    el.id = "cop-panel";
    el.innerHTML = `
      <div class="hd">
        <span id="cop-status-dot" class="dot"></span>
        <b>SUP-COP</b>
        <span id="cop-market">—</span>
        <span id="cop-cd" title="다음 드랍 카운트다운">T---:--:--</span>
        <span id="cop-status-txt" class="st">IDLE</span>
        <button id="cop-export-log" type="button" title="블랙박스 전체 로그 JSON 저장">📋</button>
        <button id="cop-min" type="button">–</button>
      </div>
      <div class="bd">
        <div class="rd-strip">
          <span id="cop-rd-geo" class="rd-pill">IP/Geo · ?</span>
          <span id="cop-rd-cat" class="rd-pill">Catalog · ?</span>
          <span id="cop-rd-prof" class="rd-pill">Profile · ?</span>
        </div>
        <div class="row" style="margin-top:0">
          <button id="cop-arm" type="button" class="arm">ARM</button>
          <button id="cop-preload-btn" type="button" title="00:57:30~00:59:10 체크포인트 선풀이 (더미 ATC → /checkpoint 감시 → 통과 즉시 자동 장바구니 비우기)">⚡ 선풀이</button>
          <button id="cop-preflight" type="button">사전점검</button>
        </div>
        <div class="row">
          <button id="cop-test" type="button">리허설</button>
          <button id="cop-auto" type="button">자동제출 OFF</button>
          <button id="cop-autoarm" type="button">예약 OFF</button>
          <button id="cop-edit-toggle" type="button">설정 ▾</button>
        </div>
        <div id="cop-edit-wrap">
          <label>타깃 ("키워드;핸들;사이즈")</label>
          <textarea id="cop-targets" rows="3"></textarea>
          <label>이메일</label><input id="cop-email" type="text">
          <label>성 이름</label><input id="cop-name" type="text" placeholder="Kim Taeki">
          <div class="g2">
            <div><label>우편번호</label><input id="cop-zip" type="text"></div>
            <div><label>주 코드(DE / KR-11)</label><input id="cop-zone" type="text"></div>
          </div>
          <label>주소</label><input id="cop-addr" type="text">
          <div class="g2">
            <div><label>도시</label><input id="cop-city" type="text"></div>
            <div><label>전화</label><input id="cop-phone" type="text"></div>
          </div>
          <label>카드번호</label><input id="cop-card" type="text">
          <div class="g2">
            <div><label>MM/YY</label><input id="cop-exp" type="text"></div>
            <div><label>CVV</label><input id="cop-cvv" type="text"></div>
          </div>
          <label>카드명의</label><input id="cop-cname" type="text">
          <div id="cop-kr-only">
            <label>생년월일 / PIN2 / 통관부호 (KR)</label>
            <input id="cop-dob" type="text" placeholder="YYYY-MM-DD">
            <div class="g2" style="margin-top:3px">
              <input id="cop-pin" type="text">
              <input id="cop-pcc" type="text">
            </div>
          </div>
          <div class="row">
            <button id="cop-save" type="button" class="on">설정 저장</button>
          </div>
        </div>
        <div id="cop-log"></div>
      </div>`;
    document.body.appendChild(el);
    el.querySelectorAll("input").forEach((i) => { if (!i.placeholder) i.placeholder = "미정"; });
    { const tgEl = el.querySelector("#cop-targets"); if (tgEl) tgEl.placeholder = "미정"; }

    const badge = el.querySelector("#cop-market");
    badge.textContent = MARKET;
    badge.style.background = MARKET === "US" ? "#1d4ed8" : "#0a7c3f";
    if (MARKET === "US") {
      const krOnly = el.querySelector("#cop-kr-only");
      if (krOnly) krOnly.style.display = "none";
    }
    const tg = CFG.targets.map(lineOfTarget).join("\n");
    el.querySelector("#cop-targets").value = tg;
    el.querySelector("#cop-email").value = CFG.profile.email;
    el.querySelector("#cop-name").value = [CFG.profile.lastName, CFG.profile.firstName].filter(Boolean).join(" ");
    el.querySelector("#cop-zip").value = CFG.profile.postalCode;
    el.querySelector("#cop-addr").value = CFG.profile.address1;
    el.querySelector("#cop-city").value = CFG.profile.city;
    el.querySelector("#cop-zone").value = CFG.profile.zone;
    el.querySelector("#cop-phone").value = CFG.profile.phone;
    el.querySelector("#cop-card").value = CFG.payment.number;
    el.querySelector("#cop-exp").value = CFG.payment.exp;
    el.querySelector("#cop-cvv").value = CFG.payment.cvv;
    el.querySelector("#cop-cname").value = CFG.payment.nameOnCard;
    el.querySelector("#cop-dob").value = CFG.payment.dob;
    el.querySelector("#cop-pin").value = CFG.payment.pin2;
    el.querySelector("#cop-pcc").value = CFG.payment.customsCode;

    const autoBtn = el.querySelector("#cop-auto");
    autoBtn.textContent = "자동제출 " + (CFG.autoSubmit ? "ON" : "OFF");
    autoBtn.classList.toggle("on", CFG.autoSubmit);
    const armBtn2 = el.querySelector("#cop-autoarm");
    armBtn2.textContent = "예약 " + (CFG.autoArm ? "ON" : "OFF");
    armBtn2.classList.toggle("on", CFG.autoArm);

    refreshProfilePill();

    // 드랍 카운트다운 라이브 업데이트
    if (STATE.cdTimer) clearInterval(STATE.cdTimer);
    let dropAt = nextDropUtc();
    const updateCd = () => {
      const cdEl = document.getElementById("cop-cd");
      if (!cdEl) return;
      if (dropAt && Date.now() > dropAt + 3600e3) dropAt = nextDropUtc();
      const diff = dropAt ? dropAt - Date.now() : 0;
      cdEl.textContent = formatDropCountdown(dropAt);
      cdEl.className = diff > 0 && diff < 900e3 ? "hot" : (diff > 0 && diff < 3600e3 ? "soon" : "");
    };
    updateCd();
    STATE.cdTimer = setInterval(updateCd, 1000);

    // 헤더 드래그 이동
    const hd = el.querySelector(".hd");
    if (hd) {
      hd.addEventListener("mousedown", (ev) => {
        if (ev.target && ev.target.closest("button")) return;
        const rect = el.getBoundingClientRect();
        const ox = ev.clientX - rect.left;
        const oy = ev.clientY - rect.top;
        el.style.right = "auto";
        el.style.bottom = "auto";
        el.style.left = rect.left + "px";
        el.style.top = rect.top + "px";
        const onMove = (m) => {
          el.style.left = Math.max(4, Math.min(window.innerWidth - el.offsetWidth - 4, m.clientX - ox)) + "px";
          el.style.top = Math.max(4, Math.min(window.innerHeight - 36, m.clientY - oy)) + "px";
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    }

    el.querySelector("#cop-save").onclick = () => {
      CFG.targets = el.querySelector("#cop-targets").value.split("\n").map(parseTargetLine).filter(Boolean);
      const nm = el.querySelector("#cop-name").value.trim().split(/\s+/);
      CFG.profile = {
        email: el.querySelector("#cop-email").value.trim(),
        firstName: (nm.slice(1).join(" ") || "").trim(),
        lastName: (nm[0] || "").trim(),
        postalCode: el.querySelector("#cop-zip").value.trim(),
        address1: el.querySelector("#cop-addr").value.trim(),
        city: el.querySelector("#cop-city").value.trim(),
        zone: el.querySelector("#cop-zone").value.trim() || (MARKET === "KR" ? "KR-11" : ""),
        address2: (CFG.profile && CFG.profile.address2) || "",
        phone: el.querySelector("#cop-phone").value.trim(),
      };
      CFG.payment = {
        number: el.querySelector("#cop-card").value.replace(/\s/g, ""),
        exp: el.querySelector("#cop-exp").value.trim(),
        cvv: el.querySelector("#cop-cvv").value.trim(),
        nameOnCard: el.querySelector("#cop-cname").value.trim(),
        dob: el.querySelector("#cop-dob").value.trim(),
        pin2: el.querySelector("#cop-pin").value.trim(),
        customsCode: el.querySelector("#cop-pcc").value.trim(),
      };
      saveCfg();
      refreshProfilePill();
      log("설정 저장됨", "ok");
    };
    el.querySelector("#cop-arm").onclick = () => (STATE.armed ? disarm() : arm());
    syncArmBtn();
    el.querySelector("#cop-preload-btn").onclick = () => toggleSafePreload();
    syncPreloadBtn();
    el.querySelector("#cop-preflight").onclick = () => runPreflight();
    el.querySelector("#cop-auto").onclick = () => {
      CFG.autoSubmit = !CFG.autoSubmit; saveCfg();
      autoBtn.textContent = "자동제출 " + (CFG.autoSubmit ? "ON" : "OFF");
      autoBtn.classList.toggle("on", CFG.autoSubmit);
    };
    el.querySelector("#cop-autoarm").onclick = () => {
      CFG.autoArm = !CFG.autoArm; saveCfg();
      armBtn2.textContent = "예약 " + (CFG.autoArm ? "ON" : "OFF");
      armBtn2.classList.toggle("on", CFG.autoArm);
      if (CFG.autoArm) autoArmLoop();
    };
    el.querySelector("#cop-test").onclick = () => rehearsal();
    el.querySelector("#cop-edit-toggle").onclick = () => {
      const wrap = el.querySelector("#cop-edit-wrap");
      const open = wrap.style.display === "block";
      wrap.style.display = open ? "none" : "block";
      el.querySelector("#cop-edit-toggle").textContent = open ? "설정 ▾" : "설정 ▴";
    };
    el.querySelector("#cop-export-log").onclick = () => exportFlightLog();
    el.querySelector("#cop-min").onclick = () => {
      const bd = el.querySelector(".bd");
      const hide = bd.style.display !== "none";
      bd.style.display = hide ? "none" : "block";
      el.querySelector("#cop-min").textContent = hide ? "+" : "–";
    };

    const logBox = document.getElementById("cop-log");
    STATE.logLines.forEach((line) => {
      const d = document.createElement("div");
      d.textContent = line;
      logBox.appendChild(d);
    });
    logBox.scrollTop = logBox.scrollHeight;
  }

  // 리허설: 지금 재고 있는 아무 상품으로 감지→담기→체크아웃 전 구간 확인
  async function rehearsal() {
    log("=== 리허설 시작 ===");
    const r = await readCatalog();
    if (r.hasCatalog) {
      for (const p of r.products) {
        const pick = (p.variants || []).find((v) => v.available);
        if (!pick) continue;
        log(`리허설 대상: ${p.title} (${p.color || "-"}) / ${pick.title}`);
        const res = await addToCart(pick.id, 1, true);
        if (res === "ok") { await sleep(300); location.assign("/checkout"); }
        return;
      }
      log("재고 있는 상품을 못 찾음", "err");
      return;
    }
    if (!r.handles.length) { log("상품 목록 실패", "err"); return; }
    for (const h of r.handles.slice(0, 30)) {
      const res = await fetch(`/products/${h}`);
      if (!res.ok) continue;
      const html = await res.text();
      const title = (html.match(/<title>([^<]*?) - Shop/i) || [])[1] || "";
      const variants = parseVariants(html);
      const pick = variants.find((v) => v.available);
      if (!pick) { log(`건너뜀 ${title || h} (품절)`, "warn"); continue; }
      log(`리허설 대상: ${title} / ${pick.title}`);
      const ok = await addToCart(pick.id, 1, true);
      if (ok === "ok") { await sleep(300); location.assign("/checkout"); }
      return;
    }
    log("재고 있는 상품을 못 찾음", "err");
  }

  /* safe-preload */
  const PRELOAD_WIN_NAME = "cop-preload-win";
  const PRELOAD_KEY = "cop.preloadMode";
  const PRELOAD_SAW_KEY = "cop.preloadSawCp";

  function isPreloadTab(loc, winName, sess) {
    try {
      const l = loc || (typeof location !== "undefined" ? location : null);
      const wn = winName != null ? winName : (typeof window !== "undefined" ? window.name : "");
      const ss = sess || (typeof sessionStorage !== "undefined" ? sessionStorage : null);
      if (l && l.hash && String(l.hash).includes("cop-preload=1")) return true;
      if (wn === PRELOAD_WIN_NAME) return true;
      if (ss && ss.getItem(PRELOAD_KEY) === "1") return true;
    } catch (e) {}
    return false;
  }

  function pickDummyVariant(products, targets) {
    const tgs = Array.isArray(targets) ? targets : [];
    const cands = [];
    for (const p of products || []) {
      if (!p || !Array.isArray(p.variants)) continue;
      if (tgs.some((tg) => productMatchesTarget(p, tg))) continue;
      const v = p.variants.find((x) => x && x.available && x.id);
      if (!v) continue;
      const rawP = typeof p.price === "number" && p.price > 0 ? p.price : 999999;
      cands.push({ title: p.title || p.handle || "dummy", color: p.color || "", vid: String(v.id), sizeTitle: v.title || "", price: rawP });
    }
    cands.sort((a, b) => a.price - b.price);
    return cands[0] || null;
  }

  function classifyPreloadProbe(finalUrl, status, html) {
    const u = String(finalUrl || "");
    const head = String(html || "").slice(0, 12000);
    if (/\/(checkpoint|challenge)(\/|$|\?)/i.test(u) ||
        /hcaptcha\.com|shopify-challenge|form[^>]+action="[^"]*\/checkpoint/i.test(head)) {
      return "checkpoint";
    }
    if (/\/throttle\//i.test(u)) return "queue";
    // Shopify Checkout One 은 fetch('/checkout') 가 /checkouts/cn/... 로 302 된 뒤 Sec-Fetch-Mode:cors 에 403 을 반환함
    // URL 자체가 /checkouts/ 에 도달했다면 체크포인트/대기열 없이 바로 열린 상태임
    if (/\/checkouts\//i.test(u) && ((status >= 200 && status < 400) || status === 403)) return "checkout_open";
    if (looksQueued(status, head)) return "queue";
    return "error";
  }

  async function clearCartVerified(maxTries) {
    const n = maxTries || 3;
    let lastCount = -1;
    for (let i = 0; i < n; i++) {
      try {
        await fetchTimeout("/cart/clear.js", { method: "POST", credentials: "same-origin" }, 6000);
        const cr = await fetchTimeout("/cart.js?t=" + Date.now(), { cache: "no-store", credentials: "same-origin" }, 5000);
        if (cr.ok) {
          const cj = await cr.json().catch(() => ({}));
          lastCount = typeof cj.item_count === "number" ? cj.item_count : -1;
          if (lastCount === 0) return { ok: true, count: 0 };
        }
      } catch (e) {}
      await sleep(300);
    }
    return { ok: false, count: lastCount };
  }

  function syncPreloadBtn() {
    const b = document.getElementById("cop-preload-btn");
    if (!b) return;
    if (STATE.preloadActive) {
      b.textContent = "선풀이 중지";
      b.className = "on";
    } else if (STATE.preloadPassed) {
      b.textContent = "선풀이 ✓";
      b.className = "on";
    } else {
      b.textContent = "⚡ 선풀이";
      b.className = "";
    }
  }

  function setPreloadPopupStatus(pop, title, detail, color) {
    try {
      if (!pop || pop.closed) return;
      const d = pop.document;
      if (!d || !d.body) return;
      let box = d.getElementById("cop-pl-box");
      if (!box) {
        d.title = "SUP-COP 체크포인트 선풀이 대기";
        d.body.style.cssText = "margin:0;background:#0b0c0f;color:#e6e8ee;font:14px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;box-sizing:border-box";
        box = d.createElement("div");
        box.id = "cop-pl-box";
        box.style.cssText = "max-width:560px;width:100%;background:#14171f;border:1px solid #2b3040;border-radius:12px;padding:22px 24px";
        const h = d.createElement("div"); h.id = "cop-pl-h"; h.style.cssText = "font-size:16px;font-weight:700;margin-bottom:8px";
        const p = d.createElement("div"); p.id = "cop-pl-p"; p.style.cssText = "color:#9aa3b2;font-size:13px";
        box.append(h, p);
        d.body.textContent = "";
        d.body.appendChild(box);
      }
      const hEl = d.getElementById("cop-pl-h");
      const pEl = d.getElementById("cop-pl-p");
      if (hEl) { hEl.textContent = title; hEl.style.color = color || "#f59e0b"; }
      if (pEl) pEl.textContent = detail;
    } catch (e) {}
  }

  async function stopSafePreload(reason, keepDirty) {
    STATE.preloadActive = false;
    STATE.preloadGen += 1;
    syncPreloadBtn();
    if (reason) log(reason, "q");
    if (!keepDirty && STATE.preloadDirty) {
      const c = await clearCartVerified(2);
      STATE.preloadDirty = !c.ok;
      log(c.ok ? "선풀이 종료 — 더미 장바구니 비우기 확인 (0개)" : `선풀이 종료 — 장바구니 비우기 재확인 필요 (${c.count})`, c.ok ? "ok" : "err");
    }
    try {
      if (STATE.preloadPop && !STATE.preloadPop.closed && STATE.preloadPop.location.href === "about:blank") {
        setPreloadPopupStatus(STATE.preloadPop, "선풀이 감시 종료", reason || "중지됨 — 이 창을 닫으셔도 됩니다.", "#94a3b8");
      }
    } catch (e) {}
  }

  async function toggleSafePreload() {
    if (STATE.preloadActive) {
      await stopSafePreload("선풀이 수동 중지");
      return;
    }
    const dropAt = typeof nextDropUtc === "function" ? nextDropUtc() : 0;
    const remInit = dropAt - Date.now();
    if (dropAt > 0 && remInit > 0 && remInit <= 25000) {
      log("드랍 25초 이내 — 장바구니 보호를 위해 선풀이를 시작하지 않음", "warn");
      return;
    }
    const pop = window.open("", PRELOAD_WIN_NAME, "popup,width=980,height=820,left=120,top=60");
    if (!pop) {
      log("선풀이 팝업이 차단되었습니다 — 팝업 허용 후 다시 클릭하세요", "err");
      return;
    }
    STATE.preloadPop = pop;
    STATE.preloadActive = true;
    STATE.preloadPassed = false;
    const gen = ++STATE.preloadGen;
    syncPreloadBtn();
    setPreloadPopupStatus(pop, "⚡ 체크포인트 선풀이 준비 중…", "재고 있는 저가 더미 상품을 찾고 있습니다. 절대로 자동결제하지 않습니다.", "#60a5fa");
    log("=== Safe Preload 시작 (체크포인트 감시 · 7초 간격 최대 25회 · T-25초 자동종료) ===", "q");

    const cat = await readCatalog();
    if (!STATE.preloadActive || gen !== STATE.preloadGen) return;
    const dummy = cat.hasCatalog ? pickDummyVariant(cat.products, CFG.targets) : null;
    if (!dummy) {
      await stopSafePreload("선풀이 실패: 타깃 외 재고 있는 더미 상품을 못 찾음");
      return;
    }
    log(`선풀이 더미 선택: ${dummy.title} (${dummy.sizeTitle || dummy.vid})`, "q");

    const maxProbes = 25;
    for (let n = 1; n <= maxProbes; n++) {
      if (!STATE.preloadActive || gen !== STATE.preloadGen) return;
      if (pop.closed) {
        await stopSafePreload("선풀이 팝업이 닫혀 감시 종료");
        return;
      }
      const rem = dropAt > 0 ? dropAt - Date.now() : 999999;
      if (dropAt > 0 && rem > 0 && rem <= 25000) {
        await stopSafePreload("드랍 T-25초 도달 — 선풀이 자동 종료 (장바구니 0 보장)");
        return;
      }

      setPreloadPopupStatus(pop, `🔍 체크포인트 확인 중… (#${n}/${maxProbes})`, "더미 1개 임시 담기 → /checkout 프로브 → 미오픈 시 즉시 장바구니 비움", "#f59e0b");
      let addOk = false;
      try {
        const ar = await fetchTimeout("/cart/add.js", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items: [{ id: Number(dummy.vid), quantity: 1 }] }),
        }, 7000);
        addOk = ar.ok;
      } catch (e) {}
      if (!addOk) {
        log(`선풀이 #${n} 더미 담기 실패 — 7초 후 재시도`, "warn");
      } else {
        STATE.preloadDirty = true;
        let kind = "error";
        let finalUrl = "";
        let probeStatus = 0;
        const pT0 = Date.now();
        try {
          const pr = await fetchTimeout("/checkout", { cache: "no-store", credentials: "same-origin" }, 8000);
          probeStatus = pr.status || 0;
          finalUrl = pr.url || "";
          const ptxt = await pr.text().catch(() => "");
          kind = classifyPreloadProbe(finalUrl, probeStatus, ptxt);
        } catch (e) {}
        recordFlight("preload_probe", { n, kind, status: probeStatus, ms: Date.now() - pT0, url: finalUrl.slice(0, 100) });

        if (!STATE.preloadActive || gen !== STATE.preloadGen) {
          await clearCartVerified(2);
          STATE.preloadDirty = false;
          return;
        }
        if (kind === "checkpoint" || kind === "queue") {
          const navUrl = location.origin + "/checkout#cop-preload=1";
          log(`⚡ #${n} ${kind === "checkpoint" ? "체크포인트" : "대기열"} 열림! 팝업에서 통과 시 자동 장바구니 비움`, "ok");
          beep(3);
          STATE.preloadActive = false;
          syncPreloadBtn();
          try { pop.location.href = navUrl; pop.focus(); } catch (e) {}
          return;
        }
        // 체크포인트 아직 미오픈 또는 오류 -> 즉시 장바구니 비우고 0개 보장
        const clr = await clearCartVerified(2);
        STATE.preloadDirty = !clr.ok;
        const msg = kind === "checkout_open"
          ? `#${n}/${maxProbes} 아직 체크포인트 미오픈 (장바구니 ${clr.ok ? "0 확인" : "주의"}) — 7초 후 재확인`
          : `#${n}/${maxProbes} 체크아웃 프로브 오류 (장바구니 ${clr.ok ? "0 확인" : "주의"}) — 7초 후 재확인`;
        log("선풀이 " + msg, kind === "checkout_open" ? "q" : "warn");
        setPreloadPopupStatus(pop, `⏳ 체크포인트 대기 중 (#${n}/${maxProbes})`, msg + " · 열리면 이 창에 바로 hCaptcha가 뜹니다.", "#94a3b8");
      }

      // 7초 대기 (500ms 단위로 중지/팝업닫힘/T-25초 체크)
      for (let t = 0; t < 14; t++) {
        await sleep(500);
        if (!STATE.preloadActive || gen !== STATE.preloadGen) return;
        if (pop.closed) { await stopSafePreload("선풀이 팝업이 닫혀 감시 종료"); return; }
        if (dropAt > 0) {
          const r2 = dropAt - Date.now();
          if (r2 > 0 && r2 <= 25000) { await stopSafePreload("드랍 T-25초 도달 — 선풀이 자동 종료"); return; }
        }
      }
    }
    await stopSafePreload("선풀이 최대 확인 횟수(25회) 완료 — 장바구니 0 확인됨");
  }

  function renderPreloadBanner(bg, text, showClearBtn) {
    let bar = document.getElementById("cop-preload-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "cop-preload-bar";
      bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px 16px;font:700 13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;color:#fff;text-align:center;box-shadow:0 4px 18px rgba(0,0,0,.45)";
      document.body.appendChild(bar);
    }
    bar.style.background = bg;
    bar.textContent = text;
    if (showClearBtn) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "지금 장바구니 비우기";
      btn.style.cssText = "margin-left:12px;padding:4px 10px;border:0;border-radius:6px;background:#fff;color:#111;font-weight:700;cursor:pointer";
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "비우는 중…";
        const r = await clearCartVerified(3);
        if (r.ok) renderPreloadBanner("#059669", "✅ 더미 장바구니 비우기 완료 (item_count=0)! 이 창을 닫고 ARM 탭 대기하세요", false);
        else { btn.disabled = false; btn.textContent = "재시도 (" + r.count + "개)"; }
      };
      bar.appendChild(btn);
    }
  }

  async function bootPreloadTab() {
    if (isRawJsonPage()) return;
    const p = location.pathname;
    if (/^\/(checkpoint|challenge)(\/|$)/.test(p) || hasCaptcha()) {
      try { sessionStorage.setItem(PRELOAD_SAW_KEY, "1"); } catch (e) {}
      renderPreloadBanner("#d97706", "⚡ 선풀이 체크포인트 열림! 지금 hCaptcha 통과하면 자동으로 더미 장바구니를 비웁니다 (자동결제 안 함)", false);
      beep(3);
      try { window.focus(); } catch (e) {}
      document.title = "⚡ 선풀이 CAPTCHA!";
      if (p.startsWith("/checkouts/")) {
        const ok = await waitUntil(() => !hasCaptcha(), 180000, 300);
        if (ok && !hasCaptcha()) return bootPreloadTab();
      }
      return;
    }
    if (p.startsWith("/throttle/")) {
      try { sessionStorage.setItem(PRELOAD_SAW_KEY, "1"); } catch (e) {}
      renderPreloadBanner("#2563eb", "⏳ 선풀이 대기열 통과 중… 새로고침 금지! 통과 즉시 더미 장바구니를 자동으로 비웁니다", false);
      document.title = "⏳ 선풀이 대기열";
      return;
    }
    if (p.startsWith("/checkouts/")) {
      // Checkout One SPA 하이드레이션이 더미 카트를 복원하지 못하도록 즉시 /cart 스토어프론트로 이탈 후 비우기
      let sawCp = false;
      try { sawCp = sessionStorage.getItem(PRELOAD_SAW_KEY) === "1"; } catch (e) {}
      renderPreloadBanner("#334155", "🔄 선풀이 통과 감지 — 더미 장바구니 정리를 위해 이동 중… (결제 안 함)", false);
      location.replace("/cart?cop_preload_clear=1" + (sawCp ? "&cp=1" : "") + "#cop-preload=1");
      return;
    }
    if (p === "/cart" && location.search.includes("cop_preload_clear=1")) {
      renderPreloadBanner("#334155", "🔄 더미 장바구니 비우기 + 2차 확인 중…", false);
      let sawCp = location.search.includes("cp=1");
      try { if (sessionStorage.getItem(PRELOAD_SAW_KEY) === "1") sawCp = true; } catch (e) {}
      let clr = await clearCartVerified(3);
      if (clr.ok) {
        await sleep(800);
        clr = await clearCartVerified(2);
      }
      try {
        sessionStorage.removeItem(PRELOAD_KEY);
        sessionStorage.removeItem(PRELOAD_SAW_KEY);
        window.name = "";
      } catch (e) {}
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage({ __cop: "cop-preload-done", cleared: clr.ok, count: clr.count, sawCp }, location.origin);
        }
      } catch (e) {}
      if (clr.ok) {
        const msg = sawCp
          ? "✅ 체크포인트 선풀이 통과 + 더미 장바구니 비우기 2차 확인 완료 (item_count=0)! 이 창 닫고 ARM 탭에서 01:00 대기하세요"
          : "ℹ️ 체크포인트 없이 통과 + 더미 장바구니 비우기 완료 (item_count=0)! 이 창을 닫으세요";
        renderPreloadBanner("#059669", msg, false);
        document.title = "✅ 선풀이 완료 (장바구니 0)";
        beep(2);
      } else {
        renderPreloadBanner("#dc2626", `⚠️ 더미 장바구니 비우기 실패 (남은 수량: ${clr.count}) — 아래 버튼으로 즉시 비우세요!`, true);
        document.title = "⚠️ 장바구니 비우기 필요";
      }
      return;
    }
    renderPreloadBanner("#334155", "선풀이 팝업 대기 중…", false);
  }

  // 선풀이 팝업 완료 통지 수신 (스토어프론트 탭)
  if (typeof window !== "undefined") {
    window.addEventListener("message", (ev) => {
      if (ev.origin !== location.origin) return;
      const d = ev.data;
      if (!d || d.__cop !== "cop-preload-done") return;
      STATE.preloadActive = false;
      STATE.preloadDirty = !d.cleared;
      STATE.preloadPassed = !!(d.cleared && d.sawCp);
      syncPreloadBtn();
      if (d.cleared) {
        log(d.sawCp
          ? "✅ 체크포인트 선풀이 통과 + 더미 장바구니 0 확인! 01:00 ARM 대기"
          : "ℹ️ 선풀이 체크아웃 통과 + 더미 장바구니 0 확인", "ok");
      } else {
        log(`⚠️ 선풀이 더미 장바구니 비우기 실패 (${d.count}) — 수동 확인 필요`, "err");
      }
    });
  }

  /* ---------------- 5. 체크아웃 자동 입력 ---------------- */

  const setNative = (el, v, doBlur) => {
    if (!el) return;
    const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, "value").set;
    if (el.tagName !== "SELECT") el.focus();
    set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (doBlur !== false && el.tagName !== "SELECT") el.blur();
  };

  function waitFor(sel, ms) {
    const query = typeof sel === "function" ? sel : () => document.querySelector(sel);
    const first = query();
    if (first) return Promise.resolve(first);
    return new Promise((resolve) => {
      let done = false;
      const finish = (el) => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        resolve(el);
      };
      const obs = new MutationObserver(() => {
        const el = query();
        if (el) finish(el);
      });
      obs.observe(document.documentElement || document.body, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ["id", "name", "placeholder", "data-shipping-method"],
      });
      const timer = setTimeout(() => finish(query()), ms || 15000);
    });
  }

  async function waitUntil(fn, ms, step) {
    const t0 = Date.now();
    const iv = step || 100;
    while (Date.now() - t0 < ms) {
      const v = fn();
      if (v) return v;
      await sleep(iv);
    }
    return fn();
  }

  async function fillCardFrame(rounds) {
    const n = rounds || 1;
    await waitFor('iframe[src*="checkout.pci.shopifyinc.com"]', 4000);
    const collectJobs = () => {
      const frames = [...document.querySelectorAll('iframe[src*="checkout.pci.shopifyinc.com"]')];
      const jobs = [];
      for (const f of frames) {
        const rect = f.getBoundingClientRect ? f.getBoundingClientRect() : { width: 1, height: 1 };
        if (rect.width === 0 && rect.height === 0) continue; // 숨은 issue_number/issue_date 등 0x0 iframe 제외
        const src = f.src || "";
        let field = null, val = null;
        if (src.includes("/number-ltr")) { field = "number"; val = CFG.payment.number; }
        else if (src.includes("/expiry-ltr")) { field = "expiry"; val = CFG.payment.exp; }
        else if (src.includes("/verification_value-ltr")) { field = "verification_value"; val = CFG.payment.cvv; }
        else if (src.includes("/name-ltr")) { field = "name"; val = CFG.payment.nameOnCard; }
        if (field && val) jobs.push({ f, field, val });
      }
      return jobs;
    };
    const initial = collectJobs();
    if (!initial.length) { log("카드 iframe 없음", "warn"); return false; }

    const acked = new Set();
    const onAck = (ev) => {
      if (ev.origin !== "https://checkout.pci.shopifyinc.com") return;
      const d = ev.data;
      if (d && d.__cop === "card-filled" && d.field) acked.add(d.field);
    };
    window.addEventListener("message", onAck);
    let lastCount = initial.length;
    let allOk = false;
    try {
      for (let r = 0; r < n; r++) {
        const jobs = collectJobs();
        if (jobs.length) lastCount = jobs.length;
        for (const j of jobs) {
          if (acked.has(j.field)) continue;
          try { j.f.contentWindow.postMessage({ __cop: true, value: j.val }, "https://checkout.pci.shopifyinc.com"); } catch (e) {}
        }
        if (jobs.length && await waitUntil(() => jobs.every((j) => acked.has(j.field)), r < n - 1 ? 450 : 200, 60)) {
          allOk = true;
          break;
        }
      }
    } finally {
      window.removeEventListener("message", onAck);
    }
    log(`카드 정보 주입 (${acked.size}/${lastCount} 확인)`);
    return allOk;
  }

  /* zone-select */
  function zoneMatches(z, want) {
    if (!z || !want) return true;
    const w = String(want).trim().toLowerCase();
    if (!w) return true;
    if ((z.value || "").toLowerCase() === w) return true;
    const cur = [...(z.options || [])].find((o) => o.value === z.value);
    return !!cur && (cur.text || "").trim().toLowerCase() === w;
  }

  function selectZone(z, want) {
    if (!z || !want) return false;
    const w = String(want).trim();
    if (!w) return false;
    const opts = [...(z.options || [])];
    const hit =
      opts.find((o) => o.value === w) ||
      opts.find((o) => o.value.toUpperCase() === w.toUpperCase()) ||
      opts.find((o) => (o.text || "").trim().toLowerCase() === w.toLowerCase());
    if (opts.length && !hit) return false;
    const targetVal = hit ? hit.value : w;
    if (z.value === targetVal) return true;
    setNative(z, targetVal);
    return z.value === targetVal;
  }

  /* ship-auto */
  function shippingAutoSelected(box) {
    if (!box) return false;
    if (box.closest?.('[aria-busy="true"]') || box.querySelector('[aria-busy="true"], [role="progressbar"]')) return false;
    if (box.querySelector('[aria-checked="true"], input:checked')) return true;
    // US Supreme 처럼 단일 배송 옵션(Standard $10.00 / Free shipping over $250 Free)만 있을 땐 라디오 없이 이미 확정된 상태
    const radios = box.querySelectorAll('input[type="radio"], [role="radio"]');
    const txt = box.textContent || "";
    if (radios.length || /not available|unavailable|enter your|unable|invalid|shipping address/i.test(txt)) return false;
    if (box.querySelector('[id^="shipping_methods-"]')) return true;
    return /(?:standard|ground|economy|express|ups|fedex|dhl|usps|business days)[\s\S]{0,80}(?:\$\s*\d|₩\s*\d|free\b)|(?:\$\s*\d|₩\s*\d)[\s\S]{0,80}(?:standard|ground|economy|express|business days)|free shipping[\s\S]{0,40}free\b/i.test(txt);
  }

  /* ship-pick */
  function findShipOption(box) {
    if (!box) return null;
    const rateRe = /standard|ground|business days|economy/i;
    const radios = [...box.querySelectorAll('input[type="radio"], [role="radio"]')].filter((r) => r.offsetParent !== null);
    if (radios.length) {
      return radios.find((r) => rateRe.test(r.textContent || r.closest("label,div,li")?.textContent || "")) || radios[0];
    }
    const divs = [...box.querySelectorAll("div[class]")].filter((d) => d.offsetParent !== null && rateRe.test(d.textContent || ""));
    return divs.find((d) => !divs.some((other) => other !== d && d.contains(other))) || null;
  }

  async function pickShipping() {
    const sel = '[id^="shipping_methods"], #shipping_methods, [data-shipping-method]';
    let box = await waitFor(sel, 20000);
    if (!box) { log("배송 옵션 미표시 — 주소를 확인하세요", "warn"); return false; }
    if (shippingAutoSelected(box)) return true;
    const deadline = Date.now() + 12000;
    let clicks = 0;
    while (Date.now() < deadline && clicks < 6) {
      if (!document.contains(box)) { box = document.querySelector(sel); if (!box) { await sleep(250); continue; } }
      if (shippingAutoSelected(box)) return true;
      const row = findShipOption(box);
      if (row) {
        clicks++;
        row.click();
        if (await waitUntil(() => {
          const cur = document.contains(box) ? box : document.querySelector(sel);
          return shippingAutoSelected(cur);
        }, 900, 100)) return true;
      } else {
        await sleep(250);
      }
    }
    const cur = document.contains(box) ? box : document.querySelector(sel);
    return shippingAutoSelected(cur);
  }

  async function tickConsents() {
    const sel = 'input[type="checkbox"][id^="custom-checkbox-"], #accept-tos';
    for (let round = 0; round < 4; round++) {
      const unchecked = [...document.querySelectorAll(sel)].filter((c) => !c.checked);
      if (!unchecked.length) return;
      for (const c of unchecked) { c.click(); await sleep(30); }
      await sleep(100);
    }
  }

  async function clickPaypalViaFrame() {
    let clicked = false;
    const onMsg = (ev) => {
      if (ev.origin !== "https://checkout.shopify.com") return;
      const d = ev.data;
      if (d && d.__cop === "paypal-clicked") clicked = true;
    };
    window.addEventListener("message", onMsg);
    try {
      // 상단 Express(PAYPAL_EXPRESS-iframe) 가 아닌 하단 결제 버튼(PAY_WITH_PAYPAL-iframe)만 정확히 클릭
      const sel = 'iframe#PAY_WITH_PAYPAL-iframe, iframe[name="PAY_WITH_PAYPAL-iframe"], iframe[src*="wallet=PAY_WITH_PAYPAL"]';
      await waitFor(sel, 5000);
      for (let i = 0; i < 50 && !clicked; i++) {
        const frames = [...document.querySelectorAll(sel)];
        for (const f of frames) {
          try { f.contentWindow.postMessage({ __cop: "paypal", wallet: "PAY_WITH_PAYPAL" }, "https://checkout.shopify.com"); } catch (e) {}
        }
        if (frames.length && i === 0) log("PayPal 결제 버튼 클릭 요청", "q");
        await sleep(100);
      }
    } finally {
      window.removeEventListener("message", onMsg);
    }
    return clicked;
  }

  function findKakaoRadio() {
    return [...document.querySelectorAll('input[name="alternative-payment-method"]')].find((r) => {
      let b = r;
      for (let i = 0; i < 7 && b; i++) {
        b = b.parentElement;
        if (b && b.innerText && b.innerText.trim().toLowerCase() === "kakao") return true;
      }
      return false;
    });
  }

  function wantsUsCard() {
    return MARKET === "US" && CFG.payment?.usMethod === "card" && !!String(CFG.payment?.number || "").replace(/\s/g, "");
  }

  async function selectPayment() {
    if (MARKET === "US") {
      if (wantsUsCard()) {
        const cc = await waitFor('[id="payment-tiles-creditCards"]', 8000);
        if (cc) {
          if (!cc.checked) { cc.click(); await sleep(120); }
          log("결제수단: card (US 직결)", "q");
        } else {
          log("US 카드 타일 못 찾음", "err");
        }
        return;
      }
      const pp = await waitFor('[id="payment-tiles-PAYPAL_EXPRESS"]', 8000);
      if (pp) {
        if (!pp.checked) { pp.click(); await sleep(150); }
        log("결제수단: paypal", "q");
      } else {
        log("PayPal 타일 못 찾음", "err");
      }
      return;
    }
    const more = await waitFor('[id="payment-tiles-More Payment Options"]', 8000);
    if (!more) return;
    if (more.checked && findKakaoRadio()?.checked) return; // 이미 카카오페이 선택됨
    if (!more.checked) more.click();
    await waitFor('input[name="alternative-payment-method"]', 5000);
    const r = await waitUntil(findKakaoRadio, 2500, 100);
    if (r) {
      if (!r.checked) { r.click(); await sleep(150); }
      log("결제수단: kakao", "q");
    } else {
      log("카카오페이 옵션 못 찾음", "warn");
    }
  }

  /* submit-re */
  const SUBMIT_RE = /submit (?:order|payment)|process payment|pay now|complete order|결제하기|결제 ?진행|주문 ?완료|주문하기/i;
  const EXPRESS_RE = /shop ?pay|apple ?pay|google ?pay|amazon ?pay|meta ?pay/i;

  function findSubmitButtons(primaryOnly) {
    const visibleOk = (b) => {
      if (!b || b.disabled || !b.offsetParent || b.closest("#cop-panel")) return false;
      if (b.getAttribute("aria-disabled") === "true" || b.getAttribute("aria-busy") === "true") return false;
      const cs = getComputedStyle(b);
      if (cs.pointerEvents === "none" || cs.visibility === "hidden") return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const payBtn = document.getElementById("checkout-pay-button");
    if (visibleOk(payBtn)) return [payBtn];
    const all = [...document.querySelectorAll("button")]
      .filter((b) => visibleOk(b) && SUBMIT_RE.test(b.textContent) && !EXPRESS_RE.test(b.textContent));
    const isPrimary = (b) => b.id === "checkout-pay-button" || b.type === "submit";
    const list = primaryOnly ? all.filter(isPrimary) : all;
    return list.sort((a, b) => {
      const pa = (a.id === "checkout-pay-button" ? 2 : 0) + (a.type === "submit" ? 1 : 0);
      const pb = (b.id === "checkout-pay-button" ? 2 : 0) + (b.type === "submit" ? 1 : 0);
      if (pa !== pb) return pb - pa;
      return b.getBoundingClientRect().top - a.getBoundingClientRect().top;
    });
  }

  /* captcha-detect */
  function hasCaptcha(doc, path) {
    const d = doc || document;
    const p = path != null ? path : (typeof location !== "undefined" ? location.pathname : "");
    if (/^\/(checkpoint|challenge)(\/|$)/.test(p)) return true;
    const hit = d.querySelector && d.querySelector(
      'iframe[src*="hcaptcha.com"], iframe[src*="recaptcha"], iframe[title*="captcha" i], .h-captcha, #h-captcha, .g-recaptcha, .shopify-challenge__container, form[action*="/checkpoint"]'
    );
    return !!hit;
  }

  let captchaTitleIv = null;
  let captchaOrigTitle = "";
  function notifyCaptcha(active, contextLabel) {
    if (active) {
      try { window.focus(); } catch (e) {}
      if (!captchaTitleIv && typeof document !== "undefined") {
        captchaOrigTitle = document.title || "Supreme";
        let on = true;
        document.title = "🔴 CAPTCHA! 해결 필요";
        captchaTitleIv = setInterval(() => {
          on = !on;
          document.title = on ? "🔴 CAPTCHA! 해결 필요" : captchaOrigTitle;
        }, 700);
      }
    } else if (captchaTitleIv) {
      clearInterval(captchaTitleIv);
      captchaTitleIv = null;
      if (typeof document !== "undefined" && captchaOrigTitle) document.title = captchaOrigTitle;
    }
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({
          __cop: "cop-captcha",
          market: MARKET,
          path: location.pathname,
          active: !!active,
          label: contextLabel || "",
          ts: Date.now(),
        }, "https://kimtaegi85.github.io");
      }
    } catch (e) {}
  }

  async function waitCaptchaClear(contextLabel) {
    if (!hasCaptcha()) return true;
    log(`${contextLabel} CAPTCHA 감지 — 수동 해결 대기`, "err");
    notifyCaptcha(true, contextLabel);
    beep(3);
    tgSend(`[${MARKET}] ${contextLabel} CAPTCHA/Checkpoint 감지 — 수동 해결 필요`);
    await waitUntil(() => !hasCaptcha(), 300000, 300);
    notifyCaptcha(false, contextLabel);
    if (!hasCaptcha()) {
      log("CAPTCHA 해결 확인 — 진행 재개", "ok");
      await sleep(300);
      return true;
    }
    log("CAPTCHA 대기 시간 초과", "err");
    return false;
  }

  async function runCheckoutFill() {
    let chkStart = Date.now();
    log("체크아웃 자동입력 시작 (" + MARKET + ")");
    if (!hasCaptcha()) {
      notifyCaptcha(false, "복귀");
    } else {
      const ok = await waitCaptchaClear("체크아웃 진입");
      if (!ok) return;
      chkStart = Date.now();
    }
    const p = CFG.profile;
    // #shippingAddressForm 내부를 최우선 조회해 숨은 autofill_*·연락처 영역 중복 필드를 피한다
    const findShip = (name, tag) => {
      const t = tag || "";
      return document.querySelector(`#shippingAddressForm ${t}[name="${name}"]:not([id^="autofill_"]):not([type="hidden"])`)
        || document.querySelector(`${t}[name="${name}"]:not([id^="autofill_"]):not([type="hidden"])`);
    };

    // 값이 리렌더로 지워지거나 input 자체가 교체되는 경우가 있어 live DOM 재조회 후 재설정한다
    const stick = async (sel, v, tries, waitMs) => {
      if (!v) return;
      const getEl = typeof sel === "function" ? sel : () => document.querySelector(sel);
      let el = await waitFor(getEl, waitMs || 3000);
      if (!el) return;
      for (let i = 0; i < (tries || 3); i++) {
        if (!document.contains(el)) {
          el = getEl();
          if (!el) return;
        }
        if (el.value === v) return;
        setNative(el, v);
        await sleep(50);
        if (document.contains(el) && el.value === v) return;
      }
    };

    // US 는 countryCode(초기값 빈 문자열)를 먼저 US 로 맞춰야 리렌더로 주소·결제 선택이 풀리는 것을 막는다
    if (MARKET === "US") {
      const cc = await waitFor(() => findShip("countryCode", "select"), 6000);
      if (cc && cc.value !== "US") {
        setNative(cc, "US");
        await sleep(250);
      }
    }
    const payP = selectPayment();

    const fieldPause = () => sleep(30 + Math.floor(Math.random() * 35));

    // 기본 연락처/이름 순차 입력 (필드 간 자연스러운 간격으로 0ms 동시입력 텔레메트리 회피)
    const fillContact = async () => {
      const wantPhone = MARKET === "US" ? p.phone : (p.phone || "").replace(/^0/, "");
      const fields = [
        ['input[name="email"]:not([id^="autofill_"]):not([type="hidden"])', p.email],
        [() => findShip("lastName"), p.lastName],
        [() => findShip("firstName"), p.firstName],
        [() => findShip("phone"), wantPhone],
      ];
      for (const [sel, val] of fields) {
        if (!val) continue;
        await stick(sel, val);
        await fieldPause();
      }
    };
    await fillContact();

    // 주소 입력: postalCode -> city -> zone -> address1 -> address2
    const fillAddr = async () => {
      if (p.postalCode) { await stick(() => findShip("postalCode"), p.postalCode); await fieldPause(); }
      if (p.city) { await stick(() => findShip("city"), p.city); await fieldPause(); }
      if (p.zone) {
        for (let zi = 0; zi < 3; zi++) {
          const z = await waitFor(() => findShip("zone"), 2000);
          if (!z) break;
          selectZone(z, p.zone);
          await sleep(90);
          if (zoneMatches(z, p.zone)) break;
        }
        await fieldPause();
      }
      if (p.address1) {
        let a1 = await waitFor(() => findShip("address1"), 3000);
        if (a1) {
          for (let i = 0; i < 3; i++) {
            if (!document.contains(a1)) { a1 = findShip("address1"); if (!a1) break; }
            if (a1.value === p.address1) break;
            setNative(a1, p.address1, true);
            await sleep(120);
          }
          await fieldPause();
        }
      }
      if (p.address2) await stick(() => findShip("address2"), p.address2, 2, 1000);
      if (p.zone) {
        const z2 = findShip("zone");
        if (z2 && !zoneMatches(z2, p.zone)) { selectZone(z2, p.zone); await sleep(80); }
      }
    };
    await fillAddr();

    // 배송료 계산 대기 후 연락처/주소/주 값이 리렌더로 비었거나 zone 옵션이 늦게 떴으면 1회 재주입
    await waitUntil(() => {
      const sm = document.querySelector('[id^="shipping_methods"], #shipping_methods, [data-shipping-method]');
      return shippingAutoSelected(sm);
    }, 1200, 120);
    const emEl = document.querySelector('input[name="email"]:not([id^="autofill_"]):not([type="hidden"])');
    const lnEl = findShip("lastName");
    const fnEl = findShip("firstName");
    const phEl = findShip("phone");
    const wantPhone = MARKET === "US" ? p.phone : (p.phone || "").replace(/^0/, "");
    if ((emEl && p.email && emEl.value !== p.email) || (lnEl && p.lastName && lnEl.value !== p.lastName) ||
        (fnEl && p.firstName && fnEl.value !== p.firstName) || (phEl && wantPhone && phEl.value !== wantPhone)) {
      await fillContact();
    }
    const a1 = findShip("address1");
    const a2 = findShip("address2");
    const ct = findShip("city");
    const pc = findShip("postalCode");
    const z = findShip("zone");
    if ((a1 && p.address1 && a1.value !== p.address1) || (a2 && p.address2 && a2.value !== p.address2) ||
        (ct && p.city && ct.value !== p.city) || (pc && p.postalCode && pc.value !== p.postalCode) ||
        (z && p.zone && !zoneMatches(z, p.zone))) {
      await fillAddr();
    }

    // 배송 조회 동안 결제수단/카드/통관부호/동의를 병렬로 밀어넣는다
    await payP;
    const usCardPref = wantsUsCard();
    const prefTileSel = MARKET === "US"
      ? (usCardPref ? "payment-tiles-creditCards" : "payment-tiles-PAYPAL_EXPRESS")
      : "payment-tiles-More Payment Options";
    let prefTile = document.getElementById(prefTileSel);
    if (MARKET === "US" && !prefTile && !usCardPref) {
      const hasCard = !!(CFG.payment && String(CFG.payment.number || "").replace(/\s/g, ""));
      if (hasCard) {
        const ccTile = await waitFor("#payment-tiles-creditCards", 3000);
        if (ccTile && !ccTile.checked) { ccTile.click(); await sleep(200); log("PayPal 타일 없음 — 카드로 진행", "warn"); }
      } else {
        log("PayPal 타일 미표시(카드 미입력) — PayPal 재대기", "warn");
        await selectPayment();
      }
    } else if (prefTile && (!prefTile.checked || (MARKET === "KR" && !findKakaoRadio()?.checked))) {
      await selectPayment();
    }
    const isCardNow = !!document.getElementById("payment-tiles-creditCards")?.checked;

    const cardP = isCardNow ? fillCardFrame(4) : Promise.resolve();
    const extraP = (async () => {
      if (MARKET !== "KR") return;
      await stick('input[placeholder="Personal Customs Code"]', CFG.payment.customsCode, 3, 2500);
    })();
    const consentP = tickConsents();
    const shipP = pickShipping();
    const [cardAckOk, , , shipOk] = await Promise.all([cardP, extraP, consentP, shipP]);
    if (!shipOk) log("배송 옵션 확정 미확인 — 계속 진행", "warn");
    if (p.zone) {
      const zFinal = findShip("zone");
      if (zFinal && !zoneMatches(zFinal, p.zone)) {
        selectZone(zFinal, p.zone);
        await sleep(150);
      }
    }

    if (MARKET === "KR" && isCardNow) {
      await Promise.all([
        stick('#PaymentAdditionalField-Cards-PersonalCardDateOfBirth', CFG.payment.dob, 3, 2000),
        stick('#PaymentAdditionalField-Cards-PersonalCardPinCodeFirstTwoDigits', CFG.payment.pin2, 3, 2000),
      ]);
    }
    await tickConsents();

    // 배송료 리렌더 등으로 선호 결제 타일이 풀렸으면 재선택 (autoSubmit OFF 리허설에서도 유지)
    prefTile = document.getElementById(prefTileSel);
    if (prefTile && (!prefTile.checked || (MARKET === "KR" && !findKakaoRadio()?.checked))) {
      await selectPayment();
    }

    log("입력 완료", "ok");
    recordFlight("checkout_filled", {
      elapsedMs: Date.now() - chkStart,
      zone: findShip("zone")?.value || "",
      payMethod: document.getElementById("payment-tiles-PAYPAL_EXPRESS")?.checked ? "paypal" : (document.getElementById("payment-tiles-creditCards")?.checked ? "card" : "other"),
      shipOk: !!shipOk,
      autoSubmit: !!CFG.autoSubmit,
      alerts: [...document.querySelectorAll('[role="alert"]')].filter((a) => a.offsetParent !== null).map((a) => a.innerText.trim().slice(0, 100)).filter(Boolean).slice(0, 4),
    });
    beep(1);
    if (!CFG.autoSubmit) {
      try { sessionStorage.removeItem("cop.onceAutoSubmit"); } catch (e) {}
      return;
    }
    if (hasCaptcha()) {
      const ok = await waitCaptchaClear("제출 직전");
      if (!ok) return;
    }
    // 체크아웃 페이지 체류가 최소 체류시간 미만이면 Shopify 항봇/ghost 방어를 위해 상향 지터(최대 +12%)로 하한선을 보장한다
    const minStay = CFG.minSubmitMs > 0
      ? CFG.minSubmitMs + Math.round(Math.random() * CFG.minSubmitMs * Math.min(0.12, Math.max(0, CFG.jitter || 0.1)))
      : 0;
    const stayLeft = minStay - (Date.now() - chkStart);
    if (stayLeft > 0) {
      log(`체크아웃 최소 체류 ${stayLeft}ms 대기`, "q");
      await sleep(stayLeft);
    }
    if (MARKET === "US" && document.getElementById("payment-tiles-PAYPAL_EXPRESS")?.checked) {
      const okPaypal = await clickPaypalViaFrame();
      recordFlight("paypal_click", { ok: !!okPaypal, elapsedMs: Date.now() - chkStart });
      log(okPaypal ? "PayPal 결제창 열림" : "PayPal 결제 버튼 못 찾음 — 하단 버튼 직접 클릭", okPaypal ? "q" : "err");
      beep(3);
      tgSend(okPaypal ? `[${MARKET}] PayPal 결제창 열림 — 승인 대기` : `[${MARKET}] PayPal 버튼 자동클릭 실패 — 수동 클릭 필요`);
      if (okPaypal === true) {
        try { sessionStorage.removeItem("cop.onceAutoSubmit"); } catch (e) {}
      }
      return; // PayPal 선택 시 메인 CTA 는 DOM 에서 사라지므로 숨은 Submit 버튼으로 넘어가지 않는다
    }
    if (document.getElementById("payment-tiles-creditCards")?.checked && !cardAckOk) {
      await fillCardFrame(2);
    }
    const tSub = Date.now();
    const cands = await waitUntil(() => {
      const bs = findSubmitButtons(Date.now() - tSub < 4000);
      return bs.length ? bs : null;
    }, 10000, 100);
    if (!cands || !cands.length) { log("결제 버튼 못 찾음", "err"); tgSend(`[${MARKET}] 결제 버튼 못 찾음`); return; }
    /* submit-guard */
    let submitInFlight = false;
    for (const b of cands) {
      if (submitInFlight) return;
      if (hasCaptcha()) {
        submitInFlight = false;
        const ok = await waitCaptchaClear("결제 제출 중");
        if (!ok) return;
      }
      if (b.disabled || b.getAttribute("aria-busy") === "true" || b.getAttribute("aria-disabled") === "true") continue;
      submitInFlight = true;
      b.click();
      log("결제 클릭: " + b.textContent.trim().slice(0, 20), "q");
      tgSend(`[${MARKET}] 결제 클릭: ${b.textContent.trim().slice(0, 30)}`);
      beep(3);
      await sleep(1500);
      const leftCheckout = !location.pathname.startsWith("/checkouts/") || /\/thank[_-]you(\/|$)/i.test(location.pathname);
      if (b.disabled || b.getAttribute("aria-busy") === "true" || leftCheckout || hasCaptcha()) {
        if (leftCheckout && !/^\/(checkpoint|challenge)(\/|$)/.test(location.pathname)) {
          try { sessionStorage.removeItem("cop.onceAutoSubmit"); } catch (e) {}
        }
        if (hasCaptcha()) {
          await waitCaptchaClear("결제 후");
        }
        return;
      }
      const errEl = [...document.querySelectorAll('[role="alert"],[aria-live="assertive"]')].find((e) => e.offsetParent && e.textContent.trim());
      if (errEl) { log("결제 오류: " + errEl.textContent.trim().slice(0, 120), "err"); beep(3); }
    }
    /* /submit-guard */
  }

  /* ---------------- 텔레그램 원격 (선택) ---------------- */
  const tgCfg = () => { try { return JSON.parse(localStorage.getItem("cop.tg") || "{}"); } catch (e) { return {}; } };
  let tgTimer = null;
  let tgBusy = false;
  async function tgSend(text) {
    const t = tgCfg();
    if (!t.token || !t.chat) return;
    try {
      await fetch("https://api.telegram.org/bot" + t.token + "/sendMessage", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: t.chat, text }),
      });
    } catch (e) {}
  }
  function startTg() {
    const t0 = tgCfg();
    if (!t0.token || !t0.chat || tgTimer) return;
    log("텔레그램 명령 대기 (/arm /stop /status)", "q");
    let offset = t0.offset || 0;
    tgTimer = setInterval(async () => {
      if (tgBusy) return;
      const cur = tgCfg();
      if (!cur.token || !cur.chat) return;
      tgBusy = true;
      try {
        const r = await fetch("https://api.telegram.org/bot" + cur.token + "/getUpdates?timeout=0&offset=" + (offset + 1), { cache: "no-store" });
        const j = await r.json();
        if (!j.ok) return;
        for (const u of j.result || []) {
          offset = Math.max(offset, u.update_id);
          const m = u.message;
          if (!m || String(m.chat.id) !== String(cur.chat)) continue;
          const c = (m.text || "").trim().toLowerCase();
          if (c === "/arm") { arm(); tgSend("ARM — 감시 시작"); }
          else if (c === "/stop") { disarm(); tgSend("STOP"); }
          else if (c === "/status") tgSend(STATE.armed ? "ARMED" : "IDLE");
        }
        cur.offset = offset;
        localStorage.setItem("cop.tg", JSON.stringify(cur));
      } catch (e) {} finally {
        tgBusy = false;
      }
    }, 3000);
  }

  /* ---------------- 실행 ---------------- */

  /* paypal-btn */
  function findPaypalBtn(doc) {
    const enabled = (el) => !!el && !el.disabled && el.getAttribute?.("aria-disabled") !== "true";
    const direct = doc.querySelector('button[aria-label="process payment"], #paypal-button-container button, button[aria-label*="PayPal" i]');
    if (direct) return enabled(direct) ? direct : null;
    const pb = doc.querySelector("paypal-button");
    if (pb) {
      const inner = pb.shadowRoot && pb.shadowRoot.querySelector("button");
      if (inner) return enabled(inner) ? inner : null;
      return enabled(pb) ? pb : null;
    }
    const fallback = doc.querySelector("button:not([disabled])");
    return enabled(fallback) ? fallback : null;
  }

  const PARENT_ORIGIN_RE = /^https:\/\/(shop\.supreme\.com|us\.supreme\.com|us-production\.myshopify\.com|hk-production-website\.myshopify\.com)$/;

  if (HOST === "checkout.shopify.com") {
    let lastClick = 0;
    window.addEventListener("message", (ev) => {
      if (!PARENT_ORIGIN_RE.test(ev.origin)) return;
      const d = ev.data;
      if (!d || d.__cop !== "paypal") return;
      // 요청된 wallet 종류(예: PAY_WITH_PAYPAL)가 있으면 해당 iframe 만 반응 (상단 Express 오클릭 방지)
      if (d.wallet && !location.search.includes("wallet=" + d.wallet) && window.name !== d.wallet + "-iframe") return;
      if (Date.now() - lastClick < 2000) return;
      const b = findPaypalBtn(document);
      if (b) {
        lastClick = Date.now();
        b.click();
        try { parent.postMessage({ __cop: "paypal-clicked" }, ev.origin); } catch (e) {}
      }
    });
    return;
  }

  if (IS_FRAME) {
    // 카드 입력 프레임
    let kickTimer = null;
    window.addEventListener("message", (ev) => {
      if (!PARENT_ORIGIN_RE.test(ev.origin)) return;
      const d = ev.data;
      if (!d || !d.__cop) return;
      const map = { "/number-ltr": "number", "/expiry-ltr": "expiry", "/verification_value-ltr": "verification_value", "/name-ltr": "name" };
      const url = location.href;
      const key = Object.keys(map).find((k) => url.includes(k));
      const id = key ? map[key] : null;
      if (!id) return;

      const ack = () => { try { parent.postMessage({ __cop: "card-filled", field: id }, ev.origin); } catch (e) {} };
      const put = () => {
        const el = document.getElementById(id);
        if (!el) return false;
        try {
          window.postMessage(
            "cardfields:" + JSON.stringify({ action: "set_value", value: d.value, emitChange: true }),
            "*"
          );
          return true;
        } catch (e) {
          setNative(el, d.value);
          return true;
        }
      };

      // 프레임이 아직 부트 중일 수 있으니 값이 실제로 들어갈 때까지 반복 주입 후 부모에 ack 회신
      if (kickTimer) clearTimeout(kickTimer);
      let n = 0;
      const kick = () => {
        kickTimer = null;
        const el = document.getElementById(id);
        if (el && el.value) { ack(); return; }
        put();
        if (n++ < 25) kickTimer = setTimeout(kick, 120);
      };
      kick();
    });
    return;
  }

  // preload 숨은 iframe(/products/*) 등이 전체 스토어프론트 봇을 중복 부팅해 카트를 비우는 것 차단
  if (window !== window.top) return;

  // /meta.json, /cart.js 등 순수 JSON 엔드포인트에는 HUD 나 봇을 주입하지 않음
  if (isRawJsonPage()) return;

  // Safe Preload 팝업 탭은 절대 runCheckoutFill()/자동결제로 들어가지 않고 전용 핸들러로 격리
  if (isPreloadTab()) {
    recordFlight("page_boot", { preloadTab: true, search: location.search.slice(0, 80) });
    try { sessionStorage.setItem(PRELOAD_KEY, "1"); } catch (e) {}
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootPreloadTab);
    else bootPreloadTab();
    return;
  }

  recordFlight("page_boot", { preloadTab: false, search: location.search.slice(0, 80) });
  // Shopify Checkout One 이 DOMContentLoaded 전에 URL 해시를 정리할 수 있으므로 document-start 에서 즉시 파싱
  const fromPanel = configFromHash();

  if (location.pathname.startsWith("/checkouts/")) {
    const isThankYou = /\/thank[_-]you(\/|$)/i.test(location.pathname);
    if (isThankYou) {
      try { sessionStorage.removeItem("cop.onceAutoSubmit"); } catch (e) {}
    } else if (!fromPanel) {
      try {
        const once = sessionStorage.getItem("cop.onceAutoSubmit");
        if (once !== null) CFG.autoSubmit = once === "1";
      } catch (e) {}
    }
    const boot2 = () => {
      if (isRawJsonPage()) return;
      renderPanel();
      if (isThankYou) {
        notifyCaptcha(false, "완료");
        log("주문 완료 페이지 — 입력 종료", "ok");
        return;
      }
      log("체크아웃 페이지 감지 — ARM 가능");
      startTg();
      runCheckoutFill();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot2);
    else boot2();
    return;
  }

  if (/^\/(checkpoint|challenge)(\/|$)/.test(location.pathname) || location.pathname.startsWith("/throttle/")) {
    const bootGuard = () => {
      if (isRawJsonPage()) return;
      renderPanel();
      if (/^\/(checkpoint|challenge)(\/|$)/.test(location.pathname)) {
        log("Checkpoint/CAPTCHA 페이지 감지 — 카트 유지 · 수동 해결 대기", "err");
        notifyCaptcha(true, "Checkpoint");
        beep(3);
        tgSend(`[${MARKET}] Checkpoint/CAPTCHA 감지 — 수동 해결 필요`);
      } else {
        log("체크아웃 대기열 — 카트 유지 · 통과 후 자동 진행", "q");
      }
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootGuard);
    else bootGuard();
    return;
  }

  // 스토어프론트 (/cart 라우트가 아닌 비-체크아웃·비-체크포인트 페이지 도달 시 일회성 autoSubmit 플래그 정리)
  if (!location.pathname.startsWith("/cart/") && location.pathname !== "/cart") {
    try { sessionStorage.removeItem("cop.onceAutoSubmit"); } catch (e) {}
  }
  const boot = () => {
    if (isRawJsonPage()) return;
    renderPanel();
    log("준비 완료 — 타깃/정보 입력 후 저장, ARM 으로 감시 시작");
    const isCartPopup = location.pathname.startsWith("/cart/") || location.pathname === "/cart";
    if (isCartPopup) log("체크아웃 팝업 — 카트 유지", "q");
    const bodyTxt = document.body ? document.body.innerText.slice(0, 3000) : "";
    const queuedPage = looksQueued(200, bodyTxt);
    if (queuedPage) log("현재 큐 화면 — 통과 후 자동 진행", "q");
    if (!isCartPopup && !STATE.syncOnly && !queuedPage && isCatalogRoute()) autoArmLoop();
    if (isCartPopup) { /* 체크아웃 팝업은 설정만 수신하고 자동 ARM 안 함 */ }
    else if (STATE.syncOnly) { /* 설정 동기화 전용 — 자동 ARM 및 폴링 시작 안 함 */ }
    else if (fromPanel && CFG.standby) log("상주 대기 모드 — 트리거를 기다립니다");
    else if (fromPanel) { STATE.armedFromPanel = true; log("패널에서 실행됨 → 자동 ARM"); arm(); }
    if (!isCartPopup && !STATE.syncOnly && CFG.remote) { log("휴대폰 트리거 대기 시작"); startRemoteWatch(); }
    startTg();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
