import './lib/polyfills'
import './index.css'
import './lib/prefs'
import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

class Safety extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false }
  static getDerivedStateFromError = () => ({ broken: true })
  componentDidCatch(e: Error) {
    console.error(e)
  }
  render() {
    if (!this.state.broken) return this.props.children
    return (
      <div className="screen grid place-items-center bg-board p-6 text-center">
        <div>
          <h1 className="text-2xl">Something broke</h1>
          <p className="my-3 text-muted">Reloading usually fixes it. Your messages are safe.</p>
          <button onClick={() => location.reload()} className="rounded-xl bg-pencil px-4 py-2 font-medium text-on-pencil">Reload Hallway</button>
        </div>
      </div>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <Safety>
    <App />
  </Safety>,
)
