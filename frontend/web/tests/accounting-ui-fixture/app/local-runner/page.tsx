'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRunnerViews } from '../../../../app/(modules)/modules-shell/chat-local-runner'
import { discoverRunners, followRunnerTurn, startRunnerTurn } from '../../../../lib/local-runner-client'
import { localRunnerOptions, LocalRunnerControls } from '../../../../lib/local-runner-controls'
import { initialRunnerActivity, readRunnerReceipt, type RunnerDiscovery, type RunnerReceipt } from '../../../../lib/local-runner-state'

const companyId = 4097
const receiptKey = 'lumiere:local-runner:fixture-receipt'
const prompt = 'Why is this item low on stock?'
const runnerThread = 'fixture-thread'
const otherThread = 'other-fixture-thread'

/** The test intercepts the gateway requests and drives the real browser controls and client. */
export default function LocalRunnerFixture() {
  const [discovery, setDiscovery] = useState<RunnerDiscovery>()
  const [selected, setSelected] = useState('default')
  const [thread, setThread] = useState(runnerThread)
  const [receipt, setReceipt] = useState<RunnerReceipt>()
  const [attachment, setAttachment] = useState(0)
  const { currentRunnerView: view, setRunnerView } = useRunnerViews('fixture-owner', thread)
  const [error, setError] = useState<string>()

  const refresh = useCallback(async (signal = new AbortController().signal) => {
    try {
      const discovery = await discoverRunners(companyId, signal)
      if (signal.aborted) return
      setDiscovery(discovery)
      setError(undefined)
    } catch {
      if (signal.aborted) return
      setDiscovery(undefined)
      setError('Fixture discovery failed')
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    setReceipt(readRunnerReceipt(sessionStorage, receiptKey))
    return () => controller.abort()
  }, [refresh])

  const discoveryEnabled = Boolean(discovery?.enabled)
  useEffect(() => {
    if (!receipt || !discoveryEnabled) return
    const controller = new AbortController()
    let activity = initialRunnerActivity()
    const show = (reconnecting: boolean, detached = false) => {
      if (controller.signal.aborted) return
      setRunnerView({ scope: runnerThread, view: { receipt, activity, reconnecting, detached } })
    }
    show(false)
    void followRunnerTurn(companyId, receipt, controller.signal, (next, reconnecting) => {
      activity = next
      show(reconnecting)
    }).then(() => sessionStorage.removeItem(receiptKey)).catch(() => {
      show(false, true)
    })
    return () => controller.abort()
  }, [receipt, attachment, discoveryEnabled, setRunnerView])

  const options = localRunnerOptions(discovery?.devices ?? [])
  const choice = options.find(option => option.value === selected)
  async function start() {
    if (!choice) return
    try {
      const run = await startRunnerTurn({
        companyId,
        conversationId: runnerThread,
        requestId: 'fixture-request',
        deviceId: choice.device.deviceId,
        provider: choice.provider.provider,
        prompt,
      }, new AbortController().signal)
      const saved = { ...run, turnId: 'fixture-turn', prompt, label: choice.label, funding: choice.provider.funding }
      sessionStorage.setItem(receiptKey, JSON.stringify(saved))
      setReceipt(saved)
    } catch {
      setError('Fixture dispatch failed')
    }
  }

  return (
    <main className="m-4 max-w-lg">
      <button type="button" onClick={() => setThread(runnerThread)}>Runner thread</button>{' '}
      <button type="button" onClick={() => setThread(otherThread)}>Other thread</button>
      <label>
        Agent{' '}
        <select value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="default">Managed chat</option>
          {selected !== 'default' && !choice ? <option value={selected} disabled>Unavailable local agent</option> : null}
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      {discoveryEnabled || view || selected.startsWith('local:') ? (
        <LocalRunnerControls key={thread} companyId={companyId} devices={discovery?.devices ?? []} refresh={() => void refresh()}
          selectedValue={selected} discoveryEnabled={discoveryEnabled} view={view}
          reattach={discoveryEnabled ? () => setAttachment(value => value + 1) : undefined} />
      ) : null}
      {thread === runnerThread && choice && !receipt ? <button type="button" onClick={() => void start()}>Start fixture run</button> : null}
      {view?.activity.terminal?.type === 'verified' ? <p>{view.activity.terminal.answer}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </main>
  )
}
