import { Button, Dialog, DialogBody, DialogHeader, Textarea, Typography } from '@material-tailwind/react'
import { Entity, MegalodonInterface } from 'megalodon'
import { useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import type { ComposeAttachment } from '@/utils/draft'

type Props = {
  media: Entity.Attachment | ComposeAttachment | undefined
  close: () => void
  client: MegalodonInterface
  onChange?: (description: string) => void
  onSaved?: (description: string) => void
}

export default function EditMedia(props: Props) {
  const [description, setDescription] = useState('')

  useEffect(() => {
    if (props.media) {
      if (props.media.description) setDescription(props.media.description)
      const f = async () => {
        if (!props.media?.id) return
        const res = await props.client.getMedia(props.media.id as string)
        if (res.data.description) {
          setDescription(res.data.description)
        }
      }
      f()
    }
  }, [props.media, props.client])

  const submit = async () => {
    if (!props.media || !props.client) return
    if (!props.media.id) {
      props.onSaved?.(description)
      props.close()
      return
    }
    await props.client.updateMedia(props.media.id, {
      description: description
    })
    props.onSaved?.(description)
  }

  const onClose = () => {
    setDescription('')
    props.close()
  }

  return (
    <Dialog open={props.media !== undefined} handler={onClose} size="xl">
      {props.media && (
        <>
          <DialogHeader>
            <FormattedMessage id="compose.edit_media.title" />
          </DialogHeader>
          <DialogBody className="max-h-full max-w-full">
            <div className="flex gap-2">
              <div className="w-1/4">
                <Typography>
                  <FormattedMessage id="compose.edit_media.label" />
                </Typography>
                <Textarea
                  id="description"
                  rows={4}
                  value={description}
                  onChange={ev => {
                    setDescription(ev.target.value)
                    props.onChange?.(ev.target.value)
                  }}
                />
                <Button className="mt-2" onClick={() => void submit()}>
                  <FormattedMessage id="compose.edit_media.submit" />
                </Button>
              </div>
              <div className="w-3/4">
                <img src={props.media.preview_url} className="object-cover m-auto" />
              </div>
            </div>
          </DialogBody>
        </>
      )}
      <></>
    </Dialog>
  )
}
