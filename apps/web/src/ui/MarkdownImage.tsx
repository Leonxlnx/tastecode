import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from 'react'
import { revealPath } from '../bridge.js'
import { localImagePath } from './chat-image-source.js'
import { LazyMediaViewer, preloadMediaViewer } from './LazyMediaViewer.js'

export type MarkdownImageSource = (source: string) => Promise<string>
export type MarkdownImages = {
  normalize: (source: string) => string
  resolve: MarkdownImageSource
}
export const MarkdownImageContext = createContext<MarkdownImages | undefined>(undefined)
/** Loads the pictures a chat's replies show, screenshots on this computer included. */
export const ChatImageContext = createContext<MarkdownImageSource | undefined>(undefined)

type ImageProps = ComponentPropsWithoutRef<'img'> & { node?: unknown }

export function MarkdownImage(props: ImageProps) {
  const resolve = useContext(MarkdownImageContext)?.resolve
  if (typeof props.src !== 'string' || !props.src || !resolve) return null
  return <ResolvedImage key={props.src} {...props} src={props.src} resolve={resolve} />
}

export function ChatImage(props: ImageProps) {
  const resolve = useContext(ChatImageContext)
  if (typeof props.src !== 'string' || !props.src || !resolve) return null
  const file = localImagePath(props.src)
  return (
    <ResolvedImage
      key={props.src}
      {...props}
      src={props.src}
      resolve={resolve}
      reveal={file ? () => void revealPath(file) : undefined}
    />
  )
}

/** What the viewer calls a picture: its alt text, else its file name. */
function imageName(alt: string | undefined, src: string): string {
  if (alt?.trim()) return alt.trim()
  if (src.startsWith('data:')) return 'Image'
  const file = src.split(/[?#]/)[0]!.split(/[\\/]/).filter(Boolean).at(-1)
  if (!file) return 'Image'
  try {
    return decodeURIComponent(file)
  } catch {
    return file
  }
}

function ResolvedImage({
  src,
  alt,
  width,
  height,
  title,
  resolve,
  reveal,
}: ImageProps & {
  src: string
  resolve: MarkdownImageSource
  /** Shows the picture's file in its folder, for one on this computer. */
  reveal?: (() => void) | undefined
}) {
  const [source, setSource] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const preview = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  // A linked picture (a badge) follows its link; a button inside a link
  // would be invalid and would take the click.
  const [linked, setLinked] = useState(false)
  useLayoutEffect(() => setLinked(!!preview.current?.closest('a')), [])

  useEffect(() => {
    const element = preview.current
    if (!element) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setVisible(true)
        observer.disconnect()
      },
      { root: element.closest('.pr-detail-body'), rootMargin: '400px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible) return
    let active = true
    setSource(undefined)
    setFailed(false)
    void resolve(src).then(
      (value) => {
        if (active) setSource(value)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [src, resolve, attempt, visible])

  const image = (loaded: string) => (
    <img
      className="md-resolved-image"
      src={loaded}
      alt={alt ?? ''}
      title={title}
      width={width}
      height={height}
      referrerPolicy="no-referrer"
      decoding="async"
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
    />
  )

  return (
    <span className="md-image-preview" ref={preview}>
      {failed ? (
        <span className="md-image-fallback">
          <span>{alt ? `${alt}: ` : ''}Image unavailable</span>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Retry image
          </button>
        </span>
      ) : !source ? (
        // The frame the picture will fill, not a caption: an inline note made
        // the paragraph jump twice, once for the text and once for the image.
        <span className="skeleton skeleton-group md-image-skeleton" role="status" aria-busy="true">
          <span className="visually-hidden">Loading image…</span>
        </span>
      ) : linked ? (
        image(source)
      ) : (
        <button
          type="button"
          className="md-image-open"
          aria-label={`Open preview of ${imageName(alt, src)}`}
          onPointerEnter={preloadMediaViewer}
          onFocus={preloadMediaViewer}
          onClick={() => setViewerOpen(true)}
        >
          {image(source)}
        </button>
      )}
      {viewerOpen && source ? (
        <LazyMediaViewer
          src={source}
          name={imageName(alt, src)}
          mediaType="image"
          onReveal={reveal}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
    </span>
  )
}
