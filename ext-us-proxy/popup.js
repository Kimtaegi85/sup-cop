"use strict";

const DEFAULT_CFG = {
  enabled: true,
  proxies: [],
};

const stEl = document.getElementById("st");
const listEl = document.getElementById("list");
const toggleBtn = document.getElementById("toggle");
const saveBtn = document.getElementById("save");
const msgEl = document.getElementById("msg");

let state = Object.assign({}, DEFAULT_CFG);
let ready = false;
toggleBtn.disabled = true;
saveBtn.disabled = true;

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
    if (parts.length === 2) [host, portStr] = parts;
    else if (parts.length >= 4) { host = parts[0]; portStr = parts[1]; username = parts[2]; password = parts.slice(3).join(":"); }
    else return null;
  }
  host = host.trim().toLowerCase();
  if (!isValidHost(host) || !/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (port < 1 || port > 65535) return null;
  return {
    host,
    port,
    hasAuth: !!(username || password),
    normalized: (username || password) ? `${host}:${port}:${username}:${password}` : `${host}:${port}`,
  };
}

function render() {
  const activeCount = (state.proxies || []).map(parseProxyEntry).filter(Boolean).length;
  stEl.textContent = state.enabled && activeCount ? "ACTIVE" : (state.enabled ? "EMPTY" : "OFF");
  stEl.style.color = state.enabled && activeCount ? "#34d399" : (state.enabled ? "#fbbf24" : "#94a3b8");
  toggleBtn.textContent = state.enabled ? "프록시 끄기" : "프록시 켜기";
  toggleBtn.className = state.enabled ? "off" : "on";
  listEl.value = (state.proxies || []).join("\n");
}

function parseList(raw) {
  return raw
    .split(/[\r\n]+/)
    .map((s) => parseProxyEntry(s))
    .filter(Boolean);
}

function checkControl() {
  chrome.proxy.settings.get({ incognito: false }, (details) => {
    if (chrome.runtime.lastError) {
      msgEl.textContent = "프록시 상태 조회 오류: " + chrome.runtime.lastError.message;
      return;
    }
    const loc = details && details.levelOfControl;
    if (loc === "controlled_by_other_extensions" || loc === "not_controllable") {
      stEl.textContent = "BLOCKED";
      stEl.style.color = "#fbbf24";
      msgEl.textContent = "다른 확장/정책이 프록시를 제어 중 (" + loc + ")";
    }
  });
}

chrome.storage.local.get(DEFAULT_CFG, (cfg) => {
  if (chrome.runtime.lastError) {
    msgEl.textContent = "설정 불러오기 오류: " + chrome.runtime.lastError.message;
    return;
  }
  state = Object.assign({}, DEFAULT_CFG, cfg);
  ready = true;
  toggleBtn.disabled = false;
  saveBtn.disabled = false;
  render();
  checkControl();
});

toggleBtn.onclick = () => {
  if (!ready) return;
  state.enabled = !state.enabled;
  chrome.storage.local.set(state, () => {
    if (chrome.runtime.lastError) {
      msgEl.textContent = "저장 오류: " + chrome.runtime.lastError.message;
      return;
    }
    render();
    msgEl.textContent = state.enabled ? "US 분할 프록시 켜짐 (실패 시 차폐)" : "직결(OFF) 전환됨";
    checkControl();
  });
};

saveBtn.onclick = () => {
  if (!ready) return;
  const parsed = parseList(listEl.value);
  if (!parsed.length) {
    msgEl.textContent = "유효한 host:port 또는 host:port:user:pass 를 1개 이상 입력하세요";
    return;
  }
  const authN = parsed.filter((p) => p.hasAuth).length;
  state.proxies = parsed.map((p) => p.normalized);
  state.enabled = true;
  chrome.storage.local.set(state, () => {
    if (chrome.runtime.lastError) {
      msgEl.textContent = "저장 오류: " + chrome.runtime.lastError.message;
      return;
    }
    render();
    msgEl.textContent = `적용 완료 (${parsed.length}개${authN ? `, 자동인증 ${authN}개` : ""} · supreme+hcaptcha)`;
    checkControl();
  });
};
