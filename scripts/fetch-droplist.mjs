// drops.gg 주차 드랍리스트 + SupremeCommunity EU 선행 실측(정확한 상품명·색상·품절속도)을
// droplist.json 에 함께 저장한다. GitHub Actions(droplist.yml)에서 매시간 자동 실행.
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
const SEASON = "fw26";

async function getInfo(url, timeoutMs = 10000) {
  try {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
      },
    });
    const text = await r.text();
    return { ok: r.ok, status: r.status, text };
  } catch (e) {
    return { ok: false, status: 0, text: "", err: e?.message || "fetch error" };
  }
}

async function get(url, timeoutMs = 10000) {
  const r = await getInfo(url, timeoutMs);
  return r.ok ? r.text : null;
}

function parseItems(html) {
  if (!html) return [];
  const out = [];
  const re = /<a class="item-card-img-wrap" href="([^"]+)"[\s\S]{0,4000}?alt="([^"]*)"[\s\S]{0,4000}?src="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const name = m[2].trim();
    if (!name) continue;
    out.push({ name, href: m[1], img: m[3] });
  }
  return out;
}

/* eu-parse */
function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&#x27;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, "-")
    .replace(/&reg;/gi, "®")
    .replace(/&trade;/gi, "™")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = Number(d);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function parseTimeSec(label) {
  const s = String(label || "").trim();
  let sec = 0;
  const hh = s.match(/(\d+)\s*h/i);
  const mm = s.match(/(\d+)\s*m/i);
  const ss = s.match(/(\d+)\s*s/i);
  if (hh) sec += Number(hh[1]) * 3600;
  if (mm) sec += Number(mm[1]) * 60;
  if (ss) sec += Number(ss[1]);
  return sec || 99999;
}

function euKwOf(name, color) {
  const tok = (s) => String(s || "").replace(/[®™]/g, "").trim().toLowerCase().split(/[\s/]+/).filter(Boolean);
  const seen = new Set();
  const toks = [];
  for (const w of [...tok(name).slice(0, 12), ...tok(color)]) {
    if (seen.has(w)) continue;
    seen.add(w);
    toks.push(w);
  }
  return toks.join("|");
}

function parseEuSellout(html) {
  if (!html) return [];
  const chunks = html.split('<div class="st-row"').slice(1);
  const byKey = new Map();
  for (const ch of chunks) {
    const seg = ch.slice(0, 2200);
    const nameM = seg.match(/<span class="st-row-name">([^<]+)<\/span>/);
    if (!nameM) continue;
    const name = decodeEntities(nameM[1]);
    if (!name) continue;
    const metaM = seg.match(/<span class="st-row-meta">[\s\S]*?<span>([^<]*)<\/span>[\s\S]*?<span>([^<]*)<\/span>/);
    const color = metaM ? decodeEntities(metaM[1]) : "";
    const size = metaM ? decodeEntities(metaM[2]) : "";
    const timeM = seg.match(/<span class="time-badge[^"]*">([^<]+)<\/span>/);
    const time = timeM ? decodeEntities(timeM[1]) : "";
    const sec = parseTimeSec(time);
    const imgM = seg.match(/<img[^>]+src="(https:\/\/[^"]+)"/);
    const img = imgM ? imgM[1] : "";

    const key = `${name.toLowerCase()}||${color.toLowerCase()}`;
    let rec = byKey.get(key);
    if (!rec) {
      rec = { name, color, img, fastest: time, fastestSec: sec, sizes: [], kw: euKwOf(name, color) };
      byKey.set(key, rec);
    }
    if (sec < rec.fastestSec) {
      rec.fastestSec = sec;
      rec.fastest = time;
    }
    if (size && !rec.sizes.some((x) => x.size === size)) {
      rec.sizes.push({ size, time, sec });
    }
  }
  const items = [...byKey.values()].map((rec) => {
    rec.sizes.sort((a, b) => a.sec - b.sec);
    return {
      name: rec.name,
      color: rec.color,
      img: rec.img,
      fastest: rec.fastest,
      fastestSec: rec.fastestSec,
      sizes: rec.sizes.slice(0, 8).map(({ size, time }) => ({ size, time })),
      kw: rec.kw,
    };
  });
  items.sort((a, b) => a.fastestSec - b.fastestSec || a.name.localeCompare(b.name));
  return items;
}

function seasonSlugOf(code) {
  const m = String(code || "").toLowerCase().match(/^(fw|ss)(\d{2})$/);
  if (!m) return "fall-winter2026";
  return (m[1] === "fw" ? "fall-winter" : "spring-summer") + "20" + m[2];
}

async function fetchEuDrop(seasonCode) {
  const slug = seasonSlugOf(seasonCode);
  const idxUrl = `https://www.supremecommunity.com/season/${slug}/times/eu/`;
  const idx = await getInfo(idxUrl);
  if (!idx.ok) return { data: null, err: `idx HTTP ${idx.status || idx.err}` };
  const re = new RegExp(`/season/${slug}/times/eu/(\\d{4}-\\d{2}-\\d{2})/`, "g");
  const dates = [...new Set([...idx.text.matchAll(re)].map((m) => m[1]))].sort().reverse();
  if (!dates.length) return { data: null, err: "idx no dates" };
  const latest = dates[0];
  const det = await getInfo(`https://www.supremecommunity.com/season/${slug}/times/eu/${latest}/`);
  if (!det.ok) return { data: null, err: `det HTTP ${det.status || det.err}` };
  const items = parseEuSellout(det.text);
  if (!items.length) return { data: null, err: "det 0 items" };
  return {
    data: {
      season: slug,
      date: latest,
      updated: new Date().toISOString(),
      source: "supremecommunity-eu",
      items,
    },
    err: null,
  };
}

async function main() {
  const index = await get("https://drops.gg/droplist");
  const weeks = index
    ? [...new Set([...index.matchAll(new RegExp(`/${SEASON}/week-(\\d+)`, "g"))].map((m) => +m[1]))].sort((a, b) => b - a)
    : [];
  const top = weeks.length ? weeks[0] + 1 : 12;

  let chosen = null;
  for (const w of [top, top - 1, top - 2]) {
    if (w < 1) continue;
    const html = await get(`https://drops.gg/${SEASON}/week-${w}`);
    const items = parseItems(html);
    if (items.length) { chosen = { week: w, items }; break; }
  }

  const prev = JSON.parse(await fs.readFile("droplist.json", "utf8").catch(() => "null"));
  const euRes = await fetchEuDrop(SEASON);
  const euFresh = euRes.data;
  let euDrop = euFresh || prev?.euDrop || null;
  if (euFresh && prev?.euDrop && euFresh.date === prev.euDrop.date && Array.isArray(prev.euDrop.items) && euFresh.items.length < prev.euDrop.items.length) {
    const seen = new Set(euFresh.items.map((it) => `${it.name.toLowerCase()}||${(it.color || "").toLowerCase()}`));
    const merged = [...euFresh.items];
    for (const oldIt of prev.euDrop.items) {
      const k = `${String(oldIt.name || "").toLowerCase()}||${String(oldIt.color || "").toLowerCase()}`;
      if (!seen.has(k)) { seen.add(k); merged.push(oldIt); }
    }
    merged.sort((a, b) => (a.fastestSec || 99999) - (b.fastestSec || 99999) || String(a.name || "").localeCompare(String(b.name || "")));
    euDrop = Object.assign({}, euFresh, { items: merged });
  }

  const now = {
    season: SEASON,
    week: chosen ? chosen.week : (prev?.week ?? 0),
    upcoming: !!(chosen && weeks.length && chosen.week === top),
    updated: new Date().toISOString(),
    source: "drops.gg",
    items: chosen ? chosen.items : (prev?.items ?? []),
    euDrop,
  };

  const sameItems = prev && JSON.stringify(prev.items) === JSON.stringify(now.items) && prev.week === now.week;
  const sameEu = prev && prev.euDrop?.date === now.euDrop?.date &&
    JSON.stringify(prev.euDrop?.items || []) === JSON.stringify(now.euDrop?.items || []);
  if (sameItems && sameEu) {
    now.updated = prev.updated;
    if (now.euDrop && prev.euDrop?.updated) now.euDrop.updated = prev.euDrop.updated;
  } else if (sameEu && now.euDrop && prev?.euDrop?.updated) {
    now.euDrop.updated = prev.euDrop.updated;
  }

  await fs.writeFile("droplist.json", JSON.stringify(now, null, 1));
  const euMode = euFresh ? "live" : `cached(${euRes.err || "err"})`;
  console.log(`${now.week}주차 / drops.gg ${now.items.length}개 / EU ${now.euDrop ? `${now.euDrop.date} (${now.euDrop.items.length}개, ${euMode})` : `없음(${euRes.err})`}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
