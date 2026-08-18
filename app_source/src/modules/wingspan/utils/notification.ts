}
import { Notification } from 'electron'
import { NsContent } from '@common/models/common.model'

export function notify(notificationData: { title: string; body: string }) {
  new Notification(notificationData).show()
}

export function notifyDownloadSuccess(content: NsContent.IContent) {
  notify({
    title: content.name,
    body: 'Download is successful !',
  })
}

export function notifyDownloadFailure(content: NsContent.IContent) {
  notify({
    title: content.name,
    body: 'Download failed !',
  })
