Status: DESIGN SIGNED
Owner: cloistr-stash
Tier: none
Signed-requirements: cloistr-orchestrator 2027-01-01 d58aaf4c3c4f4c96a5f127f1a2cf494806318a129ac2ae4676ad5ba7cef6bef9
Signed-design: cloistr-orchestrator 2027-01-01 cad6dc7d89a2bf4a513e95cdf7d8861b15955ed5d1409a2f230c9ab0ae9de276

# Sharing a folder: design

Third version, after cloistr-audit's two reviews of 2026-12-31 (eight points, A1 to
A8 below; then B1, B2 and the order of steps 3 to 5). Not built. The heart is F8 (the others keep access), F10 (nothing new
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
   OLD key first, and the new one when the old ring reads closed (B2): until the
   switch the new ring is only a copy, and a job can stand still here for weeks. From
   here on they can open the folder whatever happens next.
3. **The switch.** Each old ring is read again right before it, and what was added
   since step 1 is carried over: into the new ring and into `open`; a subfolder added
   since goes through steps 1 and 2 first (B1). Then one write to the parent's ring
   replaces the folder's entry. It switches the folder and everything below it at
   once.
4. **The old rings are closed.** Each is read once more, what is new is carried over
   the same way, and it is replaced by `{closed: true}`. Not deleted: a device that
   finds no ring starts a new one, readable for the removed person. From here on the
   removed person's Shared view says "no longer shared with you" (F15), and those who
   stay use the new key.
5. **The removed person's share records are withdrawn**: of the folder, of files
   inside, and of the subfolders they agreed to end. After the closing, not before: a
   stop in between leaves them a record that leads to a closed ring, and nothing new;
   the other way round they would be told while their key still opened everything.
6. **First look** (below), at least 60 s after the relay's answer to the last closing,
   by elapsed time, never by the clock of a device. Going on in another session, the
   60 s start again there.
7. **Those who stay get the new key only.**
8. **Files, one after another**: `replaceWithNewCopy` into the folder where the file
   is now. Shares of that file to people who stay are reissued with the new key
   before the old record goes. Then it leaves `open` (or `left`).
   The new copy's sealed record says which file it replaces (`replaces`). Without
   it a second device, going on after the first one stopped here, would not know
   the copy and would make another: the file twice, for good. If the contents of
   the two differ, somebody changed one since; neither is removed, and it says so.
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
  the file would also be lost from the owner's own list;
- records of files that stand in no ring and name one of these folders: they go into
  the new ring AND into `open`, because their key may have stood in the old ring for a
  moment (B1). Each costs one signer call (the owner envelope).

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
  only. The look puts it into the new ring and into `open`: from outside it cannot be
  told from one whose ring entry was there for a moment and was overwritten.
- **From this version on**, a device that finds a job between the switch and the last
  closing finishes steps 3 and 4 before it writes anything into the folder. Else a
  file would go into the new ring while those who stay still read the old one, and be
  missing for them (F4).
- **Also from this version on**, after each ring write a device checks the way down from
  the root ring: is the ring it wrote to still the one its parent names? If not, it
  puts the file into the new ring with a NEW key, not the one it just used.

### Where it can stop

| Stopped after | The removed person can open | Those who stay | Going on |
|---|---|---|---|
| 0 the job | all, and what is added | all | 1 |
| 1 new rings | the same | all | 1 again for what is missing |
| 2 some have both keys | the same | all, by the old key | 2 |
| 3 the switch | the old files; and what a device with an old view still adds to an old ring | all, by the old key | 4, before anything is added |
| 4 some rings closed | the same, only in rings not closed | all: old key, or the new one where closed | 4 |
| 4 all rings closed, records not withdrawn | the old files, if they kept their keys; the folder reads as no longer shared | all, by the new key | 5 |
| 5 records withdrawn | the same | all | the look |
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

A file is struck off `open` only on proof: a deletion, a tombstone, or a copy that
`replaces` it with no record of its own left on the relay. That a listing does not
have it proves nothing: the drive is read in pages, and a record replaced between
two pages is in none (cloistr-pr, 2027-01-01).

The relay takes 5 events a second from somebody it does not know. An event refused
for that is sent again, 5 times within ten seconds, which the 60 s of the look cover.

### Two devices at the same file (cloistr-audit, 2027-01-02)

In a browser both devices of the owner pressed Retry at once, and every file was
there twice. `replaces` helps only the one that comes later. Therefore:

- **The same copy from both.** The job gets a seed, 32 random bytes, when it is made
  in step 0; never later, and a job without one makes its copies at random. The id,
  the record's address, the key and the nonce of a new copy come from it by
  HKDF-SHA-256: the seed as input key, and as info the label (`id`, `address`, `key`,
  `nonce`), the version `cloistr-stash-stop-copy-v1`, the address of the original and
  the hash of the whole plaintext, each with its length in front. So both devices
  write one record and one stored file. If the contents changed in between, the
  address is another one and it says "two copies", as before. If the chunk size or
  the form of an encrypted file ever changes, the version changes with it.
- **The exception to "wrap keys, never derive them"**: only inside one stop job, from
  a 32-byte random seed made for that job alone, never from a root, folder or file
  key; the result is wrapped like any other key.
- **The seed** is worth as much as the folder keys in the job. It is sealed for the
  owner only and is in no log, error text, local storage or share. At the end the job
  is first written once more without seed and folder keys, then withdrawn. Nothing
  rests on that: a relay may keep old versions.
- **A seeded upload is never taken back after a failure.** The other device's record
  may name the same stored file by then, and its original be gone.
- **The address is looked at before the upload and again before publishing.** With a
  record there nothing is written, and the original is finished off; after a deletion
  nothing is written either. The record is dated five minutes before the first look,
  so that a rename, move or Trash made meanwhile is always newer, also when this
  device slept after its upload.
- **One works, the other waits.** The job names the device at work and when it last
  said so, every minute. Another device that is asked to go on steps back until that
  is three minutes old, and says "Another of your devices is finishing this". Two that
  take it at the same moment look again after five seconds: the later record stands.
  Clocks differ, so nothing rests on this; it only makes the case above rare.

## Moving out of a shared folder (A3)

- **A file**: written into `left` first, then moved. The offer to re-encrypt it
  (F5) takes it out again.
- **A subfolder**: always steps 1, 2, 3, 4 and 6 for it and all below it, with
  nobody removed: nobody of the shared folder gets the new key, people with a share
  of their own do. Whoever stays in the shared folder and had the subfolder only
  through it loses it by the move; the dialog of F5 names them before it starts, with
  the offer to share the subfolder with them. Its files go into `left`. No data is uploaded, so it takes
  seconds; it runs under a job of its own, so it can be finished later.

## What the person sees

`listSharedFolder` asks for the records its ring names by `d`, no longer by `q`: `q`
is made from the folder's key, and republishing every record for it would be the
slowest part of all. With two keys in the share record, the old one is tried
first, and the new one when the old ring reads closed. When there is no other key, or
the record is withdrawn, the Shared view says "This folder is no longer shared with you".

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
