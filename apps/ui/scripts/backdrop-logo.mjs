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
const ground = blur(field, 7)

/** The ground at (u, v) in 0..1, bilinear. */
function at(u, v) {
  const fx = Math.min(N - 1.001, Math.max(0, u * (N - 1)))
  const fy = Math.min(N - 1.001, Math.max(0, v * (N - 1)))
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = fx - x0
  const ty = fy - y0
  const out = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const p = (xx, yy) => ground[(yy * N + xx) * 3 + c]
    out[c] =
      p(x0, y0) * (1 - tx) * (1 - ty) +
      p(x0 + 1, y0) * tx * (1 - ty) +
      p(x0, y0 + 1) * (1 - tx) * ty +
      p(x0 + 1, y0 + 1) * tx * ty
  }
  return out
}

// ── the looks ──

/** The logo's own deep navy (#161d36), where its band ends at the top right. */
const NAVY = [22, 29, 54]
const smooth = (a, b, t) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}
const mix = (p, q, t) => p.map((v, c) => v + (q[c] - v) * t)
/** Deepens a colour toward the navy the way the logo darkens: its hue kept, not washed grey. */
const deepen = (p, t) =>
  mix(
    p.map((v) => v * (1 - 0.75 * t)),
    NAVY,
    0.68 * t,
  )
/**
 * Where the pages' text sits (the first start's centred column, the New chat heading): the picture deepens
 * there toward the logo's navy, as the logo itself does outside its band, so body text keeps 4.5:1.
 */
const calm = (u, v) => {
  const d = Math.hypot((u - 0.5) / 0.24, (v - 0.52) / 0.36)
  return 1 - smooth(0.7, 1.7, d)
}

const LOOKS = {
  logo: (u, v) => deepen(at(u, v), calm(u, v)),
  deeper: (u, v) => {
    const p = deepen(at(u, v), calm(u, v))
    const luma = 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
    return mix(p, [luma, luma, luma], 0.18).map((c) => c * 0.67)
  },
  corner: (u, v) => {
    // The swirl, half as large again, anchored at the bottom right corner; navy toward the top left.
    const p = at(0.32 + u * 0.68, 0.32 + v * 0.68)
    const far = Math.hypot(1 - u, (1 - v) * 0.9) / Math.hypot(1, 0.9)
    return deepen(mix(p, NAVY, smooth(0.42, 0.95, far)), calm(u, v))
  },
}

fs.mkdirSync(OUT, { recursive: true })
let seed = 20261220
const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
for (const [name, look] of Object.entries(LOOKS)) {
  const rgb = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = look((x + 0.5) / W, (y + 0.5) / H)
      for (let c = 0; c < 3; c++) {
        // One step of triangular noise: below what an eye sees, enough that an 8-bit panel shows no bands.
        const v = p[c] + (rand() + rand() - 1)
        rgb[(y * W + x) * 3 + c] = Math.min(255, Math.max(0, Math.round(v)))
      }
    }
  const file = path.join(OUT, `${name}.png`)
  writePng(file, rgb, W, H)
  console.log(
    `${path.relative(ui, file)} ${W}x${H} ${Math.round(fs.statSync(file).size / 1024)} KB`,
  )
}
