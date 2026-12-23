import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { WebSocket } from 'ws'
import { attachSignaling, iceServers } from '../server/signaling.ts'

const server = createServer()
let url = ''

before(async () => {
  attachSignaling(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`
})
after(() => server.close())

async function client() {
  const ws = new WebSocket(url)
  const inbox: any[] = []
  let notify = () => {}
  ws.on('message', (data) => {
    inbox.push(JSON.parse(String(data)))
    notify()
  })
  await once(ws, 'open')
  return {
    ws,
    send: (message: object) => ws.send(JSON.stringify(message)),
    async next() {
      while (!inbox.length) await new Promise<void>((resolve) => (notify = resolve))
      return inbox.shift()
    },
  }
}

async function pair() {
  const host = await client()
  host.send({ type: 'create' })
  const { room } = await host.next()
  const guest = await client()
  guest.send({ type: 'join', room })
  assert.equal((await guest.next()).type, 'joined')
  assert.equal((await host.next()).type, 'peer-joined')
  return { host, guest, room }
}

async function joinError(room: string) {
  const other = await client()
  other.send({ type: 'join', room })
  const reply = await other.next()
  other.ws.close()
  return reply.code
}

test('reenvía señales entre los dos y rechaza a un tercero', async () => {
  const { host, guest, room } = await pair()
  host.send({ type: 'signal', data: { a: 1 } })
  assert.deepEqual(await guest.next(), { type: 'signal', data: { a: 1 } })
  guest.send({ type: 'signal', data: { b: 2 } })
  assert.deepEqual(await host.next(), { type: 'signal', data: { b: 2 } })
  assert.equal(await joinError(room), 'full')
  host.ws.close()
  guest.ws.close()
})

test('el enlace expira cuando se va el anfitrión', async () => {
  const { host, guest, room } = await pair()
  host.ws.close(1000)
  assert.deepEqual(await guest.next(), { type: 'peer-left', clean: true })
  assert.equal(await joinError(room), 'not-found')
  guest.ws.close()
})

test('el invitado puede volver a entrar mientras la sesión siga abierta', async () => {
  const { host, guest, room } = await pair()
  guest.ws.terminate()
  assert.deepEqual(await host.next(), { type: 'peer-left', clean: false })
  const again = await client()
  again.send({ type: 'join', room })
  assert.equal((await again.next()).type, 'joined')
  host.ws.close()
  again.ws.close()
})

test('cualquiera de los dos puede cerrar la sesión y caducar el enlace', async () => {
  const { host, guest, room } = await pair()
  guest.send({ type: 'end' })
  assert.deepEqual(await host.next(), { type: 'ended' })
  assert.equal(await joinError(room), 'not-found')
  host.ws.close()
  guest.ws.close()
})

test('genera credenciales TURN temporales sin revelar el secreto', () => {
  const [stun, turn] = iceServers({ TURN_URLS: 'turn:t.example:3478', TURN_SECRET: 's3cret' }, 0)
  assert.match(stun.urls[0], /^stun:/)
  assert.equal(turn.username, '86400')
  assert.ok(turn.credential && !turn.credential.includes('s3cret'))
  assert.equal(iceServers({}).length, 1)
})
