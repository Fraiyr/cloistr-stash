import { useMemo } from 'react'
import { Header, NotificationProvider } from '@cloistr/ui/components'
import { SIGNER_URL } from '@cloistr/stash-core/serviceConfig'
import { useStash } from '../state/useStash'

/**
 * The shared header with Stash's own bell: the count and the window of the
 * sidebar's Notifications entry. Without the provider the bell would lead to
 * Space's notifications.
 */
export function StashHeader({ onOpenNotifications }: { onOpenNotifications: () => void }) {
  const { unreadNotificationCount: unreadCount } = useStash()
  const bell = useMemo(() => ({ unreadCount, onOpen: onOpenNotifications }), [unreadCount, onOpenNotifications])
  return (
    <NotificationProvider value={bell}>
      <Header activeServiceId="files" signerUrl={SIGNER_URL} />
    </NotificationProvider>
  )
}
