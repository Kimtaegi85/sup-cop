"use strict";

const DEFAULT_CFG = {
  enabled: true,
  proxies: ["137.31.55.10:9443", "137.31.55.11:9443"],
};

function isValidProxy(s) {
  const m = String(s || "").trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/);
  if (!m) return false;
  for (let i = 1; i <= 4; i++) {
    const oct = Number(m[i]);
    if (oct < 0 || oct > 255) return false;
  }
  const port = Number(m[5]);
  return port >= 1 && port <= 65535;
}

function setBadge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

function buildPac(proxies) {
  const clean = (proxies || []).map((p) => String(p || "").trim()).filter(isValidProxy);
  const route = clean.length ? clean.map((p) => `PROXY ${p}`).join("; ") + "; PROXY 127.0.0.1:9" : "PROXY 127.0.0.1:9";
  return [
    "function FindProxyForURL(url, host) {",
    '  if (host === "us.supreme.com" || dnsDomainIs(host, ".us.supreme.com") || host === "us-production.myshopify.com") {',
    `    return "${route}";`,
    "  }",
    '  return "DIRECT";',
    "}",
  ].join("\n");
}

function applyProxy(cfg) {
  const clean = (cfg.proxies || []).map((p) => String(p || "").trim()).filter(isValidProxy);
  const on = cfg.enabled !== false && clean.length > 0;
  chrome.proxy.settings.get({ incognito: false }, (details) => {
    if (chrome.runtime.lastError) {
      setBadge("ERR", "#f59e0b");
      return;
    }
    const loc = details && details.levelOfControl;
    if (loc === "controlled_by_other_extensions" || loc === "not_controllable") {
      setBadge("ERR", "#f59e0b");
      return;
    }
    if (on) {
      chrome.proxy.settings.set({
        scope: "regular",
        value: { mode: "pac_script", pacScript: { data: buildPac(clean) } },
      }, () => {
        if (chrome.runtime.lastError) setBadge("ERR", "#f59e0b");
        else setBadge("US", "#10b981");
      });
    } else {
      chrome.proxy.settings.clear({ scope: "regular" }, () => {
        if (chrome.runtime.lastError) setBadge("ERR", "#f59e0b");
        else if (cfg.enabled !== false && !clean.length) setBadge("ERR", "#f59e0b");
        else setBadge("OFF", "#64748b");
      });
    }
  });
}

function syncFromStorage() {
  chrome.storage.local.get(DEFAULT_CFG, (cfg) => {
    if (chrome.runtime.lastError) {
      setBadge("ERR", "#f59e0b");
      return;
    }
    applyProxy(cfg);
  });
}

chrome.runtime.onInstalled.addListener(syncFromStorage);
chrome.runtime.onStartup.addListener(syncFromStorage);
chrome.storage.onChanged.addListener((_, area) => {
  if (area === "local") syncFromStorage();
});
chrome.proxy.onProxyError.addListener(() => {
  setBadge("ERR", "#f59e0b");
});
