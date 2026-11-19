import { spawn, spawnSync } from 'node:child_process'

/** 프로세스와 그 자식 프로세스를 모두 종료한다. Windows는 taskkill /T /F, 그 밖에는 SIGKILL. 비동기(기다리지 않음). */
export function killTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined)
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* 이미 종료됨 */
  }
}

/** 앱 종료 직전용: 끝날 때까지 기다린다. */
export function killTreeSync(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 })
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* 이미 종료됨 */
  }
}
