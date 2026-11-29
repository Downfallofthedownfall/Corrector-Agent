import { type ReactNode, useEffect, useRef } from 'react'
import { ApiError } from '../api/client.ts'
import { useT } from '../i18n.ts'

export function Button({
  children,
  onClick,
  kind = 'secondary',
  disabled,
  type = 'button',
  title,
  testId,
}: {
  children: ReactNode
  onClick?: () => void
  kind?: 'primary' | 'secondary' | 'danger' | 'ghost'
  disabled?: boolean
  type?: 'button' | 'submit'
  title?: string
  testId?: string
}) {
  return (
    <button type={type} className={`btn btn-${kind}`} onClick={onClick} disabled={disabled} title={title} data-testid={testId}>
      {children}
    </button>
  )
}

const STATUS_TONE: Record<string, string> = {
  draft: 'neutral',
  queued: 'neutral',
  running: 'info',
  'awaiting-input': 'warn',
  review: 'accent',
  publishing: 'info',
  published: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
  pending: 'neutral',
  done: 'ok',
  skipped: 'neutral',
}

export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  const text = typeof children === 'string' ? children : ''
  return <span className={`badge badge-${tone ?? STATUS_TONE[text] ?? 'neutral'}`}>{children}</span>
}

export function ErrorBox({ error }: { error: unknown }) {
  const t = useT()
  if (!error) return null
  const message = error instanceof ApiError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error)
  return (
    <div className="error-box" role="alert">
      <strong>{t('common.error')}</strong>
      <div>{message}</div>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  )
}

export function Dialog({ title, children, onClose, testId }: { title: string; children: ReactNode; onClose?: () => void; testId?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog ref={ref} className="dialog" data-testid={testId} onCancel={(e) => {
      e.preventDefault()
      onClose?.()
    }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  )
}

export function Card({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={`card ${className ?? ''}`} data-testid={testId}>
      {children}
    </section>
  )
}
