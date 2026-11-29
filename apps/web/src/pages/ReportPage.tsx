import {
  type Assessment,
  type Category,
  type Finding,
  nextId,
  publishableItems,
  renderReport,
  renderSummaryMarkdown,
  type Report,
  type Severity,
} from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client.ts'
import type { JobDetail, ReportResponse } from '../api/types.ts'
import { FindingCard } from '../components/FindingCard.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Badge, Button, Card, ErrorBox, Field } from '../components/ui.tsx'
import { useT } from '../i18n.ts'
import { href, navigate } from '../router.ts'

function repartition(report: Report, all: Finding[]): Report {
  return { ...report, formal: all.filter((f) => f.severity === 'formal'), findings: all.filter((f) => f.severity !== 'formal') }
}

function NewFindingForm({ onAdd }: { onAdd: (f: Omit<Finding, 'id' | 'version' | 'status' | 'origin'>) => void }) {
  const t = useT()
  const [taskId, setTaskId] = useState('')
  const [severity, setSeverity] = useState<Severity>('notation')
  const [title, setTitle] = useState('')
  const [detail, setDetail] = useState('')
  return (
    <div className="stack new-finding">
      <div className="row">
        <Field label={t('report.task')}>
          <input value={taskId} onChange={(e) => setTaskId(e.target.value)} />
        </Field>
        <Field label={t('report.severity')}>
          <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
            {(['error', 'notation', 'typo', 'formal'] as const).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </Field>
        <Field label="Title">
          <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </div>
      <Field label={t('report.detail')}>
        <textarea rows={3} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </Field>
      <div>
        <Button
          disabled={!title.trim()}
          onClick={() => {
            const category: Category = severity === 'formal' ? 'formal' : severity === 'typo' ? 'language' : severity === 'notation' ? 'notation' : 'result'
            onAdd({ taskId: taskId.trim() || null, severity, category, confidence: 'high', locations: [], title: title.trim(), detail })
            setTitle('')
            setDetail('')
          }}
        >
          {t('report.add')}
        </Button>
      </div>
    </div>
  )
}

export function ReportPage({ id }: { id: string }) {
  const t = useT()
  const qc = useQueryClient()
  const detail = useQuery({ queryKey: ['job', id], queryFn: () => api<JobDetail>('GET', `/api/jobs/${id}`) })
  const remote = useQuery({ queryKey: ['report', id], queryFn: () => api<ReportResponse>('GET', `/api/jobs/${id}/report`), retry: false })
  const [draft, setDraft] = useState<Report | null>(null)
  const [dirty, setDirty] = useState(false)
  const [raw, setRaw] = useState(false)
  useEffect(() => {
    if (remote.data && !dirty) setDraft(remote.data.report)
  }, [remote.data, dirty])
  const save = useMutation({
    mutationFn: (report: Report) => api<ReportResponse>('PATCH', `/api/jobs/${id}/report`, report),
    onSuccess: (data) => {
      setDirty(false)
      qc.setQueryData(['report', id], data)
    },
  })

  const job = detail.data?.job
  const options = job?.input.options
  const preview = useMemo(
    () => (draft && job ? renderReport(draft, { mode: job.input.feedback.mode, options: job.input.options }) : null),
    [draft, job],
  )
  if (remote.error) {
    return (
      <div className="page">
        <h1>{t('nav.jobs')}</h1>
        <Card>
          <p className="muted">{t('report.none')}</p>
          <a href={href({ name: 'run', id })}>{t('common.back')}</a>
        </Card>
      </div>
    )
  }
  if (!draft || !job || !preview || !options) return <p className="page muted">{t('common.loading')}</p>

  const update = (next: Report) => {
    setDraft(next)
    setDirty(true)
  }
  const all = [...draft.formal, ...draft.findings]
  const changeFinding = (fid: string, patch: Partial<Finding>) => update(repartition(draft, all.map((f) => (f.id === fid ? { ...f, ...patch } : f))))
  const changeAssessment = (aid: string, patch: Partial<Assessment>) =>
    update({ ...draft, assessments: draft.assessments.map((a) => (a.id === aid ? { ...a, ...patch } : a)) })
  const group = (sev: Severity) => all.filter((f) => f.severity === sev)
  const items = publishableItems(draft, options)
  const hidden = items.omitted.rejected + items.omitted.lowConfidence + items.omitted.typos

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{draft.header.title ?? draft.header.submissionPath}</h1>
          <p className="muted">
            {draft.header.assignmentLabel} · {dirty ? <Badge tone="warn">{t('report.unsaved')}</Badge> : remote.data?.edited ? <Badge tone="ok">{t('report.saved')}</Badge> : null}
          </p>
        </div>
        <div className="actions">
          <Button kind="secondary" onClick={() => save.mutate(draft)} disabled={!dirty || save.isPending} testId="report-save">
            {t('common.save')}
          </Button>
          <Button
            kind="primary"
            disabled={dirty}
            onClick={() => navigate({ name: 'publish', id })}
            testId="to-publish"
          >
            {t('report.toPublish')}
          </Button>
        </div>
      </div>
      <ErrorBox error={save.error} />
      <div className="report-grid">
        <div className="stack">
          <Card testId="summary">
            <Markdown>{renderSummaryMarkdown(draft, { options })}</Markdown>
          </Card>

          {group('formal').length > 0 ? (
            <Card>
              <h2>⚠️ {t('report.formal')}</h2>
              {group('formal').map((f) => (
                <FindingCard key={f.id} jobId={id} finding={f} onChange={(p) => changeFinding(f.id, p)} />
              ))}
            </Card>
          ) : null}

          {draft.priorComments.length > 0 ? (
            <Card>
              <h2>{t('report.prior')}</h2>
              {draft.priorComments.map((c) => {
                const a = draft.assessments.find((x) => x.priorCommentId === c.id)
                return (
                  <article key={c.id} className={`finding finding-${a?.status ?? 'proposed'}`}>
                    <blockquote>
                      {c.taskId ? <strong>{c.taskId}) </strong> : null}
                      {c.quote}
                    </blockquote>
                    {a ? (
                      <div className="stack">
                        <div className="row">
                          <select value={a.verdict} onChange={(e) => changeAssessment(a.id, { verdict: e.target.value as Assessment['verdict'], status: 'edited' })}>
                            {(['agree', 'disagree', 'partially'] as const).map((v) => (
                              <option key={v} value={v}>
                                {t(`report.verdict.${v}`)}
                              </option>
                            ))}
                          </select>
                          <Badge>{a.confidence}</Badge>
                          <Button kind="ghost" onClick={() => changeAssessment(a.id, { status: a.status === 'rejected' ? 'proposed' : 'rejected' })}>
                            {t('report.reject')}
                          </Button>
                        </div>
                        <textarea rows={3} value={a.reason} onChange={(e) => changeAssessment(a.id, { reason: e.target.value, status: 'edited' })} />
                        {a.answer !== undefined ? <textarea rows={3} value={a.answer} onChange={(e) => changeAssessment(a.id, { answer: e.target.value, status: 'edited' })} /> : null}
                      </div>
                    ) : (
                      <p className="warn-text">—</p>
                    )}
                  </article>
                )
              })}
            </Card>
          ) : null}

          <Card>
            <h2>{t('report.errors')}</h2>
            {group('error').map((f) => (
              <FindingCard key={f.id} jobId={id} finding={f} onChange={(p) => changeFinding(f.id, p)} />
            ))}
          </Card>
          <Card>
            <h2>{t('report.notation')}</h2>
            {group('notation').map((f) => (
              <FindingCard key={f.id} jobId={id} finding={f} onChange={(p) => changeFinding(f.id, p)} />
            ))}
            {group('typo').length > 0 ? <h3>{t('report.typos')}</h3> : null}
            {group('typo').map((f) => (
              <FindingCard key={f.id} jobId={id} finding={f} onChange={(p) => changeFinding(f.id, p)} />
            ))}
          </Card>
          <Card>
            <h2>{t('report.verified')}</h2>
            <ul className="plain">
              {draft.verified.map((v, i) => (
                <li key={`${v.taskId}-${i}`} className="verified-row">
                  <Markdown>{`${v.statement} ✓`}</Markdown>
                  <Button kind="ghost" onClick={() => update({ ...draft, verified: draft.verified.filter((_, j) => j !== i) })}>
                    {t('common.delete')}
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <h2>{t('report.add')}</h2>
            <NewFindingForm
              onAdd={(f) =>
                update(repartition(draft, [...all, { version: 1, id: nextId('finding', all.map((x) => x.id)), status: 'accepted', origin: 'user', ...f }]))
              }
            />
          </Card>
        </div>
        <Card className="report-preview">
          <div className="page-head">
            <h2>{t('report.preview')}</h2>
            <label className="check small">
              <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} /> Markdown
            </label>
          </div>
          {hidden > 0 ? <p className="muted small">{t('report.filtered', { n: hidden })}</p> : null}
          {raw ? <pre className="code" data-testid="preview-raw">{preview.markdown}</pre> : <Markdown>{preview.markdown}</Markdown>}
        </Card>
      </div>
    </div>
  )
}
