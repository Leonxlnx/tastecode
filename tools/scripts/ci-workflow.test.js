import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const workflow = load(readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8'))

/** Every package Vitest runs tests in, by the name `--project` takes. */
const projects = ['apps', 'packages'].flatMap((folder) =>
  readdirSync(path.join(root, folder)).flatMap((name) => {
    const directory = path.join(root, folder, name)
    return name !== 'mobile' && readdirSync(directory).includes('vitest.config.js')
      ? [JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')).name]
      : []
  }),
)

test('CI starts by hand only', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
})

test('the test parts cover every package once, and every shard of it', () => {
  const covered = new Map(projects.map((name) => [name, []]))
  for (const { name, args } of workflow.jobs.tests.strategy.matrix.part) {
    const patterns = [...args.matchAll(/--project '?([^\s']+)'?/g)].map((match) => match[1])
    const shard = args.match(/--shard (\d+\/\d+)/)?.[1] ?? '1/1'
    assert.ok(patterns.length, `${name} names no package`)
    for (const [project, shards] of covered)
      if (patterns.some((pattern) => path.matchesGlob(project, pattern))) shards.push(shard)
  }
  for (const [project, shards] of covered) {
    const count = Number(shards[0]?.split('/')[1] ?? 1)
    const every = Array.from({ length: count }, (_, index) => `${index + 1}/${count}`)
    assert.deepEqual(shards.sort(), every, `${project} is in no part, or in more than one`)
  }
})
