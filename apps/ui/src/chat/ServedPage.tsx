import { openWebLink } from '../features/links/open'

/** The page a command serves, at the end of its row: a click opens it in the Browser beside
    the chat, Ctrl or ⌘ in the system's. */
export function ServedPage({ url }: { url: string }) {
  const { host } = new URL(url)
  return (
    <button
      type="button"
      className="yl-tl__page yl-hov"
      title={`Open ${host} in Browser`}
      onClick={(e) => openWebLink(url, e)}
    >
      {host}
    </button>
  )
}
