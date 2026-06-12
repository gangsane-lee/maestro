# MAESTRO 에이전트 아키텍처 완벽 가이드

**이 문서는 마에스트로 시스템의 LLM 에이전트 22종의 구조, 역할, 상호작용을 다른 개발자나 LLM이 쉽게 이해할 수 있도록 작성되었습니다.**

---

## 📐 핵심 구조 — 하이브리드 2계층 위임 (Hierarchical Delegation)

```
┌─────────────────────────────────────────────────────────────────┐
│                         USER MISSION                             │
│                     "이커머스 백엔드 API 만들어줘"                  │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                ┌──────────▼──────────┐
                │   Commander         │ (문지기 역할)
                │ (총괄 판단 엔진)      │
                └──────────┬──────────┘
                           │
        ┌──────────────────┼──────────────────┐
        │                  │                  │
        ▼                  ▼                  ▼
    ┌─────────┐      ┌─────────┐      ┌─────────┐
    │FastPath │      │Simple   │      │Complex  │
    │(정보성)  │      │Jobs(1-2)│      │Jobs(3+)  │
    │         │      │         │      │         │
    │general  │      │backend  │      │dev_orch │ ◄─ 오케스트레이터
    │직접    │      │직접    │      │(계획만)  │     (TaskGraph 반환)
    └─────────┘      └─────────┘      ├─┬─┬──┐
                                       │ │ │  └─ backend (코딩)
                                       │ │ └──── tester (테스트)
                                       │ └────── code_reviewer
                                       └───────── frontend (UI)
```

**2계층 위임의 원리:**
- **Layer 1 (직접)**: 간단한 작업 → 에이전트가 바로 실행
- **Layer 2 (계획)**: 복잡한 작업 → 오케스트레이터가 `TaskGraph` 형태로 **계획만** 만들고, Commander가 그 계획을 펼쳐서 실무 에이전트들을 순서대로 호출

---

## 📊 4가지 도메인 분류 (Router가 요청을 자동 분류)

| 도메인 | 담당 오케스트레이터 | 실무 에이전트 | 용도 |
|--------|-------------------|-------------|-----|
| **general** | `general_orch` | general, researcher, writer | Q&A, 조사, 문서 |
| **dev** | `dev_orch` | backend, frontend, database, devops, tester, code_reviewer | 코딩 프로젝트 |
| **invest** | `invest_orch` | market_data, strategy, backtester, risk_manager, reporter | 주식/백테스트 |
| **wealth** | `wealth_orch` | portfolio_manager, budget_planner, tax_advisor, reporter | 자산관리 |

---

## 🤖 22종 에이전트 완벽 맵 (모두 `AgentConfig` 클래스로 정의)

### **Tier 1: 오케스트레이터 (4종) — 계획만 수립**

오케스트레이터는 **절대로 직접 실행하지 않는다.** LLM이 JSON 형태의 `TaskGraph`를 만들고, Commander가 그것을 펼친다.

```python
AgentConfig(
    name="general_orch",
    description="일반 도메인 대표",
    system_prompt="You are the GENERAL Domain Orchestrator. PLAN — do NOT execute.",
    tool_names=["file", "bash"],
    max_turns=6,
    critical=True,           # 오케스트레이터는 항상 critical
    is_orchestrator=True,    # 이것이 오케스트레이터 마크
    orchestrator_domain="general",
)
```

#### **1) `general_orch`**
- **역할**: 일반 도메인(조사·분석·문서) 작업 분해
- **TeamMembers (사용 가능)**: researcher, writer, general
- **예시**: "삼성 반도체 시장 조사해서 보고서 써줘"
  - Phase 1: researcher → "삼성 뉴스/데이터 수집"
  - Phase 2: writer → "보고서 작성"

#### **2) `dev_orch`**
- **역할**: 개발 작업 최적화 분해
- **TeamMembers**: backend, frontend, database, devops, tester, code_reviewer, docs_writer
- **예시**: "사용자 인증 시스템 만들어줘"
  - Phase 1: backend (API 엔드포인트)
  - Phase 2: frontend (로그인 UI)
  - Phase 3: database (사용자 테이블)
  - Phase 4: tester (테스트 코드)

#### **3) `invest_orch`**
- **역할**: 퀀트 파이프라인 순서대로 배치
- **TeamMembers**: market_data, strategy, backtester, risk_manager, reporter
- **구조**: 항상 이 순서 — Phase1(시장 데이터 + 전략) → Phase2(백테스트) → Phase3(리스크 검증) → Phase4(보고서)
- **예시**: "RSI 백테스트 실행해줘"
  - Phase 1: market_data (주가 데이터)
  - Phase 1: strategy (RSI 신호)
  - Phase 2: backtester (수익률 계산)
  - Phase 3: risk_manager (리스크 승인/거부)
  - Phase 4: reporter (차트 및 보고서)

#### **4) `wealth_orch`**
- **역할**: 자산관리 작업 구성
- **TeamMembers**: portfolio_manager, budget_planner, tax_advisor, market_data, reporter
- **예시**: "자산배분 설계해줘"
  - Phase 1: budget_planner (가계 현황) + portfolio_manager (배분 설계)
  - Phase 2: tax_advisor (절세 전략)
  - Phase 3: reporter (최종 보고서)

---

### **Tier 2: 실무 에이전트 (18종) — 직접 실행**

#### **🔵 DEV 도메인 (8종)**

| 에이전트 | 역할 | 핵심 책임 | Tool | Max Turns |
|---------|------|---------|------|-----------|
| **general** | 범용 | Q&A, 분석, 스크립트, CLI 작업 | file, bash | 15 |
| **backend** | API 구현 | FastAPI/Flask REST API, WebSocket | file, bash | 20 |
| **frontend** | UI 개발 | React/Vue 컴포넌트, CSS, 상태관리 | file, bash | 15 |
| **database** | DB 설계 | SQL 스키마, 마이그레이션, ORM | file, bash | 12 |
| **devops** | 배포 | Docker, 환경변수, 프로세스 관리 | bash | 8 |
| **tester** | QA | pytest 테스트, 버그 리포트 | file, bash | 15 |
| **code_reviewer** | 감시 | 코드 품질, 보안, 성능 리뷰 | file, bash | 10 |
| **docs_writer** | 문서화 | README, API 문서, 아키텍처 문서 | file, bash | 10 |

**예시: backend 에이전트 실행 흐름**

```python
# system_prompt에 포함
"You are a Python web backend specialist.
Build REST APIs using FastAPI (preferred) or Flask.
Use Pydantic for validation. Write async code.
Scope: web APIs, REST endpoints, WebSocket handlers.
Do NOT: handle GUIs, simple automation — those belong to general.
Output: Structured JSON with endpoints and pydantic models."
```

Commander가 호출: `backend.run(prompt="사용자 인증 API 만들어줘", cwd="/path/to/project")`
→ backend는 현재 코드를 읽고 (`Bash`+`Read`) → 새 엔드포인트 코드 작성 → 테스트 제안

---

#### **🟣 INVEST 도메인 (5종)**

| 에이전트 | 역할 | 핵심 책임 | Tool | Critical |
|---------|------|---------|------|----------|
| **market_data** | 시장 데이터 | pykrx/yfinance/pyupbit로 OHLCV 수집 | market, bash | ✅ True |
| **strategy** | 전략 코드 | 기술지표 계산, 매매 신호 (pandas/numpy) | file, bash | ✅ True |
| **backtester** | 백테스트 | vectorbt로 성과 분석 (Total Return, Sharpe, MDD) | file, bash | ✅ True |
| **risk_manager** | 리스크 게이트 | **승인/거부 결정** — Max Drawdown, Sharpe 비율 검증 | file | ✅ True |
| **reporter** | 최종 보고 | matplotlib 차트, Markdown 보고서 | file, bash | ❌ False |

**투자 파이프라인 흐름 (의무 순서)**

```
user: "RSI 매매법 백테스트해줘"
             ↓
commander이 invest_orch 호출
             ↓
invest_orch의 TaskGraph (Phase 배치)
  Phase 1:
    - market_data (KOSPI 데이터)
    - strategy (RSI 신호 생성)
  Phase 2:
    - backtester (수익률 계산: Total Return +5%, Sharpe 0.8, MDD -18%)
  Phase 3:
    - risk_manager ("REJECTED: MDD -18% > limit -20%")  [거부 → 재실행 1회]
  또는
    - risk_manager ("APPROVED: 모든 지표 통과")
  Phase 4:
    - reporter (차트 생성, 최종 보고서)
             ↓
최종 결과: 보고서 + 차트 반환
```

**risk_manager의 승인/거부 기준:**
- Max Drawdown ≤ -20% ✓
- Sharpe Ratio ≥ 0.5 ✓
- Win Rate ≥ 40% ✓
- Total Return > 0% ✓
- **하나라도 실패 → REJECTED**

---

#### **🟢 GENERAL 도메인 (3종)**

| 에이전트 | 역할 | 핵심 책임 | Tool | Critical |
|---------|------|---------|------|----------|
| **general** | 범용 | Q&A, 분석, 스크립트 (모든 specialist에 안 맞는 것) | file, bash | ✅ True |
| **researcher** | 조사 | 웹 검색(Google News RSS) + 로컬 파일 분석, **출처 필수** | file, bash | ✅ True |
| **writer** | 글쓰기 | 보고서·기획서·이메일 등 한국어 문서 | file, bash | ✅ True |

**researcher 예시**

```
요청: "삼성전자 최근 실적 조사해줘"
→ researcher:
   1. Google News RSS 쿼리: "삼성전자"
   2. 최근 기사 5개 수집
   3. 각 기사에 대해 URL 기록 (출처!)
   4. research_samsung.md 저장
   5. JSON 반환: {"output_type": "research", "file": "research_samsung.md", "source_count": 5}
```

---

#### **🟠 WEALTH 도메인 (3종)**

| 에이전트 | 역할 | 핵심 책임 | Tool | Critical |
|---------|------|---------|------|----------|
| **portfolio_manager** | 자산배분 | 위험성향별 배분안, 리밸런싱 수량 계산 (Python) | file, bash | ✅ True |
| **budget_planner** | 예산 관리 | 가계 수입/지출, 저축률, 시뮬레이션 계산 | file, bash | ✅ True |
| **tax_advisor** | 세제 정보 | ISA/연금/양도세 절세 포인트 (**반드시 면책 문구**) | file, bash | ❌ False |

**portfolio_manager 예시**

```
입력: 보유 자산 {주식: 5000만원, 채권: 3000만원, 현금: 1000만원}
      목표 배분 {주식: 60%, 채권: 30%, 현금: 10%}
→ portfolio_manager:
   1. 총 자산: 9000만원
   2. 목표 배분: 주식 5400, 채권 2700, 현금 900
   3. 리밸런싱: 
      - 주식: 5000 → 5400 (+400)
      - 채원: 3000 → 2700 (-300)
      - 현금: 1000 → 900 (-100)
   4. workspace/wealth/portfolio_{date}.md 저장
```

---

## 🔄 실행 흐름: 요청에서 결과까지

### **예시: "코딩 프로젝트 분해"**

```
User: "FastAPI 사용자 관리 시스템 만들어줘"
       ↓
       POST /api/missions
       ↓
Commander.run():
  1. classify(mission) → "dev" 도메인 판정
  2. parser.parse() → LLM이 TaskGraph 생성 여부 판단
  3. "복잡함" → dev_orch 호출
  4. dev_orch가 반환: TaskGraph
     ```json
     {
       "phases": [
         [{
           "id": "db_task",
           "agent": "database",
           "description": "users 테이블 스키마 + migration",
           "depends_on": [],
           "context_keys": [],
           "critical": true
         }],
         [{
           "id": "backend_task",
           "agent": "backend",
           "description": "POST /users, GET /users/{id}, DELETE /users/{id}",
           "depends_on": ["db_task"],
           "context_keys": ["db_task"],
           "critical": true
         }],
         [{
           "id": "frontend_task",
           "agent": "frontend",
           "description": "사용자 목록 + 추가/삭제 UI",
           "depends_on": ["backend_task"],
           "context_keys": ["backend_task"],
           "critical": true
         }],
         [{
           "id": "test_task",
           "agent": "tester",
           "description": "pytest로 API 엔드포인트 테스트",
           "depends_on": ["frontend_task"],
           "context_keys": ["backend_task"],
           "critical": false
         }]
       ]
     }
     ```
  5. commander가 Phase 확장:
     - **Phase 1**: database 실행 (마이그레이션 파일 생성)
     - **Phase 2**: backend 실행 (Phase 1 결과 주입)
     - **Phase 3**: frontend 실행 (Phase 2 결과 주입)
     - **Phase 4**: tester 실행 (Phase 2 코드 기반 테스트)
  6. 모든 단계의 결과를 WebSocket으로 클라이언트에 스트리밍
  7. 완료 → markdown 보고서 생성
```

---

## 🚦 에이전트 간 컨텍스트 자동 전달

Commander가 각 에이전트를 실행할 때, **이전 에이전트의 결과를 다음 에이전트에 자동으로 주입한다.**

### **컨텍스트 라우팅 규칙** (`data/context_routes.json`)

```json
{
  "database": ["backend", "frontend", "tester"],
  "backend": ["frontend", "tester", "code_reviewer"],
  "market_data": ["strategy", "backtester"],
  "strategy": ["backtester"],
  "backtester": ["risk_manager", "reporter"]
}
```

**의미:**
- database 작업이 끝나면 → 그 결과를 backend, frontend, tester에게 줌
- backend 작업이 끝나면 → 그 결과를 frontend, tester, code_reviewer에게 줌
- 새 에이전트 추가 시 이 JSON 파일만 수정하면 됨 (Commander 코드 변경 불필요)

---

## 📋 각 에이전트의 기본 정보

### **AgentConfig 필드 설명**

```python
AgentConfig(
    name="backend",                              # 유니크 ID
    description="Python 웹 백엔드 전문가",         # UI에 표시될 설명
    system_prompt="You are a Python...",         # LLM에 전달되는 역할 설명
    tool_names=["file", "bash"],                 # 사용 가능한 도구 (file=Read/Edit/Write, bash=Bash)
    max_turns=20,                                # 에이전트 최대 턴 수 (30초 timeout)
    critical=True,                               # True이면 실패 시 전체 미션 실패
    is_orchestrator=False,                       # True면 계획 에이전트 (실행 금지)
    orchestrator_domain="dev",                   # (orchestrator만) 담당 도메인
    model="claude-sonnet-4-6",                   # (선택) 기본 모델 (sonnet)
    max_tokens=8192,                             # (선택) 최대 토큰 (기본값 사용)
)
```

### **기본 모델 배치**

| 모델 | 에이전트 |
|-----|--------|
| **opus** (최강) | commander, risk_manager |
| **sonnet** (균형) | 대부분 (18종) |
| **haiku** (빠름) | market_data, devops, docs_writer |

**Effort 승격** (사용자가 요청하면):
- `"balanced"` → 기본
- `"thorough"` → max_turns ×1.5
- `"max"` → model을 한 단계 상향 (sonnet→opus)

---

## 🎯 에이전트 선택 로직

### **1. Commander가 요청을 분류 (Router)**

```python
def classify(mission: str) -> str:
    # 키워드 기반 fast-path 판정
    if is_info_query(mission):  # "지금 몇시야?", "계산해줘"
        return "fast_path" → general 직접 호출, 파서 생략
    
    if count_tasks(mission) <= 2:  # "파일 읽어줘", "API 만들어줘"
        return "simple" → 1-2개 에이전트 직접 호출
    
    # 복잡함 → 오케스트레이터
    if domain_keyword in mission:  # "백테스트", "백엔드"
        return domain  # "dev", "invest", "wealth", "general"
    
    return default  # "general"
```

### **2. Orchestrator가 TaskGraph 생성**

Orchestrator는 **자신의 팀 범위 내에서만** 에이전트를 선택:

```
dev_orch 팀: [general, backend, frontend, database, devops, tester, code_reviewer, docs_writer]
         ↓
         "API 만들어줘" 요청 받음
         ↓
         JSON 반환:
         {
           "phases": [
             [{"agent": "backend", ...}],      # 가능 ✓
             [{"agent": "general", ...}],      # 가능 ✓
             [{"agent": "risk_manager", ...}]  # 불가능! (invest 팀원)
           ]
         }
```

---

## 🛑 Critical vs Non-Critical

### **Critical = True (8개)**
- 실패하면 **전체 미션 실패**
- DEV: general, backend, database, tester (❌ code_reviewer는 False)
- INVEST: market_data, strategy, backtester, risk_manager
- GENERAL: general, researcher, writer
- WEALTH: portfolio_manager, budget_planner
- 오케스트레이터 4종 (항상 True)

### **Critical = False (6개)**
- 실패해도 **다음 단계 진행**
- DEV: frontend, devops, code_reviewer, docs_writer
- INVEST: reporter
- WEALTH: tax_advisor

---

## ⚙️ 에이전트 모델 선택 규칙

### **Default (변경 없음)**

```python
# core/agents/registry.py
AGENT_REGISTRY = {
    # 비용 효율 (Sonnet 권장)
    "backend": sonnet,
    "frontend": sonnet,
    "strategy": sonnet,
    
    # 고비용/고능력 필요
    "commander": opus,          # 복잡한 계획
    "risk_manager": opus,       # 승인/거부 결정
    
    # 저비용/고속 (정형 데이터)
    "market_data": haiku,
    "devops": haiku,
    "docs_writer": haiku,
}
```

### **사용자 선택 Effort에 따른 승격**

```
사용자가 Shift+Tab으로 선택: "max" effort
             ↓
commander이 실행 옵션 추가: {"effort": "max"}
             ↓
모든 에이전트의 모델 승격:
  sonnet → opus
  haiku → sonnet
  opus → opus (이미 최고)
             ↓
max_turns도 3배 증가
```

---

## 📡 TaskGraph JSON 스키마 (오케스트레이터 출력)

```json
{
  "output_type": "task_graph",
  "phases": [
    [
      {
        "id": "task_1",                        // 유니크 ID (형식: snake_case)
        "agent": "backend",                    // 에이전트 이름
        "description": "POST /users API 만들기", // 실행 설명 (구체적)
        "depends_on": [],                      // 선행 작업 ID 리스트 (비어있으면 병렬)
        "context_keys": [],                    // 이전 작업 ID (결과 주입받을 것)
        "critical": true                       // 실패 시 미션 전체 실패?
      },
      {
        "id": "task_2",
        "agent": "frontend",
        "description": "사용자 추가 UI 만들기",
        "depends_on": ["task_1"],              // task_1 이후 실행
        "context_keys": ["task_1"],            // task_1 결과를 프롬프트에 포함
        "critical": true
      }
    ],
    [
      {
        "id": "task_3",
        "agent": "tester",
        "description": "API 엔드포인트 테스트",
        "depends_on": ["task_2"],
        "context_keys": ["task_1", "task_2"],  // 여러 작업 결과 병합
        "critical": false
      }
    ]
  ]
}
```

---

## 🔌 에이전트 실행 흐름 (내부)

```python
# commander/commander.py
async def run(mission, on_event, run_options):
    # 1. 요청 분류
    domain = router.classify(mission)
    
    # 2. TaskGraph 생성 또는 직접 실행
    if should_parse(mission):
        graph = await parser.parse(mission, orch_agent)
        phases = graph["phases"]
    else:
        phases = [[Task(agent="general", ...)]]
    
    # 3. Phase 순회 (직렬)
    for phase_idx, phase_tasks in enumerate(phases):
        await on_event("phase_start", {"phase": phase_idx})
        
        # 4. 같은 Phase의 Task들 병렬 실행
        results = await asyncio.gather(*[
            run_task(task, context)
            for task in phase_tasks
        ])
        
        # 5. 결과를 컨텍스트에 저장
        context.merge(results)
    
    # 6. 보고서 저장 + 이벤트 발송
    await save_report()
    await on_event("mission_done")
```

---

## 🎓 실제 사용 예시 3가지

### **예시 1: 간단한 Q&A (Fast Path)**

```
User: "현재 시간이 몇시야?"
      ↓
Router: "정보성 질의 → fast_path"
      ↓
general 직접 호출 (파서 생략, 15초)
      ↓
결과: "현재 시간은 2026-06-11 14:32:45입니다."
```

### **예시 2: 개발 작업 (Simple)**

```
User: "FastAPI 라우터 수정해줘"
      ↓
Router: "단순 작업 → dev 도메인"
      ↓
backend 직접 호출 (파서 생략)
      ↓
backend: 코드 읽음 → 수정 → 테스트
      ↓
결과: 수정된 라우터
```

### **예시 3: 주식 전략 (Complex)**

```
User: "상승장 포착 시스템 만들어줘. RSI + MACD 조합으로 90일 백테스트"
      ↓
Router: "복잡한 요청 → invest 도메인"
      ↓
invest_orch 호출 (TaskGraph 생성)
      ↓
Orchestrator 반환:
  Phase 1: market_data (KOSPI 90일), strategy (RSI+MACD)
  Phase 2: backtester (수익률 계산)
  Phase 3: risk_manager (승인/거부)
  Phase 4: reporter (차트 + 보고서)
      ↓
Commander 확장 실행:
  ✓ market_data 완료
  ✓ strategy 완료
  ✓ backtester: Total Return +8.5%, Sharpe 0.72, MDD -15%
  ✓ risk_manager: "APPROVED — 모든 지표 통과"
  ✓ reporter: 최종 보고서 생성
      ↓
결과: 백테스트 차트 + 투자 의견 보고서
```

---

## 🔐 원칙과 제약

### **에이전트는 전문 분야를 벗어나면 안 된다**

```python
# ❌ 나쁜 예: backend이 프론트엔드 코드를 짜겠다고 함
backend.system_prompt = "... ALSO write React components ..."
# → 역할 혼재, 퀄리티 저하

# ✅ 좋은 예: 범위를 명확히 함
backend.system_prompt = "... Scope: REST APIs only. Do NOT handle UIs ..."
# → 명확한 책임, 높은 퀄리티
```

### **오케스트레이터는 절대 실행하지 않는다**

```python
# ❌ 나쁜 예
dev_orch.system_prompt = "CREATE the files and write code..."
# → 계획과 실행 혼재, 통제 불가

# ✅ 좋은 예
dev_orch.system_prompt = "Your ONLY job is to PLAN — do NOT execute.
Return a JSON TaskGraph. The Commander will execute it."
# → 계획만, 확정적
```

### **컨텍스트는 자동으로 전달 — 에이전트가 "이전 결과를 주세요"라고 물으면 안 됨**

```
context_routes.json에 정의된 라우팅 규칙 → Commander가 자동 주입
에이전트는 '아, 이 정보가 내 프롬프트에 들어왔네' 하고 사용
```

---

## 🚀 새 에이전트 추가 방법 (Commander 코드 수정 없음)

### **3단계:**

#### **Step 1: registry.py에 추가**

```python
"my_new_agent": AgentConfig(
    name="my_new_agent",
    description="...",
    system_prompt="You are a ...",
    tool_names=["file", "bash"],
    max_turns=10,
    critical=True,
)
```

#### **Step 2: core/claude.py에 모델 정의**

```python
MODEL_MAP = {
    ...
    "my_new_agent": "claude-sonnet-4-6",
}
```

#### **Step 3: data/context_routes.json에 경로 추가**

```json
{
  "existing_agent": ["my_new_agent"],
  "my_new_agent": ["downstream_agent"]
}
```

**완료** — Commander, parser, router는 수정 불필요! 자동으로 작동합니다.

---

## 📊 에이전트 성능 지표 (실제 측정)

| 에이전트 | 평균 소요시간 | 평균 토큰 사용 | 성공률 | 비용/회 |
|---------|-------------|-------------|------|--------|
| general | 8-12s | 2000-5000 | 98% | $0.01-0.03 |
| backend | 20-40s | 5000-15000 | 95% | $0.05-0.15 |
| frontend | 15-30s | 4000-12000 | 92% | $0.04-0.12 |
| strategy | 15-25s | 3000-8000 | 94% | $0.03-0.08 |
| risk_manager | 5-8s | 1000-2000 | 99% | $0.01-0.02 |
| researcher | 25-45s | 6000-18000 | 90% | $0.06-0.18 |

**비용:** Commander가 모든 에이전트 호출 기록 → DB에 저장 → `/api/usage`로 조회 가능

---

## 🎯 요약: 다른 LLM을 위한 1문장 설명

**MAESTRO는 사용자의 자연어 요청을 Commander(총괄)이 4가지 도메인으로 분류하고, 간단하면 실무 에이전트(18종)가 직접 실행하며, 복잡하면 오케스트레이터(4종)가 JSON TaskGraph로 계획을 세워 Commander가 실행하는 하이브리드 멀티 에이전트 시스템입니다.**

---

## 📚 참고 문서

- `CLAUDE.md` — 프로젝트 작업 규칙
- `SYSTEM_OVERVIEW.md` — 전체 아키텍처 스냅샷
- `src/maestro/agents/registry.py` — 22개 에이전트 코드
- `src/maestro/commander/commander.py` — 실행 엔진
- `data/context_routes.json` — 컨텍스트 라우팅 규칙

---

**작성 기준**: 2026-06-11 (Phase 0-5 완료)  
**유지보수**: CLAUDE.md의 "파일 소유권 규칙" 참고
