// Renders the gradient backdrops from the app's own logo (src/assets/logo.png): the logo's ground (its
// blue-violet field, the magenta-to-pink band and the deep navy outside it), with the white mark painted out,
// enlarged to a window and kept calm behind the pages' text. Writes src/assets/backdrop/<look>.png.
//
//   node apps/ui/scripts/backdrop-logo.mjs
//
// The pictures are made here, not by hand, so a new logo only needs this run again. No dependencies: the PNG is
// read and written with node:zlib.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const ui = path.resolve(import.meta.dirname, '..')
const SOURCE = path.join(ui, 'src', 'assets', 'logo.png')
const OUT = path.join(ui, 'src', 'assets', 'backdrop')
/** Output size: drawn stretched to the page (background-size 100% 100%), so it is never cropped or seamed. */
const W = 960
const H = 600

// ── PNG in and out ──

function readPng(file) {
  const buf = fs.readFileSync(file)
  let pos = 8
  let width = 0
  let height = 0
  let type = 0
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const kind = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8) throw new Error('only 8-bit PNG')
      type = data[9]
    } else if (kind === 'IDAT') idat.push(data)
    else if (kind === 'IEND') break
    pos += 12 + len
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : 0
  if (!bpp) throw new Error('only RGB or RGBA PNG')
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const px = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0
      const b = y > 0 ? px[(y - 1) * stride + x] : 0
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      const pred = [0, a, b, (a + b) >> 1, paeth][f]
      px[y * stride + x] = (row[x] + pred) & 255
    }
  }
  return { width, height, bpp, px }
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc = (b) => {
  let c = -1
  for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(kind, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(kind, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}
function writePng(file, rgb, width, height) {
  const stride = width * 3
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 1 // Sub: the fine noise compresses better as differences
    for (let x = 0; x < stride; x++) {
      const v = rgb[y * stride + x]
      const left = x >= 3 ? rgb[y * stride + x - 3] : 0
      raw[y * (stride + 1) + 1 + x] = (v - left) & 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
  fs.writeFileSync(file, png)
}

// ── the logo's ground, without the mark ──

const logo = readPng(SOURCE)
const N = logo.width
const field = new Float64Array(N * N * 3)
const hole = new Uint8Array(N * N)
for (let i = 0; i < N * N; i++) {
  const r = logo.px[i * logo.bpp]
  const g = logo.px[i * logo.bpp + 1]
  const b = logo.px[i * logo.bpp + 2]
  const a = logo.bpp === 4 ? logo.px[i * logo.bpp + 3] : 255
  field[i * 3] = r
  field[i * 3 + 1] = g
  field[i * 3 + 2] = b
  // The mark is near-white and nearly grey; the pink glow (#e394e0) is not.
  const lo = Math.min(r, g, b)
  if ((lo > 165 && Math.max(r, g, b) - lo < 70) || a < 250) hole[i] = 1
}
// Its soft edge too.
for (let pass = 0; pass < 4; pass++) {
  const grow = hole.slice()
  for (let y = 1; y < N - 1; y++)
    for (let x = 1; x < N - 1; x++)
      if (
        !hole[y * N + x] &&
        (hole[y * N + x - 1] ||
          hole[y * N + x + 1] ||
          hole[(y - 1) * N + x] ||
          hole[(y + 1) * N + x])
      )
        grow[y * N + x] = 1
  hole.set(grow)
}
// Painted out from around it: each hole pixel settles to the mean of its neighbours.
for (let i = 0; i < N * N; i++) if (hole[i]) for (let c = 0; c < 3; c++) field[i * 3 + c] = 128
for (let it = 0; it < 1500; it++) {
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = y * N + x
      if (!hole[i]) continue
      for (let c = 0; c < 3; c++) {
        let s = 0
        let n = 0
        for (const j of [
          x > 0 ? i - 1 : -1,
          x < N - 1 ? i + 1 : -1,
          y > 0 ? i - N : -1,
          y < N - 1 ? i + N : -1,
        ]) {
          if (j < 0) continue
          s += field[j * 3 + c]
          n += 1
        }
        field[i * 3 + c] = s / n
      }
    }
}
// Soft as the logo's ground is: a wide blur takes out any trace of the mark.
function blur(src, sigma) {
  const r = Math.ceil(sigma * 3)
  const k = Array.from({ length: r * 2 + 1 }, (_, j) =>
    Math.exp(-((j - r) ** 2) / (2 * sigma * sigma)),
  )
  const ks = k.reduce((a, b) => a + b, 0)
  const pass = (from, dx, dy) => {
    const to = new Float64Array(from.length)
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++)
        for (let c = 0; c < 3; c++) {
          let s = 0
          for (let j = -r; j <= r; j++) {
            const xx = Math.min(N - 1, Math.max(0, x + j * dx))
            const yy = Math.min(N - 1, Math.max(0, y + j * dy))
            s += from[(yy * N + xx) * 3 + c] * k[j + r]
          }
          to[(y * N + x) * 3 + c] = s / ks
        }
    return to
  }
  return pass(pass(src, 1, 0), 0, 1)
}
// Only as soft as needed to hide the painted-out mark: the ring keeps its own defined edge.
const ground = blur(field, 2.5)

// ── the icon's ground, at window size ──
//
// The page shows the icon's own ground (lit blue-violet disc, its glowing magenta ring with the light core,
// deep navy beyond) stretched to the window, so it is the same picture at any size. Readability is not the
// picture's job: the pages' content sits on the designer's panels. The ring runs through the right third
// of the page, as in the icon, so the large headings in the middle keep 3:1 on the lit violet.

const smooth = (a, b, t) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}

/** Catmull-Rom weights: a smooth, sharp-enough enlargement of the 256 px icon. */
const cr = (t) => [
  ((-t + 2) * t - 1) * t * 0.5,
  ((3 * t - 5) * t * t + 2) * 0.5,
  ((-3 * t + 4) * t + 1) * t * 0.5,
  (t - 1) * t * t * 0.5,
]
/** The icon's ground at (u, v) in 0..1 (or another field of the same size). */
function at(u, v, from = ground) {
  const fx = Math.min(N - 1, Math.max(0, u * N - 0.5))
  const fy = Math.min(N - 1, Math.max(0, v * N - 0.5))
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const wx = cr(fx - x0)
  const wy = cr(fy - y0)
  const out = [0, 0, 0]
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      const xx = Math.min(N - 1, Math.max(0, x0 - 1 + i))
      const yy = Math.min(N - 1, Math.max(0, y0 - 1 + j))
      const w = wx[i] * wy[j]
      for (let c = 0; c < 3; c++) out[c] += from[(yy * N + xx) * 3 + c] * w
    }
  return out.map((v) => Math.min(255, Math.max(0, v)))
}

/** The icon's own light (one uniform factor, the same everywhere). */
const EXPOSURE = 1
const toLin = (v) => {
  const x = v / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
const toSrgb = (x) =>
  255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.max(0, x) ** (1 / 2.4) - 0.055)
/** sRGB to OKLab and back: an exposure there lowers lightness without washing the colour grey. */
function oklab(p) {
  const [r, g, b] = p.map(toLin)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
function fromOklab([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((x) => Math.min(255, Math.max(0, toSrgb(x))))
}
/** The ground far softer: what a point is brighter than, for the ring's own local contrast. */
const broad = blur(ground, 10)
/** Carries the ring a little to the right in the middle of the page, so the centred headings sit on the violet. */
const SHIFT = 0.08
/** In gamut: chroma lowered (never lightness or hue) until the colour fits sRGB. */
function inGamut(L, C, h) {
  const fits = (c) => {
    const [l, m, s] = [
      (L + 0.3963377774 * c * Math.cos(h) + 0.2158037573 * c * Math.sin(h)) ** 3,
      (L - 0.1055613458 * c * Math.cos(h) - 0.0638541728 * c * Math.sin(h)) ** 3,
      (L - 0.0894841775 * c * Math.cos(h) - 1.291485548 * c * Math.sin(h)) ** 3,
    ]
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
    return rgb.every((x) => x >= -0.0005 && x <= 1.0005)
  }
  let lo = 0
  let hi = C
  if (fits(C)) return fromOklab([L, C * Math.cos(h), C * Math.sin(h)])
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return fromOklab([L, lo * Math.cos(h), lo * Math.sin(h)])
}
/**
 * The icon's ground graded in OKLCH (chroma held, never a blend through grey): the ring and the
 * light just inside it gain local contrast and colour (a lit band, one peak on the arc), the whole
 * picture one exposure step lower with a natural fall of value toward the page's edges.
 */
const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from))
/** OKLab hues (radians) the grade leans toward. */
const PINK = -0.5
const MAGENTA_H = -0.45
const NAVY_H = -1.75
function grade(u, v, k = EXPOSURE) {
  const iu = u - SHIFT * Math.sin(Math.PI * Math.min(1, Math.max(0, u)))
  const [L0, A, B] = oklab(at(iu, v))
  const [Ls] = oklab(at(iu, v, broad))
  const C0 = Math.hypot(A, B)
  const h = Math.atan2(B, A)
  // Local contrast only where the picture is light (the ring and its inner band): the darks stay clean.
  let L = L0 + 0.5 * smooth(0.58, 0.8, Ls) * (L0 - Ls)
  // Nothing grey: light and mid tones get a chroma floor, and weak hues lean to the icon's pink-lilac.
  const pale = smooth(0.5, 0.75, L) * smooth(0.14, 0.04, C0)
  let C = Math.max(C0 * (1 + 0.1 * smooth(0.55, 0.8, L)), 0.16 * smooth(0.45, 0.72, L))
  let hue = h + turn(h, PINK) * pale
  // The bottom right's darks lean to the icon's navy, never maroon.
  const dark = smooth(0.42, 0.22, L) * smooth(0.55, 0.95, u) * smooth(0.55, 0.95, v)
  hue += turn(hue, NAVY_H) * dark * 0.8
  // The ring (an ellipse round (-10 %, 80 %) of the icon): a narrow bright magenta line on its outer
  // edge, strongest at the top, and one pale pink haze inside it near the top centre.
  const r = Math.hypot((iu + 0.1) / 0.92, (v - 0.8) / 0.95)
  const rim = Math.exp(-(((r - 1.03) / 0.014) ** 2)) * (1 - 0.45 * v)
  L += 0.1 * rim
  C = C + (0.22 - C) * 0.6 * rim
  hue += turn(hue, MAGENTA_H) * rim
  const haze = Math.exp(-(((iu - 0.46) / 0.15) ** 2 + ((v - 0.13) / 0.1) ** 2))
  L += 0.09 * haze
  hue += turn(hue, PINK) * haze * 0.6
  const edge = Math.min(1, Math.hypot((u - 0.5) / 0.5, (v - 0.5) / 0.5) / Math.SQRT2)
  return inGamut(L * k * (1 - 0.08 * edge * edge), C, hue)
}
/**
 * The default: the icon's deep, saturated ground. The disc is a saturated, fairly dark violet,
 * deeper toward the bottom left; nothing pale; the brightest tone is ONE thin rim on the arc's outer
 * edge (hot magenta to a near-white pink core, falling off outward only) with one contained bloom
 * near the top; the navy beyond the arc fills about the top-right quarter, near black.
 */
function deep(u, v) {
  // The icon drawn a little to the left, so its navy side takes the icon's share of the frame.
  const iu = 0.14 + u * 0.86
  const [L0, A, B] = oklab(at(iu, v))
  const C0 = Math.hypot(A, B)
  let hue = Math.atan2(B, A)
  // Ring geometry, in the icon's own fractions (see grade()).
  const r = Math.hypot((iu + 0.1) / 0.92, (v - 0.8) / 0.95)
  const outside = smooth(1.0, 1.09, r)
  // Lightness: never pale (soft ceiling), deeper overall and toward the bottom left.
  const ceiling = 0.56
  let L = L0 < ceiling - 0.08 ? L0 : ceiling - 0.08 + 0.08 * Math.tanh((L0 - ceiling + 0.08) / 0.08)
  L *= 0.86 - 0.12 * smooth(0.3, 1, Math.hypot(1 - u, v) / Math.SQRT2) * (1 - outside)
  // Colour: saturated, and pale greyish tones become violet-magenta (nothing chalky).
  let C = Math.max(C0 * 1.15, 0.15 * (1 - outside))
  hue += turn(hue, -0.85) * smooth(0.12, 0.04, C0) * (1 - outside)
  // Beyond the arc: deep, near-black navy.
  L = L * (1 - 0.45 * outside)
  hue += turn(hue, NAVY_H) * outside
  C = C * (1 - 0.35 * outside)
  // The rim: one thin bright line on the arc's outer edge, falling off outward; a bloom near the top.
  const d = r - 1.0
  const rim = d < 0 ? Math.exp(-((d / 0.006) ** 2)) : Math.exp(-((d / 0.022) ** 2))
  const top = Math.exp(-(((iu - 0.5) / 0.12) ** 2 + ((v - 0.06) / 0.09) ** 2))
  const glow = rim * (0.55 + 0.45 * Math.max(0, 1 - v)) + 0.6 * top * rim + 0.18 * top
  L += 0.34 * glow
  C = C + (0.2 - C) * Math.min(1, glow)
  hue += turn(hue, MAGENTA_H) * Math.min(1, rim)
  // A gentle vignette toward the canvas edges.
  const edge = Math.min(1, Math.hypot((u - 0.5) / 0.5, (v - 0.5) / 0.5) / Math.SQRT2)
  return inGamut(Math.min(0.97, L * (1 - 0.12 * edge * edge)), C, hue)
}

const LOOKS = {
  logo: (u, v) => deep(u, v),
  // The icon at its own light: lit, luminous, brighter than the default.
  bright: (u, v) => grade(u, v),
  // The default picture one step darker, for calmer panels.
  deeper: (u, v) => {
    const [L, A, B] = oklab(deep(u, v))
    return fromOklab([L * 0.8, A * 0.92, B * 0.92])
  },
  // The default picture, half as large again, anchored at the bottom right.
  corner: (u, v) => deep(0.3 + u * 0.7, 0.3 + v * 0.7),
}
const lin = (v) => {
  const x = v / 255
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
const luminance = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2])
fs.mkdirSync(OUT, { recursive: true })
let seed = 20261220
const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
for (const [name, look] of Object.entries(LOOKS)) {
  const rgb = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = look((x + 0.5) / W, (y + 0.5) / H)
      for (let c = 0; c < 3; c++) {
        // A faint static grain (two steps, triangular): the long bright gradients show no bands on 8 bits.
        const v = p[c] + (rand() + rand() - 1) * 2
        rgb[(y * W + x) * 3 + c] = Math.min(255, Math.max(0, Math.round(v)))
      }
    }
  const file = path.join(OUT, `${name}.png`)
  writePng(file, rgb, W, H)
  console.log(
    `${path.relative(ui, file)} ${W}x${H} ${Math.round(fs.statSync(file).size / 1024)} KB`,
  )
}

// ── the dither's threshold: a 64 x 64 blue-noise tile (high-passed white noise, ranked), written once ──

{
  const S = 64
  let tile = Float64Array.from({ length: S * S }, () => rand())
  for (let pass = 0; pass < 4; pass++) {
    const soft = new Float64Array(S * S)
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        let sum = 0
        let w = 0
        for (let dy = -3; dy <= 3; dy++)
          for (let dx = -3; dx <= 3; dx++) {
            const k = Math.exp(-(dx * dx + dy * dy) / (2 * 1.6 * 1.6))
            sum += tile[((y + dy + S) % S) * S + ((x + dx + S) % S)] * k
            w += k
          }
        soft[y * S + x] = sum / w
      }
    tile = tile.map((v, i) => v - soft[i])
  }
  const order = [...tile.keys()].sort((a, b) => tile[a] - tile[b])
  const ranked = new Uint8Array(S * S)
  order.forEach((i, rank) => (ranked[i] = Math.floor((rank / (S * S)) * 256)))
  const file = path.join(ui, 'src', 'features', 'backdrop', 'bluenoise.ts')
  fs.writeFileSync(
    file,
    `// Made by scripts/backdrop-logo.mjs: a 64 x 64 blue-noise threshold tile, one byte per cell.\nexport const BLUE_NOISE = '${Buffer.from(ranked).toString('base64')}'\n`,
  )
}
// ── how close it is to the icon (--compare <dir>): the page squeezed to a square beside the icon ──

const compare = process.argv.indexOf('--compare')
if (compare > 0) {
  const dir = process.argv[compare + 1]
  fs.mkdirSync(dir, { recursive: true })
  const lab = (p) => {
    const [r, g, b] = p.map(lin)
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
    const X = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505)
    const Y = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
    const Z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089)
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)]
  }
  const S = 256
  const side = Buffer.alloc(S * 2 * S * 3)
  const rows = []
  for (const [name, paint] of [
    ['ground', (u, v) => at(u, v)],
    ['logo', LOOKS.logo],
    [
      'logo with its one exposure step undone',
      (u, v) => {
        const [L, A, B] = oklab(LOOKS.logo(u, v))
        return fromOklab([L / EXPOSURE, A / 1.12, B / 1.12])
      },
    ],
  ]) {
    const cells = []
    for (let gy = 0; gy < 4; gy++) {
      const row = []
      for (let gx = 0; gx < 4; gx++) {
        const a = [0, 0, 0]
        const b = [0, 0, 0]
        let n = 0
        for (let y = gy * 64; y < gy * 64 + 64; y += 2)
          for (let x = gx * 64; x < gx * 64 + 64; x += 2) {
            if (hole[y * N + x]) continue
            const p = paint((x + 0.5) / S, (y + 0.5) / S)
            for (let c = 0; c < 3; c++) {
              a[c] += p[c]
              b[c] += logo.px[(y * N + x) * logo.bpp + c]
            }
            n += 1
          }
        if (!n) {
          row.push('mark')
          continue
        }
        const la = lab(a.map((v) => v / n))
        const lb = lab(b.map((v) => v / n))
        row.push(Math.round(Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2])))
      }
      cells.push(row.join(' '))
    }
    rows.push(`${name} (deltaE76 per quarter, rows top to bottom): ${cells.join(' | ')}`)
  }
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const p = LOOKS.logo((x + 0.5) / S, (y + 0.5) / S)
      for (let c = 0; c < 3; c++) {
        side[(y * S * 2 + x) * 3 + c] = Math.round(p[c])
        side[(y * S * 2 + S + x) * 3 + c] = logo.px[(y * N + x) * logo.bpp + c]
      }
    }
  // Loose white text over the picture: the brightest spot behind it, against #e6e6e7.
  const BOXES = {
    'New chat heading': [0.5, 0.385, 0.625, 0.42],
    'welcome heading': [0.35, 0.28, 0.44, 0.34],
    'centre column': [0.38, 0.3, 0.62, 0.72],
  }
  for (const [look, paint] of Object.entries(LOOKS))
    for (const [box, [u0, v0, u1, v1]] of Object.entries(BOXES)) {
      let most = 0
      for (let v = v0; v <= v1; v += 0.004)
        for (let u = u0; u <= u1; u += 0.004) most = Math.max(most, luminance(paint(u, v)))
      rows.push(`contrast ${look} ${box}: ${(0.79 / (most + 0.05)).toFixed(2)}`)
    }
  writePng(path.join(dir, 'overlay-icon.png'), side, S * 2, S)
  fs.writeFileSync(path.join(dir, 'overlay-deltas.txt'), rows.join('\n') + '\n')
  console.log(rows.join('\n'))
}
