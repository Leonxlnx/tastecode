import type { ReactNode } from 'react'
import { PRODUCT_NAME } from '../../product'
import type { Step } from './state'

export type StepAction = {
  label: string
  run: () => void
  disabled?: boolean
}

/** What a step says and offers; Onboarding.tsx draws it, in the chat box. */
export type StepView = {
  /** Between the braces. */
  word: string
  /** What the box asks. */
  asks: string
  body?: ReactNode
  /** What Send and Enter do; Send says it. */
  go: StepAction
  /** The quiet way past, where going on does something. */
  pass?: StepAction
}

export type StepMoves = {
  /** The next step; after the last one, finished. */
  next: () => void
  /** The step that is up, or going, and whether it is the last. */
  at: Step
  last: boolean
}

/** On to the next question, or into the app. */
export const onward = ({ next, last }: StepMoves, run = next): StepAction => ({
  label: last ? `Open ${PRODUCT_NAME}` : 'Next',
  run,
})

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`
