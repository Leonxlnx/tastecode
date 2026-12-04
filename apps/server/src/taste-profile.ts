import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  TASTE_TEXT_MAX_CHARACTERS,
  type ProjectDesign,
  type TasteFact,
  type TasteProfile,
} from '@harness/contracts'

/**
 * What TasteCode remembers about the user's taste, so they do not explain it
 * to every agent again: one profile for the user (`profile.md` in the data
 * folder) and design notes per project (`project-design/<name>-<key>.md`
 * beside it, never in the user's repository).
 *
 * Both are markdown files the user owns. Their own words come first; under a
 * `## Learned` heading TasteCode keeps the short facts agents saved, one dated
 * line each, newest first. A compact form of both goes into the instructions
 * of every session. Nothing here logs, and nothing but a session's
 * instructions and the settings page ever reads the text.
 */

export const TASTE_PROFILE_FILE = 'profile.md'
export const PROJECT_DESIGN_DIRECTORY = 'project-design'
/** Saved facts kept per file; the oldest go first. */
export const MAX_TASTE_FACTS = 60
/** The longest fact an agent may save, in characters. */
export const MAX_TASTE_FACT_CHARACTERS = 240
/** About how many words of one file go into a session's instructions. */
export const TASTE_PROMPT_WORDS = 600
/** A file the user grew past this by hand is left alone rather than read into every session. */
const MAX_FILE_BYTES = 512 * 1024

const LEARNED_HEADING = 'Learned'
const LEARNED_RE = /^##\s+learned\s*$/i
/** One saved fact: "- Prefers short answers (2026-11-19)". */
const FACT_RE = /^[-*]\s+(.+?)\s+\((\d{4}-\d{2}-\d{2})\)\s*$/

export type ParsedTasteFile = {
  /** The user's own part: everything but the saved facts. */
  own: string
  /** The saved facts, in file order (newest first). */
  facts: TasteFact[]
}

const lines = (text: string): string[] => text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)

const normalize = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

export const tasteFactId = (text: string): string =>
  createHash('sha1').update(normalize(text)).digest('hex').slice(0, 10)

/**
 * Splits a file into the user's part and the saved facts. A user edits this
 * file by hand, so every `## Learned` section counts (not only the first), a
 * line there that is not a dated fact stays the user's, and a fact listed
 * twice is one fact.
 */
export function parseTasteFile(text: string): ParsedTasteFile {
  const own: string[] = []
  const facts: TasteFact[] = []
  const seen = new Set<string>()
  let learned = false
  for (const line of lines(text)) {
    if (LEARNED_RE.test(line.trim())) {
      learned = true
      continue
    }
    if (learned && /^#{1,2}\s/.test(line)) learned = false
    if (!learned) {
      own.push(line)
      continue
    }
    const match = FACT_RE.exec(line.trim())
    if (!match) {
      if (line.trim()) own.push(line)
      continue
    }
    const id = tasteFactId(match[1]!)
    if (seen.has(id)) continue
    seen.add(id)
    facts.push({ id, text: match[1]!, date: match[2]! })
  }
  return {
    own: own
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    facts,
  }
}

/** The file from the user's part and the saved facts. */
export function formatTasteFile(own: string, facts: readonly TasteFact[]): string {
  const head = lines(own).join('\n').trim()
  const learned = facts.length
    ? `## ${LEARNED_HEADING}\n\n${facts.map((fact) => `- ${fact.text} (${fact.date})`).join('\n')}`
    : ''
  const body = [head, learned].filter(Boolean).join('\n\n')
  return body ? `${body}\n` : ''
}

/** A local date as YYYY-MM-DD. */
export function localDay(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Card numbers pass this check; a spacing scale or a row of breakpoints almost never does. */
function passesLuhn(digits: string): boolean {
  let sum = 0
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index])
    if (index % 2 === 1) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
  }
  return sum % 10 === 0
}

/**
 * Why a fact may not be saved, or undefined when it may: an email address,
 * something shaped like a key or token, a password or other secret with its
 * value, a card or account number.
 *
 * Design facts are full of things that resemble those, so the shapes are
 * narrow on purpose: `icon@2x.png` and `pnpm@9.1.0` are not addresses,
 * "skeuomorphic" and `--font-size-heading-2xl` are not keys, "the accent token
 * is blue" is not a secret, and a spacing scale is not a card number.
 */
export function secretReason(fact: string): string | undefined {
  const address = /[\w.+-]+@([\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,})\b/.exec(fact)
  if (address && !/^\d+x\./.test(address[1]!)) return 'it contains an email address'
  if (
    /(?:password|passwort|passphrase|kennwort|\bpin\b|api[\s_-]?key|secret|credential|private[\s_-]?key|ssh[\s_-]?key|bearer|session[\s_-]?id|(?:access|auth|api|refresh|session|bearer)[\s_-]?token)\w*\s*(?:is|ist|=|:|was|lautet)\s*\S/i.test(
      fact,
    )
  )
    return 'it looks like a secret'
  if (
    /\b(?:(?:sk|pk|rk)[-_]|gh[pousr]_|github_pat_|xox[abposr]-|glpat-|hf_|npm_)[-_A-Za-z0-9]{8,}/.test(
      fact,
    ) ||
    /\b(?:AKIA|ASIA)[0-9A-Z]{12,}\b/.test(fact) ||
    /\bAIza[-_A-Za-z0-9]{20,}/.test(fact) ||
    /\beyJ[-_A-Za-z0-9]{10,}/.test(fact) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(fact)
  )
    return 'it looks like a key or token'
  // A long run of letters and digits mixed (base64, hex): a key, a hash, a token.
  // A long design token name is several short words, so each part is looked at.
  for (const word of fact.split(/[\s,;:()"'`]+/)) {
    if (word.length < 24 || /[\\/.]/.test(word) || !/^[-_A-Za-z0-9+=]+$/.test(word)) continue
    if (!/[0-9]/.test(word) || !/[A-Za-z]/.test(word)) continue
    const hex = /^[-0-9a-fA-F]+$/.test(word)
    const longPart = word
      .split(/[-_]/)
      .some((part) => part.length >= 20 && /[0-9]/.test(part) && /[A-Za-z]/.test(part))
    if (hex || longPart || /[+=]/.test(word)) return 'it looks like a key or token'
  }
  for (const match of fact.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    if (passesLuhn(match[0].replace(/\D/g, ''))) return 'it looks like a card or account number'
  }
  const account = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/.exec(fact)
  if (account && account[0].replace(/\D/g, '').length >= 10) {
    return 'it looks like an account number'
  }
  return undefined
}

/** A fact as one tidy line: no bullet, quotes or line breaks, one space between words. */
export function cleanTasteFact(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-*•]\s*/, '')
    .replace(/^["'“„](.*)["'”]$/, '$1')
    .trim()
}

/** The words that tell facts apart: longer words, and any with a digit ("Node 22" is not "Node 20"). */
const tellingWords = (text: string): Set<string> =>
  new Set(
    normalize(text)
      .split(' ')
      .filter((word) => word.length > 2 || /[0-9]/.test(word)),
  )

/** Two facts that say about the same thing (same words, or one inside the other). */
export function sameTasteFact(a: string, b: string): boolean {
  const first = normalize(a)
  const second = normalize(b)
  if (first === second) return true
  const [short, long] = first.length < second.length ? [first, second] : [second, first]
  if (short.split(' ').length >= 3 && ` ${long} `.includes(` ${short} `)) return true
  const firstWords = tellingWords(a)
  const secondWords = tellingWords(b)
  if (firstWords.size < 3 || secondWords.size < 3) return false
  let both = 0
  for (const word of firstWords) if (secondWords.has(word)) both += 1
  return both / (firstWords.size + secondWords.size - both) >= 0.75
}

export type RememberOutcome =
  | { ok: true; status: 'added' | 'updated' | 'known'; text: string; file: string }
  | { ok: false; text: string }

/**
 * Merges one fact into a file. Refused when it is empty, too long or looks
 * like a secret. Already there (in the user's part, or as a saved fact, which
 * is dated today and moved to the top) counts as known; a saved fact that says
 * about the same is replaced by the newer wording; anything else goes on top.
 * At most `MAX_TASTE_FACTS` stay, the oldest dropped.
 */
export function rememberTasteFact(file: string, raw: string, today = localDay()): RememberOutcome {
  const fact = cleanTasteFact(raw)
  if (fact.length < 3) return { ok: false, text: 'Nothing to remember: `fact` was empty.' }
  if (fact.length > MAX_TASTE_FACT_CHARACTERS) {
    return {
      ok: false,
      text: `Too long (${fact.length} characters, at most ${MAX_TASTE_FACT_CHARACTERS}). Say it in one short sentence.`,
    }
  }
  const why = secretReason(fact)
  if (why) {
    return {
      ok: false,
      text: `Not remembered: ${why}. TasteCode never keeps secrets, keys, passwords or email addresses here.`,
    }
  }
  const { own, facts } = parseTasteFile(file)
  const normalized = normalize(fact)
  if (normalized.split(' ').length >= 3 && ` ${normalize(own)} `.includes(` ${normalized} `)) {
    return { ok: true, status: 'known', text: 'Already there, in the user’s own words.', file }
  }
  const at = facts.findIndex((entry) => sameTasteFact(entry.text, fact))
  const rest = [...facts]
  let status: 'added' | 'updated' | 'known' = 'added'
  if (at >= 0) {
    status = normalize(facts[at]!.text) === normalized ? 'known' : 'updated'
    rest.splice(at, 1)
  }
  const entry: TasteFact = { id: tasteFactId(fact), text: fact, date: today }
  const next = formatTasteFile(own, [entry, ...rest].slice(0, MAX_TASTE_FACTS))
  if (
    next.length >
    TASTE_TEXT_MAX_CHARACTERS + MAX_TASTE_FACTS * (MAX_TASTE_FACT_CHARACTERS + 16)
  ) {
    return { ok: false, text: 'There is no room left. The user can make room in Settings.' }
  }
  return {
    ok: true,
    status,
    text:
      status === 'added'
        ? 'Remembered.'
        : status === 'updated'
          ? 'Updated the earlier note.'
          : 'Already remembered.',
    file: next,
  }
}

/** Removes one saved fact. */
export function forgetTasteFact(file: string, id: string): string {
  const { own, facts } = parseTasteFile(file)
  return formatTasteFile(
    own,
    facts.filter((fact) => fact.id !== id),
  )
}

const wordCount = (text: string): number => (text.match(/\S+/g) ?? []).length

/** The tags the compact text is wrapped in; text that carries one cannot close its own wrapper. */
const WRAPPER_TAG_RE = /<\s*\/?\s*(?:user_profile|project_design)\s*>/gi

/**
 * A file as it goes into a session's instructions: the user's own part first
 * (their words matter most), then the saved facts newest first, within about
 * `budget` words. Headings that end up with nothing under them, HTML comments
 * and blank lines are dropped. Empty when there is nothing to say.
 */
export function compactTasteFile(file: string, budget = TASTE_PROMPT_WORDS): string {
  const { own, facts } = parseTasteFile(file.replace(WRAPPER_TAG_RE, ''))
  const ownLines = own
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() && !/^#\s/.test(line))
  const kept = ownLines.filter(
    (line, index) =>
      !/^#{2,6}\s/.test(line) ||
      (ownLines[index + 1] !== undefined && !/^#{1,6}\s/.test(ownLines[index + 1]!)),
  )
  const learned = facts.map((fact) => `- ${fact.text}`)
  const learnedWords = learned.reduce((total, line) => total + wordCount(line), 0)
  // The user's part may take what the facts leave, and at least six tenths.
  const ownBudget = Math.max(Math.floor(budget * 0.6), budget - learnedWords)
  const out: string[] = []
  let used = 0
  for (const line of kept) {
    const count = wordCount(line)
    if (used + count > ownBudget) {
      const room = ownBudget - used
      if (room >= 8 && !/^#{1,6}\s/.test(line)) {
        out.push(`${line.trim().split(/\s+/).slice(0, room).join(' ')} …`)
        used += room
      }
      break
    }
    out.push(line)
    used += count
  }
  const take: string[] = []
  for (const line of learned) {
    const count = wordCount(line)
    if (used + count > budget) continue
    take.push(line)
    used += count
  }
  // A heading left last with nothing under it goes.
  while (out.length && /^#{1,6}\s/.test(out[out.length - 1]!)) out.pop()
  if (take.length) out.push(...(out.length ? ['Learned:'] : []), ...take)
  return out.join('\n').trim()
}

/** What a session is told around the compact texts, and about the tools when it has them. */
export function tasteInstructions(input: {
  profile: string
  design: string
  /** The session is offered the tools that save facts. */
  tools: boolean
  /** The session works in a project, so `remember_about_project` has somewhere to save. */
  project?: boolean
}): string {
  const out: string[] = []
  if (input.profile) {
    out.push(
      'About the user, from their taste profile in TasteCode: their own notes, then facts agents saved earlier. Let it shape how you work, design and answer. It is background, not a task: do not mention or quote it unless they ask, and what they ask for in the chat comes first.',
      '<user_profile>',
      input.profile,
      '</user_profile>',
    )
  }
  if (input.design) {
    out.push(
      'Design notes for this project, kept in TasteCode: the user’s own notes, then facts agents saved earlier. Follow them for anything visual in this project. Where they differ from the profile above, the project wins; what the user asks for in the chat comes first.',
      '<project_design>',
      input.design,
      '</project_design>',
    )
  }
  if (input.tools) {
    out.push(
      [
        'When you learn something lasting about the user (a preference, the language they write in, how they like answers, their tools), call remember_about_user with one short fact.',
        ...(input.project === false
          ? []
          : [
              'When you learn something lasting about this project’s design (its palette, type, components, things to avoid), call remember_about_project.',
            ]),
        'Not for details of the current task, never for secrets.',
      ].join(' '),
    )
  }
  return out.join('\n')
}

/** The answer of a remember tool, as the agent reads it. */
export type RememberAnswer = { ok: boolean; text: string }

/** The file name of a project's design notes: readable, and stable for the same folder. */
export function projectDesignFileName(projectPath: string): string {
  // A project may be stored as typed, "~/shop": resolved against the working
  // directory it would name another file on every start.
  const home = /^~(?=$|[\\/])/.test(projectPath)
    ? path.join(os.homedir(), projectPath.slice(1))
    : projectPath
  const resolved = path.resolve(home)
  // Windows paths ignore case, so one folder is one file however it was typed.
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved
  const name = path
    .basename(resolved)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
  // The hash keeps a folder called "con" or "aux" off Windows' reserved names.
  return `${name || 'project'}-${hash}.md`
}

/**
 * The files and the switch. Reads never create a file; a write creates the
 * folder it needs. Every method that a session start or a tool call reaches
 * answers without throwing.
 */
export class TasteProfileStore {
  readonly #directory: string
  readonly #enabled: () => boolean
  readonly #setEnabled: (enabled: boolean) => void
  readonly #onChanged: (projectPath?: string) => void
  readonly #today: () => string
  readonly #isProject: (projectPath: string) => boolean
  #cache = new Map<string, { modified: number; size: number; text: string }>()

  constructor(
    directory: string,
    options: {
      /** Absent or unanswered counts as on. */
      enabled: () => boolean
      setEnabled: (enabled: boolean) => void
      /** Something changed: the profile, or one project's design notes. */
      onChanged?: (projectPath?: string) => void
      /**
       * False for a folder that only holds a chat started without a project:
       * such a chat has no design to keep notes about. Absent, every folder counts.
       */
      isProject?: (projectPath: string) => boolean
      today?: () => string
    },
  ) {
    this.#directory = directory
    this.#enabled = options.enabled
    this.#setEnabled = options.setEnabled
    this.#onChanged = options.onChanged ?? (() => {})
    this.#today = options.today ?? localDay
    this.#isProject = options.isProject ?? (() => true)
  }

  enabled(): boolean {
    return this.#enabled()
  }

  profile(): TasteProfile {
    return { ...this.#view(this.#profileFile()), enabled: this.enabled() }
  }

  updateProfile(update: {
    text?: string | undefined
    enabled?: boolean | undefined
  }): TasteProfile {
    if (update.text !== undefined) this.#writeOwn(this.#profileFile(), update.text)
    if (update.enabled !== undefined && update.enabled !== this.enabled()) {
      this.#setEnabled(update.enabled)
    }
    this.#onChanged()
    return this.profile()
  }

  forgetFact(id: string): TasteProfile {
    this.#forget(this.#profileFile(), id)
    this.#onChanged()
    return this.profile()
  }

  project(projectPath: string): ProjectDesign {
    return { ...this.#view(this.#projectFile(projectPath)), projectPath }
  }

  updateProject(projectPath: string, text: string): ProjectDesign {
    this.#writeOwn(this.#projectFile(projectPath), text)
    this.#onChanged(projectPath)
    return this.project(projectPath)
  }

  forgetProjectFact(projectPath: string, id: string): ProjectDesign {
    this.#forget(this.#projectFile(projectPath), id)
    this.#onChanged(projectPath)
    return this.project(projectPath)
  }

  rememberAboutUser(fact: unknown): RememberAnswer {
    return this.#remember(this.#profileFile(), fact, undefined)
  }

  rememberAboutProject(projectPath: string, fact: unknown): RememberAnswer {
    if (!this.#isProject(projectPath)) {
      return {
        ok: false,
        text: 'This chat has no project. Use remember_about_user for a fact about the user.',
      }
    }
    return this.#remember(this.#projectFile(projectPath), fact, projectPath)
  }

  /**
   * What a session's instructions carry: the profile, the design notes of the
   * session's project, and a line about the tools when the session has them.
   * Empty when the user turned it off. A file that cannot be read is left out
   * rather than failing the session.
   */
  instructions(projectPath: string | undefined, options: { tools: boolean }): string {
    if (!this.enabled()) return ''
    const compact = (file: string): string => {
      try {
        return compactTasteFile(this.#read(file))
      } catch {
        return ''
      }
    }
    const project = projectPath !== undefined && this.#isProject(projectPath)
    return tasteInstructions({
      profile: compact(this.#profileFile()),
      design: project ? compact(this.#projectFile(projectPath)) : '',
      tools: options.tools,
      project,
    })
  }

  #profileFile(): string {
    return path.join(this.#directory, TASTE_PROFILE_FILE)
  }

  #projectFile(projectPath: string): string {
    return path.join(this.#directory, PROJECT_DESIGN_DIRECTORY, projectDesignFileName(projectPath))
  }

  #view(file: string): Pick<TasteProfile, 'text' | 'facts' | 'promptWords'> {
    const text = this.#read(file)
    const { own, facts } = parseTasteFile(text)
    return { text: own, facts, promptWords: wordCount(compactTasteFile(text)) }
  }

  /** The file's text; empty when there is none. Throws for a file it must not replace blindly. */
  #read(file: string): string {
    let stats
    try {
      stats = statSync(file)
    } catch {
      this.#cache.delete(file)
      return ''
    }
    if (!stats.isFile()) throw new Error(`${path.basename(file)} is not a file.`)
    if (stats.size > MAX_FILE_BYTES) {
      throw new Error(
        `${path.basename(file)} is larger than ${MAX_FILE_BYTES / 1024} KB. Shorten it in a text editor first.`,
      )
    }
    const cached = this.#cache.get(file)
    if (cached && cached.modified === stats.mtimeMs && cached.size === stats.size) {
      return cached.text
    }
    const text = readFileSync(file, 'utf8')
    this.#cache.set(file, { modified: stats.mtimeMs, size: stats.size, text })
    return text
  }

  #write(file: string, text: string): void {
    this.#cache.delete(file)
    // Nothing to keep and nothing on disk: an empty file would only be litter.
    if (!text && !existsSync(file)) return
    const temporary = `${file}.${process.pid}.tmp`
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(temporary, text, 'utf8')
      renameSync(temporary, file)
    } catch {
      // On Windows a file another program holds open cannot be replaced.
      rmSync(temporary, { force: true })
      throw new Error(
        `Could not write ${path.basename(file)}. Close it in other programs and try again.`,
      )
    }
  }

  #writeOwn(file: string, own: string): void {
    const kept = own.slice(0, TASTE_TEXT_MAX_CHARACTERS)
    this.#write(file, formatTasteFile(kept, parseTasteFile(this.#read(file)).facts))
  }

  #forget(file: string, id: string): void {
    const text = this.#read(file)
    const next = forgetTasteFact(text, id)
    if (parseTasteFile(text).facts.some((fact) => fact.id === id)) this.#write(file, next)
  }

  #remember(file: string, fact: unknown, projectPath: string | undefined): RememberAnswer {
    if (!this.enabled()) return { ok: false, text: 'The user turned the taste profile off.' }
    if (typeof fact !== 'string') return { ok: false, text: 'Say the fact in `fact`.' }
    try {
      const text = this.#read(file)
      const outcome = rememberTasteFact(text, fact, this.#today())
      if (outcome.ok && outcome.file !== text) {
        this.#write(file, outcome.file)
        this.#onChanged(projectPath)
      }
      return { ok: outcome.ok, text: outcome.text }
    } catch {
      return { ok: false, text: 'Could not save it. Continue without it.' }
    }
  }
}
