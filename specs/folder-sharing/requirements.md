Status: DESIGN SIGNED
Owner: cloistr-stash
Tier: none
Signed-requirements: cloistr-orchestrator 2027-01-01 d58aaf4c3c4f4c96a5f127f1a2cf494806318a129ac2ae4676ad5ba7cef6bef9
Signed-design: cloistr-orchestrator 2027-01-01 cad6dc7d89a2bf4a513e95cdf7d8861b15955ed5d1409a2f230c9ab0ae9de276

# Sharing a folder: requirements

Why this is its own spec: Share on folders was built in stash !268 and taken
out before release (cloistr-audit and cloistr-orchestrator, 2026-12-29), because
access to a shared folder could not be taken back. The operator confirmed that
no folder was ever shared, so no old share needs handling. R33 of
`specs/stash-core` is met by this spec.

Words: the **owner** shares; a **person** is one the folder is shared with. "In
the folder" means at any depth.

## Sharing

F1. THE folder menu SHALL offer "Share with a person…", which takes one npub or
    hex key. Only the owner of a folder SHALL be able to share it.
F2. Before it shares, THE dialog SHALL say: "They can open every file in this
    folder and its subfolders, also files you add later, until you stop
    sharing. What they download stays with them." It SHALL give the number of
    files and subfolders.
F3. A person SHALL see and open every file the owner sees in the folder. IF a
    file cannot be made readable for them THEN it SHALL be named before
    sharing, with the choice to share without it or to cancel.
F4. A file uploaded, copied, moved or restored into a shared folder SHALL be
    readable for its people, and THE app SHALL say so where a file enters it by
    a move: "N people can open files in this folder."
F5. WHEN a file or subfolder is moved out of a shared folder THE app SHALL say
    that these people can still open it, and SHALL offer to re-encrypt it.
    Saying no SHALL move a file all the same, and the app SHALL remember that it
    is still open to them: Manage access SHALL name it, and stopping SHALL count
    and re-encrypt it (F12). A SUBFOLDER moved out SHALL always get new keys, for
    itself and all below it, so that nothing added to it later is readable for
    them. People who had it only through the shared folder lose it by the move:
    the app SHALL name them first, and offer to share the subfolder with them.
F6. A person SHALL only read: view and download. They SHALL NOT add, change or
    delete anything.

## Seeing who has access

F7. A shared folder SHALL be marked in the list and the tree. "Manage access…"
    on it SHALL list each person and since when, and on a file or folder inside
    it SHALL name the shared folder it is open through.

## Stopping

F8. THE owner SHALL be able to stop sharing with one person or with everybody.
    With one person removed, the others SHALL keep access without doing
    anything, at every moment, also when it stops partway and the owner comes
    back weeks later. This holds for people with a share of a subfolder too. IF
    the removed person also has a share of their own of a subfolder THEN the app
    SHALL ask whether that ends as well.
F8a. WHILE stopping is not finished, THE app SHALL NOT start another removal or
    a new share for the same folder, one above it or one inside it, and SHALL say
    which one has to be finished first.
F9. Before it starts, THE app SHALL say how many files it has to re-encrypt and
    their total size, how many earlier versions are removed, and that copies
    the person already downloaded stay readable. Cancel SHALL change nothing.
F10. Once the new folder keys are in use, no file added to the folder SHALL be
     readable for a removed person; the new keys, for the folder and every subfolder,
     come before any file is re-encrypted. A file added in the moments before, or by
     a device that has not seen the change, SHALL count as one they can still open
     and be re-encrypted like the others (F12). They SHALL NOT read "no longer
     shared" before the new keys are in use.
F11. Each file in the folder SHALL get a new key and new stored data. Its old
     data SHALL be removed only after its new record is read back and its new
     copy has been opened, as for "Encrypt old files" (R56).
F12. IF it stops partway THEN the app SHALL say so until it is finished, also
     after a reload and on another device: how many files the removed person can
     still open, with Retry. It SHALL NOT read as done, and Retry SHALL go on
     where it stopped.
F12a. IF one of the owner's shares can never be read (damaged, or another app's
     under the same kind) THEN stopping SHALL name it and SHALL offer to withdraw
     it. Without that, every stop would stay unfinished for good. It SHALL NOT
     offer this while the signer does not answer. (Added 2027-01-01, cloistr-audit.)
F12b. WHILE one of the owner's devices is finishing a stop, another one SHALL say so
     and SHALL wait instead of starting beside it; once the first is gone it SHALL
     offer Retry. However many devices go on with a stop, each file SHALL be there
     once at the end, unless its contents were changed meanwhile: then both stay, and
     the app SHALL say so. (Added 2027-01-02.)
F13. IF a file in the folder cannot be read THEN stopping SHALL go on for the
     others and SHALL count that file as one the person may still open.
F14. IF the folder is also open to the person through a folder above it THEN the
     app SHALL say so, and SHALL offer to stop sharing that one.

F21. A folder that is shared, that holds a shared folder, or from which files
     were moved out that somebody can still open, SHALL NOT be deleted, nor one
     whose sharing is being stopped, nor any folder inside it. THE app SHALL say
     so, and SHALL offer to stop sharing it first, or to finish the stop. With the
     folder gone, nobody could tell any more who can still open its files; one
     deleted during the stop would come back, empty. (Added 2027-01-01, the
     folders inside 2027-01-02; cloistr-orchestrator agreed.)

## What the person sees

F15. THE person's Shared view SHALL list the folder with the owner's address or
     key, and open it as today (SharedFolderView). After the owner stopped, it
     SHALL say "This folder is no longer shared with you", not an error.

## What "Expires" says

F16. A folder share SHALL NOT offer Expires: the date removes the share record
     from the relay and nothing else, and a person who accepted it keeps the
     key.
F17. For the same reason the FILE share dialog SHALL say under Expires: "After
     this date the share is gone from their list. If they accepted it before,
     they can still open the file until you re-encrypt it."

## Sealed drives only, and without a browser

F18. Folders SHALL be shared only in a sealed drive (decided by
     cloistr-orchestrator, 2026-12-31). In an old-shape drive "Share with a
     person…" on a folder SHALL say that the Stash has to be sealed first, and
     offer that; it SHALL share nothing before the whole drive is sealed. This
     needs the sealing step (drive-interop-phase1 T6), which does not exist yet.
     Until it does, an old-shape drive SHALL NOT show the entry at all: the dialog
     could only refuse. (Added 2027-01-01.)
F19. Everything the app does here SHALL be a function of `@cloistr/stash-core`
     that a key-holding session can call without a browser.
F20. Nothing here SHALL put a file or folder name on the relay in the clear for
     a sealed item.

## Decisions taken as defaults, to confirm with the signature

- D1. Earlier versions are removed when sharing stops, as in Re-encrypt File
  (R57); they are not re-encrypted.
- D2. Moving a file out does not re-encrypt it by itself (F5): it can be large,
  and the person may keep it on purpose.
- D3. No Expires for folders (F16), rather than an app that stops the sharing
  when the owner next opens it: a date that works only if the owner comes back
  is a promise Stash cannot keep.
- D4. No writing for others (F6). Shared writing needs a key per writer and is
  another spec.
