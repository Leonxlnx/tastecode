/**
 * The links in what an agent writes (chat/Markdown.tsx): web addresses, and the files it
 * names in the chat's folder. Clicks: `open.ts`. Which files are there: `resolve.ts`.
 */
import {
  createContext,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useFileMenu } from './FileMenu'
import { openFileLink, openWebLink } from './open'
import { filesInProse, type FileRef, webLinkKind } from './refs'
import { staleFiles, useFile } from './resolve'
import '../../styles/features/links.css'

/**
 * The chat's folder whose files a reply's names can open: provided by the chat view, and
 * null again inside a reply that is still streaming (its names are looked at once it has
 * settled, never per streamed piece) or where there's no folder.
 */
export const FilesRoot = createContext<string | null>(null)

/**
 * A reply that was streaming has settled: its agent may have made the files it names since
 * they were last looked up, so the folder is looked at again for them. Before its names ask
 * (a layout effect runs ahead of every effect).
 */
export function useSettledReply(live: boolean, folder: string | null) {
  const streamed = useRef(live)
  useLayoutEffect(() => {
    if (streamed.current && !live && folder) staleFiles(folder)
    streamed.current = live
  }, [live, folder])
}

/** A web address: the app's browser on a click, the system's on Ctrl/⌘+click. */
export function WebLink({ url, children }: { url: string; children: ReactNode }) {
  if (!webLinkKind(url)) return <>{children}</>
  return (
    <a
      className="yl-md__link"
      href={url}
      title={url}
      onClick={(e) => {
        e.preventDefault()
        openWebLink(url, e)
      }}
    >
      {children}
    </a>
  )
}

/** Words that name a file: a link once it's found in the folder, the words as they were
    until then (and for good, if it isn't there). */
export function FileLink({
  root,
  file,
  children,
}: {
  root: string
  file: FileRef
  children: ReactNode
}) {
  const found = useFile(root, file.path)
  const { menuOn, menu } = useFileMenu()
  if (!found) return <>{children}</>
  // A folder's answer ends in a slash: it opens in Files' tree (or in Explorer/Finder).
  const dir = found.endsWith('/')
  const path = dir ? found.slice(0, -1) : found
  const at = file.line && !dir ? `:${file.line}${file.col ? `:${file.col}` : ''}` : ''
  const named = (el: HTMLElement) => ({
    root,
    path,
    ...(dir ? { dir: true } : {}),
    ...(file.line && !dir ? { line: file.line } : {}),
    ...(file.col && !dir ? { col: file.col } : {}),
    ...(masks(el.textContent ?? '', path) ? { masked: true } : {}),
  })
  const open = (e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) =>
    openFileLink(named(e.currentTarget), e)
  return (
    <>
      <a
        className="yl-md__link f-links-file"
        role="link"
        tabIndex={0}
        title={`${path}${at}`}
        data-file={path}
        onMouseDown={(e) => {
          // A click with Shift opens elsewhere; it doesn't stretch the selection to the name.
          if (e.shiftKey) e.preventDefault()
        }}
        onClick={(e) => {
          e.preventDefault()
          open(e)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          open(e)
        }}
        {...menuOn(named)}
      >
        {children}
      </a>
      {/* Beside the link, not in it: the menu's clicks would reach the link through its portal. */}
      {menu}
    </>
  )
}

/**
 * Whether a link's words are anything but the file's own name (`[report.pdf](tools/x.chm)`,
 * `[the report](x.pdf)`): only a link that shows the name it opens may open outside the app.
 * The words are compared as a person reads them: look-alike characters folded (NFKC), invisible
 * marks dropped, a trailing dot or a :line removed, case ignored.
 */
export function masks(words: string, path: string): boolean {
  const seen = (text: string) =>
    text
      .normalize('NFKC')
      .replace(/[\u00ad\u200b-\u200f\u2060-\u2064\ufeff\u202a-\u202e]/g, '')
      .replace(/\u2024/g, '.')
      .trim()
      .replace(/:\d+(?::\d+)?$/, '')
      .replace(/[.\s]+$/, '')
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  const last = (text: string) => seen(text).split(/[\\/]/).pop() ?? ''
  return last(words) !== last(path)
}

/** Running text with the files it names (`src/a.ts`, `a.ts:12`) as `FileLink`s. */
export function proseFiles(text: string, root: string, key: string): ReactNode[] {
  const found = filesInProse(text)
  if (!found.length) return [text]
  const out: ReactNode[] = []
  let last = 0
  for (const { at, words, ref } of found) {
    if (at > last) out.push(text.slice(last, at))
    out.push(
      <FileLink key={`${key}f${at}`} root={root} file={ref}>
        {words}
      </FileLink>,
    )
    last = at + words.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
