// ==UserScript==
// @name         Sup-Cop panel: checkout as popup + 미정 + 새로고침 보존
// @namespace    aside.supreme.cop
// @version      2.7.0
// @description  체크아웃 버튼을 팝업으로, 빈 칸은 미정으로, 새로고침 시 저장값 유지 + PayPal 세션 수동 확인
// @match        https://kimtaegi85.github.io/sup-cop/*
// @match        https://www.paypal.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  const ALLOWED_PANEL_ORIGIN = /^https:\/\/kimtaegi85\.github\.io$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

  /* 0) PayPal 세션 상태 수동(읽기 전용) 확인 — #cop-ppcheck 또는 리다이렉트 플래그 있을 때만 동작 */
  if (location.hostname === "www.paypal.com") {
    const PP_FLAG = "cop.ppcheck";
    const PP_ORIGIN = "cop.ppOrigin";
    const hash = location.hash || "";
    const hasCheckFlag = /(?:^|[#&])cop-ppcheck(?:&|=|$)/.test(hash) || hash.includes("cop-ppcheck");

    if (hasCheckFlag) {
      try { sessionStorage.setItem(PP_FLAG, "1"); } catch (e) {}
      try {
        const hp = new URLSearchParams(hash.slice(1));
        const orig = hp.get("origin") || "";
        if (ALLOWED_PANEL_ORIGIN.test(orig)) sessionStorage.setItem(PP_ORIGIN, orig);
      } catch (e) {}
    }

    let active = hasCheckFlag;
    try { if (!active && sessionStorage.getItem(PP_FLAG) === "1") active = true; } catch (e) {}
    if (!active) return;

    let targetOrigin = "https://kimtaegi85.github.io";
    try {
      const savedOrig = sessionStorage.getItem(PP_ORIGIN) || "";
      if (ALLOWED_PANEL_ORIGIN.test(savedOrig)) targetOrigin = savedOrig;
    } catch (e) {}

    const detectSession = () => {
      const p = location.pathname || "";
      if (/^\/(myaccount|mep|activities)(\/|$)/i.test(p)) return { loggedIn: true, path: p };
      if (/^\/([a-z]{2}\/)?(signin|authflow|login)(\/|$)/i.test(p) || /\/(signin|authflow)\b/i.test(p)) {
        return { loggedIn: false, path: p };
      }
      return null;
    };

    let lastSentKey = "";
    let done = false;
    let watchIv = null;

    const checkAndReport = () => {
      if (done) return;
      const st = detectSession();
      if (!st) return;
      const key = `${st.loggedIn}:${st.path}`;
      if (key !== lastSentKey) {
        lastSentKey = key;
        if (window.opener) {
          try {
            window.opener.postMessage({
              __cop: "paypal-session",
              ok: st.loggedIn,
              loggedIn: st.loggedIn,
              path: st.path,
              ts: Date.now(),
            }, targetOrigin);
          } catch (e) {}
        }
      }
      if (st.loggedIn) {
        done = true;
        if (watchIv) { clearInterval(watchIv); watchIv = null; }
        try {
          sessionStorage.removeItem(PP_FLAG);
          sessionStorage.removeItem(PP_ORIGIN);
        } catch (e) {}
        setTimeout(() => { try { window.close(); } catch (e) {} }, 350);
      }
    };

    const startWatch = () => {
      setTimeout(() => {
        checkAndReport();
        if (!done && !watchIv) {
          let ticks = 0;
          watchIv = setInterval(() => {
            if (++ticks > 180 || done) { clearInterval(watchIv); watchIv = null; return; }
            checkAndReport();
          }, 700);
        }
      }, 450);
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startWatch, { once: true });
    } else {
      startWatch();
    }
    return;
  }

  try { window.__COP_HELPER_VER__ = "2.7.0"; } catch (e) {}

  /* 1) 체크아웃 버튼 -> 팝업 */
  const origOpen = window.open;
  window.open = function (url, name, feat) {
    try {
      if (typeof url === "string" && (url.indexOf("/cart/") !== -1 || url.indexOf("/checkouts/cn/") !== -1)) {
        return origOpen.call(window, url, "copcheckout", "popup,width=1020,height=960,left=140,top=40");
      }
    } catch (e) {}
    return origOpen.apply(window, arguments);
  };

  /* 2) 초기 로드 때 readForm() 이 빈 폼을 읽어 저장값을 덮어쓰는 문제 방지 */
  const LSKEY = "cop.app.v1";
  const rawGet = Storage.prototype.getItem;
  const rawSet = Storage.prototype.setItem;
  let initPhase = true;
  setTimeout(() => { initPhase = false; }, 5000);

  Storage.prototype.setItem = function (k, v) {
    if (k === LSKEY && initPhase) {
      try {
        const prev = JSON.parse(rawGet.call(this, k) || "{}");
        const next = JSON.parse(v);
        for (const sect of ["m", "p", "targets", "presets"]) {
          next[sect] = next[sect] || {};
          for (const mk of ["KR", "US"]) {
            const before = prev[sect] && prev[sect][mk];
            if (!before) continue;
            if (typeof before === "string") {
              if (!next[sect][mk]) next[sect][mk] = before;
            } else {
              next[sect][mk] = next[sect][mk] || {};
              for (const f of Object.keys(before)) {
                if (!next[sect][mk][f]) next[sect][mk][f] = before[f];
              }
            }
          }
        }
        v = JSON.stringify(next);
      } catch (e) {}
    }
    return rawSet.call(this, k, v);
  };

  /* 3) 새로고침 후 저장값을 현재 선택 마켓 기준으로 폼에 복원 */
  const hydrate = () => {
    try {
      const mk = document.getElementById("mUS")?.classList.contains("on") ? "US" : "KR";
      const j = JSON.parse(rawGet.call(localStorage, LSKEY) || "{}");
      const map = Object.assign({}, j.m && j.m[mk], j.p && j.p[mk]);
      for (const k of Object.keys(map)) {
        const el = document.getElementById(k);
        if (el && !el.value && map[k]) el.value = map[k];
      }
      const tEl = document.getElementById("targets");
      const tg = j.targets && j.targets[mk];
      if (tEl && !tEl.value && tg) tEl.value = tg;
    } catch (e) {}
  };
  (() => {
    let n = 0;
    const iv = setInterval(() => {
      if (++n > 60) return clearInterval(iv);
      if (!document.getElementById("email")) return;
      clearInterval(iv);
      hydrate();
      [1200, 3000].forEach((d) => setTimeout(hydrate, d));
    }, 300);
  })();

  /* 3.5) 비밀번호 자동 입력 */
  (() => {
    let n = 0;
    const iv = setInterval(() => {
      if (++n > 40) return clearInterval(iv);
      const pw = document.getElementById("pw");
      if (!pw) return clearInterval(iv);
      const saved = localStorage.getItem("cop.pw");
      if (!saved) return clearInterval(iv);
      pw.value = saved;
      document.getElementById("go")?.click();
      clearInterval(iv);
    }, 250);
    document.addEventListener("submit", () => {
      const pw = document.getElementById("pw");
      if (pw && pw.value) localStorage.setItem("cop.pw", pw.value);
    }, true);
  })();

  /* 4) 딥링크: #add=상품~상품&size=L|XL&arm=1 */
  (() => {
    const h = new URLSearchParams(location.hash.slice(1));
    const adds = (h.get("add") || "").split("~").filter(Boolean);
    if (!adds.length) return;
    const sz = h.get("size") || "";
    let tries = 0;
    const iv = setInterval(() => {
      if (++tries > 300) return clearInterval(iv);
      if (typeof window.addTargetFromName !== "function") return;
      const ds = document.getElementById("dropSize");
      if (ds) ds.value = sz;
      let added = 0;
      for (const q of adds) {
        const el = [...document.querySelectorAll("#items .t")].find((x) => x.textContent.includes(q));
        if (el) { window.addTargetFromName(el.textContent); added++; }
      }
      if (!added) return;
      clearInterval(iv);
      if (h.get("arm") === "1") {
        let n2 = 0;
        const go = () => {
          const lg = document.getElementById("log")?.innerText || "";
          if (lg.includes("스토어 탭 열고")) return;
          if (typeof window.armWithScript === "function") window.armWithScript();
          else document.getElementById("btnArm")?.click();
          if (++n2 < 3) setTimeout(go, 1600);
        };
        setTimeout(go, 600);
      }
    }, 400);
  })();

  /* 5) 드랍 목록 위에 ARM 버튼 (신규 대시보드에 상단 ARM 이 없을 때만) */
  (() => {
    let tries = 0;
    const iv = setInterval(() => {
      if (++tries > 60) return clearInterval(iv);
      if (document.getElementById("cop-cockpit") || document.querySelector('[data-cop-ui="2"]')) {
        return clearInterval(iv);
      }
      const sec = document.getElementById("secDrop");
      if (!sec || document.getElementById("cop-arm-top")) return;
      clearInterval(iv);
      const b = document.createElement("button");
      b.id = "cop-arm-top";
      b.className = "primary";
      b.textContent = "ARM — 선택한 타깃으로 시작";
      b.style.cssText = "width:100%;margin:0 0 10px;padding:10px;font-weight:700";
      b.onclick = () => document.getElementById("btnArm")?.click();
      sec.insertBefore(b, sec.querySelector("#items"));
    }, 300);
  })();

  /* 6) 휴대폰에서는 ARM 을 원격(state.json)으로 */
  (() => {
    const isPhone = matchMedia("(max-width: 820px)").matches || /iPhone|Android.+Mobile/i.test(navigator.userAgent);
    if (!isPhone) return;
    let n = 0;
    const iv = setInterval(() => {
      if (++n > 40) return clearInterval(iv);
      const b = document.getElementById("btnArm");
      if (!b) return;
      clearInterval(iv);
      b.textContent = "ARM — 이 PC에서 실행";
      b.onclick = () => window.ghWriteState && window.ghWriteState(true);
    }, 400);
  })();

  /* 8) 빈 칸은 미정 (기존 placeholder 나 비-프로필/검색/프리셋 컨트롤은 건드리지 않음) */
  const skip = new Set([
    "zone", "dropSize", "filter", "manualVar", "atcDelay", "chkDelay",
    "jitter", "rampStart", "pollFast", "minSubmit", "presetName", "dropSearch", "catFilter",
  ]);
  const skipTypes = new Set(["password", "search", "file", "checkbox", "radio", "number", "hidden"]);
  const mark = () => {
    document.querySelectorAll("input").forEach((el) => {
      if (skipTypes.has(el.type) || skip.has(el.id) || el.dataset?.noMijeong) return;
      if (!el.value && !el.placeholder) el.placeholder = "미정";
    });
    const tg = document.getElementById("targets");
    if (tg && !tg.value && !tg.placeholder) tg.placeholder = "미정";
  };
  let n = 0;
  const iv = setInterval(() => { mark(); if (++n > 40) clearInterval(iv); }, 250);
})();
