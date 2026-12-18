/**
 * Settings › Models: which models the model picker offers, agent by agent, as the classic
 * client's Settings › Models does it (ModelVisibilityControls.tsx). Each agent you can use is a
 * sheet: its logo and name with how many of its models show, Show all and Hide all, then a
 * switch per model. A model switched off stays out of the picker everywhere (the server keeps
 * the list, `models.setHidden`, so the phone offers the same); a chat already on it keeps it.
 */
import type { Agent } from '@yolren/contracts'
import { logoFor, refreshAgents, useAgents } from '../agents'
import { modelKey } from '../models'
import { ProviderLogo } from '../ProviderLogo'
import { Heading, Toggle } from '../Settings'
import { canSetUp, hideModels } from '../features/agentset/store'
import { Looking } from './Looking'
import '../styles/features/agentset.css'

/** Models: a solid stack of three layers, the top one whole. */
export function ModelsIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M7.4 1.45a1.3 1.3 0 0 1 1.2 0l5.35 2.75a.9.9 0 0 1 0 1.6L8.6 8.55a1.3 1.3 0 0 1-1.2 0L2.05 5.8a.9.9 0 0 1 0-1.6Z" />
      <path d="M2.4 7.6 7.4 10.15a1.3 1.3 0 0 0 1.2 0l5-2.55.35.2a.9.9 0 0 1 0 1.6L8.6 12.15a1.3 1.3 0 0 1-1.2 0L2.05 9.4a.9.9 0 0 1 0-1.6Z" />
      <path d="M2.4 11.2 7.4 13.75a1.3 1.3 0 0 0 1.2 0l5-2.55.35.2a.9.9 0 0 1 0 1.6l-5.35 2.6a1.3 1.3 0 0 1-1.2 0L2.05 13a.9.9 0 0 1 0-1.6Z" />
    </svg>
  )
}

function AgentModels({ agent }: { agent: Agent }) {
  const models = agent.models ?? []
  const keys = models.map((model) => modelKey(agent.id, model.id))
  const shown = models.filter((model) => !model.hidden).length
  const hiddenKeys = keys.filter((_, at) => models[at]!.hidden)
  const shownKeys = keys.filter((_, at) => !models[at]!.hidden)
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card">
        <div className="yl-set__agent">
          <span className="yl-set__icon">
            <ProviderLogo src={logoFor(agent)} />
          </span>
          <span className="yl-set__agent-name">{agent.name}</span>
          <span className="yl-set__version">
            {shown === models.length
              ? `All ${models.length} shown`
              : `${shown} of ${models.length} shown`}
          </span>
          <span className="f-agentset-bulk">
            <button
              className="yl-set__btn"
              disabled={hiddenKeys.length === 0}
              aria-label={`Show all ${agent.name} models in the model picker`}
              onClick={() => hideModels(hiddenKeys, false)}
            >
              Show all
            </button>
            <button
              className="yl-set__btn"
              disabled={shownKeys.length === 0}
              aria-label={`Hide all ${agent.name} models from the model picker`}
              onClick={() => hideModels(shownKeys, true)}
            >
              Hide all
            </button>
          </span>
        </div>
        {models.map((model, at) => (
          <Toggle
            key={model.id}
            label={model.name}
            detail={model.description ?? ''}
            on={!model.hidden}
            onChange={(on) => hideModels([keys[at]!], !on)}
          />
        ))}
      </div>
    </div>
  )
}

/** An agent whose models couldn't be read: said so, with the page's way to read them again. */
function FailedModels({ agent }: { agent: Agent }) {
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card">
        <div className="yl-set__agent">
          <span className="yl-set__icon">
            <ProviderLogo src={logoFor(agent)} />
          </span>
          <span className="yl-set__agent-name">{agent.name}</span>
          <span className="yl-set__version">Its models didn’t load</span>
          <span className="f-agentset-bulk">
            <button className="yl-set__btn" onClick={refreshAgents}>
              Try again
            </button>
          </span>
        </div>
      </div>
    </div>
  )
}

export function Models() {
  const { known, agents } = useAgents()
  const listed = agents.filter((agent) => (agent.models?.length ?? 0) > 0)
  // TasteCode's: "No models yet. Sign in" was also said when the lists failed to load.
  const failed = agents.filter(
    (agent) => agent.modelsState === 'failed' && (agent.models?.length ?? 0) === 0,
  )
  return (
    <>
      <Heading title="Model picker" />
      <p className="yl-set__hint">
        The models each agent offers. One switched off stays out of the model picker; a chat already
        on it keeps it.
      </p>
      {!canSetUp() ? null : !known ? (
        <Looking />
      ) : listed.length === 0 && failed.length === 0 ? (
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            <p className="yl-set__loading">No models yet. Sign in to an agent to see its models.</p>
          </div>
        </div>
      ) : (
        <>
          {listed.map((agent) => (
            <AgentModels key={agent.id} agent={agent} />
          ))}
          {failed.map((agent) => (
            <FailedModels key={agent.id} agent={agent} />
          ))}
        </>
      )}
    </>
  )
}
