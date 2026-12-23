/**
 * Deleting a chat whose private checkout holds work nobody committed (TasteCode's, the
 * classic client's CheckoutDiscardDialog): the chat list's own "Delete chat…" question,
 * asked in place as ever, says so when that's the case, and its verb throws the work away
 * with the checkout before the chat goes. Nothing is discarded without that answer: the
 * engine refuses to delete such a chat otherwise.
 *
 * `useDiscard(chat)` is given the chat whose menu is open. It asks the engine about its
 * checkout at once, so the question reads right by the time it's opened. Its `confirm` is
 * the question to ask instead of the list's own (undefined when the list's own is right);
 * `guard(done)` runs from the question's verb: it deletes (`done`) straight away when there's
 * nothing to lose, throws the work away first when the person was told, and, if the answer
 * wasn't in yet and there is work to lose, only changes the question, to be answered again.
 */
import { useEffect, useState } from 'react'
import { checkoutOf, discardCheckout, real } from '../features/git/where'

type Known = {
  chat: string
  dirty: boolean
  /** Git could not say whether there is any. */
  unchecked?: boolean
  busy: boolean
  error?: string
}

/** The words, for the owner to review. */
export const DISCARD_WORDS = {
  // The chat menu is 184px wide (his): a short line, and the list's own verb, so Cancel and
  // the verb keep their room. The chat's header names the checkout's branch.
  detail: 'Its own checkout has changes nobody committed. They go with it.',
  unchecked: 'Its own checkout couldn’t be checked for changes. Any in it go too.',
  verb: 'Delete',
  busy: 'Deleting…',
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
          busy: false,
        })
    })
    return () => {
      live = false
    }
  }, [chat])

  const mine = known && known.chat === chat ? known : null
  const confirm = mine?.dirty
    ? {
        detail: mine.error ?? (mine.unchecked ? DISCARD_WORDS.unchecked : DISCARD_WORDS.detail),
        verb: DISCARD_WORDS.verb,
        busy: mine.busy ? DISCARD_WORDS.busy : undefined,
      }
    : undefined

  const guard = (done: () => void) => {
    if (!chat || !real() || mine?.dirty === false) return done()
    if (mine?.dirty) {
      if (mine.busy) return
      setKnown({ chat, dirty: true, busy: true })
      void discardCheckout(chat).then((result) => {
        if (result.ok) return done()
        setKnown({
          chat,
          dirty: true,
          busy: false,
          ...(result.error ? { error: result.error } : {}),
        })
      })
      return
    }
    // Asked before the answer came: ask again, and delete only if nothing would be lost.
    void checkoutOf(chat).then((state) => {
      if (state.isolated && state.uncommitted)
        setKnown({ chat, dirty: true, unchecked: state.unchecked, busy: false })
      else done()
    })
  }

  return { confirm, guard }
}
