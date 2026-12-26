import { useState, type ReactNode } from 'react'
import { closeModal } from '../lib/store'
import { Dialog } from './ui'

export function TabbedDialog({ title, tabs, start }: { title: string; tabs: [id: string, label: string, body: () => ReactNode][]; start?: string }) {
  const [tab, setTab] = useState(tabs.some(([id]) => id === start) ? start! : tabs[0][0])
  return (
    <Dialog wide title={title} onClose={closeModal}>
      <div className="flex flex-col gap-4 md:h-[62vh] md:flex-row md:gap-6">
        <div role="tablist" aria-orientation="vertical" className="-mx-1 flex shrink-0 gap-1 overflow-x-auto px-1 pb-1 md:w-40 md:flex-col md:overflow-visible">
          {tabs.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`shrink-0 rounded-xl px-3 py-2 text-left text-sm font-medium ${tab === id ? 'bg-raised text-chalk' : 'text-muted hover:bg-raised/60 hover:text-chalk'}`}>
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="min-w-0 flex-1 md:overflow-y-auto md:pr-1">{tabs.find(([id]) => id === tab)![2]()}</div>
      </div>
    </Dialog>
  )
}
