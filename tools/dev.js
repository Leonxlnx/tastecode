/**
 * `pnpm dev`: Vite serves the interface with hot reload, and the desktop watcher relaunches
 * Electron whenever main, preload or host code changes. Quitting the app stops both.
 */
import { spawn, spawnSync } from 'node:child_process'

const port = 5199
const url = `http://localhost:${port}`
const isWindows = process.platform === 'win32'

/**
 * Starts pnpm. On Windows pnpm is a .cmd, which only starts through the shell, so there it
 * goes as one command line (Node warns about separate arguments with a shell); they're all
 * fixed words here.
 */
function pnpm(args, env = process.env) {
  return isWindows
    ? spawn(['pnpm', ...args].join(' '), { stdio: 'inherit', shell: true, env })
    : spawn('pnpm', args, { stdio: 'inherit', env })
}

/** Stops one of them. On Windows kill() would end only the shell, leaving Vite or Electron
    running under it, so the whole tree goes. */
function end(child) {
  if (isWindows && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else child.kill()
}

const vite = pnpm([
  '--filter',
  '@yolren/web',
  'exec',
  'vite',
  '--port',
  String(port),
  '--strictPort',
])
const desktop = pnpm(['--filter', '@yolren/desktop', 'dev'], {
  ...process.env,
  YOLREN_DEV_URL: url,
})

function stop(code) {
  end(vite)
  end(desktop)
  process.exit(code ?? 0)
}

desktop.on('exit', (code) => stop(code))
vite.on('exit', (code) => {
  if (code) stop(code)
})
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
