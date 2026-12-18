import { useState } from 'react'
import ChatScreen from './ChatScreen.tsx'
import IngestionScreen from './IngestionScreen.tsx'

export default function App() {
  const [tab, setTab] = useState<'chat' | 'ingestion'>('chat')
  return (
    <main className="shell">
      <h1>legal-rag</h1>
      <p>Questions over Nigerian legislation, answered from the source text with citations.</p>
      <nav className="tabs" aria-label="Screens">
        <button type="button" className={tab === 'chat' ? 'tab active' : 'tab'} aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}>
          Chat
        </button>
        <button type="button" className={tab === 'ingestion' ? 'tab active' : 'tab'} aria-pressed={tab === 'ingestion'} onClick={() => setTab('ingestion')}>
          Ingestion
        </button>
      </nav>
      {tab === 'chat' ? <ChatScreen /> : <IngestionScreen />}
    </main>
  )
}
