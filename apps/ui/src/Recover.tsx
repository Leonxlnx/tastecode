/**
 * The window's last line of defence. A render error anywhere would otherwise leave it blank
 * (React takes the whole tree down), and with no native title bar on Windows and Linux there
 * would be nothing to click. This catches it, logs it (the console, and the desktop app's
 * diagnostics log when there is one) and shows one line and a Reload button, in the frame
 * the window has with the sidebar shut and with the window's own buttons, so it can still be
 * moved, reloaded and closed. Built only from what the interface already draws: the frame
 * (new-design.css, desktop.css), the empty state and its button (panel.css).
 */
import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { WindowControls } from './WindowControls'
import './styles/new-design.css'
import './styles/panel.css'

/** The desktop shell's error report (its preload's `harness` bridge), when there is one. */
type Shell = { harness?: { reportRendererError?: (message: string) => void } }

/** Logs a render error: to the console, and to the desktop app's diagnostics log. */
export function reportCrash(error: unknown, componentStack?: string | null) {
  console.error('The window hit a render error:', error, componentStack ?? '')
  const message = error instanceof Error ? error.stack || error.message : String(error)
  ;(window as Shell).harness?.reportRendererError?.(
    `${message}\n${componentStack ?? ''}`.slice(0, 4_000),
  )
}

export class Recover extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    reportCrash(error, info.componentStack)
  }

  override render() {
    return this.state.failed ? <RecoverView /> : this.props.children
  }
}

/** One part of the window, a tool of the right panel: an error in it stays in it, and the chat,
    the sidebar and the chat box go on. Try again draws it anew. */
export class RecoverPart extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    reportCrash(error, info.componentStack)
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="yl-empty" role="alert">
        <p className="yl-empty__title">Something went wrong here</p>
        <p className="yl-empty__detail">Everything else goes on.</p>
        <button className="yl-button yl-hov" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
      </div>
    )
  }
}

/** One line and Reload, on the dashboard card with the sidebar shut. */
export function RecoverView() {
  return (
    <div className="nd" data-rail="closed" style={{ '--nd-rail-now': '0px' } as CSSProperties}>
      <div className="nd-rail" aria-hidden />
      <main className="nd-main">
        <div className="yl-empty" role="alert">
          <p className="yl-empty__title">Something went wrong</p>
          <p className="yl-empty__detail">
            The window ran into an error. Reload to carry on; your chats are kept.
          </p>
          <button className="yl-button yl-hov" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </main>
      <WindowControls />
    </div>
  )
}
