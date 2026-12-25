/** The projects a chat can be carried on in, from its menu in the sidebar (carry.ts). */
import type { RefObject } from 'react'
import { ChoiceMenu } from '../../ChoiceMenu'
import { ProjectIcon } from '../../pages/NavIcons'
import type { Project } from '../../places'
import { colorClass } from '../../projectLook'

export function CarryMenu({
  open,
  places,
  anchor,
  point,
  fromKeys,
  onPick,
  onClose,
}: {
  open: boolean
  places: Project[]
  anchor: RefObject<HTMLElement | null>
  point: { x: number; y: number } | null
  fromKeys: boolean
  onPick: (project: string) => void
  onClose: (returnFocus: boolean) => void
}) {
  return (
    <ChoiceMenu
      open={open}
      fromKeys={fromKeys}
      anchor={anchor}
      point={point}
      label="Continue in project"
      width={300}
      search="Search projects"
      twoLine
      choices={places.map((one) => ({
        id: one.id,
        label: one.name,
        detail: one.path,
        path: true,
        icon: <ProjectIcon id={one.icon} className={colorClass(one.color)} />,
      }))}
      value=""
      onPick={onPick}
      onClose={onClose}
    />
  )
}
