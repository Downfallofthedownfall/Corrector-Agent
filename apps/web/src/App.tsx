import type { Lang } from '@corrector/core'
import { useQuery } from '@tanstack/react-query'
import { api, session } from './api/client.ts'
import type { HealthResponse } from './api/types.ts'
import { Button } from './components/ui.tsx'
import { useT } from './i18n.ts'
import { JobsPage } from './pages/JobsPage.tsx'
import { NewJobPage } from './pages/NewJobPage.tsx'
import { PublishPage } from './pages/PublishPage.tsx'
import { ReportPage } from './pages/ReportPage.tsx'
import { RunPage } from './pages/RunPage.tsx'
import { SettingsPage } from './pages/SettingsPage.tsx'
import { href, useRoute } from './router.ts'
import { useUi } from './state/ui.ts'

function HealthBanner() {
  const t = useT()
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health'), staleTime: 60_000 })
  const missing = health.data?.tools.filter((x) => !x.ok && !x.optional) ?? []
  if (missing.length === 0) return null
  return (
    <div className="warn-box banner">
      <strong>{t('health.missing')}:</strong>
      <ul>
        {missing.map((m) => (
          <li key={m.name}>
            <code>{m.name}</code>
            {m.hint ? ` — ${m.hint}` : ''}
          </li>
        ))}
      </ul>
    </div>
  )
}

function PrivacyNotice() {
  const t = useT()
  const ack = useUi((s) => s.privacyAck)
  const ackPrivacy = useUi((s) => s.ackPrivacy)
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health'), staleTime: 60_000 })
  if (ack) return null
  return (
    <div className="info-box banner" data-testid="privacy">
      {t('privacy.notice', { model: health.data ? `${health.data.model.provider}/${health.data.model.id}` : '…' })}{' '}
      <Button kind="ghost" onClick={ackPrivacy}>
        {t('privacy.ok')}
      </Button>
    </div>
  )
}

export function App() {
  const t = useT()
  const route = useRoute()
  const lang = useUi((s) => s.lang)
  const setLang = useUi((s) => s.setLang)
  if (!session.token) {
    return (
      <div className="page">
        <h1>Corrector</h1>
        <p>Open the URL printed by <code>corrector serve</code>.</p>
      </div>
    )
  }
  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href={href({ name: 'jobs' })}>
          {t('app.title')}
        </a>
        <nav>
          <a href={href({ name: 'jobs' })} className={route.name === 'jobs' ? 'active' : ''}>
            {t('nav.jobs')}
          </a>
          <a href={href({ name: 'new' })} className={route.name === 'new' ? 'active' : ''}>
            {t('nav.new')}
          </a>
          {'id' in route ? (
            <>
              <a href={href({ name: 'run', id: route.id })} className={route.name === 'run' ? 'active' : ''}>
                {t('nav.run')}
              </a>
              <a href={href({ name: 'report', id: route.id })} className={route.name === 'report' ? 'active' : ''}>
                {t('nav.report')}
              </a>
              <a href={href({ name: 'publish', id: route.id })} className={route.name === 'publish' ? 'active' : ''}>
                {t('publish.title')}
              </a>
            </>
          ) : null}
        </nav>
        <a href={href({ name: 'settings' })} className={`nav-settings ${route.name === 'settings' ? 'active' : ''}`} data-testid="nav-settings">
          {t('nav.settings')}
        </a>
        <select className="lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="Language">
          <option value="de">Deutsch</option>
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </header>
      <PrivacyNotice />
      <HealthBanner />
      <main>
        {route.name === 'jobs' ? <JobsPage /> : null}
        {route.name === 'new' ? <NewJobPage /> : null}
        {route.name === 'settings' ? <SettingsPage /> : null}
        {route.name === 'run' ? <RunPage key={route.id} id={route.id} /> : null}
        {route.name === 'report' ? <ReportPage key={route.id} id={route.id} /> : null}
        {route.name === 'publish' ? <PublishPage key={route.id} id={route.id} /> : null}
      </main>
    </div>
  )
}
