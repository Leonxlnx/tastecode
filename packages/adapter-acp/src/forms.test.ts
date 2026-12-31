import { describe, expect, it } from 'vitest'
import { formAnswer, formQuestions, type FormRequest } from './forms.js'

const form = (
  properties: Record<string, unknown>,
  required: string[] = [],
  message = 'Set up the project',
): FormRequest => ({ mode: 'form', message, requestedSchema: { properties, required } })

const SETUP = form(
  {
    name: { type: 'string', title: 'Name', description: 'What is it called?' },
    kind: {
      type: 'string',
      title: 'Kind',
      oneOf: [
        { const: 'app', title: 'An app' },
        { const: 'lib', title: 'A library' },
      ],
      default: 'app',
    },
    port: { type: 'integer', title: 'Port' },
    tests: { type: 'boolean', title: 'With tests?' },
    tools: { type: 'array', title: 'Tools', items: { type: 'string', enum: ['lint', 'types'] } },
  },
  ['name', 'kind', 'port'],
)

describe('formQuestions', () => {
  it('asks every field in its own words, what the form is for over the first', () => {
    const questions = formQuestions(SETUP).map(({ question }) => question)
    expect(questions.map((one) => one.question)).toEqual([
      'Set up the project. What is it called?',
      'Kind',
      'Port',
      'With tests?',
      'Tools',
    ])
    expect(questions.map((one) => one.options?.map(({ label }) => label) ?? null)).toEqual([
      null,
      ['An app', 'A library'],
      null,
      ['Yes', 'No', 'Leave empty'],
      ['lint', 'types', 'Leave empty'],
    ])
    expect(questions[1]!.options![0]!.description).toBe('Suggested')
    expect(questions[4]!.multiSelect).toBe(true)
  })

  it('asks a form without fields as a yes or no', () => {
    const questions = formQuestions(form({}, [], 'Delete the branch?'))
    expect(questions[0]!.question.options?.map(({ label }) => label)).toEqual(['Continue', 'Stop'])
    expect(formAnswer(questions, { continue: ['Continue'] })).toEqual({
      action: 'accept',
      content: {},
    })
    expect(formAnswer(questions, { continue: ['Stop'] })).toEqual({ action: 'decline' })
  })

  it('asks nothing where a field the form needs is of a kind it cannot ask', () => {
    const nested = { place: { type: 'object' }, name: { type: 'string' } }
    expect(formQuestions(form(nested, ['place']))).toEqual([])
    expect(formQuestions(form(nested)).map(({ key }) => key)).toEqual(['name'])
  })

  it('keeps two fields of the same words apart', () => {
    const questions = formQuestions(
      form({ a: { type: 'string' }, from: { title: 'Day' }, to: { title: 'Day' } }),
    )
    expect(new Set(questions.map(({ question }) => question.question)).size).toBe(3)
  })
})

describe('formAnswer', () => {
  const questions = formQuestions(SETUP)

  it('gives back the values the form names, in their types', () => {
    expect(
      formAnswer(questions, {
        name: [' Harbour '],
        kind: ['A library'],
        port: ['8080'],
        tests: ['No'],
        tools: ['lint', 'types'],
      }),
    ).toEqual({
      action: 'accept',
      content: { name: 'Harbour', kind: 'lib', port: 8080, tests: false, tools: ['lint', 'types'] },
    })
  })

  it('leaves out what was left empty, and declines without what it needs', () => {
    const given = { name: ['Harbour'], kind: ['An app'], port: ['80'], tests: ['Leave empty'] }
    expect(formAnswer(questions, given)).toEqual({
      action: 'accept',
      content: { name: 'Harbour', kind: 'app', port: 80 },
    })
    expect(formAnswer(questions, { ...given, port: ['many'] })).toEqual({ action: 'decline' })
    expect(formAnswer(questions, {})).toEqual({ action: 'decline' })
  })
})
