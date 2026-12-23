import type { PreviewCaptureRequest, PreviewCaptureResult } from '@harness/contracts'

/**
 * The part of the desktop preload's `window.harness` that the server connection uses: whether
 * this window is the desktop app's, the server the desktop started for it, preview capture for
 * the design agent, and startup milestones for the startup benchmark.
 *
 * Read at import, like the rest of the bridge: in a browser every member is absent and each
 * function degrades rather than throws.
 */
export type ServerBridge = {
  isDesktop: true
  capturePreview: (request: PreviewCaptureRequest) => Promise<PreviewCaptureResult>
  cancelPreviewCapture?: (requestId: string) => Promise<void>
  reportStartupMilestone?: (name: RendererStartupMilestone) => void
  ownServerToken?: unknown
  ownServerListening?: () => Promise<void>
  ownServerFailure?: () => Promise<ServerStartFailure | null>
  onOwnServerFailure?: (listener: (failure: ServerStartFailure | null) => void) => () => void
  retryOwnServer?: () => Promise<boolean>
}

/**
 * Why the server the desktop started for this window isn't there: another program holds its
 * port, it stopped before it was ready for a reason it wrote, or it starts and keeps stopping.
 * Mirrors apps/desktop/src/server-supervisor.ts.
 */
export type ServerStartFailure =
  | { kind: 'port-taken'; port: number }
  | { kind: 'failed'; reason: string }
  | { kind: 'stopping'; reason: string }

export type RendererStartupMilestone =
  | 'module-loaded'
  | 'react-commit'
  | 'first-frame'
  | 'projects-requested'
  | 'projects-frame-parsed'
  | 'projects-validated'
  | 'projects-received'
  | 'projects-reconciled'
  | 'projects-ready'
  | 'catalog-ready'
  | 'requests-busy'
  | 'requests-idle'
  | 'notice-open'
  | 'notice-closed'

const bridge = (window as { harness?: ServerBridge }).harness

export const isDesktop = bridge?.isDesktop === true
export const isStartupBenchmark = bridge?.reportStartupMilestone !== undefined
export const canCapturePreview = bridge?.capturePreview !== undefined

/**
 * Set when the desktop started this window's server: the transport accepts no
 * other server on the port. Undefined in a browser or an unpackaged dev run.
 */
const token = bridge?.ownServerToken
export const ownServerToken = typeof token === 'string' && token ? token : undefined

/**
 * Settles once the server the desktop started for this window listens, or a
 * start attempt ended without that. Undefined when there is none to wait for.
 */
export function ownServerListening(): Promise<void> | undefined {
  return ownServerToken ? bridge?.ownServerListening?.() : undefined
}

/** Why this window's server failed to start, now and on every change; null while it didn't. */
export function watchOwnServerFailure(
  listener: (failure: ServerStartFailure | null) => void,
): () => void {
  if (!ownServerToken || !bridge?.onOwnServerFailure) return () => {}
  let changed = false
  const stop = bridge.onOwnServerFailure((failure) => {
    changed = true
    listener(failure)
  })
  void bridge.ownServerFailure?.().then((failure) => {
    if (!changed) listener(failure)
  })
  return stop
}

/** Starts this window's server again (Retry). False when there is none to start. */
export async function retryOwnServer(): Promise<boolean> {
  return ownServerToken ? ((await bridge?.retryOwnServer?.()) ?? false) : false
}

export function reportStartupMilestone(name: RendererStartupMilestone): void {
  bridge?.reportStartupMilestone?.(name)
}

export async function capturePreview(
  request: PreviewCaptureRequest,
): Promise<PreviewCaptureResult> {
  if (!bridge) {
    return { status: 'failed', requestId: request.requestId, error: 'Preview capture unavailable' }
  }
  try {
    return await bridge.capturePreview(request)
  } catch (error) {
    return {
      status: 'failed',
      requestId: request.requestId,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function cancelPreviewCapture(requestId: string): Promise<void> {
  await bridge?.cancelPreviewCapture?.(requestId)
}
