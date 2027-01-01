import { methods } from '@harness/contracts'
import { createHash, createHmac } from 'node:crypto'
import type { PhonePush, ResultOf, MethodName } from '@harness/contracts'

export type Subscription = PhonePush & { relay: string }
export type AlertVault = {
  read: (id: string) => string | undefined
  write: (id: string, value: string) => void
  remove: (id: string) => void
}
export function removalProof(binding: string) {
  return createHmac('sha256', Buffer.from(binding, 'base64url'))
    .update('syntax-remove/1')
    .digest('base64url')
}

// Some providers use the full file path as an id.
function opaque(id: string) {
  return createHash('sha256').update(id).digest('base64url')
}
export function inventoryId(items: readonly { id: string }[], key: string) {
  const entry = items.find((item) => opaque(item.id) === key)
  if (!entry) throw Error('Refresh the list and try again.')
  return entry.id
}

// Construct phone results from allowed fields. Never spread provider objects.
export function phoneResult(method: MethodName, value: unknown) {
  switch (method) {
    case 'auth.status':
      return { signedIn: (value as ResultOf<'auth.status'>).signedIn }
    case 'mcp.startOAuth': {
      if (!value || typeof value !== 'object' || 'authUrl' in value || !('loginId' in value))
        throw Error('Complete sign-in on your computer.')
      return { loginId: value.loginId }
    }
    case 'mcp.list': {
      const { servers, capabilities, loading } = value as ResultOf<'mcp.list'>
      return {
        loading,
        capabilities: {
          inventory: capabilities.inventory,
          reconnect: capabilities.reconnect,
          add: capabilities.add,
          update: capabilities.update,
          remove: capabilities.remove,
          reload: capabilities.reload,
          startOAuth: capabilities.startOAuth,
          cancelOAuth: capabilities.cancelOAuth,
          hideInherited: capabilities.hideInherited,
          signOut: capabilities.signOut,
          removeInherited: capabilities.removeInherited,
        },
        servers: servers.map((s) => ({
          id: opaque(s.id),
          displayName: s.displayName ?? (/^[a-zA-Z0-9._-]+$/.test(s.id) ? s.id : 'Server'),
          enabled: s.enabled,
          scope: s.scope,
          // One for every project is changed on the computer.
          httpEditable: s.scope === 'project' && !s.shared && s.transport?.type === 'http',
          configuredHeaders:
            s.transport?.type === 'http'
              ? Object.keys(s.transport.headers ?? {}).length
              : undefined,
          oauth: s.oauth,
          removable: s.removable,
          origin: s.origin,
          resources: [],
          resourceTemplates: [],
          auth: s.auth && {
            status: s.auth.status,
            ...('method' in s.auth ? { method: s.auth.method } : {}),
          },
          startup: s.startup && {
            state: s.startup.state,
            message: s.startup.state === 'failed' ? 'Connection failed' : undefined,
          },
          tools: s.tools.map(({ name }) => ({ name, inputSchema: {} })),
        })),
      }
    }
    case 'skills.installFromFolder': {
      const { skill } = value as ResultOf<'skills.installFromFolder'>
      return {
        skill: {
          id: opaque(skill.id),
          name: skill.name,
          description: skill.description,
          source: { type: 'provider' },
          enabled: skill.enabled,
          scope: skill.scope,
          dependencyErrors: [],
        },
      }
    }
    case 'skills.list': {
      const { skills, capabilities } = value as ResultOf<'skills.list'>
      return {
        capabilities: {
          inventory: capabilities.inventory,
          configure: capabilities.configure,
          install: capabilities.install,
        },
        errors: [],
        skills: skills.map(({ id, name, displayName, description, enabled, scope }) => ({
          scope,
          source: { type: 'provider' },
          dependencyErrors: [],
          id: opaque(id),
          name,
          displayName,
          description,
          enabled,
        })),
      }
    }
    case 'accounts.list': {
      const { accounts, active } = value as ResultOf<'accounts.list'>
      return {
        active,
        accounts: accounts.map(({ id, provider, label, email, plan, managed }) => ({
          managed,
          id,
          provider,
          label,
          plan: email || plan ? 'connected' : undefined,
        })),
      }
    }
    case 'backgroundModel.settings':
    case 'backgroundModel.updateSettings':
      return methods['backgroundModel.settings'].result.parse(value)
    case 'agentNotes.updateSettings':
    case 'agentNotes.settings':
      return { replyFirst: (value as ResultOf<'agentNotes.settings'>).replyFirst }
    case 'subagents.updateSettings':
    case 'subagents.settings': {
      const { accounts, otherProviders, continueAfterRestart } =
        value as ResultOf<'subagents.settings'>
      return { accounts, otherProviders, continueAfterRestart }
    }
    default:
      return value
  }
}
