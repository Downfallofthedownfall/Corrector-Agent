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
  taskComparator,
} from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, CircleCheck, Code, Copy, Eye, FileQuestion, MessageSquareQuote, Plus, Save, Trash2, Undo2, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client.ts'
import type { JobDetail, ReportResponse } from '../api/types.ts'
import { FindingCard } from '../components/FindingCard.tsx'
import { JobHeader } from '../components/JobHeader.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Button, Card, EmptyState, ErrorBox, Field, Pill, Segmented, Skeleton } from '../components/ui.tsx'
import { useT } from '../i18n.ts'
import { href, navigate, useLeaveGuard } from '../router.ts'
import { toast } from '../state/ui.ts'

function repartition(report: Report, all: Finding[]): Report {
  return { ...report, formal: all.filter((f) => f.severity === 'formal'), findings: all.filter((f) => f.severity !== 'formal') }
}

const SEV_COLOR: Record<Severity, string> = { error: 'var(--red)', notation: 'var(--yellow)', typo: 'var(--info)', formal: 'var(--warn)' }

function SectionTitle({ color, children, count }: { color?: string; children: ReactNode; count?: number }) {
  return (
    <h2 className="section-title">
      {color ? <span style={{ width: 10, height: 10, borderRadius: '50%', background: color, flex: 'none' }} aria-hidden /> : null}
      {children}
      {count !== undefined ? <span className="count">{count}</span> : null}
    </h2>
  )
}

function NewFindingForm({ onAdd }: { onAdd: (f: Omit<Finding, 'id' | 'version' | 'status' | 'origin'>) => void }) {
  const t = useT()
  const [taskId, setTaskId] = useState('')
  const [severity, setSeverity] = useState<Severity>('notation')
  const [title, setTitle] = useState('')
  const [detail, setDetail] = useState('')
  return (
    <div className="stack">
      <div className="row">
        <Field label={t('report.task')}>
          <input value={taskId} onChange={(e) => setTaskId(e.target.value)} placeholder="2b" />
        </Field>
        <Field label={t('report.severity')}>
          <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
            {(['error', 'notation', 'typo', 'formal'] as const).map((s) => (
              <option key={s} value={s}>
                {t(`sev.${s}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('report.titleLabel')}>
          <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </div>
      <Field label={t('report.detail')}>
        <textarea rows={3} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </Field>
      <div>
        <Button
          icon={Plus}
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
  const [view, setView] = useState<'rendered' | 'markdown'>('rendered')
  useEffect(() => {
    if (remote.data && !dirty) setDraft(remote.data.report)
  }, [remote.data, dirty])
  const save = useMutation({
    mutationFn: (report: Report) => api<ReportResponse>('PATCH', `/api/jobs/${id}/report`, report),
    onSuccess: (data) => {
      setDirty(false)
      qc.setQueryData(['report', id], data)
      toast('ok', t('report.savedToast'))
    },
  })

  // Unsaved edits: ask before leaving, and save with Ctrl+S / Cmd+S.
  useLeaveGuard(dirty ? t('report.leaveConfirm') : null)
  const latest = useRef({ draft, dirty, pending: save.isPending })
  latest.current = { draft, dirty, pending: save.isPending }
  const saveMutate = save.mutate
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      const { draft: d, dirty: changed, pending } = latest.current
      if (d && changed && !pending) saveMutate(d)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveMutate])

  const job = detail.data?.job
  const options = job?.input.options
  const preview = useMemo(
    () => (draft && job ? renderReport(draft, { mode: job.input.feedback.mode, options: job.input.options }) : null),
    [draft, job],
  )

  if (remote.error) {
    return (
      <div className="page">
        <JobHeader id={id} job={job} current="report" status={job?.status} />
        <div className="card">
          <EmptyState
            icon={FileQuestion}
            title={t('report.none')}
            action={
              <a className="btn" href={href({ name: 'run', id })}>
                {t('nav.run')}
              </a>
            }
          />
        </div>
      </div>
    )
  }
  if (!draft || !job || !preview || !options) {
    return (
      <div className="page">
        <JobHeader id={id} job={job} current="report" status={job?.status} />
        <Skeleton count={4} />
      </div>
    )
  }

  const update = (next: Report) => {
    setDraft(next)
    setDirty(true)
  }
  // Read and edit in task order, like the rendered report: the model adds findings as it verifies them.
  const byTask = taskComparator(draft.taskOrder)
  const all = [...draft.formal, ...draft.findings].sort((a, b) => byTask(a.taskId, b.taskId))
  const changeFinding = (fid: string, patch: Partial<Finding>) => update(repartition(draft, all.map((f) => (f.id === fid ? { ...f, ...patch } : f))))
  const changeAssessment = (aid: string, patch: Partial<Assessment>) =>
    update({ ...draft, assessments: draft.assessments.map((a) => (a.id === aid ? { ...a, ...patch } : a)) })
  const group = (sev: Severity) => all.filter((f) => f.severity === sev)
  const items = publishableItems(draft, options)
  const hidden = items.omitted.rejected + items.omitted.lowConfidence + items.omitted.typos
  const cards = (sev: Severity) => group(sev).map((f) => <FindingCard key={f.id} jobId={id} finding={f} onChange={(p) => changeFinding(f.id, p)} />)

  return (
    <div className="page">
      <JobHeader
        id={id}
        job={job}
        current="report"
        status={job.status}
        subtitle={
          <>
            {draft.header.assignmentLabel ? <span className="muted small">{draft.header.assignmentLabel}</span> : null}
            {dirty ? (
              <Pill tone="warn" testId="save-state">
                {t('report.unsaved')}
              </Pill>
            ) : remote.data?.edited ? (
              <Pill tone="ok" testId="save-state">
                {t('report.saved')}
              </Pill>
            ) : null}
          </>
        }
        actions={
          <>
            <Button icon={Save} onClick={() => save.mutate(draft)} disabled={!dirty || save.isPending} title={t('report.saveShortcut')} testId="report-save">
              {t('common.save')}
            </Button>
            <Button
              kind="primary"
              disabled={save.isPending}
              onClick={() =>
                dirty ? save.mutate(draft, { onSuccess: () => navigate({ name: 'publish', id }, { force: true }) }) : navigate({ name: 'publish', id })
              }
              testId="to-publish"
            >
              {dirty ? t('report.saveAndPublish') : t('report.toPublish')}
              <ArrowRight size={16} aria-hidden />
            </Button>
          </>
        }
      />
      <ErrorBox error={save.error} />
      <div className="toolbar">
        <Pill tone="bad" plain>
          {group('error').filter((f) => f.status !== 'rejected').length} {t('report.stat.errors')}
        </Pill>
        <Pill tone="warn" plain>
          {group('notation').filter((f) => f.status !== 'rejected').length} {t('report.stat.notation')}
        </Pill>
        <Pill tone="ok" plain>
          {draft.verified.length} {t('report.stat.verified')}
        </Pill>
        {hidden > 0 ? (
          <Pill plain>
            {hidden} {t('report.stat.hidden')}
          </Pill>
        ) : null}
      </div>
      <div className="report-grid">
        <div>
          <Card testId="summary">
            <Markdown>{renderSummaryMarkdown(draft, { options })}</Markdown>
          </Card>

          {group('formal').length > 0 ? (
            <section className="card">
              <SectionTitle color={SEV_COLOR.formal} count={group('formal').length}>
                {t('report.formal')}
              </SectionTitle>
              {cards('formal')}
            </section>
          ) : null}

          {draft.priorComments.length > 0 ? (
            <section className="card">
              <SectionTitle count={draft.priorComments.length}>
                <MessageSquareQuote size={17} aria-hidden /> {t('report.prior')}
              </SectionTitle>
              {draft.priorComments.map((c) => {
                const a = draft.assessments.find((x) => x.priorCommentId === c.id)
                return (
                  <article key={c.id} className={`prior finding-${a?.status ?? 'proposed'}`}>
                    <blockquote>
                      {c.taskId ? <span className="task-tag">{c.taskId}</span> : null} {c.quote}
                    </blockquote>
                    {a ? (
                      <div className="stack">
                        <div className="row center">
                          <Segmented<Assessment['verdict']>
                            label={t('report.prior')}
                            value={a.verdict}
                            onChange={(v) => changeAssessment(a.id, { verdict: v, status: 'edited' })}
                            options={(['agree', 'partially', 'disagree'] as const).map((v) => ({ value: v, label: t(`report.verdict.${v}`) }))}
                          />
                          <Pill tone={a.confidence === 'high' ? 'ok' : a.confidence === 'medium' ? 'info' : 'warn'}>{t(`conf.${a.confidence}`)}</Pill>
                          <span className="spacer" />
                          <Button
                            kind="ghost"
                            size="sm"
                            icon={a.status === 'rejected' ? Undo2 : X}
                            onClick={() => changeAssessment(a.id, { status: a.status === 'rejected' ? 'proposed' : 'rejected' })}
                          >
                            {a.status === 'rejected' ? t('report.unreject') : t('report.reject')}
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
            </section>
          ) : null}

          <section className="card">
            <SectionTitle color={SEV_COLOR.error} count={group('error').length}>
              {t('report.errors')}
            </SectionTitle>
            {group('error').length === 0 ? <p className="muted small">{t('report.empty')}</p> : cards('error')}
          </section>
          <section className="card">
            <SectionTitle color={SEV_COLOR.notation} count={group('notation').length}>
              {t('report.notation')}
            </SectionTitle>
            {group('notation').length === 0 ? <p className="muted small">{t('report.empty')}</p> : cards('notation')}
            {group('typo').length > 0 ? (
              <>
                <SectionTitle color={SEV_COLOR.typo} count={group('typo').length}>
                  {t('report.typos')}
                </SectionTitle>
                {cards('typo')}
              </>
            ) : null}
          </section>
          <section className="card">
            <SectionTitle count={draft.verified.length}>
              <CircleCheck size={17} className="ok-text" aria-hidden /> {t('report.verified')}
            </SectionTitle>
            {draft.verified.length === 0 ? <p className="muted small">{t('report.empty')}</p> : null}
            <ul className="plain">
              {[...draft.verified]
                .sort((a, b) => byTask(a.taskId, b.taskId))
                .map((v, i) => (
                  <li key={`${v.taskId}-${i}`} className="verified-row">
                    <Markdown>{v.statement}</Markdown>
                    <Button
                      kind="ghost"
                      size="sm"
                      icon={Trash2}
                      ariaLabel={t('common.delete')}
                      onClick={() => update({ ...draft, verified: draft.verified.filter((x) => x !== v) })}
                    />
                  </li>
                ))}
            </ul>
          </section>
          <Card title={t('report.add')} icon={Plus}>
            <NewFindingForm
              onAdd={(f) =>
                update(repartition(draft, [...all, { version: 1, id: nextId('finding', all.map((x) => x.id)), status: 'accepted', origin: 'user', ...f }]))
              }
            />
          </Card>
        </div>
        <Card
          className="report-preview"
          title={t('report.preview')}
          icon={Eye}
          actions={
            <>
              <Segmented<'rendered' | 'markdown'>
                label={t('report.preview')}
                value={view}
                onChange={setView}
                options={[
                  { value: 'rendered', label: t('report.rendered'), icon: Eye },
                  { value: 'markdown', label: t('report.markdown'), icon: Code, testId: 'view-markdown' },
                ]}
              />
              <Button
                kind="ghost"
                size="sm"
                icon={Copy}
                ariaLabel={t('report.copy')}
                onClick={() => void navigator.clipboard.writeText(preview.markdown).then(() => toast('ok', t('common.copied')))}
              />
            </>
          }
        >
          {hidden > 0 ? <p className="muted small">{t('report.filtered', { n: hidden })}</p> : null}
          {view === 'markdown' ? (
            <pre className="code" data-testid="preview-raw" style={{ maxHeight: 'none' }}>
              {preview.markdown}
            </pre>
          ) : (
            <Markdown>{preview.markdown}</Markdown>
          )}
        </Card>
      </div>
    </div>
  )
}
