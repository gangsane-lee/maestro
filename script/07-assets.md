# 자산 관리 (`/assets`)

## 목적
주식 외 전체 순자산을 관리하는 탭. 보증금·대출·IRP·연금 등 사용자 정의 자산/부채를 영역·기관·구분(현재/노후/기타)과 함께 등록·관리하고, **증권 기말자산을 자동 합산**해 총자산·총부채·순자산을 산출한다. 일별 순자산·개별 항목 스냅샷으로 추이를 보고, 부동산 매수 시나리오를 계산한다.

## 화면 / 주요 기능
- 서브탭 3개:
  - **💰 자산 현황**(overview): 요약 카드(노후/총자산/순자산 — '현재 자산' 카드는 제거), 현재/노후/기타 필터, 영역(그룹)별 표, 자산 추가 팝업, 영역·항목 순서 이동(▲▼), 참고 미니 도넛 4종(영역별·구분별·기관별·자산vs부채), 우상단 "📸 스냅샷".
  - **📈 데이터**(data): 기간 선택(+1M/3M/6M/1Y 프리셋), 순자산 추이·항목별 추이(상위 8) 차트, 전체 순자산 스냅샷·개별 자산 스냅샷 그리드(편집·삭제).
  - **🏠 부동산 계산기**(realestate): 매수 시나리오·월 원리금·지출 시점별 금액·필요현금 합계 계산.
- 자산 항목 분류: **유형**(자산/부채), **구분**(현재 current·노후 retirement·기타 other), **영역**(group_name, 예: 부동산/금융/연금), **기관**(institution).
- "주식 자산" 행은 증권 탭과 자동 연동(auto)되어 직접 편집 불가(은행/증권 기관명만 인라인 편집).

## 프런트엔드
- 파일: `frontend/src/pages/Assets.tsx` — `Assets`(서브탭), `AssetOverview`(현황/CRUD/차트), `AssetDataView`(스냅샷 추이/그리드), `RealEstateCalc`(부동산), `MiniPie`(도넛).
- 상태/저장:
  - `ThemeContext`로 차트 라이트/다크.
  - localStorage(`lib/storage.ts` 헬퍼): `STORAGE_KEYS.assetCardOrder`(요약 카드 순서), `STORAGE_KEYS.realEstate`(부동산 입력값 자동 저장).
  - 자산 데이터 자체는 서버(DB) — `api.getAssets()` 등으로 매번 조회. overview는 증권 연동 반영을 위해 **60초 폴링 + 복귀 시** 재조회.
- 주요 동작:
  - `_all_items` 응답으로 `items`(증권 auto 행 + 사용자 행)·`group_order` 보관. 합계(현재/노후/기타·자산/부채·순자산)는 프런트에서 재집계.
  - `moveItem`/`moveGroup`: 화면 인접 항목/영역과 순서를 맞바꿔 전체 id 순서로 `reorderAssets`·`setAssetGroupOrder` 전송.
  - `saveSecInst`: 자동 "주식 자산" 행의 기관명만 `setSecuritiesMeta`로 저장(DB 행이 없어 app_settings에 보관).
  - 자산 추가 팝업은 ESC(`useEsc`)/배경 클릭으로 닫고 Enter로 추가.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/assets` | 자산 목록(증권 auto 포함) + 총자산·총부채·순자산·증권액·영역순서 |
| POST `/api/assets` | 자산/부채 등록 |
| PATCH `/api/assets/{id}` · DELETE `/api/assets/{id}` | 자산 수정/삭제 |
| PUT `/api/assets/reorder` | 항목 순서 재배치(id 배열) |
| PUT `/api/assets/group-order` | 영역(그룹) 표시 순서 저장 |
| PUT `/api/assets/securities-meta` | 주식 자산(자동) 기관명 설정 |
| POST `/api/assets/snapshot` | 지금 순자산+개별 스냅샷 1건 기록 |
| GET `/api/assets/snapshots` (PATCH·DELETE `/{date}`) | 전체 순자산 일별 스냅샷 조회/보정 |
| GET `/api/assets/item-snapshots` (PATCH·DELETE `/{date}?name=`) | 개별 자산 일별 스냅샷 조회/보정 |

## 백엔드 처리
- 라우터: `src/maestro/web/routes/assets.py` (prefix `/api/assets`). `init(storage)`로 `MissionStorage` 주입.
- 핵심 함수/로직:
  - `_securities_value`: `portfolio.compute_balance`를 호출해 증권 기말자산(`total_asset` 또는 `eval_amount`)을 가져옴 — 자산 탭과 증권 탭을 잇는 연결점(실패 시 0).
  - `_all_items`: 맨 앞에 자동 "주식 자산" 행(`id=None, auto=True, group_name="증권", horizon="current"`)을 넣고 `list_assets()`를 합쳐, 총자산/총부채/순자산 합산 반환.
  - `create_asset`/`update_asset`: kind는 `asset|liability`, horizon은 `current|retirement|other`만 허용(아니면 400 또는 current로 보정). 문자열 길이 제한(name 60, group/inst 40).
  - `take_networth_snapshot`: `_all_items`로 순자산 스냅샷 upsert + 개별 항목 스냅샷 교체(`replace_asset_item_snapshots`). 자동·수동 항목 모두 포함.
- DB 테이블 / 저장:
  - `assets` (사용자 자산/부채 — id·name·amount·kind·memo·group_name·institution·horizon·sort_order).
  - `networth_snapshots` (전체 순자산 일별 — date·total_asset·total_liability·net_worth·securities, date PK upsert).
  - `asset_item_snapshots` (개별 항목 일별 — (date, name) PK, 동일 이름 합산, kind·amount).
  - `app_settings` 키: `securities_institution`(주식 자산 기관명), `asset_group_order`(영역 순서 JSON).

## 데이터 흐름
1. overview 마운트 → `getAssets()` → 증권 auto 행 + 사용자 행 + 합계 렌더 + 60초 폴링.
2. 추가/수정/삭제/순서변경 → 해당 API → `load()` 재조회 → 카드·표·도넛 즉시 갱신.
3. "📸 스냅샷" → POST `/api/assets/snapshot` → `_all_items` 기준 순자산+개별 스냅샷 upsert.
4. data 탭 → `getNetWorthSnapshots`+`getAssetItemSnapshots` 병렬 조회 → 추이 차트 + 그리드(수기 보정).
5. 자동 스냅샷은 스케줄러가 ADMIN 설정 시각·주기로 증권과 함께 기록(상세는 11-admin).

## 주의사항 / 알려진 이슈
- "주식 자산" 행은 DB에 없는 가상 행 → 수정/삭제/순서이동 불가, 기관명만 별도 setting으로 저장. 값은 증권 탭 잔고에 종속되므로 증권 자격증명/시세 상태에 영향받음.
- 순자산 추이는 스냅샷이 있어야 그려진다 — 첫 사용 시 "📸 스냅샷" 또는 자동 스냅샷 1회 필요.
- 부동산 계산기는 참고용: 취득세·중개수수료 요율은 구간·상품별로 다르며 입력값은 localStorage에만 저장(서버 미반영, 순자산과 무연동).
- 부채는 합계에서 음수로 처리(영역 소계·총부채에 반영). 개별 항목 스냅샷은 (date, name) 동일 이름이면 합산되므로 중복 명칭 주의.
- amount 단위는 원(KRW) 정수 표시 — 외화 자산은 사용자가 원화로 환산해 입력해야 함.
