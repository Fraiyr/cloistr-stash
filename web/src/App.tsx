import { useEffect, useState, useRef } from 'react'
import { useNostrAuth } from '@cloistr/auth'
import { Footer, LoginModal, Spinner, useSharedSession, useToast } from '@cloistr/ui/components'
import { AppShell, AppShellToggle } from '@cloistr/ui/components'
import type { MenuSection } from '@cloistr/ui/components'
import { updateAuth, type Signer } from '@cloistr/stash-core/authBridge'
import { SignerRecovery } from '@cloistr/ui/components'
import { signInScreen } from './state/signInScreen'
import { useStash } from './state/useStash'
import { FileBrowser } from './components/FileBrowser'
import { Sidebar } from './components/Sidebar'
import { StashHeader } from './components/StashHeader'
import { Breadcrumbs } from './components/Breadcrumbs'
import { KeyboardShortcuts } from './components/KeyboardShortcuts'
import { NotificationsModal } from './components/NotificationsModal'
import { UploadButton, UploadProgress } from './components/UploadBar'
import { SearchBar } from './components/SearchBar'
import { NewButton } from './components/NewButton'
import { NewFolderModal } from './components/NewFolderModal'
import { BackupModal } from './components/BackupModal'
import { ActivityModal } from './components/ActivityModal'
import { EncryptOldFilesModal } from './components/EncryptOldFilesModal'
import { LandingPage } from './components/LandingPage'
import { RootKeyWarning } from './components/RootKeyWarning'
import { Search } from '@cloistr/stash-core/search'
import { Sharing } from '@cloistr/stash-core/sharing'
import { Versioning } from '@cloistr/stash-core/versioning'
import { Collaboration } from '@cloistr/stash-core/collaboration'
import { API } from '@cloistr/stash-core/api'
import { Keys } from '@cloistr/stash-core/keys'
import { Crypto } from '@cloistr/stash-core/crypto'
import { fileIdOf, readFileBytes, type FileRef } from '@cloistr/stash-core/fileKey'
import { SIGNER_URL } from '@cloistr/stash-core/serviceConfig'

/**
 * Stash application shell.
 *
 * Chrome (Header/Footer) and auth (SharedAuthProvider + useNostrAuth) come from
 * the shared kit. An effect bridges the collab-common signer into the ported
 * data layer (keys/relay/relayprefs) via updateAuth(), then loads the file
 * browser via the stash store. The file-manager UI is being ported module by
 * module (4b+); for now we render load status as proof the store is live.
 *
 * The unauthenticated state now renders LandingPage — the ported landing page +
 * NIP-46 remote-signer connect flow — replacing the static LoginPrompt placeholder.
 *
 * Navigation: AppShell owns the single mobile hamburger. The sidebar nav (views
 * + folder tree) goes into AppShell's `nav` prop. Actions go into `menu`. On
 * mobile, one drawer contains both. On desktop, the sidebar is in-flow and the
 * menu is a horizontal bar — no hamburger.
 */

/**
 * Build the AppShell menu for a given state.
 *
 * All callbacks come from App state so they reach the mobile drawer and the
 * desktop menu bar from the same definition. Menu items that depend on state
 * (e.g. New Folder only makes sense in my-files) map to disabled items with
 * `disabledReason` rather than hidden items or enabled no-ops.
 */
export function buildStashMenu(opts: {
  view: string
  onNewFolder: () => void
  onBackup: () => void
  onEncryptOld: () => void
  onNotifications: () => void
  onActivity: () => void
}): MenuSection[] {
  return [
    {
      label: 'Actions',
      items: [
        opts.view === 'my-files'
          ? { label: 'New Folder', onSelect: opts.onNewFolder }
          : { label: 'New Folder', disabledReason: 'Only available in My Files' },
        { label: 'Key Backup', onSelect: opts.onBackup },
        { label: 'Encrypt Old Files…', onSelect: opts.onEncryptOld },
        { separator: true } as const,
        { label: 'Notifications', onSelect: opts.onNotifications },
        { label: 'Activity Log', onSelect: opts.onActivity },
      ],
    },
  ]
}

export default function App() {
  const { authState, signer } = useNostrAuth()
  const isConnected = !!authState?.isConnected
  const pubkey = authState?.pubkey ?? null
  // Auth has THREE states, not two. Rendering the landing page whenever
  // `isConnected` is false meant that every connect — and every page-to-page
  // navigation while the shared session re-resolved — flashed the sign-in
  // screen (and its bunker:// modal) at an already-signed-in user, which reads
  // as "you got logged out".
  //
  // SharedAuthProvider gates its own first render while the silent SSO restore
  // runs, but that gate ends when `isResolving` clears; the NIP-46 handshake
  // itself happens afterwards under `isConnecting`. Both windows need the same
  // affordance, so treat them as one "connecting" state.
  const { isResolving, signerUnreachable, retrySignerConnect, hasSharedSession } = useSharedSession()
  const isConnecting = !!authState?.isConnecting || !!authState?.isSwitching || isResolving

  /**
   * A connect attempt that STARTED and then ended without connecting.
   *
   * Previously a failed or timed-out NIP-46 handshake simply made isConnecting
   * false while isConnected stayed false, so the app fell through to the
   * signed-out landing page with no error, no retry and no explanation. Measured
   * on the deployed app: "Connecting to your account…" at 8s and 16s, then the
   * Sign In page at 26s, on a session that was perfectly valid. That is the
   * reported "it stops accepting my login" — the session was never invalid, the
   * handshake just gave up and the UI called it logged out.
   *
   * A signing or connection failure is NOT an authentication failure, so it must
   * not be presented as one.
   */
  const [connectFailed, setConnectFailed] = useState(false)
  const wasConnecting = useRef(false)
  useEffect(() => {
    if (isConnecting) {
      wasConnecting.current = true
      setConnectFailed(false)
      return
    }
    if (wasConnecting.current && !isConnected) {
      wasConnecting.current = false
      setConnectFailed(true)
    }
  }, [isConnecting, isConnected])
  const [retrying, setRetrying] = useState(false)
  const [recoveryDismissed, setRecoveryDismissed] = useState(false)
  // A new connect attempt brings recovery back if it fails again.
  useEffect(() => {
    if (isConnecting) setRecoveryDismissed(false)
  }, [isConnecting])
  // The shared sign-in dialog lives here, outside the screen switch: inside the
  // signed-out page it unmounted the moment connecting began, mid sign-in,
  // before a first-time user could give consent (review on !270).
  const [signInOpen, setSignInOpen] = useState(false)
  useEffect(() => {
    if (isConnected) setSignInOpen(false)
  }, [isConnected])
  const screen = signInScreen({
    isConnected, isConnecting, connectFailed, signerUnreachable, hasSharedSession, retrying, recoveryDismissed,
  })
  // A failed connect with no session returns to the sign-in screen; say why.
  const toast = useToast()
  const lastToldError = useRef<unknown>(null)
  useEffect(() => {
    if (!connectFailed || screen !== 'signin' || !authState?.error || lastToldError.current === authState.error) return
    lastToldError.current = authState.error
    const e = authState.error as { message?: string } | string
    toast.error(`Could not sign in: ${typeof e === 'string' ? e : (e.message ?? 'your signer did not connect')}`)
  }, [connectFailed, screen, authState?.error, toast])
  const { loadFiles, loadFolderTree, syncSearchIndex, openAddress, uploadFiles, uploadDirectory, view, currentFolderId } = useStash()
  // openAddress changes whenever the folder tree loads; read it through a ref so
  // the sign-in effect below does not re-run (and reload) each time.
  const openAddressRef = useRef(openAddress)
  openAddressRef.current = openAddress
  // DESKTOP only: persisted preference for the sidebar rail width.
  // AppShell owns the mobile drawer; this controls the desktop aside only.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('stash:sidebarCollapsed') === '1'
    } catch {
      return false
    }
  })
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [backupOpen, setBackupOpen] = useState(false)
  const [encryptOldOpen, setEncryptOldOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  // Folder-upload error notice (e.g. auth not ready when a folder is dropped).
  const [folderUploadError, setFolderUploadError] = useState<string | null>(null)

  // Dialogs opened by one account do not stay open for the next.
  useEffect(() => {
    setNewFolderOpen(false)
    setBackupOpen(false)
    setEncryptOldOpen(false)
    setActivityOpen(false)
    setNotificationsOpen(false)
    setFolderUploadError(null)
  }, [pubkey])

  const toggleCollapsed = () =>
    setSidebarCollapsed((c) => {
      const next = !c
      try {
        localStorage.setItem('stash:sidebarCollapsed', next ? '1' : '0')
      } catch {
        // Preference only — never block the toggle on storage being unavailable.
      }
      return next
    })

  // Bridge the shared signer into the data layer, then load on connect.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      await updateAuth((signer as Signer | null) ?? null, { isConnected, pubkey })
      if (cancelled) return
      if (isConnected && pubkey) {
        // Wire Collaboration's injected deps before init so that saveDocument,
        // createVersion, and shareFile all resolve against the live API.
        Collaboration.configure({
          downloadFileData: async (file) => {
            const f = file as FileRef
            if (!f.sha256 || !fileIdOf(f)) return null
            // Any failure throws: opened as empty, the file could be saved empty.
            return readFileBytes(f, { encrypted: true })
          },
          createVersion: (file, data, opts) =>
            Versioning.createVersion(
              file as Parameters<typeof Versioning.createVersion>[0],
              data,
              opts,
            ),
          autoSaveVersion: (file, data, fence) =>
            Versioning.autoSaveVersion(
              file as Parameters<typeof Versioning.autoSaveVersion>[0],
              data,
              fence,
            ).then(() => undefined),
          shareFile: (file, recipientPubkey, opts) =>
            Sharing.shareFile(
              file as Parameters<typeof Sharing.shareFile>[0],
              recipientPubkey,
              opts,
            ).then(() => undefined),
        })
        // Initialize the encrypted feature stores (idempotent; Keys is ready
        // after updateAuth). Non-fatal if any fails.
        try {
          await Promise.all([Search.init(pubkey), Sharing.init(), Versioning.init(), Collaboration.init()])
        } catch (err) {
          console.warn('Feature module init failed:', err)
        }
        if (cancelled) return
        // Together, so both share the one relay read for this account.
        await Promise.all([loadFolderTree(), loadFiles()])
        // Then, in the background, index files this browser has not seen (uploaded
        // on another device, or before this browser was used) so search finds them.
        // Open the section or folder the address names (spec R45).
        if (!cancelled && window.location.pathname !== '/') await openAddressRef.current(window.location.pathname)
        if (!cancelled) void syncSearchIndex()
      } else if (!isConnected) {
        Search.clearKey()
      }
    })()
    return () => {
      cancelled = true
    }
  }, [signer, isConnected, pubkey, loadFiles, loadFolderTree, syncSearchIndex])

  // Back and Forward move between sections and folders (spec R45).
  useEffect(() => {
    const onPop = () => void openAddressRef.current(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // Menu sections built from live state so both the desktop menu bar and the
  // mobile drawer sections reflect the same callbacks and disabled states.
  const menu = isConnected
    ? buildStashMenu({
        view,
        onNewFolder: () => setNewFolderOpen(true),
        onBackup: () => setBackupOpen(true),
        onEncryptOld: () => setEncryptOldOpen(true),
        onNotifications: () => setNotificationsOpen(true),
        onActivity: () => setActivityOpen(true),
      })
    : undefined

  return (
    <div className="stash-app">
      <StashHeader onOpenNotifications={() => setNotificationsOpen(true)} />
      <main className="stash-main">
        {screen === 'app' ? (
          <AppShell
            // One screen per account: a switch in the header keeps isConnected
            // true, and without this the open editor, dialogs, search box and
            // upload list went on showing the previous account's data.
            key={pubkey ?? ''}
            serviceId="stash"
            // The shell's toggle drives STASH's collapse state, not a second
            // one of its own. Without these the shell flipped an internal flag
            // that the visible <Sidebar> never read, so the desktop hamburger
            // appeared to do nothing at all.
            collapsed={sidebarCollapsed}
            onCollapsedChange={(next) => {
              if (next !== sidebarCollapsed) toggleCollapsed()
            }}
            // Portals the single control into the shared Header instead of
            // rendering it as its own row above the content.
            toggleInHeader
            nav={
              <Sidebar
                collapsed={sidebarCollapsed}
                onOpenNotifications={() => setNotificationsOpen(true)}
                onOpenActivity={() => setActivityOpen(true)}
              />
            }
            menu={menu}
          >
            <AppShellToggle />
            <div
              className="stash-content"
              onDragOver={(e) => {
                if (view === 'my-files') e.preventDefault()
              }}
              onDrop={(e) => {
                if (view !== 'my-files') return
                e.preventDefault()
                // Use the FileSystem API (webkitGetAsEntry) to distinguish files
                // from directories. A plain File API drop produces an empty FileList
                // for folders, so the items API is mandatory here.
                const items = Array.from(e.dataTransfer.items)
                const entries = items
                  .map((item) => item.webkitGetAsEntry?.())
                  .filter((entry): entry is FileSystemEntry => entry !== null && entry !== undefined)

                if (entries.length === 0) {
                  // Fallback: no FileSystem API support (very old browsers).
                  const dropped = Array.from(e.dataTransfer.files)
                  if (dropped.length > 0) void uploadFiles(dropped)
                  return
                }

                const hasDirectory = entries.some((e) => e.isDirectory)
                if (hasDirectory) {
                  // Hand the entire entry list to uploadDirectory, which will
                  // recursively create sub-folders and upload files.
                  void uploadDirectory(entries)
                  return
                }

                // All entries are files — unwrap them via getFile() for consistency.
                const filePromises = entries
                  .filter((entry) => entry.isFile)
                  .map((entry) => new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)))
                void Promise.all(filePromises).then((files) => {
                  if (files.length > 0) void uploadFiles(files)
                })
              }}
            >
              <div className="content-header">
                <Breadcrumbs />
                <span className="content-header-spacer" />
                {view === 'my-files' && (
                  <NewButton onNewFolder={() => setNewFolderOpen(true)} />
                )}
                <SearchBar />
                <UploadButton />
                <button
                  type="button"
                  id="backup-btn"
                  className="backup-trigger-btn"
                  title="Key Backup"
                  aria-label="Key Backup"
                  onClick={() => setBackupOpen(true)}
                >
                  <span aria-hidden="true">🔑</span>
                  <span className="backup-trigger-label">Key backup</span>
                </button>
              </div>
              <RootKeyWarning onOpenBackup={() => setBackupOpen(true)} />
              {folderUploadError && (
                <div
                  role="alert"
                  className="folder-drop-notice"
                  onClick={() => setFolderUploadError(null)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setFolderUploadError(null) }}
                  tabIndex={0}
                  aria-label="Dismiss notice"
                >
                  {folderUploadError}
                  <button
                    type="button"
                    className="folder-drop-notice-close"
                    aria-label="Dismiss"
                    onClick={(e) => { e.stopPropagation(); setFolderUploadError(null) }}
                  >
                    &times;
                  </button>
                </div>
              )}
              <FileBrowser account={pubkey ?? null} />
            </div>
            <UploadProgress />
            {/* New Folder modal — always in DOM; visibility via .hidden class. */}
            <NewFolderModal
              open={newFolderOpen}
              onClose={() => setNewFolderOpen(false)}
            />
            <KeyboardShortcuts onNewFolder={() => setNewFolderOpen(true)} />
            <BackupModal isOpen={backupOpen} onClose={() => setBackupOpen(false)} />
            <EncryptOldFilesModal
              isOpen={encryptOldOpen}
              account={pubkey}
              onClose={() => setEncryptOldOpen(false)}
              onChanged={() => void loadFiles()}
            />
            <ActivityModal isOpen={activityOpen} onClose={() => setActivityOpen(false)} />
            <NotificationsModal
              open={notificationsOpen}
              onClose={() => setNotificationsOpen(false)}
            />
          </AppShell>
        ) : screen === 'connecting' ? (
          /* Connecting: plain-language status, no protocol jargon. The
             technical detail (method, key, error) is available behind a
             disclosure for when something goes wrong. */
          <div className="stash-connecting" role="status" aria-busy="true">
            <Spinner size="xl" label="Connecting" />
            <p className="stash-connecting-title">Connecting to your account…</p>
            <p className="stash-connecting-hint">
              Approve the request in your signer if prompted.
            </p>
            <details className="stash-connecting-details">
              <summary>See more</summary>
              <dl>
                <dt>Method</dt>
                <dd>{authState?.method ?? 'resolving shared session'}</dd>
                <dt>Identity</dt>
                <dd>{pubkey ? `${pubkey.slice(0, 12)}…${pubkey.slice(-6)}` : 'not resolved yet'}</dd>
                <dt>Stage</dt>
                <dd>
                  {isResolving
                    ? 'restoring your session across cloistr.xyz'
                    : authState?.isSwitching
                      ? 'switching identity'
                      : 'completing the signer handshake (NIP-46)'}
                </dd>
                {authState?.error ? (
                  <>
                    <dt>Last error</dt>
                    <dd>{authState.error}</dd>
                  </>
                ) : null}
              </dl>
            </details>
          </div>
        ) : screen === 'recovery' ? (
          /* Reaching your signer failed. Offer a way forward and a way back,
             and NEVER a credential prompt: the session is still valid, so
             sending the user to sign in again would be both wrong and the exact
             habit a key-based product must not build. */
          <SignerRecovery
            error={authState?.error ?? { code: 'CONNECTION_FAILED' }}
            retrying={isConnecting}
            onRetry={() => {
              setRetrying(true)
              void retrySignerConnect()
                .then((ok) => {
                  if (ok) setConnectFailed(false)
                })
                .finally(() => setRetrying(false))
            }}
            onGoBack={() => {
              setConnectFailed(false)
              setRecoveryDismissed(true)
            }}
          />
        ) : (
          <LandingPage onSignIn={() => setSignInOpen(true)} />
        )}
      </main>
      <LoginModal isOpen={signInOpen && !isConnected} onClose={() => setSignInOpen(false)} signerUrl={SIGNER_URL} />
      <Footer />
    </div>
  )
}
