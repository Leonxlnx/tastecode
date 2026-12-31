import type { JsonRpcValue } from '@harness/proc'
import type { UserInputQuestion } from '@harness/contracts'
import { z } from 'zod'

/**
 * A question an agent asks as a form (`elicitation/create`, ACP v1): a flat object whose
 * fields are words, numbers, a yes or no, or a choice. The app asks it as it asks every
 * agent's question, and the answer goes back in the types the form names.
 */

const ChoiceSchema = z.object({
  const: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
})

const FieldSchema = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  enum: z.array(z.string()).optional(),
  /** The older way to name the values of `enum`. */
  enumNames: z.array(z.string()).optional(),
  oneOf: z.array(ChoiceSchema).optional(),
  items: z
    .object({
      enum: z.array(z.string()).optional(),
      anyOf: z.array(ChoiceSchema).optional(),
      oneOf: z.array(ChoiceSchema).optional(),
    })
    .optional(),
  default: z.unknown().optional(),
})
type Field = z.infer<typeof FieldSchema>

export const FormRequestSchema = z.object({
  sessionId: z.string().nullish(),
  toolCallId: z.string().nullish(),
  mode: z.literal('form'),
  message: z.string(),
  requestedSchema: z.object({
    properties: z.record(z.string(), z.unknown()).nullish(),
    required: z.array(z.string()).nullish(),
  }),
})
export type FormRequest = z.infer<typeof FormRequestSchema>

type Value = string | number | boolean | string[]

export type FormQuestion = {
  question: UserInputQuestion
  /** The field its answer goes to; none for a form that only asks to go on. */
  key?: string
  required: boolean
  /** The value of the words that were chosen or written; nothing where they fit no value. */
  read: (words: string[]) => Value | undefined
}

export type FormAnswer =
  { action: 'accept'; content: Record<string, Value> } | { action: 'decline' }

const LEAVE_EMPTY = 'Leave empty'
const GO_ON = 'Continue'

type Choice = { value: string; label: string; description?: string | undefined }

function choicesOf(field: Field): Choice[] | undefined {
  const named = field.oneOf ?? field.items?.anyOf ?? field.items?.oneOf
  if (named)
    return named.map((one) => ({
      value: one.const,
      label: one.title?.trim() || one.const,
      description: one.description?.trim(),
    }))
  const values = field.enum ?? field.items?.enum
  return values?.map((value, index) => ({
    value,
    label: field.enumNames?.[index]?.trim() || value,
  }))
}

function numberOf(words: string, whole: boolean): number | undefined {
  const value = words ? Number(words) : NaN
  return Number.isFinite(value) && (!whole || Number.isInteger(value)) ? value : undefined
}

/** What one field asks; nothing where the app cannot ask for its kind. */
function asked(
  field: Field,
): { choices?: Choice[]; multi?: true; read: FormQuestion['read'] } | undefined {
  const choices = choicesOf(field)
  if (choices) {
    if (choices.length === 0) return undefined
    const valueOf = (label: string) => choices.find((one) => one.label === label)?.value
    if (field.type === 'array')
      return {
        choices,
        multi: true,
        read: (words) => {
          const values = words.flatMap((one) => valueOf(one) ?? [])
          return values.length > 0 ? values : undefined
        },
      }
    return { choices, read: ([word = '']) => valueOf(word) }
  }
  switch (field.type ?? 'string') {
    case 'boolean':
      return {
        choices: [
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ],
        read: ([word]) => (word === 'Yes' ? true : word === 'No' ? false : undefined),
      }
    case 'number':
    case 'integer':
      return { read: ([word = '']) => numberOf(word.trim(), field.type === 'integer') }
    case 'string':
      return { read: (words) => words.join(', ').trim() || undefined }
    default:
      return undefined
  }
}

/** The questions of a form; none where a field it needs cannot be asked. */
export function formQuestions(request: FormRequest): FormQuestion[] {
  const message = request.message.trim()
  const fields = Object.entries(request.requestedSchema.properties ?? {})
  // Only "is this right?": the answer is that the person goes on, or doesn't.
  if (fields.length === 0)
    return message
      ? [
          {
            required: true,
            read: ([word]) => (word === GO_ON ? true : undefined),
            question: {
              id: 'continue',
              header: 'Question',
              question: message,
              allowOther: false,
              secret: false,
              options: [
                { label: GO_ON, description: GO_ON },
                { label: 'Stop', description: 'Stop' },
              ],
            },
          },
        ]
      : []
  const required = new Set(request.requestedSchema.required ?? [])
  const questions: FormQuestion[] = []
  for (const [key, raw] of fields) {
    const field = FieldSchema.safeParse(raw).data
    const ask = field && asked(field)
    if (!ask) {
      if (required.has(key)) return []
      continue
    }
    const name = field.title?.trim() || key
    const told = field.description?.trim() || name
    // The app keeps the answers by the words of the question.
    const says = questions.some((one) => one.question.question === told) ? `${told} (${key})` : told
    // What the whole form is about stands over its first question.
    const first = questions.length === 0 && message
    const text = !first
      ? says
      : fields.length === 1
        ? message
        : `${/[.:!?]$/.test(message) ? message : `${message}.`} ${says}`
    const needed = required.has(key)
    const options = (ask.choices ?? []).map((one) => ({
      label: one.label,
      description: one.description || (one.value === field.default ? 'Suggested' : one.label),
    }))
    if (!needed) options.push({ label: LEAVE_EMPTY, description: LEAVE_EMPTY })
    questions.push({
      key,
      required: needed,
      read: ask.read,
      question: {
        id: key,
        header: name,
        question: text,
        allowOther: !ask.choices,
        secret: false,
        ...(ask.multi ? { multiSelect: true } : {}),
        options: options.length > 0 ? options : null,
      },
    })
  }
  return questions
}

/** The agent's answer; a form without what it needs counts as declined, never as accepted. */
export function formAnswer(
  questions: readonly FormQuestion[],
  answers: Record<string, string[]>,
): FormAnswer & JsonRpcValue {
  const content: Record<string, Value> = {}
  for (const { key, question, required, read } of questions) {
    const words = (answers[question.id] ?? []).map((one) => one.trim()).filter(Boolean)
    const value = words.includes(LEAVE_EMPTY) && !required ? undefined : read(words)
    if (value === undefined) {
      if (required) return { action: 'decline' }
      continue
    }
    if (key !== undefined) content[key] = value
  }
  // Nothing was answered at all: the question was skipped.
  if (Object.values(answers).every((words) => words.length === 0)) return { action: 'decline' }
  return { action: 'accept', content }
}
