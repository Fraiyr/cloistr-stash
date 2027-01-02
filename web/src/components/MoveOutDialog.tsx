// A move out of a shared folder: its people keep the keys they have
// (specs/folder-sharing, F5).

import { Modal } from '@cloistr/ui/components'
import { useStash } from '../state/useStash'
import { count, peopleText } from './peopleText'

export interface MoveOutOffer {
  names: string[]
  /** The shared folders they leave, and who has each. */
  leaving: { id: string; name: string; people: string[] }[]
  run: (reencrypt: boolean) => Promise<void>
}

export function MoveOutDialog() {
  const { moveOutOffer: offer, setMoveOutOffer } = useStash()
  if (!offer) return null
  const close = () => setMoveOutOffer(null)
  const go = (reencrypt: boolean) => {
    close()
    void offer.run(reencrypt)
  }
  const one = offer.names.length === 1
  return (
    <Modal
      isOpen
      onClose={close}
      title={one ? `Move “${offer.names[0]}” out of a shared folder?` : `Move ${count(offer.names.length, 'file')} out of a shared folder?`}
      size="sm"
      footer={
        <div className="dialog-actions">
          <button type="button" className="selection-btn" onClick={close}>
            Cancel
          </button>
          <button type="button" className="selection-btn" onClick={() => go(false)}>
            Only move
          </button>
          <button type="button" className="selection-btn primary" onClick={() => go(true)}>
            Move and re-encrypt
          </button>
        </div>
      }
    >
      {offer.leaving.map((f) => (
        <p key={f.id}>
          “{f.name}” is shared with {peopleText(f.people)}, who can still open {one ? 'the file' : 'the files'} after the move.
        </p>
      ))}
      <p>
        Re-encrypting ends that. {one ? 'The file gets' : 'Each file gets'} a new key and is uploaded again; earlier versions are removed, and public
        links stop working.
      </p>
      <p className="stash-muted">If you only move, “Manage access” of the shared folder keeps listing what is still open.</p>
    </Modal>
  )
}
