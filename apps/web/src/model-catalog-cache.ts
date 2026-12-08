import type { Model, ProviderId } from '@harness/contracts'
import { modelChoiceKey, sourceKey, type ModelChoice } from './model-catalog.js'
import { AGENT_MARK_IDS, type ProviderMark } from '../../ui/src/engine/lib/provider-presentation.js'

const CACHE_VERSION = 2
export const MAX_CACHE_CHARACTERS = 2_000_000
export const MAX_CACHED_MODELS = 2_000
export const MODEL_CATALOG_CACHE_FRESH_MS = 5 * 60_000
const PROVIDER_MARKS = new Set<ProviderMark>([
  'openai',
  'anthropic',
  'grok',
  'cursor',
  'opencode',
  'openrouter',
  'kimi',
  'gemini',
  'qwen',
  'zai',
  'antigravity',
  'pi',
  'acp',
  'custom',
  ...AGENT_MARK_IDS,
])

export type ModelCatalogCache = {
  models: ModelChoice[]
  /** Empty on the readable v1 cache, which is always treated as stale. */
  validatedSources: Map<string, number>
}

type SerializeModelCatalogCacheOptions = {
  validatedSources?: Iterable<string> | undefined
  validatedAt?: number | undefined
}

/**
 * A renderer snapshot, never the source of truth. It makes a previously loaded
 * catalog available on the first frame and avoids respawning provider helpers
 * during rapid relaunches. Opening the picker and explicit refreshes still
 * revalidate immediately.
 *
 * Returns undefined when `parseModelCatalogCache` would reject the snapshot,
 * so a caller can drop the key instead of paying for a write that every
 * launch throws away. A validated source without any row is left out, since
 * the reader refuses the whole snapshot for it.
 */
export function serializeModelCatalogCache(
  models: ModelChoice[],
  options: SerializeModelCatalogCacheOptions = {},
): string | undefined {
  if (models.length > MAX_CACHED_MODELS) return undefined
  const validatedAt = options.validatedAt ?? Date.now()
  const modelSources = new Set(
    models.map((choice) =>
      sourceKey({
        provider: choice.provider,
        connectionId: choice.connectionId,
        agentId: choice.agent?.id,
      }),
    ),
  )
  const validatedSources = [...new Set(options.validatedSources ?? modelSources)].filter((source) =>
    modelSources.has(source),
  )
  if (validatedSources.length > 0 && (!Number.isSafeInteger(validatedAt) || validatedAt < 0)) {
    return undefined
  }
  const raw = JSON.stringify({
    version: CACHE_VERSION,
    validatedSources: validatedSources.map((source) => ({ source, validatedAt })),
    models,
  })
  return raw.length > MAX_CACHE_CHARACTERS ? undefined : raw
}

export function parseModelCatalogCache(
  raw: string | null | undefined,
): ModelCatalogCache | undefined {
  if (!raw || raw.length > MAX_CACHE_CHARACTERS) return undefined

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (
    !isRecord(value) ||
    (value['version'] !== 1 && value['version'] !== CACHE_VERSION) ||
    !Array.isArray(value['models']) ||
    value['models'].length > MAX_CACHED_MODELS
  ) {
    return undefined
  }

  const choices: ModelChoice[] = []
  for (const rawCandidate of value['models']) {
    const candidate = parseCachedModelChoice(rawCandidate)
    if (!candidate) return undefined
    const connectionId = candidate.connectionId
    const agent = candidate.agent
    const connectionContractValid =
      candidate.provider === 'api' ? Boolean(connectionId) && !agent : !connectionId
    const sourceContractValid =
      candidate.provider === 'acp' || candidate.provider === 'pi' ? Boolean(agent) : true
    if (!connectionContractValid || !sourceContractValid) {
      return undefined
    }

    const choice: ModelChoice = {
      key: candidate.key,
      provider: candidate.provider,
      sourceName: candidate.sourceName,
      mark: candidate.mark,
      ...(connectionId ? { connectionId } : {}),
      ...(agent ? { agent } : {}),
      ...(candidate.harness ? { harness: true as const } : {}),
      model: candidate.model,
    }
    const expectedKey = modelChoiceKey(
      sourceKey({
        provider: choice.provider,
        connectionId: choice.connectionId,
        agentId: choice.agent?.id,
      }),
      choice.model.id,
    )
    if (choice.key !== expectedKey) return undefined
    choices.push(choice)
  }

  const validatedSources = new Map<string, number>()
  if (value['version'] === CACHE_VERSION) {
    const rawSources = value['validatedSources']
    if (!Array.isArray(rawSources) || rawSources.length > MAX_CACHED_MODELS) return undefined
    const modelSources = new Set(
      choices.map((choice) =>
        sourceKey({
          provider: choice.provider,
          connectionId: choice.connectionId,
          agentId: choice.agent?.id,
        }),
      ),
    )
    for (const rawSource of rawSources) {
      if (!isRecord(rawSource)) return undefined
      const source = rawSource['source']
      const validatedAt = rawSource['validatedAt']
      if (
        !isNonemptyString(source) ||
        !modelSources.has(source) ||
        validatedSources.has(source) ||
        typeof validatedAt !== 'number' ||
        !Number.isSafeInteger(validatedAt) ||
        validatedAt < 0
      ) {
        return undefined
      }
      validatedSources.set(source, validatedAt)
    }
  }
  return { models: choices, validatedSources }
}

export function isModelCatalogSourceFresh(
  cache: ModelCatalogCache | undefined,
  source: string,
  now = Date.now(),
): boolean {
  const validatedAt = cache?.validatedSources.get(source)
  if (validatedAt === undefined || !Number.isFinite(now)) return false
  const age = now - validatedAt
  return age >= 0 && age <= MODEL_CATALOG_CACHE_FRESH_MS
}

export function freshModelCatalogChoices(
  cache: ModelCatalogCache | undefined,
  now = Date.now(),
): ModelChoice[] {
  return (
    cache?.models.filter((choice) =>
      isModelCatalogSourceFresh(
        cache,
        sourceKey({
          provider: choice.provider,
          connectionId: choice.connectionId,
          agentId: choice.agent?.id,
        }),
        now,
      ),
    ) ?? []
  )
}

function parseCachedModelChoice(value: unknown): ModelChoice | undefined {
  if (!isRecord(value)) return undefined
  const key = value['key']
  const provider = parseProviderId(value['provider'])
  const sourceName = value['sourceName']
  const mark = value['mark']
  const connectionId = value['connectionId']
  const rawAgent = value['agent']
  const model = parseModel(value['model'])
  if (
    !isNonemptyString(key) ||
    !provider ||
    !isNonemptyString(sourceName) ||
    !isProviderMark(mark) ||
    (connectionId !== undefined && !isNonemptyString(connectionId)) ||
    !model
  ) {
    return undefined
  }

  let agent: { id: string; name: string } | undefined
  if (rawAgent !== undefined) {
    if (
      !isRecord(rawAgent) ||
      !isNonemptyString(rawAgent['id']) ||
      !isNonemptyString(rawAgent['name'])
    ) {
      return undefined
    }
    agent = { id: rawAgent['id'], name: rawAgent['name'] }
  }

  return {
    key,
    provider,
    sourceName,
    mark,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(agent ? { agent } : {}),
    ...(agent && value['harness'] === true ? { harness: true as const } : {}),
    model,
  }
}

function parseModel(value: unknown): Model | undefined {
  if (!isRecord(value)) return undefined
  const id = value['id']
  const displayName = value['displayName']
  const description = value['description']
  const isDefault = value['isDefault']
  const reasoningEfforts = value['reasoningEfforts']
  const defaultReasoningEffort = value['defaultReasoningEffort']
  const rawServiceTiers = value['serviceTiers']
  const defaultServiceTier = value['defaultServiceTier']
  const images = value['images']
  if (
    typeof id !== 'string' ||
    typeof displayName !== 'string' ||
    (description !== undefined && typeof description !== 'string') ||
    typeof isDefault !== 'boolean' ||
    !isStringArray(reasoningEfforts) ||
    (defaultReasoningEffort !== undefined && typeof defaultReasoningEffort !== 'string') ||
    (rawServiceTiers !== undefined && !Array.isArray(rawServiceTiers)) ||
    (defaultServiceTier !== undefined &&
      defaultServiceTier !== null &&
      typeof defaultServiceTier !== 'string') ||
    (images !== undefined && typeof images !== 'boolean')
  ) {
    return undefined
  }

  const serviceTiers: Model['serviceTiers'] = []
  for (const rawTier of rawServiceTiers ?? []) {
    if (
      !isRecord(rawTier) ||
      typeof rawTier['id'] !== 'string' ||
      typeof rawTier['name'] !== 'string' ||
      typeof rawTier['description'] !== 'string'
    ) {
      return undefined
    }
    serviceTiers.push({
      id: rawTier['id'],
      name: rawTier['name'],
      description: rawTier['description'],
    })
  }

  return {
    id,
    displayName,
    ...(description === undefined ? {} : { description }),
    isDefault,
    reasoningEfforts,
    ...(defaultReasoningEffort === undefined ? {} : { defaultReasoningEffort }),
    serviceTiers,
    ...(defaultServiceTier === undefined ? {} : { defaultServiceTier }),
    // Left out, the engine's capability would decide and a model that takes no
    // images would accept attachments until its source is listed again.
    ...(images === undefined ? {} : { images }),
    ...parseModelMetadata(value),
  }
}

const CACHED_GENERATION = /^\d+(?:\.\d+)*$/
const CACHED_RELEASE_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * The optional lineage and curation fields an adapter declared, within the
 * limits the protocol accepts. A value outside them is left out on its own:
 * it only shapes default visibility, which falls back to reading the name,
 * so it is no reason to throw away the whole snapshot.
 */
function parseModelMetadata(
  value: Record<string, unknown>,
): Pick<Model, 'lab' | 'family' | 'generation' | 'released' | 'recommended' | 'deprecated'> {
  const text = (field: string, maxLength: number, pattern?: RegExp) => {
    const entry = value[field]
    return typeof entry === 'string' &&
      entry.length > 0 &&
      entry.length <= maxLength &&
      (!pattern || pattern.test(entry))
      ? entry
      : undefined
  }
  const flag = (field: string) => {
    const entry = value[field]
    return typeof entry === 'boolean' ? entry : undefined
  }
  const lab = text('lab', 80)
  const family = text('family', 120)
  const generation = text('generation', 32, CACHED_GENERATION)
  const released = text('released', 10, CACHED_RELEASE_DATE)
  const recommended = flag('recommended')
  const deprecated = flag('deprecated')
  return {
    ...(lab === undefined ? {} : { lab }),
    ...(family === undefined ? {} : { family }),
    ...(generation === undefined ? {} : { generation }),
    ...(released === undefined ? {} : { released }),
    ...(recommended === undefined ? {} : { recommended }),
    ...(deprecated === undefined ? {} : { deprecated }),
  }
}

function parseProviderId(value: unknown): ProviderId | undefined {
  if (
    value === 'codex' ||
    value === 'claude-code' ||
    value === 'grok' ||
    value === 'cursor' ||
    value === 'opencode' ||
    value === 'antigravity' ||
    value === 'pi' ||
    value === 'acp' ||
    value === 'api'
  ) {
    return value
  }
  return undefined
}

function isProviderMark(value: unknown): value is ProviderMark {
  return typeof value === 'string' && PROVIDER_MARKS.has(value as ProviderMark)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}
