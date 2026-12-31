import { expect, it } from 'vitest'
import { commandName } from './commands'

it.each([
  ['pnpm dev', 'Dev server'],
  ['pnpm --filter web dev --host 127.0.0.1', 'Dev server'],
  ['npm run start:api', 'Dev server'],
  ['npx vite', 'Dev server'],
  ['vite preview --port 4000', 'Preview server'],
  ['python -m http.server 8765', 'Local server'],
  ['pnpm vitest run src/a.test.ts --reporter=dot', 'Tests'],
  ['pnpm vitest --watch src/panel', 'Tests, watching'],
  ['CI=1 npm test 2>&1 | tail -20', 'Tests'],
  ['cargo test', 'Tests'],
  ['pnpm build > build.log', 'Build'],
  ['go build ./...', 'Build'],
  ['npx tsc --noEmit -p apps/ui', 'Type check'],
  ['pnpm install --frozen-lockfile', 'Installing packages'],
  ['docker compose up db', 'Docker services'],
  ['tail -f server.log', 'Following a log'],
])('names %s', (line, name) => expect(commandName(line)).toBe(name))

it.each([
  'node scripts/shoot.mjs --scene settings',
  'pnpm build && pnpm test',
  'pnpm devtools',
  'pnpm tester',
  'git status',
  'Start the dev server',
  'next one please',
  '',
])('leaves %j as it is written', (line) => expect(commandName(line)).toBeUndefined())
