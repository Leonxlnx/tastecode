/**
 * The one form of Settings, wherever something is added or changed: a sheet to write on, as the chat
 * box is. What is written is the main thing and stands first, without a column of labels: a line for
 * its name (`Title`), the words themselves with room for them (`Text`), or a line with a small label
 * over it (`Line`: an address, a key, a command). What is only chosen (a project, a time, a model)
 * stands under it as small buttons that read as a sentence (`Choices`), and the form ends with Cancel
 * and the button that does it, on the same line where there is room.
 *
 * The keys are the same in all of them: Enter in a line goes on to what is still missing, and does it
 * once nothing is; in words that run on it begins a new line (not in those that are one sentence), and
 * Ctrl or ⌘ Enter does it from anywhere. Escape puts the form away; once something was written in it, it asks for a second press,
 * with the keyboard on Cancel meanwhile.
 */
import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import { Fold } from '../Fold'
import { PlusIcon, RunningIcon } from '../icons'
import { reachable } from '../pages/focusReturn'
import { useAsksFirst } from './escape'
import { useInSight } from './parts'
import '../styles/features/forms.css'

/** What is still to be filled in, or was filled in wrong: where Enter goes on to. */
const MISSING = '[data-missing], [aria-invalid="true"]'

/** A field of the form itself: a menu's own search comes by here as well. */
const written = (at: EventTarget) =>
  (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) && at.closest('.f-form')

export function Form({
  name,
  verb,
  ok,
  busy = false,
  error,
  note,
  choices,
  before,
  sight = true,
  onSubmit,
  onCancel,
  children,
}: {
  /** What it does, for screen readers. */
  name: string
  /** What its button says. */
  verb: string
  /** All it needs is there. */
  ok: boolean
  busy?: boolean
  /** Why what it sent was refused. */
  error?: string | undefined
  /** What is good to know before it is done, in a few words beside the buttons. */
  note?: ReactNode
  choices?: ReactNode
  /** What it asks or warns of before it is done, over the buttons. */
  before?: ReactNode
  /** It is unfolded: brought into sight. */
  sight?: boolean
  onSubmit: () => void
  /** None: it stands in a row that is closed by itself. */
  onCancel?: (() => void) | undefined
  children?: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useInSight(form, sight)
  /** Written words are never gone with one key, wherever the keyboard is: the first Escape goes to
      Cancel, and only the next one closes. */
  const asksFirst = () => {
    const out = cancel.current
    if (form.current?.dataset['touched'] === undefined) return false
    if (!reachable(out) || document.activeElement === out) return false
    out.focus()
    return true
  }
  useAsksFirst(asksFirst)
  const send = () => {
    if (ok && !busy) onSubmit()
    else if (!ok) form.current?.querySelector<HTMLElement>(MISSING)?.focus()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Escape' && onCancel && !e.nativeEvent.isComposing && written(e.target)) {
      // Settings itself would only let go of the field.
      e.preventDefault()
      if (!asksFirst()) onCancel()
      return
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.shiftKey || e.altKey) return
    // Menus are drawn elsewhere, but their keys come by here too.
    if (!(e.target as Element).closest('.f-form')) return
    const line =
      e.target instanceof HTMLInputElement ||
      (e.target as HTMLElement).dataset['sentence'] !== undefined
    if (!(e.ctrlKey || e.metaKey) && !line) return
    e.preventDefault()
    send()
  }
  return (
    <form
      ref={form}
      className="f-form"
      aria-label={name}
      noValidate
      onKeyDown={onKeyDown}
      onInput={(e) => {
        if (written(e.target)) e.currentTarget.dataset['touched'] = ''
      }}
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      {children}
      <div className="f-form__bar">
        {choices && <div className="f-form__choices">{choices}</div>}
        {before && <div className="f-form__before">{before}</div>}
        <div className="f-form__acts" data-note={note ? '' : undefined}>
          {note && <span className="f-form__note">{note}</span>}
          {onCancel && (
            <button
              ref={cancel}
              type="button"
              className="yl-set__btn f-form__cancel"
              onClick={onCancel}
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="yl-set__btn yl-set__submit"
            data-ink=""
            disabled={!ok || busy}
          >
            {busy && <RunningIcon kind="chase" />}
            {verb}
          </button>
        </div>
      </div>
      <Fold>
        {error && (
          <p className="f-form__error" data-whole="" role="alert">
            {error}
          </p>
        )}
      </Fold>
    </form>
  )
}

/** The caret in a field as its form unfolds. */
function useStart(field: RefObject<HTMLElement | null>, start: boolean | undefined) {
  useEffect(() => {
    if (!start) return
    const timer = setTimeout(() => {
      const at = field.current
      at?.focus({ preventScroll: true })
      // What is there already is gone on with at its end.
      if (at instanceof HTMLTextAreaElement) at.setSelectionRange(at.value.length, at.value.length)
    }, 60)
    return () => clearTimeout(timer)
  }, [field, start])
}

/** What it is called: the first line, as a title. `end`: what kind of thing it is, beside it. */
export function Title({
  label = 'Name',
  value,
  placeholder,
  max,
  need,
  focus,
  mono,
  error,
  end,
  onChange,
}: {
  label?: string
  value: string
  /** The name it gets when none is given, or what to write. */
  placeholder: string
  max?: number
  /** Without one nothing can be done. */
  need?: boolean
  focus?: boolean
  mono?: boolean
  error?: string | undefined
  end?: ReactNode
  onChange: (value: string) => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const why = useId()
  useStart(field, focus)
  return (
    <div className="f-form__head">
      <input
        ref={field}
        className="f-form__title"
        type="text"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? why : undefined}
        data-missing={(need && value.trim() === '') || undefined}
        data-mono={mono || undefined}
        maxLength={max}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
      {end}
      <Fold>
        {error && (
          <p id={why} className="f-form__error" role="alert">
            {error}
          </p>
        )}
      </Fold>
    </div>
  )
}

/** What can't stand in one line: a break that was pasted, a tab. */
const BREAKS = /\s*[\p{Cc}\p{Zl}\p{Zp}]+\s*/gu

/** Words that run on (a prompt): as many lines as they take. */
export function Text({
  label,
  value,
  placeholder,
  max,
  focus,
  small,
  sentence,
  disabled,
  field: given,
  onChange,
}: {
  label: string
  value: string
  placeholder: string
  max?: number
  focus?: boolean
  /** A further one in a form that has its main one. */
  small?: boolean
  /** One sentence, however long: Enter does it, and a break in it is a space. */
  sentence?: boolean
  disabled?: boolean
  field?: RefObject<HTMLTextAreaElement | null>
  onChange: (value: string) => void
}) {
  const own = useRef<HTMLTextAreaElement>(null)
  const field = given ?? own
  useStart(field, focus)
  return (
    <textarea
      ref={field as Ref<HTMLTextAreaElement>}
      className="f-form__text"
      aria-label={label}
      rows={small ? 1 : 3}
      data-small={small || undefined}
      data-sentence={sentence || undefined}
      disabled={disabled}
      data-missing={value.trim() === '' || undefined}
      maxLength={max}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(sentence ? e.target.value.replace(BREAKS, ' ') : e.target.value)}
    />
  )
}

/** One line with its name small over it: an address, a key, a command. */
export function Line({
  label,
  value,
  placeholder,
  type = 'text',
  mono,
  focus,
  optional,
  error,
  hint,
  end,
  onChange,
}: {
  label: string
  value: string
  placeholder: string
  type?: 'text' | 'password'
  mono?: boolean
  focus?: boolean | undefined
  optional?: boolean
  error?: string | false | undefined
  /** What it comes to, under it. */
  hint?: ReactNode
  end?: ReactNode
  onChange: (value: string) => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const id = useId()
  const why = `${id}-why`
  useStart(field, focus)
  return (
    <div className="f-form__line">
      <label className="f-form__label" htmlFor={id}>
        {label}
      </label>
      <span className="f-form__typed">
        <input
          ref={field}
          id={id}
          className="f-form__input"
          type={type}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? why : undefined}
          data-missing={(!optional && value.trim() === '') || undefined}
          data-mono={mono || undefined}
          value={value}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
        {end}
      </span>
      <Fold>
        {error ? (
          <p id={why} className="f-form__error" role="alert">
            {error}
          </p>
        ) : (
          hint && (
            <p id={why} className="f-form__hint">
              {hint}
            </p>
          )
        )}
      </Fold>
    </div>
  )
}

/** A choice, with the word that ties it to the one before: "at", "in", "with". */
export function Choice({ word, children }: { word?: string; children: ReactNode }) {
  return (
    <span className="f-form__choice">
      {word && (
        <span className="f-form__word" aria-hidden>
          {word}
        </span>
      )}
      {children}
    </span>
  )
}

/** A day or a time among the choices, with the browser's own way to pick one. */
export function When({
  label,
  type,
  value,
  onChange,
}: {
  label: string
  type: 'date' | 'time'
  value: string
  onChange: (value: string) => void
}) {
  return (
    <input
      className="f-form__when"
      type={type}
      aria-label={label}
      data-missing={value === '' || undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

/** The row that adds one to its list. The form stands in its place while it is open. */
export function AddRow({
  label,
  end,
  open,
  disabled,
  onOpen,
  children,
}: {
  label: string
  /** Said beside it. */
  end?: string | false | undefined
  open: boolean
  disabled?: boolean
  onOpen: () => void
  /** The form, while it is open. */
  children?: ReactNode
}) {
  return (
    <>
      <Fold>{open && children}</Fold>
      <div className="yl-acc yl-room" data-still="" data-open={open ? undefined : ''} inert={open}>
        <div className="yl-acc__inner">
          <button
            type="button"
            className="yl-set__add"
            aria-expanded={open}
            disabled={disabled}
            onClick={onOpen}
          >
            <span className="yl-set__icon yl-set__plus">
              <PlusIcon />
            </span>
            {label}
            {end && <span className="yl-set__end">{end}</span>}
          </button>
        </div>
      </div>
    </>
  )
}

/** A row of a list, and in its place the form that changes it. */
export function InPlace({ form, children }: { form: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const open = Boolean(form)
  const was = useRef(open)
  useEffect(() => {
    if (was.current === open) return
    was.current = open
    // The keyboard goes back to the row, which was not there meanwhile.
    if (open || reachable(document.activeElement)) return
    box.current?.querySelector<HTMLElement>('.yl-set__row')?.focus({ preventScroll: true })
  }, [open])
  return (
    <div ref={box}>
      <Fold>{!open && children}</Fold>
      <Fold>{form}</Fold>
    </div>
  )
}
