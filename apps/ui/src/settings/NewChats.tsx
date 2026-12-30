/**
 * Settings › General › New chats: the model, effort and permissions every new chat starts on, and
 * whether it works in the folder itself or in a worktree (features/defaults/fixed.ts). Each is
 * "Last used" until it is chosen. The menus are the chat box's own: its model picker, the levels
 * the model has, the modes its agent can run. A row says when what is chosen can't be had now, and
 * shows what the next new chat really starts with. Where chats run is left out until a project
 * with Git was found: without one the folder itself is the only answer.
 */
import type { ChatMode } from '@yolren/contracts'
import { useEffect, useRef, useState } from 'react'
import { useAgents } from '../agents'
import { runnableMode } from '../chat/outgoing'
import { chosenModel, setFixed, startOn, useFixed } from '../features/defaults/fixed'
import { findGit, foundGit, real } from '../features/git/where'
import { Fold } from '../Fold'
import { LaptopIcon, ShieldCheckIcon, WorktreeIcon } from '../icons'
import { ModelPicker } from '../ModelPicker'
import { carryEffort, effortName, levelsOf, modelById } from '../models'
import { PERMISSIONS, WORKSPACES, type WorkspaceId } from '../places'
import { projectFolders, useWorkspace } from '../workspace'
import { whenCut } from './cut'
import { Arrows, Heading, Pick, SettingRow } from './parts'
import { ClockIcon, EffortIcon, ModelIcon } from './RowIcons'

const LAST = 'last'
const LAST_USED = 'Last used'

/** Whether any project here has Git, looked up once as the page opens. */
function useGit(): boolean {
  const folders = projectFolders(useWorkspace()).join('\n')
  const [git, setGit] = useState(() => !real() || foundGit())
  useEffect(() => {
    if (git || !folders) return
    let live = true
    void findGit(folders.split('\n')).then((found) => {
      if (live && found) setGit(true)
    })
    return () => {
      live = false
    }
  }, [git, folders])
  return git
}

export function NewChats() {
  const fixed = useFixed()
  const roster = useAgents()
  const git = useGit()
  const [picking, setPicking] = useState<{ fromKeys: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  const chosen = chosenModel(fixed, roster)
  const known = chosen !== null && typeof chosen === 'object' ? modelById(chosen.id) : undefined
  const model = fixed.model ? (known?.name ?? fixed.model.name) || 'Chosen model' : LAST_USED
  // What the next new chat starts on: the levels and the modes are this model's and its agent's.
  const next = modelById(startOn(roster, fixed))
  const agent = next.provider.id
  const levels = levelsOf(next.efforts)
  const level = fixed.effort && carryEffort(fixed.effort, undefined, next)
  const modes = PERMISSIONS.filter((one) => !agent || runnableMode(agent, one.id) === one.id)
  const mode = fixed.mode && (agent ? runnableMode(agent, fixed.mode) : fixed.mode)
  const modeName = (id: ChatMode) => PERMISSIONS.find((one) => one.id === id)?.label ?? id
  const place = fixed.place ?? 'local'

  return (
    <>
      <Heading title="New chats" />
      <div className="yl-set__sheet">
        <SettingRow
          icon={<ModelIcon />}
          label="Model"
          info="What every new chat starts on"
          detail={chosen === 'gone' && 'Not available now, so the last used one'}
        >
          <button
            ref={button}
            type="button"
            className="yl-set__btn yl-set__pick"
            {...whenCut(model)}
            aria-label={`Model: ${model}`}
            aria-haspopup="dialog"
            aria-expanded={!!picking}
            onClick={(event) => setPicking(picking ? null : { fromKeys: event.detail === 0 })}
          >
            <span>{model}</span>
            <Arrows />
          </button>
        </SettingRow>
        <ModelPicker
          open={!!picking}
          fromKeys={picking?.fromKeys ?? false}
          anchor={button}
          value={known?.id ?? ''}
          toEnd
          last={{ on: !fixed.model, onPick: () => setFixed({ model: undefined }) }}
          onSelect={(id) => {
            const to = modelById(id)
            setFixed({
              model: { key: id, name: to.name },
              // The effort keeps its place on the new model's own levels, as in the chat box.
              ...(fixed.effort && levelsOf(to.efforts).length > 0
                ? { effort: carryEffort(fixed.effort, next, to) }
                : {}),
            })
          }}
          onClose={(returnFocus) => {
            setPicking(null)
            if (returnFocus) button.current?.focus({ preventScroll: true })
          }}
        />
        <Fold>
          {levels.length > 0 && (
            <SettingRow
              icon={<EffortIcon />}
              label="Effort"
              info="How hard it thinks"
              detail={
                fixed.effort &&
                level !== fixed.effort &&
                `${next.name} has no ${effortName(fixed.effort)}`
              }
            >
              <Pick
                label="Effort"
                value={level || LAST}
                width={190}
                options={[
                  { id: LAST, label: LAST_USED },
                  ...levels.map((one) => ({ id: one, label: effortName(one) })),
                ]}
                onChange={(id) => setFixed({ effort: id === LAST ? undefined : id })}
              />
            </SettingRow>
          )}
        </Fold>
        <SettingRow
          icon={<ShieldCheckIcon />}
          label="Permissions"
          info="What it may do without asking"
          detail={
            fixed.mode &&
            mode !== fixed.mode &&
            `${next.provider.name} can’t run in ${modeName(fixed.mode)}`
          }
        >
          <Pick<ChatMode | typeof LAST>
            label="Permissions"
            value={mode ?? LAST}
            width={210}
            options={[
              { id: LAST, label: LAST_USED, icon: <ClockIcon /> },
              ...modes.map((one) => ({
                id: one.id,
                label: one.label,
                icon: (
                  <span className="yl-mode-icon" data-mode={one.id}>
                    <one.icon />
                  </span>
                ),
              })),
            ]}
            onChange={(id) => setFixed({ mode: id === LAST ? undefined : id })}
          />
        </SettingRow>
        <Fold>
          {(git || fixed.place) && (
            <SettingRow
              icon={place === 'worktree' ? <WorktreeIcon /> : <LaptopIcon />}
              label="Where they run"
              info={
                place === 'worktree'
                  ? 'In a copy of its own, where a project has Git'
                  : 'In the project’s folder itself'
              }
            >
              <Pick<WorkspaceId>
                label="Where they run"
                value={place}
                width={256}
                options={WORKSPACES.map((one) => ({
                  id: one.id,
                  label: one.label,
                  detail: one.detail,
                  icon: <one.icon />,
                }))}
                onChange={(id) => setFixed({ place: id === 'local' ? undefined : id })}
              />
            </SettingRow>
          )}
        </Fold>
      </div>
    </>
  )
}
