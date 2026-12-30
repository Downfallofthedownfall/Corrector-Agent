import { RUNNABLE_STATUSES, STAGE_IDS } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CircleCheck, CircleX, FileText, Images, LoaderCircle, Play, RotateCcw, Square, Wrench, WifiOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client.ts'
import { useJobEvents } from '../api/events.ts'
import type { HealthResponse, JobDetail } from '../api/types.ts'
import { JobHeader } from '../components/JobHeader.tsx'
import { PageViewer } from '../components/PageViewer.tsx'
import { ApprovalDialog, QuestionDialog } from '../components/RequestDialogs.tsx'
import { Button, Callout, Card, ErrorBox, Pill } from '../components/ui.tsx'
import { useT, type UiKey } from '../i18n.ts'
import { duration } from '../lib/format.ts'
import { href } from '../router.ts'

/** Statuses the server accepts POST /run in. */
const RUNNABLE: ReadonlySet<string> = RUNNABLE_STATUSES

/** Re-render every second while something is running, for the elapsed times. */
function useTick(active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

export function RunPage({ id }: { id: string }) {
  const t = useT()
  const qc = useQueryClient()
  const detail = useQuery({ queryKey: ['job', id], queryFn: () => api<JobDetail>('GET', `/api/jobs/${id}`) })
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health'), staleTime: 60_000 })
  const live = useJobEvents(id, (e) => {
    if (e.type === 'job.status' || e.type === 'report.ready') {
      void qc.invalidateQueries({ queryKey: ['job', id] })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
    }
  })
  const start = useMutation({ mutationFn: () => api('POST', `/api/jobs/${id}/run`), onSuccess: () => qc.invalidateQueries({ queryKey: ['job', id] }) })
  const cancel = useMutation({ mutationFn: () => api('POST', `/api/jobs/${id}/cancel`) })

  const job = detail.data?.job
  const status = live.status ?? job?.status
  const running = status === 'running' || status === 'awaiting-input'
  const runnable = status !== undefined && RUNNABLE.has(status)
  const now = useTick(running)
  const stages = STAGE_IDS.map((sid) => live.stages[sid] ?? job?.stages.find((s) => s.id === sid) ?? { id: sid, status: 'pending' as const })
  const findings = Object.values(live.findings)
  const requests = Object.values(live.requests)
  const hasReport = live.reportReady || status === 'review' || status === 'saved' || status === 'published'
  const firstStart = stages.find((s) => s.startedAt)?.startedAt
  const lastEnd = running ? undefined : [...stages].reverse().find((s) => s.endedAt)?.endedAt

  const textRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const el = textRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [live.text])

  const model = health.data ? `${health.data.model.provider}/${health.data.model.id}` : '…'

  return (
    <div className="page">
      <JobHeader
        id={id}
        job={job}
        current="run"
        status={status}
        subtitle={
          <>
            {job ? (
              <span className="muted small mono">
                {job.snapshot.commitSha === 'upload' ? t('jobs.uploaded') : job.snapshot.commitSha.slice(0, 10)}
              </span>
            ) : null}
            {firstStart && status !== 'draft' ? <span className="muted small">{t('run.elapsed', { t: duration(firstStart, lastEnd, now) })}</span> : null}
            {findings.length > 0 ? <span className="muted small">{t('run.findingsLive', { n: findings.length })}</span> : null}
            {!live.connected ? (
              <Pill tone="warn">
                <WifiOff size={12} aria-hidden /> {t('run.offline')}
              </Pill>
            ) : null}
          </>
        }
        actions={
          <>
            {running ? (
              <Button kind="danger" icon={Square} onClick={() => cancel.mutate()} testId="run-cancel">
                {t('run.cancel')}
              </Button>
            ) : runnable ? (
              <Button
                kind={hasReport ? 'secondary' : 'primary'}
                icon={status !== 'draft' ? RotateCcw : Play}
                onClick={() => {
                  // A new run replaces the report and the edits made to it.
                  if (hasReport && !window.confirm(t('run.restartConfirm'))) return
                  start.mutate()
                }}
                disabled={start.isPending || !job}
                testId="run-start"
              >
                {status !== 'draft' ? t('run.restart') : t('run.start')}
              </Button>
            ) : null}
            {hasReport ? (
              <a className="btn btn-primary" href={href({ name: 'report', id })} data-testid="to-report">
                <FileText size={16} aria-hidden />
                {t('run.toReport')}
              </a>
            ) : null}
          </>
        }
      />
      <ErrorBox error={detail.error ?? start.error ?? cancel.error} />
      {live.errors.map((e, i) => (
        <ErrorBox key={i} error={new Error(`${e.code}: ${e.message}`)} />
      ))}
      {job?.error ? <ErrorBox error={new Error(`${job.error.code}: ${job.error.message}`)} /> : null}
      {job?.status === 'draft' && !running ? <Callout tone="info">{t('run.subtitleIdle', { model })}</Callout> : null}

      <div className="stepper" data-testid="stages" aria-label={t('run.stages')}>
        {stages.map((s) => (
          <div key={s.id} className={`step ${s.status}`} title={s.note ?? ''}>
            <div className="step-bar" />
            <div className="step-label">
              {s.status === 'done' ? <CircleCheck size={13} aria-hidden className="ok-text" /> : null}
              {s.status === 'failed' ? <CircleX size={13} aria-hidden className="bad-text" /> : null}
              {s.status === 'running' ? <LoaderCircle size={13} aria-hidden className="spin" /> : null}
              <span className="truncate">{t(`stage.${s.id}` as UiKey)}</span>
            </div>
            <div className="muted small" style={{ fontSize: '0.74rem' }}>
              {duration(s.startedAt, s.endedAt, now)}
            </div>
          </div>
        ))}
      </div>

      <div className="run-grid">
        <div className="stack" style={{ gap: 0 }}>
          <Card title={t('run.agent')} icon={Bot}>
            {live.step && running ? (
              <p className="muted small" style={{ margin: 0 }} data-testid="agent-step">
                {t('run.thinking', { n: live.step.index })} · {duration(live.step.at, undefined, now)}
              </p>
            ) : null}
            <pre className="agent-text" data-testid="agent-text" ref={textRef}>
              {live.text || (running ? t('run.waiting') : '…')}
            </pre>
          </Card>
          <Card title={t('run.tools')} icon={Wrench} actions={live.tools.length ? <span className="muted small">{live.tools.length}</span> : null}>
            {live.tools.length === 0 ? <p className="muted small" style={{ margin: 0 }}>{t('run.noTools')}</p> : null}
            <ol className="timeline">
              {live.tools.map((tool) => (
                <li key={tool.callId}>
                  {tool.ok === undefined ? (
                    <LoaderCircle size={16} className="spin muted" aria-hidden />
                  ) : tool.ok ? (
                    <CircleCheck size={16} className="ok-text" aria-hidden />
                  ) : (
                    <CircleX size={16} className="bad-text" aria-hidden />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div className="tool-name">{tool.name}</div>
                    {tool.argsPreview ? <div className="tool-args" title={tool.argsPreview}>{tool.argsPreview}</div> : null}
                    {tool.ok === false && tool.preview ? <div className="tool-error">{tool.preview}</div> : null}
                  </div>
                  <span className="muted small nowrap">{tool.durationMs !== undefined ? `${tool.durationMs} ms` : ''}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <Card title={t('run.pages')} icon={Images} actions={live.pages.length ? <span className="muted small">{live.pages.length}</span> : null}>
          <PageViewer jobId={id} pages={live.pages} findings={findings} />
        </Card>
      </div>

      {requests.map((r) =>
        r.kind === 'approval' ? <ApprovalDialog key={r.requestId} jobId={id} request={r} /> : <QuestionDialog key={r.requestId} jobId={id} request={r} />,
      )}
    </div>
  )
}
