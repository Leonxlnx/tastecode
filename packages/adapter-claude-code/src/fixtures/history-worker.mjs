// Stands in for history-worker.js in tests: answers by the session title, so a test can
// see where the read ran, what reached the worker, and how failures come back.
import { writeFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'

const { locator, session } = workerData
if (session.title === 'busy') {
  // Holds its own thread, not the test's.
  const until = Date.now() + 300
  while (Date.now() < until);
  parentPort.postMessage({
    events: [{ type: 'thread.started', thread: { id: session.id, title: locator } }],
  })
} else if (session.title === 'timed') {
  // Reports when it ran, so a test can see whether two reads overlapped.
  const started = Date.now()
  while (Date.now() < started + 200);
  parentPort.postMessage({
    events: [
      { type: 'thread.started', thread: { id: session.id, title: `${started}-${Date.now()}` } },
    ],
  })
} else if (session.title === 'failing') {
  parentPort.postMessage({ error: 'Transcript could not be read' })
} else {
  // Never answers, like a read that is still running. The marker tells a test that the read
  // got past its transcript check and this worker runs, so it can stop the read right then.
  writeFileSync(`${locator}.parked`, '')
  setInterval(() => undefined, 1000)
}
