// Stash state model + store.
//
// Replaces the legacy `const App = {}` global (app.js) with a React context.
// Holds the file-browser state and the load/navigate/select/view actions,
// backed by the ported data layer (api.ts, keys.ts) and the auth bridge.
//
// localStorage keys 'cloistr-starred' / 'cloistr-recent' are preserved verbatim
// for continuity with existing users' data.

import { plainError } from '@cloistr/stash-core/plainError'
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { API } from '@cloistr/stash-core/api'
import { AccountChangedError, Keys, RestoreTimeoutError } from '@cloistr/stash-core/keys'
import { Crypto } from '@cloistr/stash-core/crypto'
import { Events } from '@cloistr/stash-core/events'
import { authPort } from '@cloistr/stash-core/authBridge'
import { EventUnavailableError } from '@cloistr/stash-core/editEvent'
import {
  delay,
  createFolder as opCreateFolder,
  deleteFolders,
  filesUnder,
  FolderContentsUnknownError,
  FolderNotListedError,
  fileIdOf,
  moveFile as opMoveFile,
  BlobDeleteError,
  permanentDeleteFile as opPermanentDeleteFile,
  permanentDeleteFiles as opPermanentDeleteFiles,
  renameFile as opRenameFile,
  renameFolder as opRenameFolder,
  restoreFile as opRestoreFile,
  setFileTags as opSetFileTags,
  RELAY_THROTTLE_MS,
  softDeleteFile,
} from '@cloistr/stash-core/operations'
import { useNostrAuth } from '@cloistr/auth'
import { useToast } from '@cloistr/ui/components'
import { busyWhileRunning } from '../pwaUpdate'
import { fetchDrive, filesIn, foldersIn, searchDrive, strandedFiles, strandedFolders } from './driveSource'
import { readDropped, uploadDropped } from './folderUpload'
import { pathFor, parsePath } from './sectionUrl'
import { findLinked, linkedSha } from './fileLink'
import { readFileBytes } from '@cloistr/stash-core/fileKey'
import { uploadFiles as libUploadFiles, copyFile as libCopyFile, type UploadItem } from '@cloistr/stash-core/upload'
import { BlobUseUnknownError, hashesInUse, MayBeUsedError, signerAnswers } from '@cloistr/stash-core/blobUse'
import type { AnywayOffer } from '../components/RemoveAnywayDialog'
import type { MoveOutOffer } from '../components/MoveOutDialog'
import type { ManagedFolder } from '../components/FolderAccessModal'
import type { DriveSnapshot } from '@cloistr/stash-core/drive'
import { FolderSharedError } from '@cloistr/stash-core/driveWrite'
import { FolderClosedError } from '@cloistr/stash-core/sealed'
import { enteringBy, leavingBy, peopleIn } from '@cloistr/stash-core/folderAccess'
import { Search } from '@cloistr/stash-core/search'
import { Sharing, type DecryptedIncomingShare, type IncomingShare } from '@cloistr/stash-core/sharing'
import { withAccess, type RecentEntry } from './recent'
import { moveAll } from './moveAll'
import { namesText } from '../components/peopleText'
import { findNewShareNotifications, loadNotifications, saveNotifications, type ShareSummary } from './notificationStore'
import { logActivity } from '@cloistr/stash-core/activity'
import type { FolderPathItem, StashFile, StashFolder, StashNotification, StashView, SortField, SortDir, SortPrefs } from './types'


const STARRED_KEY = 'cloistr-starred'
const RECENT_KEY = 'cloistr-recent'
/** The records went, but a blob would not: the file is gone, its stored copy is not. */
const blobLeft = (many: boolean) =>
  many ? 'The files are off your list, but some of their stored data could not be removed.' : 'The file is off your list, but its stored data could not be removed.'
/** Poll for new received shares every 30 s (mirrors legacy startNotificationPolling). */
const NOTIFICATION_POLL_MS = 30_000
/** First check is deferred 5 s after auth, so the initial file load completes first. */
const NOTIFICATION_INITIAL_DELAY_MS = 5_000

const countFiles = (n: number) => (n === 1 ? '1 file' : `${n} files`)
const noLonger = (n: number) => (n > 0 ? ` ${countFiles(n)} ${n === 1 ? 'was' : 'were'} no longer there.` : '')
/** Go on, losing at most these unreadable files (their record ids). */
export type Resume = (agreed: readonly string[]) => Promise<void>

/** What else goes with a file, as far as it can be told. */
async function alsoLost(file: StashFile): Promise<string | undefined> {
  const [versions, shares] = await Promise.all([
    Sharing.earlierVersions(file).then((v) => v.length > 0, () => false),
    Sharing.listOutgoingSharesForFile(file.id ?? '').then((l) => l.length > 0, () => false),
  ])
  const said = [...(versions ? ['its earlier versions go too'] : []), ...(shares ? ['people it is shared with lose it'] : [])].join(', and ')
  return said ? `${said[0].toUpperCase()}${said.slice(1)}.` : undefined
}

export interface StashContextValue {
  /** Refused because some files cannot be read: what the person may do anyway (spec R48). */
  anywayOffer: AnywayOffer | null
  setAnywayOffer: (offer: AnywayOffer | null) => void
  /**
   * Offer to remove unencrypted data anyway. False when `err` is another
   * failure, or the signer does not answer: then a retry may be all it needs.
   */
  offerRemoveAnyway: (err: unknown, run: Resume, also?: string) => Promise<boolean>

  /** The drive as last listed: who its folders are shared with, and stops not finished. */
  drive: DriveSnapshot | null
  /** A move out of a shared folder, waiting for what to do about its people. */
  moveOutOffer: MoveOutOffer | null
  setMoveOutOffer: (offer: MoveOutOffer | null) => void
  /** The folder whose access is on screen. */
  managedFolder: ManagedFolder | null
  manageFolderAccess: (folder: ManagedFolder | null) => void

  // Data
  files: StashFile[]
  folders: StashFolder[]
  folderTreeData: StashFolder[]
  /** Files shown for the active special view (starred/recent/trash). */
  specialFiles: StashFile[]
  // Navigation
  currentFolderId: string
  folderPath: FolderPathItem[]
  view: StashView
  searchQuery: string
  // Selection
  selectedFiles: ReadonlySet<string>
  selectedFolders: ReadonlySet<string>
  /** Names of the selected files and folders, for the delete confirmation. */
  selectedNames: string[]
  selectionMode: boolean
  starredFiles: ReadonlySet<string>
  // Status
  loading: boolean
  error: string | null
  // Actions
  loadFiles: () => Promise<void>
  loadFolderTree: () => Promise<void>
  navigateToFolder: (folderId: string, folderName: string) => Promise<void>
  navigateToRoot: () => Promise<void>
  navigateToFolderAbsolute: (folderId: string) => Promise<void>
  setView: (view: StashView) => Promise<void>
  setSearchQuery: (q: string) => void
  toggleStar: (sha256: string) => void
  recordFileAccess: (sha256: string) => void
  toggleFileSelection: (sha256: string) => void
  toggleFolderSelection: (folderId: string) => void
  /** Add to what is selected (Shift and a click: all in between). */
  addToSelection: (sha256s: string[], folderIds: string[]) => void
  selectAll: () => void
  clearSelection: () => void
  setSelectionMode: (on: boolean) => void
  deleteFile: (file: StashFile) => Promise<void>
  deleteFolder: (folderId: string) => Promise<void>
  deleteSelected: () => Promise<void>
  /** Move every selected file to targetFolderId ('' = root). Folders in the selection are not moved. */
  moveSelected: (targetFolderId: string) => Promise<void>
  /** Restore a file from trash (re-publish without deletedAt). */
  restoreFile: (file: StashFile) => Promise<void>
  /** In Trash: take back every selected file. */
  restoreSelected: () => Promise<void>
  /** What was just put in Trash, while it can be undone. */
  trashed: StashFile[] | null
  dismissTrashed: () => void
  undoTrash: () => Promise<void>
  /** Permanently delete a file via NIP-09 kind:5 event. */
  permanentDeleteFile: (file: StashFile) => Promise<void>
  /** What My Files lists because its folder no longer exists (spec R52). */
  strandedCount: { files: number; folders: number }
  /** Folders of folderTreeData to show at the top: their parent no longer exists. */
  strandedFolderIds: ReadonlySet<string>
  /** Permanently delete every file in the trash via a single batch kind:5 event. */
  emptyTrash: () => Promise<void>
  renameFile: (file: StashFile, newName: string) => Promise<void>
  renameFolder: (folder: StashFolder, newName: string) => Promise<void>
  moveFile: (file: StashFile, targetFolderId: string) => Promise<void>  /**
   * Copy a file to a folder. Downloads the encrypted blob, decrypts it with
   * the source key, re-encrypts under a new fileId in the target folder, and
   * uploads. The original is not modified. targetFolderId null/'' = root.
   */
  copyFile: (file: StashFile, targetFolderId: string | null) => Promise<void>
  /** Set the user-defined tags on a file (replaces current set). */
  setFileTags: (file: StashFile, tags: string[]) => Promise<void>
  uploadItems: UploadItem[]
  uploadFiles: (files: File[]) => Promise<void>
  /** Clear the Uploads panel. */
  dismissUploads: () => void
  /** Cancel an upload that has not started sending (spec R17). */
  cancelUpload: (id: string) => void
  searchResults: StashFile[] | null
  /** Plain-words reason the last search failed (null when it ran). */
  searchError: string | null
  runSearch: (query: string) => Promise<void>
  /** Index any of the drive's files this browser has not indexed yet. */
  syncSearchIndex: () => Promise<void>
  clearSearch: () => void
  /** Load the view on screen again (the Retry on a failed load, spec R12). */
  reloadCurrentView: () => Promise<void>
  /** Show the section or folder a page address names (spec R45). */
  openAddress: (pathname: string) => Promise<void>
  /** Look up the file the page address names (#file=), into `linked`; does nothing without one. */
  openLinkedFile: () => Promise<void>
  /** The looked-up file to open now; null inside when it is not in this drive. */
  linked: { file: StashFile | null } | null
  linkedDone: () => void
  sharedItems: DecryptedIncomingShare[]
  acceptShare: (share: DecryptedIncomingShare) => Promise<boolean>
  /** Create a new encrypted folder in the current directory. */
  createFolder: (name: string) => Promise<void>
  /**
   * Upload an entire directory tree dropped by the user.
   * Recursively creates encrypted sub-folders and uploads files into them.
   * Uses the FileSystem Access API (webkitGetAsEntry) entries.
   */
  uploadDirectory: (entries: FileSystemEntry[], parentFolderId?: string) => Promise<void>
  /** Active tag filter string; '' = show all. */
  activeTagFilter: string
  setTagFilter: (tag: string) => void
  /** All distinct tags across the visible file set. */
  allTags: string[]
  /** Current sort preferences. */
  sortPrefs: SortPrefs
  setSortPrefs: (prefs: SortPrefs) => void
  // Notifications (ported from app.js notifications subsystem)
  notifications: StashNotification[]
  unreadNotificationCount: number
  markNotificationRead: (id: string) => void
  markAllNotificationsRead: () => void
  /** Accept the share behind a notification; resolves true once its key is stored. */
  acceptNotification: (id: string) => Promise<boolean>
  declineNotification: (id: string) => void
  /**
   * Storage quota from the server. null while loading or when the server
   * returns no quota. Fields mirror the legacy quota API response.
   */
  /**
   * Own folders whose key on this device cannot be verified (no relay copy,
   * not the derived key). New files are not added to them; see
   * Keys.resolveOwnFolderKeyStatus.
   */
  unverifiedFolders: ReadonlySet<string>
  quota: {
    enabled: boolean
    usedHuman: string
    limitHuman: string
    percent: number
    unlimited: boolean
  } | null
}

export const StashContext = createContext<StashContextValue | null>(null)

/** An edit that could not load the current record changed nothing; say so, so the user knows a retry is safe. */
function editFailure(err: unknown, fallback: string): string {
  const plain = [EventUnavailableError, FolderContentsUnknownError, FolderNotListedError, MayBeUsedError, BlobUseUnknownError, FolderClosedError]
  return plain.some((c) => err instanceof c) ? (err as Error).message : fallback
}

/**
 * Check own folder keys against their relay copies on every load: restores
 * missing ones and repairs any a share overwrote (see Keys.restoreOwnFolderKeys).
 */
async function restoreFolderKeys(folders: StashFolder[]): Promise<void> {
  if (!authPort.isConnected || !authPort.pubkey || folders.length === 0) return
  try {
    await Keys.restoreOwnFolderKeys(folders)
  } catch (err) {
    // A hung signer: flags stay as they were (unverified folders still refuse
    // uploads), and the listing still shows. Any other failure propagates.
    if (!(err instanceof RestoreTimeoutError)) throw err
    console.warn('restoreFolderKeys:', err.message)
  }
}

const snapshotUnverified = (): ReadonlySet<string> => new Set(Keys.unverifiedFolders)

// Keep root-key/config events and deleted/trashed files out of the my-files view
// (ported verbatim from app.js loadFiles).
function isVisibleFile(f: StashFile): boolean {
  if (f.deleted_at || f.deletedAt) return false
  if (!f.sha256 || f.sha256.length < 16) return false
  const id = (f.id || (f.file_id as string) || (f.fileId as string) || (f.d as string) || '') as string
  if (id === 'root-key') return false
  return true
}

function loadStarred(): Set<string> {
  try {
    const stored = localStorage.getItem(STARRED_KEY)
    if (stored) return new Set(JSON.parse(stored) as string[])
  } catch (err) {
    console.warn('Failed to load starred state:', err)
  }
  return new Set()
}

function loadRecent(): RecentEntry[] {
  try {
    const stored = localStorage.getItem(RECENT_KEY)
    if (stored) return JSON.parse(stored) as RecentEntry[]
  } catch (err) {
    console.warn('Failed to load recent state:', err)
  }
  return []
}

export function StashProvider({ children }: { children: ReactNode }) {
  const [files, setFiles] = useState<StashFile[]>([])
  const [folders, setFolders] = useState<StashFolder[]>([])
  const [folderTreeData, setFolderTreeData] = useState<StashFolder[]>([])
  const [drive, setDrive] = useState<DriveSnapshot | null>(null)
  const [moveOutOffer, setMoveOutOffer] = useState<MoveOutOffer | null>(null)
  const [managedFolder, manageFolderAccess] = useState<ManagedFolder | null>(null)
  const [unverifiedFolders, setUnverifiedFolders] = useState<ReadonlySet<string>>(() => new Set())
  const [specialFiles, setSpecialFiles] = useState<StashFile[]>([])
  const [currentFolderId, setCurrentFolderId] = useState('')
  const [folderPath, setFolderPath] = useState<FolderPathItem[]>([])
  const [view, setViewState] = useState<StashView>('my-files')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedFiles, setSelectedFiles] = useState<ReadonlySet<string>>(new Set())
  const [selectedFolders, setSelectedFolders] = useState<ReadonlySet<string>>(new Set())
  const [selectionMode, setSelectionMode] = useState(false)
  const [starredFiles, setStarredFiles] = useState<ReadonlySet<string>>(() => loadStarred())
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([])
  const dismissUploads = useCallback(() => setUploadItems([]), [])
  // Upload ids the user cancelled; the upload loop checks it before each file
  // starts and before its bytes are sent (spec R17).
  const cancelledUploadsRef = useRef(new Set<string>())
  const cancelUpload = useCallback((id: string) => {
    cancelledUploadsRef.current.add(id)
    // A file still waiting shows Cancelled at once; the queue skips it when it
    // gets there (review on !279: a waiting file showed nothing until then).
    setUploadItems((items) => items.map((it) => (it.id === id && it.status === 'pending' ? { ...it, status: 'cancelled' } : it)))
  }, [])
  const [searchResults, setSearchResults] = useState<StashFile[] | null>(null)
  // A failed action (rename, move, delete…) is told in a toast; the file list
  // stays on screen. Only a failed LOAD replaces the list with an error.
  const toast = useToast()
  const toastRef = useRef(toast)
  toastRef.current = toast
  const failAction = useCallback((message: string) => {
    toastRef.current.error(message)
  }, [])
  const [searchError, setSearchError] = useState<string | null>(null)
  // Moving to another section or folder drops the search: results from one
  // place must not stand in for another (Trash said "No files match your
  // search" for a search typed in My Files; card #612).
  const dropSearch = useCallback(() => {
    searchRunRef.current++
    setSearchQuery('')
    setSearchResults(null)
    setSearchError(null)
    // A selection made among results that are no longer on screen must not
    // survive: Delete would remove files the user cannot see (card #612).
    setSelectedFiles(new Set())
    setSelectedFolders(new Set())
  }, [])
  // Page addresses (spec R45). Push only when the address differs: Back,
  // Forward and opening an address already show the target address, so they
  // push nothing, and a click made while one of them loads still records its
  // own address (review on !276).
  const recordAddress = useCallback((view: StashView, folderId: string | null) => {
    const path = pathFor(view, folderId)
    if (window.location.pathname !== path) window.history.pushState(null, '', path)
  }, [])
  const searchRunRef = useRef(0) // only the newest search may fill the screen
  const [sharedItems, setSharedItems] = useState<DecryptedIncomingShare[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notifications, setNotifications] = useState<StashNotification[]>([])
  // The account whose notifications are loaded; saves go under it only.
  const notificationOwnerRef = useRef<string | null>(null)
  const [quota, setQuota] = useState<StashContextValue['quota']>(null)
  const [activeTagFilter, setTagFilterState] = useState<string>('')
  const [sortPrefs, setSortPrefsState] = useState<SortPrefs>(() => {
    try {
      const raw = localStorage.getItem('stash:sortPrefs')
      if (raw) return JSON.parse(raw) as SortPrefs
    } catch { /* ignore */ }
    return { field: 'name', dir: 'asc' }
  })

  /**
   * Retry ticker for the quota fetch.
   *
   * The quota effect bails when auth is not ready yet, and authPort is a module
   * singleton rather than React state, so nothing re-renders this provider when
   * the connection later comes up. With an empty dependency array the effect
   * therefore ran exactly once, lost the race on a cold load, and the storage
   * bar simply never appeared — silently, because the guard returns rather than
   * throwing.
   *
   * Bumping this on an interval while unresolved gives the effect a reason to
   * run again. It stops as soon as quota is set, so a settled app is not
   * polling the API forever.
   */
  const [quotaAttempt, setQuotaAttempt] = useState(0)

  const folderIdRef = useRef('')
  // The view on screen now; an action that finishes later reloads this one.
  const viewRef = useRef<StashView>('my-files')
  const treeRef = useRef<StashFolder[]>([])
  const treeOwnerRef = useRef<string | null>(null) // account treeRef was loaded for
  const recentRef = useRef<RecentEntry[]>(loadRecent())
  const starredRef = useRef<ReadonlySet<string>>(starredFiles)
  starredRef.current = starredFiles

  const [strandedFolderIds, setStrandedFolderIds] = useState<ReadonlySet<string>>(new Set())
  const [strandedCount, setStrandedCount] = useState({ files: 0, folders: 0 })
  const loadFilesFor = useCallback(async (folderId: string) => {
    const pubkey = authPort.pubkey
    if (!authPort.isConnected || !pubkey) return

    setLoading(true)
    setError(null)
    try {
      const drive = await fetchDrive(pubkey)
      const loadedFolders = foldersIn(drive, folderId)
      const visibleFiles = filesIn(drive, folderId).filter(isVisibleFile)

      await restoreFolderKeys(loadedFolders)
      setUnverifiedFolders(snapshotUnverified())
      // Switched account while this loaded: the new account's load fills the screen.
      if (authPort.pubkey !== pubkey) return

      setDrive(drive)
      setFolders(loadedFolders)
      setFiles(visibleFiles)
      setStrandedCount({ files: strandedFiles(drive).filter(isVisibleFile).length, folders: strandedFolders(drive).length })
    } catch (err) {
      console.error('loadFiles: Failed -', err)
      if (authPort.pubkey !== pubkey) return
      setError('Could not load your files: the relay did not answer. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadFiles = useCallback(() => loadFilesFor(folderIdRef.current), [loadFilesFor])

  // Load the file set backing a special view (starred / recent / trash) from the
  // full file list. Ported from app.js loadStarredFiles/loadRecentFiles/loadTrashFiles.
  const loadSpecialView = useCallback(async (which: StashView) => {
    const pubkey = authPort.pubkey
    if (!authPort.isConnected || !pubkey) return
    setLoading(true)
    setError(null)
    try {
      const allFiles = (await fetchDrive(pubkey)).files.filter((f) => f.id !== 'root-key')

      let result: StashFile[] = []
      if (which === 'trash') {
        result = allFiles
          .filter((f) => f.deleted_at || f.deletedAt)
          .sort((a, b) => Number(b.deleted_at || b.deletedAt || 0) - Number(a.deleted_at || a.deletedAt || 0))
      } else if (which === 'starred') {
        const starred = starredRef.current
        result = allFiles.filter((f) => starred.has(f.sha256) && !f.deleted_at && !f.deletedAt)
      } else if (which === 'recent') {
        const recent = recentRef.current
        const order = new Map(recent.map((r) => [r.sha256, r.accessedAt]))
        result = allFiles
          .filter((f) => order.has(f.sha256) && !f.deleted_at && !f.deletedAt)
          .sort((a, b) => (order.get(b.sha256) || 0) - (order.get(a.sha256) || 0))
          .slice(0, 50)
      }
      if (authPort.pubkey !== pubkey) return // switched account while this loaded
      if (viewRef.current !== which) return // the user left this view while it loaded
      setSpecialFiles(result)
    } catch (err) {
      console.error(`load ${which}: Failed -`, err)
      if (authPort.pubkey !== pubkey) return
      setError(`Could not load ${which}: the relay did not answer. Check your connection and try again.`)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadShared = useCallback(async () => {
    const pubkey = authPort.pubkey
    if (!authPort.isConnected) return
    setLoading(true)
    setError(null)
    try {
      const items = await Sharing.listIncomingShares()
      if (authPort.pubkey !== pubkey) return // switched account while this loaded
      setSharedItems(items)
    } catch (err) {
      console.error('loadShared failed', err)
      if (authPort.pubkey !== pubkey) return
      setError('Could not load files shared with you: the relay did not answer. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [])

  const setView = useCallback(
    async (next: StashView) => {
      dropSearch()
      viewRef.current = next
      setViewState(next)
      recordAddress(next, next === 'my-files' ? folderIdRef.current || null : null)
      if (next === 'my-files') {
        await loadFilesFor(folderIdRef.current)
      } else if (next === 'starred' || next === 'recent' || next === 'trash') {
        await loadSpecialView(next)
      } else if (next === 'shared') {
        await loadShared()
      }
    },
    [loadFilesFor, loadSpecialView, loadShared, dropSearch, recordAddress],
  )

  // True when the last folder-tree load failed: a folder address cannot be
  // checked, so it is not opened (review on !276).
  const treeFailedRef = useRef(false)
  const loadFolderTree = useCallback(async () => {
    const pubkey = authPort.pubkey
    if (!authPort.isConnected || !pubkey) return
    // Another account's tree must not stay in the sidebar while this one loads.
    if (treeOwnerRef.current !== pubkey) {
      treeOwnerRef.current = pubkey
      treeRef.current = []
      setFolderTreeData([])
    }
    try {
      const drive = await fetchDrive(pubkey)
      const tree = drive.folders
      if (authPort.pubkey !== pubkey) return // switched account while this loaded
      setDrive(drive)
      treeRef.current = tree
      treeFailedRef.current = false
      setFolderTreeData(tree)
      setStrandedFolderIds(new Set(strandedFolders(drive).map((f) => f.id)))
      await restoreFolderKeys(tree)
      setUnverifiedFolders(snapshotUnverified())
    } catch (err) {
      treeFailedRef.current = true
      console.error('loadFolderTree: Failed -', (err as Error).message)
    }
  }, [])

  const getPathToFolder = useCallback((folderId: string): FolderPathItem[] => {
    if (!folderId) return []
    const path: FolderPathItem[] = []
    const folderMap = new Map(treeRef.current.map((f) => [f.id, f]))
    let currentId: string | undefined = folderId
    while (currentId) {
      const folder = folderMap.get(currentId)
      if (!folder) break
      path.unshift({ id: folder.id, name: folder.name })
      currentId = folder.parent_id
    }
    return path
  }, [])

  const navigateToFolder = useCallback(
    async (folderId: string, folderName: string) => {
      dropSearch()
      viewRef.current = 'my-files'
      setViewState('my-files')
      if (folderId === '') {
        folderIdRef.current = ''
        setCurrentFolderId('')
        setFolderPath([])
      } else {
        setFolderPath((prev) => [...prev, { id: folderId, name: folderName }])
        folderIdRef.current = folderId
        setCurrentFolderId(folderId)
      }
      recordAddress('my-files', folderIdRef.current || null)
      await loadFilesFor(folderIdRef.current)
    },
    [loadFilesFor, dropSearch, recordAddress],
  )

  const navigateToRoot = useCallback(() => navigateToFolder('', 'My Files'), [navigateToFolder])

  const navigateToFolderAbsolute = useCallback(
    async (folderId: string) => {
      dropSearch()
      viewRef.current = 'my-files'
      setViewState('my-files')
      folderIdRef.current = folderId
      setCurrentFolderId(folderId)
      setFolderPath(folderId === '' ? [] : getPathToFolder(folderId))
      recordAddress('my-files', folderId || null)
      await loadFilesFor(folderId)
    },
    [getPathToFolder, loadFilesFor, dropSearch, recordAddress],
  )

  /**
   * Show the section or folder an address names, without pushing it again.
   * A folder address opens only a folder in THIS account's loaded tree: a
   * stale or foreign id (after sign-out, an account switch or a deletion)
   * opens My Files and replaces the address, so nobody lands in, or uploads
   * into, a folder that is not theirs (review on !276).
   */
  const openAddress = useCallback(
    async (pathname: string) => {
      const { view: v, folderId } = parsePath(pathname)
      if (v !== 'my-files') return setView(v)
      if (folderId) {
        if (treeFailedRef.current) {
          setError('Could not load your folders: the relay did not answer. Check your connection and try again.')
          return
        }
        if (!treeRef.current.some((f) => f.id === folderId)) {
          window.history.replaceState(null, '', '/files')
          return navigateToFolderAbsolute('')
        }
      }
      return navigateToFolderAbsolute(folderId ?? '')
    },
    [navigateToFolderAbsolute, setView],
  )

  // A file another app's link names (fileLink.ts). The address is used once:
  // a reload must not open it again.
  const [linked, setLinked] = useState<{ file: StashFile | null } | null>(null)
  const openLinkedFile = useCallback(async () => {
    const sha256 = linkedSha(window.location.hash)
    const account = authPort.pubkey
    if (!sha256 || !account) return
    window.history.replaceState(null, '', window.location.pathname)
    try {
      const file = findLinked(await fetchDrive(account), sha256) ?? null
      if (authPort.pubkey === account) setLinked({ file })
    } catch (err) {
      setError(`Could not open the file: ${plainError(err)}`)
    }
  }, [])
  const linkedDone = useCallback(() => setLinked(null), [])

  const toggleStar = useCallback((sha256: string) => {
    setStarredFiles((prev) => {
      const next = new Set(prev)
      if (next.has(sha256)) next.delete(sha256)
      else next.add(sha256)
      try {
        localStorage.setItem(STARRED_KEY, JSON.stringify([...next]))
      } catch (err) {
        console.warn('Failed to save starred state:', err)
      }
      return next
    })
  }, [])

  const recordFilesAccess = useCallback((sha256s: string[]) => {
    recentRef.current = withAccess(recentRef.current, sha256s, Math.floor(Date.now() / 1000))
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recentRef.current))
    } catch (err) {
      console.warn('Failed to save recent state:', err)
    }
  }, [])

  const recordFileAccess = useCallback((sha256: string) => recordFilesAccess([sha256]), [recordFilesAccess])

  const toggleFileSelection = useCallback((sha256: string) => {
    setSelectedFiles((prev) => {
      const next = new Set(prev)
      if (next.has(sha256)) next.delete(sha256)
      else next.add(sha256)
      return next
    })
  }, [])

  const toggleFolderSelection = useCallback((folderId: string) => {
    setSelectedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }, [])

  const addToSelection = useCallback((sha256s: string[], folderIds: string[]) => {
    setSelectedFiles((prev) => new Set([...prev, ...sha256s]))
    setSelectedFolders((prev) => new Set([...prev, ...folderIds]))
  }, [])

  const folderName = (id: string) => (id ? (treeRef.current.find((f) => f.id === id)?.name ?? 'folder') : 'My Files')

  const clearSelection = useCallback(() => {
    setSelectedFiles(new Set())
    setSelectedFolders(new Set())
  }, [])

  const selectedNames = useMemo(() => {
    const byHash = new Map<string, string>()
    for (const f of [...files, ...specialFiles, ...(searchResults ?? [])]) byHash.set(f.sha256, f.name || f.sha256.slice(0, 16) + '...')
    const folderNames = new Map(folders.map((f) => [f.id, f.name]))
    return [
      ...[...selectedFolders].map((id) => folderNames.get(id) ?? 'a folder'),
      ...[...selectedFiles].map((sha) => byHash.get(sha) ?? 'a file'),
    ]
  }, [files, specialFiles, searchResults, folders, selectedFiles, selectedFolders])

  const selectAll = useCallback(() => {
    if (view === 'my-files') {
      setSelectedFiles(new Set(files.map((f) => f.sha256)))
      setSelectedFolders(new Set(folders.map((f) => f.id)))
    } else {
      setSelectedFiles(new Set(specialFiles.map((f) => f.sha256)))
      setSelectedFolders(new Set())
    }
  }, [view, files, folders, specialFiles])

  const reloadCurrentView = useCallback(async () => {
    // A folder address that could not open because the folder list failed to
    // load: ask for the list again, then open that folder, not the root.
    if (treeFailedRef.current) {
      await loadFolderTree()
      const { folderId } = parsePath(window.location.pathname)
      if (folderId && folderId !== folderIdRef.current) return openAddress(window.location.pathname)
    }
    const current = viewRef.current
    if (current === 'my-files') await loadFilesFor(folderIdRef.current)
    else if (current === 'starred' || current === 'recent' || current === 'trash') await loadSpecialView(current)
  }, [loadFilesFor, loadSpecialView, loadFolderTree, openAddress])

  const [trashed, setTrashed] = useState<StashFile[] | null>(null)
  const dismissTrashed = useCallback(() => setTrashed(null), [])

  const deleteFile = useCallback(
    async (file: StashFile) => {
      const account = authPort.pubkey
      setLoading(true)
      setError(null)
      try {
        await softDeleteFile(file)
        if (authPort.pubkey !== account) return // its name is not for the next person
        logActivity('delete', { name: file.name ?? 'file' })
        setTrashed([file])
        await reloadCurrentView()
      } catch (err) {
        console.error('deleteFile failed', err)
        failAction(editFailure(err, 'Failed to delete file'))
      } finally {
        setLoading(false)
      }
    },
    [reloadCurrentView],
  )

  const [anywayOffer, setAnywayOffer] = useState<AnywayOffer | null>(null)
  // One run without a question at a time: if that is refused as well, ask.
  const wentOnRef = useRef(false)
  const goOn = async (run: Resume) => {
    if (wentOnRef.current) return false
    wentOnRef.current = true
    try {
      await run([])
    } finally {
      wentOnRef.current = false
    }
    return true
  }

  const offerRemoveAnyway = useCallback(async (err: unknown, run: Resume, also?: string) => {
    const account = authPort.pubkey
    if (!(err instanceof MayBeUsedError) || !(await signerAnswers())) return false
    // Read again now that the signer has proved it works: what it could not
    // open before may open now, and consent is for these files only.
    const ids = await hashesInUse().then((u) => u.unreadIds, () => null)
    if (!ids || authPort.pubkey !== account) return false
    if (ids.length === 0) return goOn(run)
    setAnywayOffer({
      title: 'Not removed',
      refusal: new MayBeUsedError(ids).message,
      action: 'Remove it anyway',
      also,
      warning: `${countFiles(ids.length)} cannot be read. If ${ids.length === 1 ? 'it uses' : 'one of them uses'} the same data, it loses its contents.`,
      run: () => run(ids),
    })
    return true
  }, [])

  /** The same for folders, whose unreadable files would be lost with them. */
  const offerDeleteAnyway = async (err: unknown, folderIds: string[], run: Resume) => {
    const account = authPort.pubkey
    if (!(err instanceof FolderContentsUnknownError) || !(await signerAnswers())) return false
    const drive = await fetchDrive(account ?? '')
    if (authPort.pubkey !== account) return false
    if (drive.unreadable.length === 0) return goOn(run)
    const ids = drive.unreadable.map((u) => u.d)
    const one = folderIds.length === 1
    setAnywayOffer({
      title: one ? 'Folder not deleted' : 'Folders not deleted',
      refusal: new FolderContentsUnknownError(drive.unreadable).message,
      action: one ? 'Delete the folder anyway' : 'Delete the folders anyway',
      toTrash: filesUnder(folderIds, drive).filter((f) => !f.deleted_at).map((f) => f.name),
      warning: `${countFiles(ids.length)} cannot be read and may be lost with the folder${one ? '' : 's'}.`,
      run: () => run(ids),
    })
    return true
  }

  /** A shared folder is not deleted: show where to stop sharing it (specs/folder-sharing, F21). */
  const refusedAsShared = (err: unknown) => {
    if (!(err instanceof FolderSharedError)) return false
    manageFolderAccess({ id: err.folderId, notice: err.message })
    return true
  }

  const deleteFolder = useCallback(
    async (folderId: string, agreed: readonly string[] = []) => {
      setLoading(true)
      setError(null)
      try {
        await deleteFolders([folderId], await fetchDrive(authPort.pubkey ?? ''), { agreed: Array.isArray(agreed) ? agreed : [] })
        await Promise.all([reloadCurrentView(), loadFolderTree()])
      } catch (err) {
        console.error('deleteFolder failed', err)
        if (refusedAsShared(err)) return
        if (await offerDeleteAnyway(err, [folderId], (ok) => deleteFolder(folderId, ok)).catch(() => false)) return
        failAction(editFailure(err, 'Could not finish deleting the folder. Any of its files already moved are in Trash.'))
        await reloadCurrentView()
      } finally {
        setLoading(false)
      }
    },
    [reloadCurrentView, loadFolderTree],
  )

  // Port of app.js bulkDelete: soft-delete each selected file (throttled to
  // respect relay rate limits), then one batched kind:5 event for folders.
  const deleteSelected = useCallback(async (agreed: readonly string[] = []) => {
    const shas = [...selectedFiles]
    const folderIds = [...selectedFolders]
    if (shas.length === 0 && folderIds.length === 0) return

    const account = authPort.pubkey
    const gone: StashFile[] = []
    setLoading(true)
    setError(null)
    try {
      // Folders first: when one is refused, nothing at all has been deleted.
      if (folderIds.length > 0) await deleteFolders(folderIds, await fetchDrive(authPort.pubkey ?? ''), { agreed: Array.isArray(agreed) ? agreed : [] })
      const pool = [...files, ...specialFiles]
      for (const sha of shas) {
        // Switched account: the rest is not the next person's to delete, nor these names theirs to read.
        if (authPort.pubkey !== account) return
        const file = pool.find((f) => f.sha256 === sha)
        if (file) {
          await softDeleteFile(file)
          gone.push(file)
          await delay(RELAY_THROTTLE_MS)
        }
      }
      if (authPort.pubkey !== account) return
      clearSelection()
      // A folder does not come back, so there is no Undo that would keep its word.
      if (folderIds.length === 0) setTrashed(gone.length > 0 ? gone : null)
      else toastRef.current.success('Deleted. The files are in Trash, those of the folders too.')
      await Promise.all([reloadCurrentView(), loadFolderTree()])
    } catch (err) {
      console.error('deleteSelected failed', err)
      if (refusedAsShared(err)) return
      if (await offerDeleteAnyway(err, folderIds, (ok) => deleteSelected(ok)).catch(() => false)) return
      if (authPort.pubkey !== account) return
      // With folders it may have stopped at those, whose files nobody has counted.
      const went = gone.length === 0 ? `None of the ${countFiles(shas.length)} is` : `${gone.length} of ${countFiles(shas.length)} ${gone.length === 1 ? 'is' : 'are'}`
      failAction(
        folderIds.length > 0
          ? editFailure(err, 'Could not finish deleting. Anything already moved is in Trash.')
          : `${editFailure(err, 'Could not finish deleting.')}${shas.length > 1 ? ` ${went} in Trash.` : ''}`,
      )
      if (gone.length > 0) {
        const done = new Set(gone.map((f) => f.sha256))
        setSelectedFiles((prev) => new Set([...prev].filter((sha) => !done.has(sha))))
        if (folderIds.length === 0) setTrashed(gone)
      }
      await reloadCurrentView()
    } finally {
      setLoading(false)
    }
  }, [selectedFiles, selectedFolders, files, specialFiles, clearSelection, reloadCurrentView, loadFolderTree])

  /**
   * Move files, throttled as deleteSelected is. Out of a shared folder it asks
   * first: the people of that folder can open them after the move as well,
   * unless they are re-encrypted (specs/folder-sharing, F4 and F5).
   */
  const moveFiles = useCallback(
    // `missing`: selected too, and taken away meanwhile on another device.
    async (list: StashFile[], targetFolderId: string, failed: string, onMoved?: () => void, missing = 0) => {
      const account = authPort.pubkey
      const move = async (drive: DriveSnapshot, reencrypt: boolean) => {
        setLoading(true)
        setError(null)
        try {
          const destination = targetFolderId ? (drive.folders.find((f) => f.id === targetFolderId)?.name ?? 'folder') : 'My Files'
          const { moved, error, open } = await moveAll(list, {
            move: async (file) => {
              if (file !== list[0]) await delay(RELAY_THROTTLE_MS)
              await opMoveFile(file, targetFolderId)
              logActivity('move', { name: file.name ?? 'file', destination })
            },
            arrived: async (file) => (await fetchDrive(account ?? '')).files.some((f) => f.id === file.id && (f.folder_id || '') === targetFolderId),
            leaves: (file) => leavingBy(drive, file, targetFolderId).length > 0,
            reencrypt: reencrypt ? async (file) => (await import('./folderStops')).reencryptFile(file.d as string) : null,
            goOn: () => authPort.pubkey === account,
          })
          if (authPort.pubkey !== account) return
          if (error === undefined) {
            onMoved?.()
            const what = list.length === 1 && missing === 0 ? `“${list[0].name ?? 'file'}”` : countFiles(moved)
            if (open.length === 0) toastRef.current.success(`Moved ${what} to “${destination}”.${noLonger(missing)}`)
          }
          if (moved > 0 && list.some((f) => enteringBy(drive, f, targetFolderId).length)) {
            const n = peopleIn(drive, targetFolderId)
            toastRef.current.info(`${n === 1 ? '1 person' : `${n} people`} can open files in this folder.`)
          }
          if (error !== undefined) console.error('moving failed', error)
          const stuck = error === undefined ? '' : `${editFailure(error, failed)}${list.length > 1 ? ` (${moved} of ${list.length} files were moved.)` : ''}`
          if (open.length) {
            const where = namesText([...new Set(open.flatMap((f) => leavingBy(drive, f, targetFolderId)).map((f) => f.name))])
            const one = open.length === 1
            failAction(
              `${stuck ? `${stuck} ` : 'Moved, but '}${countFiles(open.length)} could not be re-encrypted and can still be opened by the people of ${where}. ` +
                `“Manage access” of that folder lists ${one ? 'it' : 'them'}, to try again.`,
            )
          } else if (stuck) failAction(stuck)
        } catch (err) {
          console.error('moving failed', err)
          failAction(editFailure(err, failed))
        } finally {
          if (authPort.pubkey === account) await reloadCurrentView()
          setLoading(false)
        }
      }
      try {
        const drive = await fetchDrive(account ?? '')
        if (authPort.pubkey !== account) return
        const leaving = new Map(list.flatMap((f) => leavingBy(drive, f, targetFolderId)).map((f) => [f.id, f]))
        if (leaving.size === 0) return await move(drive, false)
        setMoveOutOffer({ names: list.map((f) => f.name ?? 'file'), leaving: [...leaving.values()], run: busyWhileRunning((reencrypt: boolean) => move(drive, reencrypt)) })
      } catch (err) {
        // Without the listing nobody can say who else could open them.
        console.error('moving failed', err)
        failAction(editFailure(err, failed))
      }
    },
    [reloadCurrentView, failAction],
  )

  // Move every selected file to targetFolderId. Folders in the selection are
  // not moved (no folder-move operation exists).
  const moveSelected = useCallback(
    async (targetFolderId: string) => {
      const pool = [...files, ...specialFiles]
      const list = [...selectedFiles].flatMap((sha) => pool.find((f) => f.sha256 === sha) ?? [])
      const missing = selectedFiles.size - list.length
      if (list.length > 0) return moveFiles(list, targetFolderId, 'Failed to move selection', clearSelection, missing)
      if (missing === 0) return
      clearSelection()
      failAction(`Nothing was moved.${noLonger(missing)}`)
      await reloadCurrentView()
    },
    [selectedFiles, files, specialFiles, clearSelection, moveFiles, reloadCurrentView, failAction],
  )

  const restoreFiles = useCallback(
    async (list: StashFile[]) => {
      if (list.length === 0) return
      setLoading(true)
      setError(null)
      let done = 0
      try {
        const folders = new Map((await fetchDrive(authPort.pubkey ?? '')).folders.map((f) => [f.id, f.name]))
        for (const file of list) {
          if (done > 0) await delay(RELAY_THROTTLE_MS)
          const inFolder = (file.folder_id as string | undefined) || ''
          await opRestoreFile(file, !!inFolder && !folders.has(inFolder))
          done++
        }
        clearSelection()
        const to = new Set(list.map((f) => folders.get((f.folder_id as string | undefined) || '') ?? 'My Files'))
        toastRef.current.success(`Restored ${list.length === 1 ? `“${list[0].name ?? 'file'}”` : countFiles(list.length)} to ${to.size === 1 ? `“${[...to][0]}”` : 'the folders they were in'}.`)
      } catch (err) {
        console.error('restoring failed', err)
        failAction(`${editFailure(err, 'Failed to restore')}${list.length > 1 ? ` (${done} of ${list.length} files were restored.)` : ''}`)
      } finally {
        await reloadCurrentView()
        setLoading(false)
      }
    },
    [reloadCurrentView, clearSelection],
  )
  const restoreFile = useCallback((file: StashFile) => restoreFiles([file]), [restoreFiles])
  const undoTrash = useCallback(async () => {
    setTrashed(null)
    if (trashed) await restoreFiles(trashed)
  }, [trashed, restoreFiles])
  const restoreSelected = useCallback(() => restoreFiles(specialFiles.filter((f) => selectedFiles.has(f.sha256))), [restoreFiles, specialFiles, selectedFiles])

  const permanentDeleteFile = useCallback(
    async (file: StashFile, agreed: readonly string[] = []) => {
      setLoading(true)
      setError(null)
      try {
        await opPermanentDeleteFile(file, { agreed: Array.isArray(agreed) ? agreed : [] })
        await reloadCurrentView()
      } catch (err) {
        console.error('permanentDeleteFile failed', err)
        if (await offerRemoveAnyway(err, (ok) => permanentDeleteFile(file, ok), await alsoLost(file))) return
        if (err instanceof BlobDeleteError) {
          failAction(blobLeft(false))
          await reloadCurrentView()
        } else failAction(editFailure(err, 'Failed to permanently delete file'))
      } finally {
        setLoading(false)
      }
    },
    [reloadCurrentView],
  )

  // Permanently delete every file in the trash with one batch kind:5 event.
  // Mirrors legacy emptyTrash() at app.js:3089.
  const emptyTrash = useCallback(async (agreed: readonly string[] = []) => {
    const trashFiles = specialFiles.filter((f) => f.deleted_at || f.deletedAt)
    if (trashFiles.length === 0) return
    setLoading(true)
    setError(null)
    try {
      await opPermanentDeleteFiles(trashFiles, { agreed: Array.isArray(agreed) ? agreed : [] })
      await reloadCurrentView()
    } catch (err) {
      console.error('emptyTrash failed', err)
      if (await offerRemoveAnyway(err, (ok) => emptyTrash(ok), `${trashFiles.length === 1 ? '1 file in Trash goes' : `${trashFiles.length} files in Trash go`} for good.`)) return
      if (err instanceof BlobDeleteError) {
        failAction(blobLeft(trashFiles.length > 1))
        await reloadCurrentView()
      } else failAction(editFailure(err, 'Failed to empty trash'))
    } finally {
      setLoading(false)
    }
  }, [specialFiles, reloadCurrentView])

  const renameFile = useCallback(
    async (file: StashFile, newName: string) => {
      setError(null)
      try {
        await opRenameFile(file, newName)
        logActivity('rename', { oldName: file.name ?? 'file', newName })
        await reloadCurrentView()
      } catch (err) {
        console.error('renameFile failed', err)
        failAction(editFailure(err, 'Failed to rename file'))
      }
    },
    [reloadCurrentView],
  )

  const renameFolder = useCallback(
    async (folder: StashFolder, newName: string) => {
      setError(null)
      try {
        await opRenameFolder(folder, newName)
        logActivity('folder_rename', { oldName: folder.name ?? 'folder', newName })
        await Promise.all([reloadCurrentView(), loadFolderTree()])
      } catch (err) {
        console.error('renameFolder failed', err)
        failAction(editFailure(err, 'Failed to rename folder'))
      }
    },
    [reloadCurrentView, loadFolderTree],
  )

  const moveFile = useCallback(
    (file: StashFile, targetFolderId: string) => moveFiles([file], targetFolderId, 'Failed to move file'),
    [moveFiles],
  )

  const copyFile = useCallback(
    async (file: StashFile, targetFolderId: string | null) => {
      setLoading(true)
      setError(null)
      try {
        await libCopyFile(file, targetFolderId)
        await reloadCurrentView()
      } catch (err) {
        console.error('copyFile failed', err)
        failAction('Failed to copy file')
      } finally {
        setLoading(false)
      }
    },
    [reloadCurrentView],
  )

  const setFileTags = useCallback(
    async (file: StashFile, tags: string[]) => {
      setError(null)
      try {
        await opSetFileTags(file, tags)
        await reloadCurrentView()
      } catch (err) {
        console.error('setFileTags failed', err)
        failAction(editFailure(err, 'Failed to update tags'))
      }
    },
    [reloadCurrentView],
  )

  const setTagFilter = useCallback((tag: string) => {
    setTagFilterState(tag)
  }, [])

  const setSortPrefs = useCallback((prefs: SortPrefs) => {
    setSortPrefsState(prefs)
    try {
      localStorage.setItem('stash:sortPrefs', JSON.stringify(prefs))
    } catch { /* ignore */ }
  }, [])
  /** Shows an upload's state in the panel, while the account that began it is signed in. */
  const upsertUpload = useCallback(
    (pubkey: string | null) => (it: UploadItem) => {
      // After an account switch the list is the next person's.
      if (authPort.pubkey !== pubkey) return
      setUploadItems((prev) => {
        const idx = prev.findIndex((p) => p.id === it.id)
        if (idx === -1) return [...prev, it]
        const next = prev.slice()
        next[idx] = it
        return next
      })
    },
    [],
  )
  const uploadFiles = useCallback(
    async (fileList: File[]) => {
      const list = Array.from(fileList)
      if (list.length === 0) return
      setUploadItems([])
      const pubkey = authPort.pubkey
      // The duplicate check reads the folder fresh: the list on screen can predate
      // a publish that landed late, and a retry of that "failed" upload would
      // then store the file twice.
      let existing = view === 'my-files' ? files : specialFiles
      if (pubkey) {
        try {
          existing = filesIn(await fetchDrive(pubkey), folderIdRef.current)
        } catch (err) {
          console.warn('uploadFiles: fresh listing failed, checking duplicates against the list on screen -', (err as Error).message)
        }
      }
      const results = await libUploadFiles(list, {
        folderId: folderIdRef.current || null,
        existing,
        onItem: upsertUpload(pubkey),
        isCancelled: (id) => cancelledUploadsRef.current.has(id),
      })
      if (authPort.pubkey !== pubkey) return
      recordFilesAccess(results.filter((r) => r.status === 'success' && r.sha256).map((r) => r.sha256!))
      for (const r of results) if (r.status === 'success') logActivity('upload', { name: r.name })
      await Promise.all([reloadCurrentView(), loadFolderTree()])
    },
    [view, files, specialFiles, reloadCurrentView, loadFolderTree, recordFilesAccess, upsertUpload],
  )

  const runSearch = useCallback(async (query: string) => {
    const run = ++searchRunRef.current
    setSearchQuery(query)
    // New results replace what was on screen, so the selection goes with it.
    setSelectedFiles(new Set())
    setSelectedFolders(new Set())
    if (!query.trim()) {
      setSearchResults(null)
      setSearchError(null)
      return
    }
    try {
      const pubkey = authPort.pubkey
      if (!pubkey) return
      // Content hits are best-effort: a broken index still leaves name search.
      const hits = await Search.search(query, { allTerms: true }).catch((err) => {
        console.warn('search index unavailable', err)
        return []
      })
      const found = searchDrive(await fetchDrive(pubkey), query, hits)
      if (searchRunRef.current === run && authPort.pubkey === pubkey) {
        setSearchResults(found)
        setSearchError(null)
      }
    } catch (err) {
      console.error('search failed', err)
      if (searchRunRef.current === run) {
        setSearchResults([])
        setSearchError('Search could not read your files from the relay. Check your connection and try again.')
      }
    }
  }, [])

  const syncSearchIndex = useCallback(async () => {
    const pubkey = authPort.pubkey
    if (!pubkey) return
    try {
      const drive = await fetchDrive(pubkey)
      const live = drive.files.filter((f) => !f.deleted_at)
      const byId = new Map(live.map((f) => [f.id, f]))
      await Search.syncIndex(
        live.map((f) => ({ file_id: f.id, sha256: f.sha256, name: f.name, mime_type: f.mime_type, size: f.size })),
        {
          getContent: async (f) => {
            const file = byId.get(f.file_id as string)
            return file ? readFileBytes(file) : null
          },
          isCurrent: () => authPort.pubkey === pubkey,
        },
      )
    } catch (err) {
      console.warn('search index sync failed', err)
    }
  }, [])

  const clearSearch = useCallback(() => {
    searchRunRef.current++
    setSearchQuery('')
    setSearchResults(null)
    setSearchError(null)
  }, [])

  // Resolves true once the share's key is stored; the caller tells the user
  // either way (a failure must not replace the Shared list with an error).
  const acceptShare = useCallback(
    async (share: DecryptedIncomingShare) => {
      try {
        await Sharing.acceptShare(share)
      } catch (err) {
        console.error('acceptShare failed', err)
        return false
      }
      // The key is stored; a failed refresh does not undo that.
      await Promise.all([loadFolderTree(), loadShared()]).catch((err) => console.error('refresh after accept failed', err))
      return true
    },
    [loadFolderTree, loadShared],
  )

  // Old-shape or sealed, by the drive's shape: stash-core Operations.createFolder.
  const createFolder = useCallback(
    async (name: string) => {
      await opCreateFolder(name, folderIdRef.current || null)
      logActivity('folder', { name: name.trim() })
      await Promise.all([loadFilesFor(folderIdRef.current), loadFolderTree()])
    },
    [loadFilesFor, loadFolderTree],
  )

  /**
   * Recursively upload a directory tree from DataTransferItem FileSystem API entries.
   *
   * For each FileSystemDirectoryEntry: create an encrypted folder, then recurse.
   * For each FileSystemFileEntry: read the File and upload it into the target folder.
   * Mirrors the pattern from the legacy folder upload spec.
   */
  const uploadDirectory = useCallback(
    async (entries: FileSystemEntry[], parentFolderId?: string) => {
      const pubkey = authPort.pubkey
      if (!authPort.isConnected || !pubkey) throw new Error('Not connected')
      const assertAccount = () => {
        if (authPort.pubkey !== pubkey) throw new AccountChangedError()
      }
      setUploadItems([])
      try {
        // Now, not later: the browser takes the entries back after the drop.
        const dropped = await readDropped(entries)
        const drive = await fetchDrive(pubkey)
        const results = await uploadDropped(dropped, (parentFolderId ?? folderIdRef.current) || null, {
          folder: async (name, parentId) =>
            foldersIn(drive, parentId ?? '').find((f) => (f.parent_id || '') === (parentId ?? '') && f.name === name)?.id ??
            (await opCreateFolder(name, parentId)),
          upload: (files, folderId, on) => libUploadFiles(files, { folderId, existing: filesIn(drive, folderId ?? ''), ...on }),
          onItem: upsertUpload(pubkey),
          isCancelled: (id) => cancelledUploadsRef.current.has(id),
          assertAccount,
        })
        assertAccount()
        recordFilesAccess(results.filter((r) => r.status === 'success' && r.sha256).map((r) => r.sha256!))
        for (const r of results) if (r.status === 'success') logActivity('upload', { name: r.name })
      } catch (err) {
        if (authPort.pubkey !== pubkey) return
        console.error('uploadDirectory failed', err)
        failAction('Folder upload failed. Drop the folder again to add what is missing.')
      }
      await Promise.all([reloadCurrentView(), loadFolderTree()])
    },
    [reloadCurrentView, loadFolderTree, recordFilesAccess, upsertUpload, failAction],
  )

  // ── Notifications ──────────────────────────────────────────────────────────
  // Ported from app.js: loadNotifications / startNotificationPolling /
  // checkForNewShares / addNotification / markNotificationRead /
  // markAllNotificationsRead / acceptShare (notification variant) /
  // declineShare.

  const unreadNotificationCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications],
  )

  // Persist and update state in one call.
  const applyNotifications = useCallback((next: StashNotification[]) => {
    saveNotifications(notificationOwnerRef.current, next)
    setNotifications(next)
  }, [])

  const markNotificationRead = useCallback(
    (id: string) => {
      setNotifications((prev) => {
        const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n))
        saveNotifications(notificationOwnerRef.current, next)
        return next
      })
    },
    [],
  )

  const markAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }))
      saveNotifications(notificationOwnerRef.current, next)
      return next
    })
  }, [])

  const acceptNotification = useCallback(
    async (id: string) => {
      // Same accept path as the Shared view: the share's key is stored, and
      // only then is the notification marked accepted.
      const shareId = notificationsRef.current.find((n) => n.id === id)?.data.shareId
      const owner = notificationOwnerRef.current
      let share: DecryptedIncomingShare | undefined
      try {
        share = (await Sharing.listIncomingShares()).find((s) => s.id === shareId)
      } catch (err) {
        console.error('acceptNotification: listing shares failed', err)
      }
      if (notificationOwnerRef.current !== owner) return false // switched account meanwhile
      if (!share || !share.decrypted) return false
      if (!(await acceptShare(share))) return false
      if (notificationOwnerRef.current !== owner) return false
      setNotifications((prev) => {
        const next = prev.map((n) =>
          n.id === id ? { ...n, read: true, accepted: true } : n,
        )
        saveNotifications(notificationOwnerRef.current, next)
        return next
      })
      return true
    },
    [acceptShare],
  )

  const declineNotification = useCallback(
    (id: string) => {
      setNotifications((prev) => {
        const next = prev.map((n) =>
          n.id === id ? { ...n, read: true, declined: true } : n,
        )
        saveNotifications(notificationOwnerRef.current, next)
        return next
      })
    },
    [],
  )

  // Polling: mirrors checkForNewShares() + startNotificationPolling() in app.js.
  // Uses a stable ref to avoid re-creating the interval when notifications change.
  const notificationsRef = useRef<StashNotification[]>(notifications)
  notificationsRef.current = notifications

  // Notifications belong to one account: load them for whoever is signed in,
  // and drop the previous account's, and its Shared listing, on a switch or sign-out.
  const { authState } = useNostrAuth()
  const account = authState?.isConnected ? (authState.pubkey ?? null) : null
  const previousAccountRef = useRef<string | null>(null)
  useEffect(() => {
    notificationOwnerRef.current = account
    const list = loadNotifications(account)
    notificationsRef.current = list
    setNotifications(list)
    setSharedItems([])
    // The previous account's files, search and selection go too.
    setFiles([])
    setFolders([])
    setSpecialFiles([])
    setFolderTreeData([])
    setDrive(null)
    setMoveOutOffer(null)
    manageFolderAccess(null)
    setUploadItems([])
    setStrandedCount({ files: 0, folders: 0 })
    setStrandedFolderIds(new Set())
    setAnywayOffer(null)
    setTrashed(null)
    setQuota(null)
    setError(null)
    dropSearch()
    // A switch or sign-out (not the first sign-in) goes back to My Files: the
    // previous account's section or folder address must not carry over.
    const previous = previousAccountRef.current
    previousAccountRef.current = account
    if (previous !== null && previous !== account) {
      viewRef.current = 'my-files'
      setViewState('my-files')
      folderIdRef.current = ''
      setCurrentFolderId('')
      setFolderPath([])
      if (window.location.pathname !== '/' && window.location.pathname !== '/files') {
        window.history.replaceState(null, '', '/files')
      }
    }
  }, [account, dropSearch])

  const checkForNewShares = useCallback(async () => {
    const pubkey = authPort.pubkey
    if (!authPort.isConnected || !pubkey) return

    try {
      const found = await findNewShareNotifications({
        pubkey,
        existingShareIds: new Set(
          notificationsRef.current
            .filter((n) => n.type === 'share_received' || n.type === 'share_folder')
            .map((n) => n.data.shareId),
        ),
        isCurrent: () => authPort.pubkey === pubkey,
        // Relay is the source of truth; API is the fallback.
        listShares: async (pk): Promise<ShareSummary[]> => {
          try {
            const relayShares = await Sharing.queryIncomingSharesFromRelay(pk)
            return relayShares.map((s: IncomingShare) => ({
              id: s.id,
              owner_pubkey: s.owner_pubkey,
              encrypted_content: s.encrypted_content,
            }))
          } catch {
            const response = (await API.listShares(pk, 'received')) as unknown as {
              received?: ShareSummary[]
              shares?: ShareSummary[]
            }
            return response.received ?? response.shares ?? []
          }
        },
        describe: (share) => Sharing.describeIncomingShare(share),
      })
      // Checked for an account that is no longer signed in, or whose list is not loaded.
      if (!found || notificationOwnerRef.current !== pubkey) return

      // Fire a Web Notifications API toast if permitted.
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        for (const notif of found) {
          const body =
            notif.type === 'share_folder'
              ? `${notif.data.from} shared folder "${notif.data.name}" with you`
              : `${notif.data.from} shared "${notif.data.name}" with you`
          // eslint-disable-next-line no-new
          new Notification('Cloistr Stash', { body, icon: '/favicon.svg' })
        }
      }

      if (found.length > 0) {
        applyNotifications([...found, ...notificationsRef.current])
      }
    } catch (err) {
      console.warn('checkForNewShares failed:', err)
    }
  }, [applyNotifications])

  // Start polling when connected; stop when disconnected.
  const isConnectedForPolling = authPort.isConnected
  useEffect(() => {
    if (!isConnectedForPolling) return

    const initialTimer = setTimeout(() => {
      void checkForNewShares()
    }, NOTIFICATION_INITIAL_DELAY_MS)

    const interval = setInterval(() => {
      void checkForNewShares()
    }, NOTIFICATION_POLL_MS)

    return () => {
      clearTimeout(initialTimer)
      clearInterval(interval)
    }
  }, [isConnectedForPolling, checkForNewShares])

  // ── End notifications ──────────────────────────────────────────────────────

  // Give the quota fetch below another chance while it has no result yet.
  // Bounded: it clears the moment quota resolves.
  useEffect(() => {
    if (quota) return
    const id = setInterval(() => setQuotaAttempt((n) => n + 1), 3000)
    return () => clearInterval(id)
  }, [quota])

  // Fetch storage quota when connected. Mirrors legacy App.displayStorageUsage
  // at app.js:6069, which drives the #storage-bar-fill / #storage-details DOM.
  useEffect(() => {
    if (!authPort.isConnected || !authPort.pubkey) return
    API.getQuota((url, method) => authPort.createHttpAuth(url, method))
      .then((q) => {
        const raw = q as Record<string, unknown>
        const enabled = !!raw.enabled
        const limitBytes = Number(raw.limit ?? 0)
        setQuota({
          enabled,
          usedHuman: String(raw.used_human ?? '0 B'),
          limitHuman: String(raw.limit_human ?? ''),
          percent: Math.min(100, Math.max(0, Number(raw.percent ?? 0))),
          unlimited: !enabled || limitBytes === 0,
        })
      })
      .catch((err) => {
        console.warn('Failed to fetch quota:', err)
      })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotaAttempt])

  // Compute allTags from the current file set (my-files view + specialFiles).
  const allTags = useMemo<string[]>(() => {
    const set = new Set<string>()
    for (const f of [...files, ...specialFiles]) {
      for (const t of f.tags ?? []) set.add(t)
    }
    return [...set].sort()
  }, [files, specialFiles])

  const value = useMemo<StashContextValue>(
    () => ({
      drive,
      moveOutOffer,
      setMoveOutOffer,
      managedFolder,
      manageFolderAccess,
      files,
      folders,
      folderTreeData,
      specialFiles,
      currentFolderId,
      unverifiedFolders,
      folderPath,
      view,
      searchQuery,
      selectedFiles,
      selectedFolders,
      selectedNames,
      selectionMode,
      starredFiles,
      loading,
      error,
      loadFiles,
      loadFolderTree,
      navigateToFolder,
      navigateToRoot,
      navigateToFolderAbsolute,
      setView,
      setSearchQuery,
      toggleStar,
      recordFileAccess,
      toggleFileSelection,
      toggleFolderSelection,
      addToSelection,
      selectAll,
      clearSelection,
      setSelectionMode,
      deleteFile,
      deleteFolder,
      deleteSelected: busyWhileRunning(deleteSelected),
      restoreFile,
      restoreSelected: busyWhileRunning(restoreSelected),
      trashed,
      dismissTrashed,
      undoTrash: busyWhileRunning(undoTrash),
      permanentDeleteFile,
      strandedCount,
      strandedFolderIds,
      anywayOffer,
      setAnywayOffer,
      offerRemoveAnyway,
      emptyTrash: busyWhileRunning(emptyTrash),
      renameFile,
      renameFolder,
      moveFile,
      moveSelected: busyWhileRunning(moveSelected),
      copyFile: busyWhileRunning(copyFile),
      setFileTags,
      uploadItems,
      dismissUploads,
      cancelUpload,
      uploadFiles: busyWhileRunning(uploadFiles),
      searchResults,
      searchError,
      runSearch,
      syncSearchIndex,
      clearSearch,
      reloadCurrentView,
      openAddress,
      openLinkedFile,
      linked,
      linkedDone,
      sharedItems,
      acceptShare,
      createFolder,
      uploadDirectory: busyWhileRunning(uploadDirectory),
      notifications,
      unreadNotificationCount,
      markNotificationRead,
      markAllNotificationsRead,
      acceptNotification,
      declineNotification,
      quota,
      activeTagFilter,
      setTagFilter,
      allTags,
      sortPrefs,
      setSortPrefs,
    }),
    [
      drive,
      moveOutOffer,
      managedFolder,
      files,
      folders,
      folderTreeData,
      specialFiles,
      currentFolderId,
      unverifiedFolders,
      folderPath,
      view,
      searchQuery,
      selectedFiles,
      selectedFolders,
      selectedNames,
      selectionMode,
      starredFiles,
      loading,
      error,
      loadFiles,
      loadFolderTree,
      navigateToFolder,
      navigateToRoot,
      navigateToFolderAbsolute,
      setView,
      toggleStar,
      recordFileAccess,
      toggleFileSelection,
      toggleFolderSelection,
      addToSelection,
      selectAll,
      clearSelection,
      deleteFile,
      deleteFolder,
      deleteSelected,
      restoreFile,
      restoreSelected,
      trashed,
      dismissTrashed,
      undoTrash,
      permanentDeleteFile,
      strandedCount,
      strandedFolderIds,
      anywayOffer,
      setAnywayOffer,
      offerRemoveAnyway,
      emptyTrash,
      renameFile,
      renameFolder,
      moveFile,
      moveSelected,
      copyFile,
      setFileTags,
      uploadItems,
      dismissUploads,
      cancelUpload,
      uploadFiles,
      searchResults,
      searchError,
      runSearch,
      syncSearchIndex,
      clearSearch,
      reloadCurrentView,
      openAddress,
      openLinkedFile,
      linked,
      linkedDone,
      sharedItems,
      acceptShare,
      createFolder,
      uploadDirectory,
      notifications,
      unreadNotificationCount,
      markNotificationRead,
      markAllNotificationsRead,
      acceptNotification,
      declineNotification,
      quota,
      activeTagFilter,
      setTagFilter,
      allTags,
      sortPrefs,
      setSortPrefs,
    ],
  )

  return <StashContext.Provider value={value}>{children}</StashContext.Provider>
}
