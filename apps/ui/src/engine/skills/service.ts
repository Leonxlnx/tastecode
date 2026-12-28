/**
 * The window's `agentSkills.*` messages (Settings › Skills, under the host's own Claude Code
 * list), answered from TasteCode's server: one agent's skills for one folder and the skills
 * that come with TasteCode, kept live by the server's `skills.changed` push and told to the
 * window whole (`agentSkills.state`). Turning a skill on or off and installing one from a
 * folder are answered one by one (`agentSkills.done`).
 *
 * It behaves as the classic client's Settings › Skills did (apps/web `SkillsSettings.tsx`):
 * the project's skills and TasteCode's own are listed (the agent's own and your
 * organization's are its to show); a switch that was answered stays ahead of a list read
 * before it; a slow answer for another agent or folder never lands on the one shown; the
 * desktop's folder picker asks for the folder to install (a plain browser types its path).
 */
import type { AgentSkill, AgentSkillsState, ClientMessage } from '@yolren/contracts'
import type { ProviderId, ResultOf } from '../core/dev'
import type { Skill } from '../core/dev-mcp'
import type { Connection, Emit, RosterStore } from '../core/types'
import {
  accountField,
  accountOf,
  createLease,
  message,
  providerOf,
  pushedFor,
  toolAgents,
} from '../mcp/agents'

export type SkillsClientMessage = Extract<ClientMessage, { type: `agentSkills.${string}` }>

type Inventory = ResultOf<'skills.list'>

const keyOf = (agent: string, cwd: string, account: string | undefined) =>
  `${agent}\0${cwd}\0${account ?? ''}`

/** The skills that come with TasteCode: the server gives them `tastecode:` ids. */
export const isIncluded = (skill: Skill) =>
  skill.scope === 'system' && skill.id.startsWith('tastecode:')

export function skillOf(skill: Skill): AgentSkill {
  return {
    id: skill.id,
    name: skill.displayName ?? skill.name,
    description: skill.description,
    ...(skill.source.type === 'folder' ? { path: skill.source.path } : {}),
    scope: skill.scope,
    on: skill.enabled,
    missing: skill.dependencyErrors.map(({ dependency, message }) => ({ dependency, message })),
  }
}

export function createSkillsService(deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
  /** The system's folder picker (the desktop app's); absent in a plain browser. */
  pickFolder?: () => Promise<string | undefined>
}): { handle(message: SkillsClientMessage): void } {
  const { connection, roster, emit, pickFolder } = deps
  const lease = createLease(connection, 'skills')
  const lists = new Map<string, Inventory>()
  let watching = false
  let asked: { agent: string; cwd: string; account?: string | undefined } = { agent: '', cwd: '' }
  /** The account asked for, else the one the agent's new chats start on (undefined: its
      default one), whose own skills these are. */
  let shown: { agent: string; cwd: string; account: string | undefined } = {
    agent: '',
    cwd: '',
    account: undefined,
  }
  let loading = false
  let error: string | undefined
  let generation = 0
  let queued = false

  const stateOf = (): AgentSkillsState => {
    const list = lists.get(keyOf(shown.agent, shown.cwd, shown.account))
    return {
      agents: toolAgents(roster),
      agentsKnown: roster.known,
      agent: shown.agent,
      cwd: shown.cwd,
      ...(shown.account ? { account: shown.account } : {}),
      known: list !== undefined,
      loading,
      listed: list?.capabilities.inventory ?? false,
      can: {
        toggle: list?.capabilities.configure ?? false,
        install: list?.capabilities.install ?? false,
      },
      picker: pickFolder !== undefined,
      skills: list?.capabilities.inventory
        ? list.skills
            .filter((skill) => skill.scope === 'project' || skill.scope === 'user')
            .map(skillOf)
        : [],
      included: list?.skills.filter(isIncluded).map(skillOf) ?? [],
      problems: list?.errors.map(({ path, message }) => ({ path, message })) ?? [],
      ...(error !== undefined ? { error } : {}),
    }
  }

  const say = () => {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (watching) emit({ type: 'agentSkills.state', skills: stateOf() })
    })
  }

  const read = () => {
    const { agent, cwd, account } = shown
    const provider = providerOf(roster, agent)
    const mine = ++generation
    if (!provider || !cwd) {
      loading = false
      lease.hold(undefined)
      return say()
    }
    loading = true
    lease.hold({ provider, projectPath: cwd, ...accountField(account) })
    say()
    connection
      .request('skills.list', { provider, projectPath: cwd, ...accountField(account) })
      .then(
        (list) => {
          if (mine !== generation) return
          lists.set(keyOf(agent, cwd, account), list)
          loading = false
          error = undefined
          say()
        },
        (failure: unknown) => {
          if (mine !== generation) return
          loading = false
          error = message(failure)
          say()
        },
      )
  }

  const settle = (force = false) => {
    const agents = toolAgents(roster)
    const agent = agents.some((one) => one.id === asked.agent) ? asked.agent : (agents[0]?.id ?? '')
    const account = accountOf(roster, providerOf(roster, agent), asked.account)
    const changed = agent !== shown.agent || asked.cwd !== shown.cwd || account !== shown.account
    if (changed) {
      shown = { agent, cwd: asked.cwd, account }
      error = undefined
    }
    if (changed || force) read()
    else say()
  }

  /** Whether a list is the one shown; `pushed` as a change push names its account (none: any). */
  const isShown = (provider: ProviderId, projectPath: string, pushed: string | undefined) =>
    watching &&
    providerOf(roster, shown.agent) === provider &&
    shown.cwd === projectPath &&
    pushedFor(pushed, shown.account)

  /** An answer that changes one list: a read already on its way would undo it, so it's
      dropped (its list is older than this answer). */
  const patch = (
    agent: string,
    cwd: string,
    account: string | undefined,
    change: (list: Inventory) => Inventory,
  ) => {
    const key = keyOf(agent, cwd, account)
    const list = lists.get(key)
    if (!list) return
    lists.set(key, change(list))
    if (agent === shown.agent && cwd === shown.cwd && account === shown.account) {
      ++generation
      loading = false
      say()
    }
  }

  connection.on('skills.changed', ({ provider, projectPath, accountId }) => {
    if (isShown(provider, projectPath, accountId)) read()
  })
  connection.onResync(() => {
    if (watching) read()
  })
  roster.subscribe(() => {
    if (watching) settle()
  })

  const fail = (id: string, failure: unknown) =>
    emit({ type: 'agentSkills.done', id, ok: false, error: message(failure) })

  /** The agent, folder and account an action is for. */
  type Place = { provider: ProviderId; agent: string; cwd: string; account: string | undefined }

  const toggle = async (id: string, place: Place, skillId: string, on: boolean) => {
    const { provider, agent, cwd, account } = place
    try {
      const { enabled } = await connection.request('skills.setEnabled', {
        provider,
        projectPath: cwd,
        skillId,
        enabled: on,
        ...accountField(account),
      })
      patch(agent, cwd, account, (list) => ({
        ...list,
        skills: list.skills.map((skill) => (skill.id === skillId ? { ...skill, enabled } : skill)),
      }))
      emit({ type: 'agentSkills.done', id, ok: true })
    } catch (failure) {
      fail(id, failure)
    }
  }

  const install = async (id: string, place: Place, given: string | undefined) => {
    const { provider, agent, cwd, account } = place
    try {
      const folderPath = given?.trim() || (await pickFolder?.())
      if (!folderPath) return emit({ type: 'agentSkills.done', id, ok: true })
      const { skill } = await connection.request('skills.installFromFolder', {
        provider,
        projectPath: cwd,
        folderPath,
        ...accountField(account),
      })
      patch(agent, cwd, account, (list) => ({
        ...list,
        skills: [...list.skills.filter((one) => one.id !== skill.id), skill],
      }))
      emit({ type: 'agentSkills.done', id, ok: true, name: skill.displayName ?? skill.name })
    } catch (failure) {
      fail(id, failure)
    }
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'agentSkills.watch':
          watching = true
          asked = { agent: message.agent ?? '', cwd: message.cwd, account: message.account }
          return settle(true)
        case 'agentSkills.unwatch':
          watching = false
          ++generation
          loading = false
          lease.hold(undefined)
          return
        case 'agentSkills.refresh':
          if (watching) read()
          return
        case 'agentSkills.setEnabled':
        case 'agentSkills.install': {
          const { id, agent, cwd } = message
          const provider = providerOf(roster, agent)
          if (!provider || !cwd)
            return emit({
              type: 'agentSkills.done',
              id,
              ok: false,
              error: 'There’s no such agent here.',
            })
          const place: Place = {
            provider,
            agent,
            cwd,
            account: accountOf(roster, provider, message.account),
          }
          if (message.type === 'agentSkills.setEnabled')
            return void toggle(id, place, message.skill, message.on)
          return void install(id, place, message.folder)
        }
      }
    },
  }
}
