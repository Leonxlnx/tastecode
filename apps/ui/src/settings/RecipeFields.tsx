/** What the forms for a check or an agent have in common (DevicesShare.tsx, HeadlessForm.tsx): which of
    the two it is, the command of a check, and how long a run may take. */
import type { FleetRecipe } from '@harness/contracts'
import { MOST_ARGS, wordsOf } from './commandWords'
import { Command, KIND_NAME } from './DevicesParts'
import { Line } from './Form'
import { Choose, Pick } from './parts'

/** What means something to a shell, and nothing here. In quotes it was meant as a word. */
const FOR_A_SHELL = /[|<>;`]|&&|\$[\w({]|%\w+%/
const QUOTED = /"[^"]*"|'[^']*'/g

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
        ) : FOR_A_SHELL.test(value.replace(QUOTED, '')) ? (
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
