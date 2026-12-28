/**
 * Settings › Keyboard shortcuts. The keys of the app's own shortcuts are buttons: press one, then
 * the new keys. Backspace takes the key away, Escape leaves it as it was. Keys that already do
 * something say what, and can be taken from another shortcut in one press. A changed one offers
 * its own key back, and the page all of them.
 */
import { useEffect, useRef, useState } from 'react'
import { Heading } from '../../Settings'
import { resetKey, whoHas } from '../../appKeys'
import { holdMenuKeys } from '../menubar/bar'
import {
  chooseKeys,
  chosenFrom,
  keyLabel,
  resetKeys,
  useKeys,
  type Choices,
  type Chosen,
  type KeyId,
} from './keys'
import '../../styles/features/shortcuts.css'

const MAC = navigator.userAgent.includes('Mac')

export type ShortcutRow = {
  label: string
  keys: string
  id?: KeyId | undefined
  /** Said after the name: where the key does not work. */
  note?: string | undefined
}

const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'Dead'])

type Trouble = { text: string; take?: { from: KeyId; key: Chosen } }

/** The keys of one press, one cap each: "⇧⌘A" is three, "Ctrl Shift A" as well. */
export function capsOf(press: string): string[] {
  return press.split(' ').flatMap((word) => {
    const signs = /^[⌃⌥⇧⌘]+/.exec(word)?.[0] ?? ''
    const rest = word.slice(signs.length)
    return [...signs, ...(rest ? [rest] : [])]
  })
}

/** What stands between two presses. */
const BETWEEN = /\s+(or|–|-)\s+/

function Caps({ keys }: { keys: string }) {
  // Every other part is the word between two presses.
  return keys.split(BETWEEN).map((part, at) =>
    at % 2 === 1 ? (
      <span key={at} className="yl-set__or">
        {part}
      </span>
    ) : (
      <span key={at} className="f-caps">
        {capsOf(part).map((cap, i) => (
          <kbd key={i} className="f-cap">
            {cap}
          </kbd>
        ))}
      </span>
    ),
  )
}

/** Listens for the new keys of one shortcut. */
function Asking({ id, label, onDone }: { id: KeyId; label: string; onDone: () => void }) {
  const [trouble, setTrouble] = useState<Trouble | null>(null)
  const field = useRef<HTMLButtonElement>(null)
  const take = useRef<HTMLButtonElement>(null)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })
  useEffect(() => field.current?.focus({ preventScroll: true }), [])
  // A key the Mac's menu bar has would never get here (⌃Tab).
  useEffect(() => holdMenuKeys(), [])
  useEffect(() => {
    // Before everything else in the window: the keys pressed now are a choice, not a command.
    const onKey = (e: KeyboardEvent) => {
      // An item of the desktop's menu, not a key (appKeys.ts).
      if (e.detail > 0) return
      // The offer's own button is pressed with the keyboard as any other.
      if (
        document.activeElement === take.current &&
        (e.key === 'Enter' || e.key === ' ') &&
        !e.ctrlKey &&
        !e.metaKey
      )
        return
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey
      if (e.key === 'Tab' && plain) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat || MODIFIERS.has(e.key)) return
      if (e.key === 'Escape') return done.current()
      if ((e.key === 'Backspace' || e.key === 'Delete') && plain) {
        chooseKeys({ [id]: null })
        return done.current()
      }
      const key = chosenFrom(e)
      if (!key)
        return setTrouble({
          text:
            e.ctrlKey && e.altKey
              ? 'That can’t be used on this keyboard.'
              : MAC
                ? 'Use ⌘ or ⌃ with a letter, a number or a sign.'
                : 'Use Ctrl with a letter, a number or a sign.',
        })
      const other = whoHas(e, id)
      if (other)
        return setTrouble({
          text: `${keyLabel(key)} is used for “${other.label}”.`,
          ...(other.id ? { take: { from: other.id, key } } : {}),
        })
      chooseKeys({ [id]: key })
      done.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [id])
  return (
    <span
      className="yl-keys__asking"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onDone()
      }}
    >
      <span className="yl-keys__say" role="status">
        {trouble?.text ?? 'Backspace for none'}
      </span>
      <button
        ref={field}
        className="yl-keys__field"
        aria-label={`New keys for ${label}`}
        onClick={onDone}
      >
        Press keys
      </button>
      {/* Drawn before the field, but the Tab key goes on to it from there. */}
      {trouble?.take && (
        <button
          ref={take}
          className="yl-set__btn"
          onClick={() => {
            const { from, key } = trouble.take!
            chooseKeys({ [from]: null, [id]: key })
            onDone()
          }}
        >
          Use it here
        </button>
      )}
    </span>
  )
}

export function ShortcutsPage({
  groups,
}: {
  groups: (chosen: Choices) => { name: string; rows: ShortcutRow[] }[]
}) {
  const chosen = useKeys().choices
  const [asking, setAsking] = useState<KeyId | null>(null)
  const page = useRef<HTMLDivElement>(null)
  const back = useRef<KeyId | null>(null)
  const stop = (id: KeyId) => {
    back.current = id
    setAsking((now) => (now === id ? null : now))
  }
  // The keyboard goes back to the row it was on, unless it went elsewhere meanwhile.
  useEffect(() => {
    if (asking || !back.current) return
    const id = back.current
    back.current = null
    const at = document.activeElement
    if (at && at !== document.body) return
    page.current
      ?.querySelector<HTMLElement>(`[data-key-id="${id}"]`)
      ?.focus({ preventScroll: true })
  }, [asking])
  return (
    <div ref={page}>
      {groups(chosen).map((group, at) => (
        <div key={group.name}>
          <Heading title={group.name}>
            {at === 0 && Object.keys(chosen).length === 0 && (
              <span className="f-set__aside">Click a key to change it</span>
            )}
            {at === 0 && Object.keys(chosen).length > 0 && (
              <button
                className="yl-set__btn"
                onClick={() => {
                  resetKeys()
                  // It goes with its press.
                  page.current
                    ?.querySelector<HTMLElement>('[data-key-id]')
                    ?.focus({ preventScroll: true })
                }}
              >
                Reset all
              </button>
            )}
          </Heading>
          <div className="yl-set__sheet">
            <div className="yl-set__card yl-set__keys">
              {group.rows.map(({ id, label, keys, note }) => (
                <div key={label} className="yl-set__keyrow">
                  <span>
                    {label}
                    {/* Gives its room to what the row says while it asks: the rows below stay put. */}
                    {note && (id === undefined || asking !== id) && (
                      <span className="yl-keys__note"> {note}</span>
                    )}
                  </span>
                  <span className="yl-set__caps">
                    {id === undefined ? (
                      <Caps keys={keys} />
                    ) : asking === id ? (
                      <Asking id={id} label={label} onDone={() => stop(id)} />
                    ) : (
                      <>
                        {chosen[id] !== undefined && (
                          <button
                            className="yl-set__btn"
                            aria-label={`Reset ${label}`}
                            onClick={() => {
                              resetKey(id)
                              page.current
                                ?.querySelector<HTMLElement>(`[data-key-id="${id}"]`)
                                ?.focus({ preventScroll: true })
                            }}
                          >
                            Reset
                          </button>
                        )}
                        <button
                          className="yl-keys__change yl-hov"
                          data-key-id={id}
                          aria-label={`${label}: ${keys || 'no key'}. Change`}
                          onClick={() => setAsking(id)}
                        >
                          {keys ? (
                            <Caps keys={keys} />
                          ) : (
                            <span className="yl-keys__none">None</span>
                          )}
                        </button>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
