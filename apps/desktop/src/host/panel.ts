/**
 * What the right panel reads from this machine: a folder's entries and files (Files), its
 * uncommitted changes and their diffs (Changes), the servers listening here (the browser's
 * start page) and the iOS simulators (Simulator). Everything here answers one request and
 * is done, except a simulator's screen, which streams while it's watched.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import {
  access,
  cp,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { promisify } from 'node:util'
import type {
  Change,
  ChangeStatus,
  FileEntry,
  SimAction,
  SimDevice,
  SimSettings,
} from '@yolren/contracts'
import { runGit } from './git'

const run = promisify(execFile)

/** How long a git command may take before it counts as no answer. */
const GIT_TIMEOUT_MS = 6000
/** Never shown in Files: git's own folder and the Finder's and Explorer's litter. */
const HIDDEN = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini'])
/** A file shown as text is cut short past this. */
const TEXT_CAP = 400_000
/** An image larger than this isn't sent. */
const IMAGE_CAP = 8_000_000
/** A diff is cut short past this. */
const PATCH_CAP = 600_000
/** git's empty tree: what a repository without commits is compared against. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

/** A command's output, even when it exits with an error (git check-ignore exits 1 for none).
    Hidden: from an app with no console of its own, Windows opens one for each command. */
async function output(file: string, args: string[], cwd?: string): Promise<string> {
  try {
    return (
      await run(file, args, {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      })
    ).stdout
  } catch (error) {
    return (error as { stdout?: string }).stdout ?? ''
  }
}

/** git's output in a folder, even when it exits with an error; empty without git. Started by
    its full path, never by its name from inside the folder (see git.ts). */
async function gitOutput(args: string[], cwd: string): Promise<string> {
  try {
    return (await runGit(args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }))
      .stdout
  } catch (error) {
    return (error as { stdout?: string }).stdout ?? ''
  }
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Which of a folder's entries git ignores. Folders are asked with a trailing slash, so
    patterns like `dist/` match them. */
async function ignoredIn(path: string, entries: { name: string; dir: boolean }[]) {
  if (!entries.length) return new Set<string>()
  const asked = entries.map((one) => (one.dir ? `${one.name}/` : one.name))
  const out = await gitOutput(['check-ignore', '--', ...asked], path)
  return new Set(
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => line.replace(/\/$/, '')),
  )
}

export async function listFolder(path: string): Promise<{ entries: FileEntry[]; error?: string }> {
  try {
    const found = await readdir(path, { withFileTypes: true })
    const shown = await Promise.all(
      found
        .filter((one) => !HIDDEN.has(one.name))
        .map(async (one) => {
          let dir = one.isDirectory()
          if (one.isSymbolicLink())
            dir = await stat(join(path, one.name)).then(
              (s) => s.isDirectory(),
              () => false,
            )
          return { name: one.name, dir }
        }),
    )
    const ignored = await ignoredIn(path, shown)
    const entries = shown
      .map((one) => ({ ...one, ignored: ignored.has(one.name) }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || byName.compare(a.name, b.name))
    return { entries }
  } catch (error) {
    return { entries: [], error: (error as Error).message }
  }
}

/** Go to file lists at most this many. */
const FILES_CAP = 20_000
/** Outside a repository, the walk skips these (and folders starting with a dot). */
const SKIPPED = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  'Pods',
  'DerivedData',
  '__pycache__',
  'venv',
])

/** Every file under a folder (paths from it): git's list in a repository, which leaves
    out what it ignores; elsewhere a walk, breadth first, past dependency and build
    folders. */
export async function listAllFiles(
  path: string,
): Promise<{ files: string[]; truncated?: boolean }> {
  const repo = (await gitOutput(['rev-parse', '--is-inside-work-tree'], path)).trim()
  if (repo === 'true') {
    const out = await gitOutput(
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      path,
    )
    const files = [...new Set(out.split('\0').filter(Boolean))]
    return files.length > FILES_CAP
      ? { files: files.slice(0, FILES_CAP), truncated: true }
      : { files }
  }
  const files: string[] = []
  const queue = ['']
  while (queue.length && files.length < FILES_CAP) {
    const folder = queue.shift()!
    let found
    try {
      found = await readdir(join(path, folder), { withFileTypes: true })
    } catch {
      continue
    }
    for (const one of found) {
      if (HIDDEN.has(one.name)) continue
      const at = folder ? `${folder}/${one.name}` : one.name
      if (one.isDirectory()) {
        if (!SKIPPED.has(one.name) && !one.name.startsWith('.')) queue.push(at)
      } else if (one.isFile()) files.push(at)
    }
  }
  return queue.length || files.length >= FILES_CAP
    ? { files: files.slice(0, FILES_CAP), truncated: true }
    : { files }
}

/** Whether a buffer looks binary: a NUL byte in its first 8 KB. */
const looksBinary = (buffer: Buffer) => buffer.subarray(0, 8000).includes(0)

export async function readForView(path: string) {
  let size = 0
  let mtime = 0
  try {
    const info = await stat(path)
    size = info.size
    mtime = info.mtimeMs
  } catch {
    return { kind: 'missing' as const, size: 0 }
  }
  const mime = IMAGES[extname(path).toLowerCase()]
  if (mime && size <= IMAGE_CAP) {
    return { kind: 'image' as const, size, data: new Uint8Array(await readFile(path)), mime }
  }
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(size, TEXT_CAP))
    await handle.read(buffer, 0, buffer.length, 0)
    if (looksBinary(buffer)) return { kind: 'binary' as const, size }
    return {
      kind: 'text' as const,
      size,
      text: buffer.toString('utf8'),
      truncated: size > TEXT_CAP,
      mtime,
    }
  } finally {
    await handle.close()
  }
}

/* ---------- Changing files (Files) ----------
   Each answers done or not, with why: `exists` (something is already at the new path),
   `changed` (a save over a file that changed on disk since it was read), or the system's
   own message. Nothing here ever writes over another file or folder. */

type Done = { ok: boolean; error?: string; mtime?: number }

const failed = (error: unknown): Done => ({
  ok: false,
  error:
    (error as { code?: string }).code === 'EEXIST'
      ? 'exists'
      : String((error as Error).message ?? error),
})

const taken = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

/** Saves text, unless the file changed since `mtime` (when it was read). */
export async function writeText(path: string, text: string, mtime?: number): Promise<Done> {
  try {
    if (mtime !== undefined) {
      const now = await stat(path).then(
        (info) => info.mtimeMs,
        () => null,
      )
      if (now !== null && Math.abs(now - mtime) > 1) return { ok: false, error: 'changed' }
    }
    await writeFile(path, text, 'utf8')
    return { ok: true, mtime: (await stat(path)).mtimeMs }
  } catch (error) {
    return failed(error)
  }
}

/** An empty file, or a folder (and any folders on the way to it). */
export async function createEntry(path: string, dir: boolean): Promise<Done> {
  try {
    if (await taken(path)) return { ok: false, error: 'exists' }
    await mkdir(dir ? path : dirname(path), { recursive: true })
    if (!dir) await writeFile(path, '', { flag: 'wx' })
    return { ok: true }
  } catch (error) {
    return failed(error)
  }
}

/** Renames or moves, into folders that don't exist yet too. */
export async function renameEntry(from: string, to: string): Promise<Done> {
  try {
    // A change of case alone is the same file on a case-insensitive disk: allowed.
    if (from.toLowerCase() !== to.toLowerCase() && (await taken(to)))
      return { ok: false, error: 'exists' }
    await mkdir(dirname(to), { recursive: true })
    await rename(from, to)
    return { ok: true }
  } catch (error) {
    return failed(error)
  }
}

export async function copyEntry(from: string, to: string): Promise<Done> {
  try {
    if (await taken(to)) return { ok: false, error: 'exists' }
    await cp(from, to, { recursive: true, errorOnExist: true, force: false })
    return { ok: true }
  } catch (error) {
    return failed(error)
  }
}

/** Lines in a text file (for a new file's count), or null when it's binary. */
async function linesIn(path: string): Promise<number | null> {
  try {
    const buffer = await readFile(path)
    if (looksBinary(buffer)) return null
    if (!buffer.length) return 0
    let lines = 0
    for (const byte of buffer) if (byte === 10) lines++
    return buffer[buffer.length - 1] === 10 ? lines : lines + 1
  } catch {
    return 0
  }
}

/** What the last commit is (or the empty tree, before the first). */
async function baseOf(root: string) {
  const head = (await gitOutput(['rev-parse', '--verify', '-q', 'HEAD'], root)).trim()
  return head ? 'HEAD' : EMPTY_TREE
}

export async function readChanges(path: string) {
  const root = (await gitOutput(['rev-parse', '--show-toplevel'], path)).trim()
  if (!root) return { repo: false, root: path, branch: null, files: [] as Change[] }
  const [base, branch, status] = await Promise.all([
    baseOf(root),
    gitOutput(['symbolic-ref', '--short', '-q', 'HEAD'], root),
    gitOutput(['status', '--porcelain=v1', '-z', '--untracked-files=all'], root),
  ])
  // Lines added and removed in tracked files, staged or not, since the last commit.
  const numstat = await gitOutput(['diff', '--numstat', '-z', base], root)
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>()
  const stats = numstat.split('\0')
  for (let i = 0; i < stats.length; i++) {
    const head = stats[i]
    if (!head) continue
    const [added = '0', removed = '0', name = ''] = head.split('\t')
    // A rename: its two paths follow, each on its own.
    const file = name || ((i += 2), stats[i] ?? '')
    counts.set(file, {
      added: Number(added) || 0,
      removed: Number(removed) || 0,
      binary: added === '-',
    })
  }
  const files: Change[] = []
  const items = status.split('\0')
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!item || item.length < 4) continue
    const x = item[0]
    const y = item[1]
    const file = item.slice(3)
    if (x === '!') continue
    let from: string | undefined
    if (x === 'R' || x === 'C') from = items[++i]
    const kind: ChangeStatus =
      x === '?'
        ? 'untracked'
        : x === 'D' || y === 'D'
          ? 'deleted'
          : x === 'R'
            ? 'renamed'
            : x === 'A' || x === 'C'
              ? 'added'
              : 'modified'
    const change: Change = { file, status: kind, added: 0, removed: 0, ...(from ? { from } : {}) }
    const count = counts.get(file)
    if (count) {
      change.added = count.added
      change.removed = count.removed
      if (count.binary) change.binary = true
    } else if (kind === 'untracked') {
      const lines = await linesIn(join(root, file))
      if (lines === null) change.binary = true
      else change.added = lines
    }
    files.push(change)
  }
  files.sort((a, b) => byName.compare(a.file, b.file))
  return { repo: true, root, branch: branch.trim() || null, files }
}

/** Cuts a long patch at a line's end. */
function capped(patch: string) {
  if (patch.length <= PATCH_CAP) return { patch }
  return { patch: patch.slice(0, patch.lastIndexOf('\n', PATCH_CAP)), truncated: true }
}

export async function readPatch(root: string, change: Change) {
  if (change.status === 'untracked') {
    // Not known to git: the whole file, as added.
    try {
      const buffer = await readFile(join(root, change.file))
      if (looksBinary(buffer)) return { patch: null }
      const text = buffer.toString('utf8').replace(/\n$/, '')
      const lines = text ? text.split('\n') : []
      return capped(`@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`)
    } catch {
      return { patch: '' }
    }
  }
  const base = await baseOf(root)
  const paths = change.from ? [change.from, change.file] : [change.file]
  const out = await gitOutput(['diff', '-M', base, '--', ...paths], root)
  if (/^Binary files /m.test(out)) return { patch: null }
  // From the first hunk on: the header lines say nothing the panel doesn't already show.
  const start = out.indexOf('\n@@')
  return capped(start < 0 ? '' : out.slice(start + 1))
}

/** What a dev server runs as: Node, Bun, Deno, Python, Ruby, PHP, Java, Go, .NET, Docker and
    the like (and on Windows, WSL's relay for a server running in Linux). Apps that listen too
    (chat apps, music players, design tools) aren't listed. */
const DEV_SERVER =
  /^(node|bun|deno|python[\d.]*|ruby|php|java|go|dotnet|rails|uvicorn|gunicorn|hugo|caddy|nginx|httpd|vite|next-server.*|com\.docker.*|docker.*|wslrelay)$/i
/** Addresses a server on this machine listens on: any, or the loopback. */
const LOCAL = new Set(['*', '127.0.0.1', 'localhost', '[::1]', '[::]', '0.0.0.0'])

/** Listening TCP sockets, as `host:port` with the command that holds each. */
type Listening = { address: string; command: string }

/** macOS and Linux: lsof, by command name. */
async function listeningLsof(): Promise<Listening[]> {
  const out = await output('lsof', ['+c', '0', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fcn'])
  const found: Listening[] = []
  let command = ''
  for (const line of out.split('\n')) {
    if (line[0] === 'c') command = line.slice(1)
    else if (line[0] === 'n') found.push({ address: line.slice(1), command })
  }
  return found
}

/**
 * Windows: netstat's TCP sockets with their process ids, and tasklist's names for those
 * (node.exe is node). A listening socket is told by its foreign address, 0.0.0.0:0 or [::]:0:
 * the state's word is in the system's language.
 */
async function listeningNetstat(): Promise<Listening[]> {
  const [v4, v6, tasks] = await Promise.all([
    output('netstat', ['-a', '-n', '-o', '-p', 'TCP']),
    output('netstat', ['-a', '-n', '-o', '-p', 'TCPv6']),
    output('tasklist', ['/fo', 'csv', '/nh']),
  ])
  const sockets = `${v4}\n${v6}`
  const names = new Map<string, string>()
  for (const line of tasks.split(/\r?\n/)) {
    const [image, pid] = line.split('","').map((cell) => cell.replaceAll('"', ''))
    if (image && pid) names.set(pid, image.replace(/\.exe$/i, ''))
  }
  const found: Listening[] = []
  for (const line of sockets.split(/\r?\n/)) {
    const [proto, address, foreign, , pid] = line.trim().split(/\s+/)
    if (!proto?.startsWith('TCP') || !address || !pid) continue
    if (foreign !== '0.0.0.0:0' && foreign !== '[::]:0') continue
    found.push({ address, command: names.get(pid) ?? '' })
  }
  return found
}

export async function listPorts() {
  const listening = process.platform === 'win32' ? await listeningNetstat() : await listeningLsof()
  const ports = new Map<number, string>()
  for (const { address, command } of listening) {
    const at = address.lastIndexOf(':')
    const port = Number(address.slice(at + 1))
    const host = address.slice(0, at)
    if (LOCAL.has(host) && port >= 1024 && DEV_SERVER.test(command) && !ports.has(port)) {
      ports.set(port, command)
    }
  }
  return [...ports].sort((a, b) => a[0] - b[0]).map(([port, name]) => ({ port, command: name }))
}

/** "com.apple.CoreSimulator.SimRuntime.iOS-27-0" → "iOS 27.0". */
const runtimeName = (key: string) =>
  key
    .replace(/.*SimRuntime\./, '')
    .replace(/-(\d+)-(\d+)$/, ' $1.$2')
    .replace(/-/g, ' ')

/** Device types offered to add when Xcode has them and there's no simulator of them yet. */
const OFFERED = /\bDuo\b|\bFold\b/i
/** "Xcode 27.0", read once. */
let xcode: string | undefined

export async function listSimulators(): Promise<{
  available: boolean
  devices: SimDevice[]
  addable?: { id: string; name: string }[]
  xcode?: string
}> {
  if (process.platform !== 'darwin') return { available: false, devices: [] }
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const listed = JSON.parse(stdout) as {
      devices: Record<string, { udid: string; name: string; state: string }[]>
    }
    const devices = Object.entries(listed.devices)
      .filter(([runtime]) => runtime.includes('.iOS-'))
      .sort(([a], [b]) => byName.compare(b, a))
      .flatMap(([runtime, list]) =>
        list.map(({ udid, name, state }) => ({ udid, name, state, runtime: runtimeName(runtime) })),
      )
    const types = await run('xcrun', ['simctl', 'list', 'devicetypes', '--json'], {
      timeout: 10_000,
    }).then(
      ({ stdout }) =>
        (JSON.parse(stdout) as { devicetypes: { identifier: string; name: string }[] }).devicetypes,
      () => [],
    )
    const made = new Set(devices.map((one) => one.name))
    const addable = types
      .filter((one) => OFFERED.test(one.name) && !made.has(one.name))
      .map((one) => ({ id: one.identifier, name: one.name }))
    xcode ??= await run('xcodebuild', ['-version'], { timeout: 10_000 }).then(
      ({ stdout }) => stdout.split('\n')[0]?.trim() || undefined,
      () => undefined,
    )
    return {
      available: true,
      devices,
      ...(addable.length ? { addable } : {}),
      ...(xcode ? { xcode } : {}),
    }
  } catch {
    return { available: false, devices: [] }
  }
}

/** A new simulator of `deviceType`, on the newest available iOS that supports it. */
export async function createSimulator(deviceType: string, name: string) {
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'runtimes', '--json'], {
      timeout: 10_000,
    })
    const runtimes = (
      JSON.parse(stdout) as {
        runtimes: {
          identifier: string
          version: string
          isAvailable: boolean
          supportedDeviceTypes?: { identifier: string }[]
        }[]
      }
    ).runtimes
      .filter(
        (one) =>
          one.isAvailable &&
          one.identifier.includes('.iOS-') &&
          (one.supportedDeviceTypes?.some((type) => type.identifier === deviceType) ?? true),
      )
      .sort((a, b) => byName.compare(b.version, a.version))
    const runtime = runtimes[0]
    if (!runtime) return { ok: false, error: 'No iOS runtime in Xcode runs it.' }
    const made = await run('xcrun', ['simctl', 'create', name, deviceType, runtime.identifier], {
      timeout: 60_000,
    })
    return { ok: true, udid: made.stdout.trim() }
  } catch (error) {
    const message = (error as { stderr?: string }).stderr ?? (error as Error).message
    return { ok: false, error: message.trim().split('\n').pop() ?? 'Failed' }
  }
}

export async function powerSimulator(udid: string, on: boolean) {
  try {
    await run('xcrun', ['simctl', on ? 'boot' : 'shutdown', udid], { timeout: 120_000 })
    return { ok: true }
  } catch (error) {
    const message = (error as { stderr?: string }).stderr ?? (error as Error).message
    // Already in the state asked for: that's fine.
    if (/current state: (Booted|Shutdown)/i.test(message)) return { ok: true }
    return { ok: false, error: message.trim().split('\n').pop() ?? 'Failed' }
  }
}

export function openSimulator(udid: string) {
  execFile('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', udid], () => {})
}

/** A watched simulator's screen comes about this often (a screenshot takes ~100ms). */
const FRAME_MS = 200
/** While it's being touched or typed on, and for a moment after: as fast as they come. */
const TOUCHED_FRAME_MS = 40
const TOUCHED_FOR_MS = 1500
/** When each simulator was last sent input. */
const touched = new Map<string, number>()

/** Input went to a simulator: its screen is streamed faster for a moment, to show it. */
export function simulatorTouched(udid: string) {
  touched.set(udid, Date.now())
}

/** Sends a booted simulator's screen, frame after frame, until `stop` is called. Each frame
    goes through a file of its own in the temp folder: simctl doesn't take "-" for its
    output (it writes a file named "-" in the working folder). */
export function watchSimulator(udid: string, send: (data: Uint8Array) => void): () => void {
  let stopped = false
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
  const file = join(tmpdir(), `yolren-sim-${udid}-${process.pid}.jpg`)
  void (async () => {
    while (!stopped) {
      const started = Date.now()
      try {
        await run('xcrun', ['simctl', 'io', udid, 'screenshot', '--type=jpeg', file], {
          timeout: 10_000,
        })
        const data = await readFile(file)
        if (!stopped && data.length) send(new Uint8Array(data))
      } catch {
        // Not booted (yet): try again in a while.
        await sleep(800)
      }
      // Idle, a frame every FRAME_MS; the wait is cut short if it's touched meanwhile.
      while (!stopped) {
        const busy = Date.now() - (touched.get(udid) ?? 0) < TOUCHED_FOR_MS
        const left = (busy ? TOUCHED_FRAME_MS : FRAME_MS) - (Date.now() - started)
        if (left <= 0) break
        await sleep(Math.min(left, 30))
      }
    }
  })()
  return () => {
    stopped = true
    touched.delete(udid)
    void rm(file, { force: true })
  }
}

/* ---------- Doing things to a simulator ---------- */

/** Where screenshots and recordings go: the Desktop, as Apple's Simulator saves them. */
const captureDir = () => process.env['YOLREN_CAPTURE_DIR'] ?? join(homedir(), 'Desktop')

/** "2026-12-05 at 10.11.12", as Simulator names its files. */
function stamp() {
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} at ` +
    `${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`
  )
}

/** A file in the capture folder whose name isn't taken (the folder made if it's missing). */
async function freePath(base: string, ext: string) {
  const dir = captureDir()
  await mkdir(dir, { recursive: true })
  const clean = base.replace(/[/:]/g, '-')
  for (let n = 1; ; n++) {
    const path = join(dir, `${clean}${n > 1 ? ` ${n}` : ''}.${ext}`)
    const taken = await access(path).then(
      () => true,
      () => false,
    )
    if (!taken) return path
  }
}

/** simctl's last line of complaint. */
const failure = (error: unknown) =>
  (((error as { stderr?: string }).stderr || (error as Error).message) ?? '')
    .trim()
    .split('\n')
    .pop() || 'It didn’t respond.'

const simctl = (args: string[], timeout = 20_000) => run('xcrun', ['simctl', ...args], { timeout })

/** Screen recordings under way, by simulator. */
const recordings = new Map<string, { child: ChildProcess; path: string; ended: Promise<void> }>()

async function record(udid: string, name: string, on: boolean) {
  const going = recordings.get(udid)
  if (on) {
    if (going) return { ok: true }
    const path = await freePath(`Simulator Screen Recording - ${name} - ${stamp()}`, 'mov')
    const child = spawn('xcrun', ['simctl', 'io', udid, 'recordVideo', '--codec=h264', path])
    const ended = new Promise<void>((done) => child.once('exit', () => done()))
    // Under way once simctl says the first frame is in.
    const started = await new Promise<string | null>((done) => {
      let said = ''
      const timer = setTimeout(() => done('It didn’t start recording.'), 15_000)
      child.stderr.on('data', (chunk: Buffer) => {
        said += chunk.toString()
        if (/Recording started/i.test(said)) {
          clearTimeout(timer)
          done(null)
        }
      })
      child.once('exit', () => {
        clearTimeout(timer)
        done(said.trim().split('\n').pop() || 'It didn’t start recording.')
      })
    })
    if (started) {
      child.kill('SIGINT')
      return { ok: false, error: started }
    }
    recordings.set(udid, { child, path, ended })
    return { ok: true }
  }
  if (!going) return { ok: true }
  recordings.delete(udid)
  // Stopped as with Control-C: simctl finishes the file, then exits.
  going.child.kill('SIGINT')
  await Promise.race([going.ended, new Promise((done) => setTimeout(done, 20_000))])
  return { ok: true, path: going.path }
}

/** Stops a simulator's recording, if one is under way (its window went). */
export function stopRecording(udid: string) {
  void record(udid, '', false)
}

/** The status bar as in Apple's pictures. */
const STATUS_BAR = ['--time', '9:41', '--dataNetwork', 'wifi', '--wifiMode', 'active']
  .concat(['--wifiBars', '3', '--cellularMode', 'active', '--cellularBars', '4'])
  .concat(['--operatorName', '', '--batteryState', 'charged', '--batteryLevel', '100'])

export async function simulatorDo(
  udid: string,
  name: string,
  action: SimAction,
): Promise<{ ok: boolean; error?: string; path?: string; data?: Uint8Array }> {
  try {
    switch (action.kind) {
      case 'screenshot': {
        const path = await freePath(`Simulator Screenshot - ${name} - ${stamp()}`, 'png')
        await simctl(['io', udid, 'screenshot', '--type=png', path])
        return { ok: true, path, data: new Uint8Array(await readFile(path)) }
      }
      case 'record':
        return await record(udid, name, action.on)
      case 'appearance':
        await simctl(['ui', udid, 'appearance', action.value])
        break
      case 'contrast':
        await simctl(['ui', udid, 'increase_contrast', action.on ? 'enabled' : 'disabled'])
        break
      case 'textSize':
        await simctl(['ui', udid, 'content_size', action.value])
        break
      case 'statusBar':
        await simctl(
          action.clean
            ? ['status_bar', udid, 'override', ...STATUS_BAR]
            : ['status_bar', udid, 'clear'],
        )
        break
      case 'location':
        await simctl(
          action.at
            ? ['location', udid, 'set', `${action.at.lat},${action.at.lon}`]
            : ['location', udid, 'clear'],
        )
        break
      case 'openUrl':
        await simctl(['openurl', udid, action.url])
        break
      case 'addMedia':
        await simctl(['addmedia', udid, ...action.paths], 120_000)
        break
      case 'erase': {
        const listed = await listSimulators()
        const was = listed.devices.find((one) => one.udid === udid)?.state === 'Booted'
        if (was) {
          stopRecording(udid)
          await powerSimulator(udid, false)
        }
        await simctl(['erase', udid], 120_000)
        if (was) await powerSimulator(udid, true)
        break
      }
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: failure(error) }
  }
}

export async function simulatorSettings(udid: string): Promise<SimSettings> {
  const ask = (args: string[]) =>
    simctl(args, 10_000).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    )
  const [appearance, contrast, textSize, overrides] = await Promise.all([
    ask(['ui', udid, 'appearance']),
    ask(['ui', udid, 'increase_contrast']),
    ask(['ui', udid, 'content_size']),
    ask(['status_bar', udid, 'list']),
  ])
  return {
    appearance: appearance === 'light' || appearance === 'dark' ? appearance : null,
    contrast: contrast === 'enabled' ? true : contrast === 'disabled' ? false : null,
    textSize: /^[a-z-]+$/.test(textSize) && !/unknown|unsupported/.test(textSize) ? textSize : null,
    cleanStatusBar: /time/i.test(overrides),
    recording: recordings.has(udid),
  }
}
