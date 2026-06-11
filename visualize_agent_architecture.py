import matplotlib.pyplot as plt
import matplotlib.patches as mpatches
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
import numpy as np

# Korean font setup
plt.rcParams['font.family'] = 'Malgun Gothic'
plt.rcParams['axes.unicode_minus'] = False

# Create figure
fig, axes = plt.subplots(2, 2, figsize=(18, 14))
fig.suptitle('MAESTRO 에이전트 아키텍처 (22종 LLM)', fontsize=20, fontweight='bold', y=0.995)

# ===== AX1: 2계층 위임 구조 =====
ax1 = axes[0, 0]
ax1.set_xlim(0, 10)
ax1.set_ylim(0, 10)
ax1.axis('off')
ax1.set_title('2계층 위임 구조 (Hierarchical Delegation)', fontsize=13, fontweight='bold', pad=20)

# User & Commander
commander_box = FancyBboxPatch((3, 7.5), 4, 1.2, boxstyle="round,pad=0.1", 
                               edgecolor='#FF6B6B', facecolor='#FFE5E5', linewidth=2)
ax1.add_patch(commander_box)
ax1.text(5, 8.1, 'Commander\n(총괄 판단)', ha='center', va='center', fontsize=11, fontweight='bold')

# Three paths
path_y = [6.5, 6.5, 6.5]
path_x = [1.5, 5, 8.5]
path_labels = ['FastPath\n(정보성)', 'Simple\n(1-2개)', 'Complex\n(3+개)']
path_colors = ['#95E1D3', '#FFD3B6', '#A8D8EA']

for i, (x, y, label, color) in enumerate(zip(path_x, path_y, path_labels, path_colors)):
    # Arrow from commander
    arrow = FancyArrowPatch((5, 7.5), (x, y+1), 
                           arrowstyle='->', mutation_scale=20, linewidth=1.5, color='gray')
    ax1.add_patch(arrow)
    
    # Path box
    box = FancyBboxPatch((x-1, y), 2, 1, boxstyle="round,pad=0.05", 
                         edgecolor='black', facecolor=color, linewidth=1.5, alpha=0.7)
    ax1.add_patch(box)
    ax1.text(x, y+0.5, label, ha='center', va='center', fontsize=10, fontweight='bold')

# Layer 1: Direct execution
layer1_box = FancyBboxPatch((0.5, 4.5), 3, 1.5, boxstyle="round,pad=0.05", 
                            edgecolor='#4ECDC4', facecolor='#E0F7F6', linewidth=2)
ax1.add_patch(layer1_box)
ax1.text(2, 5.25, 'Layer 1: 실무 에이전트\n직접 실행 (18종)', 
         ha='center', va='center', fontsize=10, fontweight='bold')

# Layer 2: Orchestrator
layer2_box = FancyBboxPatch((6.5, 4.5), 3, 1.5, boxstyle="round,pad=0.05", 
                            edgecolor='#FFB84D', facecolor='#FFF4E6', linewidth=2)
ax1.add_patch(layer2_box)
ax1.text(8, 5.25, 'Layer 2: 오케스트레이터\n계획만 수립 (4종)', 
         ha='center', va='center', fontsize=10, fontweight='bold')

# Team members of Orch
orch_teams = [
    "general_orch\n→ general, researcher, writer",
    "dev_orch\n→ backend, frontend, database, tester...",
    "invest_orch\n→ market_data, strategy, backtester, risk_manager",
    "wealth_orch\n→ portfolio_manager, budget_planner, tax_advisor"
]
for i, team in enumerate(orch_teams):
    y_pos = 3.5 - i*0.8
    ax1.text(8, y_pos, team, ha='center', va='top', fontsize=8, style='italic', 
             bbox=dict(boxstyle='round', facecolor='lightyellow', alpha=0.5))

ax1.text(5, 0.5, '▶ 복잡한 작업 → 오케스트레이터 계획 → Commander 확장 실행', 
         ha='center', fontsize=9, style='italic', bbox=dict(boxstyle='round', facecolor='#FFE5E5', alpha=0.7))

# ===== AX2: 4 도메인 분류 =====
ax2 = axes[0, 1]
ax2.set_xlim(0, 10)
ax2.set_ylim(0, 10)
ax2.axis('off')
ax2.set_title('4가지 도메인 분류 (Router)', fontsize=13, fontweight='bold', pad=20)

domains = [
    ("General", ["general", "researcher", "writer"], "#95E1D3", "Q&A, 조사,\n문서"),
    ("Dev", ["backend", "frontend", "database", "devops", "tester"], "#FFD3B6", "코딩\n프로젝트"),
    ("Invest", ["market_data", "strategy", "backtester", "risk_manager", "reporter"], "#A8D8EA", "주식 분석,\n백테스트"),
    ("Wealth", ["portfolio_manager", "budget_planner", "tax_advisor"], "#D4A5FF", "자산관리"),
]

y_start = 9
for domain_name, agents, color, use_case in domains:
    # Domain box
    box = FancyBboxPatch((0.5, y_start-1.5), 9, 1.8, boxstyle="round,pad=0.1", 
                         edgecolor='black', facecolor=color, linewidth=2, alpha=0.6)
    ax2.add_patch(box)
    
    # Domain name
    ax2.text(1.2, y_start-0.5, domain_name, ha='left', va='center', 
            fontsize=11, fontweight='bold')
    
    # Use case
    ax2.text(5, y_start-0.5, use_case, ha='center', va='center', 
            fontsize=9, style='italic')
    
    # Agents
    agents_text = " · ".join(agents)
    ax2.text(0.7, y_start-1.2, agents_text, ha='left', va='center', 
            fontsize=8, family='monospace')
    
    y_start -= 2.2

# ===== AX3: 에이전트 분포 (파이 차트) =====
ax3 = axes[1, 0]
categories = ['Orchestrators\n(4)', 'Dev\n(8)', 'Invest\n(5)', 'General\n(3)', 'Wealth\n(3)']
sizes = [4, 8, 5, 3, 2]
colors_pie = ['#FF6B6B', '#FFD3B6', '#A8D8EA', '#95E1D3', '#D4A5FF']
explode = (0.05, 0.05, 0.05, 0, 0)

wedges, texts, autotexts = ax3.pie(sizes, labels=categories, autopct='%1.0f%%', 
                                     colors=colors_pie, explode=explode, startangle=90,
                                     textprops={'fontsize': 10, 'fontweight': 'bold'})
for autotext in autotexts:
    autotext.set_color('white')
    autotext.set_fontweight('bold')

ax3.set_title('에이전트 구성 비율 (총 22종)', fontsize=13, fontweight='bold', pad=20)

# ===== AX4: Invest 파이프라인 (순차 흐름) =====
ax4 = axes[1, 1]
ax4.set_xlim(0, 10)
ax4.set_ylim(0, 10)
ax4.axis('off')
ax4.set_title('Invest 파이프라인 (의무 순서)', fontsize=13, fontweight='bold', pad=20)

pipeline_steps = [
    ("Phase 1", ["market_data", "strategy"], "#FFD3B6", 8.5),
    ("Phase 2", ["backtester"], "#A8D8EA", 6.5),
    ("Phase 3", ["risk_manager\n(APPROVED/REJECTED)"], "#FF6B6B", 4.5),
    ("Phase 4", ["reporter"], "#95E1D3", 2.5),
]

for i, (phase_name, agents, color, y_pos) in enumerate(pipeline_steps):
    # Phase box
    if i < 3:
        box_width = 4 if len(agents) > 1 else 2.5
        box = FancyBboxPatch((3-box_width/2, y_pos-0.4), box_width, 0.8, 
                             boxstyle="round,pad=0.05", edgecolor='black', 
                             facecolor=color, linewidth=2, alpha=0.7)
    else:
        box = FancyBboxPatch((2.5, y_pos-0.4), 5, 0.8, 
                             boxstyle="round,pad=0.05", edgecolor='black', 
                             facecolor=color, linewidth=2, alpha=0.7)
    ax4.add_patch(box)
    
    # Phase name
    ax4.text(0.8, y_pos, phase_name, ha='left', va='center', fontsize=10, fontweight='bold')
    
    # Agents
    agents_str = " + ".join(agents) if len(agents) > 1 else agents[0]
    ax4.text(5, y_pos, agents_str, ha='center', va='center', fontsize=9, fontweight='bold')
    
    # Arrow to next phase
    if i < len(pipeline_steps) - 1:
        arrow = FancyArrowPatch((5, y_pos-0.5), (5, pipeline_steps[i+1][3]+0.5),
                               arrowstyle='->', mutation_scale=25, linewidth=2, color='gray')
        ax4.add_patch(arrow)

# Add note
ax4.text(5, 1, '거부 시 → strategy 재실행 (1회)', ha='center', fontsize=8, style='italic',
        bbox=dict(boxstyle='round', facecolor='#FFE5E5', alpha=0.7))

plt.tight_layout()
plt.savefig('maestro_agent_architecture.png', dpi=150, bbox_inches='tight')
print("✓ maestro_agent_architecture.png 저장됨")

# ===== Figure 2: 에이전트 상세 맵 =====
fig2, ax = plt.subplots(figsize=(16, 10))
ax.set_xlim(0, 16)
ax.set_ylim(0, 10)
ax.axis('off')
ax.set_title('22종 에이전트 상세 맵 (팀별 구성)', fontsize=18, fontweight=
