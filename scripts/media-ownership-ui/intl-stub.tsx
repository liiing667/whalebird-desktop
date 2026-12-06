import React from 'react'

function interpolate(template: string, values?: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? `{${key}}`))
}

export function useIntl() {
  return {
    formatMessage(descriptor: { id?: string; defaultMessage?: string }, values?: Record<string, unknown>) {
      return interpolate(descriptor.defaultMessage ?? descriptor.id ?? '', values)
    }
  }
}

export function FormattedMessage(props: { id?: string; defaultMessage?: string; values?: Record<string, unknown> }) {
  return <>{interpolate(props.defaultMessage ?? props.id ?? '', props.values)}</>
}

export function IntlProvider({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
