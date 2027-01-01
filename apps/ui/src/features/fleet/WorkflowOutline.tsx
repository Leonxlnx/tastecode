/** A workflow's steps in words: a line a group, in the order they run, each target with its
    device, and which group waits for you first. */
import type { FleetState, FleetStep } from '@harness/contracts'
import { findStep, groupsOf } from './WorkflowPlan'

export function WorkflowOutline({ state, steps }: { state: FleetState; steps: FleetStep[] }) {
  return (
    <ol className="f-flow-outline" aria-label="Steps">
      {groupsOf(steps).map((group, index) => (
        <li key={index}>
          {group
            .map((step) => {
              const { peer, target } = findStep(state, step)
              return `${target?.name ?? 'Unknown target'} on ${peer?.name ?? (step.peerId === 'local' ? 'This computer' : 'a computer no longer paired')}`
            })
            .join(' and ')}
          {group.length > 1 && <span className="f-flow-quiet"> · at the same time</span>}
          {group[0]?.ask && <span className="f-flow-quiet"> · asks you first</span>}
        </li>
      ))}
    </ol>
  )
}
