/**
 * Pictures in a chat, large. A picture attached to a message of yours is a chip in its
 * bubble (Image 1, with a small preview); pressing it opens the picture over the window
 * (PictureViewer.tsx).
 *
 * The picture comes from TasteCode's server (`chat.image`, which reads it from the chat's
 * own messages: `attachments.read`), so a message from before this window opened has its
 * preview too, read once its chip comes into view. Where there's no server (a plain
 * browser) only the small preview made as it was sent is there to show. A few pictures are
 * kept, so opening one again is at once; one that is pointed at is read and decoded ahead.
 *
 * Styles: styles/features/code.css (the chip).
 */
import { useEffect, useRef, useState } from 'react'
import { host, request } from '../host'
import { useImageMenu } from '../ImageMenu'
import { opensOnPress, PictureViewer, readyPicture, useOpened } from '../PictureViewer'
import { whenSeen } from './highlight'
import '../styles/features/code.css'

/** A picture in a message, as the chat holds it. */
export type Picture = { image: string; thumb?: string; path?: string }

/** How many pictures are kept. */
const KEEP = 24

/** Pictures read from the server, by chat, path, and (for messages) message id. */
const pictures = new Map<string, Promise<string | null>>()
/** The same once they came: drawn again at once (a turn of a long chat that comes back into
    the page, window.ts) instead of its name until the server answers. */
const came = new Map<string, string>()

const pictureKey = (chat: string, path: string, scope?: string) =>
  scope ? `${chat}\n${path}\0${scope}` : `${chat}\n${path}`

/** The message enclosing an element (`data-item`), so a later message showing a retaken
    screenshot at the same path reads the new file instead of reusing an earlier message's. */
export const pictureScope = (el: Element | null): string | undefined =>
  el?.closest('[data-item]')?.getAttribute('data-item') ?? undefined

/** A picture already read, or undefined. */
export const pictureNow = (chat: string, path: string, scope?: string) =>
  came.get(pictureKey(chat, path, scope))

/** A picture one of a chat's messages attached, in full, as a data URL; null if it can't be
    read (gone from the disk, or no server). */
export function pictureOf(chat: string, path: string, scope?: string): Promise<string | null> {
  const key = pictureKey(chat, path, scope)
  const kept = pictures.get(key)
  if (kept) return kept
  const asked = request((id) => ({ type: 'chat.image', id, chat, path }), 'chat.image').then(
    (answer) => answer.url ?? null,
  )
  pictures.set(key, asked)
  void asked.then((url) => {
    if (!url) pictures.delete(key)
    else if (pictures.get(key) === asked) came.set(key, url)
  })
  for (const old of pictures.keys()) {
    if (pictures.size <= KEEP) break
    pictures.delete(old)
    came.delete(old)
  }
  return asked
}

/** A picture saved under a number rather than a name says nothing over the picture. */
const NUMBERED = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}|^[0-9a-f]{20,}/i

/**
 * The picture over the window. `file`: its file's name, which Download saves it as; `name`:
 * what it's called, if not that. `src`: what's there to show now (a preview, or the picture
 * itself); `chat` and `path`: where to read it in full, if that's still to come.
 */
export function Lightbox({
  file,
  name = file,
  src,
  chat,
  path,
  scope,
  onClose,
}: {
  file: string
  name?: string
  src: string | null
  chat?: string
  path?: string
  scope?: string
  onClose: () => void
}) {
  const reads = Boolean(chat && path)
  // One read already (its chip was pointed at) is there from the first frame.
  const [full, setFull] = useState(() => (reads ? (pictureNow(chat!, path!, scope) ?? null) : src))
  const [waiting, setWaiting] = useState(reads && !full)

  useEffect(() => {
    if (!waiting || !chat || !path) return
    let alive = true
    void pictureOf(chat, path, scope)
      .catch(() => null)
      .then(async (url) => {
        // Decoded first: it takes the preview's place in one frame.
        if (url) await readyPicture(url)
        if (!alive) return
        setFull(url)
        setWaiting(false)
      })
    return () => {
      alive = false
    }
  }, [waiting, chat, path, scope])

  return (
    <PictureViewer
      src={full ?? src}
      name={name}
      file={file}
      waiting={waiting}
      preview={reads && !full}
      onClose={onClose}
    />
  )
}

/**
 * A picture attached to a message of yours: his chip, pressed to open the picture. `chat`:
 * the chat it's in, for reading the picture from the server. With nothing to show (no
 * preview and no server to ask) it stays the plain chip it was.
 */
export function PictureChip({
  chat,
  picture,
  n,
}: {
  chat: string | undefined
  picture: Picture
  n: number
}) {
  const chip = useRef<HTMLButtonElement>(null)
  const imageMenu = useImageMenu()
  const [loaded, setLoaded] = useState<{
    chat: string | undefined
    path: string | undefined
    url: string | null
  }>({ chat, path: picture.path, url: null })
  const full = loaded.chat === chat && loaded.path === picture.path ? loaded.url : null
  const opened = useOpened()
  const [scope, setScope] = useState<string | undefined>(undefined)
  const readable = Boolean(chat && picture.path && host.engine)

  // A message from before this window opened has no preview: its picture is read once its
  // chip comes into view.
  useEffect(() => {
    const el = chip.current
    if (!el || !readable || picture.thumb || !chat || !picture.path) return
    let alive = true
    const { path } = picture
    const item = pictureScope(el)
    const stop = whenSeen(el, () => {
      void pictureOf(chat, path, item).then((url) => {
        if (alive) setLoaded({ chat, path, url })
      })
    })
    return () => {
      alive = false
      stop()
    }
  }, [chat, picture, readable])

  const preview = picture.thumb ?? full

  /** Pointed at: read and decoded now, so that it is there once pressed. */
  const ahead = () => {
    if (full || !readable || !chat || !picture.path) {
      if (preview) void readyPicture(full ?? preview)
      return
    }
    void pictureOf(chat, picture.path, pictureScope(chip.current)).then(
      (url) => (url ? readyPicture(url) : undefined),
      () => undefined,
    )
  }

  if (!preview && !readable)
    return (
      <span className="yl-msg__chip" title={picture.image}>
        Image {n}
      </span>
    )
  return (
    <>
      <button
        ref={chip}
        className="yl-msg__chip f-code-chip"
        title={picture.image}
        aria-haspopup="dialog"
        {...imageMenu.menuOn(async () => {
          if (!readable || full || !chat || !picture.path) return preview
          return (await pictureOf(chat, picture.path, pictureScope(chip.current))) ?? preview
        })}
        onPointerEnter={ahead}
        onFocus={ahead}
        {...opensOnPress(() => {
          setScope(pictureScope(chip.current))
          opened.open()
        })}
      >
        {preview && <img src={preview} alt="" draggable={false} />}
        Image {n}
      </button>
      {imageMenu.menu}
      {opened.at > 0 && (
        <Lightbox
          key={opened.at}
          file={picture.image}
          name={NUMBERED.test(picture.image) ? `Image ${n}` : picture.image}
          src={full ?? picture.thumb ?? null}
          {...(readable && !full && chat && picture.path
            ? { chat, path: picture.path, ...(scope ? { scope } : {}) }
            : {})}
          onClose={opened.close}
        />
      )}
    </>
  )
}
