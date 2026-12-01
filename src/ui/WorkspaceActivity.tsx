import { useEffect, useState } from 'react'
import { Icon } from './icons'
import './workspace-activity.css'

const SECOND_MS = 1_000
const MESSAGE_INTERVAL_SECONDS = 3
const LONG_WAIT_SECONDS = 30
const messages = ['Working on it.', 'Hang tight.', 'Still working on it.', 'Stick around.']

export function WorkspaceActivity({ title, detail }: { title: string; detail: string }) {
  const [started] = useState(() => performance.now())
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(Math.floor((performance.now() - started) / SECOND_MS)), SECOND_MS)
    return () => window.clearInterval(timer)
  }, [started])
  const message = messages[Math.floor(elapsed / MESSAGE_INTERVAL_SECONDS) % messages.length]
  // Only announce real stage changes. The rotating copy and clock do not measure progress
  return <section className="workspace-activity" aria-label="Workspace activity">
    <div className="workspace-activity__spinner" role="progressbar" aria-label={title}><Icon name="crystal"/></div>
    <div className="workspace-activity__copy">
      <p className="workspace-activity__message">{message}</p>
      <p className="workspace-activity__detail" role="status" aria-atomic="true">{detail}</p>
      <p className="workspace-activity__time">{elapsed} {elapsed === 1 ? 'second' : 'seconds'} elapsed</p>
      {elapsed >= LONG_WAIT_SECONDS && <p className="workspace-activity__detail">This is taking longer than expected.</p>}
    </div>
  </section>
}
