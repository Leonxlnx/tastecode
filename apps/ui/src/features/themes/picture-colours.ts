/**
 * Three colours for a theme out of a picture: a quiet page in the hue most of it has, words that
 * read on it, and the liveliest hue that is not the page's own as the accent.
 */
import { fromLch, hex, toLch, type Rgb } from '@harness/themes'
import type { Look } from '../../theme'

/** As many places on the wheel as are told apart. */
const HUES = 24
/** A picture is looked at this small: its colours are all that counts. */
const SIDE = 48
/** Below this much colour a dot is grey and says nothing about a hue. */
const GREY = 0.03

export type Three = { base: string; text: string; accent: string }

/** `data`: red, green, blue and alpha of each dot, 0-255. */
export function coloursOf(data: Uint8ClampedArray, look: Look): Three {
  const wheel = Array.from({ length: HUES }, () => ({ dots: 0, l: 0, c: 0 }))
  for (let at = 0; at + 3 < data.length; at += 4) {
    const dot: Rgb = { r: data[at]! / 255, g: data[at + 1]! / 255, b: data[at + 2]! / 255, a: 1 }
    const { l, c, h } = toLch(dot)
    if (c < GREY) continue
    const place = wheel[Math.floor(((h % 360) / 360) * HUES) % HUES]!
    place.dots += 1
    place.l += l * c
    place.c += c
  }
  const hueAt = (at: number) => ((at + 0.5) / HUES) * 360
  const most = wheel.reduce((best, one, at) => (one.dots > wheel[best]!.dots ? at : best), 0)
  const grey = wheel[most]!.dots === 0
  const apart = (at: number) => Math.min(Math.abs(at - most), HUES - Math.abs(at - most))
  // Dull colours are everywhere in a photograph: a small bright spot is seen before a wide pale sky.
  // The page's own hue is an accent only when the picture has no other worth the name.
  const worth = (at: number) => {
    const { dots, c } = wheel[at]!
    return dots === 0 ? 0 : (c / dots) ** 2 * Math.sqrt(dots) * (apart(at) < 2 ? 0.35 : 1)
  }
  const liveliest = wheel.reduce((best, _, at) => (worth(at) > worth(best) ? at : best), 0)
  const dark = look === 'dark'
  const tint = grey ? 0 : 1
  const { l, c } = wheel[liveliest]!
  return {
    base: hex(fromLch({ l: dark ? 0.19 : 0.98, c: tint * (dark ? 0.022 : 0.008), h: hueAt(most) })),
    text: hex(fromLch({ l: dark ? 0.93 : 0.25, c: tint * 0.015, h: hueAt(most) })),
    accent: grey
      ? dark
        ? '#e6e6e7'
        : '#1f1f22'
      : hex(
          fromLch({
            l: dark ? Math.max(l / c, 0.74) : Math.min(l / c, 0.54),
            c: 0.14,
            h: hueAt(liveliest),
          }),
        ),
  }
}

export async function coloursOfPicture(picture: Blob, look: Look): Promise<Three> {
  const small = await createImageBitmap(picture, { resizeWidth: SIDE, resizeHeight: SIDE })
  const paint = new OffscreenCanvas(SIDE, SIDE).getContext('2d')
  if (!paint) throw new Error('The picture could not be read.')
  paint.drawImage(small, 0, 0)
  small.close()
  return coloursOf(paint.getImageData(0, 0, SIDE, SIDE).data, look)
}
