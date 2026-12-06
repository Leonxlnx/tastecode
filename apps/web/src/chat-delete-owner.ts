/**
 * Hold the job while the renderer can undo or commit it. The browser also
 * releases the lock on a crash, allowing the saved intent to be recovered.
 */
export function holdChatDeleteOwner(owner: string, save: () => void): () => void {
  if (!navigator.locks) return () => {}
  let release!: () => void
  const lifetime = new Promise<void>((resolve) => {
    release = resolve
  })
  let active = true
  void navigator.locks
    .request(owner, () => {
      if (!active) return
      save()
      return lifetime
    })
    .catch(() => undefined)
  return () => {
    active = false
    release()
  }
}

export async function recoverChatDelete(
  owner: string | undefined,
  recover: () => Promise<void>,
): Promise<void> {
  const locks = navigator.locks
  if (locks) {
    // Legacy jobs share a journal and a lock. The caller rechecks the
    // stored intent inside it before touching an isolated checkout.
    let granted = false
    try {
      await locks.request(owner ?? 'tastecode:delete-legacy', { ifAvailable: true }, (lock) => {
        if (!lock) return
        granted = true
        return recover()
      })
      return
    } catch (error) {
      // Only a failure to acquire falls back. Never repeat a failed delete.
      if (granted) throw error
    }
  }
  if (!owner) {
    // Without cross-window locks only jobs already past Undo are recoverable.
    await recover()
  }
}
