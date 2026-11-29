import { MessageCircleQuestion, ShieldAlert } from 'lucide-react'
import { useState } from 'react'
import { api } from '../api/client.ts'
import type { OpenRequest } from '../api/events.ts'
import { useT } from '../i18n.ts'
import { Button, Dialog, ErrorBox } from './ui.tsx'

export function ApprovalDialog({ jobId, request }: { jobId: string; request: OpenRequest }) {
  const t = useT()
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const answer = async (outcome: 'allowed-once' | 'rejected') => {
    setBusy(true)
    try {
      await api('POST', `/api/jobs/${jobId}/approvals/${request.requestId}`, { outcome })
    } catch (e) {
      setError(e)
      setBusy(false)
    }
  }
  return (
    <Dialog title={t('run.approval.title')} icon={ShieldAlert} testId="approval-dialog" onClose={() => void answer('rejected')}>
      <p>
        <code className="task-tag">{request.tool ?? '?'}</code>
      </p>
      {request.reason ? <pre className="code">{request.reason}</pre> : null}
      <ErrorBox error={error} />
      <div className="actions">
        <Button kind="danger" onClick={() => void answer('rejected')} disabled={busy}>
          {t('run.approval.reject')}
        </Button>
        <Button kind="primary" onClick={() => void answer('allowed-once')} disabled={busy} testId="approval-allow">
          {t('run.approval.allow')}
        </Button>
      </div>
    </Dialog>
  )
}

interface Question {
  id: string
  question?: string
  header?: string
  options?: { label: string; description?: string }[]
  multiSelect?: boolean
}

export function QuestionDialog({ jobId, request }: { jobId: string; request: OpenRequest }) {
  const t = useT()
  const questions = (request.questions ?? []) as Question[]
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})
  const [error, setError] = useState<unknown>(null)
  const send = async (cancelled: boolean) => {
    try {
      await api(
        'POST',
        `/api/jobs/${jobId}/questions/${request.requestId}`,
        cancelled
          ? { cancelled: true }
          : { answers: questions.map((q) => ({ id: q.id, selected: selected[q.id] ?? [], ...(custom[q.id] ? { custom: custom[q.id] } : {}) })) },
      )
    } catch (e) {
      setError(e)
    }
  }
  return (
    <Dialog title={t('run.question.title')} icon={MessageCircleQuestion} testId="question-dialog" onClose={() => void send(true)}>
      {questions.map((q) => (
        <fieldset key={q.id} className="question">
          <legend>{q.header ?? q.question ?? q.id}</legend>
          {q.header && q.question ? <p>{q.question}</p> : null}
          {(q.options ?? []).map((o) => {
            const chosen = (selected[q.id] ?? []).includes(o.label)
            return (
              <label key={o.label} className="check">
                <input
                  type={q.multiSelect ? 'checkbox' : 'radio'}
                  name={q.id}
                  checked={chosen}
                  onChange={() =>
                    setSelected((s) => ({
                      ...s,
                      [q.id]: q.multiSelect ? (chosen ? (s[q.id] ?? []).filter((x) => x !== o.label) : [...(s[q.id] ?? []), o.label]) : [o.label],
                    }))
                  }
                />
                <span>
                  {o.label}
                  {o.description ? <span className="muted"> — {o.description}</span> : null}
                </span>
              </label>
            )
          })}
          <input placeholder={t('run.question.custom')} value={custom[q.id] ?? ''} onChange={(e) => setCustom((c) => ({ ...c, [q.id]: e.target.value }))} />
        </fieldset>
      ))}
      <ErrorBox error={error} />
      <div className="actions">
        <Button onClick={() => void send(true)}>{t('common.cancel')}</Button>
        <Button kind="primary" onClick={() => void send(false)}>
          {t('run.question.send')}
        </Button>
      </div>
    </Dialog>
  )
}
