import path from 'node:path'
import { existsOnThisComputer } from '@harness/proc/network-links'

/** Whether Design left its brief in a project. `.taste` comes with a repository, also as a link. */
export function hasDesignBrief(project: string): boolean {
  return existsOnThisComputer(path.join(project, '.taste', 'brief.json'), project)
}
