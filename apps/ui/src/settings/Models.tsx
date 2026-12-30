/**
 * Settings › Models: which models the model picker offers, agent by agent, as the classic
 * client's Settings › Models does it (ModelVisibilityControls.tsx). Each agent you can use is a
 * sheet: its logo and name with how many of its models show, Show all or Hide all, then a
 * switch per model. A model switched off stays out of the picker everywhere (the server keeps
 * the list, `models.setHidden`, so the phone offers the same); a chat already on it keeps it.
 */
import type { Agent } from '@yolren/contracts'
import { logoFor, refreshAgents, useAgents } from '../agents'
import { modelKey } from '../models'
import { RunningIcon } from '../icons'
import { ProviderLogo } from '../ProviderLogo'
import { Heading, PageTop, Toggle } from '../Settings'
import { canSetUp, hideModels } from '../features/agentset/store'
import { Looking } from './Looking'
import { Nothing } from './parts'
import '../styles/features/agentset.css'

/** `alone`: on the agent's own page, which has its name already. */
function AgentModels({ agent, alone = false }: { agent: Agent; alone?: boolean }) {
  const models = agent.models ?? []
  const keys = models.map((model) => modelKey(agent.id, model.id))
  const shown = models.filter((model) => !model.hidden).length
  const hiddenKeys = keys.filter((_, at) => models[at]!.hidden)
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card" data-alone={alone || undefined}>
        <div className="yl-set__agent">
          {alone ? (
            <span className="yl-set__agent-name">In the model picker</span>
          ) : (
            <>
              <span className="yl-set__icon">
                <ProviderLogo src={logoFor(agent)} />
              </span>
              <span className="yl-set__agent-name">{agent.name}</span>
            </>
          )}
          <span className="yl-set__version">
            {shown === models.length
              ? `All ${models.length} shown`
              : `${shown} of ${models.length} shown`}
          </span>
          {/* One button for whichever way is left: all of them back, or all of them away. */}
          <button
            className="yl-set__btn"
            aria-label={
              hiddenKeys.length > 0
                ? `Show all ${agent.name} models in the model picker`
                : `Hide all ${agent.name} models from the model picker`
            }
            onClick={() =>
              hideModels(hiddenKeys.length > 0 ? hiddenKeys : keys, !hiddenKeys.length)
            }
          >
            {hiddenKeys.length > 0 ? 'Show all' : 'Hide all'}
          </button>
        </div>
        {models.map((model, at) => (
          <Toggle
            key={model.id}
            label={model.name}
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

/** One agent's models, on its own page. */
export function ModelsOf({ agent }: { agent: Agent }) {
  if (!canSetUp()) return null
  if ((agent.models?.length ?? 0) > 0) return <AgentModels agent={agent} alone />
  if (agent.modelsState === 'failed') return <FailedModels agent={agent} />
  // Signed in, it is still asked for them, or has none: signing in is not what is missing.
  if (agent.modelsState === 'loading')
    return (
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <p className="yl-set__loading">
            <RunningIcon kind="chase" />
            Asking {agent.name}…
          </p>
        </div>
      </div>
    )
  const signedIn = agent.accounts.some((one) => one.signedIn)
  return (
    <div className="yl-set__sheet">
      <Nothing
        of="models"
        title="No models yet"
        about={signedIn ? `${agent.name} lists none.` : `Sign in to ${agent.name} to see them.`}
      />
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
      <PageTop title="Models" />
      <Heading title="In the model picker" />
      {!canSetUp() ? null : !known ? (
        <Looking />
      ) : listed.length === 0 && failed.length === 0 ? (
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            <Nothing
              of="models"
              title="No models yet"
              about="Sign in to an agent to see its models."
            />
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
