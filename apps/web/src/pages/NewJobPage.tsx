import { type Confidence, type FeedbackTarget, type JobInputDraft, type Lang, type RepoRef } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ClipboardPaste,
  Cloud,
  File,
  FileText,
  Folder,
  FolderGit2,
  HardDrive,
  House,
  MessageSquare,
  Rocket,
  Sparkles,
  type LucideIcon,
  CircleSlash,
} from 'lucide-react'
import { useState } from 'react'
import { api } from '../api/client.ts'
import type { AssignmentResolution, HealthResponse, IssuePreview, Job, PackInfo, TreeEntry, TreeResponse } from '../api/types.ts'
import { FeedbackTargetForm, modeOf } from '../components/FeedbackTargetForm.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Button, Callout, ChoiceCard, ErrorBox, Field, PageHeader } from '../components/ui.tsx'
import { useT, type UiKey } from '../i18n.ts'
import { navigate } from '../router.ts'
import { useUi } from '../state/ui.ts'

const STEPS: UiKey[] = ['new.step.repo', 'new.step.files', 'new.step.prior', 'new.step.subject', 'new.step.feedback', 'new.step.advanced']
const LANGS: Lang[] = ['de', 'zh', 'en']
const LANG_NAME: Record<Lang, string> = { de: 'Deutsch', zh: '中文', en: 'English' }

function parseRepo(kind: 'github' | 'local', value: string, ref: string): RepoRef | null {
  if (kind === 'local') return value.trim() ? { kind: 'local', path: value.trim() } : null
  const m = /^([A-Za-z0-9_.][A-Za-z0-9_.-]*)\/([A-Za-z0-9_.][A-Za-z0-9_.-]*)$/.exec(value.trim())
  return m ? { kind: 'github', owner: m[1]!, repo: m[2]!, ...(ref.trim() ? { ref: ref.trim() } : {}) } : null
}

function repoName(repo: RepoRef): string {
  return repo.kind === 'github' ? `${repo.owner}/${repo.repo}` : repo.path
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

function FileBrowser({
  repo,
  submission,
  assignment,
  onPick,
}: {
  repo: RepoRef
  submission: string
  assignment: string
  onPick: (path: string, as: 'submission' | 'assignment') => void
}) {
  const t = useT()
  const [dir, setDir] = useState('')
  const tree = useTree(repo, dir)
  const parts = dir ? dir.split('/') : []
  return (
    <div className="browser" data-testid="file-browser">
      <nav className="crumbs" aria-label="Path">
        <button type="button" onClick={() => setDir('')} data-testid="crumb-root" aria-label={repoName(repo)}>
          <House size={14} aria-hidden />
        </button>
        {parts.map((p, i) => (
          <span key={i} className="row center" style={{ gap: '0.2rem' }}>
            <span className="muted">/</span>
            <button type="button" onClick={() => setDir(parts.slice(0, i + 1).join('/'))}>
              {p}
            </button>
          </span>
        ))}
      </nav>
      <ErrorBox error={tree.error} />
      <ul className="browser-list">
        {tree.isLoading ? <li className="browser-item muted">{t('common.loading')}</li> : null}
        {(tree.data?.entries ?? []).map((e: TreeEntry) => {
          const role = e.path === submission ? t('jobs.submission') : e.path === assignment ? t('jobs.assignment') : null
          return (
            <li key={e.path} className="browser-item">
              {e.type === 'dir' ? (
                <>
                  <Folder size={17} className="folder-icon" aria-hidden />
                  <button type="button" className="name" onClick={() => setDir(e.path)}>
                    {e.name}
                  </button>
                </>
              ) : (
                <>
                  <File size={17} className="muted" aria-hidden />
                  <span className="name">{e.name}</span>
                  {role ? (
                    <span className="tag">
                      <Check size={13} aria-hidden /> {role}
                    </span>
                  ) : null}
                  <span className="browser-actions">
                    <Button kind="ghost" size="sm" icon={FileText} onClick={() => onPick(e.path, 'submission')} testId={`pick-submission-${e.name}`}>
                      {t('new.files.useAsSubmission')}
                    </Button>
                    <Button kind="ghost" size="sm" icon={BookOpen} onClick={() => onPick(e.path, 'assignment')} testId={`pick-assignment-${e.name}`}>
                      {t('new.files.useAsAssignment')}
                    </Button>
                  </span>
                </>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function FileChip({ role, path, icon: Icon, testId }: { role: string; path: string; icon: LucideIcon; testId: string }) {
  const t = useT()
  return (
    <span className={`file-chip${path ? '' : ' missing'}`} data-testid={testId}>
      <Icon size={15} aria-hidden />
      <span className="role">{role}</span>
      <span>{path || t('new.files.notSelected')}</span>
    </span>
  )
}

export function NewJobPage() {
  const t = useT()
  const uiLang = useUi((s) => s.lang)
  const qc = useQueryClient()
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
    onSuccess: (job) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      navigate({ name: 'run', id: job.id })
    },
  })

  const complete = [repo !== null && tree.isSuccess, submission !== '' && assignment !== '', true, true, true, true]
  const canNext = complete[step]
  const reachable = (i: number) => i <= step || complete.slice(0, i).every(Boolean)
  const parsed = parseRepo(repoKind, repoText, refText)
  const packName = (id: string) => {
    const p = packs.data?.find((x) => x.id === id)
    return p ? (p.name[uiLang] ?? p.name.en ?? p.id) : id
  }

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

  const stepDescription: Partial<Record<number, string>> = { 1: t('new.files.hint'), 3: t('new.subject.hint') }

  return (
    <div className="page">
      <PageHeader title={t('nav.new')} subtitle={t('new.subtitle')} />
      <div className="wizard">
        <ol className="wizard-steps">
          {STEPS.map((key, i) => (
            <li key={key}>
              <button
                type="button"
                className={`wizard-step linkish${i === step ? ' active' : i < step ? ' done' : ''}`}
                onClick={() => reachable(i) && setStep(i)}
                disabled={!reachable(i)}
                aria-current={i === step ? 'step' : undefined}
                style={{ width: '100%', color: undefined }}
              >
                <span className="num">{i < step ? <Check size={14} aria-hidden /> : i + 1}</span>
                <span>{t(key)}</span>
              </button>
            </li>
          ))}
        </ol>

        <div>
          <section className="card">
            <div className="card-head">
              <h2>{t(STEPS[step]!)}</h2>
              <span className="muted small">
                {step + 1} / {STEPS.length}
              </span>
            </div>
            {stepDescription[step] ? <p className="card-desc">{stepDescription[step]}</p> : null}

            {step === 0 ? (
              <div className="stack">
                <div className="choices" role="radiogroup" aria-label={t('new.repo.kind')}>
                  <ChoiceCard
                    name="repo-kind"
                    checked={repoKind === 'github'}
                    onChange={() => setRepoKind('github')}
                    icon={Cloud}
                    title="GitHub"
                    description={t('new.repo.githubDesc')}
                    testId="repo-kind-github"
                  />
                  <ChoiceCard
                    name="repo-kind"
                    checked={repoKind === 'local'}
                    onChange={() => setRepoKind('local')}
                    icon={HardDrive}
                    title={t('new.repo.local')}
                    description={t('new.repo.localDesc')}
                    testId="repo-kind-local"
                  />
                </div>
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (parsed) setRepo(parsed)
                  }}
                >
                  <Field label={t(repoKind === 'github' ? 'new.repo.github' : 'new.repo.local')}>
                    <input value={repoText} onChange={(e) => setRepoText(e.target.value)} placeholder={repoKind === 'github' ? 'owner/repo' : 'D:\\courses\\physik-abgaben'} data-testid="repo-input" />
                  </Field>
                  {repoKind === 'github' ? (
                    <Field label={t('new.repo.ref')}>
                      <input value={refText} onChange={(e) => setRefText(e.target.value)} placeholder="main" />
                    </Field>
                  ) : null}
                  <Button kind="primary" type="submit" icon={FolderGit2} disabled={!parsed || tree.isFetching} testId="repo-load">
                    {t('new.repo.load')}
                  </Button>
                </form>
                {tree.isFetching ? <p className="muted">{t('common.loading')}</p> : null}
                <ErrorBox error={tree.error} />
                {tree.data && repo ? (
                  <Callout tone="ok" title={repoName(repo)}>
                    {t('new.repo.commit', { sha: tree.data.commitSha.slice(0, 10) })}
                  </Callout>
                ) : null}
              </div>
            ) : null}

            {step === 1 && repo ? (
              <div className="stack">
                <div className="selected-files">
                  <FileChip role={t('jobs.submission')} path={submission} icon={FileText} testId="selected-submission" />
                  <FileChip role={t('jobs.assignment')} path={assignment} icon={BookOpen} testId="selected-assignment" />
                </div>
                {course && submission ? (
                  <div className="stack">
                    <div>
                      <Button icon={Sparkles} onClick={() => suggest.mutate()} disabled={suggest.isPending}>
                        {t('new.files.suggest')}
                      </Button>
                    </div>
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
                <FileBrowser repo={repo} submission={submission} assignment={assignment} onPick={(path, as) => (as === 'submission' ? setSubmission(path) : setAssignment(path))} />
              </div>
            ) : null}

            {step === 2 ? (
              <div className="stack">
                <div className="choices" role="radiogroup">
                  <ChoiceCard name="prior" checked={priorKind === 'none'} onChange={() => setPriorKind('none')} icon={CircleSlash} title={t('new.prior.none')} description={t('new.prior.noneDesc')} />
                  <ChoiceCard
                    name="prior"
                    checked={priorKind === 'issue'}
                    onChange={() => setPriorKind('issue')}
                    icon={MessageSquare}
                    title={t('new.prior.issue')}
                    description={t('new.prior.issueDesc')}
                    disabled={repo?.kind !== 'github'}
                  />
                  <ChoiceCard name="prior" checked={priorKind === 'text'} onChange={() => setPriorKind('text')} icon={ClipboardPaste} title={t('new.prior.text')} description={t('new.prior.textDesc')} />
                </div>
                {priorKind === 'issue' ? (
                  <>
                    <div className="row">
                      <Field label={t('mode.issueNumber')}>
                        <input type="number" min={1} value={priorIssue} onChange={(e) => setPriorIssue(Number(e.target.value) || 1)} style={{ maxWidth: 160 }} />
                      </Field>
                    </div>
                    <ErrorBox error={issue.error} />
                    {issue.data ? (
                      <div className="prior">
                        <h3 style={{ marginTop: 0 }}>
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
                        {LANG_NAME[l]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t('new.subject.summaryLang')}>
                  <select value={summaryLang} onChange={(e) => setSummaryLang(e.target.value as Lang)}>
                    {LANGS.map((l) => (
                      <option key={l} value={l}>
                        {LANG_NAME[l]}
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
                <div className="grid2">
                  <Field label={t('new.advanced.minConfidence')}>
                    <select value={minConfidence} onChange={(e) => setMinConfidence(e.target.value as Confidence)}>
                      {(['high', 'medium', 'low'] as const).map((c) => (
                        <option key={c} value={c}>
                          {t(`conf.${c}`)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="stack" style={{ justifyContent: 'flex-end' }}>
                    <label className="check">
                      <input type="checkbox" checked={includeTypos} onChange={(e) => setIncludeTypos(e.target.checked)} />
                      {t('new.advanced.typos')}
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={footer} onChange={(e) => setFooter(e.target.checked)} />
                      {t('new.advanced.footer')}
                    </label>
                  </div>
                </div>
                {!footer ? <Callout tone="warn">{t('new.advanced.footerOff')}</Callout> : null}
                <p className="muted small" style={{ margin: 0 }}>
                  {t('new.advanced.model', { model: health.data ? `${health.data.model.provider}/${health.data.model.id}` : '…' })}
                </p>
                <h3>{t('new.review.title')}</h3>
                <dl className="review-list">
                  <dt>{t('new.step.repo')}</dt>
                  <dd>{repo ? repoName(repo) : '—'}</dd>
                  <dt>{t('jobs.submission')}</dt>
                  <dd>{submission}</dd>
                  <dt>{t('jobs.assignment')}</dt>
                  <dd>{assignment}</dd>
                  <dt>{t('new.review.prior')}</dt>
                  <dd>{priorKind === 'issue' ? `#${priorIssue}` : priorKind === 'text' ? t('new.prior.text') : t('new.prior.none')}</dd>
                  <dt>{t('new.subject.pack')}</dt>
                  <dd>{pack ? packName(pack) : t('new.subject.auto')}</dd>
                  <dt>{t('new.review.languages')}</dt>
                  <dd>
                    {LANG_NAME[reportLang]} · {LANG_NAME[summaryLang]}
                  </dd>
                  <dt>{t('new.review.feedback')}</dt>
                  <dd>{t(`mode.${modeOf(feedback)}`)}</dd>
                </dl>
              </div>
            ) : null}
          </section>
          <ErrorBox error={create.error} />
          <div className="wizard-foot">
            <Button icon={ArrowLeft} onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}>
              {t('common.back')}
            </Button>
            {step < STEPS.length - 1 ? (
              <Button kind="primary" onClick={() => setStep(step + 1)} disabled={!canNext} testId="wizard-next">
                {t('common.next')}
                <ArrowRight size={16} aria-hidden />
              </Button>
            ) : (
              <Button kind="primary" icon={Rocket} onClick={submit} disabled={create.isPending} testId="wizard-create">
                {t('new.create')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
