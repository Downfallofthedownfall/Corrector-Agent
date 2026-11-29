import type { FeedbackTarget } from '@corrector/core'
import { GitPullRequest, GitPullRequestArrow, type LucideIcon, MessageSquare, MessageSquarePlus, Monitor } from 'lucide-react'
import { useT } from '../i18n.ts'
import { ChoiceCard, Field } from './ui.tsx'

export type ModeKey = 'gui' | 'issueComment' | 'issueCreate' | 'prNew' | 'prReview'

export function modeOf(target: FeedbackTarget): ModeKey {
  if (target.mode === 'gui') return 'gui'
  if (target.mode === 'issue') return target.action === 'comment' ? 'issueComment' : 'issueCreate'
  return target.prNumber ? 'prReview' : 'prNew'
}

export function defaultTarget(mode: ModeKey, previous?: FeedbackTarget): FeedbackTarget {
  if (previous && modeOf(previous) === mode) return previous
  switch (mode) {
    case 'gui':
      return { mode: 'gui' }
    case 'issueComment':
      return { mode: 'issue', action: 'comment', issue: 1, editExisting: true }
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

/** Choose gui / issue / pr and their options (docs/07 wizard step 5, publish page). */
export function FeedbackTargetForm({ value, onChange, github }: { value: FeedbackTarget; onChange: (t: FeedbackTarget) => void; github: boolean }) {
  const t = useT()
  const mode = modeOf(value)
  const modes: ModeKey[] = github ? ['gui', 'issueComment', 'issueCreate', 'prNew', 'prReview'] : ['gui']
  return (
    <div className="stack">
      <div className="choices" role="radiogroup">
        {modes.map((m) => (
          <ChoiceCard
            key={m}
            name="feedback-mode"
            checked={m === mode}
            onChange={() => onChange(defaultTarget(m))}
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
            <input type="number" min={1} value={value.issue} onChange={(e) => onChange({ ...value, issue: Number(e.target.value) || 1 })} data-testid="issue-number" />
          </Field>
          <label className="check">
            <input type="checkbox" checked={value.editExisting} onChange={(e) => onChange({ ...value, editExisting: e.target.checked })} />
            {t('mode.editExisting')}
          </label>
        </div>
      ) : null}
      {value.mode === 'issue' && value.action === 'create' ? (
        <div className="row">
          <Field label={t('mode.title')}>
            <input value={value.title} onChange={(e) => onChange({ ...value, title: e.target.value })} />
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
            <input type="number" min={1} value={value.prNumber} onChange={(e) => onChange({ ...value, prNumber: Number(e.target.value) || 1 })} />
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
