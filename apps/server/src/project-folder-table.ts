import type { Context, ContextPlace, ProjectFolder } from '@harness/contracts'
import type { DatabaseSync } from './sqlite.js'

/**
 * The folders the person keeps projects in (folders.ts), and what agents are told about projects
 * and folders (contexts.ts). A project's rows stay when it is taken off the list, so that it is
 * back in its place once it is added again. A folder's context goes with the folder.
 */
export const PROJECT_FOLDER_TABLES = `CREATE TABLE IF NOT EXISTS project_folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT REFERENCES project_folders(id),
  position   INTEGER NOT NULL,
  icon       TEXT,
  color      TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_places (
  project_path TEXT PRIMARY KEY,
  folder_id    TEXT NOT NULL REFERENCES project_folders(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS contexts (
  project_path TEXT UNIQUE,
  folder_id    TEXT UNIQUE REFERENCES project_folders(id) ON DELETE CASCADE,
  text         TEXT NOT NULL,
  files_json   TEXT NOT NULL,
  changed_at   INTEGER NOT NULL,
  CHECK ((project_path IS NULL) <> (folder_id IS NULL))
);`

type FolderRow = {
  id: string
  name: string
  parent_id: string | null
  icon: string | null
  color: string | null
  created_at: number | bigint
}
type PlaceRow = { project_path: string; folder_id: string }
type ContextRow = {
  project_path: string | null
  folder_id: string | null
  text: string
  files_json: string
  changed_at: number | bigint
}

export class ProjectFolderTable {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
  }

  /** Those of one parent in the order they are shown. */
  folders(): ProjectFolder[] {
    const rows = this.#db
      .prepare('SELECT * FROM project_folders ORDER BY position, created_at, id')
      .all() as FolderRow[]
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      ...(row.parent_id === null ? {} : { parentId: row.parent_id }),
      ...(row.icon === null ? {} : { icon: row.icon }),
      ...(row.color === null ? {} : { color: row.color }),
      createdAt: Number(row.created_at),
    }))
  }

  /** A new one goes behind those of its parent; one that is there keeps its place. */
  save({ id, name, parentId, icon, color, createdAt }: ProjectFolder): void {
    this.#db
      .prepare(
        `INSERT INTO project_folders (id, name, parent_id, position, icon, color, created_at)
         VALUES (?1, ?2, ?3,
           (SELECT COALESCE(MAX(position), -1) + 1 FROM project_folders WHERE parent_id IS ?3),
           ?4, ?5, ?6)
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, icon = excluded.icon, color = excluded.color`,
      )
      .run(id, name, parentId ?? null, icon ?? null, color ?? null, createdAt)
  }

  /** These are the folders in `parentId`, in this order. */
  arrange(parentId: string | null, ids: readonly string[]): void {
    const put = this.#put()
    this.#together(() => ids.forEach((id, at) => put.run(parentId, at, id)))
  }

  /** What is in it goes to where it was. Whether there was one. */
  remove(id: string): boolean {
    const all = this.folders()
    const folder = all.find((one) => one.id === id)
    if (!folder) return false
    const parentId = folder.parentId ?? null
    const beside = all
      .filter((one) => (one.parentId ?? null) === parentId)
      .flatMap((one) => (one === folder ? all.filter((inside) => inside.parentId === id) : one))
    const put = this.#put()
    this.#together(() => {
      beside.forEach((one, at) => put.run(parentId, at, one.id))
      if (parentId !== null)
        this.#db
          .prepare('UPDATE project_places SET folder_id = ? WHERE folder_id = ?')
          .run(parentId, id)
      this.#db.prepare('DELETE FROM project_folders WHERE id = ?').run(id)
    })
    return true
  }

  places(): { projectPath: string; folderId: string }[] {
    const rows = this.#db
      .prepare('SELECT * FROM project_places ORDER BY project_path')
      .all() as PlaceRow[]
    return rows.map((row) => ({ projectPath: row.project_path, folderId: row.folder_id }))
  }

  /** Takes projects out of where they are, and puts some into a folder; null is the top. */
  place(out: readonly string[], projectPaths: readonly string[], folderId: string | null): void {
    const leave = this.#db.prepare('DELETE FROM project_places WHERE project_path = ?')
    const enter = this.#db.prepare(
      'INSERT OR REPLACE INTO project_places (project_path, folder_id) VALUES (?, ?)',
    )
    this.#together(() => {
      for (const one of out) leave.run(one)
      if (folderId !== null) for (const one of projectPaths) enter.run(one, folderId)
    })
  }

  contexts(): Context[] {
    const rows = this.#db.prepare('SELECT * FROM contexts ORDER BY rowid').all() as ContextRow[]
    return rows.map((row) => ({
      place:
        row.folder_id === null ? { projectPath: row.project_path! } : { folderId: row.folder_id },
      text: row.text,
      files: JSON.parse(row.files_json) as string[],
      changedAt: Number(row.changed_at),
    }))
  }

  saveContext({ place, text, files, changedAt }: Context): void {
    const [column, value] = columnOf(place)
    this.#db
      .prepare(
        `INSERT INTO contexts (${column}, text, files_json, changed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (${column}) DO UPDATE SET
           text = excluded.text, files_json = excluded.files_json, changed_at = excluded.changed_at`,
      )
      .run(value, text, JSON.stringify(files), changedAt)
  }

  removeContext(place: ContextPlace): void {
    const [column, value] = columnOf(place)
    this.#db.prepare(`DELETE FROM contexts WHERE ${column} = ?`).run(value)
  }

  /** What was listed as a project is a checkout of this one: what the project has itself stays. */
  mergeProject(from: string, into: string): void {
    for (const table of ['project_places', 'contexts']) {
      this.#db
        .prepare(`UPDATE OR IGNORE ${table} SET project_path = ? WHERE project_path = ?`)
        .run(into, from)
      this.#db.prepare(`DELETE FROM ${table} WHERE project_path = ?`).run(from)
    }
  }

  #put() {
    return this.#db.prepare('UPDATE project_folders SET parent_id = ?, position = ? WHERE id = ?')
  }

  #together(action: () => void): void {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      action()
      this.#db.exec('COMMIT')
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }
}

const columnOf = (place: ContextPlace): ['folder_id' | 'project_path', string] =>
  'folderId' in place ? ['folder_id', place.folderId] : ['project_path', place.projectPath]
