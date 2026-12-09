import { useEffect, useState, useSyncExternalStore } from 'react'
import { jpegOf, within, type Webview } from '../browse'
import { host } from '../host'
import { BrowserIcon, RefreshIcon } from '../icons'
import { browserName, openLink, useLinks } from '../links'
import { Tip } from '../Tip'

type Snap = {
  state: 'waiting' | 'loading' | 'ready' | 'down'
  at: number
  image?: string
  title?: string
  icon?: string
  reason?: string
}

type FailEvent = Event & { errorCode: number; errorDescription: string; isMainFrame: boolean }

const FRESH_MS = 5 * 60_000
const SETTLE_MS = 900
const GIVE_UP_MS = 15_000
const LOCAL =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{2,5})?(?:[/?#][^\s<>)\]'"`]*)?/gi
const TRAILING = /[.,;:!?]+$/

const snaps = new Map<string, Snap>()
const listeners = new Set<() => void>()
const queue: string[] = []
let running = false
const found = new WeakMap<object, string[]>()

function put(url: string, snap: Snap) {
  snaps.set(url, snap)
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const target = (url: string) => url.replace(/^(https?:\/\/)0\.0\.0\.0/i, '$1localhost')
const shown = (url: string) => url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
const place = (url: string) => {
  try {
    return new URL(target(url)).host
  } catch {
    return shown(url)
  }
}

export function localLinks(item: { text: string }): string[] {
  const kept = found.get(item)
  if (kept) return kept
  const all = [...item.text.matchAll(LOCAL)].map((match) => match[0].replace(TRAILING, ''))
  const links = [...new Set(all)].slice(0, 2)
  found.set(item, links)
  return links
}

function capture(url: string): Promise<void> {
  put(url, { ...snaps.get(url), state: 'loading', at: Date.now() })
  return new Promise((resolve) => {
    const view = document.createElement('webview') as Webview
    view.setAttribute('partition', 'persist:yolren-browser')
    view.className = 'yl-site__probe'
    view.setAttribute('src', target(url))
    let icon = ''
    let done = false
    const finish = (snap: Omit<Snap, 'at'>) => {
      if (done) return
      done = true
      clearTimeout(timer)
      view.remove()
      put(url, { ...snap, at: Date.now() })
      resolve()
    }
    const timer = window.setTimeout(
      () => finish({ state: 'down', reason: 'It took too long to load' }),
      GIVE_UP_MS,
    )
    view.addEventListener('dom-ready', () => {
      try {
        view.setAudioMuted(true)
      } catch {}
    })
    view.addEventListener('page-favicon-updated', (e) => {
      icon = (e as Event & { favicons?: string[] }).favicons?.[0] ?? icon
    })
    view.addEventListener('did-fail-load', (e) => {
      const fail = e as FailEvent
      if (!fail.isMainFrame || fail.errorCode === -3) return
      finish({ state: 'down', reason: fail.errorDescription })
    })
    view.addEventListener(
      'did-stop-loading',
      () => {
        window.setTimeout(() => {
          if (done) return
          const title = view.getTitle()
          void within(view.capturePage(), 4000).then(async (picture) => {
            const shot = picture && !picture.isEmpty() ? await jpegOf(picture, 480, 0.74) : null
            const image = shot ? `data:image/jpeg;base64,${shot.data}` : undefined
            finish({
              state: 'ready',
              ...(title && title !== place(url) ? { title } : {}),
              ...(icon ? { icon } : {}),
              ...(image ? { image } : {}),
            })
          })
        }, SETTLE_MS)
      },
      { once: true },
    )
    ;(document.querySelector('.nd') ?? document.body).append(view)
  })
}

async function pump() {
  if (running) return
  running = true
  while (queue.length) await capture(queue.shift()!)
  running = false
}

function ask(url: string, again = false) {
  if (!host.available) return
  const have = snaps.get(url)
  if (have && !again) {
    if (have.state === 'waiting' || have.state === 'loading') return
    if (Date.now() - have.at < FRESH_MS) return
  }
  put(url, { ...have, state: 'waiting', at: Date.now() })
  if (!queue.includes(url)) queue.push(url)
  void pump()
}

function Favicon({ src }: { src: string | undefined }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src) return <BrowserIcon size={14} />
  return (
    <img
      className="yl-site__favicon"
      src={src}
      alt=""
      draggable={false}
      onError={() => setFailed(src)}
    />
  )
}

export function SitePreview({ url }: { url: string }) {
  const snap = useSyncExternalStore(subscribe, () => snaps.get(url))
  const links = useLinks()
  useEffect(() => ask(url), [url])
  const state = snap?.state ?? 'waiting'
  const busy = state === 'waiting' || state === 'loading'
  const open = target(url)
  return (
    <section className="yl-site" aria-label={`Preview of ${shown(url)}`}>
      <div className="yl-site__card">
        <button
          className="yl-site__shot"
          data-state={state}
          aria-label="Open beside the chat"
          onClick={() => openLink(open, 'tab')}
        >
          {snap?.image ? (
            <img key={snap.image.length} src={snap.image} alt="" draggable={false} />
          ) : (
            <span className="yl-site__ghost" />
          )}
        </button>
        <div className="yl-site__words">
          <span className="yl-site__title">
            <Favicon src={snap?.icon} />
            <span className="yl-site__name">{snap?.title ?? place(url)}</span>
          </span>
          <a
            className="yl-site__url"
            href={open}
            data-link={open}
            title={open}
            onClick={(e) => {
              e.preventDefault()
              openLink(open)
            }}
          >
            {shown(url)}
          </a>
          <span className="yl-site__state" data-state={state}>
            {busy
              ? 'Loading a preview…'
              : state === 'down'
                ? 'Not running right now'
                : `Running on ${place(url)}`}
          </span>
        </div>
        {!busy && (
          <button
            className="yl-site__again yl-hov yl-tipped"
            aria-label="Load the preview again"
            onClick={() => ask(url, true)}
          >
            <RefreshIcon size={14} />
            <Tip label="Load again" end />
          </button>
        )}
      </div>
      <div className="yl-wrap__tray yl-site__tray">
        <button className="yl-set__btn" onClick={() => openLink(open, 'app')}>
          Open in {browserName(links)}
        </button>
        <button className="yl-set__btn" data-ink="" onClick={() => openLink(open, 'tab')}>
          Open beside the chat
        </button>
      </div>
    </section>
  )
}
