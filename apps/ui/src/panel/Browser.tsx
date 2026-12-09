/**
 * Browser: a real browser in the panel. In the desktop app it's Electron's <webview>, its
 * pages in a process and session of their own (main locks them down as they attach); in a
 * plain browser an <iframe>, which many sites refuse. Back, forward, reload (stop while it
 * loads) and an address field: a bare port or localhost opens over http, a domain over
 * https, anything else is a search. While a page loads, a thin ink line with a soft glow at
 * its head runs along the address field's foot. Close page comes in beside the field once a
 * page is open, and goes again with it. With no page open, the start page lists the dev
 * servers running on this machine (the host asks lsof), each with its own icon when it
 * serves one, so a local app is one press away.
 */
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { register, type ConsoleLine, type Loaded, type Webview } from '../browse'
import { host, listPorts } from '../host'
import { ArrowIcon, BrowserIcon, RefreshIcon, RunningIcon, StopIcon } from '../icons'
import { CloseIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { Empty, Tool } from './parts'

/** How often the start page looks for servers again while it's up. */
const PORTS_MS = 3000
/** The progress line's finish: filling to the end, then fading. */
const DONE_MS = 420
const DRIVEN_MS = 1400
const LINES_KEPT = 200

type NavEvent = Event & { url: string; isMainFrame?: boolean }
type FailEvent = Event & {
  errorCode: number
  errorDescription: string
  validatedURL: string
  isMainFrame: boolean
}
type ConsoleEvent = Event & {
  level: number | string
  message: string
  line?: number
  sourceId?: string
}

const LEVELS: ConsoleLine['level'][] = ['debug', 'info', 'warning', 'error']

function levelOf(level: number | string): ConsoleLine['level'] {
  if (typeof level === 'number') return LEVELS[level] ?? 'info'
  return LEVELS.includes(level as ConsoleLine['level']) ? (level as ConsoleLine['level']) : 'info'
}

function sourceOf(e: ConsoleEvent) {
  const file = (e.sourceId ?? '').split(/[?#]/)[0]?.split('/').pop() ?? ''
  return file ? `${file}${e.line ? `:${e.line}` : ''}` : ''
}

/** What was typed, as a URL: a port or localhost over http, a domain over https, else a search. */
function toUrl(text: string) {
  const typed = text.trim()
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(typed) || typed.startsWith('about:')) return typed
  if (/^\d{2,5}$/.test(typed)) return `http://localhost:${typed}`
  if (/^:\d{2,5}/.test(typed)) return `http://localhost${typed}`
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?([/?#].*)?$/i.test(typed)) {
    return `http://${typed}`
  }
  if (/^[^\s/]+\.[a-z]{2,}([/:?#]\S*)?$/i.test(typed)) return `https://${typed}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(typed)}`
}

/** A URL as the field shows it at rest: no scheme, no trailing slash. */
const shown = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '')

export function BrowserPane({ active, owner, tab }: PaneProps) {
  // The page first asked for (it mounts the view; later ones load into it), and where it is.
  const [first, setFirst] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(false)
  // The progress line: running, finishing (it fills, then fades), or gone. One element per
  // load (keyed by runs), so the page settling on its address mid-load doesn't restart it.
  const [line, setLine] = useState<'run' | 'done' | null>(null)
  const [runs, setRuns] = useState(0)
  const progress = useRef<HTMLSpanElement>(null)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [failed, setFailed] = useState<{ url: string; reason: string } | null>(null)
  const [ports, setPorts] = useState<{ port: number; command: string }[] | null>(null)
  const view = useRef<Webview | null>(null)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const ready = useRef(false)
  const field = useRef<HTMLInputElement>(null)
  const real = host.available
  const waiters = useRef<((loaded: Loaded) => void)[]>([])
  const lines = useRef<ConsoleLine[]>([])
  const [driven, setDriven] = useState(false)
  const drivenTimer = useRef(0)

  const go = (target: string) => {
    // A new address mid-load starts the progress line again.
    if (loading) setRuns((n) => n + 1)
    setFailed(null)
    setUrl(target)
    setAddress(shown(target))
    if (!first) setFirst(target)
    else if (real && view.current && ready.current)
      void view.current.loadURL(target).catch(() => {})
    else if (frame.current) frame.current.src = target
  }
  const goNow = useRef(go)
  useLayoutEffect(() => {
    goNow.current = go
  })

  const landed = (loaded: Loaded) => {
    const waiting = waiters.current
    waiters.current = []
    for (const done of waiting) done(loaded)
  }

  useEffect(() => {
    if (!owner || !tab || !real) return
    const loadedNow = (): Loaded => {
      const el = view.current
      return el && ready.current
        ? { url: el.getURL(), title: el.getTitle() }
        : { url: '', title: '' }
    }
    const next = () =>
      new Promise<Loaded>((resolve) => {
        waiters.current.push(resolve)
      })
    return register(`${owner} ${tab}`, {
      go: (target) => {
        const loaded = next()
        goNow.current(target)
        return loaded
      },
      settle: () => {
        const el = view.current
        return el && ready.current && !el.isLoading() ? Promise.resolve(loadedNow()) : next()
      },
      view: () => (ready.current ? view.current : null),
      lines: () => lines.current,
      driving: (on) => {
        clearTimeout(drivenTimer.current)
        if (on) setDriven(true)
        else drivenTimer.current = window.setTimeout(() => setDriven(false), DRIVEN_MS)
      },
    })
  }, [owner, tab, real])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!address.trim()) return
    go(toUrl(address))
    field.current?.blur()
  }

  const closePage = () => {
    setFirst(null)
    setUrl('')
    setAddress('')
    setLoading(false)
    setFailed(null)
    setNav({ back: false, forward: false })
    ready.current = false
  }

  // The view's own news: loading, where it went, and when it couldn't get there.
  useEffect(() => {
    const el = view.current
    if (!real || !first || !el) return
    const sync = () => setNav({ back: el.canGoBack(), forward: el.canGoForward() })
    const onReady = () => {
      ready.current = true
      sync()
    }
    const onStart = () => {
      setLoading(true)
      setFailed(null)
    }
    const onStop = () => {
      setLoading(false)
      sync()
      landed({ url: el.getURL(), title: el.getTitle() })
    }
    const onNavigate = (e: Event) => {
      const { url: to, isMainFrame } = e as NavEvent
      if (isMainFrame === false) return
      if (e.type === 'did-navigate') lines.current = []
      setUrl(to)
      setAddress(shown(to))
      sync()
    }
    const onFail = (e: Event) => {
      const fail = e as FailEvent
      // -3 is a load given up for another (a new address typed mid-load).
      if (!fail.isMainFrame || fail.errorCode === -3) return
      setFailed({ url: fail.validatedURL, reason: fail.errorDescription })
      landed({ url: fail.validatedURL, title: '', error: fail.errorDescription })
    }
    const onConsole = (e: Event) => {
      const said = e as ConsoleEvent
      if (String(said.message).includes('Electron Security Warning')) return
      lines.current = [
        ...lines.current.slice(-(LINES_KEPT - 1)),
        {
          level: levelOf(said.level),
          text: String(said.message).slice(0, 2000),
          at: sourceOf(said),
          time: Date.now(),
        },
      ]
    }
    const events: [string, (e: Event) => void][] = [
      ['dom-ready', onReady],
      ['did-start-loading', onStart],
      ['did-stop-loading', onStop],
      ['did-navigate', onNavigate],
      ['did-navigate-in-page', onNavigate],
      ['did-fail-load', onFail],
      ['console-message', onConsole],
    ]
    for (const [name, handler] of events) el.addEventListener(name, handler)
    return () => {
      for (const [name, handler] of events) el.removeEventListener(name, handler)
    }
  }, [real, first])

  // The progress line follows loading: it runs, and when the page is in it fills and fades.
  const [wasLoading, setWasLoading] = useState(false)
  if (loading !== wasLoading) {
    setWasLoading(loading)
    setLine(loading ? 'run' : 'done')
    if (loading) setRuns((n) => n + 1)
  }
  // Done: from wherever its run has got to, it fills to the end and fades (over the run's
  // CSS animation, which a script animation outranks).
  useLayoutEffect(() => {
    const el = progress.current
    if (line !== 'done' || !el) return
    const from = getComputedStyle(el).translate
    const finish = el.animate(
      [
        { translate: from, opacity: 1 },
        { translate: '0 0', opacity: 1, offset: 0.55 },
        { translate: '0 0', opacity: 0 },
      ],
      { duration: DONE_MS, easing: 'ease', fill: 'forwards' },
    )
    const timer = window.setTimeout(() => setLine(null), DONE_MS)
    return () => {
      clearTimeout(timer)
      finish.cancel()
    }
  }, [line])

  // The start page's servers, looked for while it's up.
  useEffect(() => {
    if (!active || first) return
    let alive = true
    const look = () =>
      void listPorts().then((found) => {
        if (alive) setPorts(found)
      })
    look()
    const timer = window.setInterval(look, PORTS_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [active, first])

  // ⌘L (Ctrl+L) goes to the address while the browser is up.
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        field.current?.focus()
        field.current?.select()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [active])

  const reload = () => {
    if (loading) view.current?.stop()
    else if (failed) go(failed.url)
    else if (real) view.current?.reload()
    else if (frame.current) frame.current.src = url
  }

  return (
    <>
      <header className="yl-pane__head yl-browser__head">
        <Tool label="Back" disabled={!nav.back} onClick={() => view.current?.goBack()}>
          <ArrowIcon />
        </Tool>
        <Tool label="Forward" disabled={!nav.forward} onClick={() => view.current?.goForward()}>
          <ArrowIcon forward />
        </Tool>
        <Tool label={loading ? 'Stop' : 'Reload'} disabled={!first} onClick={reload}>
          {loading ? <StopIcon /> : <RefreshIcon />}
        </Tool>
        <form className="yl-address" data-editing={editing || undefined} onSubmit={submit}>
          {line && <span ref={progress} className="yl-progress" key={runs} />}
          <BrowserIcon size={14} />
          <input
            ref={field}
            className="yl-address__field"
            value={address}
            placeholder="Search or enter address"
            spellCheck={false}
            autoCapitalize="off"
            aria-label="Address"
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              setEditing(true)
              if (url) setAddress(url)
              requestAnimationFrame(() => e.target.select())
            }}
            onBlur={() => {
              setEditing(false)
              setAddress(url ? shown(url) : address)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setAddress(url ? shown(url) : '')
                e.currentTarget.blur()
              }
            }}
          />
        </form>
        <span className="yl-browser__close" data-shown={!!first || undefined} inert={!first}>
          <Tool label="Close page" onClick={closePage}>
            <CloseIcon />
          </Tool>
        </span>
      </header>
      <div className="yl-pane__body yl-browser" data-driven={driven || undefined}>
        {first &&
          (real ? (
            <webview
              ref={(el) => {
                view.current = el as Webview | null
              }}
              className="yl-browser__view"
              src={first}
              partition="persist:yolren-browser"
            />
          ) : (
            <iframe
              ref={frame}
              className="yl-browser__view"
              src={first}
              title="Browser"
              onLoad={() => setLoading(false)}
            />
          ))}
        {failed && (
          <div className="yl-browser__over">
            <Empty
              title="Can't reach this page"
              detail={`${shown(failed.url)} · ${failed.reason.replace(/^ERR_/, '').replace(/_/g, ' ').toLowerCase()}`}
              action={{ label: 'Try again', icon: <RefreshIcon />, onClick: () => go(failed.url) }}
            />
          </div>
        )}
        {!first && <StartPage ports={ports} onOpen={go} />}
        <div className="yl-browser__agent" aria-live="polite" inert>
          <RunningIcon kind="chase" />
          Your agent is using this page
        </div>
      </div>
    </>
  )
}

/** A server's own icon (its favicon) when it serves one, else a quiet globe. */
function ServerIcon({ port }: { port: number }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <BrowserIcon size={14} />
  return (
    <img
      className="yl-start__favicon"
      src={`http://localhost:${port}/favicon.ico`}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}

function StartPage({
  ports,
  onOpen,
}: {
  ports: { port: number; command: string }[] | null
  onOpen: (url: string) => void
}) {
  return (
    <div className="yl-start">
      <div className="yl-start__intro">
        <p className="yl-empty__title">Open a page</p>
        <p className="yl-empty__detail">Type an address above, or open a server on this machine.</p>
      </div>
      <h3 className="yl-start__heading">Running here</h3>
      {ports === null ? null : ports.length === 0 ? (
        <p className="yl-start__none">No dev servers running.</p>
      ) : (
        <div className="yl-start__list">
          {ports.map(({ port, command }) => (
            <button
              key={port}
              className="yl-row yl-start__row"
              onClick={() => onOpen(`http://localhost:${port}`)}
            >
              <span className="yl-row__icon">
                <ServerIcon port={port} />
              </span>
              <span className="yl-start__port">localhost:{port}</span>
              <span className="yl-start__command">{command}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
