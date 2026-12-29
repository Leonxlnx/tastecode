/**
 * The product's visible name lives in product.json at the repository root. Files that cannot
 * read that file where they run carry a mirror of it, and this script keeps the mirrors in step:
 *
 *   node tools/scripts/product-name.js --check   lists every mirror that differs, exit 1 if any
 *   node tools/scripts/product-name.js --write   rewrites the mirrors from product.json
 *
 * Mirrors:
 * - packages/contracts/src/product.ts: PRODUCT_NAME and PRODUCT_OS_NAME, which the server, the
 *   desktop shell, the adapters and the interface import.
 * - apps/desktop/package.json: `productName` (the installer, its shortcuts and uninstall entry,
 *   the exe's file name and version info, the macOS app bundle) and the macOS microphone
 *   permission text.
 * - apps/mobile/app.json: `expo.name`, the name under the phone app's icon.
 *
 * The identity installed copies rely on (app id, NSIS GUID, data folders, release repository,
 * installer asset names) is not mirrored: it must not follow the name.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const CONTRACTS_FILE = 'packages/contracts/src/product.ts'
const DESKTOP_PACKAGE = 'apps/desktop/package.json'
const PHONE_APP = 'apps/mobile/app.json'

/**
 * Characters a name may not hold: Windows file-name characters (the exe and the shortcuts are
 * named after `osName`), quotes and backslashes (the mirrors and generated scripts hold it in
 * string literals), `$` and the backtick (NSIS and template strings expand them), cmd.exe's
 * `&%^()` (a generated .cmd file echoes a sentence with the name), and control characters.
 */
const FORBIDDEN = /[\\/:*?"<>|'`$&%^()\p{Cc}]/u

/** The macOS microphone permission text, as macOS shows it before dictation starts. */
export function microphoneUsageDescription(name) {
  return `${name} uses your microphone to record voice messages you choose to send to the model you picked, and dictation you choose to send to OpenAI for transcription.`
}

/** product.json's names, or an error that says which one is unusable and why. */
export function validateProduct(value) {
  if (typeof value !== 'object' || value === null) throw new Error('product.json is not an object')
  for (const key of ['name', 'osName']) {
    const name = value[key]
    if (typeof name !== 'string' || name.length === 0)
      throw new Error(`product.json "${key}" must be a non-empty string`)
    if (name !== name.trim()) throw new Error(`product.json "${key}" has surrounding space`)
    if (name.length > 64) throw new Error(`product.json "${key}" is longer than 64 characters`)
    if (FORBIDDEN.test(name) || name.endsWith('.'))
      throw new Error(`product.json "${key}" holds a character a file name or string cannot carry`)
  }
  return { name: value.name, osName: value.osName }
}

export function readProduct(root = repositoryRoot) {
  return validateProduct(JSON.parse(readFileSync(path.join(root, 'product.json'), 'utf8')))
}

function replaceConstant(text, file, constant, value) {
  const pattern = new RegExp(`^export const ${constant} = '[^'\\n]*'$`, 'm')
  if (!pattern.test(text)) throw new Error(`${file} has no line "export const ${constant} = '…'"`)
  return text.replace(pattern, `export const ${constant} = '${value}'`)
}

/** Each mirror as the file it lives in and what that file holds for a given product. */
export const mirrors = [
  {
    file: CONTRACTS_FILE,
    render(text, product) {
      const named = replaceConstant(text, CONTRACTS_FILE, 'PRODUCT_NAME', product.name)
      return replaceConstant(named, CONTRACTS_FILE, 'PRODUCT_OS_NAME', product.osName)
    },
  },
  {
    file: DESKTOP_PACKAGE,
    render(text, product) {
      const manifest = JSON.parse(text)
      const extendInfo = manifest.build?.mac?.extendInfo
      if (!extendInfo) throw new Error(`${DESKTOP_PACKAGE} has no build.mac.extendInfo`)
      manifest.productName = product.osName
      extendInfo.NSMicrophoneUsageDescription = microphoneUsageDescription(product.name)
      return `${JSON.stringify(manifest, null, 2)}\n`
    },
  },
  {
    file: PHONE_APP,
    // Only the name's own line: the formatter lays the rest of the file out in its own way.
    render(text, product) {
      const pattern = /^( {4}"name": )"[^"\n]*"/m
      if (!pattern.test(text)) throw new Error(`${PHONE_APP} has no expo.name`)
      return text.replace(pattern, (_, key) => `${key}${JSON.stringify(product.name)}`)
    },
  },
]

/** The mirrors whose file differs from what product.json says, with the text it should hold. */
export function staleMirrors(root = repositoryRoot) {
  const product = readProduct(root)
  const stale = []
  for (const mirror of mirrors) {
    const file = path.join(root, mirror.file)
    const text = readFileSync(file, 'utf8')
    const expected = mirror.render(text, product)
    if (expected !== text) stale.push({ file: mirror.file, path: file, expected })
  }
  return stale
}

export function writeMirrors(root = repositoryRoot) {
  const stale = staleMirrors(root)
  for (const mirror of stale) writeFileSync(mirror.path, mirror.expected)
  return stale.map((mirror) => mirror.file)
}

function main(args) {
  const mode = args[0]
  if (mode === '--write') {
    const written = writeMirrors()
    console.log(written.length ? `Rewrote ${written.join(', ')}` : 'Every mirror already matches.')
    return 0
  }
  if (mode === '--check' || mode === undefined) {
    const stale = staleMirrors()
    if (stale.length === 0) {
      console.log('Every product name mirror matches product.json.')
      return 0
    }
    for (const mirror of stale) console.error(`${mirror.file} differs from product.json`)
    console.error('Run node tools/scripts/product-name.js --write')
    return 1
  }
  console.error('Usage: node tools/scripts/product-name.js [--check | --write]')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2))
}
