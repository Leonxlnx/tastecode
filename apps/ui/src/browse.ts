import { useSyncExternalStore } from 'react'
import type { AgentBrowserCommand } from '@yolren/contracts'
import { runAgentCommand } from './engine/browser/run'
import { host } from './host'

if (import.meta.hot) import.meta.hot.accept(() => location.reload())

type Picture = {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  resize(options: { width: number; quality?: string }): Picture
  toDataURL(): string
}

export type Webview = HTMLElement & {
  loadURL(url: string): Promise<void>
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  canGoBack(): boolean
  canGoForward(): boolean
  executeJavaScript(code: string, gesture?: boolean): Promise<unknown>
  sendInputEvent(event: Record<string, unknown>): void
  insertText(text: string): Promise<void>
  capturePage(): Promise<Picture>
  getURL(): string
  getTitle(): string
  isLoading(): boolean
  getZoomFactor(): number
  getWebContentsId(): number
  setAudioMuted(muted: boolean): void
}

export type Loaded = { url: string; title: string; error?: string }
export type ConsoleLine = {
  level: 'error' | 'warning' | 'info' | 'debug'
  text: string
  at: string
  time: number
}

export type Driver = {
  go(url: string): Promise<Loaded>
  settle(): Promise<Loaded>
  view(): Webview | null
  lines(): ConsoleLine[]
  driving(on: boolean): void
}

type Shell = { browserFor(chat: string | null, show: boolean): string | null }

const drivers = new Map<string, Driver>()
const awaiting = new Map<string, ((driver: Driver) => void)[]>()
let wanted: string[] = []
const wantedListeners = new Set<() => void>()
let shell: Shell | null = null

export function register(key: string, driver: Driver) {
  drivers.set(key, driver)
  for (const give of awaiting.get(key) ?? []) give(driver)
  awaiting.delete(key)
  return () => {
    if (drivers.get(key) === driver) drivers.delete(key)
  }
}

function driverAt(key: string, ms = 8000): Promise<Driver | null> {
  const have = drivers.get(key)
  if (have) return Promise.resolve(have)
  return new Promise((resolve) => {
    const give = (driver: Driver) => {
      clearTimeout(timer)
      resolve(driver)
    }
    const timer = window.setTimeout(() => {
      awaiting.set(
        key,
        (awaiting.get(key) ?? []).filter((one) => one !== give),
      )
      resolve(null)
    }, ms)
    awaiting.set(key, [...(awaiting.get(key) ?? []), give])
  })
}

function want(key: string) {
  if (wanted.includes(key)) return
  wanted = [...wanted, key]
  for (const listener of wantedListeners) listener()
}

export const useWanted = () =>
  useSyncExternalStore(
    (listener) => {
      wantedListeners.add(listener)
      return () => wantedListeners.delete(listener)
    },
    () => wanted,
  )

export function setBrowseShell(next: Shell) {
  shell = next
  return () => {
    if (shell === next) shell = null
  }
}

export const canBrowseHere = () => shell !== null

export async function openInTab(url: string): Promise<boolean> {
  const key = shell?.browserFor(null, true)
  if (!key) return false
  want(key)
  const driver = await driverAt(key)
  if (!driver) return false
  void driver.go(url)
  return true
}

export const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

export function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, pause(ms).then(() => null)])
}

export async function jpegOf(picture: Picture, most: number, quality: number) {
  const fit =
    picture.getSize().width > most ? picture.resize({ width: most, quality: 'good' }) : picture
  const image = new Image()
  image.src = fit.toDataURL()
  try {
    await image.decode()
  } catch {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const pen = canvas.getContext('2d')
  if (!pen) return null
  pen.fillStyle = '#fff'
  pen.fillRect(0, 0, canvas.width, canvas.height)
  pen.drawImage(image, 0, 0)
  return {
    data: canvas.toDataURL('image/jpeg', quality).replace(/^data:image\/jpeg;base64,/, ''),
    width: canvas.width,
    height: canvas.height,
  }
}

const SHOWN = new Set<AgentBrowserCommand['action']>([
  'open',
  'navigate',
  'click',
  'type',
  'scroll',
  'screenshot',
])

const refuse = (id: string, error: string) =>
  host.send({ type: 'browser.answer', answer: { id, ok: false, error } })

async function answer(chat: string, command: AgentBrowserCommand) {
  const key = shell?.browserFor(chat, SHOWN.has(command.action))
  if (!key) return refuse(command.id, 'There’s no tab to open the browser in.')
  want(key)
  const driver = await driverAt(key)
  if (!driver) return refuse(command.id, 'The browser didn’t come up in time.')
  driver.driving(true)
  try {
    host.send({ type: 'browser.answer', answer: await runAgentCommand(command, driver) })
  } finally {
    driver.driving(false)
  }
}

let told: string | null = null

export function showChats(chats: string[]) {
  if (!host.available || !host.engine) return
  const now = JSON.stringify(chats)
  if (now === told) return
  told = now
  host.send({ type: 'browser.chats', chats })
}

if (host.available)
  host.on((message) => {
    if (message.type === 'browser.command') void answer(message.chat, message.command)
  })
