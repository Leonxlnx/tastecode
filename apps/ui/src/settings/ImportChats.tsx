/**
 * Settings › Import chats: the chats Claude Code, Codex and the other agents saved on this
 * computer, folder by folder, each folder with a switch (all on at first), and one button that
 * brings in what is switched on. Each folder becomes a project; an imported chat is a normal
 * chat there, and its agent picks up its own session where it can (each source's line below
 * the list says which). The other agents' folders are only read. Progress shows while the
 * import runs on the server; what could not be read is named when it ends.
 *
 * The first-start offer (features/imports/ImportOffer.tsx) opens this page.
 */
import { useState } from 'react'
import { HistoryIcon, RunningIcon } from '../icons'
import { PRODUCT_NAME } from '../product'
import { Heading, Toggle } from '../Settings'
import { possessive } from '../possessive'
import {
  countsOf,
  offerOf,
  scanImports,
  startImport,
  useImports,
  type OfferFolder,
} from '../features/imports/imports'

export function ImportNavIcon() {
  return <HistoryIcon />
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

function detailOf({ folder, sources }: OfferFolder): string {
  const parts = [sources.map(({ source, count }) => `${count} ${source.name}`).join(' · ')]
  parts.push(folder.label)
  if (folder.missing) parts.push('Folder not found')
  else if (folder.isProject) parts.push('Already a project')
  return parts.join(' · ')
}

export function ImportChats() {
  const imports = useImports()
  const offer = offerOf(imports)
  // Folders switched off; everything else is in.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const job = imports.job
  const running = job?.state === 'running'
  const chosen = offer.folders.filter(({ folder }) => !off.has(folder.path))
  const count = chosen.reduce((sum, folder) => sum + folder.chats.length, 0)
  const failedSources = imports.sources.filter((source) => source.state === 'failed')
  const looking = !imports.known || imports.scanning

  const flip = (path: string, on: boolean) => {
    const next = new Set(off)
    if (on) next.delete(path)
    else next.add(path)
    setOff(next)
  }
  const all = (on: boolean) =>
    setOff(on ? new Set() : new Set(offer.folders.map(({ folder }) => folder.path)))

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
      <p className="yl-set__hint">
        Chats that coding agents saved on this computer. {PRODUCT_NAME} only reads them; nothing
        changes where they are. Each folder becomes a project.
      </p>

      {looking && (
        <p className="yl-set__note">
          <RunningIcon kind="chase" /> Looking for chats on this computer…
        </p>
      )}
      {failedSources.map((source) => (
        <p key={source.id} className="yl-set__note yl-set__note--error">
          {possessive(source.name)} chats could not be read.
        </p>
      ))}
      {imports.failed && <p className="yl-set__note yl-set__note--error">{imports.failed}</p>}

      {imports.known && offer.total === 0 && !running && (
        <p className="yl-set__note">
          {imports.scanning
            ? 'None found yet.'
            : // "Left" only once something was brought in; on a first start nothing ever was.
              imports.job || imports.chats.some((one) => one.imported)
              ? 'No chats left to bring in.'
              : 'No chats found on this computer.'}
        </p>
      )}

      {offer.total > 0 && (
        <>
          <div className="yl-set__sheet">
            <div className="yl-set__card">
              <Toggle
                label="All folders"
                detail={`${countsOf(offer.sources)} ${offer.total === 1 ? 'chat' : 'chats'} in ${plural(offer.folders.length, 'folder')}`}
                on={off.size === 0}
                onChange={all}
              />
              {offer.folders.map((one) => (
                <Toggle
                  key={one.folder.path}
                  label={one.folder.name}
                  detail={detailOf(one)}
                  on={!off.has(one.folder.path)}
                  onChange={(on) => flip(one.folder.path, on)}
                />
              ))}
            </div>
          </div>
          {carries.map((line) => (
            <p key={line.id} className="yl-set__hint yl-set__hint--after">
              {line.text}
            </p>
          ))}
          {offer.archived > 0 && (
            <p className="yl-set__hint yl-set__hint--after">
              {plural(offer.archived, 'archived chat')} {offer.archived === 1 ? 'is' : 'are'} left
              out.
            </p>
          )}
          <div className="yl-set__ask">
            <button
              className="yl-set__btn"
              data-ink=""
              disabled={running || looking || count === 0}
              onClick={() => startImport(chosen.flatMap(({ chats }) => chats.map(({ id }) => id)))}
            >
              Bring in {plural(count, 'chat')}
            </button>
            <button className="yl-set__btn" disabled={looking} onClick={scanImports}>
              Look again
            </button>
          </div>
        </>
      )}

      {job && (
        <div className="yl-set__sheet" aria-live="polite">
          {running ? (
            <div className="yl-limit">
              <div className="yl-limit__top">
                <span>Bringing in chats</span>
                <span className="yl-limit__value">
                  {job.done} of {job.total}
                </span>
              </div>
              <span
                className="yl-limit__track"
                role="progressbar"
                aria-label="Bringing in chats"
                aria-valuenow={job.done}
                aria-valuemin={0}
                aria-valuemax={job.total}
              >
                <span
                  className="yl-limit__fill"
                  style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }}
                />
              </span>
            </div>
          ) : (
            <p className="yl-set__note">
              Brought in {plural(job.imported, 'chat')}
              {job.projects.length > 0 ? `, in ${plural(job.projects.length, 'new project')}` : ''}.
            </p>
          )}
          {job.failed > 0 && (
            <p className="yl-set__note yl-set__note--error">
              {plural(job.failed, 'chat')} could not be read
              {job.failedChats?.length
                ? `: ${job.failedChats.map((one) => one.title).join(', ')}${job.failed > job.failedChats.length ? ' and more' : ''}`
                : ''}
              .
            </p>
          )}
        </div>
      )}
    </>
  )
}
