/**
 * Deleting a chat whose private checkout holds work nobody committed (TasteCode's, the
 * classic client's CheckoutDiscardDialog): the chat list's own "Delete chat" question,
 * asked in place as ever, says so when that's the case. The work goes with the chat, once its
 * Undo is over (features/sidebar/deleting.ts), and never without that answer: the engine
 * refuses to delete such a chat otherwise.
 *
 * `useDiscard(chat)` is given the chat whose menu is open. It asks the engine about its
 * checkout at once, so the question reads right by the time it's opened. Its `confirm` is
 * the question to ask instead of the list's own (undefined when the list's own is right);
 * `guard(done)` runs from the question's verb: it deletes (`done`) straight away, and says whether
 * the person was told that work goes too. If the answer wasn't in yet and there is work to lose,
 * it only changes the question, to be answered again.
 */
import { useEffect, useState } from 'react'
import { checkoutOf, real } from '../features/git/where'

type Known = {
  chat: string
  dirty: boolean
  /** Git could not say whether there is any. */
  unchecked?: boolean
}

/** The words, for the owner to review. */
export const DISCARD_WORDS = {
  // The chat menu is 184px wide (his): a short line, and the list's own verb, so Cancel and
  // the verb keep their room. The chat's header names the checkout's branch.
  detail: 'Its own checkout has changes nobody committed. They go with it.',
  unchecked: 'Its own checkout couldn’t be checked for changes. Any in it go too.',
  verb: 'Delete',
} as const

export function useDiscard(chat: string | null) {
  const [known, setKnown] = useState<Known | null>(null)

  useEffect(() => {
    if (!chat || !real()) return
    let live = true
    void checkoutOf(chat).then((state) => {
      if (live)
        setKnown({
          chat,
          dirty: state.isolated && state.uncommitted,
          unchecked: state.unchecked,
        })
    })
    return () => {
      live = false
    }
  }, [chat])

  const mine = known && known.chat === chat ? known : null
  const confirm = mine?.dirty
    ? {
        detail: mine.unchecked ? DISCARD_WORDS.unchecked : DISCARD_WORDS.detail,
        verb: DISCARD_WORDS.verb,
      }
    : undefined

  const guard = (done: (discard: boolean) => void) => {
    if (!chat || !real() || mine) return done(mine?.dirty === true)
    // Asked before the answer came: ask again, and delete only if nothing would be lost.
    void checkoutOf(chat).then((state) => {
      if (state.isolated && state.uncommitted)
        setKnown({ chat, dirty: true, unchecked: state.unchecked })
      else done(false)
    })
  }

  return { confirm, guard }
}
