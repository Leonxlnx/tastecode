import { expect, it } from 'vitest'
import { commandDoing, commandLabel, commandName } from './commands'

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
  ['sleep 300', 'Waiting'],
  ['gh run watch 4711 --exit-status', 'Watching a GitHub run'],
  ['until [ -f /tmp/build.done ]; do sleep 5; done; echo ready', 'Waiting for build.done'],
  ['while [ ! -f "out/a.txt" ]; do sleep 1; done', 'Waiting for a.txt'],
  ['until grep -q "All done" logs/run.log; do sleep 2; done', 'Waiting for run.log'],
  [
    'while (-not (Test-Path E:\\work\\done.txt)) { Start-Sleep -Seconds 30 }; Get-Content done.txt',
    'Waiting for done.txt',
  ],
])('names %s', (line, name) => expect(commandName(line)).toBe(name))

it.each([
  'node scripts/shoot.mjs --scene settings',
  'pnpm build && pnpm test',
  'sleep 5 && node server.js',
  'until node check.mjs; do sleep 5; done',
  'pnpm devtools',
  'pnpm tester',
  'git status',
  'Start the dev server',
  'next one please',
  '',
])('leaves %j as it is written', (line) => expect(commandName(line)).toBeUndefined())

it.each([
  ['pnpm vitest --watch src/panel', 'Tests, watching'],
  ['node scripts/shoot.mjs --scene settings', 'shoot.mjs'],
  ['node "E:/a folder/run all.mjs" --really', 'run all.mjs'],
  ['python -I tools/report.py --out x', 'report.py'],
  ['pwsh -NoProfile -File tools/build.ps1', 'build.ps1'],
  ['node -e "console.log(1)"', 'Script'],
  ['pnpm build && pnpm test', 'Build and tests'],
  ['cd apps/ui && pnpm typecheck 2>&1 | tail -5', 'Type check'],
  ['sleep 5 && node server.js', 'server.js'],
  ['until node check.mjs; do sleep 5; done', 'Waiting'],
  ['git push origin main', 'git push'],
  ['C:/tools/ffmpeg.exe -i a.mp4 b.webm', 'ffmpeg'],
  ['$x = Get-Item .; $x.Name', 'Script'],
  ['Start the dev server', 'Start the dev server'],
  // An agent's own words, with what a shell would part a line at.
  ['Watch CI: build & deploy', 'Watch CI: build & deploy'],
  ['启动开发服务器', '启动开发服务器'],
  ['left behind', 'left behind'],
  // What stands in quotes, in $(…) or in a here-document is no command of its own.
  ['rg "foo|bar" src', 'rg'],
  ['vitest run -t "one | two; three"', 'Tests'],
  ['PORT=$(cat port | head -1) node serve.mjs', 'serve.mjs'],
  ["cat > run.mjs <<'E'\nnpm test\nE\nnode run.mjs", 'run.mjs'],
  ["python - <<'E'\nimport os\nprint(os.name)\nE", 'Script'],
  ['python -m tools.report --out x', 'tools.report'],
  // A loop goes by its work; one that only sleeps waits.
  ['for f in *.mjs; do node build.mjs $f; done', 'build.mjs'],
  ['while true; do node sync.mjs; sleep 60; done', 'sync.mjs'],
  ['while read url; do curl "$url"; done < urls.txt', 'curl'],
  ['until curl -sf http://127.0.0.1 | grep ok; do sleep 1; done', 'Waiting'],
  ['until a && b; do sleep 1; done; pnpm test', 'Tests'],
  ['do { Start-Sleep 5 } until (Test-Path done.txt)', 'Waiting'],
  // What only starts a program, reads its output or tidies up after it.
  ['timeout 60 node shoot.mjs', 'shoot.mjs'],
  ['nohup pnpm dev &', 'Dev server'],
  ['env -u HOME NAME="a b" uv run pytest -q', 'Tests'],
  ['git -C "E:/a folder" push', 'git push'],
  ['cat list.txt | node run.mjs | tail -3', 'run.mjs'],
  ['node run.mjs; grep FAIL run.log', 'run.mjs'],
  ['bash -lc "pnpm test"', 'Tests'],
  ['bash -e scripts/run.sh', 'run.sh'],
  ['pwsh -NoProfile -Command "node shoot.mjs"', 'shoot.mjs'],
  ['(cd apps/ui && node shoot.mjs)', 'shoot.mjs'],
])('calls %j %s', (line, name) => expect(commandLabel(line)).toBe(name))

it.each([
  ['pnpm test', 'Running tests'],
  ['pnpm install', 'Installing packages'],
  ['sleep 60', 'Waiting'],
  ['pnpm test && gh run watch 1', 'Running tests and watching a GitHub run'],
  ['node scripts/Shoot.mjs', 'Running Shoot.mjs'],
  ['git push', 'Running git push'],
  ['node -e "1"', 'Running a script'],
  ['the tests', 'Running the tests'],
])('says of %j at work: %s', (line, said) => expect(commandDoing(line)).toBe(said))

it('takes no time over a very long line', () => {
  const from = performance.now()
  for (const one of ['"', "a '", 'x | tail ', '$(', '<<A\n', ' ']) commandLabel(one.repeat(100_000))
  expect(performance.now() - from).toBeLessThan(2000)
})
