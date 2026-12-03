#!/usr/bin/env node
// 드랍 직전(목 23:50 KST) 원클릭 자동 사전 준비:
// 1) EU 실명 최신화 (scripts/sync-eu-and-push.sh)
// 2) 새 랜덤 -sid- + -ttl-120m 미국 모바일(NY) + 레지덴셜(백업) 후보를 check-us-proxy.mjs 로 실측
// 3) 통과한 최적 2줄을 ego-browser 의 ext-us-proxy 에 자동 저장
// 4) 대시보드 열기 -> 북미(US) -> EU 갱신(당일 실명 1순위 반영) -> Pre-Sync(syncOnly, ARM 안 함)
// 5) PayPal 로그인 탭만 딱 열어두고 종료 (결제/로그인/ARM 은 절대 자동 실행 안 함)
//
// 실행:
//   node scripts/prep-drop-night.mjs             (전체 자동 준비)
//   node scripts/prep-drop-night.mjs --dry-run   (프록시 실측만 확인, 브라우저 미조작)
import { execFileSync, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CFG_PATH = path.join(os.homedir(), ".sup-cop-proxy.json");
const DRY_RUN = process.argv.includes("--dry-run");
const SKIP_EU = process.argv.includes("--skip-eu");

const ts = () => new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false });
const log = (m) => console.log(`[${ts()}] ${m}`);

function randSid() {
  return crypto.randomBytes(4).toString("hex");
}

function buildLine(entry, gwOverride, ttl) {
  const gw = gwOverride || entry.gateway;
  const user = `${entry.userPrefix}-sid-${randSid()}-ttl-${ttl}`;
  return `${gw}:${entry.port}:${user}:${entry.password}`;
}

function parseCheckLine(line) {
  const ok = line.startsWith("[PASS]");
  const warmM = line.match(/warmShop=(\d+)ms/);
  const cartM = line.match(/cart=(\d+)ms/);
  const mobM = line.match(/mobile=(true|false)/);
  const hostM = line.match(/hosting=(true|false)/);
  return {
    ok,
    warmMs: warmM ? Number(warmM[1]) : 99999,
    cartMs: cartM ? Number(cartM[1]) : 99999,
    mobile: mobM ? mobM[1] === "true" : false,
    hosting: hostM ? hostM[1] === "true" : false,
    summary: line.trim(),
  };
}

function benchOne(proxyLine) {
  try {
    const out = execFileSync(process.execPath, [path.join(REPO, "scripts/check-us-proxy.mjs"), proxyLine], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 35000,
    });
    const row = out.split(/\r?\n/).find((l) => /^\[(PASS|FAIL)\]/.test(l)) || "";
    return Object.assign(parseCheckLine(row), { proxyLine });
  } catch (e) {
    const out = String(e.stdout || e.stderr || "");
    const row = out.split(/\r?\n/).find((l) => /^\[(PASS|FAIL)\]/.test(l)) || "[FAIL] error";
    return Object.assign(parseCheckLine(row), { proxyLine });
  }
}

if (!fs.existsSync(CFG_PATH)) {
  console.error(`로컬 프록시 설정 파일이 없습니다: ${CFG_PATH}`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(CFG_PATH, "utf8"));
const ttl = cfg.ttl || "120m";

log("드랍 사전 자동 준비 시작" + (DRY_RUN ? " (--dry-run)" : ""));

// 1. EU 실명 최신화 (잠들었던 맥이 방금 깨어났을 경우 대비)
if (!SKIP_EU && !DRY_RUN) {
  try {
    const euOut = execFileSync("/bin/bash", [path.join(REPO, "scripts/sync-eu-and-push.sh")], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 45000,
    });
    for (const l of euOut.trim().split(/\r?\n/).slice(-3)) log("EU: " + l);
  } catch (e) {
    log("EU sync 경고(계속 진행): " + (e.message || "").slice(0, 120));
  }
}

// 2. 새 120분 Sticky 세션 생성 + 실측 (Mobile 1회 체크 → 407 시 스킵, Residential v2us 5후보 + v2 1후보 중 최속 2줄 선별)
const mobResults = [];
if (cfg.mobile && !cfg.skipMobile) {
  const rMob = benchOne(buildLine(cfg.mobile, null, ttl));
  log("Mobile#1: " + rMob.summary);
  mobResults.push(rMob);
  if (rMob.ok && !DRY_RUN) {
    const rMob2 = benchOne(buildLine(cfg.mobile, null, ttl));
    log("Mobile#2: " + rMob2.summary);
    mobResults.push(rMob2);
  }
}
const bestMob = mobResults
  .filter((r) => r.ok && !r.hosting)
  .sort((a, b) => (Number(b.mobile) - Number(a.mobile)) || (a.warmMs - b.warmMs))[0]
  || mobResults.find((r) => r.ok)
  || null;

const resiCands = [];
const primaryGw = cfg.residential.fallbackGateway || "v2us.proxyempire.io";
const v2usCount = DRY_RUN ? 2 : 7;
for (let i = 0; i < v2usCount; i++) {
  const res = benchOne(buildLine(cfg.residential, primaryGw, ttl));
  log("Resi-US#" + (i + 1) + ": " + res.summary);
  resiCands.push(res);
}
const resiBackup = benchOne(buildLine(cfg.residential, cfg.residential.gateway, ttl));
log("Resi-GW: " + resiBackup.summary);
resiCands.push(resiBackup);

const goodResi = resiCands
  .filter((r) => r.ok)
  .sort((a, b) => (Number(a.hosting) - Number(b.hosting)) || (a.warmMs - b.warmMs) || (a.cartMs - b.cartMs));

const chosen = [];
if (bestMob) chosen.push(bestMob.proxyLine);
for (const r of goodResi) {
  if (chosen.length >= 2) break;
  chosen.push(r.proxyLine);
}

if (!chosen.length) {
  console.error("통과한 US 프록시가 없습니다! ProxyEmpire 잔여 트래픽을 확인하세요.");
  process.exit(1);
}
log(`최종 프록시 ${chosen.length}개 확정 (TTL=${ttl})`);

if (DRY_RUN) {
  log("dry-run 완료 — 브라우저 미조작");
  process.exit(0);
}

// 3. ego-browser 자동 세팅: ext-us-proxy 저장 + 대시보드 US 전환/EU 갱신/Pre-Sync + PayPal 로그인 탭 대기
const oldBuild = execSync("git show 09b199d:scripts/build-panel.mjs", { cwd: REPO, encoding: "utf8" });
const pwM = oldBuild.match(/process\.env\.COP_PW \|\| "([^"]+)"/);
if (!pwM) throw new Error("panel password lookup failed");
const panelPw = pwM[1];

// ego-browser nodejs 는 stdin 으로 스크립트를 받으며, 비밀번호/프록시 크레덴셜은 stdout 에 절대 출력하지 않음
const egoScript = `
const EXT_ID = ${JSON.stringify(cfg.extId || "pgiamlcgimiclkngodaanghjjafcfebj")};
const PROXY_TEXT = ${JSON.stringify(chosen.join("\n"))};
const PANEL_PW = ${JSON.stringify(panelPw)};

const task = await taskSpace("drop-night-prep");
const pDash = task.page("p1");

// 3a. ext-us-proxy 저장·적용
await pDash.goto("chrome-extension://" + EXT_ID + "/popup.html");
await pDash.waitForFunction(() => !document.getElementById("save")?.disabled, undefined, { timeout: 6000 });
await pDash.evaluate((val) => {
  document.getElementById("list").value = val;
  document.getElementById("save").click();
}, PROXY_TEXT);
await pDash.waitForTimeout(800);
const extSt = await pDash.evaluate(() => ({
  st: document.getElementById("st")?.textContent,
  msg: document.getElementById("msg")?.textContent,
}));

// 3b. 대시보드 열기 -> 잠금 해제 -> 북미(US) -> EU 갱신 -> Pre-Sync (syncOnly, ARM 절대 안 함)
await pDash.goto("https://kimtaegi85.github.io/sup-cop/?t=" + Date.now());
await pDash.waitForTimeout(1000);
if (await pDash.evaluate(() => !!document.getElementById("pw"))) {
  await pDash.fill("#pw", PANEL_PW);
  await pDash.click("#go", { label: "Unlock dashboard" });
  await pDash.waitForSelector("#mUS", { state: "visible", timeout: 10000 });
}
await pDash.waitForTimeout(1000);
await pDash.click("#mUS", { label: "Switch to US market" });
await pDash.waitForFunction(() => /US 직결|KR 우회|US 불통/.test(document.getElementById("geo")?.textContent || ""), undefined, { timeout: 15000 }).catch(() => {});
await pDash.waitForTimeout(1500);
await pDash.click("#btnEuRefresh", { label: "Refresh EU droplist" });
await pDash.waitForTimeout(1500);
await pDash.click("#btnPreSync", { label: "Pre-Sync US store cache" });
await pDash.waitForFunction(() => [...document.querySelectorAll("#log > div")].some((d) => /스토어 캐시 동기화 완료 \\(US/.test(d.textContent)), undefined, { timeout: 15000 }).catch(() => {});
await pDash.waitForTimeout(800);

const summary = await pDash.evaluate(() => ({
  build: document.getElementById("buildVerBadge")?.textContent?.trim(),
  geo: document.getElementById("geo")?.textContent?.trim(),
  eu: document.getElementById("euDropBadge")?.textContent?.trim(),
  targets: (document.getElementById("targets")?.value || "").split("\\n").map((s) => s.trim()).filter(Boolean),
  cards: [...document.querySelectorAll("#cop-cockpit .pf-card")].map((c) => c.id + ":" + (c.classList.contains("ok") ? "OK" : "WARN") + "(" + (c.querySelector(".pf-val")?.textContent?.trim() || "") + ")"),
}));

// 3c. PayPal 로그인 탭 미리 열어두고 두 탭(대시보드 + PayPal) 모두 태기에게 넘김
const pPay = await task.newPage();
await pPay.goto("https://www.paypal.com/signin");
await pPay.waitForTimeout(800);
await task.finish({ keep: ["p1", pPay.label] });
console.log(JSON.stringify({ extSt, summary }, null, 2));
`;

const egoBin = fs.existsSync("/Users/kimsmac/.local/bin/ego-browser")
  ? "/Users/kimsmac/.local/bin/ego-browser"
  : "ego-browser";

const egoOut = execFileSync(egoBin, ["nodejs"], {
  input: egoScript,
  encoding: "utf8",
  timeout: 60000,
});
log("ego-browser 세팅 완료:\n" + egoOut.trim());
log("남은 수동 3단계: ① 열린 PayPal 탭 로그인 → ② 대시보드 '2. 세션 확인' GREEN 확인 → ③ 00:54 ARM 클릭");
