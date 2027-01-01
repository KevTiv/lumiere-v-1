import { useCallback, useMemo } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import {
  REPLENISHMENT_EXECUTE_AFFECTS,
  WorkflowError,
  captureReplenishmentExecutionSnapshot,
  newCorrelationId,
  observeReplenishmentExecution,
  toWorkflowError,
  type ExecuteReplenishmentRuleInput,
  type ReplenishmentExecutionReads,
  type ReplenishmentExecutionSnapshot,
  type RowValueMap,
  type TransitionSpec,
} from "@lumiere/erp-workflows"

import {
  executeReplenishmentRuleCommand,
  replenishmentRulesQueryOptions,
  stockPickingsQueryOptions,
} from "./inventory/stock-operations"
import { purchaseOrdersQueryOptions } from "./purchasing"
import {
  useWorkflowRunner,
  type WorkflowSurfaceCallbacks,
} from "./workflow"

const TRANSITION_ID = "inventory.replenishment.execute"

type ExecuteRunInput = ExecuteReplenishmentRuleInput & {
  snapshot: ReplenishmentExecutionSnapshot
}

const isDenied = (error: unknown): boolean =>
  error instanceof Error && Reflect.get(error, "status") === 403

/** Only a tolerated failure becomes "unreadable" (undefined), which is never an empty list. */
async function readRows(
  read: Promise<unknown>,
  tolerate: (error: unknown) => boolean,
): Promise<RowValueMap[] | undefined> {
  try {
    return (await read) as RowValueMap[]
  } catch (error) {
    if (tolerate(error)) return undefined
    throw error
  }
}

async function fetchReads(
  qc: QueryClient,
  organizationId: bigint,
  companyId: bigint,
  tolerate: (error: unknown) => boolean,
): Promise<ReplenishmentExecutionReads> {
  const [rules, purchaseOrders, stockPickings] = await Promise.all([
    readRows(
      qc.fetchQuery({ ...replenishmentRulesQueryOptions(organizationId, companyId), staleTime: 0 }),
      tolerate,
    ),
    readRows(
      qc.fetchQuery({ ...purchaseOrdersQueryOptions(organizationId, companyId), staleTime: 0 }),
      tolerate,
    ),
    readRows(
      qc.fetchQuery({ ...stockPickingsQueryOptions(organizationId), staleTime: 0 }),
      tolerate,
    ),
  ])
  return { rules, purchaseOrders, stockPickings }
}

/**
 * Runs one restocking rule. Every failure, before or after dispatch, is reported once through
 * `callbacks.notify` and then rethrown, so callers must not report the rejection again.
 */
export function useReplenishmentExecutionWorkflow(
  organizationId: bigint,
  companyId: bigint,
  callbacks?: WorkflowSurfaceCallbacks,
) {
  const qc = useQueryClient()
  const runner = useWorkflowRunner(organizationId, callbacks)
  const notify = callbacks?.notify

  const spec = useMemo<TransitionSpec<ExecuteRunInput>>(
    () => ({
      id: TRANSITION_ID,
      command: (input) =>
        executeReplenishmentRuleCommand(
          companyId,
          input.ruleId,
          input.idempotencyKey,
        ),
      affects: REPLENISHMENT_EXECUTE_AFFECTS,
      // Any list may be unreadable here; observation decides whether the rest is enough proof.
      observe: async (input) =>
        observeReplenishmentExecution(
          input.snapshot,
          await fetchReads(qc, organizationId, companyId, () => true),
        ),
    }),
    [companyId, organizationId, qc],
  )

  const prepare = useCallback(
    async (input: ExecuteReplenishmentRuleInput): Promise<ExecuteRunInput> => {
      try {
        // A denied list must not block a permitted command. Other failures stop before dispatch.
        const snapshot = captureReplenishmentExecutionSnapshot(
          input,
          await fetchReads(qc, organizationId, companyId, isDenied),
        )
        if (!snapshot) {
          throw new WorkflowError(
            "validation",
            "Replenishment demand target is ambiguous",
          )
        }
        return { ...input, snapshot }
      } catch (raw) {
        // Only reads have run, so a lost connection here cannot have changed anything.
        const error = toWorkflowError(raw, { idempotent: true })
        notify?.({
          kind: "error",
          transitionId: TRANSITION_ID,
          correlationId: newCorrelationId(),
          attempt: 1,
          error,
        })
        throw error
      }
    },
    [companyId, notify, organizationId, qc],
  )

  const execute = useCallback(
    async (
      input: ExecuteReplenishmentRuleInput,
      context?: { navigateToNext?: boolean },
    ) =>
      runner.run(`${spec.id}:${input.ruleId}`, spec, await prepare(input), {
        navigateToNext: context?.navigateToNext,
      }),
    [prepare, runner, spec],
  )

  return {
    execute,
    isRunning: runner.isRunning,
    isPending: runner.isPending,
  }
}
