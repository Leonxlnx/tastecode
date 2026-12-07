import { createContext } from 'react'
import type { Transport } from '../transport.js'

/** Resolves a page a chat showed to the URL its frame loads; absent outside a chat. */
export type HtmlPreviewSource = (path: string) => Promise<string>
export const HtmlPreviewContext = createContext<HtmlPreviewSource | undefined>(undefined)

/** The server serves only pages the chat's own show_html calls named. */
export function htmlPreviewSource(transport: Transport, threadId: string): HtmlPreviewSource {
  const urls = new Map<string, Promise<string>>()
  return (path) => {
    let url = urls.get(path)
    if (!url) {
      url = transport.request('htmlPreview.open', { threadId, path }).then((result) => result.url)
      // A refusal may change once the agent writes the file; ask again next time.
      url.catch(() => urls.delete(path))
      urls.set(path, url)
    }
    return url
  }
}
