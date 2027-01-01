/**
 * Every agent's MCP servers and skills as the window knows them (Settings › Connections and
 * Skills, under the host's own Claude Code lists): the one agent and folder each section
 * shows, fed by the engine's `agentMcp.state` and `agentSkills.state`
 * (engine/mcp/service.ts, engine/skills/service.ts), which answer from TasteCode's server.
 * A small store outside React, read with useAgentMcp() and useAgentSkills(); the asks are
 * answered one by one, so each is a promise here.
 *
 * Without a server to ask (a plain browser with no engine) there's nothing: both read null,
 * and the sections leave their groups out.
 */
import { useSyncExternalStore } from 'react'
import type {
  AgentMcpAction,
  AgentMcpState,
  AgentSkillsState,
  ClientMessage,
  HostMessage,
} from '@yolren/contracts'
import { openLink } from '../../chat/store'
import { host } from '../../host'

// Holds the window's state: a hot update would start it over empty and never hear again.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

export type McpDone = Extract<HostMessage, { type: 'agentMcp.done' }>
export type SkillsDone = Extract<HostMessage, { type: 'agentSkills.done' }>

let mcp: AgentMcpState | null = null
let skills: AgentSkillsState | null = null
const listeners = new Set<() => void>()
const waiting = new Map<string, (answer: McpDone | SkillsDone) => void>()

const tell = () => {
  for (const listener of listeners) listener()
}

if (host.engine) {
  host.on((message) => {
    if (message.type === 'agentMcp.state') {
      mcp = message.mcp
      tell()
    } else if (message.type === 'agentSkills.state') {
      skills = message.skills
      tell()
    } else if (message.type === 'agentMcp.done' || message.type === 'agentSkills.done') {
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    }
  })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useAgentMcp = () => useSyncExternalStore(subscribe, () => mcp)
export const useAgentSkills = () => useSyncExternalStore(subscribe, () => skills)

/** The agent both sections show, kept on this machine. */
const AGENT_KEY = 'yolren.settings.agent'

export function keptAgent(): string | undefined {
  try {
    return localStorage.getItem(AGENT_KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function keepAgent(agent: string) {
  try {
    localStorage.setItem(AGENT_KEY, agent)
  } catch {
    // Full or refused: it lasts until the window closes.
  }
}

/** Hears about one agent's list for a folder (none: the first agent). */
export const watchMcp = (agent: string | undefined, cwd: string) =>
  host.send({ type: 'agentMcp.watch', cwd, ...(agent ? { agent } : {}) })
export const unwatchMcp = () => host.send({ type: 'agentMcp.unwatch' })
export const refreshMcp = () => host.send({ type: 'agentMcp.refresh' })
export const watchSkills = (agent: string | undefined, cwd: string) =>
  host.send({ type: 'agentSkills.watch', cwd, ...(agent ? { agent } : {}) })
export const unwatchSkills = () => host.send({ type: 'agentSkills.unwatch' })
export const refreshSkills = () => host.send({ type: 'agentSkills.refresh' })

let asked = 0

function ask<T extends McpDone | SkillsDone>(make: (id: string) => ClientMessage): Promise<T> {
  const id = `tools-${++asked}`
  return new Promise((resolve) => {
    waiting.set(id, (answer) => resolve(answer as T))
    host.send(make(id))
  })
}

export const addServer = (
  agent: string,
  cwd: string,
  name: string,
  kind: 'stdio' | 'http',
  target: string,
) => ask<McpDone>((id) => ({ type: 'agentMcp.add', id, agent, cwd, name, kind, target }))

/** `account`: the account of the agent whose server it is; absent: the one its new chats use. */
export const serverDo = (
  agent: string,
  cwd: string,
  server: string,
  action: AgentMcpAction,
  account = '',
) =>
  ask<McpDone>((id) => ({
    type: 'agentMcp.do',
    id,
    agent,
    cwd,
    server,
    action,
    ...(account ? { account } : {}),
  }))

export const setSkill = (agent: string, cwd: string, skill: string, on: boolean) =>
  ask<SkillsDone>((id) => ({ type: 'agentSkills.setEnabled', id, agent, cwd, skill, on }))

export const installSkill = (agent: string, cwd: string, folder?: string) =>
  ask<SkillsDone>((id) => ({
    type: 'agentSkills.install',
    id,
    agent,
    cwd,
    ...(folder ? { folder } : {}),
  }))

/** Opens a sign-in's page in your browser. */
export function openPage(url: string) {
  if (/^https:\/\//i.test(url)) openLink(url)
  else if (/^http:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
}
