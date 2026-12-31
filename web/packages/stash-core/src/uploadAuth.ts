import { authPort } from './authBridge'
import { Keys, type AccountFence } from './keys'
import { assertNotSealing } from './sealJournal'

/**
 * Signs the upload of these bytes, each time it is called, and only while the
 * account it began for is still signed in and its Stash is not being sealed.
 * `isFile` is false for a public copy, which has no record that sealing touches.
 */
export function uploadSigner(hash: string, size: number, fence?: AccountFence, isFile = true): () => Promise<string> {
  return async () => {
    Keys.assertAccount(fence)
    // Its record would be refused after the upload; say so before the first byte.
    if (isFile && authPort.pubkey) await assertNotSealing(authPort.pubkey)
    Keys.assertAccount(fence)
    const header = await authPort.createUploadAuth(hash, size)
    Keys.assertAccount(fence)
    return header
  }
}
