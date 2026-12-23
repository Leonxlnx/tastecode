import type { UserInputOption, UserInputQuestion } from '@harness/contracts'
import { z } from 'zod'

/**
 * OpenCode 2.x asks the user through forms: `form.created` carries one, and whoever asked waits
 * without a limit until `/api/session/{session}/form/{form}` gets a reply or a cancel. The
 * agent's own questions, a plugin's and those of an MCP server all come this way. The shapes
 * follow `packages/schema/src/form.ts` of 2.6.7.
 */
const FormValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
type FormValue = z.infer<typeof FormValueSchema>
export type FormAnswer = Record<string, FormValue>

const FormFieldSchema = z.object({
  key: z.string().min(1),
  type: z.enum(['string', 'number', 'integer', 'boolean', 'multiselect', 'external']),
  title: z.string().optional(),
  description: z.string().optional(),
  required: z.boolean().optional(),
  /** All of them must hold for the field to be asked; each names a field before it. */
  when: z
    .array(
      z.object({
        key: z.string(),
        op: z.enum(['eq', 'neq']),
        value: z.union([z.string(), z.number(), z.boolean()]),
      }),
    )
    .optional(),
  options: z
    .array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() }))
    .optional(),
  /** Whether words other than the options are taken. */
  custom: z.boolean().optional(),
  format: z.string().optional(),
  /** What its asker takes for an open field; one of another shape is not shown. */
  default: FormValueSchema.optional().catch(undefined),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  /** The page an `external` field sends the user to. */
  url: z.string().optional(),
})
type FormField = z.infer<typeof FormFieldSchema>

const FormSchema = z.object({
  id: z.string().min(1),
  sessionID: z.string(),
  title: z.string().optional(),
  metadata: z.object({ kind: z.unknown(), message: z.unknown() }).partial().optional(),
  fields: z.array(FormFieldSchema).min(1),
})
type Form = z.infer<typeof FormSchema>

export const FormCreatedSchema = z.object({ form: FormSchema })
/** What is needed to answer a form this app cannot read. */
export const FormOwnerSchema = z.object({
  form: z.object({ id: z.string(), sessionID: z.string() }),
})
export const FormSettledSchema = z.object({ id: z.string() })

/** The owner OpenCode names for what an MCP server asks: it knows no session for it. */
export const GLOBAL_FORM_SESSION = 'global'

const FORMATS = new Map([
  ['email', 'An email address.'],
  ['uri', 'A web address.'],
  ['date', 'A date like 2026-01-31.'],
  ['date-time', 'A date and time like 2026-01-31T14:30.'],
])
const YES_NO: UserInputOption[] = [
  { label: 'Yes', description: 'Yes' },
  { label: 'No', description: 'No' },
]
const OPENED: UserInputOption = { label: 'Done', description: 'I finished on that page' }

/**
 * One form on its way through the chat: what to ask now, and the answer so far. The user's
 * answer makes a new one and leaves this as it was: when that answer does not reach OpenCode,
 * the same questions take another one.
 */
export class OpenCodeForm {
  readonly #form: Form
  readonly #answer: FormAnswer
  readonly #asked: ReadonlySet<string>
  readonly #round: FormField[]

  constructor(form: Form, answer: FormAnswer = {}, asked: ReadonlySet<string> = new Set()) {
    this.#form = form
    this.#answer = answer
    this.#asked = asked
    this.#round = this.#next()
  }

  /** The agent's own question, which takes "no answer" for an answer. */
  get #isQuestion(): boolean {
    return this.#form.metadata?.kind === 'question'
  }

  /**
   * What to ask together. A field with a condition waits until the fields it names are
   * answered, since OpenCode refuses an answer to a field that does not apply. What the form
   * cannot do without comes first; every other field is asked alone, because a card takes an
   * answer to all of its questions or to none. The agent's own questions stay together.
   */
  #next(): FormField[] {
    const open = this.#form.fields.filter(
      (field) => !this.#asked.has(field.key) && applies(field, this.#answer),
    )
    if (this.#isQuestion) return open
    const needed = open.filter(isNeeded)
    return needed.length > 0 ? needed : open.slice(0, 1)
  }

  /** The questions to put to the user now; empty once nothing is left to ask. */
  questions(refused?: string): UserInputQuestion[] {
    return this.#round.map((field, at) =>
      this.#question(field, this.#asked.size === 0 && at === 0, refused),
    )
  }

  /** The form with what the user gave for these questions. */
  after(given: Record<string, string[]>): OpenCodeForm {
    const answer = { ...this.#answer }
    for (const field of this.#round) {
      const value = valueOf(field, given[field.key] ?? [])
      if (value !== undefined) answer[field.key] = value
    }
    // Skipped: a field the form can do without stays open and the next one is asked, else
    // there is no more to ask.
    const ends =
      this.#round.every((field) => answer[field.key] === undefined) &&
      (this.#isQuestion || this.#round.some(isNeeded))
    const asked = ends ? this.#form.fields : this.#round
    return new OpenCodeForm(
      this.#form,
      answer,
      new Set([...this.#asked, ...asked.map((field) => field.key)]),
    )
  }

  /** What to reply, or undefined when the user left open what the form cannot do without. */
  answer(): FormAnswer | undefined {
    const missing = this.#form.fields.some(
      (field) =>
        isNeeded(field) && applies(field, this.#answer) && this.#answer[field.key] === undefined,
    )
    if (missing || (Object.keys(this.#answer).length === 0 && !this.#isQuestion)) return undefined
    return this.#answer
  }

  #question(field: FormField, first: boolean, refused: string | undefined): UserInputQuestion {
    const title = field.title?.trim()
    const description = field.description?.trim()
    const message = this.#form.metadata?.message
    // The agent's question stands in the description, under a short title. Elsewhere the title
    // is the field's, and the form's own says who asks.
    const header = (this.#isQuestion ? title : this.#form.title?.trim()) || 'Question'
    const lines = [
      first && refused ? `OpenCode did not take that answer: ${refused}` : undefined,
      first && typeof message === 'string' ? message.trim() : undefined,
      this.#isQuestion && description ? undefined : title,
      description,
      field.type === 'external' ? `Open ${field.url ?? ''}` : undefined,
      hint(field),
      this.#isQuestion || isNeeded(field) ? undefined : 'Optional.',
      defaultOf(field),
    ]
    const options = optionsOf(field)
    return {
      id: field.key,
      header,
      question: lines.filter(Boolean).join('\n') || field.key,
      allowOther: options === null || field.custom === true,
      secret: false,
      options,
      ...(field.type === 'multiselect' ? { multiSelect: true } : {}),
    }
  }
}

/** Whether the form cannot be answered without it. */
function isNeeded(field: FormField): boolean {
  return field.required === true || field.type === 'external'
}

function applies(field: FormField, answer: FormAnswer): boolean {
  return (field.when ?? []).every(({ key, op, value }) => {
    const given = answer[key]
    if (given === undefined) return false
    const hit = Array.isArray(given) ? given.some((one) => one === value) : given === value
    return op === 'eq' ? hit : !hit
  })
}

function optionsOf(field: FormField): UserInputOption[] | null {
  if (field.type === 'boolean') return YES_NO
  if (field.type === 'external') return [OPENED]
  if (!field.options?.length) return null
  return field.options.map((option) => ({
    label: labelOf(option),
    description: option.description?.trim() || labelOf(option),
  }))
}

function labelOf(option: { value: string; label: string }): string {
  return option.label.trim() || option.value.trim() || 'Option'
}

function hint(field: FormField): string | undefined {
  if (field.type === 'string') return field.options ? undefined : FORMATS.get(field.format ?? '')
  if (field.type !== 'number' && field.type !== 'integer') return undefined
  const kind = field.type === 'integer' ? 'A whole number' : 'A number'
  const { minimum, maximum } = field
  if (minimum !== undefined && maximum !== undefined)
    return `${kind} from ${minimum} to ${maximum}.`
  if (minimum !== undefined) return `${kind}, ${minimum} or more.`
  if (maximum !== undefined) return `${kind}, ${maximum} or less.`
  return `${kind}.`
}

function defaultOf(field: FormField): string | undefined {
  const values = Array.isArray(field.default) ? field.default : [field.default]
  const shown = values.flatMap((value) => {
    if (typeof value === 'boolean') return value ? 'Yes' : 'No'
    const option = field.options?.find((one) => one.value === value)
    return option ? labelOf(option) : (value ?? [])
  })
  const words = shown.join(', ').trim()
  return words ? `Default: ${words}` : undefined
}

/** What the user gave, as the field takes it. Words that are no number go out as they are:
 *  OpenCode refuses them, and the question comes back with its reason. */
function valueOf(field: FormField, given: string[]): FormValue | undefined {
  const texts = given.map((text) => text.trim()).filter(Boolean)
  const [text] = texts
  if (text === undefined) return undefined
  if (field.type === 'external') return text === OPENED.label ? true : undefined
  if (field.type === 'boolean') return text === 'Yes'
  if (field.type === 'number' || field.type === 'integer') {
    return Number.isFinite(Number(text)) ? Number(text) : text
  }
  const value = (label: string) =>
    field.options?.find((option) => labelOf(option) === label)?.value ?? label
  return field.type === 'multiselect' ? texts.map(value) : value(texts.join(', '))
}
