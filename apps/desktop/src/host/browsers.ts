import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import type { InstalledBrowser } from '@yolren/contracts'
import { openInBrowser, webAddress } from './tools'

const run = promisify(execFile)

type Found = InstalledBrowser & { open: string }

const MAC_APPS: [name: string, app: string, bundle: string][] = [
  ['Safari', 'Safari.app', 'com.apple.safari'],
  ['Google Chrome', 'Google Chrome.app', 'com.google.chrome'],
  ['Arc', 'Arc.app', 'company.thebrowser.browser'],
  ['Dia', 'Dia.app', 'company.thebrowser.dia'],
  ['Firefox', 'Firefox.app', 'org.mozilla.firefox'],
  ['Brave', 'Brave Browser.app', 'com.brave.browser'],
  ['Microsoft Edge', 'Microsoft Edge.app', 'com.microsoft.edgemac'],
  ['Zen', 'Zen.app', 'app.zen-browser.zen'],
  ['Orion', 'Orion.app', 'com.kagi.kagimacos'],
  ['Opera', 'Opera.app', 'com.operasoftware.opera'],
  ['Vivaldi', 'Vivaldi.app', 'com.vivaldi.vivaldi'],
  ['Chromium', 'Chromium.app', 'org.chromium.chromium'],
]

const LINUX_BINS: [name: string, bin: string][] = [
  ['Google Chrome', 'google-chrome'],
  ['Chromium', 'chromium'],
  ['Chromium', 'chromium-browser'],
  ['Firefox', 'firefox'],
  ['Brave', 'brave-browser'],
  ['Microsoft Edge', 'microsoft-edge'],
  ['Vivaldi', 'vivaldi'],
  ['Opera', 'opera'],
]

async function regTree(root: string): Promise<Map<string, Map<string, string>>> {
  const keys = new Map<string, Map<string, string>>()
  try {
    const { stdout } = await run('reg', ['query', root, '/s'], {
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    let key = ''
    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith('HKEY_')) {
        key = line.trim().toLowerCase()
        keys.set(key, new Map())
        continue
      }
      const value = /^\s+(.+?)\s{4}REG_\w+(?:\s{4}(.*))?$/.exec(line)
      if (key && value) keys.get(key)!.set(value[1]!.toLowerCase(), (value[2] ?? '').trim())
    }
  } catch {}
  return keys
}

function exeOf(command: string) {
  const quoted = /^"([^"]+)"/.exec(command.trim())
  if (quoted) return quoted[1]!
  const bare = /^(.+?\.exe)\b/i.exec(command.trim())
  return bare ? bare[1]! : ''
}

async function windowsBrowsers(): Promise<Found[]> {
  const roots = [
    'HKCU\\SOFTWARE\\Clients\\StartMenuInternet',
    'HKLM\\SOFTWARE\\Clients\\StartMenuInternet',
    'HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet',
  ]
  const [choice, ...trees] = await Promise.all([
    run(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
        '/v',
        'ProgId',
      ],
      { windowsHide: true },
    ).then(
      ({ stdout }) => /ProgId\s+REG_SZ\s+(\S+)/i.exec(stdout)?.[1]?.toLowerCase() ?? '',
      () => '',
    ),
    ...roots.map(regTree),
  ])
  const found = new Map<string, Found>()
  roots.forEach((root, i) => {
    const tree = trees[i]!
    const prefix = `${root.replace(/^HKCU/, 'HKEY_CURRENT_USER').replace(/^HKLM/, 'HKEY_LOCAL_MACHINE')}\\`
    for (const key of tree.keys()) {
      if (!key.startsWith(prefix.toLowerCase())) continue
      const client = key.slice(prefix.length)
      if (!client || client.includes('\\')) continue
      const exe = exeOf(tree.get(`${key}\\shell\\open\\command`)?.get('(default)') ?? '')
      if (!exe || !existsSync(exe) || /\\iexplore\.exe$/i.test(exe)) continue
      const name = tree.get(key)?.get('(default)') || client
      const id = `win:${client}`
      if ([...found.values()].some((one) => one.open.toLowerCase() === exe.toLowerCase())) continue
      const https = tree.get(`${key}\\capabilities\\urlassociations`)?.get('https')?.toLowerCase()
      found.set(id, {
        id,
        name,
        open: exe,
        ...(choice && https === choice ? { default: true } : {}),
      })
    }
  })
  return [...found.values()]
}

async function macBrowsers(): Promise<Found[]> {
  const places = ['/Applications', join(homedir(), 'Applications')]
  const handlers = await run(
    'plutil',
    [
      '-convert',
      'json',
      '-o',
      '-',
      join(
        homedir(),
        'Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist',
      ),
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  ).then(
    ({ stdout }) => {
      const list = (JSON.parse(stdout) as { LSHandlers?: Record<string, unknown>[] }).LSHandlers
      const https = (list ?? []).find((one) => one['LSHandlerURLScheme'] === 'https')
      return String(https?.['LSHandlerRoleAll'] ?? '').toLowerCase()
    },
    () => '',
  )
  return MAC_APPS.flatMap(([name, app, bundle]): Found[] => {
    const place = places.map((dir) => join(dir, app)).find((path) => existsSync(path))
    if (!place) return []
    const chosen = handlers ? handlers === bundle : name === 'Safari'
    return [{ id: `mac:${bundle}`, name, open: place, ...(chosen ? { default: true } : {}) }]
  })
}

async function linuxBrowsers(): Promise<Found[]> {
  const dirs = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)
  const chosen = await run('xdg-settings', ['get', 'default-web-browser']).then(
    ({ stdout }) => stdout.trim().replace(/\.desktop$/, ''),
    () => '',
  )
  const seen = new Set<string>()
  return LINUX_BINS.flatMap(([name, bin]): Found[] => {
    const path = dirs.map((dir) => join(dir, bin)).find((one) => existsSync(one))
    if (!path || seen.has(name)) return []
    seen.add(name)
    return [
      {
        id: `linux:${bin}`,
        name,
        open: path,
        ...(chosen && chosen.startsWith(bin) ? { default: true } : {}),
      },
    ]
  })
}

let known: Promise<Found[]> | null = null

function findAll(): Promise<Found[]> {
  known ??= (
    process.platform === 'win32'
      ? windowsBrowsers()
      : process.platform === 'darwin'
        ? macBrowsers()
        : linuxBrowsers()
  ).then(
    (all) =>
      all.toSorted(
        (a, b) => Number(!!b.default) - Number(!!a.default) || a.name.localeCompare(b.name),
      ),
    () => [],
  )
  return known
}

export async function listBrowsers(fresh = false): Promise<InstalledBrowser[]> {
  if (fresh) known = null
  const all = await findAll()
  return all.map(({ id, name, default: chosen }) => ({
    id,
    name,
    ...(chosen ? { default: true } : {}),
  }))
}

export async function openLink(address: string, browser: string) {
  const url = webAddress(address)
  if (!url) return
  const chosen = browser ? (await findAll()).find((one) => one.id === browser) : undefined
  if (!chosen || chosen.default) return void openInBrowser(url)
  if (process.platform === 'darwin')
    return void execFile('open', ['-a', chosen.open, url], () => {})
  const child = spawn(chosen.open, [url], { detached: true, stdio: 'ignore' })
  child.on('error', () => openInBrowser(url))
  child.unref()
}
