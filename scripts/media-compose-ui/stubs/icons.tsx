import React from 'react'

const makeIcon = (name: string) => (props: React.SVGProps<SVGSVGElement>) =>
  <svg data-icon={name} width="16" height="16" aria-hidden="true" {...props} />

export const FaEnvelope = makeIcon('FaEnvelope')
export const FaFaceLaughBeam = makeIcon('FaFaceLaughBeam')
export const FaGlobe = makeIcon('FaGlobe')
export const FaListCheck = makeIcon('FaListCheck')
export const FaLock = makeIcon('FaLock')
export const FaLockOpen = makeIcon('FaLockOpen')
export const FaPaperPlane = makeIcon('FaPaperPlane')
export const FaPaperclip = makeIcon('FaPaperclip')
export const FaPencil = makeIcon('FaPencil')
export const FaXmark = makeIcon('FaXmark')
export const FaUsers = makeIcon('FaUsers')
export const FaTrash = makeIcon('FaTrash')
