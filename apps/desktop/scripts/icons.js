/**
 * The one way the app's icon files are made. The source is the Icon Composer document
 * `assets/tastecode-icon.icon` (the designer's: a light and a dark gradient picture with the
 * glyph as a glass layer on them). macOS builds use the document itself (`mac.icon` in
 * package.json; `scripts/macos-icon.js` compiles it for the unpackaged Dock); every other
 * platform needs pictures, and they are drawn here from it so they never drift:
 *
 *   assets/tastecode-app-icon.png  the icon as macOS draws it, light, at 256: the windows' and
 *                                  the tray's icon off Windows, the update window, Linux
 *   assets/tastecode-app-icon.ico  Windows (the exe, the installer and uninstaller, the windows'
 *                                  icon), 16 to 256; 48 and smaller with a larger glyph, which
 *                                  at 16 was a blur
 *
 * macOS only: it renders with Icon Composer's own tool (`ictool`, in Xcode 26 or later) and
 * resizes with `sips`. Run it after changing the document: `pnpm --filter @harness/desktop icons`.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') {
  console.error('The icons are drawn with Icon Composer, which is macOS only.')
  process.exit(1)
}

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets')
const document = path.join(assets, 'tastecode-icon.icon')
const developer = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim()
const ictool = path.join(developer, '../Applications/Icon Composer.app/Contents/Executables/ictool')
if (!existsSync(ictool)) {
  console.error(`Icon Composer's ictool isn't at ${ictool}. It comes with Xcode 26 or later.`)
  process.exit(1)
}

const work = mkdtempSync(path.join(tmpdir(), 'app-icons-'))

/** The document as macOS draws it, light, at 1024. */
function render(from, to) {
  execFileSync(
    ictool,
    [
      from,
      '--export-image',
      '--output-file',
      to,
      '--platform',
      'macOS',
      '--rendition',
      'Default',
    ].concat(['--width', '1024', '--height', '1024', '--scale', '1']),
    { stdio: 'ignore' },
  )
  if (!existsSync(to)) throw new Error(`ictool drew nothing for ${from}`)
}

function resized(from, size, to) {
  execFileSync('sips', ['-z', String(size), String(size), from, '--out', to], { stdio: 'ignore' })
  return to
}

/** An .ico of PNG pictures, one per size. */
function ico(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pictures.length, 4)
  let at = head.length
  pictures.forEach(({ size, data }, index) => {
    const entry = 6 + 16 * index
    head.writeUInt8(size === 256 ? 0 : size, entry)
    head.writeUInt8(size === 256 ? 0 : size, entry + 1)
    head.writeUInt16LE(1, entry + 4)
    head.writeUInt16LE(32, entry + 6)
    head.writeUInt32LE(data.length, entry + 8)
    head.writeUInt32LE(at, entry + 12)
    at += data.length
  })
  return Buffer.concat([head, ...pictures.map((picture) => picture.data)])
}

try {
  const full = path.join(work, 'full.png')
  render(document, full)

  // The same document with the glyph larger, for the sizes where it would be a smudge.
  const bold = path.join(work, 'Bold.icon')
  cpSync(document, bold, { recursive: true })
  const spec = JSON.parse(readFileSync(path.join(bold, 'icon.json'), 'utf8'))
  spec.groups[0].layers[0].position = { scale: 1.3, 'translation-in-points': [0, 0] }
  writeFileSync(path.join(bold, 'icon.json'), JSON.stringify(spec, null, 2))
  const small = path.join(work, 'small.png')
  render(bold, small)

  resized(full, 256, path.join(assets, 'tastecode-app-icon.png'))

  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
  const pictures = sizes.map((size) => ({
    size,
    data: readFileSync(resized(size <= 48 ? small : full, size, path.join(work, `${size}.png`))),
  }))
  writeFileSync(path.join(assets, 'tastecode-app-icon.ico'), ico(pictures))

  console.log('Drew tastecode-app-icon.png and tastecode-app-icon.ico from tastecode-icon.icon')
} finally {
  rmSync(work, { recursive: true, force: true })
}
