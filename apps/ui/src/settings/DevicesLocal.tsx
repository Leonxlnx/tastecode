/**
 * Settings › Devices: the checks and agents this device runs for its own workflows, next to
 * those on other devices. Set up with the form sharing uses (DevicesShare.tsx), but shared with
 * nobody: no hosting, no linked device and no permission is involved, so none is mentioned.
 */
import { useState } from 'react'
import type { FleetShare, FleetState } from '@harness/contracts'
import { AgentsIcon, PlusIcon, RunningIcon, TaskDoneIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { folderName } from '../places'
import { Heading } from '../Settings'
import { Issue, KIND_NAME, LOCAL, useFleetDo } from './DevicesParts'
import { RecipeLine, ShareForm } from './DevicesShare'
import { useEscapeCloses } from './escape'

export function LocalActions({ fleet }: { fleet: FleetState }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useEscapeCloses(open, close)
  const actions = fleet.shares.filter((share) => share.peerId === LOCAL)
  return (
    <>
      <Heading title="On this device" />
      <p className="yl-set__hint">
        Checks and agents your own workflows can run here, listed there under This computer. They
        need no hosting and no linked device, and run in a copy of the project.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {actions.length === 0 ? (
            <p className="yl-set__loading">Nothing to run here yet.</p>
          ) : (
            actions.map((action) => (
              <LocalRow
                key={action.id}
                action={action}
                project={fleet.projects.find((one) => one.path === action.projectPath)?.name}
                used={fleet.workflows.some((workflow) =>
                  workflow.steps.some(
                    (step) => step.peerId === LOCAL && step.targetId === action.id,
                  ),
                )}
              />
            ))
          )}
        </div>
        <button className="yl-set__add" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
            <PlusIcon />
          </span>
          Add a check or an agent
        </button>
        <div className="yl-acc" data-open={open || undefined} inert={!open}>
          <div className="yl-acc__inner">
            {open && <ShareForm fleet={fleet} peerId={LOCAL} onDone={close} />}
          </div>
        </div>
      </div>
    </>
  )
}

function LocalRow({
  action,
  project,
  used,
}: {
  action: FleetShare
  /** None: the project was closed, and the server offers the action to no workflow. */
  project: string | undefined
  /** A saved workflow has a step that runs it. */
  used: boolean
}) {
  const { busy, error, run } = useFleetDo()
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  useEscapeCloses(asking, () => setAsking(false))
  const { name, recipe, minutes } = action
  const folder = project ?? folderName(action.projectPath)
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
          }}
        >
          <span className="yl-set__icon">
            {recipe.kind === 'check' ? <TaskDoneIcon /> : <AgentsIcon />}
          </span>
          <span className="yl-set__name">{name}</span>
          <span className="yl-set__tag">{KIND_NAME[recipe.kind]}</span>
          <span className="yl-set__state">
            <span className="yl-set__state-text">
              {project ? folder : `${folder} isn’t open here`}
            </span>
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <RecipeLine recipe={recipe} />
            <p className="yl-set__note">
              In {folder}, up to {minutes} min a run.
              {!project && ' Workflows can’t use it until that project is open here again.'}
            </p>
            <Issue text={error} />
            {asking || busy ? (
              <div className="yl-set__ask">
                <span>
                  Remove {name}?
                  {used && ' A saved workflow uses it, and won’t run until that step is changed.'}
                </span>
                <button
                  className="yl-set__btn"
                  disabled={busy !== null}
                  onClick={() => setAsking(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy !== null}
                  onClick={() => run({ op: 'unshare', id: action.id }, () => setAsking(false))}
                >
                  {busy && <RunningIcon kind="chase" />}
                  Remove
                </button>
              </div>
            ) : (
              <div className="yl-set__ask">
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Remove
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
