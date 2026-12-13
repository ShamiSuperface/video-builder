import { isImage } from './photos'

/**
 * Saved photo folders, including network folders (a mapped drive such as Z:\
 * or a \\server\share path typed into the folder dialog). Uses the File
 * System Access API, so the folder handle can be kept in IndexedDB and read
 * again later, picking up new photos, without browsing to it again.
 * Chrome and Edge on desktop only; other browsers fall back to the plain
 * folder input.
 */

type PermissionMode = { mode: 'read' }
interface DirHandle extends FileSystemDirectoryHandle {
  queryPermission(opts: PermissionMode): Promise<PermissionState>
  requestPermission(opts: PermissionMode): Promise<PermissionState>
}
type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<DirHandle>
}

export interface SavedFolder {
  id: string
  name: string
  addedAt: number
  lastReadAt?: number
  lastCount?: number
  handle: DirHandle
}

export interface FolderFile {
  file: File
  /** Path from the folder root, like the folder input's webkitRelativePath. */
  path: string
}

export function supportsFolderAccess() {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function'
}

const DB = 'video-builder-folders'
const STORE = 'folders'

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise((resolve, reject) => {
    const req = run(d.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function listFolders(): Promise<SavedFolder[]> {
  const all = await tx<SavedFolder[]>('readonly', (s) => s.getAll() as IDBRequest<SavedFolder[]>)
  return all.sort((a, b) => (b.lastReadAt ?? b.addedAt) - (a.lastReadAt ?? a.addedAt))
}

export async function removeFolder(id: string) {
  await tx('readwrite', (s) => s.delete(id))
}

/** Opens the system folder dialog. Returns null if the user cancelled. */
export async function pickFolder(): Promise<SavedFolder | null> {
  let handle: DirHandle
  try {
    handle = await (window as PickerWindow).showDirectoryPicker!({ id: 'photos', mode: 'read' })
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return null
    throw e
  }
  // Picking the same folder again reuses its entry.
  for (const f of await listFolders()) {
    if (await f.handle.isSameEntry(handle)) return f
  }
  const folder: SavedFolder = { id: crypto.randomUUID(), name: handle.name, addedAt: Date.now(), handle }
  await tx('readwrite', (s) => s.put(folder))
  return folder
}

/**
 * Browsers forget folder permission between visits, so reading a saved
 * folder asks again. Must run from a click.
 */
export async function ensurePermission(folder: SavedFolder) {
  const opts: PermissionMode = { mode: 'read' }
  if ((await folder.handle.queryPermission(opts)) === 'granted') return true
  return (await folder.handle.requestPermission(opts)) === 'granted'
}

/** Walks the folder and its subfolders and returns the image files in it. */
export async function readFolder(
  folder: SavedFolder,
  opts: { subfolders: boolean; onProgress?: (found: number, scanned: number) => void },
): Promise<FolderFile[]> {
  const out: FolderFile[] = []
  let scanned = 0
  async function walk(dir: DirHandle, prefix: string) {
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') {
        if (opts.subfolders && !entry.name.startsWith('.')) await walk(entry as unknown as DirHandle, `${prefix}${entry.name}/`)
        continue
      }
      scanned++
      const file = await (entry as FileSystemFileHandle).getFile()
      if (isImage(file)) out.push({ file, path: `${prefix}${file.name}` })
      // Network folders can be slow; report as we go.
      if (scanned % 10 === 0) opts.onProgress?.(out.length, scanned)
    }
  }
  await walk(folder.handle, `${folder.handle.name}/`)
  opts.onProgress?.(out.length, scanned)
  await tx('readwrite', (s) => s.put({ ...folder, lastReadAt: Date.now(), lastCount: out.length }))
  return out
}
