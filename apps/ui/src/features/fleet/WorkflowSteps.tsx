/**
 * The builder's steps: each runs one target one of your devices offers, with a prompt where
 * that is an agent. A step after the first can join the one before it and run at the same
 * time; one that starts a group of its own can wait for you before it does.
 */
import type { FleetState } from '@harness/contracts'
import { PlusIcon, TrashIcon } from '../../icons'
import { Text } from '../../settings/Form'
import { Pick } from '../../settings/parts'
import { Tip } from '../../Tip'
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
        <div className="f-form__more">
          <button
            type="button"
            className="f-form__add"
            disabled={offers.length === 0}
            onClick={() => {
              const offer = offers[0]
              if (offer) onChange([...steps, draftOf(offer, nextKey(steps))])
            }}
          >
            <PlusIcon />
            Add a step
          </button>
        </div>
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
    <div className="f-form__step" role="group" aria-label={`Step ${number}`}>
      <span className="f-form__number" aria-hidden>
        {number}
      </span>
      <div className="f-form__choices">
        <Pick
          label="Runs"
          value={value}
          width={300}
          options={[
            // Without its own row the list would show another target than the one saved.
            ...(target
              ? []
              : [
                  {
                    id: value,
                    label: found === 'offline' ? `On ${peer!.name}, offline` : 'No longer offered',
                  },
                ]),
            ...devicesOf(state).flatMap((device) =>
              device.targets.map((one) => ({
                id: offerKey(device.id, one.id),
                label: one.name,
                detail: `${one.project}, on ${device.name}${device.online ? '' : ' (offline)'}`,
              })),
            ),
          ]}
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
        />
        {number > 1 && (
          <Pick
            label="When"
            value={step.parallel ? 'with' : 'after'}
            width={240}
            options={[
              { id: 'after', label: `After step ${number - 1}` },
              { id: 'with', label: `Together with step ${number - 1}` },
            ]}
            onChange={(when) => onChange({ parallel: when === 'with' })}
          />
        )}
        {!step.parallel && (
          <Pick
            label="Before it"
            value={step.ask ? 'ask' : 'go'}
            options={[
              { id: 'go', label: 'Goes on by itself' },
              { id: 'ask', label: 'Asks me first' },
            ]}
            onChange={(how) => onChange({ ask: how === 'ask' })}
          />
        )}
      </div>
      {!alone && (
        <button
          type="button"
          className="f-form__drop"
          aria-label={`Remove step ${number}`}
          onClick={onRemove}
        >
          <TrashIcon size={14} />
          <Tip label="Remove" end />
        </button>
      )}
      {target && peer && (
        <p className="f-form__hint">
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
        <Text
          label={`Prompt of step ${number}`}
          small
          max={PROMPT_LENGTH}
          value={step.prompt}
          placeholder={
            number > 1 && !step.parallel
              ? 'What should it do? It also gets what the steps before it found.'
              : 'What should it do? For example: Review these changes and list what needs a fix.'
          }
          onChange={(prompt) => onChange({ prompt })}
        />
      )}
    </div>
  )
}
