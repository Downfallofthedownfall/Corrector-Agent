import { type Confidence, type FeedbackTarget, type JobInputDraft, type Lang, type RepoRef } from '@corrector/core'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api/client.ts'
import type { AssignmentResolution, HealthResponse, IssuePreview, Job, PackInfo, TreeEntry, TreeResponse } from '../api/types.ts'
import { FeedbackTargetForm } from '../components/FeedbackTargetForm.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Button, Card, ErrorBox, Field } from '../components/ui.tsx'
import { useT, type UiKey } from '../i18n.ts'
import { navigate } from '../router.ts'
import { useUi } from '../state/ui.ts'

const STEPS: UiKey[] = ['new.step.repo', 'new.step.files', 'new.step.prior', 'new.step.subject', 'new.step.feedback', 'new.step.advanced']
const LANGS: Lang[] = ['de', 'zh', 'en']

function parseRepo(kind: 'github' | 'local', value: string, ref: string): RepoRef | null {
  if (kind === 'local') return value.trim() ? { kind: 'local', path: value.trim() } : null
  const m = /^([A-Za-z0-9_.][A-Za-z0-9_.-]*)\/([A-Za-z0-9_.][A-Za-z0-9_.-]*)$/.exec(value.trim())
  return m ? { kind: 'github', owner: m[1]!, repo: m[2]!, ...(ref.trim() ? { ref: ref.trim() } : {}) } : null
}

function useTree(repo: RepoRef | null, dir: string) {
  return useQuery({
    queryKey: ['tree', repo, dir],
    enabled: repo !== null,
    queryFn: () =>
      repo!.kind === 'github'
        ? api<TreeResponse>('GET', `/api/repos/${repo!.owner}/${repo!.repo}/tree?path=${encodeURIComponent(dir)}${repo!.ref ? `&ref=${encodeURIComponent(repo!.ref)}` : ''}`)
        : api<TreeResponse>('POST', '/api/local-tree', { path: repo!.path, dir }),
  })
}

function FileBrowser({ repo, onPick }: { repo: RepoRef; onPick: (path: string, as: 'submission' | 'assignment') => void }) {
  const t = useT()
  const [dir, setDir] = useState('')
  const tree = useTree(repo, dir)
  const up = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''
  return (
    <div className="browser" data-testid="file-browser">
      <div className="browser-path">
        <code>/{dir}</code>
      </div>
      <ErrorBox error={tree.error} />
      <ul className="browser-list">
        {dir ? (
          <li>
            <button type="button" className="linkish" onClick={() => setDir(up)}>
              ..
            </button>
          </li>
        ) : null}
        {(tree.data?.entries ?? []).map((e: TreeEntry) => (
          <li key={e.path}>
            {e.type === 'dir' ? (
              <button type="button" className="linkish" onClick={() => setDir(e.path)}>
                📁 {e.name}
              </button>
            ) : (
              <span className="browser-file">
                <span>📄 {e.name}</span>
                <span className="browser-actions">
                  <Button kind="ghost" onClick={() => onPick(e.path, 'submission')} testId={`pick-submission-${e.name}`}>
                    {t('new.files.useAsSubmission')}
                  </Button>
                  <Button kind="ghost" onClick={() => onPick(e.path, 'assignment')} testId={`pick-assignment-${e.name}`}>
                    {t('new.files.useAsAssignment')}
                  </Button>
                </span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function NewJobPage() {
  const t = useT()
  const uiLang = useUi((s) => s.lang)
  const [step, setStep] = useState(0)
  const [repoKind, setRepoKind] = useState<'github' | 'local'>('github')
  const [repoText, setRepoText] = useState('')
  const [refText, setRefText] = useState('')
  const [repo, setRepo] = useState<RepoRef | null>(null)
  const [submission, setSubmission] = useState('')
  const [assignment, setAssignment] = useState('')
  const [priorKind, setPriorKind] = useState<'none' | 'issue' | 'text'>('none')
  const [priorIssue, setPriorIssue] = useState(1)
  const [priorText, setPriorText] = useState('')
  const [pack, setPack] = useState('')
  const [course, setCourse] = useState('')
  const [reportLang, setReportLang] = useState<Lang>('de')
  const [summaryLang, setSummaryLang] = useState<Lang>(uiLang)
  const [feedback, setFeedback] = useState<FeedbackTarget>({ mode: 'gui' })
  const [mentionUsers, setMentionUsers] = useState(false)
  const [minConfidence, setMinConfidence] = useState<Confidence>('medium')
  const [includeTypos, setIncludeTypos] = useState(true)
  const [footer, setFooter] = useState(true)

  const tree = useTree(repo, '')
  const packs = useQuery({ queryKey: ['packs'], queryFn: () => api<PackInfo[]>('GET', '/api/domain-packs') })
  const courses = useQuery({ queryKey: ['courses'], queryFn: () => api<string[]>('GET', '/api/courses') })
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health') })
  const issue = useQuery({
    queryKey: ['issue', repo, priorIssue],
    enabled: priorKind === 'issue' && repo?.kind === 'github' && priorIssue > 0,
    queryFn: () => api<IssuePreview>('GET', `/api/repos/${(repo as Extract<RepoRef, { kind: 'github' }>).owner}/${(repo as Extract<RepoRef, { kind: 'github' }>).repo}/issues/${priorIssue}`),
  })
  const suggest = useMutation({
    mutationFn: () => api<AssignmentResolution>('POST', '/api/resolve-assignment', { repo, submission, course }),
  })
  const create = useMutation({
    mutationFn: (input: JobInputDraft) => api<Job>('POST', '/api/jobs', input),
    onSuccess: (job) => navigate({ name: 'run', id: job.id }),
  })

  const canNext = [repo !== null && tree.isSuccess, submission !== '' && assignment !== '', true, true, true, true][step]

  const submit = () => {
    if (!repo) return
    create.mutate({
      repo,
      submission: { path: submission },
      assignment: { path: assignment },
      ...(priorKind === 'issue' ? { priorReview: { kind: 'issue', number: priorIssue } } : {}),
      ...(priorKind === 'text' && priorText.trim() ? { priorReview: { kind: 'text', body: priorText } } : {}),
      ...(pack ? { domainPack: pack } : {}),
      ...(course ? { course } : {}),
      reportLang,
      summaryLang,
      feedback,
      options: { mentionUsers, footer, minConfidenceToPublish: minConfidence, includeTypos },
    })
  }

  return (
    <div className="page">
      <h1>{t('nav.new')}</h1>
      <ol className="steps">
        {STEPS.map((key, i) => (
          <li key={key} className={i === step ? 'active' : i < step ? 'done' : ''}>
            {t(key)}
          </li>
        ))}
      </ol>
      <Card>
        {step === 0 ? (
          <div className="stack">
            <div className="segmented">
              {(['github', 'local'] as const).map((k) => (
                <label key={k} className={`segment ${repoKind === k ? 'active' : ''}`}>
                  <input type="radio" checked={repoKind === k} onChange={() => setRepoKind(k)} data-testid={`repo-kind-${k}`} />
                  {t(k === 'github' ? 'new.repo.github' : 'new.repo.local')}
                </label>
              ))}
            </div>
            <div className="row">
              <Field label={t(repoKind === 'github' ? 'new.repo.github' : 'new.repo.local')}>
                <input value={repoText} onChange={(e) => setRepoText(e.target.value)} placeholder={repoKind === 'github' ? 'owner/repo' : '/path/to/repo'} data-testid="repo-input" />
              </Field>
              {repoKind === 'github' ? (
                <Field label={t('new.repo.ref')}>
                  <input value={refText} onChange={(e) => setRefText(e.target.value)} />
                </Field>
              ) : null}
              <Button kind="primary" onClick={() => setRepo(parseRepo(repoKind, repoText, refText))} disabled={!parseRepo(repoKind, repoText, refText)} testId="repo-load">
                {t('new.repo.load')}
              </Button>
            </div>
            {tree.isFetching ? <p className="muted">{t('common.loading')}</p> : null}
            <ErrorBox error={tree.error} />
            {tree.data ? <p className="muted">{t('new.repo.commit', { sha: tree.data.commitSha.slice(0, 10) })}</p> : null}
          </div>
        ) : null}

        {step === 1 && repo ? (
          <div className="stack">
            <p>
              {submission ? t('new.files.submission', { path: submission }) : t('new.files.pickSubmission')}
              <br />
              {assignment ? t('new.files.assignment', { path: assignment }) : t('new.files.pickAssignment')}
            </p>
            {course && submission ? (
              <div className="stack">
                <Button onClick={() => suggest.mutate()} disabled={suggest.isPending}>
                  {t('new.files.suggest')}
                </Button>
                <ErrorBox error={suggest.error} />
                {suggest.data ? (
                  <div>
                    <strong>{t('new.files.candidates')}</strong>
                    <ul>
                      {suggest.data.candidates.map((c) => (
                        <li key={c.path}>
                          <button type="button" className="linkish" onClick={() => setAssignment(c.path)}>
                            {c.path}
                          </button>{' '}
                          <span className="muted">{c.reasons.join('; ')}</span>
                        </li>
                      ))}
                    </ul>
                    {suggest.data.problems.map((p) => (
                      <p key={p} className="warn-text">
                        {p}
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            <FileBrowser repo={repo} onPick={(path, as) => (as === 'submission' ? setSubmission(path) : setAssignment(path))} />
          </div>
        ) : null}

        {step === 2 ? (
          <div className="stack">
            <div className="segmented">
              {(['none', 'issue', 'text'] as const).map((k) => (
                <label key={k} className={`segment ${priorKind === k ? 'active' : ''}`}>
                  <input type="radio" checked={priorKind === k} onChange={() => setPriorKind(k)} disabled={k === 'issue' && repo?.kind !== 'github'} />
                  {t(k === 'none' ? 'new.prior.none' : k === 'issue' ? 'new.prior.issue' : 'new.prior.text')}
                </label>
              ))}
            </div>
            {priorKind === 'issue' ? (
              <>
                <Field label={t('mode.issueNumber')}>
                  <input type="number" min={1} value={priorIssue} onChange={(e) => setPriorIssue(Number(e.target.value) || 1)} />
                </Field>
                <ErrorBox error={issue.error} />
                {issue.data ? (
                  <div className="preview">
                    <h3>
                      #{issue.data.number} {issue.data.title}
                    </h3>
                    <Markdown>{issue.data.body}</Markdown>
                  </div>
                ) : null}
              </>
            ) : null}
            {priorKind === 'text' ? <textarea rows={10} value={priorText} onChange={(e) => setPriorText(e.target.value)} /> : null}
          </div>
        ) : null}

        {step === 3 ? (
          <div className="grid2">
            <Field label={t('new.subject.pack')}>
              <select value={pack} onChange={(e) => setPack(e.target.value)} data-testid="pack-select">
                <option value="">{t('new.subject.auto')}</option>
                {(packs.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name[uiLang] ?? p.name.en ?? p.id}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('new.subject.course')}>
              <select value={course} onChange={(e) => setCourse(e.target.value)}>
                <option value="">{t('common.none')}</option>
                {(courses.data ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('new.subject.reportLang')}>
              <select value={reportLang} onChange={(e) => setReportLang(e.target.value as Lang)}>
                {LANGS.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('new.subject.summaryLang')}>
              <select value={summaryLang} onChange={(e) => setSummaryLang(e.target.value as Lang)}>
                {LANGS.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        ) : null}

        {step === 4 ? (
          <div className="stack">
            <FeedbackTargetForm value={feedback} onChange={setFeedback} github={repo?.kind === 'github'} />
            <label className="check">
              <input type="checkbox" checked={mentionUsers} onChange={(e) => setMentionUsers(e.target.checked)} />
              {t('new.feedback.mentions')}
            </label>
          </div>
        ) : null}

        {step === 5 ? (
          <div className="stack">
            <p className="muted">
              {t('new.advanced.model', { model: health.data ? `${health.data.model.provider}/${health.data.model.id}` : '…' })}
            </p>
            <Field label={t('new.advanced.minConfidence')}>
              <select value={minConfidence} onChange={(e) => setMinConfidence(e.target.value as Confidence)}>
                {(['high', 'medium', 'low'] as const).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>
            <label className="check">
              <input type="checkbox" checked={includeTypos} onChange={(e) => setIncludeTypos(e.target.checked)} />
              {t('new.advanced.typos')}
            </label>
            <label className="check">
              <input type="checkbox" checked={footer} onChange={(e) => setFooter(e.target.checked)} />
              {t('new.advanced.footer')}
            </label>
            {!footer ? <p className="warn-text">{t('new.advanced.footerOff')}</p> : null}
          </div>
        ) : null}
      </Card>
      <ErrorBox error={create.error} />
      <div className="actions">
        <Button onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}>
          {t('common.back')}
        </Button>
        {step < STEPS.length - 1 ? (
          <Button kind="primary" onClick={() => setStep(step + 1)} disabled={!canNext} testId="wizard-next">
            {t('common.next')}
          </Button>
        ) : (
          <Button kind="primary" onClick={submit} disabled={create.isPending} testId="wizard-create">
            {t('new.create')}
          </Button>
        )}
      </div>
    </div>
  )
}
