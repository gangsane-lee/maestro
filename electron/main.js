'use strict'

const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron')
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const os = require('os')

// Claude Code 등 Electron 환경에서 실행 시 상속되는 변수 제거
delete process.env.ELECTRON_RUN_AS_NODE

app.setAppUserModelId('com.maestro.desktop')

// ── 구 AgentTower 사용자 데이터 1회 마이그레이션 ─────────────────────────────
// 앱 이름 변경(agent-tower → maestro)으로 userData 경로가 바뀌므로,
// 기존 %APPDATA%\agent-tower\{workspace,data}가 있고 새 경로가 비어 있으면 이동.
function migrateLegacyUserData() {
  try {
    const oldRoot = path.join(app.getPath('appData'), 'agent-tower')
    const newRoot = app.getPath('userData') // %APPDATA%\maestro
    if (!fs.existsSync(oldRoot)) return
    for (const sub of ['workspace', 'data']) {
      const from = path.join(oldRoot, sub)
      const to = path.join(newRoot, sub)
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        fs.mkdirSync(newRoot, { recursive: true })
        fs.renameSync(from, to)
        console.log(`[Electron] 레거시 데이터 이동: ${from} -> ${to}`)
      }
    }
  } catch (e) {
    console.error('[Electron] 레거시 데이터 마이그레이션 실패 (무시하고 진행):', e)
  }
}

const isDev = !app.isPackaged
const PORT = 8000
const API_BASE = `http://127.0.0.1:${PORT}`

let pythonProcess = null
let mainWindow = null

// npm 전역 bin 경로 (claude CLI 위치)
const npmGlobalBin = path.join(os.homedir(), 'AppData', 'Roaming', 'npm')

// ── 실제 스폰 로직 ────────────────────────────────────────────────────────────

function _doSpawn(resolve, reject) {
  const projectRoot = isDev
    ? path.join(__dirname, '..')
    : path.join(process.resourcesPath, 'backend')

  let cmd, args
  if (isDev) {
    cmd = 'poetry'
    args = ['run', 'maestro-web', '--host', '127.0.0.1', '--port', String(PORT)]
  } else {
    cmd = path.join(projectRoot, 'maestro-web.exe')
    args = ['--host', '127.0.0.1', '--port', String(PORT)]
  }

  const env = {
    ...process.env,
    PATH: `${process.env.PATH || ''};${npmGlobalBin}`,
    WORKSPACE_DIR: path.join(app.getPath('userData'), 'workspace'),
    DATA_DIR: path.join(app.getPath('userData'), 'data'),
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  }

  pythonProcess = spawn(cmd, args, {
    cwd: projectRoot,
    shell: isDev,
    env,
    windowsHide: true,
  })

  let resolved = false
  const tryResolve = () => {
    if (!resolved) { resolved = true; resolve() }
  }

  pythonProcess.stdout.on('data', (data) => {
    const text = data.toString()
    if (isDev) process.stdout.write(`[Python] ${text}`)
    if (text.includes('Application startup complete') || text.includes('Uvicorn running on')) {
      tryResolve()
    }
  })

  pythonProcess.stderr.on('data', (data) => {
    const text = data.toString()
    if (isDev) process.stderr.write(`[Python] ${text}`)
    if (text.includes('Application startup complete') || text.includes('Uvicorn running on')) {
      tryResolve()
    }
  })

  pythonProcess.on('error', (err) => {
    if (!resolved) reject(new Error(`Python 시작 실패: ${err.message}`))
  })

  pythonProcess.on('exit', (code) => {
    if (isDev) console.log(`[Python] 종료 (code=${code})`)
    pythonProcess = null
  })

  // 20초 타임아웃
  setTimeout(() => {
    if (!resolved) { resolved = true; resolve() }
  }, 20000)
}

// ── 백엔드 시작 (선점 확인 → 이미 실행 중이면 즉시 resolve) ──────────────────

function startPythonBackend() {
  return new Promise((resolve, reject) => {
    // 포트 선점 확인 (최대 600ms) — 이미 백엔드 실행 중이면 스폰 건너뜀
    const preCheck = http.get(`${API_BASE}/api/stats`, (res) => {
      res.resume()
      if (res.statusCode < 500) {
        console.log('[Electron] 기존 백엔드 감지 — 스폰 건너뜀')
        resolve()
        return
      }
      _doSpawn(resolve, reject)
    })
    preCheck.setTimeout(600, () => { preCheck.destroy(); _doSpawn(resolve, reject) })
    preCheck.on('error', () => _doSpawn(resolve, reject))
  })
}

function waitForBackend(maxRetries = 40, intervalMs = 500) {
  return new Promise((resolve, reject) => {
    let attempts = 0
    const check = () => {
      const req = http.get(`${API_BASE}/api/stats`, (res) => {
        if (res.statusCode < 500) {
          res.resume()
          resolve()
        } else {
          res.resume()
          retry()
        }
      })
      req.on('error', retry)
      req.setTimeout(1000, () => { req.destroy(); retry() })
    }
    const retry = () => {
      attempts++
      if (attempts >= maxRetries) reject(new Error('백엔드 응답 없음 (20s 초과)'))
      else setTimeout(check, intervalMs)
    }
    check()
  })
}

// ── 창 크기/위치 기억 ───────────────────────────────────────────────────────
const windowStateFile = () => path.join(app.getPath('userData'), 'window-state.json')

function loadWindowState() {
  try {
    const st = JSON.parse(fs.readFileSync(windowStateFile(), 'utf-8'))
    // 디스플레이 구성이 바뀌어 화면 밖에 복원되는 것 방지
    const { screen } = require('electron')
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea
      return st.x >= a.x - 8 && st.y >= a.y - 8 &&
             st.x < a.x + a.width && st.y < a.y + a.height
    })
    if (!visible) { delete st.x; delete st.y }
    return st
  } catch { return {} }
}

let saveStateTimer = null
function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  clearTimeout(saveStateTimer)
  saveStateTimer = setTimeout(() => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return
      const maximized = mainWindow.isMaximized()
      // 최대화 상태에서는 직전의 일반 크기를 보존하기 위해 bounds를 덮어쓰지 않음
      const prev = loadWindowState()
      const bounds = maximized ? prev : mainWindow.getBounds()
      fs.writeFileSync(windowStateFile(), JSON.stringify({ ...prev, ...bounds, maximized }))
    } catch (e) {
      console.error('[Electron] 창 상태 저장 실패:', e)
    }
  }, 400)
}

function createWindow() {
  const st = loadWindowState()
  mainWindow = new BrowserWindow({
    width: st.width || 1440,
    height: st.height || 900,
    x: st.x,
    y: st.y,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#080c14',
    icon: path.join(__dirname, 'resources', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  if (st.maximized) mainWindow.maximize()

  // 외부 링크(뉴스 기사 등)는 앱 창이 아닌 기본 브라우저에서 열기
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return { action: 'allow' }
    }
    shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('resize', saveWindowState)
  mainWindow.on('move', saveWindowState)
  mainWindow.on('maximize', saveWindowState)
  mainWindow.on('unmaximize', saveWindowState)

  // 캐시 초기화 후 로드 (이전 빌드 JS 파일 참조 방지)
  mainWindow.webContents.session.clearCache()
    .then(() => mainWindow.loadURL(API_BASE))
    .catch(console.error)

  // 로드 실패 시 1.5초 후 재시도
  mainWindow.webContents.on('did-fail-load', (_evt, errCode, errDesc) => {
    if (errCode === -3) return  // ERR_ABORTED (사용자 취소) — 무시
    console.error('[Electron] 로드 실패:', errCode, errDesc)
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(API_BASE).catch(console.error)
      }
    }, 1500)
  })

  mainWindow.webContents.once('dom-ready', () => {
    console.log('[Electron] 페이지 로드 완료')
  })

  // DevTools는 수동으로만 열기 (Ctrl+Shift+I)

  mainWindow.on('closed', () => { mainWindow = null })
}

function killPythonBackend() {
  if (!pythonProcess) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pythonProcess.pid), '/f', '/t'], { shell: true })
    } else {
      pythonProcess.kill('SIGTERM')
    }
  } catch (e) {
    if (isDev) console.error('[Python] 종료 실패', e)
  }
  pythonProcess = null
}

app.whenReady().then(async () => {
  try {
    migrateLegacyUserData()
    await startPythonBackend()
    await waitForBackend()
    createWindow()
  } catch (err) {
    dialog.showErrorBox('MAESTRO 시작 오류', String(err))
    app.quit()
  }
})

app.on('window-all-closed', () => {
  killPythonBackend()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', killPythonBackend)

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

ipcMain.handle('clipboard-write', (_, text) => clipboard.writeText(text))
ipcMain.handle('get-app-version', () => app.getVersion())

// 결과물 경로 열기 — 파일이면 탐색기에서 선택, 폴더면 열기 (셸 실행 아님 — 안전)
ipcMain.handle('open-path', (_, p) => {
  try {
    if (typeof p !== 'string' || !p.trim()) return false
    const target = path.normalize(p.trim())
    if (!fs.existsSync(target)) return false
    if (fs.statSync(target).isDirectory()) {
      shell.openPath(target)
    } else {
      shell.showItemInFolder(target)
    }
    return true
  } catch (e) {
    console.error('[Electron] open-path 실패:', e)
    return false
  }
})
