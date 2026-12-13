import { useEffect, useState } from 'react'
import {
  ensurePermission,
  listFolders,
  pickFolder,
  readFolder,
  removeFolder,
  supportsFolderAccess,
  type FolderFile,
  type SavedFolder,
} from './lib/folders'

const dateFmt = new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short' })

/**
 * Saved photo folders, local or on the network. A folder is picked once and
 * can be read again later with one click, which picks up photos added since.
 */
export function PhotoFolders({
  onFiles,
  setLoading,
}: {
  onFiles: (files: FolderFile[]) => Promise<void>
  setLoading: (s: string) => void
}) {
  const [folders, setFolders] = useState<SavedFolder[]>([])
  const [subfolders, setSubfolders] = useState(true)
  const [error, setError] = useState('')
  const supported = supportsFolderAccess()

  const refresh = () => listFolders().then(setFolders, () => setFolders([]))
  useEffect(() => {
    if (supported) refresh()
  }, [supported])

  async function load(folder: SavedFolder) {
    setError('')
    try {
      if (!(await ensurePermission(folder))) {
        setError(`אין הרשאה לקרוא את "${folder.name}".`)
        return
      }
      setLoading(`סורק את ${folder.name}…`)
      const files = await readFolder(folder, {
        subfolders,
        onProgress: (found, scanned) => setLoading(`סורק את ${folder.name}: ${found} תמונות מתוך ${scanned} קבצים`),
      })
      if (!files.length) {
        setLoading('')
        setError(`לא נמצאו תמונות ב"${folder.name}"${subfolders ? '' : ' (תתי־תיקיות לא נסרקו)'}.`)
      } else await onFiles(files)
    } catch (e) {
      setLoading('')
      // A network folder that is offline, or was moved, lands here.
      setError(`לא הצלחתי לקרוא את "${folder.name}". ייתכן שהתיקייה לא זמינה כרגע (שרת כבוי, אין חיבור לרשת) או שהועברה. ${(e as Error).message}`)
    }
    refresh()
  }

  async function add() {
    setError('')
    try {
      const folder = await pickFolder()
      if (folder) await load(folder)
    } catch (e) {
      setError(`פתיחת התיקייה נכשלה: ${(e as Error).message}`)
    }
  }

  if (!supported) {
    return (
      <p className="hint">
        תיקיות שמורות ותיקיות רשת זמינות ב־Chrome וב־Edge במחשב. בדפדפן הזה אפשר לבחור תיקיית רשת ממופה (למשל Z:) דרך
        "בחירת תיקייה", אבל צריך לבחור אותה מחדש בכל פעם.
      </p>
    )
  }

  return (
    <div className="folders">
      <div className="row">
        <button onClick={add}>תיקייה מקומית או ברשת</button>
        <label>
          <input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} /> כולל
          תתי־תיקיות
        </label>
      </div>
      <p className="hint">
        לתיקיית רשת: בחלון שנפתח בחרו כונן ממופה (למשל Z:), או הקלידו בשורת הכתובת שלו נתיב כמו{' '}
        <code className="ltr">{'\\\\NAS\\Photos'}</code> ולחצו Enter. התיקייה נשמרת כאן, ואפשר לטעון אותה שוב בלחיצה ולקבל גם תמונות שנוספו מאז.
      </p>
      {error && <p className="folder-error">{error}</p>}
      {folders.length > 0 && (
        <ul className="folder-list">
          {folders.map((f) => (
            <li key={f.id}>
              <span className="folder-name">{f.name}</span>
              <span className="hint">
                {f.lastReadAt ? `נטען ${dateFmt.format(f.lastReadAt)}, ${f.lastCount ?? 0} תמונות` : 'לא נטען עדיין'}
              </span>
              <button className="mini" onClick={() => load(f)}>
                טען
              </button>
              <button
                className="mini secondary"
                onClick={async () => {
                  await removeFolder(f.id)
                  refresh()
                }}
              >
                הסר מהרשימה
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
