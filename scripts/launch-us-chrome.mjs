// US 슈프림 전용 격리 미니 Chrome 런처 (macOS / Windows 공용)
// - OS 시스템 프록시 전혀 안 건드림 (다른 앱·브라우저 인터넷 영향 0%)
// - 인메모리 data: PAC 으로 us.supreme.com / us-production.myshopify.com 만 US 프록시 경유, paypal.com 포함 나머지 100% DIRECT
// - 실행 전 살아있는 US 프록시 자동 검증 (죽었으면 --scan 자동 폴백), 전용 프로필(~/.sup-cop-chrome)로 AdGuard·CDP 간섭 제거
//
// 사용법:
//   node scripts/launch-us-chrome.mjs                  (프록시 실측 후 미니 크롬 실행)
//   node scripts/launch-us-chrome.mjs --no-check       (cop-split.pac 후보로 즉시 실행)
//   node scripts/launch-us-chrome.mjs --dry-run        (실행 없이 PAC/인자만 출력)
//   COP_US_PROXY="1.2.3.4:8080" node scripts/launch-us-chrome.mjs  (수동 프록시 지정)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const NO_CHECK = args.has("--no-check");
const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const PROFILE_DIR = process.env.COP_CHROME_DIR || path.join(os.homedir(), ".sup-cop-chrome");
const TM_EXT_ID = "dhdgffkkebhmkfjojejmpbldmpobfkfo";

function findChrome() {
  if (process.env.COP_CHROME_BIN && fs.existsSync(process.env.COP_CHROME_BIN)) return process.env.COP_CHROME_BIN;
  const cands = process.platform === "darwin"
    ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      ]
    : process.platform === "win32"
      ? [
          path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
        ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return cands.find((p) => p && fs.existsSync(p)) || null;
}

function readPacFallback() {
  const pac = fs.readFileSync(path.join(ROOT, "cop-split.pac"), "utf8");
  const out = [];
  for (const m of pac.matchAll(/PROXY\s+(\d+\.\d+\.\d+\.\d+:\d+)/g)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

function resolveLiveProxies() {
  if (process.env.COP_US_PROXY) {
    const list = process.env.COP_US_PROXY.split(/[,\s;]+/).map((s) => s.trim()).filter((s) => /^\d+\.\d+\.\d+\.\d+:\d+$/.test(s));
    if (list.length) {
      console.log("[proxy] 수동 지정 사용:", list.join(", "));
      return list;
    }
  }
  if (NO_CHECK) {
    const list = readPacFallback();
    console.log("[proxy] --no-check: cop-split.pac 후보 사용:", list.join(", "));
    return list;
  }
  const checker = path.join(ROOT, "scripts/check-us-proxy.mjs");
  const parsePass = (out) => {
    const list = [];
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^\[PASS\]\s+(\d+\.\d+\.\d+\.\d+:\d+)/);
      if (m && !list.includes(m[1])) list.push(m[1]);
    }
    return list;
  };
  try {
    console.log("[proxy] cop-split.pac US 프록시 생존/지연 점검 중...");
    const out = execFileSync(process.execPath, [checker], { encoding: "utf8" });
    process.stdout.write(out);
    const pass = parsePass(out);
    if (pass.length) return pass.slice(0, 2);
  } catch (e) {
    if (e.stdout) process.stdout.write(String(e.stdout));
    console.warn("[proxy] 기존 후보 전부 실패 — 공개 피드 자동 재탐색(--scan) 시도...");
  }
  try {
    const out = execFileSync(process.execPath, [checker, "--scan"], { encoding: "utf8" });
    process.stdout.write(out);
    const pass = parsePass(out);
    if (pass.length) return pass.slice(0, 2);
  } catch (e) {
    if (e.stdout) process.stdout.write(String(e.stdout));
  }
  throw new Error("살아있는 US 프록시를 못 찾았습니다. COP_US_PROXY='ip:port' 를 지정하거나 VPN을 사용하세요.");
}

function buildInlinePac(proxies) {
  const route = proxies.map((p) => `PROXY ${p}`).join("; ") + "; DIRECT";
  const js = [
    "function FindProxyForURL(url, host) {",
    '  if (host === "us.supreme.com" || dnsDomainIs(host, ".us.supreme.com") || host === "us-production.myshopify.com") {',
    `    return "${route}";`,
    "  }",
    '  return "DIRECT";',
    "}",
  ].join("\n");
  return { js, url: "data:application/x-ns-proxy-autoconfig;base64," + Buffer.from(js, "utf8").toString("base64") };
}

function warnIfMacSystemPacOn() {
  if (process.platform !== "darwin") return;
  try {
    const out = execFileSync("networksetup", ["-getautoproxyurl", "Wi-Fi"], { encoding: "utf8" });
    if (/Enabled:\s*Yes/i.test(out)) {
      console.warn("[주의] macOS Wi-Fi 시스템 PAC 이 켜져 있습니다. 전체 인터넷 멈춤 방지를 위해 끄는 것을 권장합니다:");
      console.warn('  networksetup -setautoproxystate "Wi-Fi" off');
    }
  } catch {}
}

const chrome = findChrome();
if (!chrome) {
  console.error("Chrome 실행 파일을 찾지 못했습니다. COP_CHROME_BIN 환경변수로 경로를 지정하세요.");
  process.exit(1);
}

warnIfMacSystemPacOn();
const proxies = resolveLiveProxies();
const pac = buildInlinePac(proxies);
const hasTm = fs.existsSync(path.join(PROFILE_DIR, "Default", "Extensions", TM_EXT_ID));

const startUrls = hasTm
  ? [
      "https://kimtaegi85.github.io/sup-cop/",
      "https://us.supreme.com/pages/shop",
      "https://www.paypal.com/signin",
    ]
  : [
      `https://chromewebstore.google.com/detail/tampermonkey/${TM_EXT_ID}`,
      "https://kimtaegi85.github.io/sup-cop/",
      "https://us.supreme.com/pages/shop",
      "https://www.paypal.com/signin",
    ];

const chromeArgs = [
  `--user-data-dir=${PROFILE_DIR}`,
  `--proxy-pac-url=${pac.url}`,
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--no-first-run",
  "--no-default-browser-check",
  ...startUrls,
];

console.log("\n[sup-cop US 미니 Chrome]");
console.log("  Chrome :", chrome);
console.log("  Profile:", PROFILE_DIR, hasTm ? "(Tampermonkey 설치됨)" : "(최초 1회 Tampermonkey 설치 필요)");
console.log("  US Proxy (us.supreme.com / us-production.myshopify.com 전용):", proxies.join(" -> "));
console.log("  나머지 (paypal.com · shop.supreme.com · 전체 인터넷): DIRECT");
if (!hasTm) {
  console.log("\n[최초 1회 세팅 안내]");
  console.log("  1) 열린 스토어 탭에서 Tampermonkey 설치 → chrome://extensions → Tampermonkey 세부정보 → '사용자 스크립트 허용' ON");
  console.log("  2) 아래 2개 URL 을 미니 Chrome 주소창에 순서대로 열어 설치:");
  console.log("     https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/supreme-cop.latest.user.js");
  console.log("     https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/panel-helper.user.js");
  console.log("  3) 열린 paypal.com/signin 일반 탭에서 먼저 PayPal 로그인해 두기 (AdGuard 없음)");
}

if (DRY_RUN) {
  console.log("\n[dry-run] PAC:\n" + pac.js);
  console.log("\n[dry-run] Args:", JSON.stringify(chromeArgs, null, 2));
  process.exit(0);
}

const child = spawn(chrome, chromeArgs, { detached: true, stdio: "ignore" });
child.unref();
console.log("\n미니 Chrome 실행 완료 (PID " + child.pid + ").");
