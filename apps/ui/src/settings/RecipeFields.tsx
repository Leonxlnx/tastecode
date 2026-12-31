/** What the forms for a check or an agent have in common (DevicesShare.tsx, HeadlessForm.tsx): which of
    the two it is, the command of a check, and how long a run may take. */
import type { FleetRecipe } from '@harness/contracts'
import { Command, KIND_NAME } from './DevicesParts'
import { Line } from './Form'
import { Choose, Pick } from './parts'

/** What the server's contract takes (FleetShareSchema). */
const MOST_ARGS = 64
const LONGEST_ARG = 2048

/**
 * The program and its arguments, as they are typed into one line. Spaces part them, and quotes keep
 * together what has some in it. Nothing else has a meaning: no shell ever sees the line, so a pipe or
 * a variable is a word like any other. `open`: a quote was begun and not ended.
 */
export function wordsOf(line: string): { words: string[]; open: boolean } {
  const words: string[] = []
  let word: string | null = null
  let quote = ''
  for (const sign of line) {
    if (quote) {
      if (sign === quote) quote = ''
      else word += sign
    } else if (sign === '"' || sign === "'") {
      quote = sign
      word ??= ''
    } else if (/\s/.test(sign)) {
      if (word !== null) words.push(word)
      word = null
    } else word = (word ?? '') + sign
  }
  if (word !== null) words.push(word)
  return { words, open: quote !== '' }
}

/** What a check runs, once its line is whole. */
export function checkRecipe(line: string): Extract<FleetRecipe, { kind: 'check' }> | null {
  const { words, open } = wordsOf(line)
  const [executable, ...args] = words
  if (open || !executable || args.length > MOST_ARGS) return null
  return args.every((one) => one.length <= LONGEST_ARG) ? { kind: 'check', executable, args } : null
}

/** What means something to a shell, and nothing here. */
const FOR_A_SHELL = /[|<>;`]|&&|\$[\w({]|%\w+%/

export function CommandLine({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const { words, open } = wordsOf(value)
  const [executable = '', ...args] = words
  return (
    <Line
      label="Command"
      value={value}
      placeholder="pnpm test --run"
      mono
      focus
      hint={
        open ? (
          'A quote is still open.'
        ) : args.length > MOST_ARGS ? (
          `At most ${MOST_ARGS} arguments.`
        ) : FOR_A_SHELL.test(value) ? (
          'No shell reads it: pipes, && and variables are passed on as plain words.'
        ) : /["']/.test(value) && executable ? (
          <Command executable={executable} args={args} />
        ) : undefined
      }
      onChange={onChange}
    />
  )
}

export function KindChoice({
  value,
  onChange,
}: {
  value: FleetRecipe['kind']
  onChange: (kind: FleetRecipe['kind']) => void
}) {
  return (
    <Choose
      label="Kind"
      value={value}
      options={[
        { id: 'check', label: KIND_NAME.check },
        { id: 'agent', label: KIND_NAME.agent },
      ]}
      onChange={onChange}
    />
  )
}

/** Up to three hours, as the server takes it. */
const MINUTES = [5, 10, 15, 30, 45, 60, 90, 120, 180]

export function MinutesPick({
  value,
  onChange,
}: {
  value: number
  onChange: (minutes: number) => void
}) {
  return (
    <Pick
      label="Time limit"
      value={String(value)}
      options={MINUTES.map((one) => ({ id: String(one), label: `${one} min` }))}
      width={130}
      onChange={(id) => onChange(Number(id))}
    />
  )
}
