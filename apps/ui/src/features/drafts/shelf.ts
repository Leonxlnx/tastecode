/**
 * What is kept over a restart and is no text: pictures and files, which the window's storage
 * (localStorage) has no room for. A shelf is a small store of its own in IndexedDB. Nobody has to
 * mind its failures (storage off, the disk full): the same as nothing kept there.
 */
export type Shelf<T> = {
  get: (key: string) => Promise<T | undefined>
  /** Whether it is kept. */
  put: (key: string, value: T) => Promise<boolean>
  drop: (key: string) => Promise<void>
  keys: () => Promise<string[]>
}

const STORE = 'kept'

export function shelf<T>(name: string): Shelf<T> {
  let opening: Promise<IDBDatabase> | undefined
  const database = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const asked = indexedDB.open(`yolren.${name}`, 1)
      asked.onupgradeneeded = () => asked.result.createObjectStore(STORE)
      asked.onsuccess = () => resolve(asked.result)
      asked.onerror = () => reject(asked.error ?? new Error('No storage.'))
    }))
  /** Runs one request, and answers once what it wrote is on the disk. */
  const run = async <R>(
    mode: IDBTransactionMode,
    ask: (store: IDBObjectStore) => IDBRequest<R>,
  ): Promise<R> => {
    const all = (await database()).transaction(STORE, mode)
    const asked = ask(all.objectStore(STORE))
    return new Promise<R>((resolve, reject) => {
      const failed = () => reject(all.error ?? new Error('No storage.'))
      all.oncomplete = () => resolve(asked.result)
      all.onabort = failed
      all.onerror = failed
    })
  }
  return {
    get: (key) => run<T | undefined>('readonly', (store) => store.get(key)).catch(() => undefined),
    put: (key, value) =>
      run('readwrite', (store) => store.put(value, key)).then(
        () => true,
        () => false,
      ),
    drop: (key) =>
      run('readwrite', (store) => store.delete(key)).then(
        () => undefined,
        () => undefined,
      ),
    keys: () =>
      run('readonly', (store) => store.getAllKeys()).then(
        (keys) => keys.filter((key) => typeof key === 'string'),
        () => [],
      ),
  }
}
