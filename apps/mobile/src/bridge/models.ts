import { providerLook } from '../view/provider-mark'
import type { ProviderId, ApprovalMode, ProviderContextSettings } from '@harness/contracts'
import { catalog, pairing } from '../state/app'
import {
  accessLevels,
  desktopChoiceKey,
  sourceKey,
  visibilityKeys,
  visibilityId,
} from '../state/catalog'
import { required } from '../state/schedules'
import { ask, write } from './accounts'
import type { AreaAction, AreaActions, AreaStart } from './areas'

const scope = (a: AreaAction) => ({
  provider: required(a, 'provider') as ProviderId,
  ...(a.accountId && a.accountId !== 'default' ? { accountId: required(a, 'accountId') } : {}),
})
export const actions: AreaActions = {
  'models.settings': async (a) => {
    const { provider, accountId } = scope(a)
    const [runtime, context] = await Promise.all(
      accountId
        ? ([
            ask('providers.accountRuntimeSettings', {}).then(
              (r) =>
                r.accounts.find((row) => row.provider === provider && row.accountId === accountId)
                  ?.runtime,
            ),
            ask('providers.accountContextSettings', {}).then(
              (r) =>
                r.accounts.find((row) => row.provider === provider && row.accountId === accountId)
                  ?.settings,
            ),
          ] as const)
        : ([
            ask('providers.runtimeSettings', {}).then((r) => r[provider]),
            ask('providers.contextSettings', {}).then((r) => r[provider]),
          ] as const),
    )
    return { runtime, window: context?.window, compact: context?.compactAt?.toString() }
  },
  'models.runtime': (a) => {
    const { provider, accountId } = scope(a),
      runtime = a.runtime ? required(a, 'runtime') : null
    return accountId
      ? write('providers.updateAccountRuntimeSetting', { provider, accountId, runtime })
      : write('providers.updateRuntimeSettings', { provider, runtime })
  },
  'models.context': (a) => {
    const { provider, accountId } = scope(a)
    const settings: ProviderContextSettings = {}
    if (a.window) settings.window = Number(a.window)
    if (a.compact) settings.compactAt = a.compact === 'off' ? 'off' : Number(a.compact)
    return accountId
      ? write('providers.updateAccountContextSettings', { provider, accountId, settings })
      : write('providers.updateContextSettings', { provider, settings })
  },
  'models.choices': async () => {
    const defaults = (await ask('composer.defaults', {})).defaults
    const hidden = visibilityKeys(catalog.hidden.get())
    return {
      sources: catalog.state.get().sources.map((s) => ({
        id: s.key,
        title: s.name,
        mark: providerLook(s.provider, s.agent).mark,
        limit: s.limit,
        choice:
          defaults &&
          (sourceKey(defaults) === s.key
            ? defaults
            : defaults.perSource?.find((row) => sourceKey(row) === s.key)),
        access: accessLevels(s.capabilities),
        models: s.models.filter(
          (m) => !m.deprecated && !hidden.has(desktopChoiceKey(s, visibilityId(m.id))),
        ),
      })),
      current: defaults ? sourceKey(defaults) : undefined,
      defaults,
    }
  },
  'models.defaults': (a) => {
    const source = catalog.state.get().sources.find((s) => s.key === required(a, 'id'))
    if (!source) throw new Error('Choose an agent.')
    const { provider, agent, accountId, connectionId } = source
    const model = source.models.find((m) => m.id === a.model)
    const approval = required(a, 'approval') as ApprovalMode
    if (!accessLevels(source.capabilities).some((row) => row.mode === approval))
      throw new Error('Choose access.')
    return write('composer.setDefaults', {
      defaults: {
        provider,
        approval,
        ...(agent ? { agent } : {}),
        ...(accountId ? { accountId } : {}),
        ...(connectionId ? { connectionId } : {}),
        ...(model ? { model: model.id } : {}),
        ...(model?.reasoningEfforts.includes(String(a.effort)) ? { effort: String(a.effort) } : {}),
        ...(model?.serviceTiers.some((t) => t.id === a.tier)
          ? { serviceTier: String(a.tier) }
          : {}),
      },
    })
  },
  'models.background': async () => {
    const { sources, preference } = await ask('backgroundModel.settings', {})
    const hidden = visibilityKeys(catalog.hidden.get())
    const choices = sources.flatMap((s) =>
      s.models
        .filter((m) => !m.deprecated && !hidden.has(desktopChoiceKey(s, visibilityId(m.id))))
        .map((m) => ({
          id: desktopChoiceKey(s, m.id),
          title: s.displayName + ' · ' + m.displayName,
        })),
    )
    return {
      choices,
      current:
        preference.mode === 'manual'
          ? desktopChoiceKey(preference.target, preference.target.model)
          : '',
    }
  },
  'models.backgroundSet': async (a) => {
    if (a.id === '') return write('backgroundModel.updateSettings', { mode: 'automatic' })
    const owner = pairing.get()?.key
    const { sources } = await ask('backgroundModel.settings', {})
    if (owner !== pairing.get()?.key) throw new Error('The computer changed.')
    for (const s of sources)
      for (const m of s.models)
        if (desktopChoiceKey(s, m.id) === a.id) {
          const { provider, agent, connectionId } = s
          return write('backgroundModel.updateSettings', {
            mode: 'manual',
            target: {
              provider,
              model: m.id,
              ...(agent ? { agent } : {}),
              ...(connectionId ? { connectionId } : {}),
            },
          })
        }
    throw new Error('Choose an available model.')
  },
}
export const start: AreaStart = () => {}
