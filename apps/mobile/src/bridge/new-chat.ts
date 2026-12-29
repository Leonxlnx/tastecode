import type { ApprovalMode, ComposerDefaults } from '@harness/contracts'
import { catalog, projects } from '../state/app'
import { shareChoice } from '../state/last-choice'
import { effortFor, sourceKey, type Source } from '../state/catalog'
import { startedSources } from './open-thread'
import { readNewChatChoice, rememberNewChatChoice, startChat, prepareChat } from '../state/new-chat'
import { resolveModel, setupView } from '../view/catalog'
import type { NewChatView } from '../view/types'

type Draft = {
  projectPath: string | undefined
  isolate: boolean
  sourceKey: string | undefined
  model: string | undefined
  effort: string | undefined
  tier: string | undefined
  access: ApprovalMode
}

type PickedField = 'sourceKey' | 'model' | 'effort' | 'tier' | 'access'

function defaultSourceKey(defaults: ComposerDefaults): string {
  return sourceKey({
    provider: defaults.provider,
    agent: defaults.agent,
    connectionId: defaults.connectionId,
    accountId: defaults.accountId,
  })
}

function sameDefaults(a: ComposerDefaults | null, b: ComposerDefaults | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    defaultSourceKey(a) === defaultSourceKey(b) &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.serviceTier === b.serviceTier &&
    a.approval === b.approval
  )
}

/** The chat about to start: where it runs and with what, following the desktop's latest setup. */
export class NewChat {
  #draft: Draft
  #lastDefaults: ComposerDefaults | null = null
  #picked = new Set<PickedField>()

  #saved(owner?: string): Draft {
    const saved = readNewChatChoice(owner)
    return {
      projectPath: saved.projectPath,
      isolate: saved.isolate ?? false,
      sourceKey: saved.source ? sourceKey(saved.source) : undefined,
      model: saved.model,
      effort: saved.effort,
      tier: saved.serviceTier,
      access: saved.approval ?? 'ask',
    }
  }

  switchComputer(owner?: string): void {
    this.owner = owner
    this.#picked.clear()
    this.#lastDefaults = null
    this.#draft = this.#saved(owner)
    this.flush()
  }

  constructor(
    private readonly push: (view: NewChatView) => void,
    private owner?: string,
  ) {
    this.#draft = this.#saved(owner)
    const shared = catalog.defaults.get()
    if (shared) {
      this.#lastDefaults = shared
      this.#applySharedDefaults(shared)
    }
    projects.state.subscribe(() => this.flush())
    catalog.state.subscribe(() => this.flush())
    catalog.defaults.subscribe(() => {
      const defaults = catalog.defaults.get()
      if (!defaults) {
        this.#lastDefaults = null
        return
      }
      if (sameDefaults(defaults, this.#lastDefaults)) return
      this.#lastDefaults = defaults
      if (this.#applySharedDefaults(defaults)) this.flush()
    })
  }

  #applySharedDefaults(defaults: ComposerDefaults): boolean {
    const nextSourceKey = defaultSourceKey(defaults)
    const next: Draft = { ...this.#draft }
    const modelPinned = this.#picked.has('sourceKey') || this.#picked.has('model')
    if (!modelPinned) {
      next.sourceKey = nextSourceKey
      next.model = defaults.model
    }
    const sameTarget =
      !modelPinned || (next.sourceKey === nextSourceKey && next.model === defaults.model)
    if (sameTarget && !this.#picked.has('effort')) next.effort = defaults.effort
    if (sameTarget && !this.#picked.has('tier')) next.tier = defaults.serviceTier
    if (!this.#picked.has('access')) next.access = defaults.approval
    if (
      next.sourceKey === this.#draft.sourceKey &&
      next.model === this.#draft.model &&
      next.effort === this.#draft.effort &&
      next.tier === this.#draft.tier &&
      next.access === this.#draft.access
    ) {
      return false
    }
    this.#draft = next
    return true
  }

  open(projectPath: string | null): void {
    this.#picked.clear()
    // Picked on the computer while a pick of this phone's held the draft: the later one counts.
    const latest = catalog.defaults.get()
    if (latest) this.#applySharedDefaults(latest)
    if (projectPath) this.#draft = { ...this.#draft, projectPath }
    if (catalog.state.get().status === 'idle') void catalog.load()
    this.flush()
  }

  set(patch: Partial<Omit<Draft, 'tier'>> & { tier?: string | null }): void {
    const { tier, ...rest } = patch
    if (rest.sourceKey !== undefined) {
      this.#picked.add('sourceKey')
      if (rest.sourceKey !== this.#draft.sourceKey && rest.model === undefined) {
        this.#picked.add('model')
      }
    }
    if (rest.model !== undefined) {
      this.#picked.add('sourceKey')
      this.#picked.add('model')
    }
    if (rest.effort !== undefined) this.#picked.add('effort')
    if (tier !== undefined) this.#picked.add('tier')
    if (rest.access !== undefined) this.#picked.add('access')
    this.#set({ ...rest, ...(tier !== undefined ? { tier: tier ?? undefined } : {}) })
    const source = this.#source()
    const setup = rest.sourceKey ?? rest.model ?? rest.effort ?? rest.access ?? tier
    if (setup === undefined || !source) return
    const model = resolveModel(source, this.#draft.model)
    shareChoice({
      source,
      model: model?.id,
      effort: effortFor(model, this.#draft.effort),
      serviceTier: this.#tier(model) ?? null,
      approval: this.#draft.access,
    })
  }

  #set(patch: Partial<Draft>): void {
    const next = { ...this.#draft, ...patch }
    if (patch.sourceKey && patch.sourceKey !== this.#draft.sourceKey && !patch.model) {
      next.model = undefined
    }
    this.#draft = next
    if (this.owner && this.#source() && this.#project()) {
      rememberNewChatChoice(this.#choice().choice, this.owner)
    }
    this.flush()
  }

  #source(): Source | undefined {
    const usable = catalog.state.get().sources.filter((entry) => entry.status !== 'error')
    return (
      usable.find((entry) => entry.key === this.#draft.sourceKey) ??
      usable.find((entry) => entry.models.length > 0) ??
      usable[0]
    )
  }

  #project() {
    const list = projects.state.get().projects
    return list.find((entry) => entry.path === this.#draft.projectPath) ?? list[0]
  }

  view(): NewChatView {
    const project = this.#project()
    const source = this.#source()
    const model = resolveModel(source, this.#draft.model)
    const offline = !project && projects.state.get().status !== 'ready'
    const path = project?.path ?? (offline ? this.#draft.projectPath : undefined)
    const setup = setupView(
      source,
      model,
      { effort: this.#draft.effort, serviceTier: this.#tier(model) },
      this.#draft.access,
      true,
    )
    if (!source && offline && this.#draft.sourceKey) {
      setup.sourceKey = this.#draft.sourceKey
      setup.model = setup.modelName = this.#draft.model ?? null
      setup.effort = this.#draft.effort ?? null
      setup.tier = this.#draft.tier ?? null
    }
    return {
      projectPath: path ?? null,
      projectName: project?.name ?? path?.split(/[\\/]/).at(-1) ?? null,
      isolate: this.#draft.isolate,
      setup,
    }
  }

  flush(): void {
    this.push(this.view())
  }

  #tier(model: ReturnType<typeof resolveModel>): string | undefined {
    const tier = this.#draft.tier
    return tier && model?.serviceTiers.some((entry) => entry.id === tier) ? tier : undefined
  }

  #choice(projectPath?: string) {
    const project = this.#project()
    const source = this.#source()
    if (!project) throw new Error('Add a project first.')
    if (!source) throw new Error('No provider is ready on the computer.')
    const model = resolveModel(source, this.#draft.model)
    if (projectPath && projectPath !== project.path)
      throw Error('The project changed. Check the draft again.')
    return {
      source,
      choice: {
        projectPath: project.path,
        source: {
          provider: source.provider,
          agent: source.agent,
          connectionId: source.connectionId,
          accountId: source.accountId,
        },
        model: model?.id,
        effort: effortFor(model, this.#draft.effort),
        serviceTier: this.#tier(model),
        approval: this.#draft.access,
        isolate: this.#draft.isolate,
      },
    }
  }

  prepare(projectPath: string) {
    return prepareChat(this.#choice(projectPath).choice)
  }

  async start(
    text: string,
    attachments: string[],
    prepared?: { projectPath: string; threadId: string; submissionId: string },
  ): Promise<{ threadId: string }> {
    const { choice, source } = this.#choice(prepared?.projectPath)
    // The chat opens before the computer lists it, and shows its agent and project meanwhile.
    const started = { source: source.key, project: choice.projectPath }
    if (prepared) startedSources.set(prepared.threadId, started)
    const { threadId } = await startChat(choice, text, attachments, prepared)
    startedSources.set(threadId, started)
    this.#picked.clear()
    return { threadId }
  }
}
