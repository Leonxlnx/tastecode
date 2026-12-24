/**
 * A question card's answers as they're being given (chat/items.tsx, Question): the options
 * picked, and words of your own where the question takes them (`other`). The card keeps the
 * picks; the words typed and whether they're chosen are kept here, per question.
 *
 * Words of your own are chosen as TasteCode's classic card chose them: one more choice
 * after the options ("Something else"), which for a single choice puts the options down and
 * for a multiple choice goes with them; a question with no options takes only words. What's
 * sent is what the window sends a host: one string per question, the picks joined with ", "
 * and the words last.
 */
import type { ChatQuestion } from '@yolren/contracts'

/** Per question (by its text): the words typed, and whether they're the answer. */
export type Own = Record<string, { on: boolean; text: string }>

/** The question takes words only: there's nothing to pick. */
export const wordsOnly = (question: ChatQuestion) =>
  question.other === true && question.options.length === 0

/** Whether a question's typed words count: chosen, or the only way to answer it. */
export const ownChosen = (question: ChatQuestion, own: Own) =>
  question.other === true && (wordsOnly(question) || own[question.question]?.on === true)

/** One question's answer as a list: the options picked, then the words, if they count. */
export function valuesOf(
  question: ChatQuestion,
  picked: Record<string, string[]>,
  own: Own,
): string[] {
  const words = ownChosen(question, own) ? (own[question.question]?.text ?? '').trim() : ''
  const options = wordsOnly(question) ? [] : (picked[question.question] ?? [])
  // A single choice is one or the other: an option just picked wins over words chosen before.
  if (!question.multi && options.length > 0) return options.slice(0, 1)
  return words ? [...options, words] : options
}

/** The answers as a host takes them: by question, the picks and words joined with ", ";
    a question with none left out. */
export function answersOf(
  questions: ChatQuestion[],
  picked: Record<string, string[]>,
  own: Own,
): Record<string, string> {
  return Object.fromEntries(
    questions.flatMap((question) => {
      const values = valuesOf(question, picked, own)
      return values.length ? [[question.question, values.join(', ')]] : []
    }),
  )
}

/** Every question has an answer. */
export const answeredAll = (
  questions: ChatQuestion[],
  picked: Record<string, string[]>,
  own: Own,
) => questions.every((question) => valuesOf(question, picked, own).length > 0)

/** An option picked (by the question's text): for a single choice, the words of your own are
    put down (kept, in case they're chosen again). */
export function afterPick(question: string, multi: boolean, own: Own): Own {
  const was = own[question]
  if (multi || !was?.on) return own
  return { ...own, [question]: { ...was, on: false } }
}

/** The words of your own changed, or were chosen: for a single choice, chosen words put the
    options down. */
export function withOwn(
  question: ChatQuestion,
  next: { on: boolean; text: string },
  picked: Record<string, string[]>,
  own: Own,
): { picked: Record<string, string[]>; own: Own } {
  const drop = next.on && !question.multi && (picked[question.question] ?? []).length > 0
  return {
    picked: drop ? { ...picked, [question.question]: [] } : picked,
    own: { ...own, [question.question]: next },
  }
}

/** What the tray says to do: the card's own words, except where there's nothing to pick, or
    nothing any more, as your own words are the answer. */
export function trayWords(questions: ChatQuestion[], quick: boolean, own: Own): string {
  if (questions.every((one) => wordsOnly(one) || (quick && ownChosen(one, own))))
    return 'Write, then answer'
  return quick ? 'Pick one to answer' : 'Pick, then answer'
}
