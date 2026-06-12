# MAESTRO 런처 (Edge 앱 모드)

MAESTRO UI를 전용 Edge 앱 창으로 띄우는 런처. 백엔드(`:8000`)가 떠 있지 않으면 멱등 런처
(`build/start_backend_service.ps1`)로 먼저 기동한 뒤 Edge 앱 창을 연다.

> Electron은 2026-06-12 제거됨(아카이브 보존). UI는 Edge 앱 창으로만 진입한다.

## 구성

| 파일 | 역할 |
|---|---|
| `launch.ps1` | 백엔드 보장 → Edge `--app=` 전용 창 실행 (전용 `--user-data-dir=launcher/profile`로 수명 격리, 중복 실행 방지) |
| `launch.vbs` | 콘솔 플래시 없이 `launch.ps1`을 숨겨서 실행 |
| `make_shortcuts.ps1` | "MAESTRO Web" 바로가기 생성 (바탕화면 + 시작 메뉴) |
| `resources/icon.ico` | 바로가기 아이콘 |
| `profile/` | Edge 전용 프로필 런타임 데이터 — **git 미추적**(`.gitignore`), 자동 재생성 |

## 사용

```powershell
# 바로가기 생성 (1회)
powershell -ExecutionPolicy Bypass -File launcher\make_shortcuts.ps1

# 직접 실행
powershell -ExecutionPolicy Bypass -File launcher\launch.ps1
# 또는 리포지토리 루트의 run.ps1
.\run.ps1
```

전용 프로필(`launcher/profile`)을 쓰므로 일반 Edge 브라우징 창을 닫거나 Edge가 업데이트로
재시작돼도 MAESTRO 앱 창은 영향받지 않는다.
