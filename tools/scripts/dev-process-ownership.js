import path from 'node:path'

export function sameProcess(left, right) {
  return Boolean(
    left &&
    right &&
    left.pid === right.pid &&
    left.started &&
    left.started === right.started &&
    left.command === right.command,
  )
}

export function previousRunTarget(listenerPid, byPid, root, owner, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path
  const normalize = (value) => {
    const normalized = paths.normalize(value)
    return platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  const entry = normalize(paths.join(root, 'tools', 'scripts', 'dev.js'))
  const visited = new Set()
  let candidate = byPid.get(listenerPid)
  while (candidate && !visited.has(candidate.pid)) {
    visited.add(candidate.pid)
    const args = (candidate.command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((arg) =>
      arg.replace(/^["']|["']$/g, ''),
    )
    const isNode = /^node(?:\.exe)?$/i.test(paths.basename(args[0] ?? ''))
    const entryArgument = args[1] ?? ''
    if (
      isNode &&
      ((paths.isAbsolute(entryArgument) && normalize(entryArgument) === entry) ||
        (owner?.root === root && sameProcess(owner, candidate)))
    )
      return candidate.pid
    candidate = byPid.get(candidate.ppid)
  }
  return undefined
}

/** The recorded launcher of this checkout, if that very process still runs. */
function recordedRun(byPid, root, owner) {
  return owner?.root === root && sameProcess(owner, byPid.get(owner.pid)) ? owner.pid : undefined
}

/**
 * The launchers a new start replaces: those that hold one of the ports, and the recorded one,
 * which holds none for as long as it is still building.
 */
export function devStopTargets(listeners, byPid, root, owner, platform) {
  const targets = new Set()
  const recorded = recordedRun(byPid, root, owner)
  if (recorded !== undefined) targets.add(recorded)
  for (const [port, pids] of listeners) {
    for (const pid of pids) {
      const target = previousRunTarget(pid, byPid, root, owner, platform)
      if (target === undefined) {
        throw new Error(
          `Port ${port} is owned by PID ${pid}, not a verified dev stack for ${root}. ` +
            'Stop that process yourself before retrying; no process was stopped.',
        )
      }
      targets.add(target)
    }
  }
  return targets
}

export function descendantProcesses(targets, byPid) {
  const owned = new Map()
  for (const candidate of byPid.values()) {
    const visited = new Set()
    let ancestor = candidate
    while (ancestor && !visited.has(ancestor.pid)) {
      visited.add(ancestor.pid)
      if (targets.has(ancestor.pid)) {
        owned.set(candidate.pid, candidate)
        break
      }
      ancestor = byPid.get(ancestor.ppid)
    }
  }
  return owned
}

export function verifiedRemainingPids(listeners, byPid, owned) {
  const pids = new Set([...listeners.values()].flatMap((values) => [...values]))
  for (const pid of pids) {
    if (!sameProcess(owned.get(pid), byPid.get(pid))) {
      throw new Error(
        `Dev port ownership changed to PID ${pid}; refusing to stop an unverified process.`,
      )
    }
  }
  return pids
}

/**
 * Map each listening TCP port in `netstat -ano -p tcp` output to its owning PIDs.
 * netstat prints the state in the system language (German Windows says ABHÖREN), so a
 * listener is recognized by its unconnected foreign address instead of the state text.
 */
export function netstatListeners(stdout) {
  const listeners = new Map()
  for (const line of stdout.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/)
    if (fields.length < 5 || fields[0].toUpperCase() !== 'TCP') continue
    if (!/^(?:0\.0\.0\.0|\[::\]):0$/.test(fields[2])) continue
    const port = Number.parseInt(fields[1].match(/:(\d+)$/)?.[1] ?? '', 10)
    const pid = Number.parseInt(fields.at(-1), 10)
    const pids = listeners.get(port) ?? new Set()
    pids.add(pid)
    listeners.set(port, pids)
  }
  return listeners
}
