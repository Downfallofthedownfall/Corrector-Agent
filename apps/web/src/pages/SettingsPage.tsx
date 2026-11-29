import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client.ts'
import type { HealthResponse } from '../api/types.ts'
import { Badge, Button, Card, ErrorBox, Field } from '../components/ui.tsx'
import { useT } from '../i18n.ts'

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
    <Card testId="api-key-card">
      <h2>{t('settings.key.title')}</h2>
      <p className="muted small">{t('settings.key.help')}</p>
      <p data-testid="key-status">
        {s?.set ? (
          <>
            <Badge tone="ok">{t('settings.key.set', { last4: s.last4 ?? '' })}</Badge>{' '}
            <span className="muted small">{s.source === 'gui' ? t('settings.key.fromGui') : t('settings.key.fromEnv')}</span>
          </>
        ) : (
          <Badge tone="warn">{t('settings.key.unset')}</Badge>
        )}
      </p>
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
        {s?.source === 'gui' ? (
          <Button kind="ghost" onClick={() => remove.mutate()} disabled={remove.isPending}>
            {t('settings.key.remove')}
          </Button>
        ) : null}
      </form>
      {verification ? (
        verification.ok ? (
          <p className="ok-text small">{t('settings.key.verified', { models: (verification.models ?? []).join(', ') || '—' })}</p>
        ) : (
          <p className="warn-text small">{verification.message}</p>
        )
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
      void qc.invalidateQueries({ queryKey: ['health'] })
    },
  })
  if (!draft) return <Card>{t('common.loading')}</Card>
  const setModel = (patch: Partial<ConfigView['model']>) => setDraft({ ...draft, model: { ...draft.model, ...patch } })
  const setOcr = (patch: Partial<ConfigView['ocr']>) => setDraft({ ...draft, ocr: { ...draft.ocr, ...patch } })
  return (
    <Card>
      <h2>{t('settings.model.title')}</h2>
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
      <p className="muted small">{t('settings.model.help')}</p>
      <ErrorBox error={save.error} />
      <div className="actions">
        <Button kind="primary" onClick={() => save.mutate(draft)} disabled={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </Card>
  )
}

export function SettingsPage() {
  const t = useT()
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<HealthResponse>('GET', '/api/health') })
  return (
    <div className="page">
      <h1>{t('nav.settings')}</h1>
      <ApiKeyCard />
      <ModelCard />
      <Card>
        <h2>{t('settings.health')}</h2>
        <ul className="plain">
          {(health.data?.tools ?? []).map((tool) => (
            <li key={tool.name}>
              {tool.ok ? '✓' : tool.optional ? '⚠' : '✗'} <code>{tool.name}</code> <span className="muted small">{tool.version ?? ''}</span>
              {tool.hint ? <div className="small warn-text">{tool.hint}</div> : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  )
}
