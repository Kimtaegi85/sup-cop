// sup-cop split routing (US only -> proxy, rest direct)
// 2026-12-01 실측 (node scripts/check-us-proxy.mjs):
//   137.31.55.10:9443 — CA/San Jose (ZSCALER, hosting:false), Keep-Alive /pages/shop 393ms(jitter 6ms), /cart.js 215ms, /checkout 302 OK
//   137.31.55.11:9443 — CA/San Jose (ZSCALER, hosting:false), Keep-Alive /pages/shop 398ms(jitter 2ms), /cart.js 223ms, /checkout 302 OK
// 드랍 30~60분 전 `node scripts/check-us-proxy.mjs` 로 생존 확인, 죽었으면 `--scan` 으로 재탐색한다.
function FindProxyForURL(url, host) {
  if (
    host === "us.supreme.com" ||
    dnsDomainIs(host, ".us.supreme.com") ||
    host === "us-production.myshopify.com" ||
    host === "hcaptcha.com" ||
    dnsDomainIs(host, ".hcaptcha.com") ||
    host === "challenges.cloudflare.com"
  ) {
    return "PROXY 137.31.55.10:9443; PROXY 137.31.55.11:9443; PROXY 127.0.0.1:9";
  }
  return "DIRECT";
}
