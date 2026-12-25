/**
 * Settings › Import chats: the chats Claude Code, Codex and the other agents saved on this
 * computer, chosen in the import picker (features/imports/ImportPicker.tsx: by agent, by
 * folder, by time or one by one). Each folder becomes a project; an imported chat is a normal
 * chat there, and its agent picks up its own session where it can (each source's line below
 * the list says which). The other agents' folders are only read.
 *
 * The first-start offer (features/imports/ImportOffer.tsx) opens this page.
 */
import { Heading } from '../Settings'
import { answerImportOffer } from '../features/imports/ImportOffer'
import { ImportPicker } from '../features/imports/ImportPicker'
import { offerOf, useImports } from '../features/imports/imports'

/** Something coming in: Schedules, two rows down, has the clock. */
export function ImportNavIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M8 2v7M5.25 6.5 8 9.25l2.75-2.75" />
      <path d="M2.25 9.75v1.5a2.5 2.5 0 0 0 2.5 2.5h6.5a2.5 2.5 0 0 0 2.5-2.5v-1.5" />
    </svg>
  )
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

const listOf = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

export function ImportChats() {
  const imports = useImports()
  const offer = offerOf(imports)

  // What carries over, in one line: which sources go on in their own session, which come in
  // as a copy that the next message hands to a new session.
  const goOn: string[] = []
  const copied: string[] = []
  for (const { source } of offer.sources) {
    const copy = offer.folders.some(({ chats }) =>
      chats.some((chat) => chat.source === source.id && chat.continuation === 'copy'),
    )
    ;(copy ? copied : goOn).push(source.name)
  }
  const carries = [
    goOn.length ? `${listOf(goOn)} chats pick up where they left off.` : '',
    copied.length ? `${listOf(copied)} chats come in as a copy.` : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      <Heading title="Import chats" />
      <ImportPicker onFinished={answerImportOffer} />
      {carries && <p className="yl-set__hint yl-set__hint--after">{carries}</p>}
      {offer.archived > 0 && (
        <p className="yl-set__hint yl-set__hint--after">
          {plural(offer.archived, 'archived chat')} {offer.archived === 1 ? 'is' : 'are'} left out
          {imports.sources.some((one) => one.workspace) ? ' of the individual picker' : ''}.
        </p>
      )}
    </>
  )
}
