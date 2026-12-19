import { useState, type FormEvent, type ReactNode } from 'react'

// Chat screen: ask a question, see the answer with tappable [n] citations that
// open the original chunk text (GET /v1/chunks/:id).

type Citation = { n: number; chunkId: number; label: string; document: string; page: number | null; score: number }
type Retrieved = { chunkId: number; label: string; score: number; flagged: boolean }
type ChatResponse = {
  answer: string
  refused: boolean
  flagged: boolean
  warnings: string[]
  citations: Citation[]
  retrieved: Retrieved[]
  usage?: { promptTokens: number; completionTokens: number; cacheHitTokens: number; cacheMissTokens: number }
}
type ChunkView = { id: number; label: string; page: number | null; text: string; document: { title: string; isTest: boolean } }

const REFUSAL = 'I do not know based on these documents.'

function toInt(value: string): number | undefined {
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) ? n : undefined
}

async function errorMessage(res: Response): Promise<string> {
  let message = `Request failed (${res.status}).`
  try {
    const body = (await res.json()) as { error?: string }
    if (body.error) message = body.error
  } catch {
    /* keep the default message */
  }
  if (res.status === 429) {
    const wait = res.headers.get('retry-after')
    return `Too many questions. Please wait${wait ? ` ${wait} seconds` : ''} and try again.`
  }
  return message
}

export default function ChatScreen() {
  const [question, setQuestion] = useState('')
  const [strategy, setStrategy] = useState<'structure' | 'fixed'>('structure')
  const [k, setK] = useState(8) // production default (evaluation: hybrid-structure-k8)
  const [categories, setCategories] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [includeTest, setIncludeTest] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ChatResponse | null>(null)
  const [openChunk, setOpenChunk] = useState<{ n: number; chunk?: ChunkView; error?: string } | null>(null)

  async function ask(event: FormEvent) {
    event.preventDefault()
    if (question.trim() === '') return
    setLoading(true)
    setError(null)
    setResult(null)
    setOpenChunk(null)
    const cats = categories.split(',').map((c) => c.trim()).filter(Boolean)
    const filters: Record<string, unknown> = { includeTestDocuments: includeTest }
    if (cats.length > 0) filters.categories = cats
    if (toInt(dateFrom) !== undefined) filters.dateFrom = toInt(dateFrom)
    if (toInt(dateTo) !== undefined) filters.dateTo = toInt(dateTo)
    try {
      const res = await fetch('/v1/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: question.trim(), strategy, k, filters }),
      })
      if (!res.ok) throw new Error(await errorMessage(res))
      setResult((await res.json()) as ChatResponse)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setLoading(false)
    }
  }

  async function showCitation(c: Citation) {
    setOpenChunk({ n: c.n })
    try {
      const res = await fetch(`/v1/chunks/${c.chunkId}`)
      if (!res.ok) throw new Error(await errorMessage(res))
      setOpenChunk({ n: c.n, chunk: (await res.json()) as ChunkView })
    } catch (e) {
      setOpenChunk({ n: c.n, error: e instanceof Error ? e.message : 'Could not load the source.' })
    }
  }

  /** Turns "[1]" in the answer into buttons that open the source. */
  function renderAnswer(r: ChatResponse): ReactNode[] {
    return r.answer.split(/(\[\d+\])/g).map((part, i) => {
      const m = /^\[(\d+)\]$/.exec(part)
      const c = m ? r.citations.find((x) => x.n === Number(m[1])) : undefined
      if (!c) return <span key={i}>{part}</span>
      return (
        <button key={i} type="button" className="cite" onClick={() => showCitation(c)} title={c.label}>
          [{c.n}]
        </button>
      )
    })
  }

  const refused = result?.refused || result?.answer === REFUSAL

  return (
    <section className="card" aria-labelledby="chat-title">
      <h2 id="chat-title">Ask a question</h2>
      <form onSubmit={ask} className="chat-form">
        <label className="field">
          <span>Question</span>
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={1000}
            rows={3}
            placeholder="For example: What is the standard of proof in civil cases?"
            required
          />
        </label>

        <div className="controls">
          <label className="field">
            <span>Chunking strategy</span>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as 'structure' | 'fixed')}>
              <option value="structure">Structure-aware (one section per chunk)</option>
              <option value="fixed">Fixed-size</option>
            </select>
          </label>
          <label className="field">
            <span>Sources (k)</span>
            <input type="number" min={1} max={20} value={k} onChange={(e) => setK(Math.min(20, Math.max(1, toInt(e.target.value) ?? 3)))} />
          </label>
          <label className="field">
            <span>Categories</span>
            <input value={categories} onChange={(e) => setCategories(e.target.value)} placeholder="e.g. evidence, family" />
          </label>
          <label className="field">
            <span>Year from</span>
            <input type="number" min={1800} max={2100} value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </label>
          <label className="field">
            <span>Year to</span>
            <input type="number" min={1800} max={2100} value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </label>
        </div>

        <label className="toggle">
          <input
            type="checkbox"
            checked={includeTest}
            onChange={(e) => setIncludeTest(e.target.checked)}
            aria-label="Include test documents (injection test, fictional, not law)"
          />
          <span>
            Include test documents (injection test). <strong>Fictional, not law</strong>: only for testing the injection
            defence.
          </span>
        </label>

        <button type="submit" disabled={loading || question.trim() === ''}>
          {loading ? 'Searching the documents…' : 'Ask'}
        </button>
      </form>

      {loading && (
        <p className="muted" aria-live="polite">
          Finding the most relevant sections and writing an answer…
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <div className="result" aria-live="polite">
          {result.flagged && (
            <div className="warning" role="alert">
              <strong>Warning: check this answer carefully.</strong>
              <ul>
                {result.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {refused ? (
            <div className="refused">
              <strong>{result.answer}</strong>
              <p className="muted">
                The documents did not contain a clear enough answer. Try rephrasing, a different strategy, or more sources (k).
              </p>
            </div>
          ) : (
            <p className="answer">{renderAnswer(result)}</p>
          )}

          {openChunk && (
            <div className="source-view">
              <div className="source-head">
                <strong>
                  [{openChunk.n}] {openChunk.chunk?.label ?? 'Loading…'}
                </strong>
                <button type="button" className="link" onClick={() => setOpenChunk(null)}>
                  Close
                </button>
              </div>
              {openChunk.error && <p className="error">{openChunk.error}</p>}
              {openChunk.chunk && (
                <>
                  <p className="muted">
                    {openChunk.chunk.document.title}
                    {openChunk.chunk.page !== null ? `, page ${openChunk.chunk.page}` : ''}
                    {openChunk.chunk.document.isTest ? ' (FICTIONAL TEST DOCUMENT, not law)' : ''}
                  </p>
                  <pre className="source-text">{openChunk.chunk.text}</pre>
                </>
              )}
            </div>
          )}

          {result.citations.length > 0 && (
            <>
              <h3>Sources cited</h3>
              <ul className="citations">
                {result.citations.map((c) => (
                  <li key={c.n}>
                    <button type="button" className="cite" onClick={() => showCitation(c)}>
                      [{c.n}]
                    </button>{' '}
                    {c.label}
                    {c.page !== null ? `, page ${c.page}` : ''} <span className="muted">(similarity {c.score.toFixed(3)})</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <details>
            <summary>Retrieved sections ({result.retrieved.length})</summary>
            <ul className="retrieved">
              {result.retrieved.map((r, i) => (
                <li key={r.chunkId}>
                  {i + 1}. {r.label} <span className="muted">(similarity {r.score.toFixed(3)})</span>
                  {r.flagged && <span className="badge">looks like instructions</span>}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </section>
  )
}
