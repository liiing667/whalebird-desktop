import React from 'react'

export const Button = React.forwardRef<HTMLButtonElement, any>(function Button(props, ref) {
  const { children, loading, ...rest } = props
  return (
    <button ref={ref} type="button" {...rest} disabled={rest.disabled || loading}>
      {children}
    </button>
  )
})

export const IconButton = React.forwardRef<HTMLButtonElement, any>(function IconButton(props, ref) {
  const { children, ...rest } = props
  return (
    <button ref={ref} type="button" {...rest}>
      {children}
    </button>
  )
})

export function Checkbox(props: any) {
  const { label, checked, onChange, id, ...rest } = props
  return (
    <label htmlFor={id}>
      <input id={id} type="checkbox" checked={Boolean(checked)} onChange={onChange} {...rest} />
      <span>{label}</span>
    </label>
  )
}

export const Input = React.forwardRef<HTMLInputElement, any>(function Input(props, ref) {
  const { containerProps: _containerProps, color: _color, ...rest } = props
  return <input ref={ref} {...rest} />
})

export const Textarea = React.forwardRef<HTMLTextAreaElement, any>(function Textarea(props, ref) {
  const { containerProps: _containerProps, color: _color, ...rest } = props
  return <textarea ref={ref} {...rest} />
})

export function List(props: any) {
  return <ul {...props} />
}

export function ListItem(props: any) {
  const { children, onClick, ...rest } = props
  return (
    <li onClick={onClick} {...rest}>
      {children}
    </li>
  )
}

export function Option(props: any) {
  return <option {...props} />
}

export function Popover(props: any) {
  return <div data-stub="popover">{props.children}</div>
}

export function PopoverHandler(props: any) {
  return <>{props.children}</>
}

export function PopoverContent(props: any) {
  return <div data-stub="popover-content">{props.children}</div>
}

export function Radio(props: any) {
  return <input type="radio" {...props} />
}

export function Select(props: any) {
  return <select {...props} />
}

export function Switch(props: any) {
  const { checked, onChange, ...rest } = props
  return <input type="checkbox" role="switch" checked={checked} onChange={onChange} {...rest} />
}

export function Dialog(props: any) {
  return props.open ? <div role="dialog">{props.children}</div> : null
}

export function DialogBody(props: any) {
  return <div>{props.children}</div>
}

export function DialogHeader(props: any) {
  return <div>{props.children}</div>
}

export function Typography(props: any) {
  return <span>{props.children}</span>
}

export function Alert(props: any) {
  return <div role="alert">{props.children}</div>
}
