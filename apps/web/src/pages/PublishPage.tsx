import { renderReport, type FeedbackTarget } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client.ts'
import { useJobEvents } from '../api/events.ts'
import type { JobDetail, PublishPlan, PublishRecord, ReportResponse } from '../api/types.ts'
import { FeedbackTargetForm } from '../components/FeedbackTargetForm.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Badge, Button, Card, Dialog, ErrorBox } from '../components/ui.tsx'
import { useT } from '../i18n.ts'

function PlanView({ plan }: { plan: PublishPlan }) {
  const t = useT()
  return (
    <div className="stack" data-testid="plan">
      <p>
        <strong>{t('publish.target')}:</strong> <span data-testid="plan-target">{plan.targetLabel}</span>
      </p>
      {plan.warnings.length > 0 ? (
        <div className="warn-box">
          <strong>{t('publish.warnings')}</strong>
          <ul>
            {plan.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <h3>{t('publish.commands')}</h3>
      {plan.steps.length === 0 ? (
        <p className="muted">{t('publish.noCommands')}</p>
      ) : (
        <ol className="commands" data-testid="plan-commands">
          {plan.steps.map((s, i) => (
            <li key={i}>
              <div className="small muted">{s.description}</div>
              <code>{s.argv.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ')}</code>
            </li>
          ))}
        </ol>
      )}
      {plan.extraFiles?.map((f) => (
        <details key={f.path}>
          <summary>{f.path}</summary>
          <Markdown>{f.content}</Markdown>
        </details>
      ))}
      <details open={plan.mode !== 'pr'}>
        <summary>{t('publish.body')}</summary>
        <Markdown>{plan.bodyMarkdown}</Markdown>
      </details>
    </div>
  )
}

function RevertButton({ jobId, index }: { jobId: string; index: number }) {
  const t = useT()
  const qc = useQueryClient()
  const [plan, setPlan] = useState<PublishPlan | null>(null)
  const prepare = useMutation({ mutationFn: () => api<PublishPlan>('POST', `/api/jobs/${jobId}/publish/${index}/revert`, {}), onSuccess: setPlan })
  const run = useMutation({
    mutationFn: (hash: string) => api<PublishRecord>('POST', `/api/jobs/${jobId}/publish/${index}/revert`, { planHash: hash }),
    onSuccess: () => {
      setPlan(null)
      void qc.invalidateQueries({ queryKey: ['job', jobId] })
    },
  })
  return (
    <>
      <Button kind="ghost" onClick={() => prepare.mutate()} disabled={prepare.isPending}>
        {t('publish.revert')}
      </Button>
      <ErrorBox error={prepare.error} />
      {plan ? (
        <Dialog title={t('publish.revertConfirm')} onClose={() => setPlan(null)}>
          <PlanView plan={plan} />
          <ErrorBox error={run.error} />
          <div className="actions">
            <Button onClick={() => setPlan(null)}>{t('common.cancel')}</Button>
            <Button kind="danger" onClick={() => run.mutate(plan.planHash)} disabled={run.isPending}>
              {t('publish.revert')}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function PublishPage({ id }: { id: string }) {
  const t = useT()
  const qc = useQueryClient()
  const detail = useQuery({ queryKey: ['job', id], queryFn: () => api<JobDetail>('GET', `/api/jobs/${id}`) })
  const report = useQuery({ queryKey: ['report', id], queryFn: () => api<ReportResponse>('GET', `/api/jobs/${id}/report`) })
  const live = useJobEvents(id)
  const job = detail.data?.job
  const [target, setTarget] = useState<FeedbackTarget | null>(null)
  const [plan, setPlan] = useState<PublishPlan | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const [copied, setCopied] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (job && !target) setTarget(job.input.feedback)
  }, [job, target])

  const makePlan = useMutation({
    mutationFn: (tg: FeedbackTarget) => api<PublishPlan>('POST', `/api/jobs/${id}/publish/plan`, tg),
    onSuccess: (p) => {
      setPlan(p)
      setNotice(null)
    },
  })
  const publish = useMutation({
    mutationFn: (hash: string) => api<PublishRecord[]>('POST', `/api/jobs/${id}/publish`, { planHash: hash }),
    onSuccess: () => {
      setConfirmOpen(false)
      setChecked(false)
      setPlan(null)
      void qc.invalidateQueries({ queryKey: ['job', id] })
    },
    onError: (e) => {
      setConfirmOpen(false)
      if (e instanceof ApiError && e.code === 'PLAN_MISMATCH' && target) {
        setNotice(t('publish.stale'))
        makePlan.mutate(target)
      }
    },
  })

  if (!job || !target || !report.data) return <p className="page muted">{t('common.loading')}</p>
  const markdown = renderReport(report.data.report, { mode: 'gui', options: job.input.options }).markdown

  return (
    <div className="page">
      <h1>{t('publish.title')}</h1>
      <Card>
        <FeedbackTargetForm
          value={target}
          onChange={(v) => {
            setTarget(v)
            setPlan(null)
          }}
          github={job.input.repo.kind === 'github'}
        />
        <div className="actions">
          <Button kind="primary" onClick={() => makePlan.mutate(target)} disabled={makePlan.isPending} testId="make-plan">
            {t('publish.plan')}
          </Button>
          {target.mode === 'gui' ? (
            <>
              <Button
                onClick={() => {
                  void navigator.clipboard.writeText(markdown).then(() => setCopied(true))
                }}
              >
                {copied ? t('publish.copied') : t('publish.copy')}
              </Button>
              <Button onClick={() => download(`report.${report.data.report.lang}.md`, markdown, 'text/markdown')}>
                {t('publish.download', { lang: report.data.report.lang })}
              </Button>
              <Button onClick={() => download('report.json', JSON.stringify(report.data.report, null, 2), 'application/json')}>{t('publish.downloadJson')}</Button>
            </>
          ) : null}
        </div>
      </Card>
      {notice ? <div className="warn-box">{notice}</div> : null}
      <ErrorBox error={makePlan.error ?? (publish.error instanceof ApiError && publish.error.code === 'PLAN_MISMATCH' ? null : publish.error)} />
      {live.publishProgress ? (
        <p className="muted">
          {live.publishProgress.step}/{live.publishProgress.total} {live.publishProgress.description}
        </p>
      ) : null}
      {plan ? (
        <Card>
          <PlanView plan={plan} />
          <div className="actions">
            <Button kind="primary" onClick={() => setConfirmOpen(true)} testId="publish-confirm">
              {t('publish.confirm')}
            </Button>
          </div>
        </Card>
      ) : null}
      {confirmOpen && plan ? (
        <Dialog title={t('publish.confirm')} onClose={() => setConfirmOpen(false)} testId="publish-dialog">
          <p>
            <strong>{plan.targetLabel}</strong>
          </p>
          <p className="muted">{plan.steps.filter((s) => s.mutates).length} × external command</p>
          <label className="check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="publish-check" />
            {t('publish.reallyConfirm')}
          </label>
          <div className="actions">
            <Button onClick={() => setConfirmOpen(false)}>{t('common.cancel')}</Button>
            <Button kind="primary" disabled={!checked || publish.isPending} onClick={() => publish.mutate(plan.planHash)} testId="publish-final">
              {t('publish.confirm')}
            </Button>
          </div>
        </Dialog>
      ) : null}
      {job.publish.length > 0 ? (
        <Card testId="records">
          <h2>{t('publish.records')}</h2>
          <ul className="plain">
            {job.publish.map((r, i) => (
              <li key={`${r.at}-${i}`} className="record">
                <Badge tone={r.revertedAt ? 'neutral' : 'ok'}>{r.revertedAt ? t('publish.reverted') : r.mode}</Badge>{' '}
                {r.url ? (
                  <a href={r.url} target="_blank" rel="noreferrer" data-testid="record-link">
                    {r.url}
                  </a>
                ) : (
                  <span className="muted">{new Date(r.at).toLocaleString()}</span>
                )}
                {r.part ? <span className="muted"> ({r.part.index}/{r.part.total})</span> : null} {!r.revertedAt && r.mode !== 'gui' ? <RevertButton jobId={id} index={i} /> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  )
}
