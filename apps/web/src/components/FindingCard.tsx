import type { Confidence, Finding, Severity, Verification } from '@corrector/core'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api/client.ts'
import { useT } from '../i18n.ts'
import { Markdown } from './Markdown.tsx'
import { PageViewer } from './PageViewer.tsx'
import { Badge, Button, Dialog, ErrorBox, Field } from './ui.tsx'

const ICON: Record<Severity, string> = { error: '🔴', notation: '🟡', typo: '✏️', formal: '⚠️' }

function VerificationDialog({ jobId, id, onClose }: { jobId: string; id: string; onClose: () => void }) {
  const t = useT()
  const { data, error } = useQuery({ queryKey: ['verification', jobId, id], queryFn: () => api<Verification>('GET', `/api/jobs/${jobId}/verifications/${id}`) })
  return (
    <Dialog title={id} onClose={onClose}>
      <ErrorBox error={error} />
      {data ? (
        <div className="stack">
          <p className="muted small">
            {data.runtime} · exit {data.exitCode} · {data.durationMs} ms
          </p>
          {data.claims?.length ? (
            <table className="table small">
              <tbody>
                {data.claims.map((c) => (
                  <tr key={c.label}>
                    <td>{c.ok ? '✓' : '✗'}</td>
                    <td>{c.label}</td>
                    <td>{c.expected}</td>
                    <td>{c.actual}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <pre className="code">{data.script}</pre>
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
  return (
    <article className={`finding finding-${finding.status}`} data-testid={`finding-${finding.id}`}>
      <header className="finding-head">
        <span className="finding-title">
          {ICON[finding.severity]} {finding.taskId ? <strong>{finding.taskId})</strong> : null} {finding.title}
        </span>
        <span className="finding-meta">
          <Badge tone={finding.confidence === 'high' ? 'ok' : finding.confidence === 'medium' ? 'info' : 'warn'}>{finding.confidence}</Badge>
          <Badge tone={finding.status === 'rejected' ? 'bad' : finding.status === 'accepted' ? 'ok' : finding.status === 'edited' ? 'accent' : 'neutral'}>{finding.status}</Badge>
          {finding.origin === 'user' ? <Badge tone="accent">user</Badge> : null}
        </span>
      </header>
      {editing ? (
        <div className="stack">
          <div className="row">
            <Field label={t('report.task')}>
              <input value={finding.taskId ?? ''} onChange={(e) => edit({ taskId: e.target.value || null })} />
            </Field>
            <Field label={t('report.severity')}>
              <select value={finding.severity} onChange={(e) => edit({ severity: e.target.value as Severity })}>
                {(['error', 'notation', 'typo', 'formal'] as const).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label={t('report.confidence')}>
              <select value={finding.confidence} onChange={(e) => edit({ confidence: e.target.value as Confidence })}>
                {(['high', 'medium', 'low'] as const).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Title">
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
            <div>
              <strong>{t('report.evidence')}:</strong>
              <Markdown>{finding.evidence}</Markdown>
            </div>
          ) : null}
          {finding.fix ? (
            <div>
              <strong>{t('report.fix')}:</strong>
              <Markdown>{finding.fix}</Markdown>
            </div>
          ) : null}
        </div>
      )}
      <footer className="finding-actions">
        <Button kind="ghost" onClick={() => onChange({ status: 'accepted' })} disabled={finding.status === 'accepted'}>
          {t('report.accept')}
        </Button>
        <Button kind="ghost" onClick={() => onChange({ status: finding.status === 'rejected' ? 'proposed' : 'rejected' })} testId={`reject-${finding.id}`}>
          {t('report.reject')}
        </Button>
        <Button kind="ghost" onClick={() => setEditing(!editing)} testId={`edit-${finding.id}`}>
          {editing ? t('report.done') : t('report.edit')}
        </Button>
        {(finding.verificationIds ?? []).map((v) => (
          <Button key={v} kind="ghost" onClick={() => setVerification(v)}>
            {t('report.verification', { id: v })}
          </Button>
        ))}
        {pages.map((p) => (
          <Button key={p} kind="ghost" onClick={() => setPageOpen(p)}>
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
