/** The chats other agents saved here (features/imports): the picker is the step, its Import the
    step's button. Nothing is brought in by itself. */
import { useState } from 'react'
import { answerImportOffer } from '../imports/ImportOffer'
import { ImportPicker, type PickerActions } from '../imports/ImportPicker'
import { foundNone, stillLooking, useImports } from '../imports/imports'
import { Looking, useSignedIn } from './AgentsStep'
import { onward, type StepMoves, type StepView } from './view'

/** What the box has room for under its line and the picker's head (onboard.css). */
const LIST_HEIGHT = 164

/** Whether there is anything to ask: once the search is through and found nothing, there isn't. */
export function useChatsFound(): boolean {
  const imports = useImports()
  return !foundNone(imports) || imports.job !== undefined
}

export function useChatsStep(moves: StepMoves): StepView {
  const imports = useImports()
  const { signed } = useSignedIn()
  const [actions, setActions] = useState<PickerActions | null>(null)
  const leave = () => {
    answerImportOffer()
    moves.next()
  }
  const go = onward(moves, leave)
  const said = { word: 'Chats', asks: 'Bring your old chats along?' }
  if (stillLooking(imports) && !actions) return { ...said, body: <Looking />, go }
  const running = imports.job?.state === 'running'
  const body = (
    <ImportPicker
      prefer={signed.map((choice) => choice.id)}
      surface="bare"
      listHeight={LIST_HEIGHT}
      onActions={setActions}
      onFinished={() => answerImportOffer()}
    />
  )
  // While chats come in the server goes on with them: nobody has to wait here for hundreds.
  if (!actions || actions.done || running) return { ...said, body, go }
  return {
    ...said,
    body,
    // With nothing chosen there is nothing to bring, and Send goes on.
    ...(actions.disabled
      ? { go }
      : {
          go: { label: actions.label, run: actions.bring },
          pass: { label: 'Not now', run: leave },
        }),
  }
}
