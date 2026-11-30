import type { FeedbackTarget } from '@corrector/core'
import { GitPullRequest, GitPullRequestArrow, type LucideIcon, MessageSquare, MessageSquarePlus, Monitor } from 'lucide-react'
import { type UiKey, useT } from '../i18n.ts'
import { targetProblem } from '../lib/forms.ts'
import { ChoiceCard, Field, NumberInput } from './ui.tsx'

export type ModeKey = 'gui' | 'issueComment' | 'issueCreate' | 'prNew' | 'prReview'

export function modeOf(target: FeedbackTarget): ModeKey {
  if (target.mode === 'gui') return 'gui'
  if (target.mode === 'issue') return target.action === 'comment' ? 'issueComment' : 'issueCreate'
  return target.prNumber ? 'prReview' : 'prNew'
}

/** Prefills for a newly chosen mode, e.g. the issue that holds the prior review. */
export interface TargetDefaults {
  issue?: number
}

export function defaultTarget(mode: ModeKey, previous?: FeedbackTarget, defaults: TargetDefaults = {}): FeedbackTarget {
  if (previous && modeOf(previous) === mode) return previous
  switch (mode) {
    case 'gui':
      return { mode: 'gui' }
    case 'issueComment':
      return { mode: 'issue', action: 'comment', issue: defaults.issue ?? 1, editExisting: true }
    case 'issueCreate':
      return { mode: 'issue', action: 'create', title: '' }
    case 'prNew':
      return { mode: 'pr', draft: true, inlineComments: false }
    case 'prReview':
      return { mode: 'pr', draft: false, inlineComments: true, prNumber: 1 }
  }
}

const MODE_ICON: Record<ModeKey, LucideIcon> = {
  gui: Monitor,
  issueComment: MessageSquare,
  issueCreate: MessageSquarePlus,
  prNew: GitPullRequest,
  prReview: GitPullRequestArrow,
}

const list = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

/** "Comment on issue · #9", "New issue · Korrektur W45", "GUI only". */
export function describeTarget(target: FeedbackTarget, t: (key: UiKey) => string): string {
  const label = t(`mode.${modeOf(target)}`)
  if (target.mode === 'issue') return target.action === 'comment' ? `${label} · #${target.issue}` : target.title.trim() ? `${label} · ${target.title.trim()}` : label
  if (target.mode === 'pr' && target.prNumber) return `${label} · #${target.prNumber}`
  return label
}

/** Choose gui / issue / pr and their options (docs/07 wizard step 5, publish page). */
export function FeedbackTargetForm({
  value,
  onChange,
  github,
  defaults,
}: {
  value: FeedbackTarget
  onChange: (t: FeedbackTarget) => void
  github: boolean
  defaults?: TargetDefaults
}) {
  const t = useT()
  const mode = modeOf(value)
  const modes: ModeKey[] = github ? ['gui', 'issueComment', 'issueCreate', 'prNew', 'prReview'] : ['gui']
  const problem = targetProblem(value)
  return (
    <div className="stack">
      <div className="choices" role="radiogroup">
        {modes.map((m) => (
          <ChoiceCard
            key={m}
            name="feedback-mode"
            checked={m === mode}
            onChange={() => onChange(defaultTarget(m, undefined, defaults))}
            icon={MODE_ICON[m]}
            title={t(`mode.${m}`)}
            description={t(`mode.${m}Desc`)}
            testId={`mode-${m}`}
          />
        ))}
      </div>
      {value.mode === 'issue' && value.action === 'comment' ? (
        <div className="row">
          <Field label={t('mode.issueNumber')}>
            <NumberInput value={value.issue} onChange={(issue) => onChange({ ...value, issue })} testId="issue-number" />
          </Field>
          <label className="check">
            <input type="checkbox" checked={value.editExisting} onChange={(e) => onChange({ ...value, editExisting: e.target.checked })} />
            {t('mode.editExisting')}
          </label>
        </div>
      ) : null}
      {value.mode === 'issue' && value.action === 'create' ? (
        <div className="row">
          <Field label={t('mode.title')} {...(problem ? { hint: t(problem) } : {})}>
            <input value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} aria-invalid={problem !== null} data-testid="issue-title" />
          </Field>
          <Field label={t('mode.labels')}>
            <input value={(value.labels ?? []).join(', ')} onChange={(e) => onChange({ ...value, labels: list(e.target.value) })} />
          </Field>
          <Field label={t('mode.assignees')}>
            <input value={(value.assignees ?? []).join(', ')} onChange={(e) => onChange({ ...value, assignees: list(e.target.value) })} />
          </Field>
        </div>
      ) : null}
      {value.mode === 'pr' && !value.prNumber ? (
        <div className="row">
          <Field label={t('mode.base')}>
            <input
              value={value.base ?? ''}
              onChange={(e) => {
                const { base: _b, ...rest } = value
                onChange(e.target.value ? { ...rest, base: e.target.value } : rest)
              }}
            />
          </Field>
          <label className="check">
            <input type="checkbox" checked={value.draft} onChange={(e) => onChange({ ...value, draft: e.target.checked })} />
            {t('mode.draft')}
          </label>
        </div>
      ) : null}
      {value.mode === 'pr' && value.prNumber ? (
        <div className="row">
          <Field label={t('mode.prNumber')}>
            <NumberInput value={value.prNumber} onChange={(prNumber) => onChange({ ...value, prNumber })} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={value.inlineComments} onChange={(e) => onChange({ ...value, inlineComments: e.target.checked })} />
            {t('mode.inline')}
          </label>
        </div>
      ) : null}
    </div>
  )
}
