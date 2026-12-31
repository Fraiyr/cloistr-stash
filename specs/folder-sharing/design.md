# Sharing a folder: design (draft, follows the requirements' signature)

## What exists

- `Sharing.shareFolder` sends the folder's own key to one person (kind 30080,
  encrypted). `listSharedFolder` and `SharedFolderView` read one level with it.
- A folder key opens: in a sealed drive, the folder's ring, and through it every
  file key and subfolder key below; in an old-shape drive, the `wk` entries on
  the folder event and, for files from before wrapped keys, everything derived
  from the folder key.
- `Sharing.replaceWithNewCopy` + `completeRevoke` give one file a new key and new
  data, resumable, original last (R56, R57, audited 2026-12-31).

## Gaps measured in the code (2026-12-31)

1. Old-shape subfolders are not reachable: their keys are wrapped to the owner
   only (drive.ts, addLegacyLevel). F3 fails.
2. `moveFile` on an old-shape file writes no `wk` entry on the target folder and
   leaves the old one on the source (operations.ts, relocateFile). F4 and F5
   fail. Only upload and re-encrypt write `wk`.
3. A file a wrapped key was never written for (moved, or older) is invisible to
   the person, without a word. F3 fails.
4. Nothing rotates a folder key. F8 to F12 have no code.

## Approach

- **Reachability first.** One function, `makeReachable(folder)`, writes the
  missing entries: `wk` for files, and the same kind of entry for subfolder keys.
  Share calls it before it sends the key; move, copy and restore call it for the
  one item. It returns what it could not reach (F3).
- **Rotation.** New random keys for the folder and all folders below it, written
  to the owner's copies first (key tag, or rings), then the new key goes to the
  people who stay, then each file goes through `replaceWithNewCopy`.
- **State.** The job must be seen on another device (F12), so it is a record of
  the owner's, encrypted to the owner: folder, removed people, files left. It is
  written before the first change and withdrawn last. localStorage alone, as
  `PendingRevoke` uses, is not enough here.
- **Two devices at once.** The job record names the device that runs it, with a
  time; another one offers Retry only when that is ten minutes old.
- **Cost.** Every file is downloaded and uploaded once, one after another. The
  dialog says the total size; a tab closed meanwhile stops it and it goes on
  later.

## Open until the build

- Whether an old-shape folder should become sealed when it is first shared. It
  would drop gaps 1 to 3 at once, but it moves part of a drive to the new shape,
  which `drive-interop-phase1` does for a whole drive only.
