/**
 * A pairing link as a QR code: one SVG path of unit squares (the classic client's way), so
 * it stays sharp at any size and is drawn in one colour.
 */
import qrcode from 'qrcode-generator'

/** The quiet edge a camera needs round the code, in modules (the standard asks for four). */
export const QR_MARGIN = 4

export type QrPath = { d: string; size: number }

export function qrPath(text: string): QrPath {
  // A screen is never smudged; the lowest correction keeps the code sparse enough to scan quickly.
  const code = qrcode(0, 'L')
  code.addData(text)
  code.make()
  const count = code.getModuleCount()
  let d = ''
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (code.isDark(row, column)) d += `M${column + QR_MARGIN} ${row + QR_MARGIN}h1v1h-1z`
    }
  }
  return { d, size: count + QR_MARGIN * 2 }
}

/** Pixels a module, whole so every module is the same: about 200px across, never under 2. */
export const modulePixels = (size: number) => Math.max(2, Math.round(200 / size))
