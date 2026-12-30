import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Cpu, CircleCheck, CircleX, HardDrive, KeyRound, ShieldCheck, Trash2, TriangleAlert, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client.ts'
import type { HealthResponse } from '../api/types.ts'
import { Button, Callout, Card, ErrorBox, Field, PageHeader, Pill, Skeleton } from '../components/ui.tsx'
import { useT } from '../i18n.ts'
import { formatBytes } from '../lib/format.ts'
import { useDocumentTitle } from '../lib/title.ts'
import { toast, useUi } from '../state/ui.ts'

interface KeyStatus {
  set: boolean
  source: 'gui' | 'env' | null
  last4: string | null
}

interface Verification {
  ok: boolean
  status: number | null
  models?: string[]
  message?: string
}

interface CacheUsage {
  bytes: number
  files: number
  activeJobs: number
  parts: { uploads: number; repositories: number; derived: number }
}

interface CacheCleared {
  freedBytes: number
  freedFiles: number
  jobs: number
}

/** Subset of ~/.corrector/config.yaml edited here; everything else is kept as it is. */
interface ConfigView {
  model: { provider: string; id: string; vision: boolean; reasoningEffort?: string; maxTokens?: number }
  ocr: { adapter: 'none' | 'command' | 'deepseek'; command: string[]; deepseek: { purpose: 'text_recognition' | 'rich_layout_recognition' } & Record<string, unknown> }
  [key: string]: unknown
}

const MODELS = ['deepseek-flash', 'deepseek-v4-pro']

function ApiKeyCard() {
  const t = useT()
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['secrets'], queryFn: () => api<{ deepseek: KeyStatus }>('GET', '/api/secrets') })
  const [key, setKey] = useState('')
  const [verification, setVerification] = useState<Verification | null>(null)
  const save = useMutation({
    mutationFn: () => api<{ deepseek: KeyStatus; verification: Verification | null }>('PUT', '/api/secrets/deepseek', { apiKey: key, verify: true }),
    onSuccess: (data) => {
      setKey('')
      setVerification(data.verification)
      qc.setQueryData(['secrets'], { deepseek: data.deepseek })
      toast('ok', t('settings.key.savedToast'))
      void qc.invalidateQueries({ queryKey: ['health'] })
    },
    onError: (e) => {
      if (e instanceof ApiError) setVerification((e.detail as { verification?: Verification } | null)?.verification ?? null)
    },
  })
  const remove = useMutation({
    mutationFn: () => api<{ deepseek: KeyStatus }>('DELETE', '/api/secrets/deepseek'),
    onSuccess: (data) => {
      setVerification(null)
      qc.setQueryData(['secrets'], data)
      void qc.invalidateQueries({ queryKey: ['health'] })
    },
  })
  const s = status.data?.deepseek
  return (
    <Card testId="api-key-card" title={t('settings.key.title')} icon={KeyRound} description={t('settings.key.help')}>
      <div className="key-status" data-testid="key-status">
        {s?.set ? <ShieldCheck size={18} className="ok-text" aria-hidden /> : <TriangleAlert size={18} className="warn-text" aria-hidden />}
        {s?.set ? (
          <>
            <Pill tone="ok">{t('settings.key.set', { last4: s.last4 ?? '' })}</Pill>
            <span className="muted small">{s.source === 'gui' ? t('settings.key.fromGui') : t('settings.key.fromEnv')}</span>
          </>
        ) : (
          <Pill tone="warn">{t('settings.key.unset')}</Pill>
        )}
        <span className="spacer" />
        {s?.source === 'gui' ? (
          <Button kind="ghost" size="sm" icon={Trash2} onClick={() => remove.mutate()} disabled={remove.isPending}>
            {t('settings.key.remove')}
          </Button>
        ) : null}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          if (key.trim()) save.mutate()
        }}
      >
        <Field label={t('settings.key.label')}>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="sk-…"
            data-testid="api-key-input"
          />
        </Field>
        <Button kind="primary" type="submit" disabled={!key.trim() || save.isPending} testId="api-key-save">
          {save.isPending ? t('settings.key.verifying') : t('settings.key.save')}
        </Button>
      </form>
      {verification ? (
        <div style={{ marginTop: '0.9rem' }}>
          {verification.ok ? (
            <Callout tone="ok">{t('settings.key.verified', { models: (verification.models ?? []).join(', ') || '—' })}</Callout>
          ) : (
            <Callout tone="warn">{verification.message}</Callout>
          )}
        </div>
      ) : null}
      <ErrorBox error={save.error ?? remove.error ?? status.error} />
    </Card>
  )
}

function ModelCard() {
  const t = useT()
  const qc = useQueryClient()
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<ConfigView>('GET', '/api/config') })
  const [draft, setDraft] = useState<ConfigView | null>(null)
  useEffect(() => {
    if (config.data) setDraft(config.data)
  }, [config.data])
  const save = useMutation({
    mutationFn: (c: ConfigView) => api<ConfigView>('PUT', '/api/config', c),
    onSuccess: (data) => {
      qc.setQueryData(['config'], data)
      toast('ok', t('settings.saved'))
      void qc.invalidateQueries({ queryKey: ['health'] })
    },
  })
  if (!draft) {
    return (
      <Card title={t('settings.model.title')} icon={Cpu}>
        <Skeleton count={1} />
      </Card>
    )
  }
  const setModel = (patch: Partial<ConfigView['model']>) => setDraft({ ...draft, model: { ...draft.model, ...patch } })
  const setOcr = (patch: Partial<ConfigView['ocr']>) => setDraft({ ...draft, ocr: { ...draft.ocr, ...patch } })
  const changed = JSON.stringify(draft) !== JSON.stringify(config.data)
  return (
    <Card title={t('settings.model.title')} icon={Cpu} description={t('settings.model.help')}>
      <div className="stack">
        <div className="grid2">
          <Field label={t('settings.model.id')}>
            <input list="model-ids" value={draft.model.id} onChange={(e) => setModel({ id: e.target.value })} />
            <datalist id="model-ids">
              {MODELS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>
          <Field label={t('settings.ocr.adapter')}>
            <select value={draft.ocr.adapter} onChange={(e) => setOcr({ adapter: e.target.value as ConfigView['ocr']['adapter'] })}>
              <option value="none">{t('common.none')}</option>
              <option value="deepseek">DeepSeek OCR API</option>
              <option value="command">{t('settings.ocr.command')}</option>
            </select>
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={draft.model.vision} onChange={(e) => setModel({ vision: e.target.checked })} />
          {t('settings.model.vision')}
        </label>
        <ErrorBox error={save.error} />
        <div className="actions">
          <Button kind="primary" onClick={() => save.mutate(draft)} disabled={save.isPending || !changed}>
            {t('common.save')}
          </Button>
        </div>
      </div>
    </Card>
  )
}

function HealthCard() {
  const t = useT()
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health') })
  const tools = health.data?.tools ?? []
  const allOk = tools.length > 0 && tools.every((x) => x.ok || x.optional)
  return (
    <Card
      title={t('settings.health')}
      icon={Wrench}
      actions={allOk ? <Pill tone="ok">{t('settings.health.ok')}</Pill> : null}
    >
      {health.isLoading ? <Skeleton count={2} /> : null}
      <ErrorBox error={health.error} />
      <ul className="tool-list">
        {tools.map((tool) => (
          <li key={tool.name}>
            {tool.ok ? (
              <CircleCheck size={17} className="ok-text" aria-hidden />
            ) : tool.optional ? (
              <TriangleAlert size={17} className="warn-text" aria-hidden />
            ) : (
              <CircleX size={17} className="bad-text" aria-hidden />
            )}
            <code>{tool.name}</code>
            <div style={{ minWidth: 0 }}>
              <span className="muted small">{tool.version ?? t('settings.health.missingVersion')}</span>
              {tool.optional && !tool.ok ? (
                <>
                  {' '}
                  <Pill plain>{t('settings.health.optional')}</Pill>
                </>
              ) : null}
              {tool.hint ? <div className={`small ${tool.ok ? 'muted' : 'warn-text'}`}>{tool.hint}</div> : null}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function CacheCard() {
  const t = useT()
  const lang = useUi((s) => s.lang)
  const qc = useQueryClient()
  const usage = useQuery({ queryKey: ['cache'], queryFn: () => api<CacheUsage>('GET', '/api/cache') })
  const clear = useMutation({
    mutationFn: () => api<CacheCleared>('POST', '/api/cache/clear'),
    onSuccess: (data) => {
      toast('ok', t('settings.cache.cleared', { size: formatBytes(data.freedBytes, lang) }))
      void qc.invalidateQueries({ queryKey: ['cache'] })
    },
  })
  const bytes = usage.data?.bytes ?? 0
  const active = usage.data?.activeJobs ?? 0
  return (
    <Card title={t('settings.cache.title')} icon={HardDrive} description={t('settings.cache.help')} testId="cache-card">
      <div className="key-status" data-testid="cache-status">
        <HardDrive size={18} className={bytes > 0 ? 'warn-text' : 'ok-text'} aria-hidden />
        <Pill tone={bytes > 0 ? 'warn' : 'ok'}>
          {usage.isLoading
            ? t('common.loading')
            : bytes > 0
              ? t('settings.cache.usage', { size: formatBytes(bytes, lang) })
              : t('settings.cache.empty')}
        </Pill>
        <span className="spacer" />
        <Button
          kind="ghost"
          size="sm"
          icon={Trash2}
          onClick={() => {
            if (window.confirm(t('settings.cache.confirm'))) clear.mutate()
          }}
          disabled={clear.isPending || usage.isLoading || active > 0 || bytes === 0}
          testId="cache-clear"
        >
          {clear.isPending ? t('settings.cache.busy') : t('settings.cache.clear')}
        </Button>
      </div>
      {active > 0 ? <Callout tone="warn">{t('settings.cache.active')}</Callout> : null}
      <ErrorBox error={clear.error ?? usage.error} />
    </Card>
  )
}

export function SettingsPage() {
  const t = useT()
  useDocumentTitle([t('nav.settings')])
  return (
    <div className="page" style={{ maxWidth: 920 }}>
      <PageHeader title={t('nav.settings')} subtitle={t('settings.subtitle')} />
      <ApiKeyCard />
      <ModelCard />
      <CacheCard />
      <HealthCard />
    </div>
  )
}
