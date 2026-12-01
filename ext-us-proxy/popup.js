"use strict";

const DEFAULT_CFG = {
  enabled: true,
  proxies: ["137.31.55.10:9443", "137.31.55.11:9443"],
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

function render() {
  stEl.textContent = state.enabled ? "ACTIVE" : "OFF";
  stEl.style.color = state.enabled ? "#34d399" : "#94a3b8";
  toggleBtn.textContent = state.enabled ? "프록시 끄기" : "프록시 켜기";
  toggleBtn.className = state.enabled ? "off" : "on";
  listEl.value = (state.proxies || []).join("\n");
}

function parseList(raw) {
  return raw
    .split(/[\r\n,;\s]+/)
    .map((s) => s.trim())
    .filter(isValidProxy);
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
  const list = parseList(listEl.value);
  if (!list.length) {
    msgEl.textContent = "유효한 IPv4:포트 (0..255 / 1..65535) 를 1개 이상 입력하세요";
    return;
  }
  state.proxies = list;
  state.enabled = true;
  chrome.storage.local.set(state, () => {
    if (chrome.runtime.lastError) {
      msgEl.textContent = "저장 오류: " + chrome.runtime.lastError.message;
      return;
    }
    render();
    msgEl.textContent = `적용 완료 (${list.length}개 · us.supreme.com 전용)`;
    checkControl();
  });
};
