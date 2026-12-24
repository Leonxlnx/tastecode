/**
 * The desktop window has no browser clipboard-write permission. Use the shell's
 * write-only bridge there and the Clipboard API in a browser tab.
 */
type Bridge = {
  writeClipboardText?: (text: string) => Promise<void>
  writeClipboardImage?: (png: ArrayBuffer) => Promise<void>
}

export function copyText(text: string): Promise<void> {
  const bridge = (window as Window & { harness?: Bridge }).harness
  if (typeof bridge?.writeClipboardText === 'function') return bridge.writeClipboardText(text)
  if (!navigator.clipboard?.writeText) return Promise.reject(new Error('No clipboard'))
  return navigator.clipboard.writeText(text)
}

/** Copy the original pixels, independent of the thumbnail, zoom or scroll position. */
export async function copyImage(src: string): Promise<void> {
  const image = new Image()
  image.src = src
  await image.decode()
  // Avoid allocating a canvas larger than the desktop bridge can accept.
  if (image.naturalWidth * image.naturalHeight > 32 * 1024 * 1024)
    throw new Error('Image too large to copy')
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Cannot draw this image')
  context.drawImage(image, 0, 0)
  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Cannot copy this image'))),
      'image/png',
    ),
  )
  const bridge = (window as Window & { harness?: Bridge }).harness
  if (bridge?.writeClipboardImage) return bridge.writeClipboardImage(await png.arrayBuffer())
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}
