import QRCode from 'qrcode'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { formatBytes } from './format.ts'
import { Session, type SessionState } from './session.ts'
import { Transfers, type Item } from './transfer.ts'

function save({ name, blob }: Item) {
  if (!blob) return
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Vive toda la página, para que lo recibido siga ahí aunque cambie la sesión. */
const transfers = new Transfers()
transfers.onReceived = save

const roomFromUrl = () => location.hash.slice(1) || null

export function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const next = new Session(roomFromUrl(), transfers)
    setSession(next)
    return () => next.dispose()
  }, [attempt])

  useEffect(() => {
    const restart = () => setAttempt((n) => n + 1)
    addEventListener('hashchange', restart)
    return () => removeEventListener('hashchange', restart)
  }, [])

  if (!session) return null
  return (
    <Main
      session={session}
      onReconnect={() => setAttempt((n) => n + 1)}
      onNew={() => {
        history.replaceState(null, '', location.pathname)
        setAttempt((n) => n + 1)
      }}
    />
  )
}

function Main({ session, onReconnect, onNew }: { session: Session; onReconnect: () => void; onNew: () => void }) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const items = useSyncExternalStore(transfers.subscribe, transfers.getSnapshot)
  const connected = state.phase === 'connected'
  const busy = items.some((i) => i.status === 'active' || i.status === 'queued')

  useEffect(() => {
    if (!busy) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [busy])

  const dragging = useFileDrop(connected)
  const offers = [...new Set(items.filter((i) => i.direction === 'in' && i.status === 'pending').map((i) => i.batch))]
  const listed = items.filter((i) => !offers.includes(i.batch)).reverse()

  return (
    <div className="page">
      <header>
        <img src="/icon.svg" alt="" width="32" height="32" />
        <h1>Pásalo</h1>
        {connected && (
          <button className="quiet" onClick={() => session.end()}>
            Cerrar sesión
          </button>
        )}
      </header>

      <main>
        <Connection state={state} onReconnect={onReconnect} onNew={onNew} />
        {connected && <Picker dragging={dragging} />}
        {offers.map((batch) => (
          <Offer key={batch} batch={batch} files={items.filter((i) => i.batch === batch)} />
        ))}
        {listed.length > 0 && (
          <section aria-labelledby="files">
            <h2 id="files">Archivos</h2>
            <ul className="files">
              {listed.map((item) => (
                <FileRow key={item.id} item={item} />
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  )
}

function Connection({ state, onReconnect, onNew }: { state: SessionState; onReconnect: () => void; onNew: () => void }) {
  switch (state.phase) {
    case 'waiting':
      return <Invite link={state.link!} message={state.message} />
    case 'starting':
    case 'connecting':
      return <Notice title="Conectando…">Un momento, los dispositivos se están encontrando.</Notice>
    case 'connected':
      return (
        <p className="status" role="status">
          <span className="dot" /> Conectados
          {state.relayed !== null && (
            <span className="muted">
              {state.relayed ? '· cifrado, a través de un servidor de respaldo' : '· cifrado, directo entre los dos'}
            </span>
          )}
        </p>
      )
    case 'lost':
      return (
        <Notice title="Conexión perdida" action={<button onClick={onReconnect}>Reconectar</button>}>
          {state.message}
        </Notice>
      )
    case 'ended':
      return (
        <Notice title="Sesión cerrada" action={<button onClick={onNew}>Nueva sesión</button>}>
          El enlace ya no funciona.
        </Notice>
      )
    case 'error':
      return (
        <Notice title="No se pudo conectar" action={<button onClick={onNew}>Nueva sesión</button>}>
          {state.message}
        </Notice>
      )
  }
}

function Notice({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="notice" role="status">
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </section>
  )
}

function Invite({ link, message }: { link: string; message: string | null }) {
  const [qr, setQr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let current = true
    void QRCode.toDataURL(link, { margin: 2, width: 560, errorCorrectionLevel: 'M' }).then((url) => {
      if (current) setQr(url)
    })
    return () => {
      current = false
    }
  }, [link])

  return (
    <section className="invite">
      {message && (
        <p className="alert" role="status">
          {message}
        </p>
      )}
      <div className="qr">{qr && <img src={qr} alt="Código QR para conectar el otro dispositivo" />}</div>
      <div>
        <h2>Escanéalo con la cámara del celular</h2>
        <p className="muted">Los archivos pasan de un dispositivo al otro, sin guardarse en la nube. El enlace caduca al cerrar esta página.</p>
        <div className="link">
          <code>{link}</code>
          {navigator.clipboard && (
            <button
              className="quiet"
              onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => {})}
            >
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

function Picker({ dragging }: { dragging: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <section className={dragging ? 'picker over' : 'picker'}>
      <button onClick={() => input.current?.click()}>Elegir archivos</button>
      <p className="muted drop-hint">{dragging ? 'Suéltalos para enviarlos' : 'o arrástralos a cualquier parte de la página'}</p>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          transfers.offer([...(event.target.files ?? [])])
          event.target.value = ''
        }}
      />
    </section>
  )
}

function Offer({ batch, files }: { batch: string; files: Item[] }) {
  const total = files.reduce((sum, f) => sum + f.size, 0)
  return (
    <section className="offer" role="alert">
      <h2>{files.length === 1 ? '¿Recibir este archivo?' : `¿Recibir ${files.length} archivos?`}</h2>
      <ul>
        {files.map((f) => (
          <li key={f.id}>
            <span className="name">{f.name}</span>
            <span className="size">{formatBytes(f.size)}</span>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button onClick={() => transfers.respond(batch, true)}>Recibir {formatBytes(total)}</button>
        <button className="quiet" onClick={() => transfers.respond(batch, false)}>
          Rechazar
        </button>
      </div>
    </section>
  )
}

function describe(item: Item) {
  const incoming = item.direction === 'in'
  switch (item.status) {
    case 'pending':
      return 'Esperando que acepten'
    case 'queued':
      return 'En cola'
    case 'active':
      return `${formatBytes(item.bytes)} de ${formatBytes(item.size)}${item.speed ? ` · ${formatBytes(item.speed)}/s` : ''}`
    case 'done':
      return `${incoming ? 'Recibido' : 'Enviado'} · ${formatBytes(item.size)}`
    case 'rejected':
      return 'Rechazado'
    case 'cancelled':
      return 'Cancelado'
    case 'failed':
      return 'No se completó'
  }
}

function FileRow({ item }: { item: Item }) {
  const open = item.status === 'pending' || item.status === 'queued' || item.status === 'active'
  const percent = item.size ? Math.floor((item.bytes / item.size) * 100) : 0
  return (
    <li className={`file ${item.status}`}>
      <span className="arrow" aria-label={item.direction === 'in' ? 'Entrante' : 'Saliente'} role="img">
        {item.direction === 'in' ? '↓' : '↑'}
      </span>
      <div className="info">
        <span className="name">{item.name}</span>
        <span className="detail">{describe(item)}</span>
        {item.status === 'active' && <progress max={100} value={percent} aria-label={`Progreso de ${item.name}`} />}
      </div>
      {item.status === 'active' && <span className="percent">{percent} %</span>}
      {open && (
        <button className="quiet" onClick={() => transfers.cancel(item.id)} aria-label={`Cancelar ${item.name}`}>
          Cancelar
        </button>
      )}
      {item.blob && (
        <button className="quiet" onClick={() => save(item)} aria-label={`Guardar ${item.name}`}>
          Guardar
        </button>
      )}
    </li>
  )
}

/** Acepta archivos soltados en cualquier parte. Sin conexión evita que el navegador los abra. */
function useFileDrop(enabled: boolean) {
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files')
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = enabled ? 'copy' : 'none'
      setDragging(enabled)
    }
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false)
    }
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      setDragging(false)
      if (enabled) transfers.offer([...event.dataTransfer!.files])
    }
    addEventListener('dragover', over)
    addEventListener('dragleave', leave)
    addEventListener('drop', drop)
    return () => {
      removeEventListener('dragover', over)
      removeEventListener('dragleave', leave)
      removeEventListener('drop', drop)
      setDragging(false)
    }
  }, [enabled])
  return dragging
}
