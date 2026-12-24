import { apiUrl, hubUrl } from '../../config/env'
import type { ProcessingEvent } from '../../types/api'

const processingEvents = [
  'JobStarted',
  'JobProgressChanged',
  'JobStepChanged',
  'JobCompleted',
  'JobFailed',
  'JobCancelled',
] as const

type ProcessingEventName = (typeof processingEvents)[number]
type HubCallbacks = {
  onEvent: (name: ProcessingEventName, event: ProcessingEvent) => void
  onConnection: (connected: boolean, reconnected: boolean) => void
}

type HubMessage = {
  type?: number
  target?: string
  arguments?: unknown[]
  error?: string
}

type NegotiateResponse = {
  connectionToken?: string
  connectionId?: string
}

export class ProcessingHubClient {
  private socket: WebSocket | null = null
  private stopped = true
  private retryCount = 0
  private reconnectTimer: number | undefined
  private pingTimer: number | undefined
  private buffer = ''
  private handshaken = false
  private everConnected = false
  private callbacks?: HubCallbacks
  private jobId?: string

  start(jobId: string, callbacks: HubCallbacks) {
    this.stopped = false
    this.jobId = jobId
    this.callbacks = callbacks
    void this.connect()
  }

  stop() {
    this.stopped = true
    window.clearTimeout(this.reconnectTimer)
    window.clearInterval(this.pingTimer)
    this.socket?.close(1000, 'Leaving processing screen')
    this.socket = null
    this.callbacks = undefined
  }

  private async connect() {
    if (this.stopped)
      return
    try {
      const controller = new AbortController()
      const timeout = window.setTimeout(() => controller.abort(), 10_000)
      let negotiateResponse: Response
      try {
        negotiateResponse = await fetch(apiUrl('/hubs/processing/negotiate?negotiateVersion=1'), {
          method: 'POST',
          headers: { Accept: 'application/json' },
          credentials: 'include',
          signal: controller.signal,
        })
      } finally {
        window.clearTimeout(timeout)
      }
      if (!negotiateResponse.ok)
        throw new Error(`SignalR negotiation failed (${negotiateResponse.status}).`)
      const negotiation = await negotiateResponse.json() as NegotiateResponse
      const connectionId = negotiation.connectionToken ?? negotiation.connectionId
      if (!connectionId)
        throw new Error('SignalR negotiation returned no connection token.')
      if (this.stopped)
        return

      const url = hubUrl('/hubs/processing')
      url.searchParams.set('id', connectionId)
      const socket = new WebSocket(url)
      this.socket = socket
      this.buffer = ''
      this.handshaken = false
      socket.onopen = () => {
        socket.send(`${JSON.stringify({ protocol: 'json', version: 1 })}\u001e`)
      }
      socket.onmessage = message => this.receive(String(message.data))
      socket.onerror = () => socket.close()
      socket.onclose = () => this.handleClose()
    } catch {
      this.scheduleReconnect()
    }
  }

  private receive(chunk: string) {
    this.buffer += chunk
    const messages = this.buffer.split('\u001e')
    this.buffer = messages.pop() ?? ''

    for (const frame of messages) {
      if (!frame)
        continue
      let message: HubMessage
      try {
        message = JSON.parse(frame) as HubMessage
      } catch {
        this.socket?.close(1002, 'Invalid SignalR frame')
        return
      }

      if (!this.handshaken) {
        if (message.error) {
          this.socket?.close(1002, 'SignalR handshake failed')
          return
        }
        this.handshaken = true
        this.retryCount = 0
        this.send({ type: 1, target: 'SubscribeToJob', arguments: [this.jobId] })
        window.clearInterval(this.pingTimer)
        this.pingTimer = window.setInterval(() => this.send({ type: 6 }), 15_000)
        this.callbacks?.onConnection(true, this.everConnected)
        this.everConnected = true
        continue
      }

      if (message.type === 1 && processingEvents.includes(message.target as ProcessingEventName)) {
        const event = message.arguments?.[0]
        if (event && typeof event === 'object')
          this.callbacks?.onEvent(message.target as ProcessingEventName, event as ProcessingEvent)
      } else if (message.type === 7) {
        this.socket?.close(1000, 'SignalR server closed the connection')
        return
      }
    }
  }

  private send(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(`${JSON.stringify(message)}\u001e`)
  }

  private handleClose() {
    window.clearInterval(this.pingTimer)
    this.socket = null
    if (this.everConnected)
      this.callbacks?.onConnection(false, false)
    this.scheduleReconnect()
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer !== undefined)
      return
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.retryCount++, 5))
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = undefined
      void this.connect()
    }, delay)
  }
}
