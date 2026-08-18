}
import { NsContent } from '@common/models/common.model'

export namespace Download {
  export interface Item {
    filePath: string
    url: string
    content: NsContent.IContent
  }

  export interface downloadStatusInput {
    from: string
    identifier: string
    progress?: number
    status: string
  }
