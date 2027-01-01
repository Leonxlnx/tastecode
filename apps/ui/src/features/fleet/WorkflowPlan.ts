/**
 * What a workflow is made of, with nothing drawn: the targets your paired devices offer, the
 * steps as the builder holds them, and the plan the server takes. A step names its device, its
 * target and the version of it you chose, so a target changed on the other device since is
 * never run in its place without you seeing it.
 */
import type {
  FleetPlan,
  FleetState,
  FleetStep,
  FleetTarget,
  FleetWorkflow,
} from '@harness/contracts'

/** What the server takes (FleetPlanSchema, FleetStepSchema, FleetActionSchema `start`). */
export const MOST_STEPS = 12
export const MOST_FILES = 500
export const NAME_LENGTH = 90
export const PROMPT_LENGTH = 16_000
export const DAILY_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

export type Peer = FleetState['peers'][number]
export type Offer = { peer: Peer; target: FleetTarget }

/** A step as the builder holds it. The key is its own, so removing one leaves the others. */
export type DraftStep = {
  key: number
  peerId: string
  targetId: string
  version: string
  prompt: string
  parallel: boolean
  ask: boolean
}

/** The devices this one can send work to. */
export const devicesOf = (state: FleetState): Peer[] =>
  state.peers.filter((peer) => peer.direction === 'outgoing')

export const offersOf = (state: FleetState): Offer[] =>
  devicesOf(state).flatMap((peer) => peer.targets.map((target) => ({ peer, target })))

/** One key for the two ids. Another device chooses its own, with any sign in them: the length says where
    the first one ends. */
export const offerKey = (peerId: string, targetId: string) =>
  `${peerId.length}/${peerId}/${targetId}`

export type Found = {
  /** `changed`: offered, but not as it was when it was chosen. `gone`: no longer offered. */
  state: 'ready' | 'offline' | 'changed' | 'gone'
  peer?: Peer
  target?: FleetTarget
}

export function findStep(
  state: FleetState,
  step: Pick<FleetStep, 'peerId' | 'targetId' | 'version'>,
): Found {
  const peer = devicesOf(state).find((one) => one.id === step.peerId)
  if (!peer) return { state: 'gone' }
  const target = peer.targets.find((one) => one.id === step.targetId)
  // A device that isn't there now can't say what it offers.
  if (!target) return { state: peer.online ? 'gone' : 'offline', peer }
  if (target.version !== step.version) return { state: 'changed', peer, target }
  return { state: peer.online ? 'ready' : 'offline', peer, target }
}

/** The first step has none before it to join; one that joins starts with its group, so the
    question before the group is the first step's. */
export const tidySteps = (steps: readonly DraftStep[]): DraftStep[] =>
  steps.map((step, index) => {
    const parallel = index > 0 && step.parallel
    return { ...step, parallel, ask: !parallel && step.ask }
  })

export const nextKey = (steps: readonly DraftStep[]) =>
  Math.max(-1, ...steps.map((step) => step.key)) + 1

export const draftOf = (offer: Offer, key: number): DraftStep => ({
  key,
  peerId: offer.peer.id,
  targetId: offer.target.id,
  version: offer.target.version,
  prompt: '',
  parallel: false,
  ask: false,
})

export const draftsOf = (steps: readonly FleetStep[]): DraftStep[] =>
  steps.map((step, key) => ({
    key,
    peerId: step.peerId,
    targetId: step.targetId,
    version: step.version,
    prompt: step.prompt ?? '',
    parallel: step.parallel === true,
    ask: step.ask === true,
  }))

/** Only an agent reads a prompt: what was typed before a check was picked instead stays here. */
export function stepsOf(state: FleetState, drafts: readonly DraftStep[]): FleetStep[] {
  return tidySteps(drafts).map((step) => {
    const prompt = step.prompt.trim()
    const check = findStep(state, step).target?.kind === 'check'
    return {
      peerId: step.peerId,
      targetId: step.targetId,
      version: step.version,
      ...(prompt && !check ? { prompt } : {}),
      ...(step.parallel ? { parallel: true } : {}),
      ...(step.ask ? { ask: true } : {}),
    }
  })
}

export const planOf = (
  state: FleetState,
  name: string,
  projectPath: string,
  drafts: readonly DraftStep[],
): FleetPlan => ({
  name: name.trim().slice(0, NAME_LENGTH).trim(),
  projectPath,
  steps: stepsOf(state, drafts),
})

/** Why these steps can't run as they are; null when they can. An offline device is no reason:
    its job waits for it. */
export function problemOf(state: FleetState, steps: readonly FleetStep[]): string | null {
  for (const [index, step] of steps.entries()) {
    const found = findStep(state, step)
    const number = index + 1
    if (found.state === 'gone')
      return found.peer
        ? `${found.peer.name} no longer offers what step ${number} runs.`
        : `The computer of step ${number} is no longer paired.`
    if (found.state === 'changed')
      return `${found.target!.name} changed on ${found.peer!.name} since step ${number} was set up.`
    if (found.target?.kind === 'agent' && !step.prompt?.trim())
      return `Step ${number} needs a prompt for its agent.`
  }
  return null
}

/** The steps as they run: each group starts together, once the one before it is done. */
export function groupsOf<Step extends { parallel?: boolean | undefined }>(
  steps: readonly Step[],
): Step[][] {
  const groups: Step[][] = []
  for (const step of steps) {
    const last = groups.at(-1)
    if (last && step.parallel) last.push(step)
    else groups.push([step])
  }
  return groups
}

const flat = (path: string) => {
  const trimmed = path.replace(/[\\/]+$/, '')
  return /^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\')
    ? trimmed.replaceAll('/', '\\').toLowerCase()
    : trimmed
}
/** Windows paths match whatever their case, slashes and a trailing separator. */
export const samePath = (one: string, other: string) => flat(one) === flat(other)

/** The first of these folders the server has as a project, by the server's own path. */
export function projectAt(state: FleetState, ...paths: (string | null | undefined)[]) {
  for (const path of paths) {
    const known = path && state.projects.find((project) => samePath(project.path, path))
    if (known) return known
  }
  return undefined
}

/** Your devices' targets, those of a project with this one's name first. */
export function offersFor(state: FleetState, project: string): Offer[] {
  const mine = (offer: Offer) => offer.target.project.toLowerCase() === project.toLowerCase()
  const all = offersOf(state)
  return [...all.filter(mine), ...all.filter((offer) => !mine(offer))]
}

export const workflowsOf = (state: FleetState, projectPath: string): FleetWorkflow[] =>
  state.workflows.filter((workflow) => samePath(workflow.projectPath, projectPath))

/** A commit as git shortens it; anything else as it is. */
export const shortBase = (base: string) =>
  /^[0-9a-f]{40,64}$/i.test(base) ? base.slice(0, 7) : base

export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
