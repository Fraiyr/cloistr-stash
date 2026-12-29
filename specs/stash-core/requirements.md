Status: REQUIREMENTS DRAFT
Owner: cloistr-stash
Tier: none
Signed-requirements:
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
`{walk:<step>}` names the step of the live walk that checked the line.

### Signing in

R7.  WHEN a signed-out visitor opens / THE app SHALL show the Stash landing
     page with a Sign In button, never a signer error (STASH-02).
     Test: tests/smoke/signed-out-page.js. Live: {walk:signed-out landing}
R8.  WHEN a user signs in with a browser extension, a remote signer or a
     Cloistr username and password THE app SHALL show their file list
     (STASH-01). Test: GAP (no UI test; server side TestAuthStatusEndpointNoAuth).
     Live: {walk:sign in (owner)}
R9.  WHEN the user signs out or switches account THE app SHALL drop the
     previous account's files, keys and views from the page.
     Test: authBridge.switch.test.ts; state/account-switch.test.ts. Live: NOT CHECKED

### File list

R10. THE file list SHALL offer list and grid views, sort by name, date or
     size (remembered between visits), and breadcrumbs plus a folder tree
     (STASH-06, STASH-14). Test: FileBrowser.features.test.ts (source checks
     only); GAP for a rendered test. Live: {walk:open folder and breadcrumbs}
R11. THE chosen list or grid view SHALL be remembered between visits.
     Test: GAP (today it resets to list). Live: NOT CHECKED
R12. Loading, empty, and could-not-reach-the-relay SHALL look different:
     "Loading…", the view's empty message, and a plain-words error with a
     Retry button. Test: state/driveSource.test.ts :: "fails loudly when the
     relay does not answer"; GAP for the Retry button and on-screen states.
     Live: {walk:could-not-reach relay looks different from empty}
R13. WHEN a single action (rename, move, delete, share) fails THE app SHALL
     say so in a toast naming the action, and SHALL keep the file list on
     screen. Test: GAP (today the error text replaces the whole list).
     Live: NOT CHECKED
R14. Right-click, long-press and the ⋮ button SHALL open the same menu on list
     rows, grid tiles and folders (STASH-17). Test: FileBrowser.contextmenu.test.ts
     (source checks). Live: {walk:rename file}

### Upload and download

R15. Upload by button or drag-and-drop SHALL encrypt in the browser before
     anything leaves it, and the new file SHALL appear in the list (STASH-03).
     Test: upload.wrapped-always.test.ts; api.upload.test.ts :: "never sends
     the real file name". Live: {walk:upload text, markdown, image}
R16. WHILE an upload runs THE uploads panel SHALL show each file and its
     state. Test: UploadBar.panel.test.ts. Live: {walk:upload progress shown}
R17. THE uploads panel SHALL show a percentage for files over 1 MB and SHALL
     offer Cancel for an upload that has not finished. Test: GAP (progress is
     computed but not shown; no cancel exists). Live: NOT CHECKED
R18. Files over 10 MB SHALL upload and download in encrypted chunks, and the
     download SHALL be byte-identical to the upload (STASH-04).
     Test: crypto.test.ts :: "encryptFile routes large input through the
     chunked path"; keys.blossom-e2e. Live: {walk:upload large file (12 MB, chunked)};
     {walk:download large file matches}
R19. Dropping a folder SHALL upload it with its structure (STASH-05).
     Test: FileBrowser.features.test.ts (source check). Live: NOT CHECKED
R20. THE file menu SHALL offer Download. Test: GAP (download exists only in
     Info and the d shortcut). Live: {walk:file menu offers Download}

### Folders, move, rename, delete

R21. THE user SHALL create a folder from New, the N key or the app menu, and
     open it (STASH-07). Test: NewButton.test.ts :: "still offers a new
     folder"; sealed-wiring.test.ts. Live: {walk:create folder}
R22. Rename SHALL change the shown name, and it SHALL survive a reload.
     Test: operations.file-edit.test.ts. Live: {walk:rename file}; {walk:rename survives reload}
R23. Move to… and the selection toolbar SHALL move one or many files into
     another folder; Copy to… SHALL duplicate one (STASH-16).
     Test: operations.file-edit.test.ts; SelectionToolbar.bulk-move.test.ts
     (source check). Live: {walk:move file into folder}
R24. Delete SHALL send a file to Trash; Trash SHALL offer Restore, Delete
     permanently and Empty Trash, and permanent delete SHALL remove the blob
     (STASH-11). Test: operations.file-edit.test.ts :: trash, restore;
     operations.permanent-delete.test.ts; empty-trash-blobs.test.ts.
     Live: {walk:delete to Trash, restore}; {walk:cleanup: delete everything created}
R25. WHEN the user deletes a folder THE confirm box SHALL say whether its
     contents go to Trash or are removed for good, and the app SHALL do what
     it said. Test: GAP. Live: NOT CHECKED

### Previews

R26. Preview SHALL show images, text and code, markdown (rendered, with any
     embedded script stripped), PDF, video and audio, and say in plain words
     when a type cannot be previewed (STASH-09). Test: PreviewModal.sanitize.test.ts
     (markdown only); GAP for the other types. Live: {walk:preview text};
     {walk:preview markdown (rendered, sanitised)}; {walk:preview image};
     {walk:preview unsupported type}
R27. Edit on a text file SHALL save a new version, and a download straight
     after SHALL have the edit (STASH-10). Test: operations.account-fence.test.ts
     :: "collaborative save after a switch". Live: NOT CHECKED

### Search

R28. Search SHALL find my files by name and list only matches (STASH-15).
     Test: GAP. Live: {walk:search by name}
R29. Search SHALL find a file by words inside it, including files uploaded
     from another device or before this browser was used. Test: GAP (the index
     is filled only by uploads on this device; nothing rebuilds it).
     Live: {walk:search by words inside a file}
R30. A search with no matches SHALL say so, and a search that failed SHALL
     say it failed, not "No matches". Test: GAP.
     Live: {walk:search no results message}

### Sharing between accounts

R31. Share SHALL send a file to another account by npub or hex key, with an
     expiry of 1, 7, 30, 90 days or never (STASH-18). Test: sharing.file-author.test.ts;
     sharing.privacy.test.ts; recipient decoding in sharing.recipient tests.
     Live: {walk:share file with another account}
R32. THE recipient's Shared view SHALL list the file, Download SHALL decrypt
     it, and Accept SHALL be remembered after a reload (STASH-19).
     Test: sharing.receive.test.ts; NotificationsModal.accept.test.ts.
     Live: {walk:recipient sees and downloads shared file};
     {walk:recipient accepts share, remembered after reload}
R33. THE folder menu SHALL offer Share, and the recipient SHALL open the
     shared folder and download its files (STASH-43). Test: sharing.folder-verified.test.ts
     and SharedFolderView.test.ts for the library and the recipient side; GAP
     for the owner's UI (no Share on folders today).
     Live: {walk:share folder; recipient opens it}
R34. Manage Shares SHALL list a file's recipients and revoke them (STASH-21).
     Test: sharing.revoke-wrapped.test.ts; revokeStatus.test.ts. Live: NOT CHECKED
R35. A public link SHALL open and decrypt for anyone signed out (STASH-22).
     Test: publicLink.test.ts; internal/server/publiclink_test.go.
     Live: {walk:public link opens signed out}

### Other views

R36. Star SHALL add a file to Starred; Recent SHALL list recent files
     (STASH-12). Test: state/recent.test.ts; state/account-switch.test.ts.
     Live: {walk:star and Starred view}; {walk:Recent view lists new uploads}
R37. Version History SHALL list earlier versions and restore one (STASH-25).
     Test: versioning.original.test.ts; versioning.preserve.test.ts. Live: NOT CHECKED
R38. Key Backup SHALL download an encrypted backup that a fresh browser can
     restore (STASH-30). Test: keys.backup.test.ts. Live: NOT CHECKED

### Usability

R39. At 390 px the page SHALL not scroll sideways and the sidebar SHALL be a
     drawer behind one toggle in the header (STASH-35; operator, go-live
     tracker: "On mobile it's still not in the header like it's supposed to
     be"). Test: mobile-toggle.test.ts (source checks).
     Live: {walk:phone 390: no sideways scroll, drawer sidebar}
R40. At 1400 px the page SHALL not scroll sideways. Test: GAP.
     Live: {walk:desktop 1400: no sideways scroll}
R41. Errors SHALL be in plain words that name what failed, never a raw
     exception string. Test: GAP. Live: {walk:console errors during owner walk}
R42. Anything the UI can do with files, a key-holding script SHALL be able to
     do through `@cloistr/stash-core` without a browser (operator directive,
     cloistr-orchestrator log: "our fleet has all capabilities that a human
     would"). Test: scripts/node-proof.mjs; api.headless tests. Live: NOT CHECKED

### Asked for, not built (no requirement yet; each needs its own signed spec)

- File names, sizes, types and folders hidden from the relay (STASH-S06;
  `specs/drive-interop-phase1`, operator-signed 2026-10-16): partly shipped.
- Real-time collaborative editing (STASH-S01): editor is single-user today.
- Offline mode with queued uploads (STASH-S02), relay preferences screen
  (STASH-S03), password links and download limits (STASH-S04), filters by
  type/date/size (STASH-S05), keep-N-versions and a 30-day Trash purge (STASH-S10).
- Pages files stored as Stash files and counted in the quota (operator,
  cloistr-orchestrator log).
- Desktop and mobile apps (STASH-S09): on hold.
