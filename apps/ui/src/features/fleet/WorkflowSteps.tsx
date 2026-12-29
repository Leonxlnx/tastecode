/**
 * The builder's steps: each runs one target one of your devices offers, with a prompt where
 * that is an agent. A step after the first can join the one before it and run at the same
 * time; one that starts a group of its own can wait for you before it does.
 */
import type { FleetState } from '@harness/contracts'
import { PlusIcon, TrashIcon } from '../../icons'
import { Toggle } from '../../Settings'
import { SelectField } from '../../settings/DevicesParts'
import {
  devicesOf,
  draftOf,
  findStep,
  MOST_STEPS,
  nextKey,
  offerKey,
  offersOf,
  PROMPT_LENGTH,
  tidySteps,
  type DraftStep,
} from './WorkflowPlan'

export function WorkflowSteps({
  state,
  steps,
  onChange,
}: {
  state: FleetState
  steps: DraftStep[]
  onChange: (steps: DraftStep[]) => void
}) {
  const offers = offersOf(state)
  const change = (key: number, part: Partial<DraftStep>) =>
    onChange(tidySteps(steps.map((step) => (step.key === key ? { ...step, ...part } : step))))
  return (
    <>
      {steps.map((step, index) => (
        <StepFields
          key={step.key}
          state={state}
          step={step}
          number={index + 1}
          alone={steps.length === 1}
          onChange={(part) => change(step.key, part)}
          onRemove={() => onChange(tidySteps(steps.filter((one) => one.key !== step.key)))}
        />
      ))}
      {steps.length < MOST_STEPS && (
        <button
          type="button"
          className="yl-set__add"
          disabled={offers.length === 0}
          onClick={() => {
            const offer = offers[0]
            if (offer) onChange([...steps, draftOf(offer, nextKey(steps))])
          }}
        >
          <span className="yl-set__icon">
            <PlusIcon />
          </span>
          New step
        </button>
      )}
    </>
  )
}

function StepFields({
  state,
  step,
  number,
  alone,
  onChange,
  onRemove,
}: {
  state: FleetState
  step: DraftStep
  number: number
  /** The only step: a workflow keeps at least one. */
  alone: boolean
  onChange: (part: Partial<DraftStep>) => void
  onRemove: () => void
}) {
  const { state: found, peer, target } = findStep(state, step)
  const value = offerKey(step.peerId, step.targetId)
  return (
    <div
      className="f-set__step"
      role="group"
      aria-label={`Step ${number}`}
      data-joined={step.parallel || undefined}
    >
      {!alone && (
        <div className="yl-set__option f-set__step-head">
          <span className="yl-set__label">Step {number}</span>
          <button
            type="button"
            className="yl-set__btn"
            aria-label={`Remove step ${number}`}
            onClick={onRemove}
          >
            <TrashIcon size={14} />
            Remove
          </button>
        </div>
      )}
      <SelectField
        label="Runs"
        value={value}
        onChange={(key) => {
          const next = offersOf(state).find(
            (offer) => offerKey(offer.peer.id, offer.target.id) === key,
          )
          if (next)
            onChange({
              peerId: next.peer.id,
              targetId: next.target.id,
              version: next.target.version,
            })
        }}
      >
        {/* Without its own row the list would show another target than the one saved. */}
        {!target && (
          <option value={value}>
            {found === 'offline' ? `On ${peer!.name}, offline` : 'No longer offered'}
          </option>
        )}
        {devicesOf(state)
          .filter((device) => device.targets.length > 0)
          .map((device) => (
            <optgroup
              key={device.id}
              label={device.online ? device.name : `${device.name} (offline)`}
            >
              {device.targets.map((one) => (
                <option key={one.id} value={offerKey(device.id, one.id)}>
                  {one.name} · {one.project}
                </option>
              ))}
            </optgroup>
          ))}
      </SelectField>
      {target && peer && (
        <p className="yl-set__note f-flow-detail">
          {[
            `On ${peer.name}`,
            target.detail,
            `up to ${target.minutes} min`,
            ...(target.autoApprove ? [] : [`${peer.name} approves each run`]),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {found === 'changed' && (
        <div className="yl-set__ask f-flow-wrap" role="alert">
          <span>
            {target!.name} changed on {peer!.name} since this step was set up.
          </span>
          <button
            type="button"
            className="yl-set__btn"
            onClick={() => onChange({ version: target!.version })}
          >
            Use it as it is now
          </button>
        </div>
      )}
      {(target?.kind === 'agent' || (!target && step.prompt !== '')) && (
        <label className="yl-np__field">
          <span className="yl-np__label">Prompt</span>
          <textarea
            className="yl-np__input"
            rows={2}
            maxLength={PROMPT_LENGTH}
            value={step.prompt}
            placeholder="Review these changes and list what needs a fix."
            onChange={(e) => onChange({ prompt: e.target.value })}
          />
        </label>
      )}
      {number > 1 && (
        <Toggle
          label={`Run at the same time as step ${number - 1}`}
          on={step.parallel}
          onChange={(parallel) => onChange({ parallel })}
        />
      )}
      {!step.parallel && (
        <Toggle label="Ask me first" on={step.ask} onChange={(ask) => onChange({ ask })} />
      )}
    </div>
  )
}
