import { useEffect, useRef } from 'react'
import { apiFetch } from './api'

type Scope = 'shopping' | 'calendar' | 'finance' | 'family'
const updateEvent = 'family-hub:realtime-change'
const scopes: Scope[] = ['shopping', 'calendar', 'finance', 'family']
let connected = false

export const isFamilyRealtimeConnected = () => connected

function notify(scope: Scope | 'all') {
  window.dispatchEvent(new CustomEvent(updateEvent, {detail: scope}))
}

export function useFamilyRealtime(familyId: string | null) {
  useEffect(() => {
    if (!familyId || !('WebSocket' in window)) return
    let stopped = false
    let socket: WebSocket | null = null
    let opening: AbortController | null = null
    let retry: number | undefined
    let handshake: number | undefined
    let delay = 1000

    const close = () => {
      window.clearTimeout(retry)
      window.clearTimeout(handshake)
      retry = undefined
      connected = false
      opening?.abort()
      opening = null
      const previous = socket
      socket = null
      previous?.close()
    }
    const retryLater = () => {
      if (stopped || document.visibilityState !== 'visible') return
      window.clearTimeout(retry)
      retry = window.setTimeout(() => { retry = undefined; void connect() }, delay)
      delay = Math.min(delay * 2, 30000)
    }
    async function connect() {
      if (stopped || socket || opening || document.visibilityState !== 'visible') return
      const attempt = new AbortController()
      opening = attempt
      const timeout = window.setTimeout(() => attempt.abort(), 8000)
      try {
        const {ticket} = await apiFetch<{ticket: string}>('/realtime/ticket', {
          method: 'POST', signal: attempt.signal,
        })
        if (stopped || opening !== attempt) return
        if (typeof ticket !== 'string' || !ticket) { retryLater(); return }
        const url = new URL('/realtime', window.location.origin)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(url)
        socket = ws
        handshake = window.setTimeout(() => { if (socket === ws) ws.close() }, 8000)
        ws.onopen = () => { if (socket === ws) ws.send(ticket) }
        ws.onmessage = event => {
          if (socket !== ws) return
          try {
            const data = JSON.parse(event.data)
            if (data.type === 'ready') {
              window.clearTimeout(handshake)
              connected = true
              delay = 1000
              notify('all')
            } else if (connected && data.type === 'changed' && scopes.includes(data.scope)) {
              notify(data.scope)
            }
          } catch { /* Ignore malformed messages. */ }
        }
        ws.onclose = () => {
          if (socket !== ws) return
          window.clearTimeout(handshake)
          socket = null
          connected = false
          retryLater()
        }
      } catch {
        if (opening === attempt) retryLater()
      } finally {
        window.clearTimeout(timeout)
        if (opening === attempt) opening = null
      }
    }

    const visibilityChanged = () => {
      if (document.visibilityState === 'visible') {
        notify('all')
        void connect()
      } else {
        close()
      }
    }

    // Reconcile signals lost during a disconnect or backend restart.
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') notify('all')
    }, 30000)
    document.addEventListener('visibilitychange', visibilityChanged)
    window.addEventListener('online', visibilityChanged)
    void connect()
    return () => {
      stopped = true
      close()
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', visibilityChanged)
      window.removeEventListener('online', visibilityChanged)
    }
  }, [familyId])
}

export function useRealtimeRefresh(scope: Scope | 'all', callback: () => void | Promise<unknown>, blocked=false, enabled=true) {
  const latest = useRef({callback, blocked})
  latest.current = {callback, blocked}

  useEffect(() => {
    if (!enabled) return
    let timer: number | undefined
    let pending = false
    let active = true
    let loading = false
    const flush = async () => {
      timer = undefined
      if (!pending || !active) return
      if (loading || latest.current.blocked || document.querySelector('dialog[open]')) {
        timer = window.setTimeout(flush, 500)
        return
      }
      pending = false
      loading = true
      try { await latest.current.callback() } catch { /* Screens show errors through their own loaders. */ }
      finally { loading = false }
    }
    const changed = (event: Event) => {
      const updated = (event as CustomEvent<Scope | 'all'>).detail
      if (scope !== 'all' && updated !== 'all' && updated !== scope && updated !== 'family') return
      pending = true
      if (timer === undefined) timer = window.setTimeout(flush, 120)
    }
    window.addEventListener(updateEvent, changed)
    return () => {
      active = false
      window.clearTimeout(timer)
      window.removeEventListener(updateEvent, changed)
    }
  }, [scope, enabled])
}
