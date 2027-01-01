/**
 * The chat box's way to your other devices: a chip, there only once this device is paired with
 * one it can send work to, which opens the sheet that runs checks on them (WorkflowSheet).
 */
import { useRef, useState } from 'react'
import { CheckDiscIcon } from '../../icons'
import '../../styles/features/fleet-workflows.css'
import { useFleet } from './store'
import { devicesOf } from './WorkflowPlan'
import { WorkflowSheet } from './WorkflowSheet'

export function WorkflowButton({
  chat,
  folder,
  checkout,
}: {
  /** The chat it's in, by this window's id; none on New chat. */
  chat?: string | undefined
  /** The project the box is on; null: none. */
  folder: string | null
  /** The chat's own checkout, if it works in one. */
  checkout?: string | undefined
}) {
  const state = useFleet()
  const [open, setOpen] = useState(false)
  const chip = useRef<HTMLButtonElement>(null)
  const devices = state ? devicesOf(state) : []
  if (!state || devices.length === 0) return null
  const where = devices.length === 1 ? devices[0]!.name : 'your computers'
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="yl-chat__chip"
        aria-haspopup="dialog"
        aria-expanded={open || undefined}
        title={`Run checks on ${where}`}
        onClick={() => setOpen(true)}
      >
        <span className="yl-chat__chip-icon">
          <CheckDiscIcon />
        </span>
        <span className="yl-chat__word">Checks</span>
      </button>
      {open && (
        <WorkflowSheet
          state={state}
          chat={chat}
          folder={folder}
          checkout={checkout}
          onClose={() => {
            setOpen(false)
            chip.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </>
  )
}
