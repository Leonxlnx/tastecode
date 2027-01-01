/**
 * Runs checks from the chat box: the project it's on, then a saved workflow of that project or
 * any of what your devices offer, ticked together and run at the same time, then what is sent
 * (WorkflowRun). Steps in order are the builder's, in Settings.
 */
import type { FleetPlan, FleetState } from '@harness/contracts'
import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { WorkflowOutline } from './WorkflowOutline'
import {
  draftOf,
  MOST_STEPS,
  offerKey,
  offersFor,
  planOf,
  problemOf,
  projectAt,
  PROMPT_LENGTH,
  samePath,
  workflowsOf,
} from './WorkflowPlan'
import { WorkflowRun } from './WorkflowRun'

const EXIT_MS = 100
const NEW_RUN = ''

// React passes what happens in the sheet on to the chat box it's drawn from: a file dropped
// here would be attached to the message, a key typed here would be the box's.
const keep = (e: SyntheticEvent) => e.stopPropagation()
const kept = {
  onSubmit: keep,
  onPointerDown: keep,
  onKeyDown: keep,
  onPaste: keep,
  onDragEnter: keep,
  onDragOver: keep,
  onDragLeave: keep,
  onDrop: keep,
}

export function WorkflowSheet({
  state,
  chat,
  folder,
  checkout,
  onClose,
}: {
  state: FleetState
  chat?: string | undefined
  folder: string | null
  checkout?: string | undefined
  onClose: () => void
}) {
  const [projectPath, setProjectPath] = useState(
    () => projectAt(state, checkout, folder)?.path ?? '',
  )
  const [saved, setSaved] = useState(NEW_RUN)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [prompts, setPrompts] = useState<Readonly<Record<string, string>>>({})
  const [closing, setClosing] = useState(false)
  const sheet = useRef<HTMLDivElement>(null)

  const close = () => {
    if (closing) return
    setClosing(true)
    setTimeout(onClose, EXIT_MS)
  }
  useEffect(() => sheet.current?.focus({ preventScroll: true }), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const project = state.projects.find((one) => one.path === projectPath)
  const workflows = project ? workflowsOf(state, projectPath) : []
  const workflow = workflows.find((one) => one.id === saved)
  const offers = offersFor(state, project?.name ?? '')
  const chosen = offers.filter(({ peer, target }) => picked.has(offerKey(peer.id, target.id)))

  const plan = ((): FleetPlan | string => {
    if (!project) return 'Choose a project first.'
    if (workflow) {
      const { name, steps } = workflow
      const problem = problemOf(state, steps)
      return problem ? `${problem} Edit it in Settings.` : { name, projectPath, steps }
    }
    if (chosen.length === 0) return 'Tick what to run.'
    const steps = chosen.map((offer, index) => ({
      ...draftOf(offer, index),
      prompt: prompts[offerKey(offer.peer.id, offer.target.id)] ?? '',
      parallel: true,
    }))
    const names = chosen.map(({ target }) => target.name).join(', ')
    const made = planOf(state, names, projectPath, steps)
    const unasked = made.steps.findIndex(
      (step, i) => chosen[i]!.target.kind === 'agent' && !step.prompt,
    )
    if (unasked >= 0) return `${chosen[unasked]!.target.name} needs a prompt.`
    return made
  })()

  // A chat in a checkout of its own has its edits there; the project's folder has others.
  const elsewhere = !!checkout && !!project && !samePath(project.path, checkout)

  return createPortal(
    <div {...kept}>
      <div
        className="yl-np__scrim"
        data-closing={closing || undefined}
        aria-hidden
        onPointerDown={close}
      />
      <div
        ref={sheet}
        className="yl-dd yl-np f-flow-sheet"
        role="dialog"
        aria-modal
        aria-label="Run checks"
        tabIndex={-1}
        data-closing={closing || undefined}
      >
        <div className="yl-dd__card f-flow-sheet__card">
          <label className="yl-np__field">
            <span className="yl-np__label">Run checks on</span>
            <select
              className="yl-np__input"
              aria-label="Project"
              value={projectPath}
              onChange={(e) => {
                setProjectPath(e.target.value)
                setSaved(NEW_RUN)
              }}
            >
              {!project && <option value="">Choose a project</option>}
              {state.projects.map((one) => (
                <option key={one.path} value={one.path}>
                  {one.name}
                </option>
              ))}
            </select>
          </label>
          {elsewhere && (
            <p className="yl-set__note" role="note">
              This chat works in a checkout of its own. What runs here is {project.name}’s folder,
              without this chat’s edits.
            </p>
          )}
          {workflows.length > 0 && (
            <label className="yl-np__field">
              <span className="yl-np__label">Workflow</span>
              <select
                className="yl-np__input"
                value={workflow ? saved : NEW_RUN}
                onChange={(e) => setSaved(e.target.value)}
              >
                <option value={NEW_RUN}>None, choose below</option>
                {workflows.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {workflow ? (
            <WorkflowOutline state={state} steps={workflow.steps} />
          ) : offers.length === 0 ? (
            <p className="yl-set__note">
              Your computers offer nothing to run yet. Share a check or an agent on one of them.
            </p>
          ) : (
            <div className="f-flow-offers" role="group" aria-label="What to run">
              {offers.map(({ peer, target }) => {
                const key = offerKey(peer.id, target.id)
                const on = picked.has(key)
                return (
                  <div key={key}>
                    <label className="f-flow-offer" title={target.detail}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!on && chosen.length >= MOST_STEPS}
                        onChange={() =>
                          setPicked((was) => {
                            const next = new Set(was)
                            if (!next.delete(key)) next.add(key)
                            return next
                          })
                        }
                      />
                      <span className="yl-set__name">{target.name}</span>
                      <span className="yl-set__state">
                        {target.project} on {peer.name}
                        {!peer.online && ', offline'}
                      </span>
                    </label>
                    {on && target.kind === 'agent' && (
                      <label className="yl-np__field">
                        <span className="yl-np__label">Prompt for {target.name}</span>
                        <textarea
                          className="yl-np__input"
                          rows={2}
                          maxLength={PROMPT_LENGTH}
                          value={prompts[key] ?? ''}
                          placeholder="Review these changes and list what needs a fix."
                          onChange={(e) => setPrompts({ ...prompts, [key]: e.target.value })}
                        />
                      </label>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {project && (
            <WorkflowRun
              key={projectPath}
              projectPath={projectPath}
              plan={plan}
              chat={chat}
              onStarted={close}
            />
          )}
        </div>
      </div>
    </div>,
    document.querySelector('.nd') ?? document.body,
  )
}
