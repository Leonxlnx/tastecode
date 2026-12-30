/**
 * The browser you already use, for your agents: the ways into it (Settings › Browser › Your own
 * browser), which are connected and how each one stands. Answered by the engine from the server
 * (`ownBrowser.*` there), which starts and gives them to the chats.
 */
import type { OwnBrowserWay } from '@harness/contracts'

/** Told whole on every change (`ownBrowser.state`). */
export type OwnBrowserState = {
  /** None before the server has said, and where there is no browser of yours to connect. */
  ways: OwnBrowserWay[]
  /** Why the last one pressed was not connected or disconnected. Cleared by the next one. */
  failed?: { id: string; error: string }
}

/** Window → engine. */
export type OwnBrowserClientMessage =
  /** Hear about them: answered with `ownBrowser.state`, and again on every change. Asked again,
      the server looks again: an extension may have been added since. */
  | { type: 'ownBrowser.watch' }
  /** Connects or disconnects one; one that is connected is tried again. */
  | { type: 'ownBrowser.set'; id: string; on: boolean }

/** Engine → window. */
export type OwnBrowserHostMessage = { type: 'ownBrowser.state'; ownBrowser: OwnBrowserState }
