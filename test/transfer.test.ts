import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Transfers, type Channel, type Item } from '../src/transfer.ts'

/** Dos canales unidos que entregan en orden y vacían su búfer poco a poco. */
function connect(a: Transfers, b: Transfers) {
  const make = () => ({
    readyState: 'open',
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    onbufferedamountlow: null,
    onmessage: null,
  }) as unknown as Channel & { bufferedAmount: number; maxBuffered: number }
  let delivered = 0
  let interrupt = () => {}
  /** Se cumple con la transferencia a medias, sin depender de la velocidad del equipo. */
  const midway = new Promise<void>((resolve) => (interrupt = resolve))
  const [ca, cb] = [make(), make()]
  const link = (from: typeof ca, to: typeof ca) => {
    from.maxBuffered = 0
    from.send = (data) => {
      const size = typeof data === 'string' ? data.length : data.byteLength
      from.bufferedAmount += size
      from.maxBuffered = Math.max(from.maxBuffered, from.bufferedAmount)
      setImmediate(() => {
        const before = from.bufferedAmount
        from.bufferedAmount -= size
        to.onmessage?.call(to as any, { data } as MessageEvent)
        delivered += size
        if (delivered > 5 * 1024 * 1024) interrupt()
        const low = from.bufferedAmountLowThreshold
        if (before > low && from.bufferedAmount <= low) from.onbufferedamountlow?.call(from as any, {} as Event)
      })
    }
  }
  link(ca, cb)
  link(cb, ca)
  a.attach(ca)
  b.attach(cb)
  return { channel: ca, midway }
}

async function until(transfers: Transfers, check: (items: Item[]) => boolean) {
  while (!check(transfers.getSnapshot())) {
    await new Promise<void>((resolve) => {
      const off = transfers.subscribe(() => {
        off()
        resolve()
      })
    })
  }
  return transfers.getSnapshot()
}

function randomFile(name: string, size: number) {
  const data = new Uint8Array(size)
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(data.subarray(i, Math.min(size, i + 65536)))
  return { data, file: new File([data], name) }
}

const settled = (items: Item[]) =>
  items.length > 0 && items.every((i) => !['pending', 'queued', 'active'].includes(i.status))

test('envía varios archivos en ambas direcciones sin alterar un byte', { timeout: 20_000 }, async () => {
  const [a, b] = [new Transfers(), new Transfers()]
  const { channel } = connect(a, b)
  const big = randomFile('grande.bin', 10 * 1024 * 1024 + 7)
  const empty = randomFile('vacío.txt', 0)
  const back = randomFile('vuelta.bin', 300_000)
  a.offer([big.file, empty.file])
  b.offer([back.file])
  await until(b, (items) => items.length === 3)
  await until(a, (items) => items.length === 3)
  assert.ok(b.getSnapshot().every((i) => i.bytes === 0), 'nada se envía antes de aceptar')

  b.respond(b.getSnapshot().find((i) => i.direction === 'in')!.batch, true)
  a.respond(a.getSnapshot().find((i) => i.direction === 'in')!.batch, true)
  const [atA, atB] = [await until(a, settled), await until(b, settled)]
  assert.ok([...atA, ...atB].every((i) => i.status === 'done'))

  const bytes = async (items: Item[], name: string) =>
    new Uint8Array(await items.find((i) => i.name === name)!.blob!.arrayBuffer())
  assert.deepEqual(await bytes(atB, 'grande.bin'), big.data)
  assert.equal((await bytes(atB, 'vacío.txt')).length, 0)
  assert.deepEqual(await bytes(atA, 'vuelta.bin'), back.data)
  assert.ok(channel.maxBuffered < 1.2 * 1024 * 1024, 'respeta el límite del búfer')
})

test('rechazar no envía nada', { timeout: 5000 }, async () => {
  const [a, b] = [new Transfers(), new Transfers()]
  connect(a, b)
  a.offer([randomFile('x', 10).file])
  const [offer] = await until(b, (items) => items.length === 1)
  b.respond(offer.batch, false)
  assert.equal((await until(a, settled))[0].status, 'rejected')
  assert.equal(b.getSnapshot()[0].blob, undefined)
})

for (const side of ['emisor', 'receptor']) {
  test(`el ${side} cancela a mitad y el siguiente archivo llega bien`, { timeout: 20_000 }, async () => {
    const [a, b] = [new Transfers(), new Transfers()]
    const { midway } = connect(a, b)
    const second = randomFile('segundo', 200_000)
    a.offer([randomFile('primero', 30 * 1024 * 1024).file, second.file])
    const [first] = await until(b, (items) => items.length === 2)
    b.respond(first.batch, true)
    const who = side === 'emisor' ? a : b
    await midway
    who.cancel(first.id)
    const items = await until(b, settled)
    await until(a, settled)
    assert.deepEqual(items.map((i) => i.status), ['cancelled', 'done'])
    assert.deepEqual(new Uint8Array(await items[1].blob!.arrayBuffer()), second.data)
  })
}

test('si se corta la conexión, lo pendiente falla y se puede seguir al reconectar', { timeout: 20_000 }, async () => {
  const [a, b] = [new Transfers(), new Transfers()]
  const { midway } = connect(a, b)
  a.offer([randomFile('cortado', 30 * 1024 * 1024).file])
  const [first] = await until(b, (items) => items.length === 1)
  b.respond(first.batch, true)
  await midway
  a.detach()
  b.detach()
  assert.equal(a.getSnapshot()[0].status, 'failed')
  assert.equal(b.getSnapshot()[0].status, 'failed')

  connect(a, b)
  a.offer([randomFile('nuevo', 1000).file])
  const items = await until(b, (all) => all.length === 2)
  b.respond(items[1].batch, true)
  assert.equal((await until(b, settled))[1].status, 'done')
})
