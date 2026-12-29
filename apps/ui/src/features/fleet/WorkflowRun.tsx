/**
 * Runs a plan once, by hand: the commit it starts from and the edits made since, read as this
 * opens, with a tick for each file that goes along. Edits to files git knows are ticked; new
 * files are not, and files that are never sent are named under them. Nothing leaves this
 * computer before Run, and every step gets the same copy.
 */
import type { FleetAnswer, FleetPlan } from '@harness/contracts'
import { useEffect, useRef, useState } from 'react'
import { RunningIcon } from '../../icons'
import { ChevronIcon } from '../../pages/NavIcons'
import { fleetAction } from './store'
import { threadOfChat } from './WorkflowThread'
import { MOST_FILES, reasonOf, shortBase } from './WorkflowPlan'

type Scan = NonNullable<FleetAnswer['scan']>

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`

/** Key it by project: what was ticked is one project's. */
export function WorkflowRun({
  projectPath,
  plan,
  chat,
  onStarted,
}: {
  projectPath: string
  /** What to run; a string says why it can't run yet. */
  plan: FleetPlan | string
  /** The chat it's run from, by this window's id. */
  chat?: string | undefined
  onStarted: () => void
}) {
  const [scan, setScan] = useState<Scan | null>(null)
  const [reads, setReads] = useState(0)
  const [reading, setReading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  // Only what differs from the start is kept, so reading the folder again keeps your ticks.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    let live = true
    setReading(true)
    fleetAction({ op: 'scan', projectPath })
      .then(
        (answer) => {
          if (!live) return
          setScan(answer.scan ?? null)
          setFailed(answer.scan ? null : 'This project’s files could not be read.')
        },
        (error: unknown) => {
          if (!live) return
          setScan(null)
          setFailed(reasonOf(error))
        },
      )
      .finally(() => live && setReading(false))
    return () => {
      live = false
    }
  }, [projectPath, reads])

  const chosen = scan
    ? [
        ...scan.tracked.filter((file) => !flipped.has(file)),
        ...scan.untracked.filter((file) => flipped.has(file)),
      ]
    : []
  const tooMany = chosen.length > MOST_FILES
  const why = typeof plan === 'string' ? plan : null

  // One press is one run: the same request sent again after an error (its answer may only have
  // been lost) keeps its id, and anything else gets a new one.
  const last = useRef<{ request: string; id: string } | null>(null)
  const run = () => {
    if (!scan || typeof plan === 'string' || tooMany || busy || reading) return
    const threadId = chat === undefined ? undefined : threadOfChat(chat)
    const action = {
      op: 'start' as const,
      plan,
      files: chosen,
      base: scan.base,
      ...(threadId === undefined ? {} : { threadId }),
    }
    const request = JSON.stringify(action)
    if (last.current?.request !== request) last.current = { request, id: crypto.randomUUID() }
    setBusy(true)
    setFailed(null)
    fleetAction({ ...action, requestId: last.current.id }).then(
      () => {
        last.current = null
        setBusy(false)
        onStarted()
      },
      (error: unknown) => {
        setBusy(false)
        setFailed(reasonOf(error))
      },
    )
  }

  const flip = (paths: readonly string[], on: boolean, startsOn: boolean) =>
    setFlipped((was) => {
      const next = new Set(was)
      for (const path of paths) {
        if (on === startsOn) next.delete(path)
        else next.add(path)
      }
      return next
    })

  return (
    <div className="f-flow-run" role="group" aria-label="What is sent">
      <div className="yl-set__ask f-flow-wrap">
        <span>
          {reading && !scan
            ? 'Looking at your changes…'
            : scan
              ? scan.tracked.length + scan.untracked.length === 0
                ? `Runs on commit ${shortBase(scan.base)}. No edits since.`
                : `Runs on commit ${shortBase(scan.base)} and the edits ticked here.`
              : 'Your changes could not be read.'}
        </span>
        <button
          type="button"
          className="yl-set__btn"
          disabled={reading || busy}
          onClick={() => setReads(reads + 1)}
        >
          {reading && <RunningIcon kind="chase" />}
          Look again
        </button>
      </div>
      {scan && (
        <>
          <Files
            title="Edited"
            paths={scan.tracked}
            isOn={(path) => !flipped.has(path)}
            disabled={busy}
            onFlip={(paths, on) => flip(paths, on, true)}
          />
          <Files
            title="New, sent only if ticked"
            paths={scan.untracked}
            isOn={(path) => flipped.has(path)}
            disabled={busy}
            onFlip={(paths, on) => flip(paths, on, false)}
          />
          {scan.excluded.length > 0 && (
            <details className="f-flow-left">
              <summary>
                {files(scan.excluded.length)} never sent
                <ChevronIcon className="yl-dd__chevron" />
              </summary>
              <ul className="f-flow-files">
                {scan.excluded.map((path) => (
                  <li key={path} className="f-flow-file" title={path}>
                    <span>{path}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {(failed ?? (tooMany ? `At most ${MOST_FILES} files can go along.` : null)) && (
        <p className="yl-set__note yl-set__note--error" role="alert">
          {failed ?? `At most ${MOST_FILES} files can go along.`}
        </p>
      )}
      <div className="yl-set__form-row yl-set__form-row--foot">
        <span className="yl-set__about">
          {why ?? 'Nothing is sent until you press Run. Your files here are never changed.'}
        </span>
        <button
          type="button"
          className="yl-set__btn yl-set__submit"
          data-ink=""
          disabled={!scan || why !== null || tooMany || busy || reading}
          onClick={run}
        >
          {busy && <RunningIcon kind="chase" />}
          {chosen.length > 0 ? `Run with ${files(chosen.length)}` : 'Run'}
        </button>
      </div>
    </div>
  )
}

function Files({
  title,
  paths,
  isOn,
  disabled,
  onFlip,
}: {
  title: string
  paths: readonly string[]
  isOn: (path: string) => boolean
  disabled: boolean
  onFlip: (paths: readonly string[], on: boolean) => void
}) {
  if (paths.length === 0) return null
  const all = paths.every(isOn)
  return (
    <div role="group" aria-label={title}>
      <div className="yl-set__ask">
        <span className="f-flow-quiet">
          {title} ({paths.length})
        </span>
        {paths.length > 1 && (
          <button
            type="button"
            className="yl-set__btn"
            disabled={disabled}
            onClick={() => onFlip(paths, !all)}
          >
            {all ? 'Untick all' : 'Tick all'}
          </button>
        )}
      </div>
      <ul className="f-flow-files">
        {paths.map((path) => (
          <li key={path}>
            <label className="f-flow-file" title={path}>
              <input
                type="checkbox"
                checked={isOn(path)}
                disabled={disabled}
                onChange={(e) => onFlip([path], e.target.checked)}
              />
              <span>{path}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
