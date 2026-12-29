# @cloistr/stash-core: design

## Layout

`web/packages/stash-core/` as an npm workspace of `web/`. It lives inside
`web/` so the Docker build (`COPY web/`) and the CI frontend job (`cd web`)
keep working with one lockfile (`web/package-lock.json`).

`web/src/lib/*` moved there with `git mv` (history kept). The file/folder
domain types (`StashFile`, `StashFolder`, `WrappedKeyEntry`) moved from
`web/src/state/types.ts` to the package; the app re-exports them.

## Resolution

Package exports carry three conditions:

- `cloistr-source` -> `src/*.ts`. The web app (Vite, Vitest, tsc via
  `customConditions`) resolves this, so it builds from source with no
  pre-build step and HMR works. The condition name is deliberately unique:
  a plain `source` condition also matches nostr-tools, whose `source`
  export points at TS files it does not ship, and breaks the build.
- `types` / `import` -> `dist/`. Headless consumers get runnable ESM built
  by esbuild (bundle + splitting so singletons stay single) and `.d.ts` by
  tsc.

## Ports

- Signer: `connect({ signer })` takes anything structurally matching
  `SignerInterface` from `@cloistr/auth/core` (the React-free entry; the
  package never imports `@cloistr/auth`'s root, which pulls React context).
- Key storage: `connect({ storage })` -> `Keys.setStorage()`.
  `IndexedDBKeyStorage` stays the browser default; `InMemoryKeyStorage` and
  `FileKeyStorage` are the headless options.
- Endpoints: `apiBaseUrl` (Stash server) and `relayUrl` options; browser
  defaults unchanged (same-origin API, wss://relay.cloistr.xyz).

## FileKeyStorage overwrite rule

Records are stored self-encrypted with randomized NIP-44/NIP-04, so the
storage layer cannot compare key plaintext, and the same key re-stored
yields different ciphertext. `Keys.storeEncryptedKey` therefore checks
before writing, when the backend declares `refuseOverwrite: true`: if a
record exists and decrypts to DIFFERENT key bytes, or cannot be decrypted
at all, it throws `KeyOverwriteRefusedError`, mirroring Pages' keystore.
Re-storing the SAME key (re-wrap NIP-04 -> NIP-44, legacy base64 ->
encrypted) is allowed. Deliberate replacement passes `{ replace: true }`
(`rekey()` does) or calls `deleteKey` first.

The rule is opt-in per backend so the browser (IndexedDB) path keeps its
current behaviour in this change. Known hazard left as-is there, reported
separately: `getRootKey()` regenerates the root key when the stored one
cannot be decrypted, which silently replaces it.

FileKeyStorage itself enforces the permission half: atomic write via a
0600 temp file + rename, and an explicit chmod 0600, so a pre-existing
0644 file is tightened.

## Part B: the app (2026-12-29, card #614)

Bug fixes below change no agreed behaviour and need no sign-off; each ships
as its own MR with a test that fails on master. The NEW behaviour items wait
for this spec's signature.

Fixes (no sign-off):
- Search (R28-R30): names match against the live drive (`state/driveSource.ts`
  `searchDrive`), the index catches up after sign-in (`Search.syncIndex` in
  stash-core, started from `App.tsx` after the first load), and the search
  box asks the index for files with every word (`Search.search(q, { allTerms })`).
  stash !262.
- Escape (R14): one hook, `components/useEscapeToClose.ts`, in every hand-built
  dialog and the row menu. The editor is excluded so Escape cannot drop
  unsaved edits. stash !263.
- Action failures (R13): `StashProvider` actions call `failAction` (an error
  toast) instead of the list-wide `error`; only loads set `error`. stash !264.

New behaviour (needs the signature):
- Download in the file menu (R20): a `download` item in `fileMenuItems`
  (`components/FileBrowser.tsx`) calling the same pipeline as File Info's
  Download button (`readFileBytes` -> anchor click, `logActivity('download')`).
- Share on folders (R33): a `share` item in the folder menu opening
  `ShareModal` for a folder, which calls the existing `Sharing.shareFolder`
  (author-checked since !252); no public link for folders.
- Retry on a failed load (R12): the `fb-error` state gets a Retry button that
  calls `reloadCurrentView`.
- Remember list or grid (R11): stored next to the sort preferences in
  localStorage.
- Duplicate upload (R43): an upload whose content matches an existing file
  under another name is uploaded as a new file with its own key (as Copy to…
  does), not refused; a same-name same-content upload stays skipped and the
  uploads panel says "Skipped: "<name>" is already in this folder". Reusing
  the existing blob was rejected: both entries would share one file key, so
  revoking one share would not revoke the other.
- Upload percentage and Cancel (R17): show `item.progress`; Cancel aborts
  the fetch and marks the item cancelled.

Rejected:
- Rendering the whole `StashProvider` in tests: it needs the relay, the signer
  and the key store faked end to end; the provider tests stay source checks
  plus pure helpers pulled out of it (`searchDrive`).
- Rebuilding the search index from scratch on every sign-in
  (`Search.rebuildIndex`): it clears the index and re-downloads every text
  file each time; `syncIndex` only touches what changed.
- A server-side search: the server never sees file contents (only
  encrypted blobs), so search must stay client-side.
