import { useEffect, useState } from 'react'
import { Modal } from '@cloistr/ui/components'
import { useStash } from '../state/useStash'

/** What was refused because some files cannot be read, and the way out (spec R48). */
export interface AnywayOffer {
  title: string
  /** Why it was refused. */
  refusal: string
  /** "Delete the folder anyway", "Remove it anyway". */
  action: string
  /** Files that move to Trash, by name. */
  toTrash?: string[]
  /** What else goes, where it is true. */
  also?: string
  /** What may be lost. */
  warning: string
  run: () => Promise<void>
}

/** The refusal first; only from there the list and a second confirmation. */
export function RemoveAnywayDialog() {
  const { anywayOffer: offer, setAnywayOffer } = useStash()
  const [sure, setSure] = useState(false)
  useEffect(() => setSure(false), [offer])
  if (!offer) return null
  const close = () => setAnywayOffer(null)
  return (
    <Modal
      isOpen
      onClose={close}
      title={offer.title}
      size="sm"
      footer={
        <>
          <button type="button" className="selection-btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="selection-btn danger"
            onClick={() => {
              if (!sure) return setSure(true)
              close()
              void offer.run()
            }}
          >
            {sure ? `Yes, ${offer.action[0].toLowerCase()}${offer.action.slice(1)}` : `${offer.action}…`}
          </button>
        </>
      }
    >
      {!sure ? (
        <p role="alert">{offer.refusal}</p>
      ) : (
        <>
          {offer.toTrash &&
            (offer.toTrash.length > 0 ? (
              <>
                <p>{offer.toTrash.length === 1 ? 'This file moves' : `These ${offer.toTrash.length} files move`} to Trash:</p>
                <ul className="encrypt-old-list">
                  {offer.toTrash.map((name, i) => (
                    <li key={i}>{name}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>No file that can be read is in it.</p>
            ))}
          {offer.also && <p>{offer.also}</p>}
          <p role="alert">
            <strong>{offer.warning}</strong> This cannot be undone.
          </p>
        </>
      )}
    </Modal>
  )
}
