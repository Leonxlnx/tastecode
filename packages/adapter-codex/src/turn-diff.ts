/**
 * A rollout keeps one patch per edit, while live Codex sends the turn's net
 * diff. Patches that touch the same file — including across renames, empty
 * creations/deletions, and missing final newlines — are composed into that
 * file's net patch, so the file is listed once with the turn's line counts and
 * `git apply --reverse` restores it cleanly.
 */
export function turnDiff(patches: readonly string[]): string {
  type Group = { edits: string[] }
  const groups: Group[] = []
  const byLive = new Map<string, Group>()
  const byDeleted = new Map<string, Group>()
  const byFallback = new Map<string, Group>()

  for (const patch of patches) {
    // Each patch ends its own last hunk: `git apply --recount` would read a
    // blank separator line as one more context line, and Undo would fail.
    const normalized = patch.endsWith('\n') ? patch : `${patch}\n`
    const info = patchIdentity(normalized)
    if (!info) {
      const key = normalized.split('\n', 1)[0]!
      let group = byFallback.get(key)
      if (!group) {
        group = { edits: [] }
        byFallback.set(key, group)
        groups.push(group)
      }
      group.edits.push(normalized)
      continue
    }

    const { from, to, created, deleted } = info
    let group: Group | undefined
    if (created) {
      group = byDeleted.get(to)
      if (group) {
        byDeleted.delete(to)
        group.edits.push(normalized)
      } else {
        const live = byLive.get(to)
        if (live) {
          group = live
          group.edits.push(normalized)
        } else {
          group = { edits: [normalized] }
          groups.push(group)
        }
      }
    } else {
      group = byLive.get(from)
      if (group) {
        byLive.delete(from)
        group.edits.push(normalized)
      } else {
        group = { edits: [normalized] }
        groups.push(group)
      }
    }

    if (deleted) {
      byDeleted.set(from, group)
    } else {
      if (to !== from) byDeleted.delete(to)
      byLive.set(to, group)
    }
  }

  return groups
    .map(({ edits }) => (edits.length === 1 ? edits[0]! : (composeFile(edits) ?? edits.join(''))))
    .join('')
}

type Op =
  { kind: 'keep'; count: number; text?: string } | { kind: 'delete' | 'insert'; text: string }

type Patch = {
  from: string
  to: string
  created: boolean
  deleted: boolean
  oldMode?: string
  newMode?: string
  ops: Op[]
}

const CONTEXT = 3
const NO_NEWLINE = '\\ No newline at end of file'

function stripPathPrefix(token: string, prefix: 'a/' | 'b/'): string | undefined {
  const value = token.endsWith('\t') ? token.slice(0, -1) : token
  if (value.startsWith(`"${prefix}`)) return `"${value.slice(1 + prefix.length)}`
  if (value.startsWith(prefix)) return value.slice(prefix.length)
  return undefined
}

function formatPath(token: string, prefix: 'a/' | 'b/'): string {
  return token.startsWith('"') ? `"${prefix}${token.slice(1)}` : `${prefix}${token}`
}

function parseDiffGitLine(line: string): { from: string; to: string } | undefined {
  if (!line.startsWith('diff --git ')) return undefined
  const rest = line.slice('diff --git '.length)
  if (rest.startsWith('"')) {
    const match = /^("(?:\\.|[^"\\])*") ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(rest)
    if (!match) return undefined
    const from = stripPathPrefix(match[1]!, 'a/')
    const to = stripPathPrefix(match[2]!, 'b/')
    return from !== undefined && to !== undefined ? { from, to } : undefined
  }
  if (rest.endsWith('"')) {
    const match = /^(a\/.*?) ("(?:\\.|[^"\\])*")$/.exec(rest)
    if (!match) return undefined
    const from = stripPathPrefix(match[1]!, 'a/')
    const to = stripPathPrefix(match[2]!, 'b/')
    return from !== undefined && to !== undefined ? { from, to } : undefined
  }
  // Identical unquoted paths (handles spaces in file names).
  if (rest.startsWith('a/') && rest.length >= 5 && (rest.length - 5) % 2 === 0) {
    const half = (rest.length - 5) / 2
    if (rest.slice(2 + half, 5 + half) === ' b/') {
      const left = rest.slice(2, 2 + half)
      const right = rest.slice(5 + half)
      if (left === right) return { from: left, to: right }
    }
  }
  const match = /^a\/(\S+) b\/(\S+)$/.exec(rest)
  return match ? { from: match[1]!, to: match[2]! } : undefined
}

/** Extracts pre/post path and create/delete status from any Git diff header for grouping. */
function patchIdentity(
  patch: string,
): { from: string; to: string; created: boolean; deleted: boolean } | undefined {
  const lines = patch.replace(/\n$/, '').split('\n')
  const firstLine = lines[0]
  if (!firstLine?.startsWith('diff --git ')) return undefined
  let created = false
  let deleted = false
  let renameFrom: string | undefined
  let renameTo: string | undefined
  let minusPath: string | undefined
  let plusPath: string | undefined
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!
    if (line.startsWith('@@') || line.startsWith('Binary files ') || line === 'GIT binary patch')
      break
    if (line.startsWith('new file mode ')) created = true
    else if (line.startsWith('deleted file mode ')) deleted = true
    else if (line.startsWith('rename from ')) renameFrom = line.slice('rename from '.length)
    else if (line.startsWith('rename to ')) renameTo = line.slice('rename to '.length)
    else if (line === '--- /dev/null') created = true
    else if (line === '+++ /dev/null') deleted = true
    else if (line.startsWith('--- ')) minusPath = stripPathPrefix(line.slice(4), 'a/')
    else if (line.startsWith('+++ ')) plusPath = stripPathPrefix(line.slice(4), 'b/')
  }
  const diffPaths = parseDiffGitLine(firstLine)
  const from =
    renameFrom ??
    minusPath ??
    diffPaths?.from ??
    (created ? (plusPath ?? diffPaths?.to) : undefined)
  const to =
    renameTo ?? plusPath ?? diffPaths?.to ?? (deleted ? (minusPath ?? diffPaths?.from) : undefined)
  if (!from || !to) return undefined
  return { from, to, created, deleted }
}

function composeFile(edits: readonly string[]): string | undefined {
  const parsed = edits.map(parse)
  if (!parsed.every((patch): patch is Patch => patch !== undefined)) return undefined
  const first = parsed[0]!
  const last = parsed.at(-1)!

  let initialMode: string | undefined
  let currentMode: string | undefined
  for (let index = 0; index < parsed.length; index += 1) {
    const patch = parsed[index]!
    if (index > 0) {
      const prev = parsed[index - 1]!
      if (prev.deleted) {
        if (!patch.created || patch.to !== prev.from) return undefined
      } else {
        if (patch.created || patch.from !== prev.to) return undefined
      }
    }
    if (patch.oldMode !== undefined) {
      if (initialMode === undefined && !first.created) initialMode = patch.oldMode
      if (currentMode !== undefined && currentMode !== patch.oldMode) return undefined
    }
    if (patch.newMode !== undefined) currentMode = patch.newMode
    else if (patch.deleted) currentMode = undefined
  }

  let ops = first.ops
  for (const patch of parsed.slice(1)) {
    const next = compose(ops, patch.ops)
    if (!next) return undefined
    ops = next
  }

  const body = hunks(unchanged(ops))
  const created = first.created
  const deleted = last.deleted
  if (created && deleted) return body ? undefined : ''

  if (created) {
    const target = last.to
    const mode = currentMode ?? '100644'
    const header = `diff --git ${formatPath(target, 'a/')} ${formatPath(target, 'b/')}`
    if (!body) return `${header}\nnew file mode ${mode}\n`
    return [
      header,
      `new file mode ${mode}`,
      '--- /dev/null',
      `+++ ${formatPath(target, 'b/')}`,
      `${body}\n`,
    ].join('\n')
  }

  if (deleted) {
    const source = first.from
    const mode = initialMode ?? '100644'
    const header = `diff --git ${formatPath(source, 'a/')} ${formatPath(source, 'b/')}`
    if (!body) return `${header}\ndeleted file mode ${mode}\n`
    return [
      header,
      `deleted file mode ${mode}`,
      `--- ${formatPath(source, 'a/')}`,
      '+++ /dev/null',
      `${body}\n`,
    ].join('\n')
  }

  const from = first.from
  const to = last.to
  const renamed = from !== to
  const headerLines: string[] = []
  if (initialMode && currentMode && initialMode !== currentMode) {
    headerLines.push(`old mode ${initialMode}`, `new mode ${currentMode}`)
  }
  if (renamed) {
    headerLines.push(`rename from ${from}`, `rename to ${to}`)
  }
  const header = `diff --git ${formatPath(from, 'a/')} ${formatPath(to, 'b/')}`
  if (!body) {
    return headerLines.length ? [header, ...headerLines, ''].join('\n') : ''
  }
  return [
    header,
    ...headerLines,
    `--- ${formatPath(from, 'a/')}`,
    `+++ ${formatPath(to, 'b/')}`,
    `${body}\n`,
  ].join('\n')
}

/** A patch as edits of its whole file; `keep` lines outside the hunks have no text. */
function parse(patch: string): Patch | undefined {
  const lines = patch.replace(/\n$/, '').split('\n')
  let index = lines.findIndex((line) => line.startsWith('@@'))
  const headers = index < 0 ? lines : lines.slice(0, index)
  if (!headers[0]?.startsWith('diff --git ')) return undefined

  let created = false
  let deleted = false
  let oldMode: string | undefined
  let newMode: string | undefined
  let renameFrom: string | undefined
  let renameTo: string | undefined
  let minusPath: string | undefined
  let plusPath: string | undefined
  let sawMinus = false
  let sawPlus = false

  for (let i = 1; i < headers.length; i += 1) {
    const line = headers[i]!
    let match: RegExpExecArray | null
    if ((match = /^new file mode (\S+)$/.exec(line))) {
      created = true
      newMode = match[1]!
    } else if ((match = /^deleted file mode (\S+)$/.exec(line))) {
      deleted = true
      oldMode = match[1]!
    } else if ((match = /^old mode (\S+)$/.exec(line))) {
      oldMode = match[1]!
    } else if ((match = /^new mode (\S+)$/.exec(line))) {
      newMode = match[1]!
    } else if (/^similarity index \d+%$/.test(line)) {
      continue
    } else if (/^index [0-9a-f]+\.\.[0-9a-f]+(?: \d+)?$/.test(line)) {
      continue
    } else if (line.startsWith('rename from ')) {
      renameFrom = line.slice('rename from '.length)
    } else if (line.startsWith('rename to ')) {
      renameTo = line.slice('rename to '.length)
    } else if (line.startsWith('--- ')) {
      if (sawMinus || sawPlus) return undefined
      sawMinus = true
      if (line === '--- /dev/null') {
        created = true
      } else {
        minusPath = stripPathPrefix(line.slice(4), 'a/')
        if (minusPath === undefined) return undefined
      }
    } else if (line.startsWith('+++ ')) {
      if (!sawMinus || sawPlus) return undefined
      sawPlus = true
      if (line === '+++ /dev/null') {
        deleted = true
      } else {
        plusPath = stripPathPrefix(line.slice(4), 'b/')
        if (plusPath === undefined) return undefined
      }
    } else {
      return undefined
    }
  }

  if (created && deleted) return undefined
  if (sawMinus !== sawPlus) return undefined
  if (index >= 0 && (!sawMinus || !sawPlus)) return undefined
  if ((renameFrom === undefined) !== (renameTo === undefined)) return undefined

  const diffPaths = parseDiffGitLine(headers[0]!)
  const from =
    renameFrom ??
    minusPath ??
    diffPaths?.from ??
    (created ? (plusPath ?? diffPaths?.to) : undefined)
  const to =
    renameTo ?? plusPath ?? diffPaths?.to ?? (deleted ? (minusPath ?? diffPaths?.from) : undefined)
  if (!from || !to) return undefined

  // Header-only patch: empty file creation/deletion, pure rename, or mode change.
  if (index < 0) {
    if (created) {
      return {
        from: to,
        to,
        created: true,
        deleted: false,
        ...(newMode ? { newMode } : {}),
        ops: [],
      }
    }
    if (deleted) {
      return {
        from,
        to: from,
        created: false,
        deleted: true,
        ...(oldMode ? { oldMode } : {}),
        ops: [],
      }
    }
    if (renameFrom !== undefined || (oldMode !== undefined && newMode !== undefined)) {
      return {
        from,
        to,
        created: false,
        deleted: false,
        ...(oldMode ? { oldMode } : {}),
        ...(newMode ? { newMode } : {}),
        ops: [{ kind: 'keep', count: Infinity }],
      }
    }
    return undefined
  }

  const ops: Op[] = []
  let line = 1
  let oldEnded = false
  let newEnded = false
  while (index < lines.length) {
    if (oldEnded || newEnded) return undefined
    const start = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(lines[index]!)
    if (!start) return undefined
    const rows: string[] = []
    for (index += 1; index < lines.length && !lines[index]!.startsWith('@@'); index += 1)
      rows.push(lines[index]!)
    if (rows.length === 0 || rows.some((row) => !/^[ +-]/.test(row) && row !== NO_NEWLINE))
      return undefined
    const oldCount = rows.filter((row) => row.startsWith(' ') || row.startsWith('-')).length
    const first = oldCount === 0 ? Number(start[1]) + 1 : Number(start[1])
    if (first < line) return undefined
    if (first > line) {
      if (created) return undefined
      ops.push({ kind: 'keep', count: first - line })
    }
    let lastKind: 'keep' | 'delete' | 'insert' | undefined
    for (const row of rows) {
      if (row === NO_NEWLINE) {
        const previous = ops.at(-1)
        if (!lastKind || !previous?.text?.endsWith('\n')) return undefined
        previous.text = previous.text.slice(0, -1)
        if (lastKind === 'delete') oldEnded = true
        else if (lastKind === 'insert') newEnded = true
        else {
          oldEnded = true
          newEnded = true
        }
        lastKind = undefined
        continue
      }
      const text = `${row.slice(1)}\n`
      if (row.startsWith(' ')) {
        if (oldEnded || newEnded || created || deleted) return undefined
        ops.push({ kind: 'keep', count: 1, text })
        lastKind = 'keep'
      } else if (row.startsWith('-')) {
        if (oldEnded || created) return undefined
        ops.push({ kind: 'delete', text })
        lastKind = 'delete'
      } else {
        if (newEnded || deleted) return undefined
        ops.push({ kind: 'insert', text })
        lastKind = 'insert'
      }
    }
    line = first + oldCount
  }
  if (!created && !deleted && !oldEnded && !newEnded) {
    ops.push({ kind: 'keep', count: Infinity })
  }
  return {
    from,
    to,
    created,
    deleted,
    ...(oldMode ? { oldMode } : {}),
    ...(newMode ? { newMode } : {}),
    ops,
  }
}

/** Edits from A to B followed by edits from B to C, as edits from A to C. */
function compose(first: readonly Op[], second: readonly Op[]): Op[] | undefined {
  const out: Op[] = []
  let i = 0
  let j = 0
  let a: Op | undefined = first[0]
  let b: Op | undefined = second[0]
  for (;;) {
    if (a?.kind === 'delete') {
      out.push(a)
      a = first[++i]
      continue
    }
    if (b?.kind === 'insert') {
      out.push(b)
      b = second[++j]
      continue
    }
    if (a === undefined && b === undefined) return out
    if (a === undefined) {
      if (b?.kind === 'keep' && b.count === Infinity && j === second.length - 1) return out
      return undefined
    }
    if (b === undefined) {
      if (a.kind === 'keep' && a.count === Infinity && i === first.length - 1) return out
      return undefined
    }
    // `a` produces a line of B and `b` consumes it.
    if (a.kind === 'keep' && b.kind === 'keep' && a.count === Infinity && b.count === Infinity) {
      out.push(a)
      return out
    }
    if (a.text !== undefined && b.text !== undefined && a.text !== b.text) return undefined
    const count = a.kind === 'keep' && b.kind === 'keep' ? Math.min(a.count, b.count) : 1
    if (a.kind === 'keep' && b.kind === 'keep') {
      const text = a.text ?? b.text
      out.push(text === undefined ? { kind: 'keep', count } : { kind: 'keep', count, text })
    } else if (a.kind === 'keep' && b.kind === 'delete') {
      out.push(b)
    } else if (a.kind === 'insert' && b.kind === 'keep') {
      out.push(a)
    }
    a = a.kind === 'keep' && a.count > count ? { kind: 'keep', count: a.count - count } : first[++i]
    b =
      b.kind === 'keep' && b.count > count ? { kind: 'keep', count: b.count - count } : second[++j]
  }
}

/**
 * A later edit that restores what an earlier one removed leaves the same line
 * deleted and inserted again. Lines that both ends of a change share are kept.
 */
function unchanged(ops: readonly Op[]): Op[] {
  const out: Op[] = []
  for (let index = 0; index < ops.length;) {
    if (ops[index]!.kind === 'keep') {
      out.push(ops[index++]!)
      continue
    }
    const removed: string[] = []
    const added: string[] = []
    for (; index < ops.length && ops[index]!.kind !== 'keep'; index += 1)
      (ops[index]!.kind === 'delete' ? removed : added).push(ops[index]!.text!)
    let start = 0
    while (start < removed.length && start < added.length && removed[start] === added[start])
      start += 1
    let end = 0
    while (
      end < removed.length - start &&
      end < added.length - start &&
      removed.at(-1 - end) === added.at(-1 - end)
    )
      end += 1
    const keep = (text: string): Op => ({ kind: 'keep', count: 1, text })
    out.push(
      ...removed.slice(0, start).map(keep),
      ...removed.slice(start, removed.length - end).map((text): Op => ({ kind: 'delete', text })),
      ...added.slice(start, added.length - end).map((text): Op => ({ kind: 'insert', text })),
      ...removed.slice(removed.length - end).map(keep),
    )
  }
  return out
}

function pushHunkLine(rows: string[], prefix: ' ' | '-' | '+', text: string): void {
  if (text.endsWith('\n')) rows.push(`${prefix}${text.slice(0, -1)}`)
  else rows.push(`${prefix}${text}`, NO_NEWLINE)
}

/** Unified hunks with up to three lines of known context around each change. */
function hunks(ops: readonly Op[]): string {
  type Hunk = {
    oldStart: number
    newStart: number
    oldEnd: number
    trailing: number
    rows: string[]
  }
  const out: string[] = []
  let current: Hunk | undefined
  let lead: Array<{ text: string; oldLine: number; newLine: number }> = []
  let oldLine = 1
  let newLine = 1
  const close = () => {
    if (!current) return
    const oldCount = current.rows.filter((row) => row.startsWith(' ') || row.startsWith('-')).length
    const newCount = current.rows.filter((row) => row.startsWith(' ') || row.startsWith('+')).length
    out.push(
      `@@ -${oldCount ? current.oldStart : current.oldStart - 1},${oldCount} +${newCount ? current.newStart : current.newStart - 1},${newCount} @@`,
      ...current.rows,
    )
  }

  for (const op of ops) {
    if (op.kind === 'keep') {
      if (op.text === undefined) {
        lead = []
      } else if (current && current.oldEnd === oldLine && current.trailing < CONTEXT) {
        pushHunkLine(current.rows, ' ', op.text)
        current.trailing += 1
        current.oldEnd += 1
      } else {
        lead.push({ text: op.text, oldLine, newLine })
        if (lead.length > CONTEXT) lead.shift()
      }
      if (op.count !== Infinity) {
        oldLine += op.count
        newLine += op.count
      }
      continue
    }
    const start = lead[0] ?? { oldLine, newLine }
    if (!current || current.oldEnd !== start.oldLine) {
      close()
      current = {
        oldStart: start.oldLine,
        newStart: start.newLine,
        oldEnd: start.oldLine,
        trailing: 0,
        rows: [],
      }
    }
    for (const entry of lead) pushHunkLine(current.rows, ' ', entry.text)
    lead = []
    pushHunkLine(current.rows, op.kind === 'delete' ? '-' : '+', op.text)
    if (op.kind === 'delete') oldLine += 1
    else newLine += 1
    current.oldEnd = oldLine
    current.trailing = 0
  }
  close()
  return out.join('\n')
}
