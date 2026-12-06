export function useToast() {
  return (payload: { text: string; type?: string }) => {
    const globalTarget = globalThis as unknown as { __COMPOSE_TOASTS__?: Array<unknown> }
    globalTarget.__COMPOSE_TOASTS__ ??= []
    globalTarget.__COMPOSE_TOASTS__.push(payload)
  }
}
