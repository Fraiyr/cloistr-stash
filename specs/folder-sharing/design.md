Status: DESIGN DRAFT
Owner: cloistr-stash
Tier: none
Signed-requirements:
Signed-design:

# Sharing a folder: design

Second version, after cloistr-audit's review of 2026-12-31 (eight points, A1 to A8
below). Not built. The heart is F8 (the others keep access), F10 (nothing new
readable from the switch on) and F12 (never done while something is still open).

## What it stands on

- **Sealed drives only** (F18). Measured on production 2026-12-31: 0 sealed
  drives, 30 old-shape ones, the largest with 12 files. The sealing step
  (drive-interop-phase1 T6) is not built, and may not run before Space shows files
  through the Stash embed; Space's live version still lists them itself, and would
  show an empty drive. So the order is: Space's view, sealing, this.
- A folder's key opens its **ring**; the ring holds the key of every file and
  subfolder in it. The ring's `d` is made from the folder's key, so a new key means
  a new ring beside the old one.
- `Sharing.shareFolder` sends the folder's key to one person: kind 30080,
  replaceable by its `d`, read each time they open the folder.
- `replaceWithNewCopy` and `completeRevoke` give one file a new id, key and data,
  resumable, the original last (audited 2026-12-31).

## Two records of the owner

Both are sealed under a key made from the root key, never by the signer: NIP-44 ends
at 65,535 bytes, about a thousand files (A6). Their `d` is made from the root key
too, so every device finds them and the relay cannot tell what they are.

- **Share list**, one per shared folder: people, since when (F7), and `left`: the
  files that were moved out and are still open to them (A3), with the people they
  are open to. It is written BEFORE the move. A file leaves it when it is
  re-encrypted or deleted for good.
- **Job**, one per stop: a head (folders with old and new keys, people removed and
  staying, the step reached) and `open`, the files a removed person can still open,
  in portions of 500. A portion is rewritten when files in it are done. Test: 5,000
  files.

## Stop sharing

`stopSharing(folder, removed[])`. Refused while a job is open for this folder, one
above it or one inside it (F8a, A5). Every step may be done twice with the same
result: the clocks of two devices differ, so the lock by time only saves work, it
protects nothing.

0. **Job**, written and read back. If that fails, nothing has started. `open` is
   every file in the folder at any depth, Trash included, and those in `left` for a
   removed person.
1. **New rings, unlinked.** For the folder and all below it: a new random key, a new
   folder record and a new ring. Nothing points to them yet. A subfolder the removed
   person keeps by a share of their own (they were asked, F8) keeps its key, and its
   files are not in `open`.
2. **Those who stay get both keys** (A1), old and new, in their one share record:
   people of this folder, and people with a share of a subfolder (A2). They try the
   new key first. The new key in their hands harms nobody. From here on they can
   open the folder whatever happens next.
3. **The removed person's share records are withdrawn**: of the folder, of files
   inside, and of the subfolders they agreed to end.
4. **The switch**: one write to the parent's ring replaces the folder's entry. It
   switches the folder and everything below it at once.
5. **The old rings are closed**, each replaced by `{closed: true}`. Not deleted: a
   device that finds no ring starts a new one, readable for the removed person.
6. **First look** (below), at least 60 s after the last ring was closed.
7. **Those who stay get the new key only.**
8. **Files, one after another**: `replaceWithNewCopy` into the folder where the file
   is now. Shares of that file to people who stay are reissued with the new key
   before the old record goes. Then it leaves `open` (or `left`).
9. **Last look.** If it finds anything, back to 8. Then, and only then, done; the
   job is withdrawn.

### The look (A4)

Rings and folder records are replaced whole, and the last write wins. A second
device that read the old version may write a moment after the switch. So the look
reads everything afresh from the relay and checks:

- the parent's ring names the job's new key for the folder, and each new ring names
  the new key of its subfolders; else that entry is written again;
- every old ring is still closed; if a device wrote over it, what it added is put
  into the new ring and into `open`, and the old ring is closed again. Without this
  the file would also be lost from the owner's own list.

60 s is enough: a write reads the ring first and is given up after 15 s, so one that
began before the closing has landed or failed by then; one that begins later reads
the closed ring and refuses.

### The owner's other devices

- **Any version of the app** refuses a closed ring: `openRing` reads `f`, `c` and
  `t`, which are not there, and fails, so the write that asked for it stops (A7).
  Tried with the present code on 2026-12-31: refused, no key published. The build
  runs the released version of the day against a closed ring.
- **What such a refusal leaves behind**: `addFile` publishes the file's record before
  the ring, so the owner has a record in no ring, readable by its owner envelope
  only. No other person ever got its key. The look puts it into the new ring.
- **From this version on**, after each ring write a device checks the way down from
  the root ring: is the ring it wrote to still the one its parent names? If not, it
  puts the file into the new ring with a NEW key, not the one it just used.

### Where it can stop

| Stopped after | The removed person can open | Those who stay | Going on |
|---|---|---|---|
| 0 the job | all, and what is added | all | 1 |
| 1 new rings | the same | all | 1 again for what is missing |
| 2 some have both keys | the same | all, by either key | 2 |
| 3 records withdrawn | the same if they kept the key | all | 4 |
| 4 the switch | the old files; and what a device with an old view still adds | all | 5 |
| 5 some rings closed | the same, only in rings not closed | all | 5, then the look |
| 6 the look | the old files only | all | 7 |
| 7 some have the new key only | the old files only | all | 7 |
| 8 n files done | the files left in `open` | all | the next file |
| 8 a new copy is there, its original not yet removed | that file and all in `open` | all | `retryRevoke` for it |
| 8 shares of a file reissued, its old record still there | that file and all in `open` | the file twice, both open | `retryRevoke` for it |
| 9 done, but the job not withdrawn | nothing | all | a look; if it finds nothing it reads as done, and the job goes |

In no row does a file lose its only readable copy, and in none does somebody who
stays lose access.

### F12: never done too early

"Done" rests on the last look, not on `open` alone and not on the progress on the
screen. Every device of the owner finds the job on load and shows, on the folder and
in Manage access: "Alice can still open 12 files in this folder", with Retry. If the
job cannot be read, it says that it could not check. A file that cannot be read stays
in `open` (F13): "Alice may still open 1 file that Stash cannot read", with "Delete
it" as the way out.

## Moving out of a shared folder (A3)

- **A file**: written into `left` first, then moved. The offer to re-encrypt it
  (F5) takes it out again.
- **A subfolder**: always steps 1, 2, 4, 5 and 6 for it and all below it, with
  nobody removed: nobody of the shared folder gets the new key, people with a share
  of their own do. Its files go into `left`. No data is uploaded, so it takes
  seconds; it runs under a job of its own, so it can be finished later.

## What the person sees

`listSharedFolder` asks for the records its ring names by `d`, no longer by `q`: `q`
is made from the folder's key, and republishing every record for it would be the
slowest part of all. With two keys in the share record, the new one is tried first.
Once their record is withdrawn, a removed person's Shared view
says "This folder is no longer shared with you".

## The dialogs

- Sharing in an old-shape drive: "To share folders, your Stash has to be sealed
  first", with what sealing does and the button for it.
- Before stopping (F9): files and total size, earlier versions that go, the people
  who stay, public links and public addresses of files inside that end, shares of
  subfolders the person has as well.
- A folder above that is shared with the same person (F14): named first.
- A job still open: "Finish 'Stop sharing Photos with Alice' first", with Retry.

## Not solved, and said

- What a person downloaded or copied stays with them.
- The relay sees the kind 30080 records: which keys share something, and when.
- A removed person who kept the old key can tell by `q` which sealed records of the
  folder are not replaced yet, and when they are. Names stay hidden.
- The old data of a file stays in the store 14 days more, not for download. The
  dialog says so in one line.
- A large folder on a slow line can take hours, and only while a Stash tab is open.
- A ring with several thousand files can exceed the relay's size limit. That limit
  exists today for uploads; it is measured before the build, and a ring in portions
  is its own change to the format if it is needed.

New folder keys travel in NIP-44 only. `docs/reference.md` still says NIP-04 for
kind 30080; corrected with the build.

## Order of building

1. Space shows files through the embed (cloistr-space); sealing (T6), its own spec
   text and review.
2. Rings: closed ones refused with words, the check of the way down, `left`.
3. `stopSharing` in `@cloistr/stash-core`, headless: a test for every row, 5,000
   files in `open`, and, the one that matters most, two devices writing during the
   switch.
4. The dialogs and Share on folders. Share ships only together with stopping.
5. Two accounts and two devices in a browser on staging, stopped at every row.

## Question for audit

Those who stay hold both keys from step 2 to step 7. Is it right to withdraw the
removed person's records (3) before the switch (4), so that a stop between them
leaves a person without a record who still holds a working key? It reads as
"stopped" to them earlier than it is true; the owner's screen does not.
