import { preferences, watchPreferences } from '../state/preferences'
import { settingsActions, waitingForSignIn } from './settings'
import type { MethodName, ParamsOf, ResultOf } from '@harness/contracts'
import { catalog, connection, sessions } from '../state/app'
import { accessLevels, desktopChoiceKey, sourceKey } from '../state/catalog'
import { helpers, hiddenKeys, keepRun, startRuns } from '../state/automation'
import {
  flag,
  required,
  scheduleSave,
  selectionId,
  type Fields,
  type Selection,
} from '../state/schedules'
import { groupView, historyView, workView } from '../view/automation'
import { scheduleView } from '../view/schedules'
import type { AreaActions, AreaStart } from './areas'

function ask<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
  if (connection.status.get().phase !== 'open') throw new Error('Connect to your computer first.')
  return connection.request(method, params)
}
const id = (a: Fields) => ({ id: required(a, 'id') })
const chat = (a: Fields) => ({ threadId: required(a, 'threadId') })
const project = (a: Fields) => ({ projectPath: required(a, 'projectPath', 'project') })
const sources = () => catalog.state.get().sources
function source(a: Fields) {
  const key = required(a, 'source')
  const s = sources().find((s) => s.key === key)
  if (!s) throw new Error('Choose an available agent.')
  return s
}
function scope(a: Fields) {
  const { provider, accountId } = source(a)
  return { ...project(a), provider, accountId }
}
function choices() {
  const options = new Map<string, Selection>()
  const list = []
  for (const s of sources()) {
    if (s.status !== 'ready') continue
    const { provider, agent, accountId, connectionId } = s
    const access = accessLevels(s.capabilities)
      .filter((l) => l.mode !== 'ask' || s.capabilities?.askFirst !== false)
      .map((l) => l.mode)
    for (const entry of s.models.length ? s.models : [{ id: '', displayName: 'Automatic' }]) {
      if ('deprecated' in entry && entry.deprecated) continue
      if (catalog.hidden.get().has(desktopChoiceKey(s, entry.id))) continue
      const value = {
        provider,
        agent,
        accountId,
        connectionId,
        model: entry.id || undefined,
        access,
      }
      const key = selectionId(value)
      options.set(key, value)
      list.push({
        id: key,
        title: entry.displayName,
        detail: s.name,
        access,
        check:
          !connectionId &&
          (!accountId || accountId === 'default') &&
          (access.includes('ask') || !!s.capabilities?.plan),
        step: !accountId || accountId === 'default',
      })
    }
  }
  return { options, list }
}
const accountList = () => ask('accounts.list', {})
// History uses the computer's calendar days, not instants in the phone's time zone.
const dayLabel = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})
export function historyDay(day: string) {
  const stamp = Date.parse(day + 'T12:00:00Z')
  return Number.isFinite(stamp) ? dayLabel.format(stamp).replace(/,/g, '') : day
}

export const actions: AreaActions = {
  ...settingsActions,
  'automation.options': () => choices().list,
  'automation.schedules': async () =>
    (await ask('schedules.list', {})).schedules.map((schedule) => {
      const view = scheduleView(schedule, sources())
      const { rule } = schedule
      const when =
        rule.kind === 'webhook'
          ? 'On request'
          : rule.kind === 'once'
            ? historyDay(rule.date) + ' at ' + rule.time
            : view.detail.split('\n')[0]!.replace(/ on your computer$/, '')
      const agent = view.modelLabel.split(' · ').slice(1).join(' · ') || view.modelLabel
      const status =
        view.state === 'running'
          ? 'Running'
          : view.state === 'asking'
            ? 'Needs you'
            : view.state === 'stopped'
              ? 'Failed'
              : view.paused
                ? 'Paused'
                : schedule.lastRun?.outcome === 'skipped' && schedule.lastRun.reason === 'error'
                  ? 'Failed'
                  : undefined
      return { ...view, summary: when + ' · ' + agent, status }
    }),
  'automation.saveSchedule': async (a) => {
    const previous =
      a.id === undefined
        ? undefined
        : (await ask('schedules.list', {})).schedules.find((s) => s.id === id(a).id)
    if (a.id !== undefined && !previous) throw new Error('This schedule no longer exists.')
    return ask('schedules.save', scheduleSave(a, choices().options, previous))
  },
  'automation.pause': (a) => ask('schedules.setPaused', { ...id(a), paused: flag(a, 'paused') }),
  'automation.run': (a) => ask('schedules.runNow', id(a)),
  'automation.continue': (a) => ask('schedules.continueRun', id(a)),
  'automation.end': (a) => ask('schedules.endRun', id(a)),
  'automation.removeSchedule': (a) => ask('schedules.remove', id(a)),
  'automation.prompts': async () => (await ask('savedPrompts.list', {})).prompts,
  'automation.savePrompt': (a) =>
    ask('savedPrompts.save', {
      ...(a.id === undefined ? {} : id(a)),
      name: required(a, 'name'),
      text: required(a, 'text', 'prompt'),
    }),
  'automation.removePrompt': (a) => ask('savedPrompts.remove', id(a)),
  'automation.work': async (a) => {
    const { threadId } = chat(a)
    const [{ tasks }, { until }] = await Promise.all([
      ask('backgroundTasks.list', {}),
      ask('thread.until', { threadId }),
    ])
    const state = sessions.peek(threadId)?.state.get()
    if (state?.status !== 'ready') throw new Error('Open the chat first.')
    const shortened = state.view.items.filter(
      (item) => item.subagent?.check && item.shortened?.summary,
    )
    const whole = new Map(
      await Promise.all(
        shortened.map(async (item) => {
          const result = await ask('thread.item', { threadId, itemId: item.id })
          return [item.id, result.item] as const
        }),
      ),
    )
    return workView(
      whole.size
        ? { ...state.view, items: state.view.items.map((item) => whole.get(item.id) ?? item) }
        : state.view,
      tasks.filter((t) => t.threadId === threadId),
      until,
    )
  },
  'automation.until': (a) =>
    ask('thread.setUntil', { ...chat(a), command: required(a, 'command') }),
  'automation.stopUntil': (a) => ask('thread.stopUntil', chat(a)),
  'automation.stopTask': (a) =>
    ask('backgroundTasks.stop', { ...chat(a), taskId: required(a, 'taskId') }),
  'automation.check': (a) => {
    const { options, list } = choices()
    const key = required(a, 'choice')
    const entry = options.get(key)
    if (!entry || !list.some((o) => o.id === key && o.check))
      throw new Error('This agent can’t check changes.')
    const { provider, agent, model } = entry
    return ask('thread.checkTurn', {
      ...chat(a),
      turnId: required(a, 'turnId'),
      provider,
      agent,
      model,
    })
  },
  'automation.stopCheck': (a) =>
    ask('thread.stopCheck', { ...chat(a), itemId: required(a, 'itemId') }),
  'automation.runs': async (a) => {
    const { enabled } = await ask('runGroups.status', {})
    return {
      enabled,
      groups: enabled
        ? (await ask('runGroups.list', project(a))).groups.map((group) =>
            groupView(
              group,
              (run) =>
                catalog.state
                  .get()
                  .sources.find((source) => source.key === sourceKey(run))
                  ?.models.find((model) => model.id === run.model)?.displayName,
            ),
          )
        : [],
    }
  },
  'automation.startRuns': (a) => ask('runGroups.start', startRuns(a, choices().options)),
  'automation.stopRuns': (a) => ask('runGroups.stop', { groupId: required(a, 'groupId') }),
  'automation.keep': (a) => ask('runGroups.keep', keepRun(a)),
  'automation.removeCheckout': (a) =>
    ask('runGroups.removeCheckout', { groupId: required(a, 'groupId'), ...chat(a) }),
  'automation.panic': async () => {
    const { sessions } = await ask('system.panicStop', {})
    const failed = sessions.flatMap((s) =>
      s.status === 'failed' ? [s.threadId + ': ' + s.error] : [],
    )
    return {
      message: [
        sessions.length
          ? `Stopped ${sessions.length - failed.length} of ${sessions.length} chats.`
          : 'No chats were running.',
        ...failed,
      ].join('\n'),
    }
  },
  'automation.settings': async () => {
    const [notes, agents, accounts] = await Promise.all([
      ask('agentNotes.settings', {}),
      ask('subagents.settings', {}),
      accountList(),
    ])
    return {
      replyFirst: notes.replyFirst,
      otherProviders: agents.otherProviders ?? false,
      spread: agents.accounts === 'spread',
      restart: agents.continueAfterRestart ?? true,
      sources: sources().map((s) => ({
        id: s.key,
        title: s.name,
        active: accounts.active[s.provider] ?? 'default',
        accounts: s.capabilities?.multipleAccounts
          ? accounts.accounts
              .filter((a) => a.provider === s.provider)
              .map((a) => ({ id: a.id, title: a.label }))
          : [],
      })),
    }
  },
  'automation.note': async (a) => {
    await ask('agentNotes.settings', {})
    return ask('agentNotes.updateSettings', { replyFirst: flag(a, 'on') })
  },
  'automation.helper': async (a) =>
    ask(
      'subagents.updateSettings',
      helpers(await ask('subagents.settings', {}), required(a, 'field'), flag(a, 'on')),
    ),
  'automation.account': async (a) => {
    const s = source(a)
    const accountId = required(a, 'accountId')
    if (
      !s.capabilities?.multipleAccounts ||
      !(await accountList()).accounts.some((v) => v.provider === s.provider && v.id === accountId)
    )
      throw new Error('Choose an available account.')
    return ask('accounts.setActive', { provider: s.provider, accountId })
  },
  'automation.models': async (a) => {
    const { keys } = await ask('models.hidden', {})
    const s = source(a)
    return s.models.map((m) => ({
      id: m.id,
      title: m.displayName,
      on: !keys.includes(desktopChoiceKey(s, m.id)),
    }))
  },
  'automation.model': async (a) => {
    const s = source(a)
    const changes = s.models
      .filter((m) => a.model === undefined || m.id === a.model)
      .map((m) => desktopChoiceKey(s, m.id))
    if (!changes.length) throw new Error('Choose an available model.')
    const { keys } = await ask('models.hidden', {})
    return ask('models.setHidden', { keys: hiddenKeys(keys, changes, flag(a, 'on')) })
  },
  'automation.skills': async (a) => {
    const { skills, capabilities, errors } = await ask('skills.list', scope(a))
    return {
      available: capabilities.inventory,
      install: capabilities.install,
      errors: errors.map((e) => e.message),
      items: skills.map((s) => ({
        id: s.id,
        title: s.displayName || s.name,
        detail: s.description,
        scope: s.scope,
        on: s.enabled,
        canChange: capabilities.configure,
      })),
    }
  },
  'automation.skill': (a) =>
    ask('skills.setEnabled', {
      ...scope(a),
      skillId: required(a, 'skillId'),
      enabled: flag(a, 'on'),
    }),
  'automation.servers': async (a) => {
    const { servers, capabilities, loading } = await ask('mcp.list', scope(a))
    return {
      available: capabilities.inventory,
      loading,
      add: capabilities.add,
      reload: capabilities.reload,
      errors: [],
      items: servers.map((s) => {
        const waiting = waitingForSignIn(a, s.id, s.auth?.status === 'authenticated')
        const waits = s.auth?.status === 'sign_in_required'
        const oauth = s.oauth ?? (!!s.auth && 'method' in s.auth && s.auth.method === 'oauth')
        const inherited = s.scope === 'global'
        const hide = capabilities.hideInherited ?? (capabilities.add && capabilities.inventory)
        return {
          id: s.id,
          title: s.displayName || s.id,
          scope: s.scope,
          waiting,
          detail: waiting
            ? 'Signing in…'
            : !s.enabled
              ? 'Off'
              : waits
                ? 'Sign in required'
                : s.startup?.state || 'State not reported',
          canChange: !!capabilities.reconnect && s.enabled && !waits,
          tools: s.tools?.map((t) => t.name) ?? [],
          edit: !inherited && s.enabled && capabilities.update && s.httpEditable === true,
          headers: s.configuredHeaders,
          remove: inherited
            ? !!capabilities.removeInherited && s.removable !== false
            : capabilities.remove && s.enabled,
          hide: inherited && hide && s.enabled && capabilities.remove,
          restore: !s.enabled && (!inherited || hide) && capabilities.remove,
          login: oauth && capabilities.startOAuth && (waits || s.enabled),
          cancel: capabilities.cancelOAuth,
          logout: oauth && !!capabilities.signOut && !waits,
        }
      }),
    }
  },
  'automation.reconnect': (a) =>
    ask('mcp.reconnect', { ...scope(a), serverId: required(a, 'serverId') }),
  'automation.history': async (a) => {
    const range = a.range
    if (range !== '7d' && range !== '30d' && range !== '90d' && range !== '365d' && range !== 'all')
      throw new Error('Choose a period.')
    const [h, accounts] = await Promise.all([
      ask('usage.history', { range, refresh: a.refresh === true }),
      accountList().catch(() => ({ accounts: [] })),
    ])
    return historyView(
      {
        ...h,
        startDate: historyDay(h.startDate),
        endDate: historyDay(h.endDate),
        daily: h.daily.map((day) => ({ ...day, date: historyDay(day.date) })),
      },
      accounts.accounts,
    )
  },
}
export const start: AreaStart = (update) => {
  let revision = 0
  preferences.subscribe(() => update('preferences', preferences.get()))
  watchPreferences(connection)
  catalog.state.subscribe(() => update('automation', ++revision))
  for (const channel of [
    'schedules.changed',
    'savedPrompts.changed',
    'backgroundTasks.changed',
    'thread.untilChanged',
    'github.changed',
    'agentNotes.settings',
    'subagents.settings',
    'sidebar.settings',
    'mcp.changed',
    'skills.changed',
    'models.hidden',
    'accounts.changed',
  ] as const)
    connection.on(channel, () => update('automation', ++revision))
}
