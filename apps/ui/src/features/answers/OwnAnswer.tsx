/**
 * Words of your own for a question that takes them (chat/items.tsx, Question). After the
 * options, one more: "Something else", its mark like theirs; picked, a field folds open under
 * it at the labels' start, and you're in it. A question with no options has the field
 * alone, open, under the question. A secret one (a password, a key) is typed hidden. Enter
 * answers, once there's an answer to give.
 *
 * The row is the card's own option row (.yl-q__opt) and the field New project's
 * (.yl-np__field), folding as everything folds (.yl-acc). Styles: styles/features/answers.css.
 */
import { useLayoutEffect, useRef } from 'react'
import type { ChatQuestion } from '@yolren/contracts'
import '../../styles/features/answers.css'
import { ownChosen, wordsOnly, type Own } from './answers'

export function OwnAnswer({
  question,
  own,
  onChange,
  onEnter,
}: {
  question: ChatQuestion
  own: Own
  onChange: (next: { on: boolean; text: string }) => void
  /** Enter in the field. */
  onEnter: () => void
}) {
  const alone = wordsOnly(question)
  const open = ownChosen(question, own)
  const text = own[question.question]?.text ?? ''
  const input = useRef<HTMLInputElement>(null)
  // Picked: you're in the field (not when a question with only a field turns up: the chat
  // box keeps you).
  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    if (open && !wasOpen.current) input.current?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open])
  return (
    <>
      {!alone && (
        <button
          className="yl-q__opt yl-hov"
          aria-pressed={open}
          onClick={() => onChange({ on: question.multi ? !open : true, text })}
        >
          <span className="yl-q__mark" data-multi={question.multi || undefined} aria-hidden />
          <span className="yl-q__label">Something else</span>
        </button>
      )}
      <div
        className="yl-acc f-answers-own"
        data-open={open || undefined}
        data-alone={alone || undefined}
        inert={!open}
      >
        <div className="yl-acc__inner">
          <label className="yl-np__field f-answers-field">
            <input
              ref={input}
              className="yl-np__input"
              type={question.secret ? 'password' : 'text'}
              value={text}
              placeholder="Your answer"
              aria-label={`Your answer: ${question.question}`}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => onChange({ on: true, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                onEnter()
              }}
            />
          </label>
        </div>
      </div>
    </>
  )
}
