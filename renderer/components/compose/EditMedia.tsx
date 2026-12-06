import { Button, Dialog, DialogBody, DialogHeader, Textarea, Typography } from '@material-tailwind/react'
import { MegalodonInterface } from 'megalodon'
import { useEffect, useRef, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import type { ComposeAttachment } from '@/utils/draft'

type Props = {
  media: ComposeAttachment | undefined
  close: () => void
  client: MegalodonInterface
  onChange: (description: string) => void
  onSave: (description: string) => void
}

export default function EditMedia(props: Props) {
  const [description, setDescription] = useState('')
  const editedRef = useRef(false)

  useEffect(() => {
    if (props.media) {
      let cancelled = false
      const media = props.media
      editedRef.current = false
      // Restore the locally stored description immediately. It is part of the
      // draft, so it must be available even if requesting the media fails.
      setDescription(media.description ?? '')
      const f = async () => {
        try {
          const res = await props.client.getMedia(media.id)
          if (cancelled) return
          if (!editedRef.current && res.data.description) {
            setDescription(res.data.description)
            props.onChange(res.data.description)
          }
        } catch (err) {
          console.error(err)
        }
      }
      f()
      return () => {
        cancelled = true
      }
    }
  }, [props.media?.id, props.client])

  const submit = async () => {
    if (!props.media || !props.client) return
    try {
      await props.client.updateMedia(props.media.id, {
        description: description
      })
      props.onSave(description)
    } catch (err) {
      console.error(err)
    }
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
                    editedRef.current = true
                    setDescription(ev.target.value)
                    // Persist as the user types as well. Closing the
                    // application before pressing submit must not lose the
                    // description from the draft.
                    props.onChange(ev.target.value)
                  }}
                />
                <Button className="mt-2" onClick={submit}>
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
