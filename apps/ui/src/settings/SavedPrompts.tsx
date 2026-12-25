/**
 * Settings › General › Saved prompts: texts of yours the chat box's `/` menu puts into the box
 * (features/prompts/prompts.ts). Built from Settings' own sheets, rows and forms, as Schedules
 * is: a row for each opens to its text, Edit and Remove; "New prompt" unfolds the form.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PromptsState, SavedPrompt } from '@yolren/contracts'
import { removePrompt, savePrompt, typedName, usePrompts } from '../features/prompts/prompts'
import { PlusIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { Field, Heading } from '../Settings'
import '../styles/features/prompts.css'

/** As the server takes them (packages/contracts, `SavedPromptSchema`). */
const NAME_MAX = 60
const TEXT_MAX = 20_000

export function SavedPrompts() {
  const prompts = usePrompts()
  const [chosen, setEditing] = useState<SavedPrompt | null>(null)
  // One that is removed meanwhile takes its form with it.
  const editing = prompts.list.some((one) => one.id === chosen?.id) ? chosen : null
  const [adding, setAdding] = useState(false)
  const close = useCallback(() => {
    setAdding(false)
    setEditing(null)
  }, [])
  if (!prompts.known || !prompts.available) return null
  const formOpen = adding || editing !== null
  return (
    <>
      <Heading title="Saved prompts" />
      <p className="yl-set__hint">
        Type / in the chat box and pick one to put its text there. You send it yourself.
      </p>
      <div className="yl-set__sheet">
        {prompts.list.length > 0 && (
          <div className="yl-set__card">
            {prompts.list.map((prompt) => (
              <PromptRow
                key={prompt.id}
                prompt={prompt}
                onEdit={() => {
                  setAdding(false)
                  setEditing(prompt)
                }}
              />
            ))}
          </div>
        )}
        <button
          className="yl-set__add"
          aria-expanded={formOpen}
          onClick={() => {
            setEditing(null)
            setAdding(!formOpen)
          }}
        >
          <span className="yl-set__icon yl-set__plus" data-open={formOpen || undefined}>
            <PlusIcon />
          </span>
          New prompt
        </button>
        <div className="yl-acc" data-open={formOpen || undefined} inert={!formOpen}>
          <div className="yl-acc__inner">
            {formOpen && (
              <PromptForm
                key={editing?.id ?? 'new'}
                editing={editing}
                prompts={prompts}
                onDone={close}
              />
            )}
          </div>
        </div>
        {prompts.failed && !formOpen && (
          <p className="yl-set__note yl-set__note--error" role="alert">
            {prompts.failed}
          </p>
        )}
      </div>
    </>
  )
}

function PromptRow({ prompt, onEdit }: { prompt: SavedPrompt; onEdit: () => void }) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
          }}
        >
          <span className="yl-set__name">{prompt.name}</span>
          <span className="yl-set__state">/{typedName(prompt.name)}</span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note f-prompts-text">{prompt.text}</p>
            <div className="yl-set__ask">
              {asking && <span>Remove {prompt.name}?</span>}
              <button className="yl-set__btn" onClick={asking ? () => setAsking(false) : onEdit}>
                {asking ? 'Cancel' : 'Edit'}
              </button>
              <button
                className="yl-set__btn"
                data-ink={asking ? '' : undefined}
                onClick={asking ? () => removePrompt(prompt.id) : () => setAsking(true)}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function PromptForm({
  editing,
  prompts,
  onDone,
}: {
  editing: SavedPrompt | null
  prompts: PromptsState
  onDone: () => void
}) {
  const [name, setName] = useState(editing?.name ?? '')
  const [text, setText] = useState(editing?.text ?? '')
  // Closes once what it sent is kept, and stays with its words where that was refused.
  const sent = useRef<PromptsState | null>(null)
  useEffect(() => {
    if (!sent.current || prompts === sent.current || prompts.saving) return
    sent.current = null
    if (!prompts.failed) onDone()
  }, [prompts, onDone])
  const ok = name.trim() !== '' && text.trim() !== '' && !prompts.saving
  return (
    <form
      className="yl-set__form"
      aria-label={editing ? `Change ${editing.name}` : 'New prompt'}
      onSubmit={(e) => {
        e.preventDefault()
        if (!ok) return
        sent.current = prompts
        savePrompt({
          ...(editing ? { id: editing.id } : {}),
          name: name.trim().slice(0, NAME_MAX),
          text: text.trim().slice(0, TEXT_MAX),
        })
      }}
    >
      <Field label="Name" value={name} placeholder="Review" focus onChange={setName} />
      <label className="yl-np__field">
        <span className="yl-np__label">Prompt</span>
        <textarea
          className="yl-np__input"
          rows={4}
          maxLength={TEXT_MAX}
          value={text}
          placeholder="Review the changes and list what needs a fix."
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {prompts.failed && (
        <p className="yl-set__note yl-set__note--error" role="alert">
          {prompts.failed}
        </p>
      )}
      <div className="yl-set__form-row yl-set__form-row--foot">
        <span />
        <button className="yl-set__btn yl-set__submit" data-ink="" type="submit" disabled={!ok}>
          {prompts.saving && <RunningIcon kind="chase" />}
          {editing ? 'Save' : 'Add'}
        </button>
      </div>
    </form>
  )
}
