"use strict";

const DEFAULT_CFG = {
  enabled: true,
  proxies: [],
};

const authAttempts = new Map();
let credCache = null;

function isValidHost(host) {
  const h = String(host || "").trim().toLowerCase();
  if (!h || h === "localhost" || h.startsWith("127.")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const parts = h.split(".").map(Number);
    return parts.every((n) => n >= 0 && n <= 255) && parts[0] !== 0;
  }
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h);
}

function parseProxyEntry(raw) {
  let s = String(raw || "").trim();
  if (!s) return null;
  s = s.replace(/^(?:https?|socks5h?):\/\//i, "");
  let host = "", portStr = "", username = "", password = "";
  if (s.includes("@")) {
    const at = s.lastIndexOf("@");
    const authPart = s.slice(0, at);
    const hpPart = s.slice(at + 1);
    const colonHp = hpPart.lastIndexOf(":");
    if (colonHp <= 0) return null;
    host = hpPart.slice(0, colonHp);
    portStr = hpPart.slice(colonHp + 1);
    const colonAuth = authPart.indexOf(":");
    if (colonAuth >= 0) {
      username = authPart.slice(0, colonAuth);
      password = authPart.slice(colonAuth + 1);
    } else {
      username = authPart;
    }
  } else {
    const parts = s.split(":");
    if (parts.length === 2) {
      [host, portStr] = parts;
    } else if (parts.length >= 4) {
      host = parts[0];
      portStr = parts[1];
      username = parts[2];
      password = parts.slice(3).join(":");
    } else {
      return null;
    }
  }
  host = host.trim().toLowerCase();
  if (!isValidHost(host) || !/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (port < 1 || port > 65535) return null;
  return { host, port, username, password };
}

function buildCredMap(proxies) {
  const byHostPort = new Map();
  const byPort = new Map();
  for (const raw of proxies || []) {
    const p = parseProxyEntry(raw);
    if (!p || (!p.username && !p.password)) continue;
    const cred = { username: p.username, password: p.password };
    byHostPort.set(`${p.host}:${p.port}`, cred);
    const list = byPort.get(p.port) || [];
    list.push(cred);
    byPort.set(p.port, list);
  }
  return { byHostPort, byPort };
}

function setBadge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

function buildPac(parsedList) {
  const route = parsedList.length
    ? parsedList.map((p) => `PROXY ${p.host}:${p.port}`).join("; ") + "; PROXY 127.0.0.1:9"
    : "PROXY 127.0.0.1:9";
  return [
    "function FindProxyForURL(url, host) {",
    '  if (host === "us.supreme.com" || dnsDomainIs(host, ".us.supreme.com") || host === "us-production.myshopify.com" || host === "hcaptcha.com" || dnsDomainIs(host, ".hcaptcha.com") || host === "challenges.cloudflare.com") {',
    `    return "${route}";`,
    "  }",
    '  return "DIRECT";',
    "}",
  ].join("\n");
}

function setWebRtcProtection(enabled) {
  if (typeof chrome === "undefined" || !chrome.privacy || !chrome.privacy.network || !chrome.privacy.network.webRTCIPHandlingPolicy) {
    return;
  }
  if (enabled) {
    chrome.privacy.network.webRTCIPHandlingPolicy.set(
      { value: "disable_non_proxied_udp" },
      () => { void chrome.runtime.lastError; }
    );
  } else {
    chrome.privacy.network.webRTCIPHandlingPolicy.clear(
      {},
      () => { void chrome.runtime.lastError; }
    );
  }
}

function applyProxy(cfg) {
  const parsed = (cfg.proxies || []).map(parseProxyEntry).filter(Boolean);
  credCache = buildCredMap(cfg.proxies);
  authAttempts.clear();
  const on = cfg.enabled !== false && parsed.length > 0;
  chrome.proxy.settings.get({ incognito: false }, (details) => {
    if (chrome.runtime.lastError) {
      setWebRtcProtection(false);
      setBadge("ERR", "#f59e0b");
      return;
    }
    const loc = details && details.levelOfControl;
    if (loc === "controlled_by_other_extensions" || loc === "not_controllable") {
      setWebRtcProtection(false);
      setBadge("ERR", "#f59e0b");
      return;
    }
    if (on) {
      // 동일 host:port 에서 새 -sid-/계정으로 교체 시 Chrome 의 구 Proxy-Auth/소켓 캐시를 강제 플러시하기 위해
      // clear -> rev 주석 포함 set -> handlerBehaviorChanged 순서로 적용한다.
      const pacData = `// rev ${Date.now()}\n` + buildPac(parsed);
      chrome.proxy.settings.clear({ scope: "regular" }, () => {
        void chrome.runtime.lastError;
        chrome.proxy.settings.set({
          scope: "regular",
          value: { mode: "pac_script", pacScript: { data: pacData } },
        }, () => {
          if (chrome.runtime.lastError) {
            setWebRtcProtection(false);
            setBadge("ERR", "#f59e0b");
          } else {
            if (chrome.webRequest && chrome.webRequest.handlerBehaviorChanged) {
              try { chrome.webRequest.handlerBehaviorChanged(); } catch {}
            }
            setWebRtcProtection(true);
            setBadge("US", "#10b981");
          }
        });
      });
    } else {
      setWebRtcProtection(false);
      chrome.proxy.settings.clear({ scope: "regular" }, () => {
        if (chrome.runtime.lastError) setBadge("ERR", "#f59e0b");
        else if (cfg.enabled !== false && !parsed.length) setBadge("ERR", "#f59e0b");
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

function resolveProxyAuth(details, creds, callback) {
  if (!details || !details.isProxy || !details.challenger || !creds) {
    callback({});
    return;
  }
  const host = String(details.challenger.host || "").toLowerCase();
  const port = Number(details.challenger.port || 0);
  let cred = creds.byHostPort.get(`${host}:${port}`);
  if (!cred) {
    const portMatches = creds.byPort.get(port);
    if (portMatches && portMatches.length === 1) cred = portMatches[0];
  }
  if (!cred) {
    callback({});
    return;
  }
  const n = (authAttempts.get(details.requestId) || 0) + 1;
  if (authAttempts.size > 200) authAttempts.clear();
  authAttempts.set(details.requestId, n);
  if (n > 2) {
    setBadge("AUTH", "#ef4444");
    callback({ cancel: true });
    return;
  }
  callback({ authCredentials: { username: cred.username, password: cred.password } });
}

chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details || !details.isProxy) {
      callback({});
      return;
    }
    if (credCache) {
      resolveProxyAuth(details, credCache, callback);
      return;
    }
    chrome.storage.local.get(DEFAULT_CFG, (cfg) => {
      if (chrome.runtime.lastError) {
        callback({});
        return;
      }
      credCache = buildCredMap(cfg.proxies);
      resolveProxyAuth(details, credCache, callback);
    });
  },
  { urls: ["<all_urls>"] },
  ["asyncBlocking"]
);

chrome.webRequest.onCompleted.addListener((d) => authAttempts.delete(d.requestId), { urls: ["<all_urls>"] });
chrome.webRequest.onErrorOccurred.addListener((d) => authAttempts.delete(d.requestId), { urls: ["<all_urls>"] });

chrome.runtime.onInstalled.addListener(syncFromStorage);
chrome.runtime.onStartup.addListener(syncFromStorage);
chrome.storage.onChanged.addListener((_, area) => {
  if (area === "local") syncFromStorage();
});
chrome.proxy.onProxyError.addListener(() => {
  setBadge("ERR", "#f59e0b");
});
