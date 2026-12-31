/**
 * What a command does, in the words a person has for it: "Dev server" for `pnpm dev`, "Tests" for
 * `npx vitest run src/a.test.ts` (`commandName`: only what its own words say beyond doubt). Any other
 * goes by the file or the program it runs (`commandLabel`), so that no list has to show a whole line.
 */

/** Programs that only run the one named after them, with their options. */
const RUNNERS = /^(?:npx|pnpx|bunx|uvx|pnpm (?:exec|dlx)|yarn (?:exec|dlx)|npm exec|sudo|time)\s+/
const OPTION = /^-{1,2}[\w-]+(?:=\S+)?\s+/
/** The options of a package manager that stand before its script and take a value. */
const SCOPED =
  /^((?:pnpm|npm|yarn|bun)\b)\s+(?:(?:--filter|-F|--prefix|--dir|-C|--cwd|--workspace|-w)(?:=|\s+)\S+|--?[\w-]+)\s+/
const SCRIPT = /^(?:pnpm|npm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/
/** Of a script's name (`test:unit`, `dev-server`), what it begins with. */
const SCRIPTS: readonly [RegExp, string][] = [
  [/^(?:dev|start|serve)(?:$|[:.-])/, 'Dev server'],
  [/^preview(?:$|[:.-])/, 'Preview server'],
  [/^(?:build|compile|bundle|package|dist)(?:$|[:.-])/, 'Build'],
  [/^(?:test|tests|e2e|t|coverage)(?:$|[:.-])/, 'Tests'],
  [/^lint(?:$|[:.-])/, 'Lint'],
  [/^(?:typecheck|type-check|types|tsc|check-types)(?:$|[:.-])/, 'Type check'],
  [/^(?:format|fmt|prettier)(?:$|[:.-])/, 'Formatting'],
  [/^(?:i|install|ci|add)$/, 'Installing packages'],
  [/^storybook$/, 'Storybook'],
]
const PROGRAMS: readonly [RegExp, string][] = [
  [
    /^(?:vite|astro|next|nuxt|nuxi|remix|gatsby)(?:\s+(?:dev|serve))?(?:\s+--?\S.*)?$/,
    'Dev server',
  ],
  [/^(?:vite|astro)\s+preview\b/, 'Preview server'],
  [
    /^(?:vite|astro|next|nuxt|nuxi|remix|gatsby|turbo|nx|webpack|rollup|esbuild)\s+build\b/,
    'Build',
  ],
  [/^(?:python3?|py)\s+-m\s+http\.server\b/, 'Local server'],
  [
    /^(?:http-server|live-server|serve|flask\s+run|uvicorn|gunicorn|rails\s+s(?:erver)?)\b/,
    'Local server',
  ],
  [/^(?:vitest|jest|mocha|ava|pytest|playwright\s+test|cypress\s+run|phpunit|rspec)\b/, 'Tests'],
  [/^(?:python3?|py)\s+-m\s+(?:pytest|unittest)\b/, 'Tests'],
  [/^(?:cargo|go|dotnet|swift|mvn|gradle|\.\/gradlew|deno|bun|make|flutter)\s+test\b/, 'Tests'],
  [/^xcodebuild\s+(?:.*\s)?test\b/, 'Tests'],
  [/^(?:cargo|go|dotnet|swift|gradle|\.\/gradlew|docker|flutter)\s+build\b/, 'Build'],
  [/^(?:xcodebuild|make|ninja|webpack|rollup|electron-builder)\b/, 'Build'],
  [/^(?:eslint|oxlint|biome\s+(?:check|lint)|ruff|stylelint|cargo\s+clippy)\b/, 'Lint'],
  [/^(?:tsc|vue-tsc|mypy|pyright)\b/, 'Type check'],
  [/^prettier\b/, 'Formatting'],
  [/^docker(?:\s+|-)compose\s+(?:-\S+\s+)*up\b/, 'Docker services'],
  [/^(?:pip3?|poetry|uv|bundle|composer|brew)\s+install\b/, 'Installing packages'],
  [/^git\s+clone\b/, 'Cloning a repository'],
  [/^gh\s+run\s+watch\b/, 'Watching a GitHub run'],
  [/^(?:sleep|Start-Sleep)\s+[\w\s.-]+$/i, 'Waiting'],
  [/^tail\s+(?:-\S+\s+)*-[a-zA-Z]*[fF]\b/, 'Following a log'],
]
/** What only shapes what is printed: `2>&1 | tail -20`, `> build.log`. */
const PRINTS =
  /\s*(?:\d?>>?\s*(?:&\d|\S+)|\|\s*(?:tail|head|tee|grep|cat|less|Select-(?:Object|String)|Out-\w+)\b[^|;&]*)\s*$/i

/** A loop that sleeps until a file is there, or says something: `until [ -f build.done ]; do sleep
    5; done`, `while (-not (Test-Path build.done)) { Start-Sleep 5 }`. */
const WAITS: readonly RegExp[] = [
  /^until\s+(?:\[\[?|test)\s+-[a-z]\s+(["']?)(?<file>[^"'\s\]]+)\1\s*\]{0,2}\s*;\s*do\s+sleep\b/,
  /^while\s+(?:\[\[?|test)\s+!\s+-[a-z]\s+(["']?)(?<file>[^"'\s\]]+)\1\s*\]{0,2}\s*;\s*do\s+sleep\b/,
  /^until\s+grep\s+(?:-\S+\s+)*(?:"[^"]*"|'[^']*'|\S+)\s+(["']?)(?<file>[^"'\s;]+)\1[^;]*;\s*do\s+sleep\b/,
  /^while\s*\(\s*(?:-not|!)\s*\(?\s*Test-Path\s+(?:-\w+\s+)?(["']?)(?<file>[^"')]+)\1\s*\)*\s*\{\s*(?:Start-Sleep|sleep)\b/i,
]

/** A command without what only shapes what it prints, or where that goes. */
export function withoutPrinting(line: string): string {
  let words = line.trim().replace(/\s*&\s*$/, '')
  for (let next = words.replace(PRINTS, ''); next !== words; next = words.replace(PRINTS, ''))
    words = next
  return words
}

/** `line`: a command as a person would type it (`shownCommand`). */
export function commandName(line: string): string | undefined {
  const waits = WAITS.map((one) => one.exec(line.trim())?.groups?.['file']).find(Boolean)
  if (waits) return `Waiting for ${waits.trim().split(/[\\/]/).pop()}`
  let words = withoutPrinting(line)
  if (!words || /&&|\|\||[;|\n]/.test(words)) return undefined
  words = words.replace(/^(?:\w+=\S+\s+)+/, '')
  for (let next = words.replace(RUNNERS, ''); next !== words; next = words.replace(RUNNERS, ''))
    words = next.replace(OPTION, '')
  for (let next = words.replace(SCOPED, '$1 '); next !== words; next = words.replace(SCOPED, '$1 '))
    words = next
  const script = SCRIPT.exec(words)?.[1]
  const said = script && SCRIPTS.find(([test]) => test.test(script))?.[1]
  // `pnpm vitest` runs the program of that name.
  const program = words.replace(/^(?:pnpm|yarn|bun)\s+(?:run\s+)?(?=[a-z])/, '')
  const name =
    said ??
    PROGRAMS.find(([test]) => test.test(words))?.[1] ??
    PROGRAMS.find(([test]) => test.test(program))?.[1]
  return name === 'Tests' && /(?:^|\s)(?:--watch|-w|watch)\b/.test(words) ? 'Tests, watching' : name
}

/** Programs that run a file: that file is what a person knows it by. */
const RUNS_FILE =
  /^(?:node|tsx|ts-node|deno|bun|python[\d.]*|py|ruby|php|perl|bash|sh|zsh|pwsh|powershell)$/i
/** Programs that are nothing without their first word: `git push`, `docker compose`. */
const HAS_VERB =
  /^(?:git|gh|docker|podman|kubectl|helm|cargo|npm|pnpm|yarn|bun|go|dotnet|brew|gcloud|aws|az|terraform|make|vercel|supabase|flutter|swift)$/i
/** What comes before the work of a line, or shapes a loop around it. */
const AROUND = /^(?:cd|pushd|popd|export|set|source|echo|true|mkdir|do|done|then|fi|sleep)\b/i
const LABEL_MOST = 40

const baseOf = (path: string) =>
  path
    .replace(/^["']|["']$/g, '')
    .split(/[\\/]/)
    .pop() ?? ''

/** Words and not a command: what an agent wrote of it itself. */
const isProse = (line: string) => {
  const words = line.split(/\s+/)
  return (
    words.length > 1 &&
    /^[\p{L}\d ,.'\u2019:()-]+$/u.test(line) &&
    !/\s-/.test(line) &&
    !HAS_VERB.test(words[0]!) &&
    !RUNS_FILE.test(words[0]!)
  )
}

/** The file or the program one command runs: "shoot.mjs" for `node scripts/shoot.mjs --all`. */
function programOf(command: string): string {
  const words = command
    .replace(/^(?:\w+=\S+\s+)+/, '')
    .replace(RUNNERS, '')
    .match(/"[^"]*"|'[^']*'|\S+/g)
  if (!words) return ''
  const program = baseOf(words[0]!).replace(/\.(?:exe|cmd|bat)$/i, '')
  if (!/^[\w][\w.+-]*$/.test(program)) return ''
  const rest = words.slice(1)
  if (RUNS_FILE.test(program)) {
    const file = rest.find((word) => /^["']?[^-"'][^"']*\.\w{1,5}["']?$/.test(word))
    return file ? baseOf(file) : ''
  }
  const verb = rest.find((word) => !word.startsWith('-'))
  return HAS_VERB.test(program) && verb && /^[a-z][\w:-]*$/i.test(verb)
    ? `${program} ${verb}`
    : program
}

/** What a command goes by in a list, in a few words and never as its whole line. */
export function commandLabel(line: string): string {
  const all = line.trim()
  const named = commandName(all)
  if (named) return named
  if (isProse(all)) return all
  const parts = all
    .split(/\s*(?:&&|\|\||[;\n|])\s*/)
    .map((part) => part.replace(/^(?:do|then)\s+/, '').trim())
    .filter((part) => part && !AROUND.test(part))
  // A line of several: what of it has a name, else the last of them, which the others lead to.
  const names = [...new Set(parts.map(commandName).filter((name): name is string => !!name))]
  if (names.length > 1) return `${names[0]} and ${names[1]!.toLowerCase()}`
  if (names[0]) return names[0]
  if (/^(?:until|while|for)\b/i.test(all)) return 'Waiting'
  const label = parts.map(programOf).findLast(Boolean)
  return label && label.length <= LABEL_MOST ? label : 'Script'
}
