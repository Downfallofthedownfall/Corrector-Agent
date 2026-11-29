import { STAGE_IDS } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import { useJobEvents } from '../api/events.ts'
import type { JobDetail } from '../api/types.ts'
import { PageViewer } from '../components/PageViewer.tsx'
import { ApprovalDialog, QuestionDialog } from '../components/RequestDialogs.tsx'
import { Badge, Button, Card, ErrorBox } from '../components/ui.tsx'
import { useT, type UiKey } from '../i18n.ts'
import { href } from '../router.ts'

function duration(start?: string, end?: string): string {
  if (!start) return ''
  const ms = (end ? Date.parse(end) : Date.now()) - Date.parse(start)
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`
}

export function RunPage({ id }: { id: string }) {
  const t = useT()
  const qc = useQueryClient()
  const detail = useQuery({ queryKey: ['job', id], queryFn: () => api<JobDetail>('GET', `/api/jobs/${id}`) })
  const live = useJobEvents(id, (e) => {
    if (e.type === 'job.status' || e.type === 'report.ready') void qc.invalidateQueries({ queryKey: ['job', id] })
  })
  const start = useMutation({ mutationFn: () => api('POST', `/api/jobs/${id}/run`), onSuccess: () => qc.invalidateQueries({ queryKey: ['job', id] }) })
  const cancel = useMutation({ mutationFn: () => api('POST', `/api/jobs/${id}/cancel`) })

  const job = detail.data?.job
  const status = live.status ?? job?.status
  const running = status === 'running' || status === 'awaiting-input'
  const stages = STAGE_IDS.map((sid) => live.stages[sid] ?? job?.stages.find((s) => s.id === sid) ?? { id: sid, status: 'pending' as const })
  const findings = Object.values(live.findings)
  const requests = Object.values(live.requests)
  const hasReport = live.reportReady || status === 'review' || status === 'published'

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>
            {job ? ('path' in job.input.submission ? job.input.submission.path : job.input.submission.dir) : id}
          </h1>
          <p className="muted">
            {status ? <Badge>{status}</Badge> : null} {job?.input.assignment?.path} · {job?.snapshot.commitSha.slice(0, 10)}
            {!live.connected ? <span className="warn-text"> · {t('run.offline')}</span> : null}
          </p>
        </div>
        <div className="actions">
          {running ? (
            <Button kind="danger" onClick={() => cancel.mutate()} testId="run-cancel">
              {t('run.cancel')}
            </Button>
          ) : (
            <Button kind="primary" onClick={() => start.mutate()} disabled={start.isPending || !job} testId="run-start">
              {job && job.status !== 'draft' ? t('run.restart') : t('run.start')}
            </Button>
          )}
          {hasReport ? (
            <a className="btn btn-primary" href={href({ name: 'report', id })} data-testid="to-report">
              {t('run.toReport')}
            </a>
          ) : null}
        </div>
      </div>
      <ErrorBox error={detail.error ?? start.error ?? cancel.error} />
      {live.errors.map((e, i) => (
        <ErrorBox key={i} error={new Error(`${e.code}: ${e.message}`)} />
      ))}
      {job?.error ? <ErrorBox error={new Error(`${job.error.code}: ${job.error.message}`)} /> : null}

      <div className="run-grid">
        <Card className="run-stages">
          <h2>{t('run.stages')}</h2>
          <ol className="stage-list" data-testid="stages">
            {stages.map((s) => (
              <li key={s.id} className={`stage stage-${s.status}`}>
                <span>{t(`stage.${s.id}` as UiKey)}</span>
                <span className="muted small">{duration(s.startedAt, s.endedAt)}</span>
              </li>
            ))}
          </ol>
        </Card>
        <Card className="run-main">
          <h2>{t('run.agent')}</h2>
          <pre className="agent-text" data-testid="agent-text">
            {live.text || '…'}
          </pre>
          <h2>{t('run.tools')}</h2>
          <ol className="timeline">
            {live.tools.map((tool) => (
              <li key={tool.callId} className={tool.ok === false ? 'bad' : ''}>
                <code>{tool.name}</code> <span className="muted small">{tool.argsPreview}</span>
                {tool.durationMs !== undefined ? <span className="muted small"> · {tool.durationMs} ms</span> : null}
                {tool.ok === false ? <div className="small bad-text">{tool.preview}</div> : null}
              </li>
            ))}
          </ol>
        </Card>
        <Card className="run-pages">
          <h2>{t('run.pages')}</h2>
          <PageViewer jobId={id} pages={live.pages} findings={findings} />
        </Card>
      </div>

      {requests.map((r) =>
        r.kind === 'approval' ? <ApprovalDialog key={r.requestId} jobId={id} request={r} /> : <QuestionDialog key={r.requestId} jobId={id} request={r} />,
      )}
    </div>
  )
}
