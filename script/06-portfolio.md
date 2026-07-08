# 증권 포트폴리오 (`/portfolio`)

## 목적
보유 주식(국내/미국)의 실시간 시세·평가손익·잔고와 시장 지수·시장 심리(공포·탐욕)·야간 예상가를 한 화면에 모은 개인 자산 대시보드. KIS OpenAPI 자격증명이 있으면 실시간 잔고를, 없으면 DB 수동 보유목록 + yfinance 현재가로 동작한다. **민감 정보라 기본 화면은 가짜 404로 위장**하고, 비밀번호로만 열린다.

## 화면 / 주요 기능
- **비밀번호 잠금(스텔스)**: 진입 시 흰 배경 `404 Not Found` 위장 페이지. 같은 영역을 1.2초 내 3연속 클릭 → 비밀번호 입력 → 검증 성공 시 실제 화면.
- 잠금 해제 후 3개 서브탭:
  - **📊 대시보드**: 장 상태 바, 시장 지수(섹터별 그룹), 야간 예상가, 시장 심리(F&G 게이지·구성요소·VIX·암호화폐), 자산 규모 추이 차트.
  - **💼 자산**: 요약 카드(총매입/총평가/평가손익/수익률/예수금/총자산/당일손익/현금비중/종목수), 보유종목 표(국장·미장 구분), 비중 파이차트. 종목 추가·수정·삭제, 예수금(원화/달러) 수동 입력.
  - **📈 데이터**: 일별 자산 스냅샷·종목 스냅샷 추이.
- 30초 자동 갱신(창이 숨겨지면 폴링 중단, 복귀 시 즉시 최신화). 우상단 🔒 LOCK 버튼으로 즉시 재잠금.

## 프런트엔드
- 파일: `frontend/src/pages/Portfolio.tsx` (잠금 게이트 + `Fake404`), `frontend/src/components/PortfolioTab.tsx` (실제 대시보드 — `HoldingsTable`, `MarketIndices`, `NightEstimate`, `FearGreedGauge`, `FGComponents`, `VixGauge`, `CryptoSentimentCard`, `AssetTrendChart`, `DataView`).
- 상태/저장:
  - `Stage = 'locked' | 'prompt' | 'open'` — 초기값은 `sessionStorage['maestro_portfolio_unlocked'] === '1'` 여부로 결정.
  - 잠금 해제는 **sessionStorage**에만 기록 → 창이 열린 동안 탭을 오가도 유지되지만, LOCK 버튼·창/프로그램 종료 시 사라져 다시 잠긴다(localStorage가 아니라 영구 저장 안 됨).
  - 차트는 `devextreme-react` (Chart/PieChart), 테마는 `ThemeContext`.
- 잠금 동작 상세:
  - `Fake404`는 다크 테마와 무관하게 흰 배경 + Times New Roman으로 진짜 서버 404처럼 위장.
  - `handleSecretClick`: `clickCount`/`lastClick` ref로 1.2초 내 연속 클릭 카운트, 3회 도달 시 `prompt` 단계 전환.
  - `submit`: `api.adminVerify(pw)` 호출 → `r.ok`면 sessionStorage 기록 후 `open`. 실패 시 입력칸 빨간 테두리. (검증은 ADMIN 비밀번호와 동일 — `/api/admin/verify`)
  - prompt 입력칸은 Enter=제출, Esc=다시 locked.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| POST `/api/admin/verify` | 잠금 해제 비밀번호 검증 (404 위장 해제) |
| GET `/api/portfolio/holdings` | 보유종목 (KIS 실시간 우선, 비면 DB+yfinance) |
| GET `/api/portfolio/balance` | 잔고 요약 (총평가·손익·예수금·총자산·환율) |
| GET `/api/portfolio/indices` | 시장 지수 — 섹터별 그룹(국내/해외/글로벌/금리/원자재/암호화폐) |
| GET `/api/portfolio/sentiment` | CNN Fear & Greed 지수 + 7개 구성요소 |
| GET `/api/portfolio/crypto-sentiment` | 암호화폐 공포·탐욕 지수(alternative.me) |
| GET `/api/portfolio/night-estimate` | 야간 예상가(전일종가×미국 지수선물 변동률) |
| GET `/api/portfolio/history?symbol&range` | 간이 라인차트용 종가 시계열(마우스오버 차트) |
| GET/POST `/api/portfolio/deposit` | 예수금 조회/저장(원화·달러 구분) |
| POST `/api/portfolio/snapshot` · GET `/api/portfolio/snapshots` | 일별 자산 스냅샷 생성/조회(PATCH·DELETE로 보정) |
| GET `/api/portfolio/holding-snapshots` | 종목별 일별 스냅샷(PATCH·DELETE로 보정) |
| GET/PUT `/api/portfolio/snapshot-config` | 자동 스냅샷 시각·주기(ADMIN에서 관리) |
| POST/PATCH/DELETE `/api/portfolio/holdings[/{id}]` | 보유종목 CRUD |

## 백엔드 처리
- 라우터: `src/maestro/web/routes/portfolio.py` (prefix `/api/portfolio`). `init(storage, kis)`로 `MissionStorage`·`KISClient` 주입.
- 핵심 함수/로직:
  - `_current_holdings`: KIS `get_holdings()`가 비면 DB `list_holdings()` + `_enrich_with_live()`. `source`로 `"live"`/`"manual"` 구분.
  - `_enrich_with_live`: `core/quotes.fetch_quotes`(yfinance)로 현재가를 덮어쓰고 손익 재계산. **매입원가는 매입환율(`purchase_fx`), 평가액은 현재환율로 환산**해 환차손익까지 반영(미설정이면 현재환율 폴백). 당일 등락·당일손익(원화) 산출, 환율 미확보 US는 `None`(0 오표시 방지).
  - `_rate`/`_RATE_FALLBACK=1300.0`: `usd_krw_rate()` 실패 시 마지막 성공값 → 폴백 상수 순으로 fallback(rate=0으로 US 손익이 0이 되는 걸 방지).
  - `compute_balance`: `/balance`와 일별 스냅샷이 공유하는 단일 경로. 예수금은 수동(원화+달러 환산) 우선, 둘 다 0이면 KIS 예수금.
  - `get_sentiment`/`get_crypto_sentiment`/`get_night_estimate`: 외부 API(aiohttp) + 모듈 캐시(심리 10분, 야간 60초). 실패 시 `available=False`/`error`로 강등.
  - `take_snapshot`: `compute_balance`로 일별 자산 스냅샷 + 종목별 스냅샷 동시 기록(`realized_pnl`은 lot 추적 부재로 0).
- DB 테이블 / 저장:
  - `holdings_snapshot` (수동 보유목록 — `list/add/update/delete_holding`, 컬럼: symbol·name·market·quantity·avg_price·purchase_fx 등).
  - `asset_snapshots` (일별 자산), `holding_snapshots` (종목별 일별).
  - `app_settings` 키: `portfolio_cash_krw`·`portfolio_cash_usd`(예수금), `snapshot_time`·`snapshot_every_days`(자동 스냅샷).
  - 비밀번호 검증은 admin 라우터의 `portfolio_pass_hash`(PBKDF2) 사용.

## 데이터 흐름
1. 진입 → Portfolio.tsx가 sessionStorage 확인 → 404 위장 또는 즉시 open.
2. 3연속 클릭 → 비밀번호 입력 → POST `/api/admin/verify` → ok → sessionStorage 기록 → PortfolioTab 마운트.
3. 마운트 시 balance·indices·holdings 1회 fetch + 30초 폴링(visibilitychange로 절전).
4. holdings: KIS 실시간 → 없으면 DB rows → yfinance로 현재가·손익·환산 보강 → 표·차트 렌더.
5. 종목/예수금 변경 → POST·PATCH·DELETE → 즉시 holdings+balance 재조회.

## 주의사항 / 알려진 이슈
- **보안은 "위장 + 단일 비밀번호" 수준**. 서버는 127.0.0.1 전용 바인딩이라 세션 토큰 없이 ok 불리언만 반환. sessionStorage 잠금이라 개발자도구·다른 클라이언트로 우회 가능 — 강한 인증이 아니라 어깨너머 차단용.
- KIS 자격증명 없으면 모든 KIS 호출이 빈 결과 → 자동으로 수동(DB+yfinance) 모드. `_balance_live`는 종목 합산으로 잔고를 재구성.
- yfinance 의존: 한국 코드는 `.KS`(코스피) 우선, 실패 시 `.KQ`(코스닥) 폴백. 10분 캐시라 시세에 최대 10분 지연 가능(`live: false`면 "시세 지연" 배지).
- 야간 예상가는 **추정치**(전일종가 × 미국 지수선물 변동률) — 실거래가 아님. NaN/거래부재 방어 후 데이터 부족 시 `error`.
- `realized_pnl`(매매손익)은 lot 추적이 없어 항상 0 — trades 연동 시 확장 예정.
