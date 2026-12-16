import { DialsOverlay, dial } from '@avasapp/agent-bridge/dials'
import { createRoot } from 'react-dom/client'

export const theme = { tokens: () => ({ colors: { leaf: '#2d6a4f', sun: '#b7791f' } }), file: 'src/card.tsx' }

function Card() {
  const radius = dial.useNumber('card.radius', 12, { min: 0, max: 32, group: 'Card' })
  const background = dial.useToken('card.color', 'colors.leaf', '#2d6a4f', { group: 'Card' })
  const title = dial.useText('card.title', 'Monstera', { group: 'Card' })
  return (
    <div style={{ width: 240, padding: 16, borderRadius: radius, background, color: '#fff', font: '20px sans-serif' }}>{title}</div>
  )
}

export function mountCard(element: HTMLElement) {
  createRoot(element).render(
    <>
      <Card />
      <DialsOverlay />
    </>,
  )
}
