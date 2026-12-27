/** The menu bar's Agent menu (bar.ts), from the chat box of the page that's up: what the next
    message goes to and how it works, the choices of the box's own menus. */
import { effortName, type Entry, type Model, type Provider } from '../../models'
import { fastTierOf, toggleFast, useFast } from '../agentset/fast'
import { useModeOf, type Mode, type useEffortScale } from '../agentset/modes'
import { WAITS, waitName, type Wait } from '../questions/wait'
import { useMenuBar, type Row } from './bar'

export type BoxNow = {
  providers: readonly Provider[]
  /** The model in use, by the picker's key. */
  model: string
  efforts: { names: readonly string[]; at: number }
  /** What stands beside the effort (Ultracode), and Fast, where the model has them. */
  beside: Pick<Mode, 'name' | 'on'> | undefined
  fast: boolean | undefined
  modes: readonly { id: string; label: string }[]
  mode: string
  /** Whether the agent may ask, and how long a question waits; undefined where it can't. */
  questions: { on: boolean; wait: Wait } | undefined
}

export type BoxActs = {
  model: (id: string) => void
  /** The box's own picker, with every model and what each is for. */
  models: () => void
  effort: (at: number) => void
  beside: () => void
  fast: () => void
  mode: (id: string) => void
  questions: () => void
  wait: (wait: Wait) => void
}

/** More than these in one menu is a list to scroll: each agent then has a menu of its own. */
const MOST_TOGETHER = 24
/** Some agents bring hundreds; the picker, one row below, has them all and a search. */
const MOST_EACH = 25

const listed = (provider: Provider, model: string) => {
  let left = MOST_EACH
  return provider.models.filter((one: Model) => one.id === model || (!one.older && left-- > 0))
}

export function boxRows(now: BoxNow, act: BoxActs): Row[] {
  const agents = now.providers.map((provider) => ({
    name: provider.name,
    rows: listed(provider, now.model).map((one): Row => ({
      id: `model:${one.id}`,
      label: one.name,
      on: one.id === now.model,
      run: () => act.model(one.id),
    })),
  }))
  const count = agents.reduce((sum, one) => sum + one.rows.length, 0)
  const models: Row[] =
    agents.length === 1
      ? agents[0]!.rows
      : count > MOST_TOGETHER
        ? agents.map(({ name, rows }) => ({ label: name, rows }))
        : agents.flatMap(({ name, rows }) => [{ title: name }, ...rows])
  const { questions } = now
  // A time typed in stands between those there are to pick.
  const waits =
    !questions || WAITS.some((one) => one === questions.wait)
      ? [1, 2, 5, 10, 15, 30, 60, null, ...(questions ? [questions.wait] : [])]
      : [1, 2, 5, 10, 15, 30, 60, null, questions.wait]
  const times = [...new Set(waits)].toSorted((a, b) => (a ?? Infinity) - (b ?? Infinity))
  return [
    {
      label: 'Model',
      icon: 'cpu',
      rows: [
        ...models,
        ...(models.length ? ['line' as const] : []),
        { id: 'models:all', label: 'All Models…', icon: 'square.grid.2x2', run: act.models },
      ],
    },
    {
      label: 'Effort',
      icon: 'gauge.with.dots.needle.50percent',
      off: now.efforts.names.length === 0,
      rows: now.efforts.names.map((name, at) => ({
        id: `effort:${at}`,
        label: name,
        on: at === now.efforts.at,
        run: () => act.effort(at),
      })),
    },
    ...(now.beside
      ? [
          {
            id: 'beside',
            label: now.beside.name,
            icon: 'bolt.horizontal',
            on: now.beside.on,
            run: act.beside,
          },
        ]
      : []),
    ...(now.fast === undefined
      ? []
      : [{ id: 'fast', label: 'Fast', icon: 'bolt', on: now.fast, run: act.fast }]),
    'line',
    {
      label: 'Mode',
      icon: 'hand.raised',
      rows: now.modes.map(({ id, label }) => ({
        id: `mode:${id}`,
        label,
        on: id === now.mode,
        run: () => act.mode(id),
      })),
    },
    ...(questions
      ? ([
          {
            id: 'questions',
            label: 'Ask Me Questions',
            icon: 'questionmark.bubble',
            on: questions.on,
            run: act.questions,
          },
          {
            label: 'Time to Answer',
            icon: 'timer',
            off: !questions.on,
            rows: times.map((wait) => ({
              id: `wait:${wait ?? 'none'}`,
              label: waitName(wait),
              on: wait === questions.wait,
              run: () => act.wait(wait),
            })),
          },
        ] satisfies Row[])
      : []),
  ]
}

/** Drawn by the chat box while its page is up; it shows nothing itself. */
export function BoxMenu({
  on,
  model,
  scale,
  ...rest
}: {
  on: boolean
  model: Entry
  scale: ReturnType<typeof useEffortScale>
} & Pick<BoxNow, 'providers' | 'modes' | 'mode' | 'questions'> & {
    onModel: (id: string) => void
    onModels: () => void
    onMode: (id: string) => void
    onQuestions: () => void
    onWait: (wait: Wait) => void
  }) {
  const fast = useFast()
  const beside = useModeOf(model.id) ?? scale.mode
  useMenuBar(
    'box',
    () => ({
      agent: boxRows(
        {
          ...rest,
          model: model.id,
          // A mode that runs in place of the level leaves none of them chosen.
          efforts: {
            names: scale.levels.map(effortName),
            at: beside?.instead && beside.on ? -1 : scale.at,
          },
          beside,
          fast: fastTierOf(model.id) ? fast : undefined,
        },
        {
          model: rest.onModel,
          models: rest.onModels,
          effort: scale.choose,
          beside: () => beside?.set(!beside.on),
          fast: toggleFast,
          mode: rest.onMode,
          questions: rest.onQuestions,
          wait: rest.onWait,
        },
      ),
    }),
    on,
  )
  return null
}
