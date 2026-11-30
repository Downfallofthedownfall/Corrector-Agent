import type { Lang } from '@corrector/core'
import { useQuery } from '@tanstack/react-query'
import { Check, LayoutList, Monitor, Moon, Plus, Settings, ShieldCheck, Sun, TriangleAlert } from 'lucide-react'
import { api, session } from './api/client.ts'
import type { HealthResponse, Job } from './api/types.ts'
import { Button, Segmented, Toasts } from './components/ui.tsx'
import { useT } from './i18n.ts'
import { jobTitle } from './lib/format.ts'
import { JobsPage } from './pages/JobsPage.tsx'
import { NewJobPage } from './pages/NewJobPage.tsx'
import { PublishPage } from './pages/PublishPage.tsx'
import { ReportPage } from './pages/ReportPage.tsx'
import { RunPage } from './pages/RunPage.tsx'
import { SettingsPage } from './pages/SettingsPage.tsx'
import { href, jobRoute, type Route, useRoute } from './router.ts'
import { type Theme, useUi } from './state/ui.ts'

const healthQuery = { queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health'), staleTime: 60_000 }

/** One line naming what is missing; the hints fold out. The settings page shows the full check instead. */
function HealthBanner({ route }: { route: Route }) {
  const t = useT()
  const health = useQuery(healthQuery)
  const missing = health.data?.tools.filter((x) => !x.ok && !x.optional) ?? []
  if (missing.length === 0 || route.name === 'settings') return null
  return (
    <div className="banner warn" role="alert" data-testid="health-banner">
      <TriangleAlert size={18} aria-hidden />
      <details className="banner-details">
        <summary>
          <strong>{t('health.missing')}</strong> {missing.map((m) => m.name).join(', ')} <span className="banner-more">{t('health.details')}</span>
        </summary>
        <ul>
          {missing.map((m) => (
            <li key={m.name}>
              <code>{m.name}</code>
              {m.hint ? ` — ${m.hint}` : ''}
            </li>
          ))}
        </ul>
      </details>
      <a className="btn btn-sm" href={href({ name: 'settings' })}>
        {t('nav.settings')}
      </a>
    </div>
  )
}

function PrivacyNotice() {
  const t = useT()
  const ack = useUi((s) => s.privacyAck)
  const ackPrivacy = useUi((s) => s.ackPrivacy)
  const health = useQuery(healthQuery)
  if (ack) return null
  return (
    <div className="banner info" data-testid="privacy">
      <ShieldCheck size={18} aria-hidden />
      <div>{t('privacy.notice', { model: health.data ? `${health.data.model.provider}/${health.data.model.id}` : '…' })}</div>
      <Button size="sm" onClick={ackPrivacy}>
        {t('privacy.ok')}
      </Button>
    </div>
  )
}

const DOT: Record<string, string> = {
  running: 'var(--info)',
  queued: 'var(--muted)',
  'awaiting-input': 'var(--warn)',
  review: 'var(--accent)',
  publishing: 'var(--info)',
  saved: 'var(--ok)',
  published: 'var(--ok)',
  failed: 'var(--bad)',
}

function Sidebar({ route }: { route: Route }) {
  const t = useT()
  const lang = useUi((s) => s.lang)
  const setLang = useUi((s) => s.setLang)
  const theme = useUi((s) => s.theme)
  const setTheme = useUi((s) => s.setTheme)
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api<Job[]>('GET', '/api/jobs'), refetchInterval: 5000 })
  const recent = (jobs.data ?? []).slice(0, 6)
  const reviewCount = (jobs.data ?? []).filter((j) => j.status === 'review' || j.status === 'awaiting-input').length
  const jobId = 'id' in route ? route.id : null
  return (
    <aside className="sidebar">
      <a className="brand" href={href({ name: 'jobs' })}>
        <span className="brand-mark">
          <Check size={18} strokeWidth={3} aria-hidden />
        </span>
        <span>
          {t('app.title')}
          <div className="muted small" style={{ fontWeight: 450 }}>
            {t('app.tagline')}
          </div>
        </span>
      </a>
      <a href={href({ name: 'jobs' })} className={`nav-item${route.name === 'jobs' ? ' active' : ''}`}>
        <LayoutList size={17} aria-hidden />
        {t('nav.jobs')}
        {reviewCount > 0 ? <span className="nav-badge">{reviewCount}</span> : null}
      </a>
      <a href={href({ name: 'new' })} className={`nav-item${route.name === 'new' ? ' active' : ''}`}>
        <Plus size={17} aria-hidden />
        {t('nav.new')}
      </a>
      <a href={href({ name: 'settings' })} className={`nav-item${route.name === 'settings' ? ' active' : ''}`} data-testid="nav-settings">
        <Settings size={17} aria-hidden />
        {t('nav.settings')}
      </a>
      {recent.length > 0 ? (
        <>
          <div className="sidebar-section">{t('nav.recent')}</div>
          {recent.map((job) => (
            <a key={job.id} href={href(jobRoute(job))} className={`nav-item small${jobId === job.id ? ' active' : ''}`} title={jobTitle(job)}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', flex: 'none', background: DOT[job.status] ?? 'var(--border-strong)' }} aria-hidden />
              <span className="truncate">{jobTitle(job)}</span>
            </a>
          ))}
        </>
      ) : null}
      <div className="sidebar-foot">
        <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="Language">
          <option value="de">Deutsch</option>
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
        <Segmented<Theme>
          label="Theme"
          iconOnly
          value={theme}
          onChange={setTheme}
          options={[
            { value: 'system', label: t('theme.system'), icon: Monitor },
            { value: 'light', label: t('theme.light'), icon: Sun },
            { value: 'dark', label: t('theme.dark'), icon: Moon },
          ]}
        />
      </div>
    </aside>
  )
}

export function App() {
  const t = useT()
  const route = useRoute()
  if (!session.token) {
    return (
      <div className="page">
        <h1>Corrector</h1>
        <p className="muted">{t('app.noSession')}</p>
      </div>
    )
  }
  return (
    <div className="app">
      <Sidebar route={route} />
      <div className="main">
        <PrivacyNotice />
        <HealthBanner route={route} />
        <main>
          {route.name === 'jobs' ? <JobsPage /> : null}
          {route.name === 'new' ? <NewJobPage /> : null}
          {route.name === 'settings' ? <SettingsPage /> : null}
          {route.name === 'run' ? <RunPage key={route.id} id={route.id} /> : null}
          {route.name === 'report' ? <ReportPage key={route.id} id={route.id} /> : null}
          {route.name === 'publish' ? <PublishPage key={route.id} id={route.id} /> : null}
        </main>
      </div>
      <Toasts />
    </div>
  )
}
