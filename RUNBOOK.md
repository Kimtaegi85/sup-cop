# RUNBOOK — 윈도우 상주 실행

평문 문서다. 이 PC에서 작업하는 사람/AI는 이 파일만 읽으면 된다.
(비밀번호 걸린 컨트롤 패널은 https://kimtaegi85.github.io/sup-cop/ — 비밀번호는 사용자에게 물어볼 것)

## 구조

- 패널(깃헙 페이지) = Cybersole 스타일 All-in-One Drop Mission Control 대시보드(4개 탭: `실전 대시보드`, `프로필 · 결제`, `드랍 · 카탈로그`, `원격 · 설정`). 페이로드는 AES-GCM 암호문
- 유저스크립트 = 실제 동작. 배포본은 `dist/supreme-cop.latest.user.js` (v4.9.0, Tampermonkey에 URL 설치). 스토어 탭 우하단에 카운트다운·Readiness(IP/Geo·Catalog·Profile)·`사전점검` HUD 제공
- 판넬 도우미 스크립트 = `dist/panel-helper.user.js` (v2.7.0, 체크아웃 팝업·새로고침 보존·프리셋 보존·휴대폰 원격 ARM·PayPal 세션 수동 확인)
- 이 PC = 크롬을 켜두는 실행기

## 최초 세팅 (1회)

1. Chrome 설치, Tampermonkey 설치, `chrome://extensions` → Tampermonkey "Allow User Scripts" 켜기 (Chrome 138+ 필수)
2. 유저스크립트 설치:
   `https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/supreme-cop.latest.user.js`
   `@match` 4줄(shop.supreme.com / us.supreme.com / us-production.myshopify.com / checkout.pci.shopifyinc.com) + `checkout.shopify.com` 확인
3. 도우미 설치: `https://raw.githubusercontent.com/Kimtaegi85/sup-cop/main/dist/panel-helper.user.js`
4. 크롬 바로가기 대상에 플래그:
   `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`
5. 전원 옵션: 절전/화면 끄기 사용 안 함. 자동 로그인 ON
6. 패널에서 배송지·카드 저장, 휴대폰 트리거 토큰 입력·저장

## 미국 스토어 (격리 미니 Chrome 권장 · 시스템 프록시 불필요)

macOS/Windows **시스템 전체 PAC**은 원격 PAC 재조회 지연·AdGuard 충돌 시 전체 인터넷이 멈추는 문제가 있다.
대신 **전용 격리 미니 Chrome(`~/.sup-cop-chrome`)**을 인메모리 `data:` PAC 으로 띄우면:
- OS 전체 인터넷·다른 브라우저·앱 영향 **0%** (시스템 Wi-Fi 프록시는 **꺼둠** 유지)
- `us.supreme.com` · `us-production.myshopify.com` 만 검증된 US 프록시 경유, **`paypal.com` 포함 나머지 100% 직결(DIRECT)**
- AdGuard·자동화(CDP) 간섭 없는 공식 Google Chrome 이라 PayPal 인간 증명 슬라이더 플래그 회피

```bash
# macOS / Windows 공용 (실행 전 프록시 자동 실측, 죽었으면 --scan 자동 폴백)
node scripts/launch-us-chrome.mjs
# macOS Finder 더블클릭: scripts/launch-us-chrome.command
# 유료/수동 프록시 지정 시:
COP_US_PROXY="1.2.3.4:8080" node scripts/launch-us-chrome.mjs
```

- **최초 1회만**: 미니 Chrome 에 Tampermonkey 설치 → `chrome://extensions` → `Allow User Scripts` ON → 두 `.user.js` 설치 → 함께 열린 일반 탭 `paypal.com/signin` 에서 먼저 PayPal 로그인해 둔 뒤 대시보드 `PayPal 세션 확인` 클릭.
- **드랍 30~60분 전 필수 점검**: `node scripts/check-us-proxy.mjs` (Keep-Alive `/pages/shop` + `/cart.js` + `/checkout` 302 실측). 죽었으면 `node scripts/check-us-proxy.mjs --scan` 으로 즉시 새 후보 탐색.
- 2026-12-01 실측 후보: `137.31.55.10:9443` / `137.31.55.11:9443` (CA/San Jose, Zscaler `hosting:false`, Keep-Alive `/pages/shop` 393~401ms, jitter 2~6ms, `/cart.js` 215ms, `/checkout` 302 정상).
- *(시스템 PAC을 쓸 경우에만)* macOS 해제: `networksetup -setautoproxystate "Wi-Fi" off` / Windows 해제: `Remove-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" AutoConfigURL`

## 드랍 절차 (매주 목요일)

- 드랍: 목요일 11:00 뉴욕 = **한국 금요일 01:00** (EU는 목요일 20:00 KST — 5시간 먼저 열리므로 정확한 상품명·색상 확인 가능)
- **드랍 직전 자동 사전 준비 (목요일 23:50 KST 자동 실행)**:
  - Mac `launchd`(`~/Library/LaunchAgents/com.taeki.sup-cop-drop-prep.plist`)가 매주 목요일 23:50 KST에 `scripts/prep-drop-night.mjs` 를 자동 실행한다(수동 실행: `scripts/prep-drop-night.command` 더블클릭 또는 `node scripts/prep-drop-night.mjs`).
  - 로컬 비공개 설정(`~/.sup-cop-proxy.json`, `chmod 600`, git 미커밋)을 읽어 새 120분 Sticky US Mobile + Residential 세션을 `check-us-proxy.mjs` 로 실측하고, `ego-browser` 의 `ext-us-proxy` 저장 → 대시보드 북미(US) 전환 → EU 당일 실명 갱신 → `Pre-Sync`(`syncOnly`, ARM 안 함) → PayPal 로그인 탭 오픈까지 한 번에 마친다.
  - 이후 태기는 **00:50 PayPal 로그인 → '2. 세션 확인' GREEN → 00:54 ARM → 01:00 hCaptcha & 최종 Pay**만 직접 처리한다.
- **실전 직전 올인원 사전점검 (Pre-Flight, 드랍 15~30분 전)**:
  1. 패널 `실전 대시보드` 상단 **`전체 사전점검`** 클릭 → 5개 카드(`네트워크·프록시 RTT`, `배송지·결제 캐시`, `PayPal 세션 캐시`, `스토어 탭 동기화`, `타깃·타이밍`)를 모두 GREEN 으로 맞춘다.
  2. **PayPal 세션 캐시 확인 (US)**: **`PayPal 세션 확인`** 클릭 → `paypal.com/myaccount/summary#cop-ppcheck` 팝업에서 `panel-helper` v2.7.0 이 URL 경로만 읽기 전용으로 확인해 로그인 상태를 패널(`cop.ppCache`)에 자동 기록하고 로그인됨이면 창을 닫는다. 로그인이 풀려 있으면 그 창에서 바로 로그인. 도우미 미설치 환경에서는 **`직접 확인 완료`** 수동 버튼 사용.
  3. **배송지·결제 스토어 캐시 사전 동기화 (Pre-Sync)**: **`배송지·결제 스토어 캐시 동기화`** 클릭 → 스토어 탭을 `syncOnly: true` 로 열어 프로필·결제·타깃·타이밍만 `localStorage` 에 미리 저장한다(**자동 ARM 및 폴링 절대 안 함**). 완료 시 패널(`cop.syncCache.<market>`)에 기록된다.
  4. **프로필 슬롯 & 백업**: `프로필 · 결제` 탭에서 마켓별 슬롯(예: `기본`, `배대지 DE`) 저장/전환 가능. JSON 백업 파일에는 주소·카드정보가 평문 포함되므로 로컬 보관만 하고 **절대 git 커밋 금지**.
  5. **스토어 탭 HUD `사전점검`**: 스토어 탭 우하단 HUD 의 **`사전점검`** 버튼으로 `/meta.json`(IP/Geo RTT)·`/pages/shop`(카탈로그)·`/cart.js`·프로필 8종을 읽기 전용으로 즉시 교차 확인 가능.
- 00:53~00:55 — 패널에서 감시 시작 또는 폰에서 원격 ARM
- 폴링은 드랍 전 **8초**(429 방지) → T-15초에 **0.9초**(Warm RTT 포함 ~1.3초 주기)로 자동 전환. 감지 직후 350ms로 담기·큐 진입하고, 체크아웃 제출만 최소 2.2초 체류 후 실행.
- **hCaptcha 체크포인트**: 너무 빨리 클릭하면 무한 루프에 걸리므로 2~3초 숨고르고 천천히 클릭. 3DS/PayPal/앱 승인 팝업은 사람이 처리.
- KR/US 를 같이 돌릴 때: `state.json` 은 `byMarket.KR` / `byMarket.US` 로 분리되어 있어 서로 덮어쓰지 않는다.
  패널의 시장 선택이 그대로 슬롯이 되므로, US를 켜려면 패널에서 북미를 고른 뒤 ARM
- 상주 대기 탭은 로드 직후 낡은 `arm:true` 를 무시한다(90초 지난 ts). 새 트리거는 그대로 먹는다
- 드랍 전 점검: 두 탭(또는 실행할 탭)에서 패널 로그에 `휴대폰 트리거 대기 시작` 이 뜨는지,
  폰 ARM 후 6초 안에 `휴대폰 트리거 수신 → ARM` 이 뜨는지 확인. 안 뜨면 토큰/시장 슬롯부터 본다

## 드랍 목록 수집 & EU 실측 자동 타깃 반영

- **Mac `launchd` 자동 수집 (주거지 IP, Cloudflare 403 없음)**:
  - SupremeCommunity 는 GitHub Actions / `r.jina.ai` 같은 데이터센터 IP 를 Cloudflare 403 으로 차단한다.
  - 대신 Mac 의 LaunchAgent(`~/Library/LaunchAgents/com.taeki.sup-cop-eu-sync.plist`)가 매주 **목요일 20:10 / 20:20 / 20:35 / 21:00 / 22:00 / 23:30 KST**(절전 후 깨어날 때도 미실행분 자동 실행)에 `scripts/sync-eu-and-push.sh` 를 실행한다.
  - 주거지 IP 에서 `node scripts/fetch-droplist.mjs` 를 돌려 `drops.gg` + SupremeCommunity EU 실측(`euDrop`: 정확한 Shopify 상품명·색상·품절속도)을 `droplist.json` 에 쓰고 변경 시 자동 커밋·푸시한다. 수동 즉시 실행: `bash scripts/sync-eu-and-push.sh`.
- **GitHub Actions 보조 수집**: `.github/workflows/droplist.yml` 은 매시간 `drops.gg` 주차 목록을 갱신하며, 기존 `euDrop` 을 보존한다.
- **대시보드 자동 1순위 반영 (`당일 EU 실명 자동 반영`)**:
  - 패널을 열거나 US 마켓 전환 / `Pre-Sync` / `ARM` 시 `raw.githubusercontent.com` 에서 최신 `droplist.json` 을 즉시 읽어 온다(Pages 배포 대기 없음).
  - `euDrop` 이 **당일(EU 드랍 기준 -12h ~ +30h)** 데이터면 내 US 타깃과 매칭되는 공식 EU 상품명+색상을 **1순위 줄로 자동 추가**한다(기존 폴백 키워드 줄 유지; 지난주 구데이터는 절대 자동 추가 안 함).
- 목록은 표시·사전 실명 보강용이다. 실전 감지는 스크립트가 `/pages/shop` 을 직접 폴링하므로 목록이 낡아도 기존 폴백 키워드로 드랍 자체는 정상 작동한다.

## 결제수단

- **KR = 카카오페이**: `#payment-tiles-More Payment Options` → kakao 타일 자동 선택. 카드 정보는 채우지 않음
- **US = PayPal**: PayPal 라디오 선택 시 메인 `#checkout-pay-button` 이 사라지고 하단 `PAY_WITH_PAYPAL-iframe` (`wallet=PAY_WITH_PAYPAL`, 내부 `button[aria-label="process payment"]`) 이 생긴다.
  스크립트가 상단 Express(`PAYPAL_EXPRESS-iframe`)가 아닌 하단 결제 iframe 에만 클릭을 지시하고 확인 신호를 받으면 종료한다.
  패널 MCP 체크아웃(`us-production.myshopify.com/checkouts/cn/...`)도 `#cop=` 해시와 `buyer` 로 프로필/결제정보를 전달해 자동입력한다.
  마지막 "Pay"는 PayPal 화면에서 사람이 누른다
- US 주소는 `countryCode=US` 확정 후 `#shippingAddressForm` 에 주(2자리 또는 풀네임)·ZIP(5자리)을 입력한다. 배송 옵션은 단일 Standard($10) 자동 확정 감지 시 대기 없이 통과한다

## 패널/스크립트 고치기

- 패널 HTML 원본은 `panel.src.html`. 수정한 뒤 `COP_PW='...' node scripts/build-panel.mjs` 로 index.html 을 다시 만든다
  (매번 새 salt/IV + 자동 복호화 검증. `COP_PW` 미지정 시 빌드 거부, `index.html` 을 직접 고치면 다음 빌드에서 날아간다)
- 타깃 줄 형식: `키워드1|키워드2;핸들1|핸들2;사이즈1|사이즈2` — 핸들이 있으면 그 색(상품)만, 핸들 없이 키워드에 색 이름(`black` 등)을 넣어도 매칭된다. 사이즈를 비우면 아무 사이즈나 잡는다.
  예전 쉼표 형식(`키워드1,키워드2,사이즈`)도 그대로 읽힌다. 패널 카드에서 색/사이즈를 눌러 추가하면 이 형식이 자동으로 쌓인다
- 감지: `/pages/shop` 의 `products-json` 전체를 1회 파싱해 전 상품+variants 를 즉시 매칭한다(신규 상품 + 품절→재입고, `/products/*` 추가 요청 0회). 한 번에 최대 3개까지(같은 style 중복 제외, 멀티 타깃은 배치 `/cart/add.js` 1회 시도 후 실패 시 개별) 담고 체크아웃은 마지막에 한 번만 한다
- 확인: `node --check dist/*.js`, `node scripts/selftest.mjs`, `node scripts/matchtest.mjs`. 배포 검증은 index.html 을 복호화해 dist 와 비교
- `state.json` 은 `byMarket.KR` / `byMarket.US` 슬롯에 `arm`·`ts`·`targets` 를 함께 쓴다. 슬롯 없이 `market:"KR"` 만 쓰면 US 탭이 명령을 무시한다

## 하면 안 되는 것

- 스토어 탭을 닫거나 백그라운드로 숨기기
- 드랍 중 크롬 재시작, 확장 업데이트
- 카트를 손으로 비우기 (ARM 때 자동으로 비운다)

## 증상별 조치

| 증상 | 원인 | 조치 |
|---|---|---|
| US 탭이 shop.supreme.com으로 튐 | PAC 미적용 또는 프록시 사망 | PAC 등록 확인, 후보 교체 |
| 로그에 retry-after 60s | shared 프록시 IP 과다 사용 | 후보 교체. 드랍 1시간 전부터 그 IP는 예비로 |
| 배송수단이 안 뜨고 결제버튼 잠김 | 주소 미확정(주/ZIP 불일치) | 주소·주·ZIP 재입력 |
| "PayPal 버튼 못 찾음" | 지갑 iframe 미생성 | 결제수단을 PayPal로 다시 선택 |
| "큐/차단" 반복 | Cloudflare/IP | 대기. 30분 지속 시 IP 교체 |
| 카드 필드 빈칸 | 결제 iframe 재생성 | 자동 재주입되나 계속 비면 수동 입력 |

## 로그

스토어 탭 우하단 패널 로그, 또는 콘솔 `[cop]` 라인.
