import { createHmac, randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'

// El servidor solo presenta a los dos dispositivos: crea salas de dos plazas y
// reenvía los mensajes de negociación WebRTC. Nunca ve los archivos.

type Room = { id: string; host: WebSocket; guest: WebSocket | null }
type Env = Record<string, string | undefined>
type IceServer = { urls: string[]; username?: string; credential?: string }

const HEARTBEAT_MS = 25_000
const TURN_TTL_SECONDS = 24 * 60 * 60

const list = (value: string) => value.split(',').map((s) => s.trim()).filter(Boolean)

export function iceServers(env: Env = process.env, now = Date.now()): IceServer[] {
  const servers: IceServer[] = []
  const stun = list(env.STUN_URLS ?? 'stun:stun.l.google.com:19302')
  if (stun.length) servers.push({ urls: stun })

  const turn = list(env.TURN_URLS ?? '')
  if (turn.length && env.TURN_SECRET) {
    // Credenciales temporales de coturn (use-auth-secret).
    const username = String(Math.floor(now / 1000) + TURN_TTL_SECONDS)
    const credential = createHmac('sha1', env.TURN_SECRET).update(username).digest('base64')
    servers.push({ urls: turn, username, credential })
  } else if (turn.length && env.TURN_USERNAME && env.TURN_CREDENTIAL) {
    servers.push({ urls: turn, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL })
  }
  return servers
}

export function attachSignaling(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  const rooms = new Map<string, Room>()
  const roomOf = new Map<WebSocket, Room>()
  const alive = new WeakSet<WebSocket>()

  const send = (ws: WebSocket | null, message: object) => {
    if (ws?.readyState === ws?.OPEN) ws?.send(JSON.stringify(message))
  }

  function leave(ws: WebSocket, clean: boolean) {
    const room = roomOf.get(ws)
    if (!room) return
    roomOf.delete(ws)
    if (room.host === ws) {
      // Sin anfitrión no hay sala: el enlace deja de servir.
      rooms.delete(room.id)
      if (room.guest) roomOf.delete(room.guest)
      send(room.guest, { type: 'peer-left', clean })
    } else {
      room.guest = null
      send(room.host, { type: 'peer-left', clean })
    }
  }

  function endRoom(room: Room, by: WebSocket) {
    rooms.delete(room.id)
    for (const member of [room.host, room.guest]) {
      if (!member) continue
      roomOf.delete(member)
      if (member !== by) send(member, { type: 'ended' })
    }
  }

  function onMessage(ws: WebSocket, data: RawData) {
    let message: { type?: unknown; room?: unknown; data?: unknown }
    try {
      message = JSON.parse(String(data))
    } catch {
      return ws.close(1008)
    }
    if (typeof message !== 'object' || message === null) return ws.close(1008)
    const current = roomOf.get(ws)

    if (message.type === 'create' && !current) {
      const room: Room = { id: randomBytes(16).toString('base64url'), host: ws, guest: null }
      rooms.set(room.id, room)
      roomOf.set(ws, room)
      send(ws, { type: 'created', room: room.id, iceServers: iceServers() })
    } else if (message.type === 'join' && !current) {
      const room = typeof message.room === 'string' ? rooms.get(message.room) : undefined
      if (!room) return send(ws, { type: 'error', code: 'not-found' })
      if (room.guest) return send(ws, { type: 'error', code: 'full' })
      room.guest = ws
      roomOf.set(ws, room)
      send(ws, { type: 'joined', iceServers: iceServers() })
      send(room.host, { type: 'peer-joined' })
    } else if (message.type === 'signal' && current) {
      send(current.host === ws ? current.guest : current.host, { type: 'signal', data: message.data })
    } else if (message.type === 'end' && current) {
      endRoom(current, ws)
    }
  }

  wss.on('connection', (ws) => {
    alive.add(ws)
    ws.on('pong', () => alive.add(ws))
    ws.on('message', (data) => onMessage(ws, data))
    ws.on('error', () => ws.terminate())
    // 1000/1001: cierre voluntario o pestaña cerrada. Otro código: se cayó la red.
    ws.on('close', (code) => leave(ws, code === 1000 || code === 1001))
  })

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate()
        continue
      }
      alive.delete(ws)
      ws.ping()
    }
  }, HEARTBEAT_MS)
  heartbeat.unref()

  // En desarrollo, Vite usa el mismo servidor para su propio WebSocket: solo se atiende /ws.
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url?.split('?')[0] !== '/ws') {
      if (server.listenerCount('upgrade') === 1) socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })
  server.on('close', () => clearInterval(heartbeat))
}

/** IP de la interfaz con salida a la red. "Conectar" un socket UDP no envía ningún paquete. */
function lanAddress(): Promise<string | null> {
  if (process.env.LAN_IP) return Promise.resolve(process.env.LAN_IP)
  return new Promise((resolve) => {
    const socket = createSocket('udp4')
    const finish = (address: string | null) => {
      socket.close()
      resolve(address)
    }
    socket.once('error', () => finish(null))
    socket.connect(53, '8.8.8.8', () => finish(socket.address().address))
  })
}

/** Solo responde a quien abrió la app en localhost, para poner en el QR una IP que el celular alcance. */
export async function handleLan(req: IncomingMessage, res: ServerResponse) {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? '')
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.statusCode = local ? 200 : 404
  res.end(JSON.stringify({ address: local ? await lanAddress() : null }))
}
