import IngestionScreen from './IngestionScreen.tsx'

// Phase 1: the ingestion screen. The chat interface arrives in a later phase.
export default function App() {
  return (
    <main className="shell">
      <h1>legal-rag</h1>
      <p>Questions over Nigerian legislation, answered from the source text with citations.</p>
      <IngestionScreen />
    </main>
  )
}
