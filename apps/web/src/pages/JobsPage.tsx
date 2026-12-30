import { basename, STAGE_IDS } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, ChevronRight, Clock, ExternalLink, FileText, FolderGit2, Inbox, Plus, Search, Send, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { api } from '../api/client.ts'
import type { Job } from '../api/types.ts'
import { modeOf } from '../components/FeedbackTargetForm.tsx'
import { Button, EmptyState, ErrorBox, PageHeader, Skeleton, StatusPill } from '../components/ui.tsx'
import { useT } from '../i18n.ts'
import { ACTIVE_STATUSES, jobTitle, relativeTime, repoLabel, submissionPath } from '../lib/format.ts'
import { useDocumentTitle } from '../lib/title.ts'
import { href, jobRoute, navigate } from '../router.ts'
import { toast, useUi } from '../state/ui.ts'

type Filter = 'all' | 'active' | 'review' | 'saved' | 'published' | 'failed'

const FILTERS: Record<Filter, (job: Job) => boolean> = {
  all: () => true,
  active: (j) => ACTIVE_STATUSES.has(j.status),
  review: (j) => j.status === 'review',
  saved: (j) => j.status === 'saved',
  published: (j) => j.status === 'published',
  failed: (j) => j.status === 'failed' || j.status === 'cancelled',
}

function progress(job: Job): number {
  const done = job.stages.filter((s) => s.status === 'done' || s.status === 'skipped').length
  return Math.round((done / STAGE_IDS.length) * 100)
}

function JobRow({ job, onDelete, deleting }: { job: Job; onDelete: () => void; deleting: boolean }) {
  const t = useT()
  const lang = useUi((s) => s.lang)
  const links = job.publish.filter((r) => r.url && !r.revertedAt)
  const target = href(jobRoute(job))
  const active = ACTIVE_STATUSES.has(job.status)
  return (
    <div className="job-row" data-testid={`job-${job.id}`}>
      <div style={{ minWidth: 0 }}>
        <div className="row center" style={{ gap: '0.6rem' }}>
          <a className="job-title" href={target} title={submissionPath(job)}>
            <FileText size={17} aria-hidden />
            <span className="truncate">{jobTitle(job)}</span>
          </a>
          <StatusPill status={job.status} />
        </div>
        <div className="job-meta">
          <span>
            <FolderGit2 size={14} aria-hidden />
            {repoLabel(job, t('jobs.uploaded'))}
          </span>
          {job.input.assignment ? (
            <span title={job.input.assignment.path}>
              <BookOpen size={14} aria-hidden />
              {basename(job.input.assignment.path)}
            </span>
          ) : null}
          <span>
            <Send size={14} aria-hidden />
            {t(`mode.${modeOf(job.input.feedback)}`)}
          </span>
          <span title={new Date(job.createdAt).toLocaleString(lang)}>
            <Clock size={14} aria-hidden />
            {relativeTime(lang, job.createdAt)}
          </span>
          {links.map((r) => (
            <a key={r.url} href={r.url} target="_blank" rel="noreferrer">
              <ExternalLink size={13} aria-hidden />
              {r.prNumber ? `PR #${r.prNumber}` : r.issueNumber ? `#${r.issueNumber}` : 'link'}
            </a>
          ))}
        </div>
      </div>
      <div className="job-side">
        {active ? (
          <div className="progress" title={`${progress(job)} %`}>
            <span style={{ width: `${Math.max(4, progress(job))}%` }} />
          </div>
        ) : null}
        <Button
          kind="ghost"
          icon={Trash2}
          ariaLabel={t('common.delete')}
          disabled={job.status === 'running' || deleting}
          onClick={onDelete}
        />
        <a className="btn btn-sm" href={target}>
          {t('jobs.open')}
          <ChevronRight size={14} aria-hidden />
        </a>
      </div>
    </div>
  )
}

export function JobsPage() {
  const t = useT()
  const qc = useQueryClient()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api<Job[]>('GET', '/api/jobs'), refetchInterval: 5000 })
  useDocumentTitle([t('nav.jobs')])
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api/jobs/${id}`),
    onSuccess: () => {
      toast('ok', t('jobs.deleted'))
      return qc.invalidateQueries({ queryKey: ['jobs'] })
    },
  })
  const all = jobs.data ?? []
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return all
      .filter(FILTERS[filter])
      .filter((j) => !q || `${submissionPath(j)} ${repoLabel(j, t('jobs.uploaded'))} ${j.input.assignment?.path ?? ''}`.toLowerCase().includes(q))
  }, [all, filter, query, t])

  return (
    <div className="page">
      <PageHeader
        title={t('nav.jobs')}
        subtitle={jobs.data ? t('jobs.subtitle', { n: all.length }) : null}
        actions={
          <Button kind="primary" icon={Plus} onClick={() => navigate({ name: 'new' })} testId="new-job">
            {t('nav.new')}
          </Button>
        }
      />
      <ErrorBox error={jobs.error ?? remove.error} />
      {jobs.isLoading ? <Skeleton /> : null}
      {jobs.data && all.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Inbox}
            title={t('jobs.empty.title')}
            action={
              <Button kind="primary" icon={Plus} onClick={() => navigate({ name: 'new' })} testId="new-job-empty">
                {t('nav.new')}
              </Button>
            }
          >
            {t('jobs.empty.body')}
          </EmptyState>
        </div>
      ) : null}
      {all.length > 0 ? (
        <>
          <div className="toolbar">
            <div className="search">
              <Search size={15} aria-hidden />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('jobs.search')} aria-label={t('jobs.search')} />
            </div>
            {(Object.keys(FILTERS) as Filter[]).map((f) => (
              <button key={f} type="button" className={`chip${filter === f ? ' active' : ''}`} onClick={() => setFilter(f)} aria-pressed={filter === f}>
                {t(`jobs.filter.${f}`)}
                <span className="count">{all.filter(FILTERS[f]).length}</span>
              </button>
            ))}
          </div>
          <div className="job-list" data-testid="jobs-table">
            {shown.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                deleting={remove.isPending}
                onDelete={() => {
                  if (window.confirm(t('jobs.deleteConfirm'))) remove.mutate(job.id)
                }}
              />
            ))}
            {shown.length === 0 ? (
              <div className="card">
                <p className="muted" style={{ margin: 0 }}>
                  {t('jobs.noMatch')}
                </p>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
