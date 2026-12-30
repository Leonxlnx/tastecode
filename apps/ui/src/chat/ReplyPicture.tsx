/**
 * A picture an agent shows in its reply: a Markdown image on a line of its own
 * (`![The header](C:\shots\header.png)`), as agents show the screenshots they take. A picture
 * on this computer comes through TasteCode's server (`chat.image`, which hands out only a
 * picture the chat's replies show), read once it comes into view; drawn in the reply at up to
 * 320px high and pressed to open large (Lightbox.tsx). A picture on the web isn't fetched
 * (the page's CSP lets in none): its line stays the words it was.
 *
 * Which chat a reply is in comes from `PictureChat`, which the chat view provides.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { host } from '../host'
import { useImageMenu } from '../ImageMenu'
import { opensOnPress, readyPicture, useOpened } from '../PictureViewer'
import { Glide } from './glide'
import { whenSeen } from './highlight'
import { Lightbox, pictureNow, pictureOf, pictureScope } from './Lightbox'
import '../styles/features/code.css'

/** The chat what's drawn is in, for reading its pictures. */
export const PictureChat = createContext<string | undefined>(undefined)
/** Optional message id context; falls back to the enclosing `[data-item]` element. */
export const PictureItem = createContext<string | undefined>(undefined)

// Inside <…> the closing angle bracket ends the path, so spaces and parentheses are literal.
const IMAGE_LINE = /^!\[([^\]\n]*)\]\(\s*(?:<([^<>\n]+)>|([^\s)<>]+))(?:\s+"[^"]*")?\s*\)$/

/** Another computer's file: two slashes of either kind in front (Windows reads
    `/\host/share/a.png` as `\\host\share\a.png`), or macOS's `/net/host`. Only looking it up
    contacts that host, so it is never asked for. */
const OTHER_COMPUTER = /^(?:[\\/]{2}|[\\/]net[\\/])/i

/** Also where the system ends up on the way there: `/usr/../net/host` is `/net/host`. */
function onOtherComputer(file: string): boolean {
  if (OTHER_COMPUTER.test(file)) return true
  const parts: string[] = []
  for (const part of file.split(/[\\/]+/)) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return /^[\\/]/.test(file) && OTHER_COMPUTER.test(`/${parts.join('/')}`)
}

/** A Markdown image source as a path on the computer the chat runs on: `/tmp/a.png`,
    `C:\Shots\a.png`, a `file:` URL; nothing for a web or network address. */
export function localPath(source: string): string | undefined {
  if (/^file:/i.test(source)) {
    try {
      const url = new URL(source)
      if (url.host && url.host !== 'localhost') return undefined
      const file = decodeURIComponent(url.pathname)
      if (onOtherComputer(file)) return undefined
      return /^\/[a-z]:\//i.test(file) ? file.slice(1) : file
    } catch {
      return undefined
    }
  }
  let decoded = source
  try {
    decoded = decodeURIComponent(source)
  } catch {
    // A stray % in a real file name: the path as written.
  }
  if (onOtherComputer(decoded)) return undefined
  return decoded.startsWith('/') || /^[a-z]:[\\/]/i.test(decoded) ? decoded : undefined
}

/** The pictures a paragraph is made of, one per line, if that's all it is and they're on
    this computer; otherwise nothing, and the paragraph is drawn as words. */
export function picturesOf(text: string): { alt: string; path: string }[] | null {
  if (!text.trimStart().startsWith('![')) return null
  const lines = text.split('\n').map((line) => line.trim())
  const found: { alt: string; path: string }[] = []
  for (const line of lines) {
    const match = IMAGE_LINE.exec(line)
    if (!match) return null
    const path = localPath(match[2] ?? match[3]!)
    if (!path) return null
    found.push({ alt: match[1]!, path })
  }
  return found.length ? found : null
}

/** A refused read is asked again this often, waiting twice as long each time (1 s to 16 s): a
    reply that is still streaming already shows its picture, but the server hands it out only
    once the reply is complete, and the finished reply keeps this same picture. */
const RETRIES = 5
const RETRY_MS = 1000

/** How large the pictures drawn so far are: one drawn again has its place before it is decoded,
    and the text under it stays where it is. */
const sizes = new Map<string, readonly [width: number, height: number]>()
const sizeKey = (chat: string, path: string, url: string) => [chat, path, url.length].join('\n')
/** The most a picture takes of the reply's height (code.css, `.f-code-shot img`). */
const TALLEST = 320

/** Waits until a picture can be drawn, and keeps its size. One that can't be read here is left to
    the page's own <img>. */
async function decoded(key: string, url: string) {
  const picture = new Image()
  if (typeof picture.decode !== 'function') return
  picture.src = url
  await picture.decode().catch(() => undefined)
  if (picture.naturalWidth > 0 && picture.naturalHeight > 0)
    sizes.set(key, [picture.naturalWidth, picture.naturalHeight])
}

const fileOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || 'Picture'
const nameOf = (alt: string, path: string) => alt.trim() || fileOf(path)

function ReplyPicture({ chat, alt, path }: { chat: string; alt: string; path: string }) {
  const itemContext = useContext(PictureItem)
  const box = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState<string | null | undefined>(() =>
    itemContext ? pictureNow(chat, path, itemContext) : undefined,
  )
  const opened = useOpened()
  // Its name stood there first: the picture fades in where that was.
  const [came, setCame] = useState(false)
  const imageMenu = useImageMenu()
  useLayoutEffect(() => {
    setUrl(pictureNow(chat, path, itemContext ?? pictureScope(box.current)))
  }, [chat, path, itemContext])
  useEffect(() => {
    const el = box.current
    if (!el) return
    const scope = itemContext ?? pictureScope(el)
    if (pictureNow(chat, path, scope) !== undefined) return
    let alive = true
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      void pictureOf(chat, path, scope).then(async (got) => {
        if (got) await decoded(sizeKey(chat, path, got), got)
        if (!alive) return
        if (got) setCame(true)
        if (got || tries >= RETRIES) return setUrl(got)
        timer = setTimeout(read, RETRY_MS * 2 ** tries)
        tries += 1
      })
    }
    const stop = whenSeen(el, read)
    return () => {
      alive = false
      clearTimeout(timer)
      stop()
    }
  }, [chat, path, itemContext])
  const name = nameOf(alt, path)
  const size = url ? sizes.get(sizeKey(chat, path, url)) : undefined
  return (
    <>
      <button
        ref={box}
        className="f-code-shot"
        aria-label={url === null ? `${name}: couldn’t be opened` : name}
        title={url === null ? path : undefined}
        aria-haspopup="dialog"
        disabled={!url}
        {...(url && imageMenu.menuOn(url))}
        data-state={url === undefined ? 'wait' : url ? undefined : 'failed'}
        data-came={came || undefined}
        onPointerEnter={() => url && void readyPicture(url)}
        onFocus={() => url && void readyPicture(url)}
        {...(url && opensOnPress(opened.open))}
      >
        {url ? (
          <img
            src={url}
            alt={name}
            draggable={false}
            style={
              size && {
                width: Math.min(size[0], (TALLEST * size[0]) / size[1]),
                aspectRatio: `${size[0]} / ${size[1]}`,
              }
            }
          />
        ) : (
          <span className="f-code-shot__name">{name}</span>
        )}
        {/* It looked like one that is still being read, for good. */}
        {url === null && <span className="f-code-shot__gone">Couldn’t be opened</span>}
      </button>
      {imageMenu.menu}
      {opened.at > 0 && url && (
        <Lightbox
          key={opened.at}
          file={fileOf(path)}
          name={name}
          src={url}
          onClose={opened.close}
        />
      )}
    </>
  )
}

/** A paragraph of pictures, drawn as pictures where the chat's server can read them;
    otherwise the paragraph as words (`children`). */
export function ReplyPictures({ text, children }: { text: string; children: ReactNode }) {
  const chat = useContext(PictureChat)
  const pictures = chat && host.engine ? picturesOf(text) : null
  if (!chat || !pictures) return children
  return (
    // From a name's line to a picture's height in steps, not in one jump (glide.tsx).
    <Glide of="code">
      <p className="f-code-shots">
        {pictures.map((one, i) => (
          <ReplyPicture key={i} chat={chat} alt={one.alt} path={one.path} />
        ))}
      </p>
    </Glide>
  )
}
