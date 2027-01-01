// API client for communicating with the Stash backend.
//
// PORTED VERBATIM from legacy/js/api.js — same endpoints, headers, and request
// shapes (X-Blossom-Auth for blob ops, Authorization for metadata/folders/
// shares, X-Encryption mode on upload). Converted to a typed ESM singleton.

export type EncryptionMode = 'e2e' | 'server' | 'none'

/** Signed Nostr event passed to metadata/folder/share endpoints. */
export interface SignedEvent {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
  sig: string
}

export interface KeyringResponse {
  encrypted_root_key?: string
  [key: string]: unknown
}

export interface AuthStatus {
  authenticated?: boolean
  authorized?: boolean
  [key: string]: unknown
}

/** Permissive metadata shapes — server is source of truth; fields added as needed. */
export type FileMetadata = Record<string, unknown>
export type FolderMetadata = Record<string, unknown>
export type ShareInfo = Record<string, unknown>
export type QuotaInfo = Record<string, unknown>

// List endpoints return an object wrapping the array (server shape).
export interface FileListResponse {
  files: FileMetadata[]
}
export interface FolderListResponse {
  folders: FolderMetadata[]
}

/** A request the server refused, with its HTTP status. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The server's own name for the refusal, e.g. 'cannot_tell'. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** The server's words, which some routes wrap in JSON with a code. */
function refusal(body: string, status: number, fallback: string): ApiError {
  try {
    const { error, message } = JSON.parse(body) as { error?: unknown; message?: unknown }
    if (typeof message === 'string' && message) return new ApiError(message, status, typeof error === 'string' ? error : undefined)
    return new ApiError(fallback, status, typeof error === 'string' ? error : undefined)
  } catch {
    // plain text
  }
  // A page from a proxy on the way is not a sentence for the person.
  const said = body.trim()
  return new ApiError(said && said.length <= 200 && !said.startsWith('<') ? said : fallback, status)
}

const UPLOAD_ATTEMPTS = 5
const UPLOAD_WAIT_MAX_S = 30
// An upload's signature is good for 300 s (authBridge.ts).
const UPLOAD_AUTH_FRESH_MS = 240_000

interface UploadAnswer {
  status: number
  text: string
  retryAfter: string | null
}

/**
 * Send one upload. fetch reports no upload progress; XMLHttpRequest does (spec
 * R17). It is used only when someone asks for progress and it exists (a
 * browser): Node and other headless callers keep fetch.
 */
async function sendUpload(
  url: string,
  headers: Record<string, string>,
  body: FormData,
  onProgress?: (fraction: number) => void,
): Promise<UploadAnswer> {
  if (onProgress && typeof XMLHttpRequest !== 'undefined') {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', url)
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v)
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total))
      }
      xhr.onload = () =>
        resolve({ status: xhr.status, text: xhr.responseText, retryAfter: xhr.status === 503 ? xhr.getResponseHeader('Retry-After') : null })
      xhr.onerror = () => reject(new Error('Upload failed: the connection dropped'))
      xhr.send(body)
    })
  }
  const response = await fetch(url, { method: 'POST', headers, body })
  return { status: response.status, text: await response.text(), retryAfter: response.status === 503 ? response.headers.get('Retry-After') : null }
}

export const API = {
  baseURL: '',

  /** Signs a NIP-98 header for one request (wired by authBridge). */
  httpAuth: null as null | ((url: string, method: string) => Promise<string>),
  /** Set once the server refused an unsigned own-data read this page load. */
  ownReadsNeedSignature: false,

  /**
   * The absolute URL a NIP-98 'u' tag must name. From baseURL when it is
   * absolute (headless use sets it); only a relative baseURL, as the web app
   * uses, falls back to the page's origin.
   */
  absoluteURL(path: string): string {
    const base = /^https?:\/\//i.test(this.baseURL)
      ? this.baseURL
      : (globalThis as { window?: { location?: { origin?: string } } }).window?.location?.origin
    if (!base) {
      throw new Error('Cannot sign a request: set an absolute API base URL (configure apiBaseUrl) when running outside a browser')
    }
    return new URL(path, base).href
  },

  /**
   * GET the caller's own data (files, folders, shares, keyring), which the
   * server answers only to its owner:
   * a signer session cookie, if any, rides along with the plain request; on
   * 401 (no session) the request is signed with NIP-98 for its exact URL,
   * and later reads sign directly.
   */
  async ownGet(path: string): Promise<Response> {
    if (!this.ownReadsNeedSignature) {
      const response = await fetch(path)
      if (response.status !== 401 || !this.httpAuth) return response
      this.ownReadsNeedSignature = true
    }
    if (!this.httpAuth) return fetch(path)
    const url = this.absoluteURL(path)
    return fetch(path, { headers: { Authorization: await this.httpAuth(url, 'GET') } })
  },

  // Upload a file with Blossom auth. encryptionMode: 'e2e' (default), 'server', or 'none'.
  /**
   * Store the bytes. A busy file server (503) is waited for and asked again:
   * the same bytes are stored once, whatever became of the earlier attempt.
   * `renewAuth` signs again when `authHeader` would run out before a new try.
   */
  async uploadFile(
    file: File | Blob,
    authHeader?: string | null,
    encryptionMode: EncryptionMode = 'e2e',
    opts: { onProgress?: (fraction: number) => void; renewAuth?: () => Promise<string> } = {},
  ): Promise<FileMetadata> {
    const headers: Record<string, string> = {}
    if (authHeader) headers['X-Blossom-Auth'] = authHeader
    if (encryptionMode) headers['X-Encryption'] = encryptionMode

    let signedAt = Date.now()
    for (let attempt = 1; ; attempt++) {
      if (authHeader && opts.renewAuth && Date.now() - signedAt > UPLOAD_AUTH_FRESH_MS) {
        headers['X-Blossom-Auth'] = await opts.renewAuth()
        signedAt = Date.now()
      }
      const formData = new FormData()
      // The multipart filename reaches the server; never send the real one.
      formData.append('file', file, 'blob')
      const answer = await sendUpload(`${this.baseURL}/api/files`, headers, formData, opts.onProgress)
      if (answer.status >= 200 && answer.status < 300) {
        try {
          return JSON.parse(answer.text) as FileMetadata
        } catch {
          throw new Error('Upload failed: the server sent an unreadable answer')
        }
      }
      if (answer.status !== 503) {
        const why = answer.status === 413 ? 'The server does not take a file this large.' : `The server did not take this file (${answer.status}). Try again in a minute.`
        throw refusal(answer.text, answer.status, why)
      }
      if (attempt === UPLOAD_ATTEMPTS) throw new ApiError('The file server is busy. Try again in a minute.', 503)
      const asked = Number(answer.retryAfter)
      const seconds = Math.min(UPLOAD_WAIT_MAX_S, asked > 0 ? asked : 2 ** (attempt - 1))
      // Not all at the same moment again: up to half a second later.
      await new Promise((r) => setTimeout(r, seconds * 1000 + Math.random() * 500))
    }
  },

  async listFiles(pubkey?: string): Promise<FileListResponse> {
    const url = pubkey ? `${this.baseURL}/api/files?pubkey=${pubkey}` : `${this.baseURL}/api/files`
    const response = await this.ownGet(url)
    if (!response.ok) throw new Error(`Failed to list files: ${response.status}`)
    return response.json()
  },

  async publishMetadata(signedEvent: SignedEvent, authHeader?: string | null): Promise<unknown> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (authHeader) headers['Authorization'] = authHeader

    const response = await fetch(`${this.baseURL}/api/metadata`, {
      method: 'POST',
      headers,
      body: JSON.stringify(signedEvent),
    })
    if (!response.ok) {
      const error = await response.text()
      throw new Error(error || `Failed to publish metadata: ${response.status}`)
    }
    return response.json()
  },

  async getFile(id: string): Promise<FileMetadata> {
    const response = await this.ownGet(`${this.baseURL}/api/files/${id}`)
    if (!response.ok) throw new Error(`Failed to get file: ${response.status}`)
    return response.json()
  },

  /**
   * Delete stored bytes. The server refuses (409) bytes a live record names,
   * and any in a sealed drive, whose records it cannot read (spec R51).
   * `recordHandled` skips that check: only for a caller that has made sure
   * itself, from the records, that nothing else needs these bytes.
   */
  async deleteFile(sha256: string, authHeader?: string | null, opts: { recordHandled?: boolean } = {}): Promise<unknown> {
    const headers: Record<string, string> = {}
    if (authHeader) headers['X-Blossom-Auth'] = authHeader
    if (opts.recordHandled) headers['X-Stash-Record-Handled'] = '1'

    const response = await fetch(`${this.baseURL}/api/files/${sha256}`, { method: 'DELETE', headers })
    if (!response.ok) {
      throw refusal(await response.text(), response.status, `Failed to delete file: ${response.status}`)
    }
    return response.json()
  },

  getDownloadURL(sha256: string): string {
    return `${this.baseURL}/api/files/${sha256}/download`
  },

  async health(): Promise<boolean> {
    const response = await fetch(`${this.baseURL}/health`)
    return response.ok
  },

  async checkAuthStatus(authHeader?: string | null): Promise<AuthStatus> {
    const headers: Record<string, string> = {}
    if (authHeader) headers['Authorization'] = authHeader

    const response = await fetch(`${this.baseURL}/api/auth/status`, { headers })
    console.log('API: checkAuthStatus response status:', response.status, response.statusText)
    console.log('API: checkAuthStatus content-type:', response.headers.get('content-type'))

    if (!response.ok) throw new Error(`Failed to check auth status: ${response.status}`)

    const text = await response.text()
    console.log('API: checkAuthStatus raw response (first 200 chars):', text.substring(0, 200))
    try {
      return JSON.parse(text)
    } catch (err) {
      console.error('API: Failed to parse auth status response:', (err as Error).message)
      console.error('API: Full response text:', text)
      throw err
    }
  },

  async listFolders(pubkey: string, parentId: string | null = null): Promise<FolderListResponse> {
    let url = `${this.baseURL}/api/folders?pubkey=${pubkey}`
    if (parentId !== null) url += `&parent=${parentId}`
    const response = await this.ownGet(url)
    if (!response.ok) throw new Error(`Failed to list folders: ${response.status}`)
    return response.json()
  },

  async createFolder(signedEvent: SignedEvent, authHeader?: string | null): Promise<FolderMetadata> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (authHeader) headers['Authorization'] = authHeader

    const response = await fetch(`${this.baseURL}/api/folders`, {
      method: 'POST',
      headers,
      body: JSON.stringify(signedEvent),
    })
    if (!response.ok) {
      const error = await response.text()
      throw new Error(error || `Failed to create folder: ${response.status}`)
    }
    return response.json()
  },

  async getFolder(id: string, pubkey: string): Promise<FolderMetadata> {
    const response = await this.ownGet(`${this.baseURL}/api/folders/${id}?pubkey=${pubkey}`)
    if (!response.ok) throw new Error(`Failed to get folder: ${response.status}`)
    return response.json()
  },

  async deleteFolder(id: string, signedEvent: SignedEvent, authHeader?: string | null): Promise<unknown> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (authHeader) headers['Authorization'] = authHeader

    const response = await fetch(`${this.baseURL}/api/folders/${id}`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify(signedEvent),
    })
    if (!response.ok) {
      const error = await response.text()
      throw new Error(error || `Failed to delete folder: ${response.status}`)
    }
    return response.json()
  },

  async listFilesInFolder(pubkey: string, folderId = ''): Promise<FileListResponse> {
    const url = `${this.baseURL}/api/files?pubkey=${pubkey}&folder=${folderId}`
    const response = await this.ownGet(url)
    if (!response.ok) throw new Error(`Failed to list files: ${response.status}`)
    return response.json()
  },

  async listShares(pubkey: string, type = 'all'): Promise<ShareInfo[]> {
    const url = `${this.baseURL}/api/shares?pubkey=${pubkey}&type=${type}`
    const response = await this.ownGet(url)
    if (!response.ok) throw new Error(`Failed to list shares: ${response.status}`)
    return response.json()
  },

  async createShare(signedEvent: SignedEvent, authHeader?: string | null): Promise<ShareInfo> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (authHeader) headers['Authorization'] = authHeader

    const response = await fetch(`${this.baseURL}/api/shares`, {
      method: 'POST',
      headers,
      body: JSON.stringify(signedEvent),
    })
    if (!response.ok) {
      const error = await response.text()
      throw new Error(error || `Failed to create share: ${response.status}`)
    }
    return response.json()
  },

  /**
   * The caller's own quota. The server shows per-user numbers only to their
   * owner (NIP-98), so ask unsigned first: while quota is disabled that
   * answer is final and no signing round trip is spent.
   */
  async getQuota(sign: (url: string, method: string) => Promise<string>): Promise<QuotaInfo> {
    const path = `${this.baseURL}/api/quota`
    const probe = await fetch(path)
    if (!probe.ok) throw new Error(`Failed to get quota: ${probe.status}`)
    const info = (await probe.json()) as QuotaInfo
    if (!info.enabled) return info

    const url = this.absoluteURL(path)
    const response = await fetch(path, { headers: { Authorization: await sign(url, 'GET') } })
    if (!response.ok) throw new Error(`Failed to get quota: ${response.status}`)
    return response.json()
  },

  // Get the user's encrypted root key from Nostr (satisfies keys.ts ApiPort).
  async getKeyring(pubkey: string): Promise<KeyringResponse> {
    const response = await this.ownGet(`${this.baseURL}/api/keyring?pubkey=${pubkey}`)
    if (!response.ok) throw new Error(`Failed to get keyring: ${response.status}`)
    return response.json()
  },
}

export type ApiClient = typeof API
export default API
