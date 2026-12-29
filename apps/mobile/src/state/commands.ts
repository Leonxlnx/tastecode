import type { ParamsOf, ProviderCommand, ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'

type Target = ParamsOf<'commands.list'>

/** The native field sends only the word up to its caret. No draft goes to the computer. */
export function slashToken(before: string): string | undefined {
  return /(?:^|\s)\/([^/\s]{0,200})$/u.exec(before)?.[1]
}

export function matching(commands: ProviderCommand[], typed: string) {
  const query = typed.toLowerCase()
  const groups = Array.from({ length: 6 }, () => [] as ProviderCommand[])
  for (const command of commands) {
    if (command.name.startsWith('_')) continue
    const name = command.name.toLowerCase()
    const aliases = command.aliases?.map((alias) => alias.toLowerCase()) ?? []
    let rank: number
    if (name === query) rank = 0
    else if (aliases.includes(query)) rank = 1
    else if (name.startsWith(query) || aliases.some((alias) => alias.startsWith(query))) rank = 2
    else if (name.split(/[-:_]/).some((word) => word.startsWith(query))) rank = 3
    else if (name.includes(query)) rank = 4
    else if (query.length > 1 && command.description.toLowerCase().includes(query)) rank = 5
    else continue
    groups[rank]!.push(command)
  }
  return groups
    .flat()
    .slice(0, 60)
    .map(({ name, description }) => ({
      name,
      description,
      insert: `/${name} `,
    }))
}

/** Share one discovery between keystrokes, including while its reply is in flight. */
export class Commands {
  private current?: { target: Target; result: Promise<ResultOf<'commands.list'>> }

  constructor(
    private connection: Pick<Connection, 'on' | 'request'>,
    changed: () => void,
  ) {
    connection.on('commands.changed', ({ provider, projectPath }) => {
      const target = this.current?.target
      if (target?.provider === provider && target.projectPath === projectPath) {
        this.reset()
        changed()
      }
    })
  }

  reset() {
    this.current = undefined
  }

  async list(target: Target, before: string) {
    const query = slashToken(before)
    if (query === undefined) return null
    const last = this.current?.target
    if (
      !this.current ||
      last?.provider !== target.provider ||
      last.projectPath !== target.projectPath ||
      last.threadId !== target.threadId
    ) {
      this.current = { target, result: this.connection.request('commands.list', target) }
    }
    const read = this.current
    try {
      const { commands, loading } = await read.result
      if (this.current !== read) return null
      return { loading, commands: matching(commands, query) }
    } catch {
      if (this.current === read) this.reset()
      return null
    }
  }
}
