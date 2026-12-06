import React from 'react'

const makeIcon = (name: string) => (props: React.SVGProps<SVGSVGElement>) =>
  <svg data-icon={name} width="16" height="16" aria-hidden="true" {...props} />

export const FaPencil = makeIcon('FaPencil')
export const FaXmark = makeIcon('FaXmark')
