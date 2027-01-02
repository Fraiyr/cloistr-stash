// Upload handling with client-side encryption. Files are encrypted before
// upload; the server only ever sees the encrypted blob.
//
// PORTED from legacy/js/upload.js (uploadAll) into a typed, framework-free
// module. Pipeline per file: read -> plaintext hash (+ dup check) -> derive
// file key (folder or root) -> encrypt -> hash ciphertext (Blossom hash) ->
// upload auth -> POST blob -> publish encrypted metadata event -> wipe key.
// Search indexing is a no-op until the search module is ported (#5).

import { plainError } from './plainError'
import { Crypto } from './crypto'
import { Keys, AccountChangedError, type AccountFence } from './keys'
import { API } from './api'
import { Events } from './events'
import { uploadSigner } from './uploadAuth'
import { authPort, getSigner } from './authBridge'
import { Relay } from './relay'
import { Search } from './search'
import type { StashFile } from './types'
import { addFile as addSealedFile, type WriteContext } from './driveWrite'
import type { SealedFileMeta } from './sealed'
import { rememberFileKey, writeContext, writesSealed } from './sealedDrive'
import { Sharing } from './sharing'
import { fileKeyFor, readFileBytes } from './fileKey'

export type UploadStatus =
  | 'pending'
  | 'encrypting'
  | 'hashing'
  | 'uploading'
  | 'publishing'
  | 'success'
  | 'duplicate'
  | 'error'
  /** Cancelled by the user before its encrypted bytes were sent. */
  | 'cancelled'

export interface UploadItem {
  id: string
  fileId: string
  name: string
  size: number
  status: UploadStatus
  progress: number
  error: string | null
  /** The stored blob's hash, once the upload succeeded. */
  sha256?: string
}

export interface UploadOptions {
  folderId: string | null
  /** Existing files in scope, for content-dedup (plaintext hash). */
  existing?: StashFile[]
  onItem?: (item: UploadItem) => void
  /**
   * True once the user has cancelled this item. Checked before a file starts
   * and again just before its encrypted bytes are sent, so a cancel never
   * leaves a stored blob without its file record (spec R17).
   */
  isCancelled?: (itemId: string) => boolean
}

/** Without a signer the file's record, which holds its only key, cannot be written. */
export class UploadNotSignedInError extends Error {
  constructor() {
    super('Your signer is not connected, so this file was not added to your Stash. Reconnect and try again.')
    this.name = 'UploadNotSignedInError'
  }
}

const RELAY_UPLOAD_DELAY_MS = 500

/** The target folder is not one of this account's folders (review on !276). */
export class FolderNotHeldError extends Error {
  constructor(readonly folderId: string) {
    super('That folder is not in your Stash, so nothing was uploaded to it. Open My Files and try again.')
    this.name = 'FolderNotHeldError'
  }
}

/**
 * Refuse before anything is encrypted or sent when the account holds no
 * folder event for `folderId`. Without this, a stale address or another
 * account's folder id made the upload store the blob, skip the folder's key
 * ring with a warning, and publish a file into a folder nobody holds: the
 * file never showed in My Files.
 */
export async function assertFolderHeld(folderId: string): Promise<void> {
  const pubkey = authPort.pubkey
  if (!pubkey) throw new Error('Not connected')
  const events = await Relay.subscribe({ kinds: [30079], authors: [pubkey], '#d': [folderId], limit: 1 }, 5000)
  if (events.length === 0) throw new FolderNotHeldError(folderId)
}

function makeItem(file: File): UploadItem & { file: File } {
  return {
    id: crypto.randomUUID(),
    fileId: Crypto.generateFileId(),
    file,
    name: file.name,
    size: file.size,
    status: 'pending',
    progress: 0,
    error: null,
  }
}

/**
 * Whether a stored file has exactly these contents. Its record tells only when
 * it is sealed or old; else the file is read, if it has the same size. One
 * that cannot be read counts as another: a second copy loses nothing.
 */
async function holds(f: StashFile, plaintextHash: string, size: number): Promise<boolean> {
  const known = f.plaintext_hash || f.plaintextHash
  if (known) return known === plaintextHash
  if (Number(f.size) !== size) return false
  try {
    return (await Crypto.hash(await readFileBytes(f))) === plaintextHash
  } catch (err) {
    console.warn('Upload: could not compare with the file of the same name -', (err as Error).message)
    return false
  }
}

/** Encrypt + upload a queue of files. Returns the final item states. */
export async function uploadFiles(fileList: File[], opts: UploadOptions): Promise<UploadItem[]> {
  await Crypto.init()

  const items = fileList.map(makeItem)
  const { folderId, existing = [], onItem, isCancelled } = opts
  const cancelled = (it: UploadItem) => {
    if (!isCancelled?.(it.id)) return false
    it.status = 'cancelled'
    it.error = null
    emit(it)
    return true
  }
  const emit = (it: UploadItem) => onItem?.({ ...it })
  // Show the whole queue at once, so a waiting file can be seen and cancelled.
  items.forEach(emit)
  // The account this queue is for: every signature, key store and publish
  // below refuses once it changes (an account switch mid-upload).
  const fence = Keys.accountFence() ?? undefined
  // Once, for the whole queue: a sealed drive takes sealed files only.
  let sealed = false
  try {
    if (!authPort.isConnected) throw new UploadNotSignedInError()
    sealed = await writesSealed()
    // Key first: an unverifiable key must be named as that, not as "not in your Stash".
    if (folderId && !sealed) {
      Keys.assertFolderKeyUsable(folderId)
      await assertFolderHeld(folderId)
    }
  } catch (err) {
    for (const item of items) {
      item.status = 'error'
      item.error = plainError(err)
      emit(item)
    }
    return items.map(({ file: _file, ...rest }) => rest)
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (i > 0) await new Promise((r) => setTimeout(r, RELAY_UPLOAD_DELAY_MS))

    if (cancelled(item)) continue
    try {
      if (folderId && !sealed) Keys.assertFolderKeyUsable(folderId)
      const fileBuffer = await item.file.arrayBuffer()
      const fileData = new Uint8Array(fileBuffer)

      const plaintextHash = await Crypto.hash(fileData)

      // Skip only the same name AND the same contents. The same contents under
      // a new name is a new file the user asked for (R43): it uploads with its
      // own key, like Copy to…, so the two entries never share a key.
      let dup = false
      for (const f of existing) if (!dup && f.name === item.file.name) dup = await holds(f, plaintextHash, fileData.length)
      if (dup) {
        item.status = 'duplicate'
        item.error = `Skipped: "${item.file.name}" is already in this folder`
        emit(item)
        continue
      }

      item.status = 'encrypting'
      emit(item)
      // Every new file gets a random key, wrapped below (architecture/key-model.md).
      // Never Keys.wrappedKeyMode: it is false until the migration record is read.
      const fileKey = Keys.generateFileKey()

      try {
        const encryptedData = await Crypto.encryptFile(fileData, fileKey, (p) => {
          item.progress = Math.round(p * 50)
          emit(item)
        })

        item.status = 'hashing'
        emit(item)
        const encryptedHash = await Crypto.hash(encryptedData)

        if (cancelled(item)) continue

        item.status = 'uploading'
        emit(item)
        const sign = uploadSigner(encryptedHash, encryptedData.length, fence)
        const authHeader = authPort.isConnected ? await sign() : null

        const encryptedFile = new Blob([encryptedData as BlobPart], { type: 'application/octet-stream' })
        // Sending is the long part for a large file: report it as 50-95%.
        const result = await API.uploadFile(encryptedFile, authHeader, 'e2e', {
          renewAuth: sign,
          onProgress: (f) => {
            item.progress = 50 + Math.round(f * 45)
            emit(item)
          },
        })
        let sha256 = (result.sha256 as string) || encryptedHash

        if (authPort.isConnected && sealed) {
          item.status = 'publishing'
          emit(item)
          const ctx = await writeContext()
          Keys.assertAccount(fence)
          const added = await addUploaded(ctx, {
            key: fileKey,
            meta: {
              id: item.fileId,
              name: item.file.name,
              folderId: folderId || null,
              sha256,
              plaintextHash,
              size: item.file.size,
              encryptedSize: encryptedData.length,
              mimeType: item.file.type || 'application/octet-stream',
            },
          })
          item.fileId = added.id
          sha256 = added.sha256
        } else if (authPort.isConnected) {
          item.status = 'publishing'
          emit(item)

          Keys.assertAccount(fence)
          const ownerEnvelope = await Keys.wrapFileKeyForOwner(fileKey, item.fileId, getSigner())
          Keys.assertAccount(fence)
          if (folderId) await addWrappedKeyToFolder(folderId, item.fileId, fileKey, fence)

          const metadataEvent = await Events.createEncryptedFileMetadataEvent({
            fileId: item.fileId,
            sha256,
            name: item.file.name,
            size: item.file.size,
            encryptedSize: encryptedData.length,
            mimeType: item.file.type || 'application/octet-stream',
            folderId: folderId ?? undefined,
            ownerEnvelope,
          })
          Keys.assertAccount(fence)
          await authPort.publishEvent(metadataEvent)
        } else {
          throw new UploadNotSignedInError()
        }

        // Index the plaintext for encrypted search (best-effort) before wiping.
        try {
          await Search.indexFile(
            {
              file_id: item.fileId,
              sha256,
              name: item.file.name,
              size: item.file.size,
              mime_type: item.file.type,
              encrypted: true,
            },
            fileData,
          )
        } catch (err) {
          console.warn('Upload: failed to index file for search', err)
        }

        item.sha256 = sha256
        item.status = 'success'
        item.progress = 100
        emit(item)
      } finally {
        Crypto.wipeKey(fileKey)
      }
    } catch (err) {
      item.status = 'error'
      item.error = plainError(err)
      console.error(`Upload failed for ${item.name}:`, err)
      emit(item)
      if (err instanceof AccountChangedError) {
        // The rest of the queue was for the previous account.
        for (const rest of items.slice(i + 1)) {
          rest.status = 'error'
          rest.error = plainError(err)
          emit(rest)
        }
        break
      }
    }
  }

  // Strip the File handle from returned items.
  return items.map(({ file: _file, ...rest }) => rest)
}

/**
 * Add an uploaded file to the sealed drive. If its folder got new keys at that
 * moment, somebody who lost access can have read the file's key: it is stored
 * again under another one, and that copy is the file from then on.
 */
async function addUploaded(ctx: WriteContext, args: { key: Uint8Array; meta: SealedFileMeta }): Promise<{ id: string; sha256: string }> {
  const { meta } = args
  const ref = await addSealedFile(ctx, args)
  if (!ref.exposed) return meta
  try {
    rememberFileKey(ref.id, ref.key)
    const done = await Sharing.revokeAndReencryptFile({
      sealed: true,
      d: ref.d,
      id: meta.id,
      file_id: meta.id,
      name: meta.name,
      folder_id: meta.folderId ?? '',
      sha256: meta.sha256,
      size: meta.size,
      mime_type: meta.mimeType,
      encrypted: true,
      pubkey: ctx.pubkey,
    })
    return { id: done.newFileId, sha256: done.newHash }
  } catch (err) {
    if (err instanceof AccountChangedError) throw err
    // The file is saved and readable. Replacing the folder's keys is not
    // finished before it has looked for files added meanwhile, and counts this one.
    console.warn('Upload: a file added while its folder got new keys was not encrypted again yet', err)
    return meta
  }
}

/**
 * Encrypt a raw Uint8Array and upload it as an encrypted file.
 *
 * This is the analog of the legacy `Upload.uploadEncryptedFile(data, name, mimeType, folderId)`
 * that was referenced — but never defined — in the migration flow. The pipeline is the same as
 * `uploadFiles` but accepts an already-buffered Uint8Array rather than a browser File object.
 *
 * Used by the migration flow to re-encrypt plaintext blobs in place.
 */
export async function uploadEncryptedBytes(
  data: Uint8Array,
  name: string,
  mimeType: string,
  folderId?: string | null,
): Promise<void> {
  await Crypto.init()
  const fence = Keys.accountFence() ?? undefined
  if (!authPort.isConnected) throw new UploadNotSignedInError()
  const sealed = await writesSealed()
  if (folderId && !sealed) {
    Keys.assertFolderKeyUsable(folderId)
    await assertFolderHeld(folderId)
  }

  const fileId = Crypto.generateFileId()
  const plaintextHash = await Crypto.hash(data)

  const fileKey = Keys.generateFileKey()

  try {
    const encryptedData = await Crypto.encryptFile(data, fileKey)
    const encryptedHash = await Crypto.hash(encryptedData)

    const sign = uploadSigner(encryptedHash, encryptedData.length, fence)
    const authHeader = authPort.isConnected ? await sign() : null

    const encryptedFile = new Blob([encryptedData as BlobPart], { type: 'application/octet-stream' })
    const result = await API.uploadFile(encryptedFile, authHeader, 'e2e', { renewAuth: sign })
    const sha256 = (result.sha256 as string) || encryptedHash

    if (authPort.isConnected && sealed) {
      const ctx = await writeContext()
      Keys.assertAccount(fence)
      await addUploaded(ctx, {
        key: fileKey,
        meta: {
          id: fileId,
          name,
          folderId: folderId || null,
          sha256,
          plaintextHash,
          size: data.length,
          encryptedSize: encryptedData.length,
          mimeType: mimeType || 'application/octet-stream',
        },
      })
    } else if (authPort.isConnected) {
      Keys.assertAccount(fence)
      const ownerEnvelope = await Keys.wrapFileKeyForOwner(fileKey, fileId, getSigner())
      Keys.assertAccount(fence)
      if (folderId) await addWrappedKeyToFolder(folderId, fileId, fileKey, fence)

      const metadataEvent = await Events.createEncryptedFileMetadataEvent({
        fileId,
        sha256,
        name,
        size: data.length,
        encryptedSize: encryptedData.length,
        mimeType: mimeType || 'application/octet-stream',
        folderId: folderId ?? undefined,
        ownerEnvelope,
      })
      Keys.assertAccount(fence)
      await authPort.publishEvent(metadataEvent)
    } else {
      throw new UploadNotSignedInError()
    }
  } finally {
    Crypto.wipeKey(fileKey)
  }
}

/**
 * Copy a file to a different folder.
 *
 * Because every file is encrypted with a key derived from (root-or-folder-key,
 * fileId), a copy is not a metadata-only operation: the ciphertext produced by
 * the source key cannot be decrypted with the destination key. The pipeline is:
 *   1. Fetch the encrypted blob via the Blossom download URL.
 *   2. Derive the source file key (source folderId + fileId).
 *   3. Decrypt to plaintext.
 *   4. Call uploadEncryptedBytes, which assigns a new fileId, re-encrypts under
 *      the destination key, uploads, and publishes a new metadata event.
 *   5. Wipe both keys.
 *
 * The original file is not modified.
 */
export async function addWrappedKeyToFolder(
  folderId: string,
  fileId: string,
  fileKey: Uint8Array,
  fence?: AccountFence,
): Promise<void> {
  const pubkey = authPort.pubkey
  if (!pubkey) return
  Keys.assertAccount(fence)

  // Query the current folder event FIRST to get parentId for correct key derivation
  const events = await Relay.subscribe(
    { kinds: [30079], authors: [pubkey], '#d': [folderId], limit: 1 },
    5000,
  )

  const existingWrapped: Array<{ subject: string; envelope: string }> = []
  let folderName = ''
  let folderDescription = ''
  let parentId: string | undefined
  let encryptedFolderKey: string | undefined

  if (events.length === 0) {
    // Never publish a file into a folder the account does not hold (the
    // up-front assertFolderHeld normally stops this before any upload).
    throw new FolderNotHeldError(folderId)
  }

  const event = events[0]
  for (const tag of (event.tags ?? []) as string[][]) {
    if (tag[0] === 'wk' && tag.length >= 3) {
      existingWrapped.push({ subject: tag[1], envelope: tag[2] })
    } else if (tag[0] === 'key' && tag.length >= 2) {
      encryptedFolderKey = tag[1]
    } else if (tag[0] === 'parent' && tag.length >= 2) {
      parentId = tag[1]
    }
  }
  try {
    const content = JSON.parse(event.content as string) as Record<string, unknown>
    folderName = (content.name as string) ?? ''
    folderDescription = (content.description as string) ?? ''
  } catch { /* use defaults */ }

  // Our folder (authors: [pubkey] above): its relay key tag is authoritative.
  Keys.assertAccount(fence)
  const folderKey = await Keys.resolveOwnFolderKey(folderId, encryptedFolderKey, parentId ?? null, fence)
  const envelope = Keys.wrapFileKeyForFolder(fileKey, fileId, folderKey)

  // Replace or add this file's wrapped key
  const updated = existingWrapped.filter((wk) => wk.subject !== fileId)
  updated.push({ subject: fileId, envelope })

  if (!encryptedFolderKey) {
    const folderKeyHex = Crypto.bytesToHex(folderKey)
    encryptedFolderKey = await Keys.selfEncrypt(pubkey, folderKeyHex)
  }

  const folderEvent = await Events.createEncryptedFolderEvent({
    id: folderId,
    name: folderName,
    description: folderDescription,
    parentId,
    encryptedFolderKey,
    wrappedKeys: updated,
  })
  Keys.assertAccount(fence)
  await authPort.publishEvent(folderEvent)
}

export async function copyFile(
  file: StashFile,
  targetFolderId: string | null,
): Promise<void> {
  await Crypto.init()

  // Extract source file identity using the same multi-alias pattern as the
  // rest of the codebase (server returns various field names).
  const f = file as Record<string, unknown>
  const fileId = (file.id ?? f.file_id ?? f.fileId ?? f.d) as string | undefined

  if (!fileId) throw new Error('Cannot copy: file has no ID')
  if (!file.sha256) throw new Error('Cannot copy: file has no sha256')

  // 1. Fetch the encrypted blob.
  const downloadUrl = API.getDownloadURL(file.sha256)
  const response = await fetch(downloadUrl)
  if (!response.ok) throw new Error(`Download failed: ${response.status}`)
  const encryptedBuffer = await response.arrayBuffer()

  // 2. Get source key and decrypt (sealed, wrapped or derived: fileKeyFor decides).
  const sourceKey = await fileKeyFor(file)

  const plaintext = await Crypto.decryptFile(encryptedBuffer, sourceKey)
  Crypto.wipeKey(sourceKey)

  // 3. Re-encrypt under a fresh fileId in the target folder and upload.
  const name = file.name
  const mimeType = (file.mime_type ?? 'application/octet-stream') as string
  await uploadEncryptedBytes(plaintext, name, mimeType, targetFolderId)
}