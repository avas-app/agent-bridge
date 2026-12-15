import { QueryClient, QueryObserver } from '@tanstack/query-core'
import { type ReactElement, useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'

export type Plant = { id: string; name: string; species?: string; emoji: string; waterInDays: number }
export type Message = { id: string; icon: string; title: string; body: string; time: string; unread: boolean }

const api = async (path: string, init?: RequestInit) => {
  const res = await fetch(`/api/${path}`, init)
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  return res.json()
}

export const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })

function useQuery<T>(key: string[]): T | undefined {
  const [observer] = useState(() => new QueryObserver<T>(queryClient, { queryKey: key, queryFn: () => api(key[0]) }))
  const result = useSyncExternalStore(
    (cb) => observer.subscribe(cb),
    () => observer.getCurrentResult(),
  )
  return result.data
}

export const useSettings = create<{ theme: 'light' | 'dark'; setTheme: (t: 'light' | 'dark') => void }>()((set) => ({
  theme: localStorage.getItem('theme') === 'dark' ? 'dark' : 'light',
  setTheme: (theme) => set({ theme }),
}))
useSettings.subscribe((s) => localStorage.setItem('theme', s.theme))

const pathOf = () => location.hash.slice(1) || '/'
export const useRoute = create<{ path: string }>()(() => ({ path: pathOf() }))
addEventListener('hashchange', () => useRoute.setState({ path: pathOf() }))
export const navigate = (path: string) => {
  location.hash = path
  useRoute.setState({ path })
}

// The app's own subscribe layer; bridge.ts wraps it with createRealtimeTap.
type Listener = (data: unknown) => void
export const realtime = {
  wrap: (_channel: string, listener: Listener): { listener: Listener; unsubscribe: () => void } => ({
    listener,
    unsubscribe: () => {},
  }),
}
const source = new EventSource('/api/events')
const listeners = new Map<string, Set<Listener>>()
source.onmessage = (e) => {
  const { channel, data } = JSON.parse(e.data)
  for (const l of listeners.get(channel) ?? []) l(data)
}
function subscribe(channel: string, onMessage: Listener) {
  const { listener, unsubscribe } = realtime.wrap(channel, onMessage)
  const set = listeners.get(channel) ?? new Set()
  set.add(listener)
  listeners.set(channel, set)
  return () => {
    set.delete(listener)
    unsubscribe()
  }
}

const pill = (days: number) =>
  days < 0
    ? { text: `${-days} day${days === -1 ? '' : 's'} late`, tone: 'bad' }
    : days === 0
      ? { text: 'Water today', tone: 'warn' }
      : { text: `In ${days} days`, tone: 'ok' }

function Plants() {
  const plants = useQuery<Plant[]>(['plants'])
  return (
    <section>
      <div className="head">
        <div>
          <div className="eyebrow">My garden</div>
          <h1>Plants</h1>
          <div className="sub">{plants ? `${plants.length} plants` : 'Loading…'}</div>
        </div>
        <button className="primary" data-testid="add-plant" onClick={() => navigate('/new')}>
          + Add plant
        </button>
      </div>
      <div className="grid">
        {plants?.map((p) => {
          const { text, tone } = pill(p.waterInDays)
          return (
            <div className="card plant" key={p.id}>
              <div className="emoji">{p.emoji}</div>
              <div className="grow">
                <div className="name">{p.name}</div>
                <div className="muted">{p.species || '—'}</div>
              </div>
              <span className={`pill ${tone}`}>{text}</span>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function NewPlant() {
  const [name, setName] = useState('')
  const [species, setSpecies] = useState('')
  const [days, setDays] = useState('')
  const [error, setError] = useState('')
  const save = async () => {
    if (!name.trim()) return setError('Name is required')
    await api('plants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, species, waterInDays: Number(days) || 7 }),
    })
    await queryClient.invalidateQueries({ queryKey: ['plants'] })
    navigate('/')
  }
  return (
    <section className="form">
      <div className="eyebrow">New plant</div>
      <h1>Add plant</h1>
      <label>
        Name
        <input data-testid="plant-name" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Species (optional)
        <input aria-label="Species" placeholder="e.g. Ficus lyrata" value={species} onChange={(e) => setSpecies(e.target.value)} />
      </label>
      <label>
        Water every … days
        <input data-testid="water-days" aria-label="Water every days" value={days} onChange={(e) => setDays(e.target.value)} />
      </label>
      {error && <div className="error">{error}</div>}
      <div className="row">
        <button className="primary" data-testid="save-plant" onClick={save}>
          Save plant
        </button>
        <button className="ghost" onClick={() => navigate('/')}>
          Cancel
        </button>
      </div>
    </section>
  )
}

function Shop() {
  return (
    <section>
      <div className="eyebrow">Shop</div>
      <h1>Shop</h1>
      <div className="grid">
        {['🪴 Terracotta pot · $12', '🧴 Leaf shine · $8', '🌾 Potting mix · $15'].map((s) => (
          <div className="card" key={s}>{s}</div>
        ))}
      </div>
    </section>
  )
}

function Inbox() {
  const inbox = useQuery<Message[]>(['inbox'])
  const unread = inbox?.filter((m) => m.unread).length ?? 0
  return (
    <section>
      <div className="eyebrow">Updates</div>
      <h1>Inbox</h1>
      <div className="sub">{unread} unread</div>
      <div className="list">
        {inbox?.map((m) => (
          <div className="card msg" key={m.id}>
            <div className="icon">{m.icon}</div>
            <div className="grow">
              <div className="name">{m.title}</div>
              <div className="muted">{m.body}</div>
            </div>
            <div className="muted small">{m.time}</div>
            {m.unread && <span className="dot" />}
          </div>
        ))}
      </div>
    </section>
  )
}

function Settings() {
  const { theme, setTheme } = useSettings()
  return (
    <section>
      <div className="eyebrow">You</div>
      <h1>Settings</h1>
      <div className="card setting">
        <div className="grow name">Theme</div>
        <div className="seg">
          {(['light', 'dark'] as const).map((t) => (
            <button key={t} className={theme === t ? 'on' : ''} onClick={() => setTheme(t)}>
              {t === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

function App({ Hud }: { Hud?: () => ReactElement | null }) {
  const { path } = useRoute()
  const theme = useSettings((s) => s.theme)
  const flags = useQuery<{ shop: boolean }>(['flags'])
  const inbox = useQuery<Message[]>(['inbox'])
  const unread = inbox?.filter((m) => m.unread).length ?? 0
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(
    () =>
      subscribe('inbox:new', (data) =>
        queryClient.setQueryData<Message[]>(['inbox'], (old) => [data as Message, ...(old ?? [])]),
      ),
    [],
  )
  const tabs = [
    ['/', 'Plants'],
    ...(flags?.shop ? [['/shop', 'Shop']] : []),
    ['/inbox', 'Inbox'],
    ['/settings', 'Settings'],
  ]
  const Page = { '/': Plants, '/new': NewPlant, '/shop': Shop, '/inbox': Inbox, '/settings': Settings }[path] ?? Plants
  return (
    <>
      <header>
        <div className="brand">🌱 Sprout</div>
        <nav>
          {tabs.map(([to, label]) => (
            <a key={to} href={`#${to}`} className={path === to ? 'active' : ''} onClick={() => navigate(to)}>
              {label}
              {label === 'Inbox' && unread > 0 && <span className="badge">{unread}</span>}
            </a>
          ))}
        </nav>
      </header>
      <main>
        <Page />
      </main>
      {Hud && <Hud />}
    </>
  )
}

const root = createRoot(document.getElementById('root')!)
if ((window as any).__BRIDGE__) {
  import('./bridge').then(({ start, Hud }) => {
    start()
    root.render(<App Hud={Hud} />)
  })
} else {
  root.render(<App />)
}
