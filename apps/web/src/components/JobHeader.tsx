import { ChevronRight, FileText, FolderGit2, Play, Send } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Job } from '../api/types.ts'
import { useT } from '../i18n.ts'
import { jobTitle, repoLabel } from '../lib/format.ts'
import { useDocumentTitle } from '../lib/title.ts'
import { href } from '../router.ts'
import { PageHeader, StatusPill } from './ui.tsx'

/** Title, breadcrumb and Run / Report / Publish tabs shared by the job pages. */
export function JobHeader({
  id,
  job,
  current,
  status,
  subtitle,
  actions,
}: {
  id: string
  job: Job | undefined
  current: 'run' | 'report' | 'publish'
  status?: string | undefined
  subtitle?: ReactNode
  actions?: ReactNode
}) {
  const t = useT()
  const tabs = [
    { name: 'run' as const, label: t('nav.run'), icon: Play },
    { name: 'report' as const, label: t('nav.report'), icon: FileText },
    { name: 'publish' as const, label: t('publish.title'), icon: Send },
  ]
  // A job waiting for an answer shows it in the window title, also when the window is in the background.
  useDocumentTitle([
    status === 'awaiting-input' ? `● ${t('status.awaiting-input')}` : null,
    job ? jobTitle(job) : null,
    tabs.find((tab) => tab.name === current)?.label,
  ])
  return (
    <>
      <PageHeader
        eyebrow={
          <>
            <a href={href({ name: 'jobs' })}>{t('nav.jobs')}</a>
            <ChevronRight size={14} aria-hidden />
            {job ? (
              <>
                <FolderGit2 size={14} aria-hidden />
                <span>{repoLabel(job, t('jobs.uploaded'))}</span>
              </>
            ) : null}
          </>
        }
        title={job ? jobTitle(job) : id}
        subtitle={
          <>
            {status ? <StatusPill status={status} testId="job-status" /> : null}
            {subtitle}
          </>
        }
        actions={actions}
      />
      <nav className="tabs" aria-label="Job">
        {tabs.map((tab) => (
          <a key={tab.name} href={href({ name: tab.name, id })} className={`tab${current === tab.name ? ' active' : ''}`} aria-current={current === tab.name ? 'page' : undefined}>
            <tab.icon size={15} aria-hidden />
            {tab.label}
          </a>
        ))}
      </nav>
    </>
  )
}
