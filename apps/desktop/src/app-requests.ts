import type { Session } from 'electron'

/**
 * Whether a file address the app's own page asks for is on another computer
 * (`file://host/share/a.png`). The page is a file itself, so its Content-Security-Policy
 * ('self') lets every file address through, and only looking such a file up makes the system
 * contact that host (on Windows with the user's sign-in for it). `own`: the page's own
 * address; an app started from a network share keeps loading from that share.
 */
export function onAnotherComputer(url: string, own: string): boolean {
  const asked = fileUrl(url)
  if (!asked) return false
  // `file:////host/share/a.png` names its host in the path.
  if (!asked.host) return asked.pathname.startsWith('//')
  return asked.host !== fileUrl(own)?.host
}

function fileUrl(value: string): URL | undefined {
  try {
    const url = new URL(value)
    return url.protocol === 'file:' ? url : undefined
  } catch {
    return undefined
  }
}

/**
 * Keeps the app's own windows from asking another computer for a file, whatever in the page
 * asked for it: what an agent writes is drawn there, and nothing it writes may contact a host
 * by itself.
 */
export function keepFilesOnThisComputer(session: Pick<Session, 'webRequest'>, own: string): void {
  session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (details, callback) => {
    callback({ cancel: onAnotherComputer(details.url, own) })
  })
}
