import { exposeFrame } from '@avasapp/agent-bridge/dom'

// The pages allowed to drive this one: the example under either of its names.
exposeFrame({ allowedOrigins: [`http://localhost:${location.port}`, `http://127.0.0.1:${location.port}`] })

document.getElementById('greet')!.addEventListener('click', () => {
  const name = (document.getElementById('name') as HTMLInputElement).value
  document.getElementById('greeting')!.textContent = `Hello, ${name}`
})
