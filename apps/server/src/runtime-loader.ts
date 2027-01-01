import type { CustomHarness, CustomHarnessVerification, ProviderId } from '@harness/contracts'
import type {
  AgentSession,
  ProviderRuntime,
  SavedSession,
  SwitchedModel,
  StartOptions,
  TurnOptions,
} from './adapters.js'
import { PRODUCT_NAME } from '@harness/contracts'
import { agentStarts } from './hidden-consoles.js'
import { leftOverAgentsEnded } from './left-over-agents.js'
import { retryableLazy } from './retryable-lazy.js'
import { PROVIDER_CAPABILITIES } from './provider-capabilities.js'
import { assertProviderOffered, providerOffered } from './provider-edition.js'

type AdaptersModule = typeof import('./adapters.js')

let adaptersRequested = false
const loadAdapters = retryableLazy<AdaptersModule>(() => {
  adaptersRequested = true
  return import('./adapters.js')
})

/** Stops model listings still running; none can run before a runtime was loaded. */
export async function stopModelListings(): Promise<void> {
  if (!adaptersRequested) return
  await (await loadAdapters()).stopModelListings()
}

function deferredRuntime(
  load: () => Promise<ProviderRuntime>,
  supportsResume: boolean,
  supportsFork = false,
): ProviderRuntime {
  const resolve = retryableLazy(load)
  /** For a session: not beside an agent of an earlier server that still holds the chat. */
  const alone = async () => {
    const [loaded] = await Promise.all([resolve(), leftOverAgentsEnded()])
    agentStarts()
    return loaded
  }
  const deferred: ProviderRuntime = {
    async start(workspacePath, options) {
      return (await alone()).start(workspacePath, options)
    },
    async listModels(agent, read, launch) {
      return (await resolve()).listModels(agent, read, launch)
    },
  }
  if (supportsResume) {
    deferred.resume = async (threadId, workspacePath, options) => {
      const loaded = await alone()
      if (!loaded.resume) throw new Error('provider runtime cannot resume')
      return loaded.resume(threadId, workspacePath, options)
    }
  }
  if (supportsFork) {
    deferred.fork = async (workspacePath, from, options) => {
      const loaded = await alone()
      if (!loaded.fork) throw new Error('provider runtime cannot carry a session on')
      return loaded.fork(workspacePath, from, options)
    }
  }
  return deferred
}

export function providerRuntime(
  provider: ProviderId,
  onLog: (line: string) => void,
  resolveHarness: (id: string) => CustomHarness | undefined = () => undefined,
  accountHome?: string,
): ProviderRuntime {
  if (provider === 'api') {
    // Only a build that offers OpenCode points there; a release build does not.
    throw new Error(
      providerOffered('opencode')
        ? `API key connections were removed from ${PRODUCT_NAME}. This chat stays readable; to use your own key, sign in to OpenCode with it.`
        : `API key connections were removed from ${PRODUCT_NAME}. This chat stays readable.`,
    )
  }
  assertProviderOffered(provider)
  const { resume, forkSession } = PROVIDER_CAPABILITIES[provider]
  return deferredRuntime(
    async () =>
      (await loadAdapters()).providerRuntime(provider, onLog, resolveHarness, accountHome),
    resume,
    forkSession,
  )
}

export async function verifyCustomHarness(
  harness: CustomHarness,
  workspacePath?: string,
  onLog?: (line: string) => void,
): Promise<CustomHarnessVerification> {
  assertProviderOffered(harness.provider)
  return (await loadAdapters()).verifyCustomHarness(harness, workspacePath, onLog)
}

export type {
  AgentSession,
  ProviderRuntime,
  SavedSession,
  StartOptions,
  SwitchedModel,
  TurnOptions,
}
