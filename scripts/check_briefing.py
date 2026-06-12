#!/usr/bin/env python3
"""
마에스트로 데이터베이스에서 뉴스 브리핑 정보 조회
"""
import sqlite3
import sys
from pathlib import Path

# Windows 한국어 로케일(cp949)에서 이모지 출력 깨짐 방지
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

db_path = Path(__file__).resolve().parents[1] / "data" / "missions.db"

def check_briefing_data():
    """데이터베이스 조회 및 뉴스 브리핑 정보 출력"""

    try:
        conn = sqlite3.connect(str(db_path))
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # 1. 테이블 목록 확인
        print("=" * 60)
        print("📊 데이터베이스 테이블 목록")
        print("=" * 60)
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table'")
        tables = cursor.fetchall()
        for table in tables:
            print(f"  - {table['name']}")

        # 2. 미션 테이블 스키마 확인
        print("\n" + "=" * 60)
        print("📋 missions 테이블 스키마")
        print("=" * 60)
        cursor.execute("PRAGMA table_info(missions)")
        columns = cursor.fetchall()
        for col in columns:
            print(f"  - {col['name']}: {col['type']}")

        # 3. 최근 미션 조회 (뉴스 브리핑 관련)
        print("\n" + "=" * 60)
        print("🔍 뉴스 브리핑 관련 미션 검색")
        print("=" * 60)
        cursor.execute("""
            SELECT id, title, status, created_at, updated_at
            FROM missions
            WHERE title LIKE '%뉴스%' OR title LIKE '%news%' OR title LIKE '%briefing%'
            ORDER BY created_at DESC
            LIMIT 10
        """)
        missions = cursor.fetchall()

        if missions:
            for mission in missions:
                print(f"\n📌 미션 ID: {mission['id']}")
                print(f"   제목: {mission['title']}")
                print(f"   상태: {mission['status']}")
                print(f"   생성일: {mission['created_at']}")
                print(f"   수정일: {mission['updated_at']}")
        else:
            print("❌ 뉴스 브리핑 관련 미션이 없습니다.")

        # 4. 모든 미션 요약
        print("\n" + "=" * 60)
        print("📈 전체 미션 통계")
        print("=" * 60)
        cursor.execute("SELECT COUNT(*) as total FROM missions")
        total = cursor.fetchone()
        print(f"  총 미션 수: {total['total']}")

        cursor.execute("""
            SELECT status, COUNT(*) as count
            FROM missions
            GROUP BY status
        """)
        by_status = cursor.fetchall()
        print("\n  상태별 분류:")
        for row in by_status:
            print(f"    - {row['status']}: {row['count']}")

        # 5. 최근 10개 미션
        print("\n" + "=" * 60)
        print("⏰ 최근 10개 미션")
        print("=" * 60)
        cursor.execute("""
            SELECT id, title, status, created_at
            FROM missions
            ORDER BY created_at DESC
            LIMIT 10
        """)
        recent = cursor.fetchall()
        for mission in recent:
            print(f"  [{mission['id']}] {mission['title'][:50]}")
            print(f"       상태: {mission['status']} | 생성: {mission['created_at']}")

        # 6. agent_results 테이블에서 뉴스 브리핑 에이전트 찾기
        print("\n" + "=" * 60)
        print("🤖 뉴스 브리핑 에이전트 결과 검색")
        print("=" * 60)
        cursor.execute("""
            SELECT DISTINCT agent_name
            FROM agent_results
            WHERE agent_name LIKE '%news%' OR agent_name LIKE '%briefing%'
        """)
        agents = cursor.fetchall()

        if agents:
            print("발견된 에이전트:")
            for agent in agents:
                print(f"  - {agent['agent_name']}")
        else:
            print("❌ 뉴스 브리핑 관련 에이전트가 없습니다.")

        # 7. 전체 에이전트 목록
        print("\n" + "=" * 60)
        print("🔗 등록된 모든 에이전트")
        print("=" * 60)
        cursor.execute("""
            SELECT DISTINCT agent_name
            FROM agent_results
            ORDER BY agent_name
        """)
        all_agents = cursor.fetchall()
        for agent in all_agents:
            print(f"  - {agent['agent_name']}")

        conn.close()

    except FileNotFoundError:
        print(f"❌ 데이터베이스를 찾을 수 없습니다: {db_path}")
    except sqlite3.Error as e:
        print(f"❌ 데이터베이스 오류: {e}")
    except Exception as e:
        print(f"❌ 예외 발생: {e}")

if __name__ == "__main__":
    check_briefing_data()
