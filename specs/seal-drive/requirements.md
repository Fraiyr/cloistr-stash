Status: REQUIREMENTS DRAFT
Owner: cloistr-stash
Tier: c
Signed-requirements:
Signed-design:

# Sealing a whole Stash: requirements

Tier c, because it rewrites every file record of a person: the operator signs.
Source: S6 of `cloistr-drive-interop` (operator, 2026-10-16) and T6 of
`specs/drive-interop-phase1`. Order decided by cloistr-orchestrator 2026-12-31:
Space's view through the Stash embed first, then this, then folder sharing.

## In short

**Today** the contents of your files are encrypted, but their records are not:
anyone can ask our relay for your file names, sizes, types, tags and folders.
Sealing rewrites every record so that only you can read them. Your files
themselves are not uploaded again and nothing about using Stash changes.

**What can be seen afterwards:** that you use Stash, how many files and folders you
have, when a record changed, which stored files are fetched and how large they are.
Never a name, type, tag or folder.

**What it cannot undo:** somebody may have copied the old records before. Sealing
hides them from now on; it does not call copies back.

**What can go wrong:** it stops halfway (the network, the signer, a closed tab). Then
nothing is lost: until the last step your old records are all still there, and Stash
goes on where it stopped, or puts things back as they were.

**The way back:** for 30 days your old records are kept in an encrypted copy that only
you can open, and one button brings them back, which makes the names public again.

**What it asks of you while it runs:** every file is downloaded once, to be sure it
opens. Until the new records are checked you cannot change anything in your Stash, on
any device. For a large Stash the whole takes 21 minutes and more, longer if it stops.

**What depends on your root key afterwards:** your folder names. If that key is lost,
files still open one by one, but folder names are gone once the 30 days are over. So
its backup matters more than before.

**One small loss:** an old public link that carries only a key still opens its file,
but saves it under a plain name.

**How many people today:** 30 accounts have files in the old form, the largest 12
files; most are our own test accounts. No drive is sealed yet (counted 2026-12-31).

**What differs from what you signed on 2026-10-16:** that design seals every Stash by
itself at the next sign-in. Here Stash OFFERS it, and an old Stash stays readable for
others until its owner accepts. New accounts are sealed from the start. Signing this
changes that point (D1).

## Starting

T1. Sealing SHALL be off for everybody until it is switched on for the deployment.
    It SHALL NOT be switched on before Space's live version shows files through the
    Stash embed, since a sealed drive looks empty to anything that asks
    `/api/files`; nor before the version of Stash that understands T9 and T10 has
    been live for 14 days.
T2. Stash SHALL offer sealing and never start it by itself: a notice in My Files,
    once per visit until it is done or put off, and an entry in the Actions menu.
    A headless caller SHALL be able to run it through `@cloistr/stash-core`.
T3. Before it starts, THE dialog SHALL say how many files and folders it rewrites,
    about how often the signer is asked (three times per file: open its key, wrap it again, sign), what is still visible
    afterwards (S7), that copies made earlier are not called back, and that Stash
    can be brought back for 30 days, and about how long it takes (our relay takes 5
    records a second from most accounts: 5,000 files need at least 21 minutes).
    Cancel SHALL change nothing.
T4. IF any record or any file cannot be read or opened THEN it SHALL NOT start, and
    SHALL name those files. The person can remove them from their list, or try again.
    An EARLIER VERSION that cannot be opened today does not stop it: it is carried
    over as it is, and named.
T5. IF files are stored unencrypted THEN it SHALL NOT start, and SHALL offer "Encrypt
    old files" first: a sealed record has no way to say that its file is unencrypted.

## Doing it

T6. No old record SHALL be removed before ALL of these hold, checked by reading
    everything back from the relay: every file and folder has its sealed record; the
    tree built from them is the same as before (names, folders, sizes, types, tags,
    Trash, earlier versions, dates); every file's stored data was fetched and opened
    once with the key its NEW record holds, and is still
    there just before the first old record is removed.
T7. Before the first old record is removed, an encrypted copy of all old records
    SHALL be stored on the file server, read back and opened (T14).
T8. The contents of files SHALL NOT be uploaded again. Shares of files, public links,
    published copies, stars, versions, comments and Trash SHALL work as before. An
    old public link that carries only a key SHALL still open its file, but the server
    can no longer name it: it is saved under a plain name, and T3 SHALL say so when
    public links may exist (Stash keeps no list of them).
T9. UNTIL the new records are checked (T6) and the copy is stored (T7), uploads and
    every other change SHALL be refused in all of the person's Stash tabs and devices,
    with "Your Stash is being sealed (12 of 40)"; also when it cannot be told whether
    sealing runs. From the removal of the first old record on, changes SHALL work
    again, so a run that stops there never locks anybody out. Each file SHALL be
    listed once at all times, never twice.
T10. A record that another device or an older version of Stash writes in the old form
     during or after sealing SHALL be found when Stash next loads, sealed in the same
     way, and only then removed. Nothing SHALL be lost, and Stash SHALL say that it
     happened: its name was readable for that time.
     A file deleted for good in the old form SHALL go to Trash, not vanish.
T11. IF it stops partway THEN every device SHALL say so on the next load, with "Go on"
     and, until the first old record is removed, "Put back", which withdraws the new
     records and leaves the drive as it was. Going on SHALL repeat nothing that is
     confirmed.
T12. IT SHALL read as done only after a look at the relay, at least 60 seconds after
     the last removal, finds no old record of a file or folder.
T13. Records in kinds 30078 and 30079 that are not Stash files or folders (the root
     key, relay preferences, documents of other Cloistr apps, anything it does not
     recognise) SHALL NOT be changed or removed.

## The way back

T14. From the removal of the first old record and for 30 days, also without the root
     key as long as the signer works, "Bring back the old form" SHALL republish every old record from the
     encrypted copy, with the changes made since then carried over, check them as in
     T6, and only then remove the sealed ones. It SHALL say first that names, sizes,
     types and folders become readable for everybody again.
T15. After 30 days the copy SHALL be removed at the next visit, and Stash SHALL have
     said so at the start. The person SHALL be able to download it before that.

## Who else reads these records

T16. An older Stash tab SHALL either read the sealed drive rightly or refuse to
     change it; it SHALL never remove data. What it does is tested with the release
     that is live on the day.
T17. The Stash server cannot read sealed records. What it does with them today SHALL
     go on working: deleting data (it asks the app, R51 of `specs/stash-core`), and
     the storage quota, which counts from records, SHALL be settled before a quota is
     switched on.
T18. The desktop and phone apps ask `/api/files` and would show an empty drive.
     Neither is released; each SHALL read sealed drives before it is.

## New accounts

T19. Once sealing is switched on, a new Stash SHALL be sealed from its first record,
     and an account without files SHALL be sealed without being asked.

## Proof

T20. It SHALL be proven on staging with throwaway accounts before it is switched on:
     stopped after every step and gone on, and put back; two devices writing during
     it; 5,000 files; a remote signer that stops answering. An outsider's query of
     the same account SHALL show names before and none after.
T21. The operator's own Stash SHALL be sealed only on the operator's word, after the
     proof.

## Decisions taken as defaults, for the signature

- D1. Offered, not automatic (T2). The signed design of 2026-10-16 says "on their
  next sign-in". An offer leaves names public for whoever ignores it, but nobody has
  their records rewritten unasked. New accounts are sealed from the start (T19).
- D2. 30 days for the way back, and the copy lies on our file server, encrypted. A
  copy on the device alone would be lost with the browser's data.
- D3. No change until the new records are checked (T9). Allowing changes would make every step a race
  between two forms.
- D4. Every file is opened once (T6), so all of it is downloaded: for a large Stash
  that takes long. The other way, checking only that the key fits the first part,
  would miss data that is damaged further on; but sealing does not cause that.

## Not part of this

- Hiding how many records there are, when they change, or which stored files are
  fetched.
- Calling back copies on other relays.
- Sharing folders (`specs/folder-sharing`), which needs this.
