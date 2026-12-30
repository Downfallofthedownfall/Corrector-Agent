import type { Confidence, Finding, Severity, Verification } from '@corrector/core'
import { useQuery } from '@tanstack/react-query'
import { Calculator, Check, CircleCheck, CircleX, FileImage, Pencil, Undo2, X } from 'lucide-react'
import { useState } from 'react'
import { api } from '../api/client.ts'
import { useT } from '../i18n.ts'
import { Markdown } from './Markdown.tsx'
import { PageViewer } from './PageViewer.tsx'
import { Button, Dialog, ErrorBox, Field, Pill, type Tone } from './ui.tsx'

const STATUS_TONE: Record<Finding['status'], Tone> = { proposed: 'neutral', accepted: 'ok', rejected: 'bad', edited: 'accent' }
const CONF_TONE: Record<Confidence, Tone> = { high: 'ok', medium: 'info', low: 'warn' }

function VerificationDialog({ jobId, id, onClose }: { jobId: string; id: string; onClose: () => void }) {
  const t = useT()
  const { data, error } = useQuery({ queryKey: ['verification', jobId, id], queryFn: () => api<Verification>('GET', `/api/jobs/${jobId}/verifications/${id}`) })
  return (
    <Dialog title={id} icon={Calculator} onClose={onClose}>
      <ErrorBox error={error} />
      {data ? (
        <div className="stack">
          <div className="row center">
            <Pill tone={data.exitCode === 0 ? 'ok' : 'bad'}>exit {data.exitCode}</Pill>
            <span className="muted small">
              {data.runtime} · {data.durationMs} ms
            </span>
          </div>
          {data.claims?.length ? (
            <ul className="records">
              {data.claims.map((c) => (
                <li key={c.label}>
                  {c.ok ? <CircleCheck size={16} className="ok-text" aria-hidden /> : <CircleX size={16} className="bad-text" aria-hidden />}
                  <code>{c.label}</code>
                  <span className="muted small">
                    {c.expected} → {c.actual || '—'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <pre className="terminal" style={{ whiteSpace: 'pre-wrap' }}>
            {data.script}
          </pre>
          <pre className="code">{data.stdout}</pre>
          {data.stderr ? <pre className="code bad-text">{data.stderr}</pre> : null}
        </div>
      ) : (
        <p className="muted">{t('common.loading')}</p>
      )}
      <div className="actions">
        <Button onClick={onClose}>{t('common.close')}</Button>
      </div>
    </Dialog>
  )
}

export function FindingCard({ jobId, finding, onChange }: { jobId: string; finding: Finding; onChange: (patch: Partial<Finding>) => void }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [verification, setVerification] = useState<string | null>(null)
  const [pageOpen, setPageOpen] = useState<number | null>(null)
  const edit = (patch: Partial<Finding>) => onChange({ ...patch, status: 'edited' })
  const pages = [...new Set(finding.locations.map((l) => l.page).filter((p): p is number => p !== undefined))]
  const rejected = finding.status === 'rejected'
  return (
    <article className={`finding sev-${finding.severity} finding-${finding.status}`} data-testid={`finding-${finding.id}`}>
      <header className="finding-head">
        <span className="finding-title">
          {finding.taskId ? <span className="task-tag">{finding.taskId}</span> : null}
          <span>{finding.title}</span>
        </span>
        <span className="finding-meta">
          <Pill tone={CONF_TONE[finding.confidence]}>{t(`conf.${finding.confidence}`)}</Pill>
          {finding.status !== 'proposed' ? <Pill tone={STATUS_TONE[finding.status]} plain>{t(`fstatus.${finding.status}`)}</Pill> : null}
          {finding.origin === 'user' ? <Pill tone="accent" plain>{t('origin.user')}</Pill> : null}
        </span>
      </header>
      {editing ? (
        <div className="stack" style={{ marginTop: '0.6rem' }}>
          <div className="row">
            <Field label={t('report.task')}>
              <input value={finding.taskId ?? ''} onChange={(e) => edit({ taskId: e.target.value || null })} />
            </Field>
            <Field label={t('report.severity')}>
              <select value={finding.severity} onChange={(e) => edit({ severity: e.target.value as Severity })}>
                {(['error', 'notation', 'typo', 'formal'] as const).map((s) => (
                  <option key={s} value={s}>
                    {t(`sev.${s}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('report.confidence')}>
              <select value={finding.confidence} onChange={(e) => edit({ confidence: e.target.value as Confidence })}>
                {(['high', 'medium', 'low'] as const).map((c) => (
                  <option key={c} value={c}>
                    {t(`conf.${c}`)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label={t('report.titleLabel')}>
            <input value={finding.title} maxLength={80} onChange={(e) => edit({ title: e.target.value })} data-testid="edit-title" />
          </Field>
          {(['detail', 'evidence', 'fix'] as const).map((key) => (
            <div key={key} className="editor">
              <Field label={t(key === 'detail' ? 'report.detail' : key === 'evidence' ? 'report.evidence' : 'report.fix')}>
                <textarea rows={4} value={finding[key] ?? ''} onChange={(e) => edit({ [key]: e.target.value } as Partial<Finding>)} />
              </Field>
              <Markdown className="editor-preview">{finding[key] ?? ''}</Markdown>
            </div>
          ))}
        </div>
      ) : (
        <div className="finding-body">
          {finding.detail ? <Markdown>{finding.detail}</Markdown> : null}
          {finding.evidence ? (
            <>
              <div className="label">{t('report.evidence')}</div>
              <Markdown>{finding.evidence}</Markdown>
            </>
          ) : null}
          {finding.fix ? (
            <>
              <div className="label">{t('report.fix')}</div>
              <Markdown>{finding.fix}</Markdown>
            </>
          ) : null}
          {finding.codeEdits?.length ? (
            <>
              <div className="label">{t('report.codeEdits')}</div>
              {finding.codeEdits.map((codeEdit, i) => (
                <div key={`${codeEdit.file}-${i}`}>
                  <div className="mono small">
                    {codeEdit.file}
                    {codeEdit.cell !== undefined ? ` · ${t('report.cell', { n: codeEdit.cell })}` : `:${codeEdit.startLine}-${codeEdit.endLine}`}
                  </div>
                  <pre className="code">{codeEdit.replacement}</pre>
                </div>
              ))}
            </>
          ) : null}
        </div>
      )}
      <footer className="finding-actions">
        <Button kind="ghost" size="sm" icon={Check} onClick={() => onChange({ status: 'accepted' })} disabled={finding.status === 'accepted'}>
          {t('report.accept')}
        </Button>
        <Button kind="ghost" size="sm" icon={rejected ? Undo2 : X} onClick={() => onChange({ status: rejected ? 'proposed' : 'rejected' })} testId={`reject-${finding.id}`}>
          {rejected ? t('report.unreject') : t('report.reject')}
        </Button>
        <Button kind="ghost" size="sm" icon={editing ? Check : Pencil} onClick={() => setEditing(!editing)} testId={`edit-${finding.id}`}>
          {editing ? t('report.done') : t('report.edit')}
        </Button>
        <span className="spacer" />
        {(finding.verificationIds ?? []).map((v) => (
          <Button key={v} kind="ghost" size="sm" icon={Calculator} onClick={() => setVerification(v)} title={t('report.verification', { id: v })}>
            {v}
          </Button>
        ))}
        {pages.map((p) => (
          <Button key={p} kind="ghost" size="sm" icon={FileImage} onClick={() => setPageOpen(p)}>
            {t('common.page', { n: p })}
          </Button>
        ))}
      </footer>
      {verification ? <VerificationDialog jobId={jobId} id={verification} onClose={() => setVerification(null)} /> : null}
      {pageOpen !== null ? (
        <div className="hidden-viewer">
          <PageViewer
            jobId={jobId}
            pages={[{ role: 'submission', page: pageOpen }]}
            findings={[finding]}
            focus={{ role: 'submission', page: pageOpen }}
            onClose={() => setPageOpen(null)}
          />
        </div>
      ) : null}
    </article>
  )
}
