import { Transfers } from './transfer.ts'

export type Phase = 'starting' | 'waiting' | 'connecting' | 'connected' | 'lost' | 'ended' | 'error'
export type SessionState = {
  phase: Phase
  role: 'host' | 'guest'
  link: string | null
  message: string | null
  /** true si los datos pasan por TURN; null mientras no se sabe. */
  relayed: boolean | null
}

type ServerMessage =
  | { type: 'created'; room: string; iceServers: RTCIceServer[] }
  | { type: 'joined'; iceServers: RTCIceServer[] }
  | { type: 'peer-joined' | 'ended' }
  | { type: 'peer-left'; clean: boolean }
  | { type: 'signal'; data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit } }
  | { type: 'error'; code: 'not-found' | 'full' }

const ERRORS = {
  'not-found': 'Este enlace ya caducó. Genera un código nuevo en el otro dispositivo.',
  full: 'Esta sesión ya tiene dos dispositivos conectados.',
}

/** Dirección que el celular puede abrir: desde localhost hay que cambiarla por la IP de la red. */
async function shareableOrigin() {
  const url = new URL(location.origin)
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    const lan = await fetch('/api/lan').then((r) => r.json()).catch(() => null)
    if (lan?.address) url.hostname = lan.address
  }
  return url.origin
}

/** Une dos dispositivos: usa el WebSocket para negociar y deja un DataChannel en `transfers`. */
export class Session {
  readonly transfers: Transfers
  private state: SessionState
  private listeners = new Set<() => void>()
  private ws: WebSocket
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private iceServers: RTCIceServer[] = []
  private inbox: Promise<void> = Promise.resolve()
  private closed = false

  constructor(room: string | null, transfers: Transfers) {
    this.transfers = transfers
    this.state = { phase: 'starting', role: room ? 'guest' : 'host', link: null, message: null, relayed: null }
    this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
    this.ws.onopen = () => this.send(room ? { type: 'join', room } : { type: 'create' })
    // En cola: cada señal debe aplicarse antes de leer la siguiente.
    this.ws.onmessage = ({ data }) => {
      this.inbox = this.inbox.then(() => this.onMessage(JSON.parse(data))).catch(console.error)
    }
    this.ws.onclose = () => {
      // Ya conectados, los archivos no dependen del servidor.
      if (this.closed || this.state.phase === 'connected') return
      this.stop('error', 'No hay conexión con el servidor.')
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getSnapshot = () => this.state

  /** Cierra la sesión en los dos dispositivos y caduca el enlace. */
  end() {
    this.send({ type: 'end' })
    this.stop('ended')
  }

  /** Abandona sin caducar el enlace de otro (al desmontar o recargar). */
  dispose() {
    this.stop('ended')
  }

  private set(patch: Partial<SessionState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  private send(message: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message))
  }

  private stop(phase: Phase, message: string | null = null) {
    if (this.closed) return
    this.closed = true
    this.dropPeer()
    this.ws.close(1000)
    this.set({ phase, message, link: null, relayed: null })
  }

  private dropPeer() {
    const { pc, channel } = this
    this.pc = null
    this.channel = null
    if (channel) channel.onopen = channel.onclose = null
    pc?.close()
    this.transfers.detach()
  }

  /** El otro dispositivo ya no está. El anfitrión vuelve a mostrar el QR si la sala sigue viva. */
  private lost(message: string) {
    if (this.closed) return
    if (this.state.role === 'host' && this.ws.readyState === WebSocket.OPEN) {
      this.dropPeer()
      this.set({ phase: 'waiting', message, relayed: null })
    } else {
      this.stop('lost', message)
    }
  }

  private async onMessage(message: ServerMessage) {
    if (this.closed) return
    switch (message.type) {
      case 'created': {
        this.iceServers = message.iceServers
        const link = `${await shareableOrigin()}/#${message.room}`
        if (!this.closed) this.set({ phase: 'waiting', link })
        return
      }
      case 'joined':
        this.iceServers = message.iceServers
        this.set({ phase: 'connecting' })
        return
      case 'peer-joined': {
        const pc = this.createPeer()
        this.set({ phase: 'connecting', message: null, relayed: null })
        this.useChannel(pc, pc.createDataChannel('files'))
        await pc.setLocalDescription()
        this.send({ type: 'signal', data: { description: pc.localDescription } })
        return
      }
      case 'signal':
        return this.onSignal(message.data)
      case 'peer-left':
        // Si solo se cayó su WebSocket, el canal directo puede seguir vivo: decide el propio canal.
        if (!message.clean && this.channel?.readyState === 'open') return
        if (this.state.role === 'host') this.lost('El otro dispositivo se desconectó.')
        else this.stop('ended')
        return
      case 'ended':
        this.stop('ended')
        return
      case 'error':
        this.stop('error', ERRORS[message.code])
    }
  }

  private async onSignal({ description, candidate }: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
    if (description?.type === 'offer') {
      const pc = this.createPeer()
      pc.ondatachannel = ({ channel }) => this.useChannel(pc, channel)
      await pc.setRemoteDescription(description)
      await pc.setLocalDescription()
      this.send({ type: 'signal', data: { description: pc.localDescription } })
    } else if (description) {
      await this.pc?.setRemoteDescription(description)
    } else if (candidate && this.pc?.remoteDescription) {
      await this.pc.addIceCandidate(candidate)
    }
  }

  private createPeer() {
    this.dropPeer()
    const pc = new RTCPeerConnection({ iceServers: this.iceServers })
    this.pc = pc
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && this.pc === pc) this.send({ type: 'signal', data: { candidate } })
    }
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc || pc.connectionState !== 'failed') return
      this.lost(
        this.state.phase === 'connected'
          ? 'Se perdió la conexión con el otro dispositivo.'
          : 'La red no permitió conectar los dispositivos. Prueba con los dos en el mismo Wi-Fi.',
      )
    }
    return pc
  }

  private useChannel(pc: RTCPeerConnection, channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer'
    this.channel = channel
    // Antes de abrir, para no perder el primer mensaje del otro lado.
    this.transfers.attach(channel)
    const opened = async () => {
      if (this.pc !== pc) return
      this.set({ phase: 'connected', message: null })
      const relayed = await isRelayed(pc).catch(() => null)
      if (this.pc === pc) this.set({ relayed })
    }
    channel.onclose = () => {
      if (this.pc === pc) this.lost('El otro dispositivo se desconectó.')
    }
    if (channel.readyState === 'open') void opened()
    else channel.onopen = opened
  }
}

async function isRelayed(pc: RTCPeerConnection) {
  const stats = await pc.getStats()
  const reports = new Map<string, any>()
  stats.forEach((report) => reports.set(report.id, report))
  const all = [...reports.values()]
  const transport = all.find((r) => r.type === 'transport' && r.selectedCandidatePairId)
  const pair =
    reports.get(transport?.selectedCandidatePairId) ??
    all.find((r) => r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded')
  if (!pair) return null
  return [pair.localCandidateId, pair.remoteCandidateId].some((id) => reports.get(id)?.candidateType === 'relay')
}
