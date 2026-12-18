import { useEffect, useRef, useState } from 'react'

// Ingestion screen: starts a job (POST /v1/ingestion) and polls its progress
// (GET /v1/ingestion/:id) every second until it succeeds or fails.

type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed'

type Job = {
  id: string
  status: JobStatus
  total: number
  done: number
  error: string | null
  result: unknown
}

type DocResult = {
  file: string
  status: string
  chunks: number
  newChunks: number
  newEmbeddings: number
  cacheHits: number
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string }
    return body.error ?? `Request failed (${res.status})`
  } catch {
    return `Request failed (${res.status})`
  }
}

export default function IngestionScreen() {
  const [job, setJob] = useState<Job | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  const finished = job?.status === 'succeeded' || job?.status === 'failed'

  useEffect(() => {
    if (!job || finished) return
    timer.current = window.setTimeout(async () => {
      try {
        const res = await fetch(`/v1/ingestion/${job.id}`)
        if (!res.ok) throw new Error(await readError(res))
        setJob((await res.json()) as Job)
      } catch (error) {
        setRequestError(error instanceof Error ? error.message : 'Could not read progress')
      }
    }, 1000)
    return () => window.clearTimeout(timer.current)
  }, [job, finished])

  async function start() {
    setStarting(true)
    setRequestError(null)
    try {
      const res = await fetch('/v1/ingestion', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      if (!res.ok) throw new Error(await readError(res))
      const { id } = (await res.json()) as { id: string }
      setJob({ id, status: 'queued', total: 0, done: 0, error: null, result: null })
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Could not start ingestion')
    } finally {
      setStarting(false)
    }
  }

  const percent = job && job.total > 0 ? Math.floor((job.done / job.total) * 100) : 0
  const busy = starting || (job !== null && !finished)
  const results = job?.status === 'succeeded' && Array.isArray(job.result) ? (job.result as DocResult[]) : []

  return (
    <section className="card" aria-labelledby="ingestion-title">
      <h2 id="ingestion-title">Ingestion</h2>
      <p className="muted">
        Reads the files listed in <code>data/documents.json</code>, splits them into chunks and stores their
        embeddings.
      </p>
      <button type="button" onClick={start} disabled={busy}>
        {busy ? 'Ingestion running…' : 'Start ingestion'}
      </button>

      {requestError && (
        <p className="error" role="alert">
          {requestError}
        </p>
      )}

      {job && (
        <div className="job" aria-live="polite">
          <p>
            Job <code>{job.id}</code>: <strong className={`status status-${job.status}`}>{job.status}</strong>
          </p>
          <progress max={Math.max(job.total, 1)} value={job.done} aria-label="Ingestion progress" />
          <p className="muted">
            {job.total > 0
              ? `${job.done} of ${job.total} chunks (${percent}%)`
              : finished
                ? 'No chunks were processed.'
                : 'Waiting for the worker…'}
          </p>
          {job.status === 'failed' && (
            <p className="error" role="alert">
              {job.error}
            </p>
          )}
          {results.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Status</th>
                  <th>Chunks</th>
                  <th>New embeddings</th>
                  <th>Cache hits</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.file}>
                    <td>{r.file}</td>
                    <td>{r.status}</td>
                    <td>{r.chunks}</td>
                    <td>{r.newEmbeddings}</td>
                    <td>{r.cacheHits}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  )
}
