import { basename } from '@corrector/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client.ts'
import type { Job } from '../api/types.ts'
import { Badge, Button, Card, ErrorBox } from '../components/ui.tsx'
import { useT } from '../i18n.ts'
import { href, navigate } from '../router.ts'

function repoLabel(job: Job): string {
  return job.input.repo.kind === 'github' ? `${job.input.repo.owner}/${job.input.repo.repo}` : basename(job.input.repo.path)
}

export function JobsPage() {
  const t = useT()
  const qc = useQueryClient()
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api<Job[]>('GET', '/api/jobs'), refetchInterval: 5000 })
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api/jobs/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
  })

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('nav.jobs')}</h1>
        <Button kind="primary" onClick={() => navigate({ name: 'new' })} testId="new-job">
          {t('nav.new')}
        </Button>
      </div>
      <ErrorBox error={jobs.error ?? remove.error} />
      {jobs.isLoading ? <p className="muted">{t('common.loading')}</p> : null}
      {jobs.data && jobs.data.length === 0 ? (
        <Card>
          <p className="muted">{t('jobs.empty')}</p>
        </Card>
      ) : null}
      {jobs.data && jobs.data.length > 0 ? (
        <div className="table-wrap">
          <table className="table" data-testid="jobs-table">
            <thead>
              <tr>
                <th>{t('jobs.status')}</th>
                <th>{t('jobs.repo')}</th>
                <th>{t('jobs.submission')}</th>
                <th>{t('jobs.assignment')}</th>
                <th>{t('jobs.mode')}</th>
                <th>{t('jobs.published')}</th>
                <th>{t('jobs.created')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {jobs.data.map((job) => {
                const links = job.publish.filter((r) => r.url && !r.revertedAt)
                return (
                  <tr key={job.id}>
                    <td>
                      <Badge>{job.status}</Badge>
                    </td>
                    <td>{repoLabel(job)}</td>
                    <td>
                      <a href={href({ name: 'run', id: job.id })}>{'path' in job.input.submission ? basename(job.input.submission.path) : job.input.submission.dir}</a>
                    </td>
                    <td>{job.input.assignment ? basename(job.input.assignment.path) : '—'}</td>
                    <td>{job.input.feedback.mode}</td>
                    <td>
                      {links.length === 0
                        ? '—'
                        : links.map((r) => (
                            <a key={r.url} href={r.url} target="_blank" rel="noreferrer" className="link-chip">
                              {r.prNumber ? `PR #${r.prNumber}` : r.issueNumber ? `#${r.issueNumber}` : 'link'}
                            </a>
                          ))}
                    </td>
                    <td className="muted nowrap">{new Date(job.createdAt).toLocaleString()}</td>
                    <td>
                      <Button
                        kind="ghost"
                        disabled={job.status === 'running' || remove.isPending}
                        onClick={() => {
                          if (window.confirm(t('jobs.deleteConfirm'))) remove.mutate(job.id)
                        }}
                      >
                        {t('common.delete')}
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}
