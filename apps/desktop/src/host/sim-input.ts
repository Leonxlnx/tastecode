/**
 * Input for the iOS simulators: touches, keys, text and the hardware buttons. simctl has
 * none of it, so each device that's touched gets a small helper process (native/sim-input.m,
 * built into dist beside this bundle) that sends it to the input service inside the simulator
 * (CoreDevice's dtuhidd) over XPC, as Xcode's own tools do, and is fed a line per event on
 * its stdin.
 *
 * Everything for one device goes through one queue, in the order it came: a touch is one
 * line written at once, a key is a chord (its modifiers down, the key down and up, the
 * modifiers up), text is a chord per character, and what a US keyboard has no key for is
 * put on the device's clipboard and pasted. The helper waits for the device to be ready
 * before its first event, and connects again for a press after a pause (another app letting
 * go of the device cancels its input for every app); `warm`, sent while the pointer is over
 * the screen, gets that done before the press.
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PRODUCT_NAME } from '@harness/contracts/product'
import type { SimInput } from '@yolren/contracts'

const run = promisify(execFile)

/** The helper, beside the bundles (a packaged app keeps it outside the asar). */
const HELPER = join(__dirname, 'sim-input').replace('app.asar', 'app.asar.unpacked')
/** A helper that couldn't connect isn't tried again for this long. */
const RETRY_MS = 4000
/** How long a hardware button is held. */
const PRESS_MS = 70

/** Keyboard usages (USB HID, page 7). */
const KEY = { enter: 0x28, tab: 0x2b, space: 0x2c, v: 0x19 } as const
const SHIFT = 1
const OPTION = 4
const COMMAND = 8
/** The left modifier keys, by `mods` bit: shift, control, option, command. */
const MODIFIERS: [bit: number, usage: number][] = [
  [2, 0xe0],
  [SHIFT, 0xe1],
  [OPTION, 0xe2],
  [COMMAND, 0xe3],
]
/** Where a system gesture starts, as the helper numbers it. */
const EDGES = { top: 1, left: 2, bottom: 3, right: 4 } as const

type Stroke = { usage: number; mods: number }

/** A US keyboard's keys by what they type: plain, then with shift. */
const US = new Map<string, Stroke>()
const pairs = (plain: string, shifted: string, first: number) =>
  [...plain].forEach((char, i) => {
    US.set(char, { usage: first + i, mods: 0 })
    US.set(shifted[i]!, { usage: first + i, mods: SHIFT })
  })
pairs('abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 0x04)
pairs('1234567890', '!@#$%^&*()', 0x1e)
pairs('-=[]\\', '_+{}|', 0x2d)
pairs(";'`,./", ':"~<>?', 0x33)
US.set(' ', { usage: KEY.space, mods: 0 })
US.set('\n', { usage: KEY.enter, mods: 0 })
US.set('\t', { usage: KEY.tab, mods: 0 })

/** What ⌥ types on a US keyboard, by character: the key it's on (as typed without ⌥). */
const WITH_OPTION = new Map<string, Stroke>()
const OPTION_KEYS: Record<string, string> = {
  ß: 's',
  ç: 'c',
  Ç: 'C',
  å: 'a',
  Å: 'A',
  ø: 'o',
  Ø: 'O',
  æ: "'",
  Æ: '"',
  œ: 'q',
  Œ: 'Q',
  '€': '@',
  '£': '3',
  '¥': 'y',
  '§': '6',
  '°': '*',
  '…': ';',
  '–': '-',
  '—': '_',
  '“': '[',
  '”': '{',
  '‘': ']',
  '’': '}',
  '«': '\\',
  '»': '|',
  '¿': '?',
  '¡': '1',
  '•': '8',
  '©': 'g',
  '®': 'r',
  '™': '2',
}
for (const [char, on] of Object.entries(OPTION_KEYS)) {
  const key = US.get(on)!
  WITH_OPTION.set(char, { usage: key.usage, mods: key.mods | OPTION })
}
/** Accents: ⌥ and this key, then the letter (combining mark → key). */
const ACCENT: Record<string, string> = {
  '\u0300': '`',
  '\u0301': 'e',
  '\u0302': 'i',
  '\u0303': 'n',
  '\u0308': 'u',
}

/** The keys that type a character on a US keyboard, or null if none do. */
function strokesFor(char: string): Stroke[] | null {
  const plain = US.get(char) ?? WITH_OPTION.get(char)
  if (plain) return [plain]
  // é is ⌥e then e: the accent's key with ⌥, then the letter under it.
  const [letter, mark, ...more] = [...char.normalize('NFD')]
  const base = letter ? US.get(letter) : undefined
  const accent = mark ? ACCENT[mark] : undefined
  if (!base || !accent || more.length) return null
  return [{ usage: US.get(accent)!.usage, mods: OPTION }, base]
}

type Link = {
  child: ChildProcessWithoutNullStreams | null
  /** What's still to do for this device, in order. */
  queue: Promise<void>
  /** When it last failed to connect. */
  failed: number
  /** When the last event came in from the window, and when it was passed on: events held up
      (the helper starting) go on as far apart as they came, or a tap's press and lift would
      reach the device together, which it doesn't take for a tap. */
  came: number
  passed: number
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** The Xcode in use, for the helper to load its frameworks from. Read once. */
let developerDir: Promise<string | null> | undefined
const developer = () =>
  (developerDir ??= run('xcode-select', ['-p'], { timeout: 10_000 }).then(
    ({ stdout }) => stdout.trim() || null,
    () => null,
  ))

/** Puts text on a simulator's clipboard. */
function copyTo(udid: string, text: string) {
  return new Promise<void>((done) => {
    const child = spawn('xcrun', ['simctl', 'pbcopy', udid], {
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    child.on('error', () => done())
    child.on('exit', () => done())
    child.stdin.on('error', () => {})
    child.stdin.end(text)
  })
}

/**
 * One window's way to send input: `send` for each event, `close` when the window goes
 * (its helpers go with it). `tell` hears whether a device takes input, after the first
 * event to it.
 */
export function simulatorInputs(tell: (udid: string, ok: boolean, error?: string) => void) {
  const links = new Map<string, Link>()

  /** The helper for a device, started if it isn't running: resolves once it's connected. */
  async function connect(udid: string, link: Link): Promise<boolean> {
    if (link.child) return true
    if (Date.now() - link.failed < RETRY_MS) return false
    const fail = (error: string) => {
      link.failed = Date.now()
      tell(udid, false, error)
      return false
    }
    const dir = await developer()
    if (!dir || !existsSync(HELPER))
      return fail(`Input needs Xcode and ${PRODUCT_NAME}’s input helper.`)
    return new Promise<boolean>((done) => {
      const child = spawn(HELPER, [dir, udid])
      let said = ''
      let settled = false
      const settle = (ok: boolean) => {
        if (settled) return
        settled = true
        if (ok) {
          link.child = child
          tell(udid, true)
          done(true)
        } else {
          child.kill()
          done(fail(said.replace(/^error\s*/, '').trim() || 'The simulator took no input.'))
        }
      }
      child.stdout.on('data', (data: Buffer) => {
        if (data.toString().includes('ready')) settle(true)
      })
      child.stderr.on('data', (data: Buffer) => {
        said = data.toString().trim().split('\n').pop() ?? said
      })
      child.stdin.on('error', () => {})
      child.on('error', () => settle(false))
      child.on('exit', () => {
        if (link.child === child) link.child = null
        settle(false)
      })
      // Connecting takes a moment; a helper that says nothing is given up on.
      setTimeout(() => settle(false), 8000)
    })
  }

  const write = (link: Link, line: string) => link.child?.stdin.write(`${line}\n`)

  /** A key pressed and let go, with its modifiers held around it. */
  function chord(link: Link, { usage, mods }: Stroke) {
    const held = MODIFIERS.filter(([bit]) => mods & bit)
    for (const [, modifier] of held) write(link, `k ${modifier} 1`)
    write(link, `k ${usage} 1`)
    write(link, `k ${usage} 0`)
    for (const [, modifier] of held.reverse()) write(link, `k ${modifier} 0`)
  }

  async function paste(udid: string, link: Link, text: string) {
    if (!text) return
    await copyTo(udid, text)
    chord(link, { usage: KEY.v, mods: COMMAND })
    // The paste lands before what's typed next.
    await sleep(120)
  }

  async function perform(udid: string, link: Link, input: SimInput, came: number) {
    // Getting ready: a running helper connects again if it's been idle; one not started yet
    // starts (connected), unless it already failed, which a real press will try again and say.
    if (input.kind === 'warm') {
      if (link.child) write(link, 'w')
      else if (!link.failed) await connect(udid, link)
      return
    }
    if (!(await connect(udid, link))) return
    const behind = came - link.came - (performance.now() - link.passed)
    if (link.passed && behind > 0) await sleep(Math.min(behind, 1000))
    link.came = came
    link.passed = performance.now()
    switch (input.kind) {
      case 'touch': {
        const phase = { down: 'd', move: 'm', up: 'u' }[input.phase]
        const edge = input.edge ? EDGES[input.edge] : 0
        write(link, `${phase} ${input.x.toFixed(5)} ${input.y.toFixed(5)} ${edge}`)
        break
      }
      case 'key':
        chord(link, { usage: input.usage, mods: input.mods ?? 0 })
        break
      case 'text': {
        // Typed where a US keyboard can; runs of anything else are pasted.
        let pending = ''
        for (const char of input.text) {
          const strokes = strokesFor(char)
          if (!strokes) {
            pending += char
            continue
          }
          if (pending) await paste(udid, link, pending)
          pending = ''
          for (const stroke of strokes) chord(link, stroke)
        }
        if (pending) await paste(udid, link, pending)
        break
      }
      case 'paste':
        await paste(udid, link, input.text)
        break
      case 'button':
        write(link, `b ${input.name} 1`)
        await sleep(PRESS_MS)
        write(link, `b ${input.name} 0`)
        break
    }
  }

  return {
    send(udid: string, input: SimInput) {
      const came = performance.now()
      let link = links.get(udid)
      if (!link) {
        link = { child: null, queue: Promise.resolve(), failed: 0, came: 0, passed: 0 }
        links.set(udid, link)
      }
      const to = link
      to.queue = to.queue.then(() => perform(udid, to, input, came)).catch(() => {})
    },
    close() {
      for (const { child } of links.values()) child?.stdin.end()
      links.clear()
    },
  }
}
