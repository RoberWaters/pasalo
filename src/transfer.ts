// Protocolo de transferencia sobre un DataChannel ordenado y fiable.
//
// Los mensajes de texto son control (JSON) y los binarios son trozos del archivo en curso:
//   offer → accept | reject → start → (binario)* → end → received
// Cualquiera de los dos lados puede mandar cancel. Como el canal conserva el orden y cada
// lado envía un archivo a la vez, los trozos no necesitan cabecera.

const CHUNK = 64 * 1024
const READ_BLOCK = 1024 * 1024
const HIGH_WATER = 1024 * 1024
const LOW_WATER = 256 * 1024
/** Cada tanto se juntan los trozos en un Blob, que el navegador puede llevar a disco. */
const FLUSH_BYTES = 8 * 1024 * 1024
const MAX_FILES_PER_OFFER = 100
const SPEED_WINDOW_MS = 3000
const NOTIFY_MS = 100

export type Status = 'pending' | 'queued' | 'active' | 'done' | 'rejected' | 'cancelled' | 'failed'

export type Item = {
  id: string
  batch: string
  direction: 'in' | 'out'
  name: string
  size: number
  status: Status
  bytes: number
  /** Bytes por segundo. */
  speed: number
  blob?: Blob
}

type FileInfo = { id: string; name: string; size: number; mime: string }

type Control =
  | { t: 'offer'; batch: string; files: FileInfo[] }
  | { t: 'accept'; batch: string }
  | { t: 'reject'; batch: string }
  | { t: 'start' | 'end' | 'received' | 'cancel'; id: string }

type Entry = Item & {
  mime: string
  file?: File
  chunks: ArrayBuffer[]
  chunkBytes: number
  parts: Blob[]
  samples: { at: number; bytes: number }[]
}

export type Channel = Pick<
  RTCDataChannel,
  'readyState' | 'bufferedAmount' | 'bufferedAmountLowThreshold' | 'onbufferedamountlow' | 'onmessage'
> & { send(data: string | ArrayBuffer): void }

const isFinal = (status: Status) => !['pending', 'queued', 'active'].includes(status)

function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
}

function isFileInfo(value: unknown): value is FileInfo {
  const f = value as FileInfo | null
  return (
    typeof f?.id === 'string' &&
    typeof f.name === 'string' &&
    typeof f.mime === 'string' &&
    Number.isSafeInteger(f.size) &&
    f.size >= 0
  )
}

export class Transfers {
  /** Se llama cuando un archivo llegó completo. */
  onReceived: (item: Item) => void = () => {}

  private entries = new Map<string, Entry>()
  private channel: Channel | null = null
  private receiving: Entry | null = null
  private pumping = false
  private wake = () => {}
  private listeners = new Set<() => void>()
  private snapshot: Item[] = []
  private timer: ReturnType<typeof setTimeout> | null = null

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  getSnapshot = () => this.snapshot

  attach(channel: Channel) {
    this.detach()
    this.channel = channel
    channel.bufferedAmountLowThreshold = LOW_WATER
    channel.onbufferedamountlow = () => this.wake()
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string') this.onControl(data)
      else this.onChunk(data)
    }
  }

  /** Se perdió la conexión: lo que estaba a medias ya no puede terminar. */
  detach() {
    if (this.channel) {
      this.channel.onmessage = null
      this.channel.onbufferedamountlow = null
      this.channel = null
    }
    for (const entry of this.entries.values()) if (!isFinal(entry.status)) this.finish(entry, 'failed')
    this.wake()
    this.publish()
  }

  offer(files: File[]) {
    if (!this.channel) return
    for (let i = 0; i < files.length; i += MAX_FILES_PER_OFFER) {
      const batch = randomId()
      const infos = files.slice(i, i + MAX_FILES_PER_OFFER).map((file) => {
        const info = { id: randomId(), name: file.name, size: file.size, mime: file.type }
        this.add(info, batch, 'out', file)
        return info
      })
      this.send({ t: 'offer', batch, files: infos })
    }
    this.publish()
  }

  respond(batch: string, accept: boolean) {
    for (const entry of this.pending(batch, 'in')) {
      if (accept) entry.status = 'queued'
      else this.finish(entry, 'rejected')
    }
    this.send({ t: accept ? 'accept' : 'reject', batch })
    this.publish()
  }

  cancel(id: string) {
    const entry = this.entries.get(id)
    if (!entry || isFinal(entry.status)) return
    this.finish(entry, 'cancelled')
    this.send({ t: 'cancel', id })
    this.wake()
    this.publish()
  }

  private add(info: FileInfo, batch: string, direction: 'in' | 'out', file?: File) {
    this.entries.set(info.id, {
      ...info,
      batch,
      direction,
      file,
      status: 'pending',
      bytes: 0,
      speed: 0,
      chunks: [],
      chunkBytes: 0,
      parts: [],
      samples: [],
    })
  }

  private pending(batch: string, direction: 'in' | 'out') {
    return [...this.entries.values()].filter(
      (e) => e.batch === batch && e.direction === direction && e.status === 'pending',
    )
  }

  private send(message: Control) {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(message))
  }

  private finish(entry: Entry, status: Status) {
    entry.status = status
    entry.speed = 0
    entry.file = undefined
    entry.chunks = []
    entry.parts = []
    if (this.receiving === entry) this.receiving = null
  }

  private onControl(data: string) {
    let message: Control
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    if (typeof message !== 'object' || message === null) return

    if (message.t === 'offer') {
      if (typeof message.batch !== 'string' || !Array.isArray(message.files)) return
      for (const info of message.files.slice(0, MAX_FILES_PER_OFFER)) {
        if (isFileInfo(info) && !this.entries.has(info.id)) this.add(info, message.batch, 'in')
      }
    } else if (message.t === 'accept' || message.t === 'reject') {
      for (const entry of this.pending(message.batch, 'out')) {
        if (message.t === 'accept') entry.status = 'queued'
        else this.finish(entry, 'rejected')
      }
      void this.pump()
    } else {
      const entry = this.entries.get(message.id)
      if (!entry || isFinal(entry.status)) return
      if (message.t === 'cancel') {
        this.finish(entry, 'cancelled')
        this.wake()
      } else if (message.t === 'start' && entry.direction === 'in' && entry.status === 'queued') {
        entry.status = 'active'
        this.receiving = entry
      } else if (message.t === 'end' && entry === this.receiving) {
        this.complete(entry)
      } else if (message.t === 'received' && entry.direction === 'out' && entry.status === 'active') {
        entry.bytes = entry.size
        this.finish(entry, 'done')
      }
    }
    this.publish()
  }

  private onChunk(data: ArrayBuffer) {
    // Sin archivo en curso son restos de uno cancelado.
    const entry = this.receiving
    if (!entry) return
    if (entry.bytes + data.byteLength > entry.size) return this.fail(entry)
    entry.chunks.push(data)
    entry.chunkBytes += data.byteLength
    if (entry.chunkBytes >= FLUSH_BYTES) this.flush(entry)
    this.progress(entry, entry.bytes + data.byteLength)
  }

  private flush(entry: Entry) {
    entry.parts.push(new Blob(entry.chunks))
    entry.chunks = []
    entry.chunkBytes = 0
  }

  private complete(entry: Entry) {
    if (entry.bytes !== entry.size) return this.fail(entry)
    this.flush(entry)
    const blob = new Blob(entry.parts, { type: entry.mime })
    this.finish(entry, 'done')
    entry.blob = blob
    this.send({ t: 'received', id: entry.id })
    this.onReceived(entry)
  }

  private fail(entry: Entry) {
    this.finish(entry, 'failed')
    this.send({ t: 'cancel', id: entry.id })
    this.publish()
  }

  /** Envía los archivos aceptados, de uno en uno. */
  private async pump() {
    if (this.pumping) return
    this.pumping = true
    try {
      for (;;) {
        const next = [...this.entries.values()].find((e) => e.direction === 'out' && e.status === 'queued')
        if (!next || !this.channel) break
        try {
          await this.sendFile(next, this.channel)
        } catch {
          // El archivo ya no se puede leer (movido, borrado, una carpeta) o el canal se cerró.
          if (!isFinal(next.status)) this.fail(next)
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private async sendFile(entry: Entry, channel: Channel) {
    const file = entry.file!
    const stopped = () => entry.status !== 'active' || this.channel !== channel
    entry.status = 'active'
    this.send({ t: 'start', id: entry.id })
    this.publish()

    for (let offset = 0; offset < file.size; offset += READ_BLOCK) {
      const block = await file.slice(offset, offset + READ_BLOCK).arrayBuffer()
      for (let start = 0; start < block.byteLength; start += CHUNK) {
        while (!stopped() && channel.bufferedAmount > HIGH_WATER) {
          await new Promise<void>((resolve) => (this.wake = resolve))
        }
        if (stopped()) return
        const chunk = block.slice(start, start + CHUNK)
        channel.send(chunk)
        const handed = offset + start + chunk.byteLength
        this.progress(entry, Math.max(entry.bytes, handed - channel.bufferedAmount))
      }
    }
    if (!stopped()) this.send({ t: 'end', id: entry.id })
  }

  private progress(entry: Entry, bytes: number) {
    entry.bytes = bytes
    const now = performance.now()
    const { samples } = entry
    if (!samples.length || now - samples[samples.length - 1].at >= NOTIFY_MS) samples.push({ at: now, bytes })
    while (samples.length > 2 && now - samples[0].at > SPEED_WINDOW_MS) samples.shift()
    const elapsed = now - samples[0].at
    if (elapsed >= NOTIFY_MS) entry.speed = ((bytes - samples[0].bytes) / elapsed) * 1000
    this.timer ??= setTimeout(() => this.publish(), NOTIFY_MS)
  }

  private publish() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.snapshot = [...this.entries.values()].map(
      ({ id, batch, direction, name, size, status, bytes, speed, blob }) => ({
        id, batch, direction, name, size, status, bytes, speed, blob,
      }),
    )
    for (const listener of this.listeners) listener()
  }
}
