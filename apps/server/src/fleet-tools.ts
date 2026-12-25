import path from 'node:path'
import type {
  FleetAction,
  FleetAnswer,
  FleetJob,
  FleetState,
  FleetTarget,
} from '@harness/contracts'
import {
  AgentToolError,
  type AgentToolsCaller,
  type DeviceRunsArgs,
  type FleetToolsBroker,
  type RunOnDeviceArgs,
} from './agent-tools-mcp.js'
import { shorten } from './subagent-runs.js'

/** How many changed files one answer names; the agent has git for the rest. */
const FILES_NAMED = 200
/** The runs one answer tells of when none is asked for by id. */
const RUNS_LISTED = 10
/** Of a job's output: with the run asked for by id, and in the list of all. */
const OUTPUT_OF_ONE = 20_000
const OUTPUT_IN_LIST = 600

type ScanFiles = NonNullable<FleetAnswer['scan']>

/**
 * What the tools need of the server; a test gives fakes. Of the fleet they get only what they
 * use: no way to pair, share, schedule, approve, stop or read a patch.
 */
export interface FleetToolsHost {
  fleet: {
    status(): FleetState
    act(action: Extract<FleetAction, { op: 'scan' }>): Promise<FleetAnswer>
    /** Puts a run in front of the user, who allows it before anything leaves this computer. */
    propose(
      threadId: string,
      projectPath: string,
      targetId: string,
      prompt: string,
      files: string[],
    ): Promise<string>
  }
  /** The calling chat; undefined when it is closed. */
  chat(threadId: string):
    | {
        projectPath: string
        /** The chat the user talks to: neither a side chat nor a sub-agent's. */
        root: boolean
        /** It works in a checkout of its own, not in the project's folder. */
        isolated: boolean
        planning: boolean
      }
    | undefined
  sameProject(a: string, b: string): boolean
}

/**
 * The device tools of a chat's agent. An agent can ask for a run of something a paired device
 * already offers, and read how the runs of its own chat went. It decides nothing: the fleet
 * holds each run back until the user allows it, so a proposal answers at once.
 */
export class FleetTools implements FleetToolsBroker {
  #host: FleetToolsHost
  /** A chat's proposals under way, so two calls at once cannot make the same one twice. */
  #proposing = new Set<string>()

  constructor(host: FleetToolsHost) {
    this.#host = host
  }

  /** `caller` is absent for a chat that is still starting; its calls are checked all the same. */
  offered(caller?: AgentToolsCaller): boolean {
    try {
      const state = this.#host.fleet.status()
      if (devicesOf(state).length === 0) return false
      if (caller) this.#chat(caller, state)
      return true
    } catch {
      return false
    }
  }

  async list(caller: AgentToolsCaller): Promise<unknown> {
    const state = this.#host.fleet.status()
    const { projectPath } = this.#chat(caller, state)
    return {
      devices: devicesOf(state).map((peer) => ({
        name: peer.name,
        online: peer.online,
        ...(peer.platform ? { platform: peer.platform } : {}),
        targets: peer.targets.map(targetView),
      })),
      changed_files: await this.#changes(projectPath),
    }
  }

  async run(caller: AgentToolsCaller, args: RunOnDeviceArgs): Promise<unknown> {
    const state = this.#host.fleet.status()
    const chat = this.#chat(caller, state)
    if (chat.planning)
      throw new AgentToolError(
        'This turn only plans, so nothing is run on a device. Put it in the plan.',
      )
    const { peer, target } = findTarget(state, args.target_id)
    const prompt = args.prompt ?? ''
    if (target.kind === 'agent' && !prompt)
      throw new AgentToolError('This target is an agent: give it a complete task in prompt.')
    if (target.kind === 'check' && prompt)
      throw new AgentToolError(
        'This target runs a fixed check, which takes no prompt. Leave prompt out.',
      )
    const key = JSON.stringify([caller.threadId, target.id])
    const waits = state.jobs.some(
      (job) =>
        ofChat(job, caller.threadId) &&
        job.targetId === target.id &&
        (job.state === 'approval' || job.state === 'queued'),
    )
    if (waits || this.#proposing.has(key))
      throw new AgentToolError(
        'A run of this target already waits to start. Do not propose it again; tell the user it waits.',
      )
    this.#proposing.add(key)
    try {
      const asked = args.files ?? []
      // Without files only the commit goes, whatever state the changes are in.
      const scan = await this.#scan(chat.projectPath).catch((error: unknown) => {
        if (asked.length > 0) throw error
        return undefined
      })
      const files = scan ? chosenFiles(asked, scan, chat.projectPath) : []
      const runId = await this.#host.fleet.propose(
        caller.threadId,
        chat.projectPath,
        target.id,
        prompt,
        files,
      )
      const left = scan ? scan.tracked.length + scan.untracked.length - files.length : 0
      return {
        run_id: runId,
        status: 'waiting_for_approval',
        device: peer.name,
        target: target.name,
        files_included: files.length,
        ...(left > 0 ? { changed_files_left_out: left } : {}),
        ...(peer.online ? {} : { device_online: false }),
        note: 'Nothing was sent. The run starts only when the user allows it in the app. Do not wait for it or propose it again: tell the user it needs their approval, and read it with device_runs later.',
      }
    } catch (error) {
      throw asToolError(error)
    } finally {
      this.#proposing.delete(key)
    }
  }

  async runs(caller: AgentToolsCaller, args: DeviceRunsArgs): Promise<unknown> {
    const state = this.#host.fleet.status()
    this.#chat(caller, state)
    const runs = new Map<string, FleetJob[]>()
    for (const job of state.jobs) {
      if (!ofChat(job, caller.threadId)) continue
      if (args.run_id !== undefined && job.runId !== args.run_id) continue
      const jobs = runs.get(job.runId)
      if (jobs) jobs.push(job)
      else runs.set(job.runId, [job])
    }
    if (args.run_id !== undefined && runs.size === 0)
      throw new AgentToolError('This chat has no run with that id. Call device_runs without one.')
    const startedAt = (jobs: FleetJob[]) => Math.min(...jobs.map((job) => job.createdAt))
    const newest = [...runs]
      .sort(([, one], [, other]) => startedAt(other) - startedAt(one))
      .slice(0, RUNS_LISTED)
    return {
      runs: newest.map(([runId, jobs]) => {
        // A run of several steps shares the room for its output.
        const room =
          args.run_id === undefined ? OUTPUT_IN_LIST : Math.floor(OUTPUT_OF_ONE / jobs.length)
        return {
          run_id: runId,
          name: jobs[0]!.name,
          started: new Date(startedAt(jobs)).toISOString(),
          jobs: [...jobs].sort((a, b) => a.step - b.step).map((job) => jobView(job, room)),
        }
      }),
      ...(runs.size > newest.length ? { older_runs: runs.size - newest.length } : {}),
    }
  }

  /** The caller's chat, when it may use devices at all; else why not. */
  #chat(caller: AgentToolsCaller, state: FleetState) {
    const chat = this.#host.chat(caller.threadId)
    if (!chat) throw new AgentToolError('This chat is closed.')
    if (caller.subagent || !chat.root)
      throw new AgentToolError(
        'Only the chat the user talks to can use their devices, not a sub-agent or a side chat.',
      )
    // Work that came from another device must not travel on to a third.
    if (state.jobs.some((job) => job.direction === 'incoming' && job.threadId === caller.threadId))
      throw new AgentToolError('This chat runs for another device, so it cannot use devices.')
    // A run takes the project's own folder: from here it would send other code than this chat's.
    if (chat.isolated)
      throw new AgentToolError(
        'This chat works in a checkout of its own, and devices run only what is in the project’s folder.',
      )
    const project = state.projects.find((one) => this.#host.sameProject(one.path, chat.projectPath))
    if (!project) throw new AgentToolError('Devices work only from a chat in a local project.')
    return { projectPath: project.path, planning: chat.planning }
  }

  async #scan(projectPath: string): Promise<ScanFiles> {
    const { scan } = await this.#host.fleet.act({ op: 'scan', projectPath })
    if (!scan) throw new AgentToolError('The project’s changes could not be read. Try again.')
    return scan
  }

  /** The names only; a project whose changes cannot be read still has devices to list. */
  async #changes(projectPath: string): Promise<unknown> {
    try {
      const scan = await this.#scan(projectPath)
      const changed = [...scan.tracked, ...scan.untracked]
      return {
        can_send: changed.slice(0, FILES_NAMED),
        ...(changed.length > FILES_NAMED ? { more: changed.length - FILES_NAMED } : {}),
        ...(scan.excluded.length > 0 ? { never_sent: scan.excluded.slice(0, FILES_NAMED) } : {}),
      }
    } catch (error) {
      return { unavailable: asToolError(error).message }
    }
  }
}

/** The devices this one sends work to; an incoming peer only sends work here. */
const devicesOf = (state: FleetState) => state.peers.filter((peer) => peer.direction === 'outgoing')

const ofChat = (job: FleetJob, threadId: string) =>
  job.direction === 'outgoing' && job.threadId === threadId

function findTarget(state: FleetState, targetId: string) {
  const found = devicesOf(state).flatMap((peer) =>
    peer.targets.filter((target) => target.id === targetId).map((target) => ({ peer, target })),
  )
  if (found.length === 0)
    throw new AgentToolError('No paired device offers that target. Call list_devices.')
  // A device names its own targets, so one could take another's id: then neither is certain.
  if (found.length > 1)
    throw new AgentToolError(
      'Two devices offer a target with that id. Ask the user to start it in the app.',
    )
  return found[0]!
}

/** The files as the scan names them. Only what it found and does not hold back can go along. */
function chosenFiles(asked: string[], scan: ScanFiles, projectPath: string): string[] {
  const known = new Map([...scan.tracked, ...scan.untracked].map((file) => [sameFile(file), file]))
  const excluded = new Set(scan.excluded.map(sameFile))
  const chosen = new Set<string>()
  const held: string[] = []
  const unknown: string[] = []
  for (const file of asked) {
    const name = sameFile(path.isAbsolute(file) ? path.relative(projectPath, file) : file)
    const match = known.get(name)
    if (excluded.has(name)) held.push(file)
    else if (match === undefined) unknown.push(file)
    else chosen.add(match)
  }
  if (held.length > 0) throw new AgentToolError(`Never sent to a device: ${some(held)}.`)
  if (unknown.length > 0)
    throw new AgentToolError(
      `Not a changed file of this project: ${some(unknown)}. Committed files go along by themselves; name only files list_devices gives in changed_files.can_send.`,
    )
  return [...chosen]
}

const sameFile = (file: string) =>
  path.posix.normalize(process.platform === 'win32' ? file.replaceAll('\\', '/') : file)

const some = (files: string[]) =>
  files.length > 5
    ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more`
    : files.join(', ')

const targetView = (target: FleetTarget) => ({
  target_id: target.id,
  name: target.name,
  project: target.project,
  kind: target.kind,
  detail: target.detail,
  time_limit_minutes: target.minutes,
  ...(target.autoApprove ? {} : { also_asks_on_device: true }),
})

/** A job as an agent reads it: no path, peer id, snapshot or patch. Its `detail` names the target. */
function jobView(job: FleetJob, room: number) {
  const output = job.output.trim()
  return {
    device: job.peerName,
    target: job.detail,
    step: job.step,
    state: job.state === 'approval' ? 'waiting_for_approval' : job.state,
    ...(job.exitCode === undefined ? {} : { exit_code: job.exitCode }),
    ...(job.error ? { error: job.error } : {}),
    ...(output ? { output: shorten(output, room) } : {}),
    ...(job.hasPatch
      ? { changes: 'It changed files. The user reviews and applies them in the app.' }
      : {}),
    ...(job.stale ? { outdated: 'The project has changed since this run.' } : {}),
  }
}

const asToolError = (error: unknown) =>
  error instanceof AgentToolError
    ? error
    : new AgentToolError(shorten(error instanceof Error ? error.message : String(error), 1_000))
