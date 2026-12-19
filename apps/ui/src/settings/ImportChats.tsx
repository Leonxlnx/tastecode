/**
 * Settings › Import chats: the chats Claude Code, Codex and the other agents saved on this
 * computer, chosen in the import picker (features/imports/ImportPicker.tsx: by agent, by
 * folder, by time or one by one). Each folder becomes a project; an imported chat is a normal
 * chat there, and its agent picks up its own session where it can (each source's line below
 * the list says which). The other agents' folders are only read.
 *
 * The first-start offer (features/imports/ImportOffer.tsx) opens this page.
 */
import { HistoryIcon } from '../icons'
import { Heading } from '../Settings'
import { ImportPicker } from '../features/imports/ImportPicker'
import { offerOf, useImports } from '../features/imports/imports'

export function ImportNavIcon() {
  return <HistoryIcon />
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

export function ImportChats() {
  const imports = useImports()
  const offer = offerOf(imports)

  // What carries over, by source, for the sources in the list.
  const carries = offer.sources.map(({ source }) => {
    const copied = offer.folders.some(({ chats }) =>
      chats.some((chat) => chat.source === source.id && chat.continuation === 'copy'),
    )
    return {
      id: source.id,
      text: copied
        ? `${source.name}: the messages come in as a copy. Your next message starts a new ${source.name} session that is given the conversation.`
        : `${source.name}: the messages come in, and your next message goes on in the same ${source.name} session.`,
    }
  })

  return (
    <>
      <Heading title="Import chats" />
      <ImportPicker />
      {carries.map((line) => (
        <p key={line.id} className="yl-set__hint yl-set__hint--after">
          {line.text}
        </p>
      ))}
      {offer.archived > 0 && (
        <p className="yl-set__hint yl-set__hint--after">
          {plural(offer.archived, 'archived chat')} {offer.archived === 1 ? 'is' : 'are'} left out.
        </p>
      )}
    </>
  )
}
