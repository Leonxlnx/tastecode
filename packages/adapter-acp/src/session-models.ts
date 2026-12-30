import type { Model } from '@harness/contracts'
import type { NewSessionResult, SessionConfigOption } from './protocol.js'

/**
 * The select an agent offers to pick a session's model. Agents mark it with
 * the `model` category; the option id is theirs (`model` for Devin and
 * Mistral Vibe), so it is read rather than assumed.
 */
export function modelConfigOption(
  session: Pick<NewSessionResult, 'configOptions'>,
): SessionConfigOption | undefined {
  return session.configOptions?.find(
    (option) => option.category === 'model' && (option.type ?? 'select') === 'select' && option.id,
  )
}

/** The select an agent offers for reasoning effort / thinking level, when present. */
export function effortConfigOption(
  session: Pick<NewSessionResult, 'configOptions'>,
): SessionConfigOption | undefined {
  return session.configOptions?.find(
    (option) =>
      (option.category === 'thought_level' ||
        option.category === 'reasoning_effort' ||
        option.id === 'thought_level') &&
      (option.type ?? 'select') === 'select' &&
      option.id,
  )
}

/** The select an agent offers for execution / approval mode, when present. */
export function modeConfigOption(
  session: Pick<NewSessionResult, 'configOptions'>,
): SessionConfigOption | undefined {
  return session.configOptions?.find(
    (option) =>
      (option.category === 'mode' || option.id === 'mode') &&
      (option.type ?? 'select') === 'select' &&
      option.id,
  )
}

/** All selectable option values of a config select (flat or grouped). */
export function configOptionValues(option: SessionConfigOption | undefined): string[] {
  if (!option?.options) return []
  return option.options
    .flatMap((entry) => (entry.options ? entry.options : [entry]))
    .flatMap((entry) => (entry.value ? [entry.value] : []))
}

/**
 * The models a new session offers, as the agent names them. The config
 * option is preferred because `session/set_config_option` is how a chat
 * applies the choice; the older `models` list answers for agents without one.
 */
export function sessionModels(session: NewSessionResult): Model[] {
  // The efforts are those of the model the session runs on; what another one has, the agent
  // says only once it was chosen. One alone is no choice.
  const option = effortConfigOption(session)
  const efforts = configOptionValues(option)
  const withEfforts = (models: Model[]) =>
    efforts.length < 2
      ? models
      : models.map((one) =>
          one.isDefault
            ? {
                ...one,
                reasoningEfforts: efforts,
                ...(typeof option?.currentValue === 'string' &&
                efforts.includes(option.currentValue)
                  ? { defaultReasoningEffort: option.currentValue }
                  : {}),
              }
            : one,
        )
  return withEfforts(namedModels(session))
}

function namedModels(session: NewSessionResult): Model[] {
  const select = modelConfigOption(session)
  if (select) {
    const values = (select.options ?? []).flatMap((entry) =>
      entry.options ? entry.options : [entry],
    )
    const seen = new Set<string>()
    return values.flatMap((value) => {
      if (!value.value || seen.has(value.value)) return []
      seen.add(value.value)
      return [
        model(value.value, value.name, value.description, value.value === select.currentValue),
      ]
    })
  }
  const listed = session.models
  return (listed?.availableModels ?? []).flatMap((entry) =>
    entry.modelId
      ? [
          model(
            entry.modelId,
            entry.name,
            entry.description,
            entry.modelId === listed?.currentModelId,
          ),
        ]
      : [],
  )
}

function model(
  id: string,
  name: string | undefined,
  description: string | null | undefined,
  isDefault: boolean,
): Model {
  return {
    id,
    displayName: name?.trim() || id,
    ...(description?.trim() ? { description: description.trim() } : {}),
    isDefault,
    reasoningEfforts: [],
    serviceTiers: [],
  }
}
