Status: REQUIREMENTS SIGNED
Owner: cloistr-stash
Tier: none
Signed-requirements: cloistr-orchestrator 2027-01-01 bf9c34413feebe2b210ce5e86cd8c3b134fbb09f75d9d7ef741047f15e7171cf
Signed-design:

# Stash: requirements (package and app)

Part A (R1-R6) is the `@cloistr/stash-core` package extraction, DONE 2026-10-07.
Part B (R7 on) is the app baseline, added 2026-12-29 for board card #614
(operator order: "spend today dialling in every app"). Part B covers what the
app does today and what the operator asked for, one testable line each, every
line carrying `Test: <file :: name>` or `GAP`, and the live verdict from the
2026-12-29 walk on stash.cloistr.xyz (`Live: PASS | FAIL | NOT CHECKED`).

## Part A: the package

Source: conscience fleet plan, Stash steps 2 and 3
(`~/arbiter/conscience/specs/cloistr-apps-pages-stash-vault/requirements.md`),
routed by cloistr-orchestrator 2026-10-05.

R1. THE SYSTEM SHALL provide the Stash data layer (crypto, keys, events,
    relay, upload, sharing, operations) as a package `@cloistr/stash-core`
    with no React dependency.

R2. THE package SHALL take its signer as a `SignerInterface`
    (`@cloistr/auth/core`) and its key persistence as a `KeyStorage` port.

R3. THE web app SHALL import the package; no data-layer code is copied
    between the app and the package.

R4. THE package SHALL import and run in plain Node with React absent from
    the install (proof: packed tarball installed into an empty directory,
    `react` not resolvable, encrypt/decrypt and key derivation round trip).

R5. THE package SHALL provide a file-backed `KeyStorage`: directory 0700,
    records 0600 (also when a record file already existed with looser
    permissions), and it SHALL refuse to overwrite a record whose key
    material differs from what is stored, unless the caller explicitly
    replaces it.

R6. The web app on stash.cloistr.xyz SHALL keep working after deploy
    (existing unit suite green, production build succeeds, live page loads
    and its JS bundle is served).

Out of scope here: CLI verbs (step 4), RoleSigner (F1, cloistr-auth lane).

## Part B: the app

Sources: the WV3 checklist (`cloistr-app-audit/checklists/stash.md`, STASH-nn
IDs below), this repo's CLAUDE.md and docs/, `~/arbiter/cloistr/docs/`
(go-live tracker), and operator lines in the fleet conversation logs.
Usability lines apply at 390 px (phone) and 1400 px (desktop).
`NOT CHECKED` names the step of the live walk that checked the line.

### Signing in

R7.  WHEN a signed-out visitor opens / THE app SHALL show the Stash landing
     page with a Sign In button, never a signer error (STASH-02).
     Test: tests/smoke/signed-out-page.js. Live: PASS (landing shows a Sign In button)
R8.  WHEN a user signs in with a browser extension, a remote signer or a
     Cloistr username and password THE app SHALL show their file list
     (STASH-01). Test: GAP (no UI test; server side TestAuthStatusEndpointNoAuth).
     Live: PASS (workspace visible for cbba4bcf…)
R9.  WHEN the user signs out or switches account THE app SHALL drop the
     previous account's files, keys and views from the page.
     Test: authBridge.switch.test.ts; state/account-switch.test.ts.
     Live: PASS (sign-out: no file name left on the page; the encrypted key and
     search stores stay in the browser); NOT CHECKED (switching account)

### File list

R10. THE file list SHALL offer list and grid views, sort by name, date or
     size (remembered between visits), and breadcrumbs plus a folder tree
     (STASH-06, STASH-14). Test: FileBrowser.features.test.ts (source checks
     only); GAP for a rendered test. Live: PASS (moved file inside folder; breadcrumb returns to root)
R11. THE chosen list or grid view SHALL be remembered between visits.
     Test: stash !277. Live: PASS (grid still chosen after a reload)
R12. Loading, empty, and could-not-reach-the-relay SHALL look different:
     "Loading…", the view's empty message, and a plain-words error with a
     Retry button. Test: state/driveSource.test.ts :: "fails loudly when the
     relay does not answer"; components/retry-load.test.ts.
     Live: PASS (relay silent: "Could not load trash: the relay did not answer.
     Check your connection and try again."; Retry brought the files back)
R13. WHEN a single action (rename, move, delete, share) fails THE app SHALL
     say so in a toast naming the action, and SHALL keep the file list on
     screen. Test: state/action-errors.test.ts.
     Live: PASS (a refused rename: "Failed to rename file", the list stayed)
R14. Right-click, long-press and the ⋮ button SHALL open the same menu on list
     rows, grid tiles and folders, and Escape SHALL close it and any dialog
     (STASH-17). Test: FileBrowser.contextmenu.test.ts
     (source checks). Live: PASS (Escape closes the menu, File Info and Preview)

### Upload and download

R15. Upload by button or drag-and-drop SHALL encrypt in the browser before
     anything leaves it, and the new file SHALL appear in the list (STASH-03).
     Test: upload.wrapped-always.test.ts; api.upload.test.ts :: "never sends
     the real file name". Live: PASS (three rows appear)
R16. WHILE an upload runs THE uploads panel SHALL show each file and its
     state. Test: UploadBar.panel.test.ts. Live: PASS (upload panel present)
R17. THE uploads panel SHALL show a percentage for files over 1 MB and SHALL
     offer Cancel for an upload that has not finished. Test:
     upload.cancel.test.ts; UploadBar.panel.test.ts. Live: PASS 2026-12-31 on staging, the build that is live (percentage; a waiting
     file cancelled, the others went on)

R18. Files over 10 MB SHALL upload and download in encrypted chunks, and the
     download SHALL be byte-identical to the upload (STASH-04).
     Test: crypto.test.ts :: "encryptFile routes large input through the
     chunked path"; keys.blossom-e2e. Live: PASS (row appears after 73 s);
     PASS (downloaded file has the same SHA-256 as the upload)
R19. Dropping a folder SHALL upload it with its structure (STASH-05).
     Test: FileBrowser.features.test.ts (source check). Every file SHALL be listed with its state, and one that
     failed SHALL stay listed with the reason. Live: PASS 2027-01-01 (4 files in 3
     folders; one refused stays named; dropped again adds only that one). Test: state/folderUpload.test.ts; useDropToUpload.test.ts

R20. THE file menu SHALL offer Download. Test: GAP (download exists only in
     Info and the d shortcut). Live: PASS 2026-12-31 on staging, the build that is live


R43. WHEN a file's contents match a file already in the folder but its name
     differs THE app SHALL either add it under the new name or say plainly,
     where the user is looking, that it was skipped and why. Test: GAP.
     Live: PASS 2026-12-31 on staging, the build that is live (added under the new name; same
     name and contents: "Skipped: … is already in this folder")


### Folders, move, rename, delete

R21. THE user SHALL create a folder from New, the N key or the app menu, and
     open it (STASH-07). Test: NewButton.test.ts :: "still offers a new
     folder"; sealed-wiring.test.ts. Live: PASS (folder row appears)
R22. Rename SHALL change the shown name, and it SHALL survive a reload.
     Test: operations.file-edit.test.ts. Live: PASS (new name shown); PASS (still renamed after reload)
R23. Move to… and the selection toolbar SHALL move one or many files into
     another folder; Copy to… SHALL duplicate one (STASH-16).
     Test: operations.file-edit.test.ts; SelectionToolbar.bulk-move.test.ts
     (source check). Live: PASS (file left the root list)
R24. Delete SHALL send a file to Trash; Trash SHALL offer Restore, Delete
     permanently and Empty Trash, and permanent delete SHALL remove the blob
     (STASH-11). Test: operations.file-edit.test.ts :: trash, restore;
     operations.permanent-delete.test.ts; empty-trash-blobs.test.ts.
     Live: PASS (deleted, restored, still in My Files after a reload); PASS (the cleanup pass emptied every test item from My Files and Trash)
R25. WHEN the user deletes a folder THE app SHALL first move every file in it
     and in its subfolders to Trash, and THE confirm box SHALL say so. IF a file
     cannot be moved THEN the folder SHALL stay. A file restored after its
     folder is gone SHALL come back in My Files. (Before !284 the files were
     stranded, or in a sealed drive removed for good.)
     Test: operations.folder-delete.test.ts; state/view-reload.test.ts.
     Live: PASS (both shapes, a file two levels down: in Trash, restored, contents
     identical)

### Previews

R26. Preview SHALL show images, text and code, markdown (rendered, with any
     embedded script stripped), PDF, video and audio, and say in plain words
     when a type cannot be previewed (STASH-09). Test: PreviewModal.sanitize.test.ts
     (markdown only); GAP for the other types. Live: PASS (text, markdown, image, unknown type);
     PASS 2026-12-31 on staging (PDF, video, audio);
     PASS 2027-01-01 (.py, .ts, PDF)

R27. Edit on a text file SHALL save a new version, and a download straight
     after SHALL have the edit (STASH-10). Test: operations.account-fence.test.ts
     :: "collaborative save after a switch".
     Live: PASS (the download straight after held the edit)

### Search

R28. Search SHALL find my files by name and list only matches (STASH-15).
     Test: GAP. Live: PASS 2026-12-31 on staging, the build that is live

R29. Search SHALL find a file by words inside it, including files uploaded
     from another device or before this browser was used. Test: GAP (the index
     is filled only by uploads on this device; nothing rebuilds it).
     Live: PASS (text file found by its contents)
R30. A search with no matches SHALL say so, and a search that failed SHALL
     say it failed, not "No matches". Test: GAP.
     Live: PASS 2026-12-31 on staging, the build that is live
     ("No files match your search.")


### Sharing between accounts

R31. Share SHALL send a file to another account by npub or hex key, with an
     expiry of 1, 7, 30, 90 days or never (STASH-18). Under a date it SHALL say
     what the date does not do (specs/folder-sharing F17). Test: sharing.file-author.test.ts;
     sharing.privacy.test.ts; recipient decoding in sharing.recipient tests.
     Live: PASS (status: "Shared with adfa80db7ef7…")
R32. THE recipient's Shared view SHALL list the file, Download SHALL decrypt
     it, and Accept SHALL be remembered after a reload (STASH-19).
     Test: sharing.receive.test.ts; NotificationsModal.accept.test.ts.
     Live: PASS (listed under Shared; download decrypts to the original);
     PASS (Accepted shown, and still after reload)
R33. THE folder menu SHALL offer Share, and the recipient SHALL open the
     shared folder and download its files (STASH-43). Test: sharing.folder-verified.test.ts
     and SharedFolderView.test.ts for the library and the recipient side; GAP
     for the owner's UI (no Share on folders today: see specs/folder-sharing).
     Live: FAIL (folder menu has no Share (menu: Customize, Rename, Delete))
R34. Manage Shares SHALL list a file's recipients and revoke them (STASH-21).
     Test: sharing.revoke-wrapped.test.ts; revokeStatus.test.ts.
     Live: PASS (recipient listed; after Re-encrypt File the recipient no longer
     sees the file. It revokes everyone at once, never one person)
R35. A public link SHALL open and decrypt for anyone signed out (STASH-22). It
     SHALL carry the file's name, sealed with its key, behind the '#'; a name
     from the server is cleaned, and the file is always saved, never opened as a
     page. Making a link SHALL publish nothing. A link SHALL be offered no date
     and no number of downloads, since nothing can check them: a link past its
     date still opened the file (measured 2026-12-31). The dialog SHALL say that
     the link works until the file is re-encrypted or deleted for good, and
     Manage access SHALL say that links are not listed and still work.
     Test: publicLink.test.ts; internal/server/publiclink_test.go.
     Live: PASS (public page loads and shows the file); PASS 2026-12-31 (name in
     the link, key-only links, a sealed file's name nowhere on the relay);
     PASS 2027-01-01 (no date offered; a date chosen for
     a person has no part in the link)

### Other views

R36. Star SHALL add a file to Starred; Recent SHALL list recent files
     (STASH-12). Test: state/recent.test.ts; state/account-switch.test.ts.
     Live: PASS (starred file listed under Starred); PASS (recent upload listed)
R37. Version History SHALL list earlier versions and restore one (STASH-25).
     Test: versioning.original.test.ts; versioning.preserve.test.ts.
     Live: PASS (two versions listed; the old text came back)
R38. Key Backup SHALL download an encrypted backup that a fresh browser can
     restore (STASH-30). Test: keys.backup.test.ts. Live: PASS (fresh
     browser: "Backup restored! Imported 2 of 2 keys."; the file opened)

### Usability

R39. At 390 px the page SHALL not scroll sideways and the sidebar SHALL be a
     drawer behind one toggle in the header (STASH-35; operator, go-live
     tracker: "On mobile it's still not in the header like it's supposed to
     be"). Test: mobile-toggle.test.ts (source checks).
     Live: PASS (no sideways scroll (390/390); sidebar hidden behind a toggle)
R40. At 1400 px the page SHALL not scroll sideways. Test: GAP.
     Live: PASS 2026-12-31 on staging, the build that is live
     (1400, 1024, 768 and 390 px)

R41. Errors SHALL be in plain words that name what failed, never a raw
     exception string. Test: GAP. Live: FAIL 2026-12-31 ("Preview failed: Failed to
     fetch", "Download failed: 500": worded in !302; still open, held for the file server). A refused
     upload: PASS 2027-01-01 ("The server does not take a file this large.")

R42. Anything the UI can do with files, a key-holding script SHALL be able to
     do through `@cloistr/stash-core` without a browser (operator directive,
     cloistr-orchestrator log: "our fleet has all capabilities that a human
     would"). Test: scripts/node-proof.mjs; api.headless tests. Live: NOT CHECKED

### Added 2026-12-29 from cloistr-tooling's walk (card #612)

R44. THE file menu SHALL be grouped: Open (Preview, Edit, Download), Share
     (Share with a person…, Publish publicly… [kept: it makes an UNENCRYPTED
     copy, unlike the encrypted link in the Share dialog], Manage access…
     [was "Manage Shares"]), Organise (Rename, Move to…, Copy to…,
     Tags…, Star), History (Versions, Comments), Details (Info), and Delete;
     Encryption Info, the E2E badge and the hash SHALL sit behind a Details
     toggle inside Info. Test: GAP. Live: PASS 2026-12-31 on staging, the build that is live

R45. Each section and folder SHALL have its own address (/files,
     /files/<folder id>, /shared, /starred, /recent, /trash), and the browser's
     Back and Forward SHALL move between them. Test: state/sectionUrl.test.ts.
     Live: PASS (Back, Forward and reload keep the section and the folder; an
     unknown folder opens My Files)
R46. THE header SHALL show the shared notifications bell with the count of
     new shares; the sidebar Notifications entry stays. Depends on
     cloistr-common's shared-header bell. Test: GAP. Live: PASS 2026-12-31 (production: count, window, cleared by reading)

R47. THE app SHALL be called "Stash" everywhere it names itself (the app menu
     said "Files"). Test: GAP. Live: PASS 2026-12-31 on staging, the build that is live


### Added 2026-12-29 from the live walk (card #614) and cloistr-space

R48. IF part of a sealed drive cannot be read THEN deleting a folder SHALL be
     refused with a message that counts the unreadable files, gives their short
     record ids (their names are sealed too) and says what to do. From that
     message THE user SHALL be able to choose "Delete the folder anyway", which
     lists the files that will move to Trash, says how many unreadable files may
     be lost with the folder, and asks for a second confirmation. It SHALL NOT
     be offered while the signer or relay is unreachable, when a retry may be all
     that is needed. Permanent delete, Empty Trash, Unpublish and Re-encrypt File
     SHALL, for data stored unencrypted only, refuse in the same way when a sealed
     file cannot be read, and SHALL offer the same way out: "Remove it anyway",
     which says that an unreadable file may use the same data and would then lose
     its contents, and asks for a second confirmation. For encrypted data an
     unreadable file SHALL hold back nothing: no other file can have its bytes.
     Test: operations.folder-delete.test.ts, blobUse.test.ts,
     sharing.revoke-incomplete.test.ts (the refusals); components/RemoveAnywayDialog.test.ts. What
     the person agrees to SHALL be the unreadable files they were told about,
     never whatever cannot be read later.
     Live: PASS 2027-01-01 (not offered while the signer refuses; the
     folder, and data stored unencrypted, each after a second yes)
R49. WHEN the file server answers 404 or 410 for a file's bytes, twice some
     seconds apart, THE app SHALL say, in Preview, Edit, Download and File Info,
     "The contents of this file are no longer stored", and SHALL offer "Remove
     from list", which asks first and moves the file to Trash, never deletes it
     for good: a storage fault can look the same for hours, and the record holds
     the file's only key. Any other failure SHALL say to try again and SHALL NOT
     offer that. Test: fileKey.gone.test.ts; components/ContentsGone.test.ts.
     Live: NOT CHECKED
R50. WHEN a file's contents cannot be loaded THE editor SHALL say so and SHALL
     NOT accept typing or saving. (Before !287 it opened an empty page that Save
     made the current version.) Test: collaboration.failed-load.test.ts;
     components/EditorModal.failed-load.test.ts. Live: PASS
R51. DELETE /api/files/{sha256} SHALL answer 409 while a live old-shape record
     of the caller names those bytes (Trash and earlier versions included), or
     while the caller has sealed files, whose hashes the server cannot see; and
     503 when the records cannot be read in full. The header
     X-Stash-Record-Handled skips that check. Only `@cloistr/stash-core` SHALL
     send it: for a revoke, and in a sealed drive once it has read the records
     itself. A revoke SHALL send it only after the NEW record is published and
     read back, so a failure in between leaves the file under its new key and
     never a record without bytes. The header guards the person's own files
     against mistakes; it is not an access check.
     Test: internal/server/delete_listed_test.go; api.delete.test.ts.
     Live: PASS
R52. WHERE an old-shape file or folder names a parent folder that no longer exists (folder deletes
     before !284 left files so) THE app SHALL list it in My Files, and SHALL show
     a note once per account and browser: "N folders and files from deleted
     folders are back in My Files". Listing it SHALL publish nothing; the record changes only when
     the user acts on the file. It SHALL NOT do this while the folder list is
     incomplete (relay or signer unreachable, or unreadable items), when the
     folder may still exist. Test: state/driveSource.test.ts; components/StrandedNote.test.ts. Live: PASS 2026-12-31 (file and
     subfolder back in My Files and in the sidebar, both open, note said once)
R53. Editing a text file SHALL keep its byte-order mark and line endings, and a
     save without an edit SHALL write the same bytes. IF the file is not valid
     UTF-8 text THEN the editor SHALL refuse it, saying "This file uses a text
     encoding the editor cannot save safely", and offer Download.
     Test: collaboration.encoding.test.ts. Live: PASS
R54. A file that is not text SHALL be indexed for search by name only, and
     indexing SHALL NOT hold an upload at "Publishing". Test: search.binary.test.ts.
     Live: PASS (!288)

R55. THE app SHALL NOT delete stored bytes that another record of the same person
     still names, Trash and earlier versions included. Permanent delete, Empty
     Trash, Unpublish and Re-encrypt File SHALL read the records fresh from the
     relay first, and IF that read fails THEN they SHALL delete no bytes and say
     so. (Before !292 two unencrypted files with the same contents shared one
     fate, and Unpublish deleted an unencrypted original.)
     Test: blobUse.test.ts. Live: PASS (Unpublish kept the original; one of two
     identical files deleted for good, the other opened; the last one took its
     bytes with it; Empty Trash kept the bytes of a twin, 2026-12-31 on staging)
R56. "Encrypt old files" SHALL replace a file stored unencrypted with an encrypted
     copy, only when the user starts it; it SHALL NOT open by itself. The text and
     the button SHALL say that the original is removed. For each file it SHALL
     stop, changing nothing, unless the downloaded bytes hash to the file's
     sha256; and it SHALL remove the original only after the new record is read
     back from the relay. A file with earlier versions, those known only to this
     device included, SHALL be skipped unless the user chooses it. Tags SHALL be
     carried over; shares and a public link that stop working SHALL be named
     before it starts. The new copy SHALL be downloaded and
     opened first. A file whose public address is in use SHALL be named and left
     out unless chosen. (Switched off in !292, back in !301.) Test:
     sharing.revoke-incomplete.test.ts; components/EncryptOldFilesModal.test.ts. Live: PASS
     2026-12-31 (7 files: 4 encrypted and opened; versioned, public and wrong-bytes
     ones left out; Chromium only)
R57. WHEN a file with earlier versions is re-encrypted THE app SHALL say how many
     there are and that they will be removed too, with Cancel, and SHALL delete
     their bytes with the old copy. Tags SHALL be carried over. (Before !291 the
     versions vanished unsaid and their bytes stayed under the old key.)
     Test: sharing.revoke-incomplete.test.ts. Live: PASS

### Added 2027-01-01

R58. `/#file=<sha256>` SHALL open the preview of that file of the signed-in
     person, also when an earlier version has the hash, and SHALL say so when the
     file is not in their Stash or is in Trash. The hash SHALL stand behind the
     '#', where no server sees it. Test: state/fileLink.test.ts. Live: PASS
R59. `/embed/files` SHALL show the signed-in person's files inside the apps on the
     server's list and nowhere else: folders and files, or with `view=recent` only
     the newest, each opening in Stash, in the person's light or dark theme. It
     SHALL hand over only what the person picks. An extension SHALL be asked only
     on a click. Contract: docs/embed.md. Test: embed/protocol.test.ts;
     embed/EmbedView.test.ts; internal/server/runtimeconfig_test.go. Live: PASS
     (password and extension; Space itself does not use it yet)
R60. THE server's log lines SHALL hold no file or folder name, no whole hash, key
     or id, no recipient, token, password or e-mail address, and no whole internet
     address, error texts of others included. Test: internal/logsafe;
     internal/server/log_ids_test.go; lognames_test.go. Live: NOT CHECKED (next
     release)

### Asked for, not built (no requirement yet; each needs its own signed spec)

- Re-encrypt File re-encrypts the earlier versions too, instead of removing them
  (R57).
- File names, sizes, types and folders hidden from the relay (STASH-S06;
  `specs/drive-interop-phase1`, operator-signed 2026-10-16): partly shipped.
- Real-time collaborative editing (STASH-S01): editor is single-user today.
- Offline mode with queued uploads (STASH-S02), relay preferences screen
  (STASH-S03), password links and download limits (STASH-S04), filters by
  type/date/size (STASH-S05), keep-N-versions and a 30-day Trash purge (STASH-S10).
- Pages files stored as Stash files and counted in the quota (operator,
  cloistr-orchestrator log).
- Desktop and mobile apps (STASH-S09): on hold.
- LATER, not built: a public link that really ends on a date. (1) The owner's
  drive keeps, sealed, a list of links per file with the date. (2) A dated link
  names a random id, not the file's hash; Stash's server holds id, hash and
  date, and answers 410 after the date. (3) The file server still gives the
  bytes to whoever knows the hash, so the date closes a door and changes no
  lock. (4) So the owner's Stash re-encrypts the file at the next opening after
  the date and shares it again with the people who had it. (5) The dialog
  promises only: "Closed on that date; anyone who saved the address can still
  open it until you next open Stash".
