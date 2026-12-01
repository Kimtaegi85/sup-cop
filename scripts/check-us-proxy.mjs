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

function validProxy(s) {
  const m = String(s || "").trim().match(/^(?:https?:\/\/)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/);
  if (!m) return null;
  for (let i = 1; i <= 4; i++) {
    const oct = Number(m[i]);
    if (oct < 0 || oct > 255) return null;
  }
  const ip = `${m[1]}.${m[2]}.${m[3]}.${m[4]}`;
  if (ip.startsWith("127.")) return null;
  const port = Number(m[5]);
  return port >= 1 && port <= 65535 ? `${ip}:${port}` : null;
}

function readPacProxies() {
  try {
    const pac = fs.readFileSync(new URL("../cop-split.pac", import.meta.url), "utf8");
    const out = new Set();
    for (const m of pac.matchAll(/PROXY\s+(\d+\.\d+\.\d+\.\d+:\d+)/g)) {
      const v = validProxy(m[1]);
      if (v) out.add(v);
    }
    return [...out];
  } catch {
    return [];
  }
}

function openTunnel(proxy, timeoutMs) {
  return new Promise((resolve, reject) => {
    const [pHost, pPort] = proxy.split(":");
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
    const sock = net.connect(Number(pPort), pHost);
    sock.on("error", (e) => fail(e.code || e.message));
    sock.on("close", () => fail("closed"));
    sock.on("connect", () => sock.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`));
    let hdr = "";
    const onH = (c) => {
      hdr += c.toString("latin1");
      if (!hdr.includes("\r\n\r\n")) return;
      sock.off("data", onH);
      if (!/^HTTP\/1\.[01] 200\b/.test(hdr.slice(0, hdr.indexOf("\r\n")))) return fail("connect-deny");
      const connMs = Math.round(performance.now() - t0);
      const ts = tls.connect({ socket: sock, servername: HOST });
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

async function geoOf(ip) {
  try {
    const r = await fetch(`http://ip-api.com/json/${ip}?fields=region,city,org,isp,hosting`, { signal: AbortSignal.timeout(4000) });
    if (r.ok) return await r.json();
  } catch {}
  return {};
}

let targets = readPacProxies();
if (SCAN) {
  const feeds = [
    "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/US/data.txt",
    "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/https.txt",
    "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=us&protocol=http&proxy_format=ipport&format=text&timeout=4000",
  ];
  const pool = new Set(targets);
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
  targets = [...byIp.values()].slice(0, 8);
  console.log(`스캔 후보 ${list.length}개 → US /meta.json 생존 고유 IP ${byIp.size}개 (상위 ${targets.length}개 정밀 측정)`);
}

if (!targets.length) {
  console.error("점검할 프록시가 없습니다.");
  process.exit(1);
}

const rows = [];
for (const p of targets) {
  const res = await benchKeepAlive(p);
  const g = await geoOf(p.split(":")[0]);
  rows.push(Object.assign(res, { loc: `${g.region || "?"}/${g.city || "?"}`, hosting: g.hosting, org: g.org || g.isp || "?" }));
}
rows.sort((a, b) => (Number(b.ok) - Number(a.ok)) || ((a.warmMed || 99999) - (b.warmMed || 99999)));
for (const r of rows) {
  const tag = r.ok ? "PASS" : "FAIL";
  const detail = r.ok
    ? `conn=${r.connMs}ms warmShop=${r.warmMed}ms(±${r.jitter}ms) cart=${r.cartMs}ms chk302=${r.chkMs}ms`
    : `err=${r.err || "check-failed"}`;
  console.log(`[${tag}] ${r.proxy} | ${detail} | ${r.loc} | hosting=${r.hosting} | ${r.org}`);
}
const passed = rows.filter((r) => r.ok);
if (!passed.length) {
  console.error("살아있는 US 프록시 없음 — --scan 으로 재탐색하거나 VPN 사용");
  process.exit(1);
}
if (SCAN) {
  console.log("\n추천 cop-split.pac 라우트:\n  " + passed.slice(0, 2).map((r) => "PROXY " + r.proxy).join("; ") + "; PROXY 127.0.0.1:9");
}
