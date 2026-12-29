import * as accounts from './accounts'
import * as limits from './limits'
import * as models from './models'
import * as outbox from './outbox'
import * as automation from './automation'
import * as changes from './changes'
import * as git from './git'
import * as push from './push'
import * as terminal from './terminal'

/** One request from the screens, as `{ type: '<area>.<verb>', …fields }`; the answer goes back as JSON. */
export type AreaAction = { type: string } & Record<string, unknown>
export type AreaActions = Record<string, (action: AreaAction) => Promise<unknown> | unknown>
/** Sends a named piece of state; the screens read it as `AppModel.shared.area(name, as: Type.self)`. */
export type AreaUpdate = (name: string, value: unknown) => void
export type AreaStart = (update: AreaUpdate) => void

const areas = { accounts, limits, models, outbox, git, changes, automation, terminal, push }

/** The handler of an area's action, or nothing when no area has it. */
export function areaAction(type: string): AreaActions[string] | undefined {
  const area = areas[type.slice(0, type.indexOf('.')) as keyof typeof areas]
  return area && Object.hasOwn(area.actions, type) ? area.actions[type] : undefined
}

export function startAreas(update: AreaUpdate): void {
  for (const area of Object.values(areas)) area.start(update)
}
