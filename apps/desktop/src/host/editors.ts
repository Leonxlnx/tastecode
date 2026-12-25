/**
 * Opening a project, or a file of it at its line, in the person's own code editor
 * (`editors.list`, `editor.open`). The window only names an editor of the table below: which
 * program that is, and what it is started with, is decided here.
 *
 * On Windows the editor's own program is started, never the `.cmd` beside it: that one runs in
 * a console, which would flash up. On macOS an app can sit in Applications without its command
 * on the PATH, so the bundle's own command is used.
 */
import { spawn } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { EditorInfo, EditorPlace, EditorProblem } from '@yolren/contracts'
import { systemProgram } from '@harness/proc/locate'
import { toolFolders } from './tools'

type Launch = 'code' | 'colon' | 'jetbrains' | 'folder'

export type Editor = EditorInfo & {
  /**
   * How it is told a folder and a line. `code`: VS Code and what is built from it (`--goto`).
   * `colon`: `file:line:col`. `jetbrains`: `--line`. `folder`: opens what it is given.
   */
  launch: Launch
  /** Its command on the PATH. */
  commands: string[]
  /** Windows: its program, below a folder programs are installed to. */
  windows?: string[]
  /** macOS: its bundle, and the command inside it. */
  mac?: { app: string; command?: string }
}

const vscode = (id: string, name: string, command: string, folder: string, exe: string) => ({
  id,
  name,
  launch: 'code' as const,
  commands: [command],
  windows: [`${folder}/${exe}.exe`],
})
const inApp = (app: string, command: string) => ({
  mac: { app, command: `Contents/Resources/app/bin/${command}` },
})
/** A JetBrains IDE; its folder on Windows carries the version, so it is matched by its start. */
const jetbrains = (id: string, name: string, command: string, exe = `${command}64`): Editor => ({
  id,
  name,
  launch: 'jetbrains',
  commands: [command],
  windows: [`JetBrains/${name}*/bin/${exe}.exe`, `${name}*/bin/${exe}.exe`],
  mac: { app: name, command: `Contents/MacOS/${command}` },
})

/** In the order the menu lists them until one has been used. */
export const EDITORS: Editor[] = [
  { ...vscode('cursor', 'Cursor', 'cursor', 'cursor', 'Cursor'), ...inApp('Cursor', 'cursor') },
  {
    ...vscode('vscode', 'VS Code', 'code', 'Microsoft VS Code', 'Code'),
    ...inApp('Visual Studio Code', 'code'),
  },
  {
    ...vscode(
      'vscode-insiders',
      'VS Code Insiders',
      'code-insiders',
      'Microsoft VS Code Insiders',
      'Code - Insiders',
    ),
    ...inApp('Visual Studio Code - Insiders', 'code-insiders'),
  },
  {
    ...vscode('windsurf', 'Windsurf', 'windsurf', 'Windsurf', 'Windsurf'),
    ...inApp('Windsurf', 'windsurf'),
  },
  {
    ...vscode('antigravity', 'Antigravity', 'antigravity', 'Antigravity', 'Antigravity'),
    ...inApp('Antigravity', 'antigravity'),
  },
  { ...vscode('kiro', 'Kiro', 'kiro', 'Kiro', 'Kiro'), ...inApp('Kiro', 'code') },
  { ...vscode('trae', 'Trae', 'trae', 'Trae', 'Trae'), ...inApp('Trae', 'trae') },
  {
    ...vscode('vscodium', 'VSCodium', 'codium', 'VSCodium', 'VSCodium'),
    ...inApp('VSCodium', 'codium'),
  },
  {
    id: 'zed',
    name: 'Zed',
    launch: 'colon',
    // Some Linux packages call it zeditor, since another program was there first.
    commands: process.platform === 'linux' ? ['zed', 'zeditor'] : ['zed'],
    windows: ['Zed/Zed.exe'],
    mac: { app: 'Zed', command: 'Contents/MacOS/cli' },
  },
  {
    id: 'sublime',
    name: 'Sublime Text',
    launch: 'colon',
    commands: ['subl'],
    windows: ['Sublime Text/sublime_text.exe'],
    mac: { app: 'Sublime Text', command: 'Contents/SharedSupport/bin/subl' },
  },
  jetbrains('webstorm', 'WebStorm', 'webstorm'),
  jetbrains('intellij', 'IntelliJ IDEA', 'idea'),
  jetbrains('pycharm', 'PyCharm', 'pycharm'),
  jetbrains('phpstorm', 'PhpStorm', 'phpstorm'),
  jetbrains('goland', 'GoLand', 'goland'),
  jetbrains('rider', 'Rider', 'rider'),
  jetbrains('clion', 'CLion', 'clion'),
  jetbrains('rubymine', 'RubyMine', 'rubymine'),
  jetbrains('rustrover', 'RustRover', 'rustrover'),
  {
    ...jetbrains('android-studio', 'Android Studio', 'studio'),
    windows: ['Android/Android Studio/bin/studio64.exe'],
  },
  { id: 'xcode', name: 'Xcode', launch: 'folder', commands: [], mac: { app: 'Xcode' } },
]

/** A found editor: the program to start and what goes before the place. */
export type Found = { file: string; lead: string[] }

const isFile = async (file: string) => !!(await stat(file).catch(() => null))?.isFile()
const isFolder = async (folder: string) => !!(await stat(folder).catch(() => null))?.isDirectory()

/** The files `pattern` names below `base`; one `*` in it, at the end of a folder's name, takes
    any version, the newest first. */
async function matches(base: string, pattern: string): Promise<string[]> {
  const parts = pattern.split('/')
  const at = parts.findIndex((part) => part.endsWith('*'))
  if (at < 0) return [path.join(base, ...parts)]
  const above = path.join(base, ...parts.slice(0, at))
  const start = parts[at]!.slice(0, -1).toLowerCase()
  const names = await readdir(above).catch(() => [] as string[])
  return names
    .filter((name) => name.toLowerCase().startsWith(start))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((name) => path.join(above, name, ...parts.slice(at + 1)))
}

export type Places = {
  platform: NodeJS.Platform
  /** Windows: the folders programs are installed to. macOS: the Applications folders. */
  bases: string[]
  /** The folders of the PATH, a new terminal's included. */
  folders: () => Promise<string[]>
}

/** What lies in the folders of the PATH, by name. */
type Shelf = { folder: string; names: ReadonlySet<string> }[]

/** Each folder is read once, whatever is looked for in it: asking for every name an editor's
    command could have there took thousands of looks at the disk. */
const SLOW_MS = 3_000
const read = (folder: string) =>
  Promise.race([
    readdir(folder).catch(() => [] as string[]),
    // A network folder that is not there now can take very long to say so.
    new Promise<string[]>((done) => setTimeout(() => done([]), SLOW_MS).unref()),
  ])
async function shelfOf({ platform, folders }: Places): Promise<Shelf> {
  const named = (name: string) => (platform === 'win32' ? name.toLowerCase() : name)
  return Promise.all(
    (await folders()).map(async (folder) => ({
      folder,
      names: new Set((await read(folder)).map(named)),
    })),
  )
}

function placesHere(): Places {
  const { env, platform } = process
  const home = homedir()
  const bases =
    platform === 'win32'
      ? [
          path.join(env['LOCALAPPDATA'] ?? path.join(home, 'AppData', 'Local'), 'Programs'),
          env['ProgramFiles'] ?? 'C:\\Program Files',
          env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
        ]
      : platform === 'darwin'
        ? [
            '/Applications',
            path.join(home, 'Applications'),
            path.join(home, 'Applications', 'JetBrains Toolbox'),
          ]
        : []
  return { platform, bases, folders: toolFolders }
}

/** The program of an editor, or null where it isn't installed. */
export async function findEditor(
  editor: Editor,
  places: Places = placesHere(),
  shelf: () => Promise<Shelf> = () => shelfOf(places),
): Promise<Found | null> {
  const { platform, bases } = places
  if (platform === 'darwin' && editor.mac) {
    const { app, command } = editor.mac
    for (const base of bases) {
      const bundle = path.join(base, `${app}.app`)
      if (!(await isFolder(bundle))) continue
      const own = command && path.join(bundle, command)
      if (own && (await isFile(own))) return { file: own, lead: [] }
      return { file: systemProgram('open'), lead: ['-a', bundle] }
    }
  }
  if (platform === 'win32') {
    for (const base of bases)
      for (const pattern of editor.windows ?? [])
        for (const file of await matches(base, pattern))
          if (await isFile(file)) return { file, lead: [] }
    // Installed somewhere else, with its command's folder on the PATH: its program is beside
    // that folder, or a few above it (Cursor's is in resources/app/bin).
    const exes = (editor.windows ?? []).map((pattern) => pattern.split('/').at(-1)!)
    for (const { folder, names } of editor.commands.length > 0 ? await shelf() : []) {
      const named = editor.commands.some((name) =>
        ['.cmd', '.exe', '.bat'].some((end) => names.has(name + end)),
      )
      if (!named) continue
      for (const up of ['.', '..', '../..', '../../..'])
        for (const exe of exes) {
          const file = path.join(folder, up, exe)
          if (await isFile(file)) return { file, lead: [] }
        }
    }
    return null
  }
  if (editor.commands.length === 0) return null
  const all = await shelf()
  for (const command of editor.commands)
    for (const { folder, names } of all) {
      const file = path.join(folder, command)
      if (names.has(command) && (await isFile(file))) return { file, lead: [] }
    }
  return null
}

/** The editors installed on a computer, in the table's order. */
export async function findEditors(places: Places): Promise<EditorInfo[]> {
  // Read once for all of them: on macOS and Linux asking for the PATH can start a shell.
  let shared: Promise<Shelf> | undefined
  const shelf = () => (shared ??= shelfOf(places))
  const found = await Promise.all(EDITORS.map((editor) => findEditor(editor, places, shelf)))
  return EDITORS.flatMap(({ id, name }, at) => (found[at] ? [{ id, name }] : []))
}

/** An editor installed meanwhile is there this soon. Asked again at every chat and menu. */
const KEEP_MS = 60_000
let kept: { at: number; list: Promise<EditorInfo[]> } | undefined

/** The editors installed here. */
export function listEditors(now = Date.now()): Promise<EditorInfo[]> {
  if (!kept || now - kept.at >= KEEP_MS || now < kept.at)
    kept = { at: now, list: findEditors(placesHere()) }
  return kept.list
}

/** What the editor is started with to show the place. */
export function editorArguments(editor: Editor, found: Found, place: EditorPlace): string[] {
  const { root, file, line, col } = place
  // Through `open` a bundle takes only what it shall open.
  const plain = editor.launch === 'folder' || found.lead.length > 0
  if (plain) return [...found.lead, file ?? root]
  if (!file) return [root]
  const at = line ? `${file}:${line}:${col ?? 1}` : file
  if (editor.launch === 'code') return [root, '--goto', at]
  if (editor.launch === 'colon') return [root, at]
  // A file in an IDE opens in the window of the project it belongs to.
  return line ? ['--line', String(line), ...(col ? ['--column', String(col)] : []), file] : [file]
}

/** What an editor must not inherit: with these an Electron one starts as plain Node, or takes
    itself for a part of this app. */
async function editorEnvironment(): Promise<NodeJS.ProcessEnv> {
  const own = Object.entries(process.env).filter(
    ([key]) => !/^(?:ELECTRON_|VSCODE_|NODE_OPTIONS$|NODE_ENV$|HARNESS_|TASTECODE_)/i.test(key),
  )
  const env = Object.fromEntries(own)
  // An app opened from the Dock has a bare PATH, and an editor started by its own command keeps
  // what it is given: its tasks and extensions would find no node.
  if (process.platform !== 'win32') env['PATH'] = (await toolFolders()).join(path.delimiter)
  return env
}

export type Start = (file: string, args: string[]) => Promise<boolean>

const startEditor: Start = async (file, args) => {
  const env = await editorEnvironment()
  return new Promise((done) => {
    // It outlives the app and shows its own window: nothing of it is hidden or piped.
    const child = spawn(file, args, {
      cwd: homedir(),
      detached: true,
      stdio: 'ignore',
      env,
    })
    child.once('error', () => done(false))
    child.once('spawn', () => {
      child.unref()
      done(true)
    })
  })
}

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const isInside = (file: string, root: string) => {
  const way = path.relative(root, file)
  return way !== '' && !path.isAbsolute(way) && way.split(path.sep)[0] !== '..'
}

/** Whether a project is a whole disk, or the folder of all a person has: programs are in those too. */
const isEverything = (root: string) => {
  const at = path.resolve(root)
  const home = homedir()
  return at === path.parse(at).root || path.relative(at, home) === '' || isInside(home, at)
}

/** Opens a place in an editor; what went wrong, or null. */
export async function openInEditor(
  id: string,
  place: EditorPlace,
  places: Places = placesHere(),
  start: Start = startEditor,
): Promise<EditorProblem | null> {
  const editor = EDITORS.find((one) => one.id === id)
  if (!editor) return 'missing'
  const { root, file } = place
  if (!path.isAbsolute(root) || !(await stat(root).catch(() => null))?.isDirectory()) return 'gone'
  if (file !== undefined) {
    if (!path.isAbsolute(file) || !isInside(file, root)) return 'gone'
    if (!(await stat(file).catch(() => null))) return 'gone'
  }
  const found = await findEditor(editor, places)
  // Never a program out of the project itself, which may hold anything.
  if (!found || (isInside(found.file, root) && !isEverything(root))) return 'missing'
  const args = editorArguments(editor, found, {
    root,
    ...(file === undefined ? {} : { file }),
    ...(whole(place.line) ? { line: place.line } : {}),
    ...(whole(place.col) ? { col: place.col } : {}),
  })
  return (await start(found.file, args).catch(() => false)) ? null : 'failed'
}
