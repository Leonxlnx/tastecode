/**
 * What stands beside the editor in place of the New chat page: a chat and a changed file made up to
 * look at, in the chat's own styles, so every colour of a theme can be seen without looking for a
 * chat that has them all. A switch over the page turns between them.
 */
import { useLayoutEffect, useRef } from 'react'
import { CodeBlock } from '../../chat/CodeBlock'
import { Segments } from '../../Settings'
import { ChatBackdrop } from '../backdrop/home'
import { turnToScene, useEditor, type Scene } from './editor'
import '../../styles/chat.css'
import '../../styles/panel.css'
import '../../styles/features/themes.css'

const SCENES: { id: Scene; label: string }[] = [
  { id: 'start', label: 'New chat' },
  { id: 'chat', label: 'Chat' },
  { id: 'code', label: 'Code' },
]

export default function ThemeSample() {
  const view = useEditor()
  const turn = useRef<HTMLDivElement>(null)
  const scene = view?.scene
  // The page under an example is inert, so a focus that was in it is nowhere: the switch takes it.
  useLayoutEffect(() => {
    if (!scene || scene === 'start') return
    const { activeElement: active, body } = document
    if (active && active !== body && !active.closest('[inert]')) return
    turn.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true })
  }, [scene])
  if (!view) return null
  return (
    <>
      {view.scene !== 'start' && (
        <div className="yl-sample" aria-label="An example">
          <ChatBackdrop />
          <div className="yl-sample__page" key={view.scene} inert>
            {view.scene === 'chat' ? <Chat /> : <Code />}
          </div>
        </div>
      )}
      <div className="yl-sample__turn" ref={turn}>
        <Segments<Scene>
          label="Show the theme on"
          value={view.scene}
          onChange={(scene) => turnToScene(scene)}
          options={SCENES}
        />
      </div>
    </>
  )
}

const You = ({ children }: { children: string }) => (
  <div className="yl-msg">
    <div className="yl-msg__row">
      <div className="yl-msg__bubble">{children}</div>
    </div>
  </div>
)

const SNIPPET = `// The next train, or nothing after the last one
export function nextTrain(from: Station, now = Date.now()): Train | undefined {
  const later = from.trains.filter((train) => train.leaves > now)
  return later.length > 0 ? later[0] : undefined
}`

function Chat() {
  return (
    <>
      <You>The board shows trains that have already left. Can you fix that?</You>
      <div className="yl-md">
        <p>
          It compared the time with the first train of the day only. Now it looks at every departure
          and takes the next one, see{' '}
          <span className="yl-md__link" role="link" aria-disabled>
            board.ts
          </span>
          . <strong>All 24 tests pass.</strong>
        </p>
        <CodeBlock lang="ts" text={SNIPPET} closed />
      </div>
      <You>Great. What happens after midnight?</You>
      <div className="yl-md">
        <p>
          The board stays empty until the first train of the new day is known, with a line that says
          when it leaves.
        </p>
      </div>
    </>
  )
}

type Line = [kind: 'same' | 'add' | 'del', n: number, text: string]
const LINES: Line[] = [
  ['same', 12, "import { clock } from './clock'"],
  ['same', 13, ''],
  ['same', 14, 'export function board(from: Station) {'],
  ['del', 15, '  const next = from.trains[0]'],
  ['del', 16, '  return next.leaves > clock.now ? [next] : []'],
  ['add', 15, '  const now = clock.now()'],
  ['add', 16, '  return from.trains'],
  ['add', 17, '    .filter((train) => train.leaves > now)'],
  ['add', 18, '    .slice(0, 5)'],
  ['same', 19, '}'],
]
const SIGN = { same: '', add: '+', del: '−' }

function Code() {
  return (
    <>
      <div className="yl-md">
        <p>
          Two lines went, four came in <code>board.ts</code>:
        </p>
      </div>
      <div className="yl-diff yl-sample__diff">
        {LINES.map(([kind, n, text], at) => (
          <div key={at} className="yl-diff__line" data-kind={kind === 'same' ? undefined : kind}>
            <span className="yl-diff__n">{n}</span>
            <span className="yl-diff__sign">{SIGN[kind]}</span>
            <span className="yl-diff__text">{text || ' '}</span>
          </div>
        ))}
      </div>
      <div className="yl-md">
        <CodeBlock lang="ts" text={SNIPPET} closed />
      </div>
    </>
  )
}
