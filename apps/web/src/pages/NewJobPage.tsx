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
  Upload,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, apiForm } from '../api/client.ts'
import type { AssignmentResolution, HealthResponse, IssuePreview, Job, PackInfo, TreeEntry, TreeResponse } from '../api/types.ts'
import { describeTarget, FeedbackTargetForm } from '../components/FeedbackTargetForm.tsx'
import { Markdown } from '../components/Markdown.tsx'
import { Button, Callout, ChoiceCard, ErrorBox, Field, NumberInput, PageHeader } from '../components/ui.tsx'
import { useT, type UiKey } from '../i18n.ts'
import { assignFile, sameRepo, targetProblem, uploadPaths } from '../lib/forms.ts'
import { useDocumentTitle } from '../lib/title.ts'
import { href, navigate, useLeaveGuard } from '../router.ts'
import { useUi } from '../state/ui.ts'

const STEPS: UiKey[] = ['new.step.repo', 'new.step.files', 'new.step.prior', 'new.step.subject', 'new.step.feedback', 'new.step.advanced']
const LANGS: Lang[] = ['de', 'zh', 'en']
const LANG_NAME: Record<Lang, string> = { de: 'Deutsch', zh: '中文', en: 'English' }

function parseRepo(kind: 'github' | 'local', value: string, ref: string): RepoRef | null {
  if (kind === 'local') return value.trim() ? { kind: 'local', path: value.trim() } : null
  const m = /^([A-Za-z0-9_.][A-Za-z0-9_.-]*)\/([A-Za-z0-9_.][A-Za-z0-9_.-]*)$/.exec(value.trim())
  return m ? { kind: 'github', owner: m[1]!, repo: m[2]!, ...(ref.trim() ? { ref: ref.trim() } : {}) } : null
}

function repoName(repo: RepoRef, uploadedLabel = 'Uploaded files'): string {
  if (repo.kind === 'github') return `${repo.owner}/${repo.repo}`
  if (repo.kind === 'upload') return uploadedLabel
  return repo.path
}

interface UploadItem {
  file: File
  path: string
}

function uploadItems(files: File[]): UploadItem[] {
  const paths = uploadPaths(files)
  return files.map((file, i) => ({ file, path: paths[i] ?? file.name }))
}

function useTree(repo: RepoRef | null, dir: string) {
  return useQuery({
    queryKey: ['tree', repo, dir],
    enabled: repo !== null && repo.kind !== 'upload',
    queryFn: () => {
      const current = repo!
      if (current.kind === 'github') {
        return api<TreeResponse>(
          'GET',
          `/api/repos/${current.owner}/${current.repo}/tree?path=${encodeURIComponent(dir)}${current.ref ? `&ref=${encodeURIComponent(current.ref)}` : ''}`,
        )
      }
      if (current.kind === 'upload') throw new Error('uploaded files have no repository tree')
      return api<TreeResponse>('POST', '/api/local-tree', { path: current.path, dir })
    },
  })
}

/** `value`, once it has stopped changing for `ms` (so typing "12" does not fetch issue 1 first). */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

function FileBrowser({
  repo,
  dir,
  onDir,
  submission,
  assignment,
  onPick,
}: {
  repo: RepoRef
  dir: string
  onDir: (dir: string) => void
  submission: string
  assignment: string
  onPick: (path: string, as: 'submission' | 'assignment') => void
}) {
  const t = useT()
  const setDir = onDir
  const tree = useTree(repo, dir)
  const parts = dir ? dir.split('/') : []
  return (
    <div className="browser" data-testid="file-browser">
      <nav className="crumbs" aria-label="Path">
        <button type="button" onClick={() => setDir('')} data-testid="crumb-root" aria-label={repoName(repo, t('jobs.uploaded'))}>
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

function UploadPanel({
  submission,
  assignment,
  onSubmission,
  onAssignment,
}: {
  submission: UploadItem[]
  assignment: UploadItem | null
  onSubmission: (items: UploadItem[]) => void
  onAssignment: (item: UploadItem | null) => void
}) {
  const t = useT()
  const pick = (files: FileList | null) => onSubmission(uploadItems(Array.from(files ?? [])))
  const pickAssignment = (files: FileList | null) => {
    const file = files?.[0]
    onAssignment(file ? uploadItems([file])[0]! : null)
  }
  return (
    <div className="stack" data-testid="upload-panel">
      <div className="selected-files">
        <FileChip
          role={t('jobs.submission')}
          path={submission.length ? t('new.upload.nFiles', { n: submission.length }) : ''}
          icon={FileText}
          testId="upload-selected-submission"
        />
        <FileChip role={t('jobs.assignment')} path={assignment?.path ?? ''} icon={BookOpen} testId="upload-selected-assignment" />
      </div>
      {submission.length > 0 ? (
        <ul className="mono small" aria-label={t('new.upload.submission')} style={{ margin: 0 }}>
          {submission.map((item) => (
            <li key={item.path}>{item.path}</li>
          ))}
        </ul>
      ) : null}
      <Field label={t('new.upload.submission')} hint={t('new.upload.submissionHint')}>
        <input
          type="file"
          multiple
          data-testid="upload-submission"
          onChange={(e) => {
            pick(e.currentTarget.files)
            e.currentTarget.value = ''
          }}
        />
      </Field>
      <Field label={t('new.upload.submissionDir')} hint={t('new.upload.submissionDirHint')}>
        <input
          type="file"
          multiple
          data-testid="upload-submission-dir"
          ref={(el) => {
            if (el) el.setAttribute('webkitdirectory', '')
          }}
          onChange={(e) => {
            pick(e.currentTarget.files)
            e.currentTarget.value = ''
          }}
        />
      </Field>
      <Field label={t('new.upload.assignment')} hint={t('new.upload.assignmentHint')}>
        <input
          type="file"
          data-testid="upload-assignment"
          onChange={(e) => {
            pickAssignment(e.currentTarget.files)
            e.currentTarget.value = ''
          }}
        />
      </Field>
      <Callout tone="info">{t('new.upload.localOnly')}</Callout>
      {submission.length > 0 || assignment ? (
        <div>
          <Button
            kind="ghost"
            size="sm"
            icon={X}
            testId="upload-clear"
            onClick={() => {
              onSubmission([])
              onAssignment(null)
            }}
          >
            {t('new.upload.clear')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function NewJobPage() {
  const t = useT()
  const uiLang = useUi((s) => s.lang)
  const qc = useQueryClient()
  const [step, setStep] = useState(0)
  const [repoKind, setRepoKind] = useState<'github' | 'local' | 'upload'>('github')
  const [repoText, setRepoText] = useState('')
  const [refText, setRefText] = useState('')
  const [repo, setRepo] = useState<RepoRef | null>(null)
  const [submission, setSubmission] = useState('')
  const [assignment, setAssignment] = useState('')
  const [uploadSubmission, setUploadSubmission] = useState<UploadItem[]>([])
  const [uploadAssignment, setUploadAssignment] = useState<UploadItem | null>(null)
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
  const [dir, setDir] = useState('')

  const tree = useTree(repo, '')
  const packs = useQuery({ queryKey: ['packs'], queryFn: () => api<PackInfo[]>('GET', '/api/domain-packs') })
  const courses = useQuery({ queryKey: ['courses'], queryFn: () => api<string[]>('GET', '/api/courses') })
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health') })
  const issueNumber = useDebounced(priorIssue, 400)
  const issue = useQuery({
    queryKey: ['issue', repo, issueNumber],
    enabled: priorKind === 'issue' && repo?.kind === 'github' && issueNumber > 0,
    queryFn: () => api<IssuePreview>('GET', `/api/repos/${(repo as Extract<RepoRef, { kind: 'github' }>).owner}/${(repo as Extract<RepoRef, { kind: 'github' }>).repo}/issues/${issueNumber}`),
  })
  const suggest = useMutation({
    mutationFn: () => api<AssignmentResolution>('POST', '/api/resolve-assignment', { repo, submission, course }),
    // A single candidate is taken right away (it stays visible and can be changed); several need a choice.
    onSuccess: (data) => {
      if (data.candidates.length === 1 && !assignment) pick(data.candidates[0]!.path, 'assignment')
    },
  })
  const create = useMutation({
    mutationFn: (payload: FormData | JobInputDraft) =>
      payload instanceof FormData ? apiForm<Job>('/api/jobs/upload', payload) : api<Job>('POST', '/api/jobs', payload),
    onSuccess: (job) => {
      // The upload files are no longer needed once the backend has snapshotted them.
      setUploadSubmission([])
      setUploadAssignment(null)
      void qc.invalidateQueries({ queryKey: ['jobs'] })
      navigate({ name: 'run', id: job.id }, { force: true })
    },
  })

  const pick = (path: string, role: 'submission' | 'assignment') => {
    const next = assignFile({ submission, assignment }, path, role)
    setSubmission(next.submission)
    setAssignment(next.assignment)
  }
  const parsed = repoKind === 'upload' ? null : parseRepo(repoKind, repoText, refText)
  const repoChanged = repo !== null && parsed !== null && !sameRepo(parsed, repo)
  const loadRepo = () => {
    if (!parsed) return
    if (!sameRepo(parsed, repo)) {
      // Files picked in another repository do not exist here.
      setSubmission('')
      setAssignment('')
      setUploadSubmission([])
      setUploadAssignment(null)
      setDir('')
      suggest.reset()
      if (parsed.kind !== 'github') {
        setPriorKind('none')
        setFeedback({ mode: 'gui' })
      }
    }
    setRepo(parsed)
  }
  const changeSource = (kind: 'github' | 'local' | 'upload') => {
    if (kind === repoKind) return
    setRepoKind(kind)
    setSubmission('')
    setAssignment('')
    setUploadSubmission([])
    setUploadAssignment(null)
    setDir('')
    suggest.reset()
    setRepo(kind === 'upload' ? { kind: 'upload' } : null)
    if (kind !== 'github') {
      setPriorKind('none')
      setFeedback({ mode: 'gui' })
    }
  }
  const uploadReady = uploadSubmission.length > 0 && uploadAssignment !== null
  const complete = [
    repo !== null && (repo.kind === 'upload' || (tree.isSuccess && !repoChanged)),
    repo?.kind === 'upload' ? uploadReady : submission !== '' && assignment !== '',
    true,
    true,
    targetProblem(feedback) === null,
    true,
  ]
  const canNext = complete[step]
  const reachable = (i: number) => i <= step || complete.slice(0, i).every(Boolean)
  useLeaveGuard(submission || assignment || uploadSubmission.length > 0 || uploadAssignment ? t('new.leaveConfirm') : null)
  useDocumentTitle([t('nav.new')])
  const packName = (id: string) => {
    const p = packs.data?.find((x) => x.id === id)
    return p ? (p.name[uiLang] ?? p.name.en ?? p.id) : id
  }

  const submit = () => {
    if (!repo) return
    const common: Omit<JobInputDraft, 'repo' | 'submission' | 'assignment'> = {
      ...(priorKind === 'issue' ? { priorReview: { kind: 'issue', number: priorIssue } } : {}),
      ...(priorKind === 'text' && priorText.trim() ? { priorReview: { kind: 'text', body: priorText } } : {}),
      ...(pack ? { domainPack: pack } : {}),
      ...(course ? { course } : {}),
      reportLang,
      summaryLang,
      feedback,
      options: { mentionUsers, footer, minConfidenceToPublish: minConfidence, includeTypos },
    }
    if (repo.kind === 'upload') {
      if (!uploadAssignment || uploadSubmission.length === 0) return
      const input: JobInputDraft = {
        repo,
        submission: { dir: 'submission' },
        assignment: { path: `assignment/${uploadAssignment.file.name}` },
        ...common,
      }
      const form = new FormData()
      form.append('input', JSON.stringify(input))
      form.append('submissionPaths', JSON.stringify(uploadSubmission.map((item) => item.path)))
      form.append('assignment', uploadAssignment.file, uploadAssignment.file.name)
      for (const item of uploadSubmission) form.append('submission', item.file, item.file.name)
      create.mutate(form)
      return
    }
    create.mutate({
      repo,
      submission: { path: submission },
      assignment: { path: assignment },
      ...common,
    })
  }

  const stepDescription: Partial<Record<number, string>> = {
    1: repo?.kind === 'upload' ? t('new.upload.hint') : t('new.files.hint'),
    3: t('new.subject.hint'),
  }
  const submissionDisplay = repo?.kind === 'upload' ? uploadSubmission.map((item) => item.path).join(', ') : submission
  const assignmentDisplay = repo?.kind === 'upload' ? (uploadAssignment?.path ?? '') : assignment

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
                    onChange={() => changeSource('github')}
                    icon={Cloud}
                    title="GitHub"
                    description={t('new.repo.githubDesc')}
                    testId="repo-kind-github"
                  />
                  <ChoiceCard
                    name="repo-kind"
                    checked={repoKind === 'local'}
                    onChange={() => changeSource('local')}
                    icon={HardDrive}
                    title={t('new.repo.local')}
                    description={t('new.repo.localDesc')}
                    testId="repo-kind-local"
                  />
                  <ChoiceCard
                    name="repo-kind"
                    checked={repoKind === 'upload'}
                    onChange={() => changeSource('upload')}
                    icon={Upload}
                    title={t('new.repo.upload')}
                    description={t('new.repo.uploadDesc')}
                    testId="repo-kind-upload"
                  />
                </div>
                {repoKind !== 'upload' ? (
                  <>
                    <form
                      className="row"
                      onSubmit={(e) => {
                        e.preventDefault()
                        loadRepo()
                      }}
                    >
                      <Field label={t(repoKind === 'github' ? 'new.repo.github' : 'new.repo.local')}>
                        <input
                          value={repoText}
                          onChange={(e) => setRepoText(e.target.value)}
                          placeholder={repoKind === 'github' ? 'owner/repo' : 'D:\\courses\\physik-abgaben'}
                          data-testid="repo-input"
                        />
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
                      <Callout tone={repoChanged ? 'warn' : 'ok'} title={repoName(repo)}>
                        {t('new.repo.commit', { sha: tree.data.commitSha.slice(0, 10) })}
                        {repoChanged ? <div>{t('new.repo.refetch')}</div> : null}
                      </Callout>
                    ) : null}
                  </>
                ) : (
                  <p className="muted" style={{ margin: 0 }}>
                    {t('new.upload.hint')}
                  </p>
                )}
              </div>
            ) : null}

            {step === 1 && repo ? (
              <div className="stack">
                {repo.kind === 'upload' ? (
                  <>
                    <UploadPanel
                      submission={uploadSubmission}
                      assignment={uploadAssignment}
                      onSubmission={setUploadSubmission}
                      onAssignment={setUploadAssignment}
                    />
                    {(courses.data ?? []).length > 0 ? (
                      <Field label={t('new.subject.course')}>
                        <select
                          value={course}
                          onChange={(e) => setCourse(e.target.value)}
                          data-testid="course-select"
                        >
                          <option value="">{t('common.none')}</option>
                          {(courses.data ?? []).map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div className="selected-files">
                      <FileChip role={t('jobs.submission')} path={submission} icon={FileText} testId="selected-submission" />
                      <FileChip role={t('jobs.assignment')} path={assignment} icon={BookOpen} testId="selected-assignment" />
                    </div>
                    {(courses.data ?? []).length > 0 ? (
                      <div className="stack">
                        <div className="row" style={{ alignItems: 'flex-end' }}>
                          <Field label={t('new.subject.course')} hint={t('new.files.courseHint')}>
                            <select
                              value={course}
                              onChange={(e) => {
                                setCourse(e.target.value)
                                suggest.reset()
                              }}
                              data-testid="course-select"
                            >
                              <option value="">{t('common.none')}</option>
                              {(courses.data ?? []).map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Button icon={Sparkles} onClick={() => suggest.mutate()} disabled={!course || !submission || suggest.isPending} testId="suggest-assignment">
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
                                  <button type="button" className="linkish" onClick={() => pick(c.path, 'assignment')} aria-pressed={assignment === c.path}>
                                    {assignment === c.path ? <Check size={13} aria-hidden /> : null} {c.path}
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
                    <FileBrowser repo={repo} dir={dir} onDir={setDir} submission={submission} assignment={assignment} onPick={pick} />
                  </>
                )}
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
                        <NumberInput value={priorIssue} onChange={setPriorIssue} style={{ maxWidth: 160 }} testId="prior-issue" />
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
                <FeedbackTargetForm value={feedback} onChange={setFeedback} github={repo?.kind === 'github'} defaults={priorKind === 'issue' ? { issue: priorIssue } : {}} />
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
                  {t('new.advanced.model', { model: health.data ? `${health.data.model.provider}/${health.data.model.id}` : '…' })}{' '}
                  · <a href={href({ name: 'settings' })}>{t('new.advanced.changeModel')}</a>
                </p>
                <h3>{t('new.review.title')}</h3>
                <dl className="review-list">
                  <dt>{t('new.step.repo')}</dt>
                  <dd>{repo ? repoName(repo, t('jobs.uploaded')) : '—'}</dd>
                  <dt>{t('jobs.submission')}</dt>
                  <dd>{submissionDisplay}</dd>
                  <dt>{t('jobs.assignment')}</dt>
                  <dd>{assignmentDisplay}</dd>
                  <dt>{t('new.review.prior')}</dt>
                  <dd>{priorKind === 'issue' ? `#${priorIssue}` : priorKind === 'text' ? t('new.prior.text') : t('new.prior.none')}</dd>
                  <dt>{t('new.subject.pack')}</dt>
                  <dd>{pack ? packName(pack) : t('new.subject.auto')}</dd>
                  <dt>{t('new.review.languages')}</dt>
                  <dd>
                    {LANG_NAME[reportLang]} · {LANG_NAME[summaryLang]}
                  </dd>
                  <dt>{t('new.review.feedback')}</dt>
                  <dd data-testid="review-feedback">{describeTarget(feedback, t)}</dd>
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
