/**
 * Settings › Devices: how a computer without a screen is set up, in the tray under "Link to a
 * device". Everything here is typed in that computer's own terminal: the commands are only shown
 * and copied, never run from here.
 */
import { useEffect, useRef, useState } from 'react'
import { copyText } from '../clipboard'
import { Fold } from '../Fold'
import { PlusIcon, WarningIcon } from '../icons'
import { useEscapeCloses } from './escape'
import { useInSight } from './parts'

const INSTALL = 'npm install -g ./syntax-host.tgz'
const START = 'syntax-host start --allow-control --background --invite'
const COPIED_MS = 1600

export function HeadlessSetup() {
  const [open, setOpen] = useState(false)
  useEscapeCloses(open, () => setOpen(false))
  return (
    <>
      <button className="yl-set__add" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="yl-set__icon yl-set__plus" data-open={open || undefined}>
          <PlusIcon />
        </span>
        Set up a computer without a screen
      </button>
      <Fold>{open && <Steps />}</Fold>
    </>
  )
}

function Steps() {
  const box = useRef<HTMLDivElement>(null)
  useInSight(box)
  return (
    <div
      ref={box}
      className="f-dev-setup"
      role="group"
      aria-label="Set up a computer without a screen"
    >
      <ol>
        <li>
          Use Node.js 22.18 or later and Git. Copy the package to that computer and install it in
          its terminal.
          <CommandToCopy name="the install command" command={INSTALL} />
        </li>
        <li>
          Start in a Git project there. Outside a project, the first start creates an empty
          workspace.
          <CommandToCopy name="the start command" command={START} />
          <span className="f-dev-setup__more">
            Or add <code>--project &lt;path&gt;</code> to name the project, and{' '}
            <code>--listen &lt;private IP&gt;</code> to choose the address it is reached at.
          </span>
        </li>
        <li>
          Choose Enter a code from another computer above and paste the code it shows. It works
          once, for 10 minutes. <code>syntax-host invite</code> makes another. Use{' '}
          <code>syntax-host stop</code> to stop the host.
        </li>
      </ol>
      <p className="f-dev-warn">
        <WarningIcon size={14} />
        <span>
          Only link computers you trust. Whoever uses that code can run any program there, as the
          user who started it.
        </span>
      </p>
    </div>
  )
}

function CommandToCopy({ name, command }: { name: string; command: string }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (copy === 'idle') return
    const timer = window.setTimeout(() => setCopy('idle'), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copy])
  const word = { idle: 'Copy', copied: 'Copied', failed: 'Not copied' }[copy]
  return (
    <span className="f-dev-setup__cmd">
      <code>{command}</code>
      <button
        type="button"
        className="yl-set__btn"
        aria-label={`${word} ${name}`}
        onClick={() => {
          copyText(command).then(
            () => setCopy('copied'),
            () => setCopy('failed'),
          )
        }}
      >
        {word}
      </button>
    </span>
  )
}
