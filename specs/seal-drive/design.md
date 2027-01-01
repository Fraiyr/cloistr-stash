Status: REQUIREMENTS DRAFT
Owner: cloistr-stash
Tier: c
Signed-requirements:
Signed-design:

# Sealing a whole Stash: design

Not built. For `requirements.md` in this folder (T1 to T21). The format is the one of
`specs/drive-interop-phase1/plan.md`; this adds three fields to it and one record.
The heart: new addresses that can be computed again (S1), the root ring as the one
moment of change (S3), old records removed by id and never by name (S4).

## Measured, not assumed

Staging relay, 2026-12-31, throwaway account, records removed afterwards:

| What | Result | So |
|---|---|---|
| Deletion by id (`e`), 5 / 20 / 50 / 100 names | 20 / 26 / 25 / 33 ms | 50 names per event |
| Record replaced by a newer one, then the OLD id deleted | the newer one stays | removing is safe against another device writing |
| A deleted event published again | refused, "was deleted from this relay" | the way back signs new events |
| A new event at the address of a deleted one | accepted and listed | the way back can use the old addresses |
| Publishing without a pause | refused above 5 records per second (unknown accounts) | paced at 4 per second, "rate-limited" is repeated and is not a failure |

So 5,000 files take at least 21 minutes, plus the signer and the downloads. T3's dialog
says so. Production took 34 s for 50 names by ADDRESS on 2026-12-30; by id is not
measured there. It is measured before the switch is turned on, and the portion follows.

## Additions to the format

- **File content**: `at`, the date the file showed before (sealing publishes a new
  event, and the list shows the event's date); `src`, the id of the old record it was
  made from. `updateFile` drops `at`, keeps `src`.
- **An earlier version**: `key`, only where it does not open with the file's key.
  Versions saved before 2026-10-07 can be encrypted with a key made from the folder's
  key. After sealing, a new device could not find that folder key any more.
- **Folder content**: `src`.
- **The journal**, one per account. Kind 30078, `d` = `stash-sealing`, the same for everybody, so
  that it is found without the root key; content sealed under a key made from the root
  container key. It holds: a random run id, the step, when it was reached, and for the
  copy of the old records its address, key and end date. Two tags beside `d`. `locked`, in the clear, in the steps in which
  changes are refused: if it stood in the sealed content, a person whose root key is lost
  or away could change nothing any more. And, once the copy exists, `copy`, the same three encrypted by the signer to the owner's own key.
  With the root key lost, the journal's content is lost as well; the copy is then opened by the
  signer. No list of files, so its size
  does not grow with the drive.

A release that does not know the fields keeps them when it edits (it copies the
content it read). It takes the journal for another app's record, as it has no `q`.

## Steps

The journal names the step. Every step may be done twice with the same result.

**0. Survey.** Changes nothing. Reads the whole drive, the old records verbatim, and
opens the stored data of every file once. Stops with names (T4, T5) for: a record that
does not open, a file whose data is missing or does not open, a file stored
unencrypted, a record with a tag or field that this design does not carry over, a
folder with more than 2,500 entries (the ring limit is 512,000 bytes, about 5,900
entries; half, so there is room to go on using it). An earlier VERSION that does not
open does not stop it: it is carried over as it is, and named in the dialog.

**1. `writing`.** The journal is written and read back; 5 s later it is read again. If
another device started at the same moment, one run id is left, and both go on with it.
Only then the first record. Files and folders in random order, then the rings of the
folders, lowest first.

- **S1. Computed, not random.** For an old record with address `a`:
  new `d` = HMAC(root container key, "stash-seal-d" + run id + kind + `a`); a folder's
  new key = HKDF(root container key, "stash-seal-folder" + run id + `a`). So a second
  device, or the same one after a crash, finds what is there already, and no list has
  to be kept. The run id makes a second sealing after a way back look new. This is
  not the derivation that the plan forbids: that one ran from the PARENT's key, which
  others can hold. Only the owner has the root key, and a later change of a folder's
  key is random as always.
- Folders get a NEW key, since the old one may have been given to somebody by an old
  folder share. Files keep theirs: nothing is uploaded, and file shares go on.
- A file or folder whose folder no longer exists goes to the top level, where it is
  shown today. Folders that contain each other: the one with the lowest id goes there.

**2. The switch (S3).** The root ring. Up to here every release sees new records and no
root ring, calls the drive "unknown" and refuses to add to it. From here every release
reads it as sealed.

**3. `checking`.** All is read afresh from the relay. For each old record there must be
exactly one new one with `src` = the id of the old record AS IT IS NOW, and name,
folder, size, type, tags, Trash, versions, dates, stored data and key must be equal,
compared through the same reader the app uses. The key and address were opened in
step 0, so equality proves that the new record opens the file (T6) without a second
download. An old record that changed meanwhile is converted again, and its file opened
again if the stored data is another one. Then the copy
(T7): all old records, signed as they were, and the key of every file (the oldest
files have theirs only from the root key), as one encrypted file on the file server,
downloaded again, opened, compared. Its key goes into the journal and, by the signer,
into the `copy` tag, read back and opened by the signer before step 4. Last, the file
server is asked once per file whether its data is still there: it may have been deleted
since step 0.

A file that fails here (its data gone, or a changed record that does not open) stops the
run with its name, and with "Put back" or "Remove it from my list and go on".

The journal that takes the lock away is dated later than the one that set it: now, or one
second after it, whichever is later. Else a device whose clock runs fast leaves the lock
on for good. The same for every later journal (audit, 2027-01-01).

**4. `removing`.** From here there is no "Put back", only the way back, and changes work again,
written sealed: the drive IS sealed, and T10 handles old records that turn up. A run
that cannot finish leaves names readable, never a locked Stash. Old records go
by id, 50 at a time, in random order, folders last. An old record goes if its new one names it in `src`, whatever
the person changed in the new one since. If they deleted the new one, its `d` (S1) is in
the ring's tombstones, and the old record goes with it; it is never converted again.
Deleting for good or "Stop sharing" on a file whose old record is still there removes
that record first, since it still names the data. If a device wrote a newer version in between, that version stays and is
found in step 5.

**5. The look.** At least 60 s after the last removal, all is read again. An old
record: back to 3 for it. None: `done`.

**Going on in another session** repeats step 0 only for files without a new record:
a new record was only written after its file opened.

## Where it can stop

| Stopped after | Lists show | Other devices | Ways on |
|---|---|---|---|
| 0 | as before | nothing to see | start again |
| 1 journal, or some new records | the old records, each once | refuse changes, "being sealed (12 of 40)" | Go on, Put back |
| 2 the root ring | the new records, each once | the same | Go on, Put back |
| 3 checked, copy stored | the same | the same | Go on, Put back |
| 4 some old records removed | the same | work as usual; "3 names are still readable" | Go on, the way back |
| 4 an old record that does not open | the same, and that one with its reason | the same | Go on; remove it from the list; the way back |
| 5 removed, not looked at yet | the same | work as usual | Go on (only the look), the way back |

**Put back**: step `undoing`, the root ring first, then the other new records, by id
and by address (their addresses are used by nothing else, and the release of today
only knows deletion by address), then the journal. The old records were never touched.

"12 of 40" is counted from the drive itself: old records that have their new one.

## What the readers need first (live 14 days before the switch, T1)

1. **Deletion by id.** `buildOwnDrive` honours only deletion by address today. The
   device's drive index would keep showing removed old records for up to a day.
2. **Each file once.** While an old and a new record of one id exist, the new one
   counts from the root ring on, the old one before it.
3. **The journal**: read with the drive. In the steps `writing`, `checking` and
   `undoing`, every publish of a file, folder, ring or deletion is refused with T9's
   sentence, and also when the relay does not answer the question. The question needs no
   root key: it reads the `locked` tag only. The check sits in
   the one place everything is published through and asks the relay each time; only the
   sealing code passes. Uploads ask before the first byte as well.
4. **T10**, below.

## Another device writes the old form (T10)

Found on load, in a sealed drive whose journal says `removing` or `done`, and
in step 3. In this order, so that a new record is taken in before a deletion that belongs
to it is acted on:

- **A new old-shape record**: opened, converted, compared, then removed by id.
- **An old record of a file that is sealed, with a different id than `src`**: the
  newer of the two counts. If their stored data differ, the other one's becomes an
  earlier version. Nothing is thrown away.
- **Deleted for good in the old form**: the author's own deletion by address, newer than the record named by `src`: the new record goes to Trash, not away. "Stop
  sharing" in the release of today sends the same deletion beside a new record; if only
  the deletion were seen, the file would be lost.
- **An old record gone without such a deletion** (a half-done one, 2026-12-30): the
  new record stays. It may show a file whose data is missing; that is better than
  losing one.
- **A file that does not open**: stays as it is, shown with its reason, and is tried
  again. It is never removed.

Before it takes in an old record, Stash asks the relay for that record by its id. A
device's own index can hold an older version than the one that was deleted, and show it
for up to a day; without the question a deleted file could come back (audit, 2027-01-01).

Stash says how many it found: "2 files were added by an older Stash tab. They are
sealed now; until then their names were readable."

## The release of today against a sealed drive (T16)

Read in the code of `d5163e0f`; each row becomes a test with the release of the day.

| It does | During sealing | Afterwards |
|---|---|---|
| list | from the first new record on, files twice | right; removed old records may show for up to a day |
| upload, new folder | a tab opened before writes the old form (T10); one opened during it refuses | sealed; a tab opened before sealing: old form (T10) |
| rename, move, tags | changes the old record; converted again in step 3 | an old row: "no record of it", nothing changed |
| delete for good | the record goes, the data stays while a sealed record names it | the same |
| stop sharing a file | a new old-shape record and a deletion by address (T10) | sealed |

It never removes data: `hashesInUse` reads the relay afresh and opens the new records
by their owner envelope, and the server answers "cannot tell" when it sees one.

## The way back (T14)

Step `restoring`, same rules. For every sealed item an old-shape record is made at its
old address (the file's or folder's id): the record from the copy if there is one,
over it what the sealed one says now (name, folder, tags, Trash, stored data,
versions). The file's owner envelope in the copy is still right, as the key did not
change, so the signer signs once per file; for files added since then it wraps the key
as well. Folders added since then get their key wrapped to the owner. Then the
comparison of step 3 the other way round, then the root ring goes, the other sealed
records, the journal last. An item whose sealed record does not open is taken from the
copy as it was, and named. Changes are refused until the comparison is done; until then
"Stay sealed" withdraws the old-shape records again, so this cannot lock anybody out
either.

**Without the root key** the copy opens by the signer, and the sealed files by their
owner envelopes; folders come from the copy, as they were at sealing. The copy holds the
file keys, which are wrapped to the owner in the records brought back. A folder made
after sealing cannot be read then: its files go to the top level, and are named. The
journal of this run is a new one, under the new root key.

**After 30 days** the next visit deletes the copy on the file server and its key in the
journal. "Download the old records" gives the same content as a readable file.

## In the code

- `stash-core/sealDrive.ts`: `survey`, `run`, `putBack`, `bringBack`, `status`. No
  browser needed; a caller passes a callback for progress and a signal to stop.
- `stash-core/sealJournal.ts`: the record, and the check in front of publishing.
- `adoptOldRecords` (T10), called by the listing.
- `web/`: `SealDriveModal`, the notice in My Files, the entry in Actions, the banner of
  a stopped run. `CLOISTR_STASH_SEALING=on` shows them; anything else, or nothing, is
  off. Not one of the keys that must be set. Everything under "What the readers need
  first" works regardless of it: a sealed drive must be read right even if the switch
  is turned off again.
- T19: with the switch on, a root key made for the first time is followed by an empty
  root ring and a journal `done`. The same for an account whose drive was read in full
  and has no file or folder.

## Order of building

1. The readers' part (1 to 4 above), live, 14 days.
2. `sealDrive.ts` against a relay in memory that fails at the n-th publish, for every
   n; a second device writing between any two steps; 5,000 files; a signer that stops.
   For each stop: go on, and put back. Everything compared with the drive before.
3. An outsider's query as a test: names before, none after, in every kind.
4. The dialogs. Then staging with throwaway accounts (T20), with the release of the day
   in a second browser.
5. The switch: a word of the operator.

## Not solved, and said

- Whoever copied the old records knows which stored file had which name, for good: the
  stored files keep their addresses. "Encrypt old files" and "Stop sharing" give a file
  a new address; sealing does not.
- The relay and anyone watching it sees that an account seals, by the journal's address
  and by many new records followed by many deletions. Random order keeps it from telling which new record was which old one.
- Today a file and its folder can be read as long as the signer works. Afterwards the
  folder tree hangs on the root key. If that were lost, files still open one by one by
  their owner envelope; folder names come back from the copy for 30 days and are gone
  after that. The backup of the root key
  ("Backup" in the menu) matters more than before, and the dialog says so.
- A tab of an older release open during sealing can show files twice.

## Answered by the audit (2026-12-31)

Equality of key and address is enough: the address is the hash of the data. Refusing
changes without an end date is right as long as "Put back" exists, and only then.
