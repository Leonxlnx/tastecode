/**
 * What the agent tools `theme_list`, `theme_read`, `theme_write` and `theme_use` do: the same
 * library and the same checks as the app's own themes page, said back so an agent can put a theme
 * right by itself. Which theme is chosen belongs to a window, so using one goes there.
 */
import type { ThemeLook, ThemeProblem, ThemeSelection, ThemeWallpaper } from '@harness/contracts'
import { PRODUCT_NAME, THEME_LOOKS } from '@harness/contracts'
import { builtInTheme, builtInThemes } from '@harness/themes'
import { THEME_GUIDE } from '@harness/themes/guide'
import type { AgentToolsCaller } from './agent-tools-mcp.js'
import type { AppAnswer } from './app-commands.js'
import { ThemeRefusedError, type ThemeLibrary } from './themes.js'

export type ThemeWriteArgs = {
  id?: string | undefined
  theme: Record<string, unknown>
  program?: string | undefined
  program_file?: string | undefined
  replace?: boolean | undefined
}
export type ThemeUseArgs = { id: string; look?: ThemeLook | undefined }

/** The theme tools behind the endpoint; every answer is plain data for the agent. */
export interface ThemeTools {
  list(caller: AgentToolsCaller, signal: AbortSignal): Promise<unknown>
  read(id: string): Promise<unknown>
  write(args: ThemeWriteArgs): Promise<unknown>
  use(caller: AgentToolsCaller, args: ThemeUseArgs, signal: AbortSignal): Promise<unknown>
}

type Windows = {
  read(threadId: string, signal?: AbortSignal): Promise<AppAnswer>
  useTheme(
    threadId: string,
    asked: { theme: string; look?: ThemeLook | undefined; show: boolean },
    signal?: AbortSignal,
  ): Promise<AppAnswer>
}

const said = (problems: readonly ThemeProblem[]) =>
  problems.map(({ file, key, reason, kind }) => ({ file, ...(key ? { key } : {}), kind, reason }))

const programOf = (wallpaper: ThemeWallpaper | undefined) =>
  wallpaper?.kind === 'program' ? wallpaper.program : undefined

/** Which theme each look uses, without the words of a setting. */
const using = ({ follow, dark, light }: ThemeSelection) => ({ look: follow, dark, light })

export function createThemeTools(library: ThemeLibrary, windows: Windows): ThemeTools {
  return {
    async list(caller, signal) {
      const [{ themes, folder }, window] = await Promise.all([
        library.list(),
        windows.read(caller.threadId, signal).then(
          (answer) => answer.state?.themes,
          () => undefined,
        ),
      ])
      return {
        themes: [...builtInThemes(), ...themes].map((theme) => ({
          id: theme.id,
          name: theme.name,
          looks: THEME_LOOKS.filter((look) => theme.sides[look]),
          ...(theme.problems.length > 0 ? { problems: theme.problems.length } : {}),
        })),
        ...(window ? { using: { ...using(window), shown: window.shown } } : {}),
        folder,
        guide: THEME_GUIDE,
      }
    },

    async read(id) {
      const theme = builtInTheme(id) ?? (await library.get(id))
      if (!theme) throw new ThemeRefusedError(`There is no theme "${id}". theme_list has them all.`)
      return {
        id: theme.id,
        theme: theme.source,
        ...(Object.keys(theme.programs).length > 0 ? { programs: theme.programs } : {}),
        ...(theme.pictures.length > 0 ? { pictures: theme.pictures.map((one) => one.name) } : {}),
        problems: said(theme.problems),
      }
    },

    async write(args) {
      const theme = await library.save({
        theme: args.theme,
        ...(args.id === undefined ? {} : { id: args.id }),
        ...(args.program === undefined
          ? {}
          : args.program_file === undefined
            ? { program: args.program }
            : { programs: { [args.program_file]: args.program } }),
        ...(args.replace === undefined ? {} : { replace: args.replace }),
      })
      const looks = THEME_LOOKS.filter((look) => theme.sides[look])
      const program = programOf(theme.sides.dark?.wallpaper ?? theme.sides.light?.wallpaper)
      return {
        id: theme.id,
        looks,
        problems: said(theme.problems),
        next: `${theme.problems.length > 0 ? 'Put the problems right with replace: true. ' : ''}theme_use shows it${program ? ' and builds the wallpaper program' : ''}.`,
      }
    },

    async use(caller, args, signal) {
      const theme = builtInTheme(args.id) ?? (await library.get(args.id))
      if (!theme)
        throw new ThemeRefusedError(`There is no theme "${args.id}". theme_list has them all.`)
      const looks = THEME_LOOKS.filter((look) => theme.sides[look])
      if (looks.length === 0)
        throw new ThemeRefusedError(
          `"${args.id}" cannot be read: ${theme.problems[0]?.reason ?? 'its file is broken.'}`,
        )
      if (args.look && !looks.includes(args.look))
        throw new ThemeRefusedError(
          `"${args.id}" has no ${args.look} look, only ${looks.join('')}.`,
        )
      const answer = await windows.useTheme(
        caller.threadId,
        { theme: args.id, ...(args.look ? { look: args.look } : {}), show: true },
        signal,
      )
      const used = answer.used
      if (!used) throw new ThemeRefusedError(`This ${PRODUCT_NAME} window did not take the theme.`)
      return {
        before: used.before,
        after: used.after,
        problems: said([...theme.problems, ...(used.problems ?? [])]),
      }
    },
  }
}
