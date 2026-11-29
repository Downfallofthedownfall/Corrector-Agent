import type { Finding } from '@corrector/core'
import { useState } from 'react'
import { pageUrl } from '../api/client.ts'
import { useT } from '../i18n.ts'
import { Dialog } from './ui.tsx'

function markersFor(findings: Finding[], role: string, page: number) {
  return findings.flatMap((f) =>
    f.locations
      .filter((l) => (l.file === role || (role === 'submission' && l.file === 'submission')) && l.page === page)
      .map((l, i) => ({ key: `${f.id}-${i}`, finding: f, bbox: l.bbox })),
  )
}

/** Rendered page thumbnails; findings show as red/yellow dots, the enlarged view draws their bbox. */
export function PageViewer({
  jobId,
  pages,
  findings,
  focus,
  onClose,
}: {
  jobId: string
  pages: { role: string; page: number }[]
  findings: Finding[]
  focus?: { role: string; page: number }
  onClose?: () => void
}) {
  const t = useT()
  const [open, setOpenState] = useState<{ role: string; page: number } | null>(focus ?? null)
  const setOpen = (value: { role: string; page: number } | null) => {
    setOpenState(value)
    if (value === null) onClose?.()
  }
  if (pages.length === 0) return <p className="muted">{t('run.noPages')}</p>
  const shown = open ? markersFor(findings, open.role, open.page) : []
  return (
    <>
      <div className="thumbs">
        {pages.map((p) => {
          const marks = markersFor(findings, p.role, p.page)
          return (
            <button type="button" key={`${p.role}-${p.page}`} className="thumb" onClick={() => setOpen(p)} title={`${p.role} ${p.page}`}>
              <img src={pageUrl(jobId, p.role, p.page)} alt={`${p.role} ${p.page}`} loading="lazy" />
              <span className="thumb-label">
                {p.role === 'submission' ? '' : `${p.role} `}
                {t('common.page', { n: p.page })}
              </span>
              <span className="thumb-dots">
                {marks.map((m) => (
                  <span key={m.key} className={`dot dot-${m.finding.severity === 'error' ? 'red' : 'yellow'}`} />
                ))}
              </span>
            </button>
          )
        })}
      </div>
      {open ? (
        <Dialog title={`${open.role} · ${t('common.page', { n: open.page })}`} onClose={() => setOpen(null)}>
          <div className="page-large">
            <img src={pageUrl(jobId, open.role, open.page)} alt="" />
            {shown
              .filter((m) => m.bbox)
              .map((m) => (
                <div
                  key={m.key}
                  className={`bbox bbox-${m.finding.severity === 'error' ? 'red' : 'yellow'}`}
                  style={{ left: `${m.bbox![0] * 100}%`, top: `${m.bbox![1] * 100}%`, width: `${m.bbox![2] * 100}%`, height: `${m.bbox![3] * 100}%` }}
                  title={m.finding.title}
                />
              ))}
          </div>
          <ul className="plain">
            {shown.map((m) => (
              <li key={m.key}>
                <span className={`dot dot-${m.finding.severity === 'error' ? 'red' : 'yellow'}`} /> {m.finding.taskId ? `${m.finding.taskId}) ` : ''}
                {m.finding.title}
              </li>
            ))}
          </ul>
          <div className="actions">
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(null)}>
              {t('common.close')}
            </button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}
