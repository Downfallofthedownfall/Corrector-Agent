import { renderReport, type FeedbackTarget } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download, ExternalLink, FileJson, History, ListChecks, Send, Target, Terminal, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api/client.ts'
import { useJobEvents } from '../api/events.ts'
import type { JobDetail, PublishPlan, PublishRecord, ReportResponse } from '../api/types.ts'
import { FeedbackTargetForm } from '../components/FeedbackTargetForm.tsx'
import { JobHeader } from '../components/JobHeader.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Button, Callout, Card, Dialog, ErrorBox, Pill, Skeleton } from '../components/ui.tsx'
import { useT } from '../i18n.ts'
import { relativeTime } from '../lib/format.ts'
import { targetProblem } from '../lib/forms.ts'
import { toast, useUi } from '../state/ui.ts'

const shellQuote = (a: string) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)

function PlanView({ plan }: { plan: PublishPlan }) {
  const t = useT()
  const mutating = plan.steps.filter((s) => s.mutates).length
  return (
    <div className="stack" data-testid="plan">
      <div className="key-status" style={{ marginBottom: 0 }}>
        <Target size={18} aria-hidden />
        <span className="muted">{t('publish.target')}</span>
        <strong data-testid="plan-target">{plan.targetLabel}</strong>
        <span className="spacer" />
        {mutating > 0 ? <Pill tone="warn">{t('publish.mutating', { n: mutating })}</Pill> : null}
      </div>
      {plan.warnings.length > 0 ? (
        <Callout tone="warn" title={t('publish.warnings')}>
          <ul>
            {plan.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Callout>
      ) : null}
      <div>
        <h3 className="row center" style={{ gap: '0.4rem' }}>
          <Terminal size={15} aria-hidden /> {t('publish.commands')}
        </h3>
        {plan.steps.length === 0 ? (
          <p className="muted">{t('publish.noCommands')}</p>
        ) : (
          <div className="terminal">
            <ol data-testid="plan-commands">
              {plan.steps.map((s, i) => (
                <li key={i}>
                  <div className="comment"># {s.description}</div>
                  <div className="cmd">{s.argv.map(shellQuote).join(' ')}</div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
      {plan.extraFiles?.map((f) => (
        <details key={f.path} className="prior">
          <summary className="mono small">{f.path}</summary>
          <Markdown>{f.content}</Markdown>
        </details>
      ))}
      <details open={plan.mode !== 'pr'} className="prior">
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
      toast('ok', t('publish.revertedToast'))
      void qc.invalidateQueries({ queryKey: ['job', jobId] })
    },
  })
  return (
    <>
      <Button kind="ghost" size="sm" icon={Undo2} onClick={() => prepare.mutate()} disabled={prepare.isPending}>
        {t('publish.revert')}
      </Button>
      <ErrorBox error={prepare.error} />
      {plan ? (
        <Dialog title={t('publish.revertConfirm')} icon={Undo2} onClose={() => setPlan(null)}>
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
  const lang = useUi((s) => s.lang)
  const qc = useQueryClient()
  const detail = useQuery({ queryKey: ['job', id], queryFn: () => api<JobDetail>('GET', `/api/jobs/${id}`) })
  const report = useQuery({ queryKey: ['report', id], queryFn: () => api<ReportResponse>('GET', `/api/jobs/${id}/report`) })
  const live = useJobEvents(id)
  const job = detail.data?.job
  const [target, setTarget] = useState<FeedbackTarget | null>(null)
  const [plan, setPlan] = useState<PublishPlan | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (job && !target) setTarget(job.input.feedback)
  }, [job, target])
  // A new plan appears below the target form: bring it into view.
  const planRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (plan) planRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [plan])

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
      if (plan) toast('ok', t('publish.doneToast', { target: plan.targetLabel }))
      setPlan(null)
      void qc.invalidateQueries({ queryKey: ['job', id] })
      void qc.invalidateQueries({ queryKey: ['jobs'] })
    },
    onError: (e) => {
      setConfirmOpen(false)
      if (e instanceof ApiError && e.code === 'PLAN_MISMATCH' && target) {
        setNotice(t('publish.stale'))
        makePlan.mutate(target)
      }
    },
  })

  if (!job || !target || !report.data) {
    return (
      <div className="page">
        <JobHeader id={id} job={job} current="publish" status={job?.status} />
        <ErrorBox error={report.error} />
        {report.error ? null : <Skeleton count={3} />}
      </div>
    )
  }
  const markdown = renderReport(report.data.report, { mode: 'gui', options: job.input.options }).markdown
  const reportLang = report.data.report.lang

  return (
    <div className="page">
      <JobHeader id={id} job={job} current="publish" status={job.status} subtitle={<span className="muted small">{t('publish.subtitle')}</span>} />
      <Card title={t('publish.target')} icon={Send}>
        <FeedbackTargetForm
          value={target}
          onChange={(v) => {
            setTarget(v)
            setPlan(null)
          }}
          github={job.input.repo.kind === 'github'}
          defaults={job.input.priorReview?.kind === 'issue' ? { issue: job.input.priorReview.number } : {}}
        />
        <div className="actions" style={{ marginTop: '1rem' }}>
          {target.mode === 'gui' ? (
            <>
              <Button icon={Copy} onClick={() => void navigator.clipboard.writeText(markdown).then(() => toast('ok', t('common.copied')))}>
                {t('publish.copy')}
              </Button>
              <Button icon={Download} onClick={() => download(`report.${reportLang}.md`, markdown, 'text/markdown')}>
                {t('publish.download', { lang: reportLang })}
              </Button>
              <Button icon={FileJson} onClick={() => download('report.json', JSON.stringify(report.data.report, null, 2), 'application/json')}>
                {t('publish.downloadJson')}
              </Button>
            </>
          ) : null}
          <Button kind="primary" icon={ListChecks} onClick={() => makePlan.mutate(target)} disabled={makePlan.isPending || targetProblem(target) !== null} testId="make-plan">
            {t('publish.plan')}
          </Button>
        </div>
      </Card>
      {notice ? <Callout tone="warn">{notice}</Callout> : null}
      <ErrorBox error={makePlan.error ?? (publish.error instanceof ApiError && publish.error.code === 'PLAN_MISMATCH' ? null : publish.error)} />
      {live.publishProgress ? (
        <Callout tone="info">
          {t('publish.progress', { step: live.publishProgress.step, total: live.publishProgress.total, description: live.publishProgress.description })}
        </Callout>
      ) : null}
      {plan ? (
        <div ref={planRef} style={{ scrollMarginTop: '1rem' }}>
          <Card title={t('publish.planTitle')} icon={ListChecks}>
            <PlanView plan={plan} />
          <div className="actions" style={{ marginTop: '1rem' }}>
              <Button kind="primary" icon={Send} onClick={() => setConfirmOpen(true)} testId="publish-confirm">
                {t('publish.confirm')}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
      {confirmOpen && plan ? (
        <Dialog title={t('publish.confirm')} icon={Send} onClose={() => setConfirmOpen(false)} testId="publish-dialog">
          <div className="key-status">
            <Target size={18} aria-hidden />
            <strong>{plan.targetLabel}</strong>
          </div>
          <p className="muted">{t('publish.mutating', { n: plan.steps.filter((s) => s.mutates).length })}</p>
          <label className="check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="publish-check" />
            {t('publish.reallyConfirm')}
          </label>
          <div className="actions">
            <Button onClick={() => setConfirmOpen(false)}>{t('common.cancel')}</Button>
            <Button kind="primary" icon={Send} disabled={!checked || publish.isPending} onClick={() => publish.mutate(plan.planHash)} testId="publish-final">
              {t('publish.confirm')}
            </Button>
          </div>
        </Dialog>
      ) : null}
      <Card title={t('publish.records')} icon={History} testId="records">
        {job.publish.length === 0 ? <p className="muted small" style={{ margin: 0 }}>{t('publish.empty')}</p> : null}
        <ul className="records">
          {job.publish.map((r, i) => (
            <li key={`${r.at}-${i}`}>
              <Pill tone={r.revertedAt ? 'neutral' : 'ok'}>{r.revertedAt ? t('publish.reverted') : t(`publish.mode.${r.mode}`)}</Pill>
              {r.url ? (
                <a href={r.url} target="_blank" rel="noreferrer" data-testid="record-link" className="row center" style={{ gap: '0.3rem' }}>
                  {r.url}
                  <ExternalLink size={13} aria-hidden />
                </a>
              ) : null}
              {r.part ? (
                <span className="muted small">
                  ({r.part.index}/{r.part.total})
                </span>
              ) : null}
              <span className="muted small" title={new Date(r.at).toLocaleString(lang)}>
                {relativeTime(lang, r.at)}
              </span>
              <span className="spacer" />
              {!r.revertedAt && r.mode !== 'gui' ? <RevertButton jobId={id} index={i} /> : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  )
}
