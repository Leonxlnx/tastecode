/**
 * Why this window's server isn't there, as the desktop reports it (a port another program holds,
 * or the server's own last error line when it can't start or keeps stopping), and Retry. Null in a
 * browser, and while the server starts or runs.
 */
import { useSyncExternalStore } from 'react'
import {
  retryOwnServer,
  watchOwnServerFailure,
  type ServerStartFailure,
} from '../../engine/lib/server-bridge'
import { PRODUCT_NAME as PRODUCT } from '../../product'

let failure: ServerStartFailure | null = null
const followers = new Set<() => void>()
let watching = false

function follow(follower: () => void): () => void {
  followers.add(follower)
  if (!watching) {
    watching = true
    watchOwnServerFailure((next) => {
      failure = next
      for (const one of followers) one()
    })
  }
  return () => followers.delete(follower)
}

export const useServerStartFailure = () => useSyncExternalStore(follow, () => failure)

/** The one sentence the window shows for it. */
export function startFailureText(failed: ServerStartFailure): string {
  if (failed.kind === 'port-taken')
    return `Port ${failed.port} is in use by another program, so ${PRODUCT} can’t start its server. Close that program, then press Retry.`
  return failed.kind === 'stopping'
    ? `${PRODUCT}’s server keeps stopping: ${failed.reason}`
    : `${PRODUCT}’s server couldn’t start: ${failed.reason}`
}

/** Why the window came up without the chat that was open (PageTabs.tsx, loadPages). */
export const CHAT_LEFT_OUT = `${PRODUCT} stopped twice, so your last chat was not opened again. It’s still in the list.`

/** Retry: the desktop starts the server again; the line goes until it fails again. */
export function retryServer(): void {
  void retryOwnServer()
}
