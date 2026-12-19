/**
 * Puts text on the system clipboard. The desktop app's window is not granted the browser's
 * clipboard-write permission (main.ts answers only fonts, audio and fullscreen), so
 * `navigator.clipboard.writeText` is refused there with "Write permission denied" and every
 * Copy button would do nothing. The shell's own bridge writes through the main process; the
 * browser clipboard stays the way in a plain browser tab. Rejects when neither took the text,
 * so a caller can say "Copied" only when it was.
 */
type Bridge = {
  writeClipboardText?: (text: string) => Promise<void>
  writeClipboardImage?: (png: Uint8Array) => Promise<void>
}

export function copyText(text: string): Promise<void> {
  const bridge = (window as Window & { harness?: Bridge }).harness
  if (typeof bridge?.writeClipboardText === 'function') return bridge.writeClipboardText(text)
  if (!navigator.clipboard?.writeText) return Promise.reject(new Error('No clipboard'))
  return navigator.clipboard.writeText(text)
}

/** Puts a PNG on the system clipboard, through the shell as `copyText` does. */
export function copyPng(png: Uint8Array): Promise<void> {
  const bridge = (window as Window & { harness?: Bridge }).harness
  if (typeof bridge?.writeClipboardImage === 'function') return bridge.writeClipboardImage(png)
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
    return Promise.reject(new Error('No clipboard'))
  const blob = new Blob([png as BlobPart], { type: 'image/png' })
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}
