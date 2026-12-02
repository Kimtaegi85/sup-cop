// cop-split.pac US 프록시 생존·Keep-Alive 지연·지터·/cart.js·/checkout 실측 점검
// 실행:
//   node scripts/check-us-proxy.mjs          (cop-split.pac 현재 후보만 빠르게 점검)
//   node scripts/check-us-proxy.mjs --scan   (공개 US 프록시 피드에서 새 후보 탐색 + 상위 벤치마크)
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";

const SCAN = process.argv.includes("--scan");
const HOST = "us.supreme.com";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

function parseProxySpec(s) {
  let raw = String(s || "").trim().replace(/^(?:https?|socks5h?):\/\//i, "");
  if (!raw) return null;
  let host = "", portStr = "", username = "", password = "";
  if (raw.includes("@")) {
    const at = raw.lastIndexOf("@");
    const auth = raw.slice(0, at);
    const hp = raw.slice(at + 1);
    const col = hp.lastIndexOf(":");
    if (col <= 0) return null;
    host = hp.slice(0, col);
    portStr = hp.slice(col + 1);
    const ac = auth.indexOf(":");
    if (ac >= 0) { username = auth.slice(0, ac); password = auth.slice(ac + 1); }
    else username = auth;
  } else {
    const parts = raw.split(":");
    if (parts.length === 2) [host, portStr] = parts;
    else if (parts.length >= 4) { host = parts[0]; portStr = parts[1]; username = parts[2]; password = parts.slice(3).join(":"); }
    else return null;
  }
  host = host.trim().toLowerCase();
  if (!host || host === "localhost" || host.startsWith("127.") || !/^\d{1,5}$/.test(portStr)) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const octs = host.split(".").map(Number);
    if (!octs.every((n) => n >= 0 && n <= 255) || octs[0] === 0) return null;
  } else if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    return null;
  }
  const port = Number(portStr);
  if (port < 1 || port > 65535) return null;
  const label = `${host}:${port}${username || password ? " (auth)" : ""}`;
  return { host, port, username, password, label };
}

function validProxy(s) {
  const p = parseProxySpec(s);
  return p && !p.username && !p.password && /^\d+\.\d+\.\d+\.\d+$/.test(p.host) ? `${p.host}:${p.port}` : null;
}

function readPacProxies() {
  try {
    const pac = fs.readFileSync(new URL("../cop-split.pac", import.meta.url), "utf8");
    const out = new Set();
    for (const m of pac.matchAll(/PROXY\s+([a-zA-Z0-9.-]+:\d+)/g)) {
      const p = parseProxySpec(m[1]);
      if (p) out.add(`${p.host}:${p.port}`);
    }
    return [...out];
  } catch {
    return [];
  }
}

function openTunnel(proxy, timeoutMs, targetHost = HOST) {
  return new Promise((resolve, reject) => {
    const spec = typeof proxy === "string" ? parseProxySpec(proxy) : proxy;
    if (!spec) return reject(new Error("invalid-proxy"));
    const t0 = performance.now();
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const timer = setTimeout(() => fail("timeout"), timeoutMs);
    const sock = net.connect(spec.port, spec.host);
    sock.on("error", (e) => fail(e.code || e.message));
    sock.on("close", () => fail("closed"));
    sock.on("connect", () => {
      const authHdr = (spec.username || spec.password)
        ? `Proxy-Authorization: Basic ${Buffer.from(`${spec.username}:${spec.password}`).toString("base64")}\r\n`
        : "";
      sock.write(`CONNECT ${targetHost}:443 HTTP/1.1\r\nHost: ${targetHost}:443\r\n${authHdr}\r\n`);
    });
    let hdr = "";
    const onH = (c) => {
      hdr += c.toString("latin1");
      if (!hdr.includes("\r\n\r\n")) return;
      sock.off("data", onH);
      const statusLine = hdr.slice(0, hdr.indexOf("\r\n"));
      if (/^HTTP\/1\.[01] 407\b/.test(statusLine)) return fail("auth-407");
      if (!/^HTTP\/1\.[01] 200\b/.test(statusLine)) return fail("connect-deny");
      const connMs = Math.round(performance.now() - t0);
      const ts = tls.connect({ socket: sock, servername: targetHost });
      ts.on("error", (e) => fail("tls:" + (e.code || e.message)));
      ts.on("close", () => fail("tls-closed"));
      ts.once("secureConnect", () => {
        if (done) { try { ts.destroy(); } catch {} return; }
        done = true;
        clearTimeout(timer);
        resolve({ socket: ts, connMs });
      });
    };
    sock.on("data", onH);
  });
}

function httpsGet(agent, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = https.request({
      host: HOST, path, method: "GET", agent, timeout: timeoutMs,
      headers: { "user-agent": UA, "accept-encoding": "gzip", connection: "keep-alive" },
    }, (res) => {
      const chunks = [];
      let total = 0;
      res.on("data", (d) => { if (total < 1200000) chunks.push(d); total += d.length; });
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        let body = "";
        try {
          body = /gzip/i.test(res.headers["content-encoding"] || "")
            ? zlib.gunzipSync(raw).toString("utf8")
            : raw.toString("utf8");
        } catch { body = raw.toString("utf8"); }
        resolve({
          status: res.statusCode || 0,
          ms: Math.round(performance.now() - t0),
          cf: String(res.headers["cf-mitigated"] || ""),
          loc: String(res.headers.location || ""),
          body,
        });
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function quickMeta(proxy, timeoutMs = 3500) {
  const t0 = performance.now();
  const agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
  agent.createConnection = (_, cb) => {
    openTunnel(proxy, timeoutMs).then(({ socket }) => cb(null, socket), (err) => cb(err));
  };
  try {
    const r = await httpsGet(agent, "/meta.json", timeoutMs);
    const ok = r.status === 200 && r.body.includes('"ships_to_countries"') && r.body.includes('"US"');
    return { ok, metaMs: Math.round(performance.now() - t0) };
  } catch (e) {
    return { ok: false, err: e.message };
  } finally {
    agent.destroy();
  }
}

async function benchKeepAlive(proxy) {
  let connMs = 0;
  const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
  agent.createConnection = (_, cb) => {
    openTunnel(proxy, 5000).then(({ socket, connMs: cm }) => { connMs = cm; cb(null, socket); }, (err) => cb(err));
  };
  try {
    const r1 = await httpsGet(agent, "/pages/shop", 6000);
    const r2 = await httpsGet(agent, "/pages/shop", 6000);
    const r3 = await httpsGet(agent, "/pages/shop", 6000);
    const cart = await httpsGet(agent, "/cart.js", 4000);
    const chk = await httpsGet(agent, "/checkout", 4000);
    const warmMed = Math.round((r2.ms + r3.ms) / 2);
    const jitter = Math.abs(r3.ms - r2.ms);
    const ok = r1.status === 200 && r2.status === 200 && r3.status === 200 && r2.body.includes('id="products-json"') &&
      cart.status === 200 && !cart.cf && chk.status === 302 && chk.loc.includes("us.supreme.com/checkouts/") && !chk.cf;
    return { proxy, ok, connMs, shopMs: [r1.ms, r2.ms, r3.ms], warmMed, jitter, cartMs: cart.ms, chkMs: chk.ms };
  } catch (e) {
    return { proxy, ok: false, err: e.message };
  } finally {
    agent.destroy();
  }
}

async function exitIpOf(proxy) {
  const agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
  agent.createConnection = (_, cb) => {
    openTunnel(proxy, 5000, "api.ipify.org").then(({ socket }) => cb(null, socket), (err) => cb(err));
  };
  try {
    return await new Promise((resolve) => {
      const req = https.request({ host: "api.ipify.org", path: "/?format=text", method: "GET", agent, timeout: 4000 }, (res) => {
        let d = "";
        res.on("data", (c) => { d += c.toString("utf8"); });
        res.on("end", () => resolve(res.statusCode === 200 ? d.trim() : ""));
      });
      req.on("timeout", () => { req.destroy(); resolve(""); });
      req.on("error", () => resolve(""));
      req.end();
    });
  } catch {
    return "";
  } finally {
    agent.destroy();
  }
}

async function geoOf(ip) {
  try {
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(String(ip || ""))) return {};
    const r = await fetch(`http://ip-api.com/json/${ip}?fields=region,city,org,isp,hosting,mobile`, { signal: AbortSignal.timeout(4000) });
    if (r.ok) return await r.json();
  } catch {}
  return {};
}

const cliProxies = process.argv.slice(2).filter((a) => !a.startsWith("-")).map(parseProxySpec).filter(Boolean);
let targets = cliProxies.length ? cliProxies : readPacProxies().map(parseProxySpec).filter(Boolean);
if (SCAN && !cliProxies.length) {
  const feeds = [
    "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/US/data.txt",
    "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/https.txt",
    "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=us&protocol=http&proxy_format=ipport&format=text&timeout=4000",
  ];
  const pool = new Set(targets.map((p) => `${p.host}:${p.port}`));
  for (const u of feeds) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(7000) });
      if (!r.ok) continue;
      let n = 0;
      for (const l of (await r.text()).split(/\r?\n/)) {
        const v = validProxy(l);
        if (v && n < 150) { pool.add(v); n++; }
      }
    } catch {}
  }
  const list = [...pool];
  const alive = [];
  let idx = 0;
  await Promise.all(Array.from({ length: 40 }, async () => {
    while (idx < list.length) {
      const p = list[idx++];
      const r = await quickMeta(p, 3500);
      if (r.ok) alive.push({ proxy: p, metaMs: r.metaMs });
    }
  }));
  const byIp = new Map();
  for (const a of alive.sort((x, y) => x.metaMs - y.metaMs)) {
    const ip = a.proxy.split(":")[0];
    if (!byIp.has(ip)) byIp.set(ip, a.proxy);
  }
  targets = [...byIp.values()].slice(0, 8).map(parseProxySpec).filter(Boolean);
  console.log(`스캔 후보 ${list.length}개 → US /meta.json 생존 고유 IP ${byIp.size}개 (상위 ${targets.length}개 정밀 측정)`);
}

if (!targets.length) {
  console.error("점검할 프록시가 없습니다.");
  process.exit(1);
}

const rows = [];
for (const spec of targets) {
  const res = await benchKeepAlive(spec);
  const exitIp = res.ok ? (await exitIpOf(spec) || spec.host) : spec.host;
  const g = await geoOf(exitIp);
  rows.push(Object.assign(res, {
    label: spec.label,
    exitIp,
    loc: `${g.region || "?"}/${g.city || "?"}`,
    hosting: g.hosting,
    mobile: g.mobile,
    org: g.org || g.isp || "?",
  }));
}
rows.sort((a, b) => (Number(b.ok) - Number(a.ok)) || ((a.warmMed || 99999) - (b.warmMed || 99999)));
for (const r of rows) {
  const tag = r.ok ? "PASS" : "FAIL";
  const detail = r.ok
    ? `conn=${r.connMs}ms warmShop=${r.warmMed}ms(±${r.jitter}ms) cart=${r.cartMs}ms chk302=${r.chkMs}ms`
    : `err=${r.err || "check-failed"}`;
  const ipTag = r.exitIp && r.exitIp !== r.proxy.host ? ` exit=${r.exitIp}` : "";
  console.log(`[${tag}] ${r.label}${ipTag} | ${detail} | ${r.loc} | hosting=${r.hosting} mobile=${r.mobile} | ${r.org}`);
}
const passed = rows.filter((r) => r.ok);
if (!passed.length) {
  console.error("살아있는 US 프록시 없음 — --scan 으로 재탐색하거나 유료 모바일/레지덴셜 프록시 인자로 실행하세요");
  process.exit(1);
}
if (SCAN) {
  console.log("\n추천 cop-split.pac 라우트:\n  " + passed.slice(0, 2).map((r) => "PROXY " + r.proxy.host + ":" + r.proxy.port).join("; ") + "; PROXY 127.0.0.1:9");
}
