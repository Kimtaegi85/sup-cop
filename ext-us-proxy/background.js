"use strict";

const DEFAULT_CFG = {
  enabled: true,
  proxies: ["137.31.55.10:9443", "137.31.55.11:9443"],
};

function buildPac(proxies) {
  const clean = (proxies || []).filter((p) => /^\d+\.\d+\.\d+\.\d+:\d+$/.test(p));
  const route = clean.length ? clean.map((p) => `PROXY ${p}`).join("; ") + "; DIRECT" : "DIRECT";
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
  const on = cfg.enabled !== false && Array.isArray(cfg.proxies) && cfg.proxies.length > 0;
  if (on) {
    chrome.proxy.settings.set({
      scope: "regular",
      value: { mode: "pac_script", pacScript: { data: buildPac(cfg.proxies) } },
    });
    chrome.action.setBadgeText({ text: "US" });
    chrome.action.setBadgeBackgroundColor({ color: "#10b981" });
  } else {
    chrome.proxy.settings.clear({ scope: "regular" });
    chrome.action.setBadgeText({ text: "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: "#64748b" });
  }
}

function syncFromStorage() {
  chrome.storage.local.get(DEFAULT_CFG, (cfg) => applyProxy(cfg));
}

chrome.runtime.onInstalled.addListener(syncFromStorage);
chrome.runtime.onStartup.addListener(syncFromStorage);
chrome.storage.onChanged.addListener(() => syncFromStorage());
syncFromStorage();
