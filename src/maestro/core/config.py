"""마스터 설정 모듈 — DB·LLM API 링크·외부 서비스 연결 정보의 단일 소스.

모든 연결 정보(DB 경로, 사내 LLM API, 봇 토큰, 증권 API 키)는 마스터 파일
하나(`config/master.env`)에서만 관리한다. 코드 어디서도 os.getenv를 직접
호출하지 말고 이 모듈의 getter를 쓸 것 (아키텍처 원칙 5 — 어댑터 격리와 동일 취지).

로드 우선순위 (높은 쪽이 이김):
  1. 프로세스 환경변수 — 이미 설정된 값은 마스터 파일이 덮어쓰지 않는다
  2. `MAESTRO_CONFIG` 환경변수가 가리키는 파일
  3. <프로젝트 루트>/config/master.env   ← 표준 위치
  4. <프로젝트 루트>/.env                ← 레거시 폴백 (경고 로그)

모든 getter는 lazy(첫 호출 시 load)라 import 순서와 무관하게 마스터 파일 값이
반영된다 — module-level os.getenv가 load_dotenv보다 먼저 평가되던 기존 함정
(mission_runner._MAX_CONCURRENT, usage.PLAN_NAME 등)을 구조적으로 제거.
"""

from __future__ import annotations

import os
from pathlib import Path

import structlog

logger = structlog.get_logger()

_PROJECT_ROOT = Path(__file__).resolve().parents[3]

_loaded = False
_loaded_from: Path | None = None


def load() -> Path | None:
    """마스터 파일을 1회 로드(idempotent). 반환: 실제 로드된 파일 경로(없으면 None)."""
    global _loaded, _loaded_from
    if _loaded:
        return _loaded_from
    _loaded = True

    from dotenv import load_dotenv

    candidates: list[Path] = []
    override = os.environ.get("MAESTRO_CONFIG", "").strip()
    if override:
        candidates.append(Path(override))
    candidates += [
        _PROJECT_ROOT / "config" / "master.env",
        Path("config/master.env"),  # 프로젝트 루트 밖에서 실행 시 cwd 기준
        _PROJECT_ROOT / ".env",     # 레거시 폴백
        Path(".env"),
    ]
    for path in candidates:
        try:
            if not path.is_file():
                continue
        except OSError:
            continue
        load_dotenv(path, override=False)  # 프로세스 환경변수가 항상 우선
        _loaded_from = path.resolve()
        if path.name == ".env":
            logger.warning("config_legacy_env_fallback", path=str(_loaded_from),
                           hint="config/master.env로 이전 권장")
        else:
            logger.info("config_loaded", path=str(_loaded_from))
        return _loaded_from

    logger.warning("config_master_file_missing",
                   searched=[str(c) for c in candidates])
    return None


# ── 저수준 접근자 ─────────────────────────────────────────────────────────────

def _raw(key: str, default: str = "") -> str:
    load()
    value = os.environ.get(key)
    return value if value is not None else default


def _int(key: str, default: int) -> int:
    try:
        return int(_raw(key, str(default)).strip() or default)
    except ValueError:
        return default


def _float(key: str, default: float) -> float:
    try:
        return float(_raw(key, str(default)).strip() or default)
    except ValueError:
        return default


def _bool(key: str, default: bool) -> bool:
    raw = _raw(key).strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


def _resolve(raw: str | Path, base: Path | None) -> Path:
    """상대 경로를 base(미지정 시 cwd) 기준으로 절대화."""
    p = Path(raw).expanduser()
    if not p.is_absolute() and base is not None:
        p = base / p
    return p.resolve()


# ── 경로 / DB ────────────────────────────────────────────────────────────────

def workspace_dir(default: str | Path = "./workspace", base: Path | None = None) -> Path:
    return _resolve(_raw("WORKSPACE_DIR") or default, base)


def data_dir(default: str | Path = "./data", base: Path | None = None) -> Path:
    return _resolve(_raw("DATA_DIR") or default, base)


def db_path(data_dir_override: Path | None = None) -> Path:
    """미션 DB 파일 경로. DB_PATH 미지정 시 {DATA_DIR}/missions.db."""
    raw = _raw("DB_PATH")
    if raw:
        return _resolve(raw, None)
    base = data_dir_override if data_dir_override is not None else data_dir()
    return base / "missions.db"


# ── LLM 공급자 ───────────────────────────────────────────────────────────────

def llm_provider() -> str:
    """'claude_cli'(기본 — MAX 계정 CLI subprocess) | 'internal'(사내 LLM API)."""
    return _raw("LLM_PROVIDER", "claude_cli").strip().lower()


def internal_llm_base_url() -> str:
    return _raw("INTERNAL_LLM_BASE_URL").strip().rstrip("/")


def internal_llm_chat_path() -> str:
    path = _raw("INTERNAL_LLM_CHAT_PATH", "/chat/completions").strip()
    return path if path.startswith("/") else f"/{path}"


def internal_llm_api_key() -> str:
    return _raw("INTERNAL_LLM_API_KEY").strip()


def internal_llm_timeout_s() -> float:
    return _float("INTERNAL_LLM_TIMEOUT_S", 300.0)


def internal_llm_max_tokens() -> int:
    return _int("INTERNAL_LLM_MAX_TOKENS", 8192)


def internal_llm_verify_ssl() -> bool:
    return _bool("INTERNAL_LLM_VERIFY_SSL", True)


def internal_model_for(claude_model: str) -> str:
    """claude 모델 id(티어) → 사내 모델명 번역.

    MODEL_MAP(역할→claude 모델)은 그대로 두고 최종 호출 직전에만 치환한다.
    티어별 값이 비어 있으면 INTERNAL_LLM_MODEL(단일 모델) → 원래 id 순 폴백.
    """
    lowered = claude_model.lower()
    if "opus" in lowered:
        tier = "HIGH"
    elif "haiku" in lowered:
        tier = "LOW"
    else:  # sonnet 및 알 수 없는 모델은 중간 티어
        tier = "MID"
    return (_raw(f"INTERNAL_LLM_MODEL_{tier}").strip()
            or _raw("INTERNAL_LLM_MODEL").strip()
            or claude_model)


def max_concurrent_agents() -> int:
    return max(1, _int("MAX_CONCURRENT_AGENTS", 3))


def max_concurrent_missions() -> int:
    return max(1, _int("MAX_CONCURRENT_MISSIONS", 3))


# ── 서버 ─────────────────────────────────────────────────────────────────────

def maestro_url() -> str:
    return _raw("MAESTRO_URL", "http://127.0.0.1:8000").strip().rstrip("/")


# ── 텔레그램 ─────────────────────────────────────────────────────────────────

def telegram_bot_token() -> str:
    return _raw("TELEGRAM_BOT_TOKEN").strip()


def telegram_allowed_users() -> list[int]:
    """TELEGRAM_ALLOWED_USERS=123,456 — 순서 보존(첫 번째가 기본 알림 대상)."""
    out: list[int] = []
    for part in _raw("TELEGRAM_ALLOWED_USERS").replace(";", ",").split(","):
        part = part.strip()
        if part.isdigit():
            out.append(int(part))
    return out


def telegram_notify_chat_id() -> str:
    return _raw("TELEGRAM_NOTIFY_CHAT_ID").strip()


def telegram_news_bot_token() -> str:
    """원문 그대로 반환 — 'tokenA,tokenB@chat_id' 다중 형식 파싱은 호출부 책임."""
    return _raw("TELEGRAM_NEWS_BOT_TOKEN")


def telegram_memorybook_bot_token() -> str:
    return _raw("TELEGRAM_MEMORYBOOK_BOT_TOKEN").strip()


# ── 증권 API ─────────────────────────────────────────────────────────────────

def kis_app_key() -> str:
    return _raw("KIS_APP_KEY").strip()


def kis_app_secret() -> str:
    return _raw("KIS_APP_SECRET").strip()


def kis_account_no() -> str:
    return _raw("KIS_ACCOUNT_NO").strip()


def toss_client_id() -> str:
    return _raw("TOSS_CLIENT_ID").strip()


def toss_client_secret() -> str:
    return _raw("TOSS_CLIENT_SECRET").strip()


def toss_account_seq() -> str:
    return _raw("TOSS_ACCOUNT_SEQ").strip()


# ── 사용량 표시 ──────────────────────────────────────────────────────────────

def plan_name() -> str:
    return _raw("PLAN_NAME", "Max")


def plan_multiplier() -> str:
    return _raw("PLAN_MULTIPLIER", "20x")


def daily_limit_usd() -> float:
    return _float("DAILY_LIMIT_USD", 50.0)


# ── 관측 (OpenTelemetry) ─────────────────────────────────────────────────────

def otel_endpoint() -> str | None:
    raw = _raw("OTEL_EXPORTER_OTLP_ENDPOINT").strip().rstrip("/")
    return raw or None
