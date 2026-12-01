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
    .filter((s) => /^\d+\.\d+\.\d+\.\d+:\d+$/.test(s));
}

chrome.storage.local.get(DEFAULT_CFG, (cfg) => {
  state = Object.assign({}, DEFAULT_CFG, cfg);
  render();
});

toggleBtn.onclick = () => {
  state.enabled = !state.enabled;
  chrome.storage.local.set(state, () => {
    render();
    msgEl.textContent = state.enabled ? "US 분할 프록시 켜짐" : "직결(OFF) 전환됨";
  });
};

saveBtn.onclick = () => {
  const list = parseList(listEl.value);
  if (!list.length) {
    msgEl.textContent = "ip:port 형식으로 1개 이상 입력하세요";
    return;
  }
  state.proxies = list;
  state.enabled = true;
  chrome.storage.local.set(state, () => {
    render();
    msgEl.textContent = `적용 완료 (${list.length}개 · us.supreme.com 전용)`;
  });
};
