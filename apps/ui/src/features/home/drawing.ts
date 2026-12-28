/**
 * A drawing an agent makes to stand over New chat's box: what it is asked, how the drawing is
 * taken from its answer, and how it is made ready to show.
 *
 * It is asked for as text and taken from the answer, so any agent can do it, also one with no
 * tools. It is only ever shown as a picture (`<img>`): in there a drawing runs no script, loads
 * nothing and reaches neither the page nor the network. What is checked here is what would leave
 * it blank or slow, so the agent can be told.
 */
import { CLOCK, WORDS } from '../../locale'
import { hasBlockedWord } from './words-clean'

const LONGEST = 60_000
const MOST_PARTS = 1500
const DAY_MS = 86_400_000
const two = (value: number) => String(value).padStart(2, '0')

export const IDEAS = [
  'a sleeping pixel cat',
  'a tiny solar system',
  'the time in neon',
  'the days until New Year',
  'a campfire',
]

/** All an agent answers that would rather not. */
const NO = 'NO DRAWING'

const RULES = `Answer with one SVG in a \`\`\`svg block, with at most one short sentence before it. Use no tools, no files and no web: the app takes the drawing out of your answer and shows it.

How it is shown:
- As a picture in the middle of the page, up to 240 px tall and 640 px wide. The page stays visible behind it, so no background, no frame and no card.
- Give the svg a viewBox that fits the drawing closely, and no width or height.
- Colors: var(--ink) for the main color (the person picks it), var(--ink-2) for a second one that goes with it (the same color unless they picked two), var(--paper) for the page behind it, and var(--violet), var(--rose) and var(--blue) next to them. Use others only where the thing itself needs them. It has to read on a light page and on a dark one.
- Letters: font-family "Mona Sans", weight 200 to 900, font-stretch 75% to 125%. No other font.
- Motion, where it helps: CSS animations or SMIL inside the svg, calm, looping without a jump, never flashing. It must also look finished while nothing moves.
- Live values, which the app writes in for you: {{time}} (14:05), {{hours}}, {{minutes}}, {{seconds}} (as it is shown, for a negative animation-delay), {{weekday}}, {{date}} (December 26) and {{days-to:2027-01-01}} (whole days until that date).
- No script, no links, no images, no foreignObject and nothing from the web.
- Few, precise shapes, well made and a little playful. Under 20 KB.
- It stands on somebody\u2019s screen all day: nothing sexual, no nudity, no gore, no slurs or swearing, no symbols of hate and nobody made fun of, also where the wish or a picture asks for it. If that is what is wanted, answer only ${NO}.`

const day = (now: Date) => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`

/** What the pictures that go with a wish are there for. */
const withPictures = (many: number) =>
  many
    ? `\n\n${many > 1 ? `The ${many} pictures with this message are` : 'The picture with this message is'} there to go by: take the subject, the shapes and the colors from ${many > 1 ? 'them' : 'it'} as far as the wish asks for it, and draw it yourself as SVG. Never put a picture itself in.`
    : ''

export const askFor = (wish: string, now: Date, pictures = 0) =>
  `Draw what stands above the chat box on this app\u2019s New chat page. I want ${wish}.${withPictures(pictures)}\n\n${RULES}\n\nToday is ${day(now)}.`

export const askToChange = (wish: string, pictures = 0) =>
  `Change the drawing: I want ${wish}.${withPictures(pictures)}\n\nAnswer with the whole new drawing in one \`\`\`svg block, by the same rules as before.`

/** The same where the chat it was made in is gone: whoever is asked now sees it for the first time. */
export const askToChangeThis = (
  svg: string,
  wish: string,
  change: string,
  now: Date,
  pictures = 0,
) =>
  `This drawing stands above the chat box on this app\u2019s New chat page. It is ${wish}.\n\n\`\`\`svg\n${svg}\n\`\`\`\n\nChange it: I want ${change}. Answer with the whole new drawing.${withPictures(pictures)}\n\n${RULES}\n\nToday is ${day(now)}.`

export const askAgain = (problem: string) =>
  `The app can\u2019t show that drawing: ${problem} Put it right and answer with the whole drawing again, in one \`\`\`svg block.`

export type Taken =
  | { svg: string; problem?: never; refused?: never }
  | { problem: string; svg?: never; refused?: never }
  /** Its agent would rather not: asked again it would only say so again. */
  | { refused: true; svg?: never; problem?: never }

/** The drawing in an answer: its last ```svg block, else the last svg written in it. */
export function drawingIn(answer: string): Taken {
  const fenced = [...answer.matchAll(/```(?:svg|xml|html)?[ \t]*\n([\s\S]*?)```/gi)]
    .map((one) => one[1]!)
    .findLast((one) => /<svg[\s>]/i.test(one))
  const bare = /<svg[\s>][\s\S]*<\/svg>/i.exec(fenced ?? answer)
  if (!bare && new RegExp(`\\b${NO}\\b`).test(answer)) return { refused: true }
  if (!bare)
    return {
      problem: /<svg[\s>]/i.test(answer)
        ? 'it ends before </svg>.'
        : 'there is no svg in the answer.',
    }
  return checked(bare[0])
}

/** Ready to be kept, or what would keep it from being seen. */
function checked(text: string): Taken {
  if (text.length > LONGEST) return { problem: `it is longer than ${LONGEST / 1000} KB.` }
  if (/<!(DOCTYPE|ENTITY)/i.test(text)) return { problem: 'it declares a DOCTYPE or an entity.' }
  // Written for a page these are fine; a picture is read as XML and needs them.
  const xml = text
    .replace(/^<svg(?![^>]*\sxmlns=)/i, '<svg xmlns="http://www.w3.org/2000/svg"')
    .replace(/&nbsp;/g, '\u00a0')
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml')
  const broken = doc.querySelector('parsererror')
  const root = doc.documentElement
  if (broken || root.nodeName.toLowerCase() !== 'svg') {
    const why = broken?.textContent?.match(/error on line[^\n]*/i)?.[0].trim()
    return { problem: `it is not well-formed XML${why ? ` (${why})` : ''}.` }
  }
  if (root.querySelectorAll('*').length > MOST_PARTS)
    return { problem: `it has more than ${MOST_PARTS} elements.` }
  if (/(?:href\s*=\s*["']|url\(\s*["']?|@import\s*["']?)\s*(?:https?:)?\/\//i.test(xml))
    return { problem: 'it loads something from the web, which a picture can\u2019t.' }
  for (const one of root.querySelectorAll('script, foreignObject, a, image')) one.remove()
  if (hasBlockedWord(wordsIn(root)))
    return { problem: 'it has a word in it that has no place there.' }
  if (!viewBoxOf(root)) {
    const [w, h] = ['width', 'height'].map((name) => parseFloat(root.getAttribute(name) ?? ''))
    if (!(w! > 0 && h! > 0)) return { problem: 'its svg has no viewBox.' }
    root.setAttribute('viewBox', `0 0 ${w} ${h}`)
  }
  root.removeAttribute('width')
  root.removeAttribute('height')
  return { svg: new XMLSerializer().serializeToString(root) }
}

/** What it says, for whoever reads it or has it read to them; letters set one by one as they stand. */
const wordsIn = (root: Element) =>
  [
    ...[...root.querySelectorAll('text, title, desc')].map((one) => one.textContent),
    ...[...root.querySelectorAll('[aria-label]')].map((one) => one.getAttribute('aria-label')),
    ...[...root.querySelectorAll('style')].flatMap((one) =>
      [...(one.textContent ?? '').matchAll(/content:\s*(["'])(.*?)\1/g)].map((all) => all[2]),
    ),
  ].join(' ')

function viewBoxOf(root: Element): [number, number] | null {
  const [, , w, h] = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  return w! > 0 && h! > 0 ? [w!, h!] : null
}

/** How many times as wide as tall it is. */
export function ratioOf(svg: string): number {
  const box = /\bviewBox\s*=\s*["']([^"']*)/.exec(svg)?.[1] ?? ''
  const [, , w, h] = box
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  return w! > 0 && h! > 0 ? w! / h! : 1
}

const WEEKDAY = new Intl.DateTimeFormat(WORDS, { weekday: 'long' })
const DATE = new Intl.DateTimeFormat(WORDS, { month: 'long', day: 'numeric' })
const TIME = new Intl.DateTimeFormat(WORDS, CLOCK)

/** Whether what it says changes with the minute. */
export const followsTime = (svg: string) =>
  /\{\{\s*(time|hours|minutes|weekday|date|days-to)/.test(svg)

/** With its live values written in. */
export const withValues = (svg: string, now: Date) =>
  svg.replace(/\{\{\s*([a-z-]+)\s*(?::\s*([\d-]+)\s*)?\}\}/g, (_, name: string, day?: string) => {
    if (name === 'time') return TIME.format(now)
    if (name === 'hours') return two(now.getHours())
    if (name === 'minutes') return two(now.getMinutes())
    if (name === 'seconds') return String(now.getSeconds())
    if (name === 'weekday') return WEEKDAY.format(now)
    if (name === 'date') return DATE.format(now)
    if (name === 'days-to' && day) {
      const [y, m, d] = day.split('-').map(Number)
      const to = new Date(y!, (m ?? 1) - 1, d ?? 1).getTime()
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      return Number.isFinite(to) ? String(Math.max(0, Math.round((to - from) / DAY_MS))) : ''
    }
    return ''
  })

/** The app's own letters, for inside a picture: it cannot load them itself. They come as a module
    and not by `fetch`, which reads no files, and the installed app's page is one. */
let letters: Promise<string> | undefined
const lettersIn = () =>
  (letters ??=
    import('@fontsource-variable/mona-sans/files/mona-sans-latin-wdth-normal.woff2?inline')
      .then(
        ({ default: data }) =>
          `@font-face{font-family:"Mona Sans";font-weight:200 900;font-stretch:75% 125%;src:url(${data})}`,
      )
      .catch(() => {
        letters = undefined
        return ''
      }))

export type Inks = Record<'ink' | 'ink-2' | 'paper' | 'violet' | 'rose' | 'blue', string>

/** The drawing as a picture: its values, its colours and the app's letters in it. */
export async function pictureOf(svg: string, now: Date, inks: Inks, still: boolean) {
  const font = /Mona Sans/i.test(svg) ? await lettersIn() : ''
  const names = Object.entries(inks).map(([name, value]) => `--${name}:${value}`)
  const rest = still ? '*{animation:none!important;transition:none!important}' : ''
  const style = `<style>${font}:root{${names.join(';')};color:${inks.ink}}${rest}</style>`
  // What it leaves uncoloured is ink, not black.
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '<svg>'
  const open = /\sfill\s*=/.test(root) ? root : root.replace(/^<svg/i, '<svg fill="currentColor"')
  const full = withValues(svg, now).replace(root, () => open + style)
  return new Blob([full], { type: 'image/svg+xml' })
}
