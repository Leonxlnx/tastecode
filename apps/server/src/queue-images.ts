import type { KeptAttachments } from './uploaded-attachment.js'

// The phone owns the durable copy. Keep only a bounded, short-lived prefix
// here. No client-supplied path, partial file or unbounded set of timers.
export class QueueImages {
  private uploads = new Map<
    string,
    { device?: string | undefined; data: string; timer: NodeJS.Timeout }
  >()

  remove(device: string) {
    for (const [id, upload] of this.uploads) {
      if (upload.device !== device) continue
      clearTimeout(upload.timer)
      this.uploads.delete(id)
    }
  }

  async append(
    files: KeptAttachments,
    name: string,
    id: string,
    offset: number,
    data: string,
    last: boolean,
    device?: string,
  ) {
    id = JSON.stringify([device, id])
    const current = this.uploads.get(id)
    const prefix = current?.data ?? ''
    if (offset !== prefix.length) return { path: '', next: prefix.length }
    if (
      !current &&
      (this.uploads.size >= 24 ||
        [...this.uploads.values()].filter((row) => row.device === device).length >= 8)
    )
      throw Error('Too many pictures. Try again later.')
    if (
      data.length > 131072 ||
      prefix.length + data.length > 34952536 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
      data.length % 4 ||
      (!last && data.endsWith('='))
    )
      throw Error('Invalid picture or picture exceeds 25 MB.')
    if (current) clearTimeout(current.timer)
    const joined = prefix + data
    if (last) {
      this.uploads.delete(id)
      return { path: await files.save({ name, data: joined }), next: joined.length }
    }
    const timer = setTimeout(() => this.uploads.delete(id), 10 * 60000)
    timer.unref()
    this.uploads.set(id, { device, data: joined, timer })
    return { path: '', next: joined.length }
  }
}
