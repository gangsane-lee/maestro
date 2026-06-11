# -*- mode: python ; coding: utf-8 -*-
# PyInstaller spec for MAESTRO Web Server

import subprocess
from pathlib import Path

SPECPATH_ROOT = Path(SPECPATH).parent  # maestro 프로젝트 루트

# poetry 가상환경 site-packages 경로 탐지
_env_result = subprocess.run(
    ['poetry', 'env', 'info', '--path'],
    capture_output=True, text=True, cwd=str(SPECPATH_ROOT)
)
_venv = Path(_env_result.stdout.strip())
_site_packages = _venv / 'Lib' / 'site-packages'

a = Analysis(
    [str(SPECPATH_ROOT / 'src' / 'maestro' / 'web' / 'main.py')],
    pathex=[str(SPECPATH_ROOT / 'src'), str(_site_packages)],
    binaries=[],
    datas=[
        # React 빌드 결과물 포함
        (str(SPECPATH_ROOT / 'frontend' / 'dist'), 'frontend/dist'),
    ],
    hiddenimports=[
        'maestro',
        'maestro.web',
        'maestro.web.main',
        'maestro.web.ws',
        'maestro.web.schemas',
        'maestro.web.routes.agents',
        'maestro.web.routes.missions',
        'maestro.web.routes.stats',
        'maestro.commander.commander',
        'maestro.commander.parser',
        'maestro.commander.router',
        'maestro.agents.registry',
        'maestro.agents.executor',
        'maestro.agents.base',
        'maestro.core.models',
        'maestro.core.claude',
        'maestro.core.context',
        'maestro.core.storage',
        'maestro.core.retry',
        'aiosqlite',
        'structlog',
        'dotenv',
        'pydantic',
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
    ],
    collect_all=['uvicorn', 'fastapi', 'starlette', 'claude_agent_sdk', 'anyio'],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='maestro-web',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name='maestro-web',
)
