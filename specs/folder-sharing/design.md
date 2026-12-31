Status: REQUIREMENTS SIGNED
Owner: cloistr-stash
Tier: none
Signed-requirements: cloistr-orchestrator 2026-12-31 bfb6bd48af2f096eb59a120e80ad17739cb4d17a50f34759440517596f0d1300
Signed-design:

# Sharing a folder: design

For cloistr-audit before anything is built. The heart is F8 (the others keep
access), F10 (nothing new readable from the first step on) and F12 (never done
while something is still open).

## What exists

- `Sharing.shareFolder` sends the folder's key to one person: kind 30080,
  encrypted to them, replaceable by its `d`. The recipient decrypts the key from
  that record each time they open the folder (`sharedFolderKey`).
- Sealed drive: the folder key opens the folder's ring; the ring holds the key of
  every file and subfolder in it. Old-shape drive: the folder event holds its own
  key, encrypted to the owner (`key` tag), and per file a key wrapped under the
  folder key (`wk` tag). Files from before wrapped keys have neither `owner_key`
  nor `wk`; their key is derived from the folder key.
- `replaceWithNewCopy` and `completeRevoke` give one file a new id, key and data,
  resumable, the original last (audited 2026-12-31).

## Gaps in the code today

1. Old-shape subfolders cannot be reached: their keys are wrapped to the owner only.
2. Moving an old-shape file writes no `wk` on the target folder and leaves the old
   one on the source.
3. A file without a `wk` is left out of the person's list without a word.
4. Files derived from the folder key would be lost to the owner by a rotation.
5. `addWrappedKeyToFolder` reads the folder event, changes it and publishes it
   without reading back: two uploads at once can lose an entry.
6. Nothing rotates a folder key, and re-encrypting a file ends every share of that
   file, also those of people who should stay.

## Step 1: everything in a shared folder has its own key, reachable from the folder

`makeReachable(folder)`, for the folder and all below it:

- Old-shape file without `owner_key`: its present key is wrapped to the owner and
  under the folder key. One record, no upload; `moveFile` does the first half
  today. After this no file depends on a folder key by derivation, which removes
  gap 4 before any rotation can happen.
- Old-shape file without `wk`: added.
- Old-shape subfolder: new tag `['fk', subfolderId, envelope]` on the parent, the
  subfolder's key wrapped under the parent's. `addLegacyLevel` lists it.
- Sealed: nothing to do, the rings hold it.

It returns the items it could not reach. Share runs it before it sends a key and
names them (F3). Move, copy, restore, upload and new subfolder run it for the one
item, and moving out removes the entry at the source (F4, F5). Every change of an
old-shape folder event goes through `editOwnEvent` with a read-back, which closes
gap 5.

## Step 2: stop sharing

Everything below is one function, `stopSharing(folder, removed[])`. Fixed before
the first write: the folder and all folders below it, the people who stay, the
files in them (Trash included), and a new random key for each folder.

0. **Job record**, encrypted to the owner, written and read back. If that fails,
   nothing has started. It holds: folder ids with old and new keys, removed and
   staying people, and `open`: the ids of all files whose key a removed person
   holds.
1. **Rotate, deepest folder first, the shared folder last.**
   - Sealed: publish the new ring and folder record under the new key, unlinked;
     then one write to the parent ring replaces the folder's entry. That write is
     the switch for the folder and all below it.
   - Old shape: one new version of the folder event with the new key, its `wk` and
     `fk` entries wrapped under it. Each is its own switch; the subfolders go
     first, so the parent never leads to an old key.
2. **Staying people**: their share record is replaced, same `d`, with the new key.
   **Removed people**: their share record is withdrawn, and so are separate shares
   of files inside, to them.
3. Sealed: the old rings are replaced by a closed one, `{closed: true}`, not
   deleted. A device of the owner that still holds the old key reads it before it
   writes and refuses with "reload"; a deleted ring would let it start a new one
   that the removed person can read.
4. **Files, one after another**, each in `open`: `replaceWithNewCopy` into the
   folder where it is now. Shares of that file to people who stay are reissued with
   the new key before the old record goes. Then its id leaves `open`.
5. `open` is empty: the job record is withdrawn. Only now does the app say done.

### F10: nothing new for a removed person

A file added after step 1 is wrapped under a key they never had. One added before
is in `open`, because step 1 reads each folder again just before its switch and
puts what it finds into the job first. Between two folders' switches a file can
still be added to one not yet switched; the same rule covers it. An owner's device
with stale keys: old shape takes the key from the event's `key` tag on every write
(it does today); sealed is stopped by the closed ring.

### F8: the others keep access

Between a switch and their new share record, a few seconds, a staying person cannot
open the folder. `SharedFolderView` reads the share record again once when a key
does not fit, and says "The owner is changing this folder, try again in a minute"
instead of an error. After step 2 they see all files, also those not yet
re-encrypted: old shape through the rewrapped `wk`, sealed through the new ring.

A sealed file's record names its folder by `q`, made from the folder key.
Republishing thousands of records only for that would be the slowest part of all,
so `listSharedFolder` asks for the records its ring names by `d`, and no longer
relies on `q`. A staying person needs that version of Stash; the web app updates
itself.

### F12: never done too early

- `open` in the job record is the truth, not the progress on the screen. A file
  moved to another folder meanwhile is still in it. One deleted for good leaves it.
  One in Trash stays in it.
- The record sits under a `d` made from the root key, so every device of the owner
  finds it on load and shows, on the folder and in Manage access: "Alice can still
  open 12 files in this folder", with Retry. If the record cannot be read, it says
  that it could not check, not that all is well.
- A file that cannot be read stays in `open` (F13): "Alice may still open 1 file
  that Stash cannot read", with "Delete it" as the way out.
- One device works at a time: the job names it, with a time renewed before each
  file. Another offers Retry when that is ten minutes old, and reads the record
  again before each file.

### Where it can stop

| Stopped after | The removed person can open | Going on |
|---|---|---|
| the job record | all they could, and files added until the switch | step 1 |
| some folders switched | old files in all, new ones only in folders not switched | the rest of step 1 |
| all switched | the old files only | step 2 |
| staying people half done | the old files only | the rest; some staying people have no access meanwhile |
| n files done | the files left in `open` | the next file |
| a file's new copy is there, its original not yet removed | that file and all left in `open` | `retryRevoke` for it |

In none of these does a file lose its only readable copy; that is the audited order
of `replaceWithNewCopy`.

## The dialogs

Before stopping (F9): files and total size, earlier versions that go, the people
who stay, and the public links and public addresses of files inside that end. The
last two are not in F9, but true here in the same way as in R56.

A folder above that is shared with the same person (F14): named first, with "Stop
sharing that one".

## Not solved, and said

- What a person downloaded or copied stays with them.
- The relay sees the kind 30080 records: which keys share something, and when,
  never what. The same as for files.
- A large folder on a slow line can take hours; it goes on only while a Stash tab
  is open.
- A folder event with several thousand files can exceed the relay's size limit.
  That limit exists today for uploads; to be measured before the build.

## Order of building

1. Step 1 with moves and read-backs, no share button. Useful alone.
2. `stopSharing` in `@cloistr/stash-core`, headless, with a test for every row of
   the table, for both kinds of drive.
3. The dialogs and Share on folders. Share ships only together with stopping.
4. Two accounts and two devices in a browser on staging, stopped at every row.

## Questions for audit

1. Is the closed ring right, or should the owner's writes check the way down from
   the root ring instead?
2. Old shape has one switch per folder. Is the short time in which an upload can
   land in a subfolder not yet switched well enough covered by putting it into
   `open`?
3. Should an old-shape folder be sealed when it is first shared? It would remove
   gaps 1 to 5, but it splits a drive between two shapes.
