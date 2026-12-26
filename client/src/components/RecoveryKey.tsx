import { Copy, Download } from 'lucide-react'
import { useState } from 'react'
import { toast } from '../lib/store'
import { Button } from './ui'

export function RecoveryKey({ value, onDone, again }: { value: string; onDone: () => void; again?: boolean }) {
  const [saved, setSaved] = useState(false)
  const copy = () => navigator.clipboard?.writeText(value).then(() => toast('Recovery key copied.', 'success'), () => toast('Copying didn’t work. Write the key down instead.', 'error'))
  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([`Hallway recovery key\n\n${value}\n\nUse it at ${location.origin}/recover if you forget your password.\nKeep it private: anyone with this key can take over your account.\n`], { type: 'text/plain' }))
    a.download = 'hallway-recovery-key.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <div className="space-y-4">
      <p className="text-muted">{again ? 'Your old key no longer works. ' : ''}If you forget your password, this key is the only way back in, because Hallway doesn’t have your email. It’s shown only once.</p>
      <p data-testid="recovery-key" className="select-all rounded-2xl bg-wall px-3 py-4 text-center font-mono text-lg font-semibold tracking-wide">{value}</p>
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={copy}><Copy size={16} /> Copy</Button>
        <Button onClick={download}><Download size={16} /> Download</Button>
      </div>
      <label className="flex items-start gap-2.5">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-1 h-4 w-4 accent-[rgb(var(--pencil))]" />
        I saved my key somewhere safe.
      </label>
      <Button tone="primary" disabled={!saved} onClick={onDone} className="w-full">Continue</Button>
    </div>
  )
}
