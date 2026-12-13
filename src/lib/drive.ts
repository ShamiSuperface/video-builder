/**
 * Google Drive folders, read straight from the browser. Sign-in uses Google
 * Identity Services (an access token, no server); files are listed and
 * downloaded with the Drive API v3. Nothing is uploaded anywhere.
 */

/** OAuth Web client id. Not a secret; can also be set in the app (stored per browser). */
export const DEFAULT_CLIENT_ID = ''
const CLIENT_KEY = 'vb-google-client-id'
const SAVED_KEY = 'vb-drive-folders'
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly'
const API = 'https://www.googleapis.com/drive/v3'
export const FOLDER_MIME = 'application/vnd.google-apps.folder'

export function getClientId() {
  return localStorage.getItem(CLIENT_KEY) || DEFAULT_CLIENT_ID
}
export function setClientId(id: string) {
  if (id.trim()) localStorage.setItem(CLIENT_KEY, id.trim())
  else localStorage.removeItem(CLIENT_KEY)
}

interface TokenResponse {
  access_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}
interface TokenClient {
  requestAccessToken(opts?: { prompt?: string }): void
}
type GoogleWindow = Window & {
  google?: {
    accounts: {
      oauth2: {
        initTokenClient(cfg: {
          client_id: string
          scope: string
          callback: (r: TokenResponse) => void
          error_callback?: (e: { type: string; message?: string }) => void
        }): TokenClient
      }
    }
  }
}

let gisLoading: Promise<void> | null = null
export function loadGis(): Promise<void> {
  if ((window as GoogleWindow).google?.accounts) return Promise.resolve()
  gisLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => {
      gisLoading = null
      reject(new Error('טעינת ההתחברות של גוגל נכשלה. בדקו חיבור לאינטרנט או חוסם פרסומות.'))
    }
    document.head.appendChild(s)
  })
  return gisLoading
}

let token: { value: string; expires: number } | null = null

export function isSignedIn() {
  return !!token && token.expires > Date.now()
}

/** Opens Google's sign-in popup if needed. Call from a click. */
export async function signIn(): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value
  const clientId = getClientId()
  if (!clientId) throw new Error('חסר Client ID של גוגל.')
  await loadGis()
  return new Promise((resolve, reject) => {
    const client = (window as GoogleWindow).google!.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (!r.access_token) return reject(new Error(r.error_description || r.error || 'ההתחברות נכשלה.'))
        token = { value: r.access_token, expires: Date.now() + (r.expires_in ?? 3600) * 1000 }
        resolve(r.access_token)
      },
      error_callback: (e) =>
        reject(new Error(e.type === 'popup_closed' ? 'חלון ההתחברות נסגר.' : e.message || e.type)),
    })
    client.requestAccessToken({ prompt: token ? '' : undefined })
  })
}

export function signOut() {
  token = null
}

async function api<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const t = await signIn()
  const qs = new URLSearchParams({ supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...params })
  const res = await fetch(`${API}/${path}?${qs}`, { headers: { Authorization: `Bearer ${t}` } })
  if (res.status === 401) token = null
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error?.message || `Drive: ${res.status}`)
  }
  return res.json()
}

export interface DriveItem {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  imageMediaMetadata?: { time?: string }
}

async function listAll(q: string, fields: string, orderBy = 'name'): Promise<DriveItem[]> {
  const out: DriveItem[] = []
  let pageToken = ''
  do {
    const r = await api<{ files: DriveItem[]; nextPageToken?: string }>('files', {
      q,
      fields: `nextPageToken, files(${fields})`,
      pageSize: '1000',
      orderBy,
      ...(pageToken ? { pageToken } : {}),
    })
    out.push(...r.files)
    pageToken = r.nextPageToken ?? ''
  } while (pageToken)
  return out
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

/** Subfolders of a folder ('root' is My Drive), or folders shared with the user. */
export function listFolders(parent: 'root' | 'shared' | string, search = ''): Promise<DriveItem[]> {
  const where =
    parent === 'shared' ? 'sharedWithMe' : `'${esc(parent)}' in parents`
  const q = [`mimeType = '${FOLDER_MIME}'`, 'trashed = false', search ? `name contains '${esc(search)}'` : where]
  return listAll(q.join(' and '), 'id, name, mimeType')
}

export async function getFolder(id: string): Promise<DriveItem> {
  return api<DriveItem>(`files/${encodeURIComponent(id)}`, { fields: 'id, name, mimeType' })
}

/** Accepts a folder link (drive.google.com/drive/folders/ID...) or a bare id. */
export function parseFolderLink(text: string): string | null {
  const t = text.trim()
  const m = t.match(/\/folders\/([\w-]{10,})/) || t.match(/[?&]id=([\w-]{10,})/)
  if (m) return m[1]
  return /^[\w-]{10,}$/.test(t) ? t : null
}

const IMAGE_RE = /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i

/** Image files in a folder, optionally walking its subfolders. Paths start with the folder name. */
export async function listImages(
  folder: { id: string; name: string },
  subfolders: boolean,
  onProgress?: (found: number) => void,
): Promise<(DriveItem & { path: string })[]> {
  const out: (DriveItem & { path: string })[] = []
  async function walk(id: string, prefix: string) {
    const items = await listAll(
      `'${esc(id)}' in parents and trashed = false`,
      'id, name, mimeType, size, modifiedTime, imageMediaMetadata(time)',
    )
    for (const it of items) {
      if (it.mimeType === FOLDER_MIME) {
        if (subfolders) await walk(it.id, `${prefix}${it.name}/`)
      } else if (it.mimeType.startsWith('image/') || IMAGE_RE.test(it.name)) {
        out.push({ ...it, path: `${prefix}${it.name}` })
      }
    }
    onProgress?.(out.length)
  }
  await walk(folder.id, `${folder.name}/`)
  return out
}

/** Downloads files a few at a time and returns them as File objects. */
export async function downloadImages(
  items: (DriveItem & { path: string })[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = []
  let next = 0
  let done = 0
  async function worker() {
    while (next < items.length) {
      const it = items[next++]
      const t = await signIn()
      const res = await fetch(`${API}/files/${encodeURIComponent(it.id)}?alt=media&supportsAllDrives=true`, {
        headers: { Authorization: `Bearer ${t}` },
      })
      if (!res.ok) throw new Error(`הורדת ${it.name} נכשלה (${res.status}).`)
      const blob = await res.blob()
      const lastModified = Date.parse(it.modifiedTime ?? '') || Date.now()
      out.push({ file: new File([blob], it.name, { type: blob.type || it.mimeType, lastModified }), path: it.path })
      onProgress?.(++done, items.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker))
  return out
}

export interface SavedDriveFolder {
  id: string
  name: string
  lastReadAt?: number
  lastCount?: number
}

export function savedDriveFolders(): SavedDriveFolder[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) || '[]')
  } catch {
    return []
  }
}
export function saveDriveFolder(f: SavedDriveFolder) {
  const rest = savedDriveFolders().filter((x) => x.id !== f.id)
  localStorage.setItem(SAVED_KEY, JSON.stringify([f, ...rest]))
}
export function removeDriveFolder(id: string) {
  localStorage.setItem(SAVED_KEY, JSON.stringify(savedDriveFolders().filter((x) => x.id !== id)))
}
