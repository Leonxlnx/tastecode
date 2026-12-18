/**
 * A small stand-in for the import picker (features/imports/ImportPicker.tsx, built beside this
 * flow) with the same props, so that the first start's chats step (steps.tsx) swaps to the real
 * one by changing its import line. It chooses by agent only: a switch per agent, a running
 * total, Bring in, the progress and the done state. Nothing is brought in until Bring in.
 */
import { useEffect, useRef, useState } from 'react'
import type { ImportJob } from '@yolren/contracts'
import { logoFor } from '../../agents'
import { ProviderLogo } from '../../ProviderLogo'
import { offerOf, startImport, useImports } from '../imports/imports'

export type ImportPreset = 'recent' | 'none' | 'all'

export type ImportPickerProps = {
  preset?: ImportPreset
  onSkip?: () => void
  skipLabel?: string
  onFinished?: (job: ImportJob) => void
  listHeight?: number
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

export function ImportPicker({
  preset: presetIn,
  onSkip,
  skipLabel: skipIn,
  onFinished,
}: ImportPickerProps) {
  const preset = presetIn ?? 'all'
  const skipLabel = skipIn ?? 'Not now'
  const imports = useImports()
  const offer = offerOf(imports)
  const [off, setOff] = useState<ReadonlySet<string>>(() =>
    preset === 'none' ? new Set(offer.sources.map((one) => one.source.id)) : new Set(),
  )
  const [started, setStarted] = useState(false)
  const told = useRef<ImportJob | undefined>(undefined)
  const job = started || imports.job?.state === 'running' ? imports.job : undefined
  useEffect(() => {
    if (job?.state !== 'finished' || told.current === job) return
    told.current = job
    onFinished?.(job)
  })

  if (job?.state === 'running')
    return (
      <div className="yl-limit f-onboard__picker" aria-live="polite">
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
    )
  if (job?.state === 'finished')
    return (
      <p className="f-onboard__total" role="status">
        Brought in {plural(job.imported, 'chat')}
        {job.failed > 0 ? `; ${plural(job.failed, 'chat')} could not be read` : ''}.
      </p>
    )

  const chats = offer.folders
    .flatMap((folder) => folder.chats)
    .filter((chat) => !off.has(chat.source))
  const projects = new Set(chats.map((chat) => chat.folder)).size
  const flip = (id: string) => {
    const next = new Set(off)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setOff(next)
  }
  return (
    <div className="f-onboard__picker">
      <div className="f-onboard__list">
        {offer.sources.map((source) => {
          const on = !off.has(source.source.id)
          return (
            <button
              key={source.source.id}
              className="f-onboard__row f-onboard__pick"
              role="switch"
              aria-checked={on}
              onClick={() => flip(source.source.id)}
            >
              <span className="yl-set__icon">
                <ProviderLogo src={logoFor({ id: source.source.agent ?? source.source.id })} />
              </span>
              <span className="yl-set__words">
                <span className="yl-set__label">{source.source.name}</span>
                <span className="yl-set__about">{plural(source.count, 'chat')}</span>
              </span>
              <span className="yl-switch" data-on={on || undefined} aria-hidden />
            </button>
          )
        })}
      </div>
      <div className="f-onboard__foot">
        <p className="f-onboard__total">
          {plural(chats.length, 'chat')} from {plural(projects, 'project')}
        </p>
        <span className="f-onboard__dots" />
        {onSkip && (
          <button className="f-onboard__skip" onClick={onSkip}>
            {skipLabel}
          </button>
        )}
        <button
          className="f-onboard__go"
          data-primary=""
          disabled={chats.length === 0}
          onClick={() => {
            setStarted(true)
            startImport(chats.map((chat) => chat.id))
          }}
        >
          Bring in
        </button>
      </div>
    </div>
  )
}
