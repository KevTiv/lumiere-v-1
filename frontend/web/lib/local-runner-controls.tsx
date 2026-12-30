'use client'

import { Fragment, useState } from 'react'
import { Button } from '@lumiere/ui/components/button'
import { answerRunnerPermission, cancelRunnerTurn, issueRunnerPairing, revokeRunner } from './local-runner-client'
import { runnerProviders, type RunnerActivity, type RunnerDevice, type RunnerFunding, type RunnerProvider, type RunnerReceipt } from './local-runner-state'

export const runnerLabels = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  vibe: 'Mistral Vibe',
} as const

const readiness = {
  missing: 'Not installed',
  signInRequired: 'Sign in on device',
  ready: 'Ready',
  unavailable: 'Unavailable',
  quotaLimited: 'Quota limited',
} as const

const fundingLabels: Record<RunnerFunding, string> = {
  subscription: 'Reported funding: Provider subscription',
  api: 'Reported funding: Provider API billing',
  unknown: 'Funding unknown',
}

const usageLabels: Record<string, string> = {
  input_tokens: 'input tokens',
  output_tokens: 'output tokens',
  total_tokens: 'tokens',
  context_tokens: 'context tokens',
  limit_percent: 'quota used',
  cost_usd: 'cost',
}

function runnerOptionValue(deviceId: string, provider: RunnerProvider) {
  return `local:${provider}:${deviceId}`
}

type DeviceProvider = RunnerDevice['providers'][number]

function canUseInChat(provider: DeviceProvider) {
  return provider.state === 'ready' && provider.capabilities.includes('mcp')
}

function providerReadiness(provider: DeviceProvider) {
  return provider.state === 'ready' && !canUseInChat(provider)
    ? 'Ready on device; not available in chat'
    : readiness[provider.state]
}

export function localRunnerOptions(devices: RunnerDevice[]) {
  return devices.flatMap(device => device.state !== 'online' ? [] : device.providers.flatMap(provider =>
    canUseInChat(provider)
      ? [{ value: runnerOptionValue(device.deviceId, provider.provider), label: `${runnerLabels[provider.provider]} on ${device.label}`, device, provider }]
      : [],
  ))
}

function selectedRunnerStatus(devices: RunnerDevice[], value: string) {
  const providerId = runnerProviders.find(provider => value.startsWith(`local:${provider}:`))
  if (!providerId) return
  const device = devices.find(device => runnerOptionValue(device.deviceId, providerId) === value)
  const providerLabel = runnerLabels[providerId]
  if (!device) return `${providerLabel} · Device status unknown. Refresh devices or choose another agent.`
  const label = `${providerLabel} on ${device.label}`
  if (device.state === 'offline') return `${label} · Device offline. Start the runner on that device or choose another agent.`
  const provider = device.providers.find(provider => provider.provider === providerId)
  if (!provider) return `${label} · Provider status unknown. Refresh devices or choose another agent.`
  return `${label} · ${providerReadiness(provider)} · ${fundingLabels[provider.funding ?? 'unknown']}`
}

export interface RunnerView {
  receipt: RunnerReceipt
  activity: RunnerActivity
  reconnecting: boolean
  detached?: boolean
}

interface LocalRunnerControlsProps {
  companyId: number
  devices: RunnerDevice[]
  refresh: () => void
  selectedValue: string
  discoveryEnabled: boolean
  view?: RunnerView
  reattach?: () => void
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The local runner request failed.'
}

export function LocalRunnerControls(props: LocalRunnerControlsProps) {
  const { companyId, devices, refresh, selectedValue, discoveryEnabled, view, reattach } = props
  const [pairing, setPairing] = useState<Awaited<ReturnType<typeof issueRunnerPairing>>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const selection = selectedRunnerStatus(devices, selectedValue)

  async function manage(task: () => Promise<unknown>) {
    setBusy(true)
    setError(undefined)
    try {
      await task()
      refresh()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-2 flex flex-col gap-2" data-testid="assistant-local-runner">
      <details className="rounded-(--panel-radius) border bg-card px-3 py-2 text-xs">
        <summary className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-ring">Local agents</summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-muted-foreground">Managed chat is the default. Local agents use a provider on a paired device.</p>
          {!discoveryEnabled ? <p className="text-muted-foreground">Device discovery unavailable.</p>
            : devices.length === 0 ? <p className="text-muted-foreground">No paired devices reported.</p> : null}
          <ul className="flex flex-col gap-2">
            {devices.map(device => (
              <li key={device.deviceId} className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words">
                  <p className="font-medium">{device.label} · {device.state === 'online' ? 'Online' : 'Offline'}</p>
                  {device.providers.length > 0 ? (
                    <>
                      {device.state === 'offline' ? <p className="text-muted-foreground">Last reported on this device:</p> : null}
                      <ul className="text-muted-foreground">
                        {device.providers.map(provider => <li key={provider.provider}>
                          {runnerLabels[provider.provider]} · {providerReadiness(provider)} · {fundingLabels[provider.funding ?? 'unknown']}
                        </li>)}
                      </ul>
                    </>
                  ) : <p className="text-muted-foreground">No provider status reported.</p>}
                </div>
                <Button variant="ghost" type="button" size="sm" disabled={busy} aria-label={`Revoke ${device.label}`}
                  onClick={() => void manage(() => revokeRunner(companyId, device.deviceId))}>Revoke</Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            {discoveryEnabled ? <Button variant="outline" type="button" size="sm" disabled={busy}
              onClick={() => void manage(async () => setPairing(await issueRunnerPairing(companyId)))}>Pair a device</Button> : null}
            <Button variant="ghost" type="button" size="sm" disabled={busy} onClick={refresh}>Refresh devices</Button>
          </div>
          {discoveryEnabled && pairing && Date.parse(pairing.expiresAt) > Date.now() ? (
            <div className="flex flex-col gap-1 rounded-(--panel-radius) bg-muted p-2 text-muted-foreground" role="status">
              <p>Run <code className="break-all">lumiere-runner pair --gateway {pairing.gatewayOrigin ?? window.location.origin}</code> on your device.</p>
              <p>Enter the pairing code <strong className="text-foreground">{pairing.code}</strong>, then run <code>lumiere-runner run</code>.</p>
            </div>
          ) : null}
          {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        </div>
      </details>
      {!view || view.activity.terminal ? (
        <p role="status" className="px-1 text-xs text-muted-foreground" hidden={!selection}>{selection}</p>
      ) : null}
      {view ? <RunnerTimeline key={view.receipt.attemptId} view={view} companyId={companyId} reattach={reattach} /> : null}
    </div>
  )
}

function RunnerTimeline({ view, companyId, reattach }: { view: RunnerView; companyId: number; reattach?: () => void }) {
  const { activity, receipt, reconnecting, detached } = view
  const { terminal } = activity
  const [error, setError] = useState<string>()
  const [stopState, setStopState] = useState<'sending' | 'requested' | 'unconfirmed'>()
  const [resolved, setResolved] = useState<ReadonlySet<string>>(new Set())
  const status = terminal?.type === 'verified' ? 'Answer verified'
    : terminal?.type === 'cancelled' ? 'Cancelled'
      : terminal?.type === 'failed' ? terminal.code === 'outcome_unknown' ? 'Run outcome unknown' : 'Run failed'
        : detached ? 'Disconnected from run activity. Outcome unknown.'
          : reconnecting ? 'Reconnecting to run activity…'
            : activity.message ?? 'Waiting for runner activity'
  const stopPending = stopState === 'sending' || stopState === 'requested'
  const stopStatus = stopState === 'sending' ? 'Sending stop request…'
    : stopState === 'requested' ? 'Stop requested. Waiting for the run outcome.'
      : stopState === 'unconfirmed' ? 'Stop could not be confirmed. Check run activity or retry Stop.' : undefined
  const permissionsDisabled = reconnecting || detached || stopPending

  async function cancel() {
    setStopState('sending')
    setError(undefined)
    try {
      await cancelRunnerTurn(companyId, receipt.runId)
      setStopState('requested')
    } catch {
      setStopState('unconfirmed')
    }
  }

  async function answer(permissionId: string, decision: 'approve' | 'deny') {
    setResolved(previous => new Set([...previous, permissionId]))
    setError(undefined)
    try {
      await answerRunnerPermission(companyId, receipt.runId, permissionId, decision)
    } catch (error) {
      setResolved(previous => new Set([...previous].filter(id => id !== permissionId)))
      setError(errorMessage(error))
    }
  }

  return (
    <section aria-label="Local runner activity" className="flex max-h-[22dvh] flex-col gap-2 overflow-y-auto rounded-(--panel-radius) border bg-card px-3 py-2 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 break-words">
          <p className="font-medium">{receipt.label} · {fundingLabels[receipt.funding ?? 'unknown']}</p>
          <p role="status" className="text-muted-foreground">{status}</p>
          {terminal?.type === 'failed' ? <p className="text-muted-foreground">{terminal.message}</p> : null}
          {!terminal && stopStatus ? <p role="status" className="text-muted-foreground">{stopStatus}</p> : null}
        </div>
        {!terminal ? <Button type="button" variant="ghost" size="sm" disabled={stopPending}
          onClick={() => void cancel()}>Stop run</Button> : null}
      </div>
      {activity.tools.length > 0 ? <ul className="flex flex-col gap-1 text-muted-foreground">
        {activity.tools.map(tool => <li key={tool.toolId} className="break-words">{tool.name} · {tool.status}</li>)}
      </ul> : null}
      {activity.permissions.map(permission => (
        <div key={permission.permissionId} className="flex flex-col gap-1 border-t border-divider px-2 py-1.5">
          <p className="break-words">Runtime permission requested · {permission.label}</p>
          <div className="flex flex-wrap gap-1">
            <Button type="button" variant="outline" size="sm" disabled={permissionsDisabled || resolved.has(permission.permissionId)}
              onClick={() => void answer(permission.permissionId, 'deny')}>Deny</Button>
            <Button type="button" variant="outline" size="sm" disabled={permissionsDisabled || resolved.has(permission.permissionId)}
              onClick={() => void answer(permission.permissionId, 'approve')}>Allow</Button>
          </div>
        </div>
      ))}
      <p className="break-words text-muted-foreground">
        {activity.usage.length ? activity.usage.map((usage, index) => (
          <Fragment key={usage.scope + ':' + usage.metric}>
            {index > 0 ? ' · ' : ''}{usage.estimated ? 'Est. ' : ''}{usage.scope} {usage.metric === 'cost_usd'
              ? new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(usage.value)
              : `${new Intl.NumberFormat().format(usage.value)}${usage.metric === 'limit_percent' ? '%' : ''}`} {usageLabels[usage.metric]}
          </Fragment>
        )) : 'Usage not reported'}
      </p>
      {!terminal && detached && reattach ? <Button className="self-start" variant="outline" size="sm" type="button" onClick={reattach}>Reconnect to run</Button> : null}
      {!terminal && error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </section>
  )
}
