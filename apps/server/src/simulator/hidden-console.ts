/**
 * Loaded by Node.js before a simulator tool. Every start of such a tool passes this one method,
 * whichever function of node:child_process it calls.
 */
const PRELOAD = `import { ChildProcess } from 'node:child_process'
import { win32 } from 'node:path'
const { spawn } = ChildProcess.prototype
ChildProcess.prototype.spawn = function (options) {
  const emulator = win32.parse(options.file).name.toLowerCase() === 'emulator'
  return spawn.call(this, { ...options, windowsHide: true, detached: options.detached && !emulator })
}
`

/**
 * The environment for a simulator tool whose own starts open no black window on Windows.
 *
 * The device hub and agent-device are packages that start the Android emulator `detached`. It has
 * no console then, `windowsHide` or not, and the second console program behind emulator.exe opens
 * a window. Here it gets a console without a window, which that program shares.
 *
 * In return emulator.exe ends with the tool that started it. Stopping or restarting the hub ended
 * it before as well, since that stops the hub's whole tree; now a crash of the hub does too.
 */
export function withHiddenConsoles(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env
  const load = `--import=data:text/javascript;base64,${Buffer.from(PRELOAD).toString('base64')}`
  return { ...env, NODE_OPTIONS: [env['NODE_OPTIONS'], load].filter(Boolean).join(' ') }
}
