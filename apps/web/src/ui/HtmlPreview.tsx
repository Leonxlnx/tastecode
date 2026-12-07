import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { createPortal } from 'react-dom'
import {
  IconArrowsMaximize as Expand,
  IconExternalLink as ExternalLink,
  IconMinus as Minus,
  IconPlus as Plus,
  IconRefresh as Reload,
  IconX as X,
} from '@tabler/icons-react'
import type { HtmlPreviewCall } from '@harness/contracts'
import { HtmlPreviewContext } from './html-preview-source.js'
import '../styles/html-preview.css'

/**
 * Same capabilities as the server's sandbox header; the frame never gets
 * allow-same-origin, so the page cannot reach the app or the server's API.
 */
const SANDBOX =
  'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads'

const MIN_ZOOM = 0.25
const MAX_ZOOM = 2
const ZOOM_STEP = 0.25

function fileName(file: string): string {
  return file.split(/[\\/]/).at(-1) || file
}

function usePreviewUrl(path: string) {
  const resolve = useContext(HtmlPreviewContext)
  const [state, setState] = useState<{ url?: string; error?: string }>({})
  useEffect(() => {
    if (!resolve) {
      setState({ error: 'Previews open in a chat.' })
      return
    }
    let cancelled = false
    setState({})
    resolve(path)
      .then((url) => {
        if (!cancelled) setState({ url })
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ error: error instanceof Error ? error.message : 'The page could not load.' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [path, resolve])
  return state
}

/**
 * A page an agent showed with `show_html`: the page at its designed viewport,
 * scaled down to the transcript's width and still clickable, with a way to
 * open it full size.
 */
export default function HtmlPreviewCard({
  call,
  status,
  failure,
}: {
  call: HtmlPreviewCall
  status: 'started' | 'completed' | 'failed' | 'interrupted'
  /** What the tool said when it refused, shown instead of the page. */
  failure: string | undefined
}) {
  const { url, error } = usePreviewUrl(call.path)
  const [expanded, setExpanded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0)
  const name = call.title ?? fileName(call.path)

  useLayoutEffect(() => {
    const element = stage.current
    if (!element) return
    const fit = () => setScale(element.clientWidth / call.width)
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [call.width])

  useEffect(() => setLoaded(false), [url, revision])

  const settled = status !== 'started'
  const problem = status === 'failed' ? (failure ?? 'The page could not be shown.') : error
  const stageStyle = { aspectRatio: `${call.width} / ${call.height}` } satisfies CSSProperties

  return (
    <figure className="html-preview" aria-label={`Preview of ${name}`}>
      <div
        ref={stage}
        className="html-preview__stage"
        style={stageStyle}
        data-state={problem ? 'error' : loaded ? 'ready' : 'loading'}
      >
        {problem ? (
          <div className="html-preview__message" role="status">
            <span>{problem}</span>
            <span className="html-preview__path" title={call.path}>
              {call.path}
            </span>
          </div>
        ) : settled && url ? (
          <iframe
            key={revision}
            className="html-preview__frame"
            src={url}
            title={name}
            sandbox={SANDBOX}
            referrerPolicy="no-referrer"
            onLoad={() => setLoaded(true)}
            style={{
              width: call.width,
              height: call.height,
              transform: `scale(${scale})`,
            }}
          />
        ) : null}
        {!problem && !loaded ? (
          <div className="html-preview__message html-preview__message--loading" role="status">
            {settled ? 'Loading preview' : 'Preparing preview'}
          </div>
        ) : null}
        {url && !problem ? (
          <div className="html-preview__tools" role="toolbar" aria-label={`${name} actions`}>
            <button
              type="button"
              className="html-preview__tool"
              onClick={() => setRevision((value) => value + 1)}
              aria-label="Reload preview"
              title="Reload"
            >
              <Reload size={15} aria-hidden />
            </button>
            <a
              className="html-preview__tool"
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label="Open in browser"
              title="Open in browser"
            >
              <ExternalLink size={15} aria-hidden />
            </a>
            <button
              type="button"
              className="html-preview__tool"
              onClick={() => setExpanded(true)}
              aria-label="Open full size"
              title="Open full size"
            >
              <Expand size={15} aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
      <figcaption className="html-preview__caption">
        <span className="html-preview__title">{name}</span>
        {call.title ? (
          <span className="html-preview__file" title={call.path}>
            {fileName(call.path)}
          </span>
        ) : null}
      </figcaption>
      {expanded && url ? (
        <HtmlPreviewDialog
          url={url}
          name={name}
          revision={revision}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </figure>
  )
}

function HtmlPreviewDialog({
  url,
  name,
  revision,
  onClose,
}: {
  url: string
  name: string
  revision: number
  onClose: () => void
}) {
  const [zoom, setZoom] = useState(1)
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    close.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = Array.from(
        dialog.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), iframe') ??
          [],
      )
      const first = focusable[0]
      const last = focusable.at(-1)
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previouslyFocused?.focus()
    }
  }, [])

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const changeZoom = useCallback((step: number) => {
    setZoom((current) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current + step)))
  }, [])

  return createPortal(
    <div
      ref={dialog}
      className="html-preview-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${name}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <button
        ref={close}
        type="button"
        className="html-preview-dialog__close"
        onClick={() => onCloseRef.current()}
        aria-label="Close preview"
        title="Close (Esc)"
      >
        <X size={17} aria-hidden />
      </button>
      <div ref={viewport} className="html-preview-dialog__viewport">
        {size ? (
          // The page lays out at the viewport divided by the zoom, then scales
          // back up: zooming out shows more of a responsive page, like a browser.
          <iframe
            key={revision}
            className="html-preview-dialog__frame"
            src={url}
            title={name}
            sandbox={SANDBOX}
            referrerPolicy="no-referrer"
            style={{
              width: size.width / zoom,
              height: size.height / zoom,
              transform: `scale(${zoom})`,
            }}
          />
        ) : null}
      </div>
      <div className="html-preview-dialog__bar" role="toolbar" aria-label="Preview controls">
        <span className="html-preview-dialog__name">{name}</span>
        <button
          type="button"
          onClick={() => changeZoom(-ZOOM_STEP)}
          disabled={zoom <= MIN_ZOOM}
          aria-label="Zoom out"
        >
          <Minus size={15} aria-hidden />
        </button>
        <button
          type="button"
          className="html-preview-dialog__zoom"
          onClick={() => setZoom(1)}
          aria-label={`Zoom ${Math.round(zoom * 100)}%, reset to 100%`}
          title="Reset zoom"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => changeZoom(ZOOM_STEP)}
          disabled={zoom >= MAX_ZOOM}
          aria-label="Zoom in"
        >
          <Plus size={15} aria-hidden />
        </button>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label="Open in browser"
          title="Open in browser"
        >
          <ExternalLink size={15} aria-hidden />
        </a>
      </div>
    </div>,
    document.body,
  )
}
