// ==UserScript==
// @name         Sup-Cop panel: checkout as popup + 미정 + 새로고침 보존
// @namespace    aside.supreme.cop
// @version      2.8.0
// @description  체크아웃 버튼을 팝업으로, 빈 칸은 미정으로 + PayPal 세션 수동 확인
// @match        https://kimtaegi85.github.io/sup-cop/*
// @match        http://localhost/*
// @match        http://127.0.0.1/*
// @match        https://www.paypal.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/panel-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/panel-helper.user.js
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
      let postedOk = false;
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
            postedOk = true;
          } catch (e) {}
        }
      }
      if (st.loggedIn && postedOk) {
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

  try { window.__COP_HELPER_VER__ = "2.8.0"; } catch (e) {}
  try { localStorage.removeItem("cop.pw"); } catch (e) {}

  /* 1) 체크아웃 버튼 -> 독립 팝업 (기존 체크아웃 창 덮어쓰기 방지) */
  const origOpen = window.open;
  window.open = function (url, name, feat) {
    try {
      if (typeof url === "string" && (url.indexOf("/cart/") !== -1 || url.indexOf("/checkouts/cn/") !== -1)) {
        const winName = "copcheckout_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
        return origOpen.call(window, url, winName, "popup,width=1020,height=960,left=140,top=40");
      }
    } catch (e) {}
    return origOpen.apply(window, arguments);
  };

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

  /* 6) 휴대폰에서는 ARM 을 원격(state.json)으로 + 8) 빈 칸은 미정 (MutationObserver 로 비밀번호 화면 대기 시간 제한 없음) */
  const isPhone = matchMedia("(max-width: 820px)").matches || /iPhone|Android.+Mobile/i.test(navigator.userAgent);
  const skip = new Set([
    "zone", "dropSize", "filter", "manualVar", "atcDelay", "chkDelay",
    "jitter", "rampStart", "pollFast", "minSubmit", "presetName", "dropSearch", "catFilter",
  ]);
  const skipTypes = new Set(["password", "search", "file", "checkbox", "radio", "number", "hidden"]);

  const applyPanelEnhancements = () => {
    if (isPhone) {
      const b = document.getElementById("btnArm");
      if (b && !b.dataset.copPhoneHooked) {
        b.dataset.copPhoneHooked = "1";
        b.textContent = "ARM — 이 PC에서 실행";
        b.onclick = () => window.ghWriteState && window.ghWriteState(true);
      }
    }
    if (document.getElementById("email")) {
      document.querySelectorAll("input").forEach((el) => {
        if (skipTypes.has(el.type) || skip.has(el.id) || el.dataset?.noMijeong) return;
        if (!el.value && !el.placeholder) el.placeholder = "미정";
      });
      const tg = document.getElementById("targets");
      if (tg && !tg.value && !tg.placeholder) tg.placeholder = "미정";
    }
  };

  let obsTimer = null;
  const scheduleEnhance = () => {
    if (obsTimer) return;
    obsTimer = setTimeout(() => {
      obsTimer = null;
      applyPanelEnhancements();
    }, 80);
  };
  try {
    const mo = new MutationObserver(scheduleEnhance);
    mo.observe(document, { childList: true, subtree: true });
  } catch (e) {}
  applyPanelEnhancements();
})();
