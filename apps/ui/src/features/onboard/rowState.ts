/** What an agent's row in the setup says and offers (AgentsStep.tsx). */
import type { Agent, AgentChoice, AgentRun } from '@yolren/contracts'
import { cancelSignIn, nameOf, signIn as signInTo } from '../../agents'
import { plainProblem } from '../../settings/problem'
import { installAgent, listAgent, stopRun } from '../agentset/store'

/** How a row reads: `ready` (a check), `busy` (it works on it), `idle` (quiet words), `problem`. */
export type RowTone = 'ready' | 'busy' | 'idle' | 'problem'

export type RowAction = {
  label: string
  run: () => void
  aria?: string
}

export type RowState = {
  tone: RowTone
  /** The row's few words beside the action; none where the action says it all. */
  text?: string
  /** The one thing to do with it. */
  act?: RowAction
  /** A longer word for a hover (the account it is signed in as). */
  hint?: string
}

/** What an agent's row says and offers, as few words as can say it. Nothing here starts
    anything; each action starts only from its button. */
export function rowState(
  choice: AgentChoice,
  agent: Agent | undefined,
  run: AgentRun | undefined,
  /** Its install ended well a while ago. */
  late = false,
): RowState {
  if (run?.phase === 'running')
    return {
      tone: 'busy',
      text: 'Installing…',
      ...(run.line ? { hint: run.line } : {}),
      act: {
        label: 'Stop',
        aria: `Stop installing ${choice.name}`,
        run: () => stopRun(choice.id),
      },
    }
  // It is in, and the look at this computer that finds it is under way.
  if (run?.phase === 'done' && !choice.installed)
    return late
      ? {
          tone: 'problem',
          text: 'Not found after installing',
          act: {
            label: 'Try again',
            aria: `Install ${choice.name} again`,
            run: () => installAgent(choice.id),
          },
        }
      : { tone: 'busy', text: 'Checking…' }
  if (choice.installed === null) return { tone: 'busy', text: 'Looking…' }
  if (!choice.installed) {
    const install: RowAction = {
      label: run?.phase === 'failed' ? 'Try again' : 'Set up',
      aria: `Set up ${choice.name}: install it, then sign in`,
      run: () => installAgent(choice.id),
    }
    if (choice.canInstall)
      return run?.phase === 'failed'
        ? {
            tone: 'problem',
            text: 'Couldn’t install',
            ...(run.line ? { hint: run.line } : {}),
            act: install,
          }
        : { tone: 'idle', act: install }
    const page = agent?.install?.url
    return page
      ? {
          tone: 'idle',
          act: {
            label: 'Get it',
            aria: `Get ${choice.name} from its website`,
            run: () => openPage(page),
          },
        }
      : { tone: 'idle', text: 'Not installed' }
  }
  if (!choice.added || !agent)
    return {
      tone: 'idle',
      act: { label: 'Add', aria: `Add ${choice.name}`, run: () => listAgent(choice.id, true) },
    }
  const account = agent.accounts.find((one) => one.id === agent.active)
  const signIn: RowAction | undefined =
    account && agent.login
      ? {
          label: 'Sign in',
          aria: `Sign in to ${choice.name}`,
          run: () => signInTo(agent.id, account.id),
        }
      : undefined
  if (account?.signingIn)
    return {
      tone: 'busy',
      text: account.signingIn === 'browser' ? 'Finish in your browser' : 'Signing in…',
      act: {
        label: 'Cancel',
        aria: `Stop signing in to ${choice.name}`,
        run: () => cancelSignIn(agent.id, account.id),
      },
    }
  // The reason in a few words; the tool's own sentence ("CLI could not start. Check the
  // executable…") only on hover.
  if (account?.problem)
    return {
      tone: 'problem',
      text: 'Not ready',
      hint: plainProblem(account.problem),
      ...(signIn ? { act: signIn } : {}),
    }
  if (account?.signedIn) return { tone: 'ready', text: 'Signed in', hint: nameOf(agent, account) }
  if (account?.signedIn === false && signIn) return { tone: 'idle', act: signIn }
  if (account?.signedIn === null) return { tone: 'busy', text: 'Checking…' }
  return { tone: 'ready', text: 'Ready' }
}

/** A page in the person's own browser (the desktop shell sends a window.open there). */
const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')
