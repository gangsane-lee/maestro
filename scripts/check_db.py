#!/usr/bin/env python3
"""DB 테이블 목록·포트폴리오 테이블 존재 여부 빠른 점검 (dev 진단용)."""
import sqlite3
import sys
from pathlib import Path

# Windows 한국어 로케일(cp949)에서 이모지 출력 깨짐 방지
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# scripts/ 는 리포 루트 한 단계 아래 → data/missions.db 를 cwd 무관하게 가리킴
_DB = Path(__file__).resolve().parents[1] / "data" / "missions.db"
conn = sqlite3.connect(str(_DB))
cur = conn.cursor()
cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
tables = [t[0] for t in cur.fetchall()]
print('모든 테이블:')
for t in sorted(tables):
    print(f'  - {t}')

print('\n포트폴리오 관련 테이블 확인:')
if 'holdings_snapshot' in tables:
    print('✅ holdings_snapshot 존재')
else:
    print('❌ holdings_snapshot 없음')

if 'trades' in tables:
    print('✅ trades 존재')
else:
    print('❌ trades 없음')

conn.close()
