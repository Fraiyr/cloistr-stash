# @cloistr/stash-core: tasks

- [x] T1 Move web/src/lib -> web/packages/stash-core/src; domain types into package (see evidence below)
  - Evidence: `git status` shows web/src/lib/* as renames (R) to web/packages/stash-core/src/*; `StashFile`/`StashFolder`/`WrappedKeyEntry` in packages/stash-core/src/types.ts, re-exported from web/src/state/types.ts; `grep -rn "lib/" web/src` finds only two comments.
  - Evidence (2026-10-07, after merging master): master's new lib files (fileKey, serviceConfig, relay.bounded, api.quota, sharing.wipe) landed in packages/stash-core/src; `grep -rn "\.\./lib/\|'\./lib/" web/src` returns nothing.
- [x] T2 Package manifest, source/import export conditions, esbuild + d.ts build (see evidence below)
  - Evidence: `npm run build` in packages/stash-core: esbuild "Done" + tsc declarations, dist/index.js 1.7kb, dist/key-storage-file.js 1.4kb (2026-10-05).
  - Evidence (2026-10-07): `npm run proof:node` rebuilds the package (esbuild + tsc d.ts), packs and installs it: "PASS: @cloistr/stash-core runs in plain Node without React". Package deps now include @cloistr/collab-common ^0.5.0 (config subpath has no imports; react optional peer).
- [x] T3 Web app: workspace dep, imports rewritten, Vite/Vitest/tsc resolve `cloistr-source` (see evidence below)
  - Evidence: `npm run typecheck` clean (web + package); `npm test`: web 7 files / 115 tests passed, package 17 files / 131 tests passed; `npm run build`: "built in 59.56s", precache 25 entries (2026-10-05). node_modules/@cloistr/stash-core -> ../../packages/stash-core.
  - Evidence (2026-10-07): `npm run typecheck` exit 0 (web + package); web 9 files / 125 tests passed; package 22 files / 174 tests passed; `npm run build` exit 0. Source guards moved to web/src/sourceGuards.test.ts and scan both trees (keys.ts found, >20 files scanned).
- [x] T4 `connect()` entry taking SignerInterface + KeyStorage + endpoints (see evidence below)
  - Evidence: packages/stash-core/src/index.ts; signer-compat.test.ts proves `SignerInterface` (@cloistr/auth/core) is assignable to the port at compile time (tsc clean); node proof line "ok connect() with a local-key signer".
  - Evidence (2026-10-07): index.ts connect() doc comments no longer name production hosts (sourceGuards 'service addresses' passes); node proof passes with serviceConfig now inside the package (Vite build variables read optionally).
- [x] T5 FileKeyStorage 0600 (incl. tightening) + Keys overwrite refusal, tests first (see evidence below)
  - Evidence: tests written first and observed failing (6 failures: perms 420!=384, 493!=448, refuseOverwrite undefined, no rejection), then passing after implementation: key-storage-file.test.ts, keys.overwrite.test.ts (8 tests). Migration headless tests (2) failed before the localStorage guard, pass after.
  - Evidence (2026-10-07, review fixes, tests first): symlinked/non-directory key path refused (key-storage-file.test.ts, failed "promise resolved undefined" before lstat check); shared folder key replaced on re-share and owned key never replaced by a share (keys.overwrite.test.ts, failed with KeyOverwriteRefusedError / "resolved instead of rejecting" before the sharedBy change); all pass after.
- [x] T6 Node proof: packed tarball, empty dir, no react, round trip (see evidence below)
  - Evidence: `npm run proof:node` (2026-10-05): "ok react is NOT installed/resolvable" ... "ok root key restored from disk after restart", "ok file decrypts after restart", "ok overwriting a stored key with different material is refused", "PASS: @cloistr/stash-core runs in plain Node without React".
- [x] T7 Dockerfile + CI frontend job cover the package (see evidence below)
  - Evidence: Dockerfile copies packages/stash-core/package.json before `npm ci`; .gitlab-ci.yml marker scan covers packages/*/src (yaml.safe_load ok); local `docker build --target web-builder` result recorded at ship time.
- [ ] T8 Ship: MR, merge, deploy, live check of stash.cloistr.xyz

Evidence T1-T5 (2026-10-07, details in the sub-bullets above): T1 web/src/lib renamed into packages/stash-core/src, no `../lib/` imports left; T2 `npm run build` esbuild + d.ts and `npm run proof:node` PASS; T3 typecheck exit 0, web 125 / package 174 tests passed, `npm run build` exit 0; T4 connect() in index.ts, signer-compat.test.ts compiles, node proof "ok connect() with a local-key signer"; T5 tests seen failing first (perms 420!=384, overwrite not refused), then passing (key-storage-file.test.ts, keys.overwrite.test.ts).

## Part B: the app (card #614), ranked worst-for-users first

Rule: an item is checked ONLY with an `Evidence:` line naming what was run
and what came back. An item left unchecked carries a `Blocked:` line.
Done means live and re-checked on stash.cloistr.xyz.

- [x] B1 Search finds files from other devices and renamed files (R28-R30). stash !262 (merged, live at 7ebd469); all-words follow-up !267.
  Evidence: 2026-12-29 live recheck on stash.cloistr.xyz (build 7ebd469), owner account: a file uploaded in one browser context was found in a FRESH context (empty search index) by name immediately and by a word inside it at once (background catch-up); a nonsense query showed "No files match your search." Test file deleted after (My Files and Trash empty).
- [ ] B2 A failed action keeps the file list and shows a toast (R13). stash !264.
  Blocked: in review.
- [ ] B3 Escape closes the row menu and every hand-built dialog (R14). stash !263.
  Blocked: in review.
- [ ] B4 Share on folders, so STASH-43 is usable from the UI (R33). Blocked: needs the requirements signature.
- [ ] B5 Download in the file menu (R20). Blocked: needs the requirements signature.
- [ ] B6 Duplicate-content upload under a new name is added or plainly explained (R43). Blocked: needs the requirements signature.
- [ ] B7 Retry button on a failed load; prove the could-not-reach state live (R12). Blocked: needs the requirements signature.
- [x] B8 Find the console 404 seen on the owner walk (R41).
  Evidence: 2026-12-29 signed-in probe on stash.cloistr.xyz (owner account): sign-in and the My Files, Shared, Starred, Recent and Trash views made no failed request and logged no console error. The walk's one 404 comes from File Info's "is this file published?" check (stash-core publish.ts checkPublished: HEAD on the public URL, where 404 means not published, by design). Browsers log every 404 to the console; the app handles it. No fix needed.
- [ ] B9 Upload percentage and Cancel (R17). Blocked: needs the requirements signature.
- [ ] B10 Remember list or grid view (R11). Blocked: needs the requirements signature.
- [ ] B11 Live-check the NOT CHECKED lines: account switch, folder drop, Edit, Manage Shares/revoke, Versions, Key Backup, restore from Trash, unsupported preview.
- [ ] B12 Large binary uploads slow (R54). stash !288. Blocked: in review. Measured 2026-12-29 on production, throwaway account: 12 MB stored in 6 s, then 130 s indexing random bytes as words.
- [x] B13 Deleting a folder loses its files (R25). stash !284.
  Evidence: 2026-12-29 21:16 UTC, stash.cloistr.xyz build 52fc7762, old-shape (test account) and sealed (throwaway account): delete a folder holding a file and a subfolder with a file; both files in Trash, restored to My Files after a reload, downloads identical to the originals; no name on the relay in the sealed run.
- [ ] B14 Editor opens an unloadable file as an empty page (R50). stash !287. Blocked: in review.
- [ ] B15 Files waiting to upload cannot be cancelled (R17); size after Re-encrypt File. stash !286. Blocked: in review.
- [ ] B16 "Delete the folder anyway" (R48), missing-contents message with Remove from list (R49), DELETE route refusal (R51). Blocked: needs the requirements signature.
- [ ] B17 Files stranded by old-shape folder deletes before !284 (R52). Blocked: needs the requirements signature.
