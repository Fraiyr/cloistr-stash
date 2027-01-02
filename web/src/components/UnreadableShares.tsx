// Shares that can never be read keep "Stop sharing" from knowing who has access
// (specs/folder-sharing, F12). Withdrawing one needs its id only.

import { useState } from 'react'
import { shortNpub } from '@cloistr/stash-core/recipient'
import { stopPorts, type UnreadableSharesError } from '@cloistr/stash-core/stopPorts'
import { formatDate } from './format'

export function UnreadableShares({ shares, onWithdrawn }: { shares: UnreadableSharesError['shares']; onWithdrawn: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const one = shares.length === 1
  const withdraw = async () => {
    const sure = confirm(
      `Withdraw ${one ? 'this share' : `these ${shares.length} shares`} for good? Whoever got ${one ? 'it' : 'them'} no longer finds ${one ? 'it' : 'them'} on the relay. ` +
        `If another app made ${one ? 'it' : 'them'}, ${one ? 'it is' : 'they are'} gone there as well.`,
    )
    if (!sure) return
    setBusy(true)
    setError(null)
    try {
      await (await stopPorts()).withdrawShares(shares.map((s) => s.id))
      onWithdrawn()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div>
      <p>{one ? 'This share is' : 'These shares are'} damaged, or from another app that uses your key:</p>
      <ul>
        {shares.slice(0, 5).map((s) => (
          <li key={s.id}>
            with {shortNpub(s.pubkey)}, from {formatDate(s.createdAt)} (record {s.id.slice(0, 8)})
          </li>
        ))}
        {shares.length > 5 && <li>and {shares.length - 5} more</li>}
      </ul>
      <button type="button" className="selection-btn danger" disabled={busy} onClick={() => void withdraw()}>
        {busy ? 'Withdrawing…' : `Withdraw ${one ? 'it' : 'them'}`}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
