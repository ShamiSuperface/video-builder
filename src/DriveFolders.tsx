import { useEffect, useState } from 'react'
import {
  downloadImages,
  getClientId,
  getFolder,
  isSignedIn,
  listFolders,
  listImages,
  loadGis,
  parseFolderLink,
  removeDriveFolder,
  saveDriveFolder,
  savedDriveFolders,
  setClientId,
  type DriveItem,
  type SavedDriveFolder,
} from './lib/drive'

const dateFmt = new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short' })

type Crumb = { id: string; name: string }
const ROOTS: Record<'root' | 'shared', Crumb> = {
  root: { id: 'root', name: 'האחסון שלי' },
  shared: { id: 'shared', name: 'משותף איתי' },
}

/** Pick a Google Drive folder and load its photos into the app. */
export function DriveFolders({
  onFiles,
  setLoading,
}: {
  onFiles: (files: { file: File; path: string }[]) => Promise<void>
  setLoading: (s: string) => void
}) {
  const [clientId, setClient] = useState(getClientId())
  const [clientInput, setClientInput] = useState('')
  const [signedIn, setSignedIn] = useState(isSignedIn())
  const [saved, setSaved] = useState<SavedDriveFolder[]>(savedDriveFolders())
  const [trail, setTrail] = useState<Crumb[]>([ROOTS.root])
  const [folders, setFolders] = useState<DriveItem[] | null>(null)
  const [search, setSearch] = useState('')
  const [link, setLink] = useState('')
  const [subfolders, setSubfolders] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const current = trail[trail.length - 1]

  // Load Google's script early, so the sign-in popup opens straight from the click.
  useEffect(() => {
    if (clientId) loadGis().catch(() => {})
  }, [clientId])

  async function run(fn: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setLoading('')
      setError((e as Error).message)
    } finally {
      setBusy(false)
      setSignedIn(isSignedIn())
    }
  }

  async function browse(next: Crumb[], q = '') {
    const at = next[next.length - 1]
    const list = await listFolders(q ? 'root' : (at.id as 'root'), q)
    setTrail(next)
    setFolders(list)
  }

  async function load(folder: { id: string; name: string }) {
    setLoading(`מחפש תמונות ב־${folder.name}…`)
    const items = await listImages(folder, subfolders, (n) => setLoading(`מחפש תמונות ב־${folder.name}: ${n}`))
    if (!items.length) {
      setLoading('')
      setError(`לא נמצאו תמונות ב"${folder.name}"${subfolders ? '' : ' (תתי־תיקיות לא נסרקו)'}.`)
      return
    }
    const files = await downloadImages(items, (d, t) => setLoading(`מוריד מ־Drive ${d}/${t}`))
    saveDriveFolder({ id: folder.id, name: folder.name, lastReadAt: Date.now(), lastCount: files.length })
    setSaved(savedDriveFolders())
    await onFiles(files)
  }

  if (!clientId) {
    return (
      <div className="folders">
        <strong>Google Drive</strong>
        <p className="hint">
          כדי לטעון תיקיות מ־Google Drive צריך להדביק כאן פעם אחת OAuth Client ID של גוגל (מסוג Web application). הוא
          נשמר בדפדפן הזה בלבד.
        </p>
        <div className="row">
          <input
            className="ltr grow"
            placeholder="xxxxxxxx.apps.googleusercontent.com"
            value={clientInput}
            onChange={(e) => setClientInput(e.target.value)}
          />
          <button
            disabled={!/\.apps\.googleusercontent\.com$/.test(clientInput.trim())}
            onClick={() => {
              setClientId(clientInput)
              setClient(getClientId())
            }}
          >
            שמירה
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="folders">
      <strong>Google Drive</strong>
      <div className="row">
        {!signedIn ? (
          <button disabled={busy} onClick={() => run(() => browse([ROOTS.root]))}>
            בחירת תיקייה מ־Google Drive
          </button>
        ) : (
          folders === null && (
            <button disabled={busy} onClick={() => run(() => browse([ROOTS.root]))}>
              עיון ב־Google Drive
            </button>
          )
        )}
        <input
          className="grow"
          dir="auto"
          placeholder="או הדביקו קישור לתיקייה ב־Drive"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button
          className="secondary"
          disabled={busy || !parseFolderLink(link)}
          onClick={() =>
            run(async () => {
              const f = await getFolder(parseFolderLink(link)!)
              if (f.mimeType !== 'application/vnd.google-apps.folder') throw new Error('הקישור אינו לתיקייה.')
              setLink('')
              await load(f)
            })
          }
        >
          טען קישור
        </button>
        <label>
          <input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} /> כולל
          תתי־תיקיות
        </label>
      </div>

      {folders !== null && (
        <div className="drive-browser">
          <div className="row">
            {(['root', 'shared'] as const).map((k) => (
              <button
                key={k}
                className={`mini ${trail[0].id === k && !search ? '' : 'secondary'}`}
                disabled={busy}
                onClick={() => {
                  setSearch('')
                  run(() => browse([ROOTS[k]]))
                }}
              >
                {ROOTS[k].name}
              </button>
            ))}
            <input
              placeholder="חיפוש תיקייה לפי שם"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && search.trim() && run(() => browse([{ id: 'search', name: `חיפוש: ${search}` }], search.trim()))}
            />
            <button className="mini secondary" onClick={() => setFolders(null)}>
              סגירה
            </button>
          </div>
          <div className="crumbs">
            {trail.map((c, i) => (
              <span key={c.id + i}>
                {i > 0 && ' / '}
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault()
                    if (i < trail.length - 1 && c.id !== 'search') run(() => browse(trail.slice(0, i + 1)))
                  }}
                >
                  {c.name}
                </a>
              </span>
            ))}
            {!['root', 'shared', 'search'].includes(current.id) && (
              <button className="mini" disabled={busy} onClick={() => run(() => load(current))}>
                טען את "{current.name}"
              </button>
            )}
          </div>
          <ul className="drive-list">
            {folders.length === 0 && <li className="hint">אין כאן תיקיות.</li>}
            {folders.map((f) => (
              <li key={f.id}>
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault()
                    const base = current.id === 'search' ? [] : trail
                    run(() => browse([...base, { id: f.id, name: f.name }]))
                  }}
                >
                  {f.name}
                </a>
                <button className="mini secondary" disabled={busy} onClick={() => run(() => load(f))}>
                  טען
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p className="folder-error">{error}</p>}

      {saved.length > 0 && (
        <ul className="folder-list">
          {saved.map((f) => (
            <li key={f.id}>
              <span className="folder-name">Drive: {f.name}</span>
              <span className="hint">
                {f.lastReadAt ? `נטען ${dateFmt.format(f.lastReadAt)}, ${f.lastCount ?? 0} תמונות` : ''}
              </span>
              <button className="mini" disabled={busy} onClick={() => run(() => load(f))}>
                טען
              </button>
              <button
                className="mini secondary"
                onClick={() => {
                  removeDriveFolder(f.id)
                  setSaved(savedDriveFolders())
                }}
              >
                הסר מהרשימה
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        התמונות יורדות ישירות מ־Drive לדפדפן שלך. <a href="#" onClick={(e) => { e.preventDefault(); setClientId(''); setClient('') }}>החלפת Client ID</a>
      </p>
    </div>
  )
}
