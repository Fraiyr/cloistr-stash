import { authPort } from './authBridge'
import { Keys, type AccountFence } from './keys'

/**
 * Signs the upload of these bytes, each time it is called, and only while the
 * account it began for is still signed in.
 */
export function uploadSigner(hash: string, size: number, fence?: AccountFence): () => Promise<string> {
  return async () => {
    Keys.assertAccount(fence)
    const header = await authPort.createUploadAuth(hash, size)
    Keys.assertAccount(fence)
    return header
  }
}
