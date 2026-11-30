import { CircleAlert, CircleCheck, Info, type LucideIcon, TriangleAlert, X } from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/client.ts'
import { type UiKey, useT } from '../i18n.ts'
import { parsePositiveInt } from '../lib/forms.ts'
import { useToasts } from '../state/ui.ts'

/**
 * A whole number ≥ 1 (issue or PR number). The field may be empty or half-typed
 * while editing; only valid numbers reach `onChange`, and leaving the field
 * shows the last valid number again.
 */
export function NumberInput({ value, onChange, testId, style }: { value: number; onChange: (n: number) => void; testId?: string; style?: CSSProperties }) {
  const [text, setText] = useState(String(value))
  // A new value from outside (e.g. a default) replaces the text unless the text already says it.
  useEffect(() => {
    setText((current) => (parsePositiveInt(current) === value ? current : String(value)))
  }, [value])
  return (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      step={1}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        const n = parsePositiveInt(e.target.value)
        if (n !== null) onChange(n)
      }}
      onBlur={() => setText(String(value))}
      data-testid={testId}
      style={style}
    />
  )
}

export function Button({
  children,
  onClick,
  kind = 'secondary',
  size,
  icon: Icon,
  disabled,
  type = 'button',
  title,
  testId,
  ariaLabel,
}: {
  children?: ReactNode
  onClick?: () => void
  kind?: 'primary' | 'secondary' | 'danger' | 'ghost'
  size?: 'sm'
  icon?: LucideIcon
  disabled?: boolean
  type?: 'button' | 'submit'
  title?: string
  testId?: string
  ariaLabel?: string
}) {
  const iconOnly = children === undefined
  return (
    <button
      type={type}
      className={`btn btn-${kind}${size === 'sm' ? ' btn-sm' : ''}${iconOnly ? ' icon-btn' : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title ?? ariaLabel}
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {Icon ? <Icon className="icon" size={size === 'sm' ? 14 : 16} aria-hidden /> : null}
      {children}
    </button>
  )
}

export type Tone = 'neutral' | 'ok' | 'info' | 'warn' | 'bad' | 'accent'

const STATUS_TONE: Record<string, Tone> = {
  draft: 'neutral',
  queued: 'neutral',
  running: 'info',
  'awaiting-input': 'warn',
  review: 'accent',
  publishing: 'info',
  saved: 'ok',
  published: 'ok',
  failed: 'bad',
  cancelled: 'neutral',
}

export function Pill({ children, tone = 'neutral', plain, pulse, testId }: { children: ReactNode; tone?: Tone; plain?: boolean; pulse?: boolean; testId?: string }) {
  return (
    <span className={`pill tone-${tone}${plain ? ' plain' : ''}${pulse ? ' pulse' : ''}`} data-testid={testId}>
      {children}
    </span>
  )
}

/** Job status as a coloured, translated pill. */
export function StatusPill({ status, testId }: { status: string; testId?: string }) {
  const t = useT()
  const tone = STATUS_TONE[status] ?? 'neutral'
  return (
    <Pill tone={tone} pulse={status === 'running' || status === 'publishing'} {...(testId ? { testId } : {})}>
      {t(`status.${status}` as UiKey)}
    </Pill>
  )
}

const CALLOUT_ICON: Record<string, LucideIcon> = { error: CircleAlert, warn: TriangleAlert, info: Info, ok: CircleCheck }

export function Callout({ tone, title, children, testId }: { tone: 'error' | 'warn' | 'info' | 'ok'; title?: ReactNode; children?: ReactNode; testId?: string }) {
  const Icon = CALLOUT_ICON[tone]!
  return (
    <div className={`callout ${tone}`} role={tone === 'error' ? 'alert' : undefined} data-testid={testId}>
      <Icon className="icon" size={18} aria-hidden />
      <div>
        {title ? <strong>{title}</strong> : null}
        {children ? <div>{children}</div> : null}
      </div>
    </div>
  )
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error)
}

export function ErrorBox({ error }: { error: unknown }) {
  const t = useT()
  if (!error) return null
  return <Callout tone="error" title={t('common.error')}>{errorMessage(error)}</Callout>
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

export function Dialog({
  title,
  icon: Icon,
  children,
  onClose,
  testId,
}: {
  title: string
  icon?: LucideIcon
  children: ReactNode
  onClose?: () => void
  testId?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="dialog"
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault()
        onClose?.()
      }}
    >
      <h2>
        {Icon ? <Icon className="icon" size={20} aria-hidden /> : null}
        {title}
      </h2>
      {children}
    </dialog>
  )
}

export function Card({
  children,
  className,
  testId,
  title,
  icon: Icon,
  actions,
  description,
}: {
  children: ReactNode
  className?: string
  testId?: string
  title?: ReactNode
  icon?: LucideIcon
  actions?: ReactNode
  description?: ReactNode
}) {
  return (
    <section className={`card ${className ?? ''}`} data-testid={testId}>
      {title || actions ? (
        <div className="card-head">
          <h2>
            {Icon ? <Icon className="icon" size={17} aria-hidden /> : null}
            {title}
          </h2>
          {actions ? <div className="actions">{actions}</div> : null}
        </div>
      ) : null}
      {description ? <p className="card-desc">{description}</p> : null}
      {children}
    </section>
  )
}

export function PageHeader({ title, eyebrow, subtitle, actions }: { title: ReactNode; eyebrow?: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div style={{ minWidth: 0 }}>
        {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1>{title}</h1>
        {subtitle ? <div className="subtitle">{subtitle}</div> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </header>
  )
}

export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={26} aria-hidden />
      </div>
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  )
}

/** A radio button drawn as a card with icon, title and one line of description. */
export function ChoiceCard({
  name,
  checked,
  onChange,
  icon: Icon,
  title,
  description,
  disabled,
  testId,
}: {
  name: string
  checked: boolean
  onChange: () => void
  icon: LucideIcon
  title: string
  description?: string
  disabled?: boolean
  testId?: string
}) {
  return (
    <label className={`choice${checked ? ' active' : ''}`} style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}>
      <input type="radio" name={name} checked={checked} onChange={onChange} disabled={disabled} data-testid={testId} />
      <span className="choice-icon">
        <Icon size={18} aria-hidden />
      </span>
      <span>
        <span className="choice-title">{title}</span>
        {description ? <span className="choice-desc">{description}</span> : null}
      </span>
    </label>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  iconOnly,
}: {
  value: T
  options: { value: T; label: string; icon?: LucideIcon; testId?: string }[]
  onChange: (v: T) => void
  label: string
  iconOnly?: boolean
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={o.value === value ? 'active' : ''}
          aria-pressed={o.value === value}
          aria-label={iconOnly ? o.label : undefined}
          onClick={() => onChange(o.value)}
          title={o.label}
          data-testid={o.testId}
        >
          {o.icon ? <o.icon size={14} aria-hidden /> : null}
          {iconOnly ? null : o.label}
        </button>
      ))}
    </div>
  )
}

export function Skeleton({ count = 3 }: { count?: number }) {
  return (
    <div aria-busy="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  )
}

export function Toasts() {
  const toasts = useToasts((s) => s.toasts)
  const dismiss = useToasts((s) => s.dismiss)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = t.tone === 'ok' ? CircleCheck : t.tone === 'error' ? CircleAlert : Info
        return (
          <div key={t.id} className={`toast ${t.tone}`}>
            <Icon size={18} aria-hidden />
            <span style={{ flex: 1 }}>{t.text}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <X size={14} aria-hidden />
            </button>
          </div>
        )
      })}
    </div>
  )
}
