"use client"

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useTranslation } from "@lumiere/i18n"
import {
  GuidedImportWizard,
  type GuidedImportContinuationBlock,
  type GuidedImportWizardHandle,
} from "./guided-import-wizard"
import { ImportReviewWorkspace } from "./import-review-workspace"
import { SavedImportWorkspace } from "./saved-import-workspace"
import {
  SavedImportTaskPicker,
  useSavedImportTaskList,
} from "./saved-import-task-picker"
import { SavedImportTaskIntake } from "./saved-import-task-intake"
import { readSavedImportGoal } from "./saved-import-intake-navigation"
import {
  readImportTaskLocation,
  withImportTaskLocation,
  type ImportTaskLocation,
  type ImportTaskView,
} from "./import-task-navigation"
import type { SavedImportScope } from "./use-saved-import-task"
import type { ChatImportTask } from "./chat-import-task"
import type { ImportPreparationSection } from "./import-preparation"

const SourceProfiles = lazy(() => import("./source-profiles"))

export type DataImportWorkspaceProps = {
  organizationId: number
  initialReviewId?: string
  taskId?: string
  initialView?: ImportTaskView
  resumeAtNextStep?: boolean
  inspectionOnly?: boolean
  syncUrl?: boolean
  sourceHistory?: ReactNode
  urlSearch?: string
  preparationTarget?: ImportPreparationSection["targetEntity"]
  onTaskFocus?: (task: ChatImportTask) => void
}

export function DataImportWorkspace(props: DataImportWorkspaceProps) {
  const { organizationId } = props
  const {
    identity,
    organizationId: sessionOrganizationId,
    activeCompanyReady,
  } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const { t } = useTranslation()
  if (!activeCompanyReady)
    return (
      <p role="status">
        {t("availableHistory.loadingCompany", {
          defaultValue: "Loading the current company…",
        })}
      </p>
    )
  if (!identity || !companyId || sessionOrganizationId !== organizationId) {
    return (
      <p>
        {t("settings.importTask.companyRequired", {
          defaultValue:
            "Select an operating company to start or review an import.",
        })}
      </p>
    )
  }
  return (
    <ScopedWorkspace
      key={`${identity}:${organizationId}:${companyId}:${props.taskId ?? ""}:${props.initialReviewId ?? ""}`}
      {...props}
      identity={identity}
      companyId={companyId}
    />
  )
}

function ScopedWorkspace({
  organizationId,
  identity,
  companyId,
  initialReviewId,
  taskId,
  initialView,
  resumeAtNextStep = false,
  inspectionOnly,
  syncUrl = true,
  sourceHistory,
  urlSearch,
  preparationTarget,
  onTaskFocus,
}: DataImportWorkspaceProps & { identity: string; companyId: number }) {
  const { t } = useTranslation()
  const scope = useMemo<SavedImportScope>(
    () => ({ identity, organizationId, companyId }),
    [identity, organizationId, companyId],
  )
  const [profilesOpen, setProfilesOpen] = useState(false)
  const [resumeSavedTask, setResumeSavedTask] = useState(resumeAtNextStep)
  const [intakeGoal, setIntakeGoal] = useState(() => syncUrl && !taskId ? readSavedImportGoal(urlSearch ?? "") : undefined)
  const [location, setLocation] = useState<ImportTaskLocation | null>(() => {
    if (taskId)
      return {
        taskId,
        companyId,
        reviewId: initialReviewId,
        view: initialView ?? (initialReviewId ? "decisions" : "sources"),
      }
    return syncUrl && urlSearch !== undefined
      ? readImportTaskLocation(urlSearch, companyId)
      : null
  })
  useEffect(() => {
    if (!syncUrl || taskId) return
    const restore = () => {
      const search = urlSearch ?? window.location.search
      setLocation(readImportTaskLocation(search, companyId))
      setIntakeGoal(readSavedImportGoal(search))
    }
    restore()
    if (urlSearch !== undefined) return
    window.addEventListener("popstate", restore)
    return () => window.removeEventListener("popstate", restore)
  }, [companyId, taskId, syncUrl, urlSearch])
  const navigate = useCallback(
    (next: ImportTaskLocation, clearIntakeGoal = false) => {
      setLocation(next)
      if (clearIntakeGoal) setIntakeGoal(undefined)
      if (syncUrl) {
        const url = withImportTaskLocation(new URL(window.location.href), next)
        if (clearIntakeGoal) url.searchParams.delete("importGoal")
        window.history.replaceState(window.history.state, "", url)
      }
    },
    [syncUrl],
  )

  const history = sourceHistory ? (
    <div
      id="available-history"
      tabIndex={-1}
      className="scroll-mt-6 border-t pt-(--group-gap)"
    >
      {sourceHistory}
    </div>
  ) : null
  const historyLink = history ? (
    <a
      href="#available-history"
      className="inline-flex min-h-(--control-height) items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
    >
      {t("settings.importTask.reviewHistory", {
        defaultValue: "Review source history",
      })}
    </a>
  ) : null

  if (location)
    return (
      <div className="min-w-0 space-y-(--group-gap)">
        {historyLink}
        <SavedImportWorkspace
          key={location.taskId}
          scope={scope}
          preparationTarget={preparationTarget ?? intakeGoal}
          taskId={location.taskId}
          view={location.view}
          resumeAtNextStep={resumeSavedTask}
          initialReviewId={location.reviewId}
          reviewFilter={location.reviewFilter}
          changesetFocus={location.changesetFocus}
          inspectionOnly={
            location.taskId === taskId ? inspectionOnly : undefined
          }
          onNavigate={(view, reviewId, reviewFilter) => {
            setResumeSavedTask(false)
            navigate({ ...location, view, reviewId, reviewFilter, changesetFocus: undefined })
          }}
          onTaskChange={(task) => {
            if (task.companyId !== String(companyId)) return
            navigate({ taskId: task.requestId, companyId, view: "sources" })
            onTaskFocus?.(task)
          }}
          onTaskFocus={onTaskFocus}
          onBack={() => {
            setLocation(null)
            if (syncUrl) {
              const url = new URL(window.location.href)
              for (const name of [
                "importTask",
                "importCompany",
                "importView",
                "sourceReview",
                "sourceReviewCompany",
                "sourceReviewItem",
                "sourceReviewRevision",
                "sourceReviewFilter",
                "changesetGroup",
                "changesetRevision",
              ])
                url.searchParams.delete(name)
              if (url.hash === "#import-task") url.hash = ""
              window.history.replaceState(window.history.state, "", url)
            }
          }}
        />
        {history}
      </div>
    )

  return (
    <div className="min-w-0 space-y-(--group-gap)">
      {history ? (
        <nav
          className="flex flex-wrap gap-x-5 gap-y-1 border-b pb-2"
          aria-label={t("settings.importTask.shortcuts", {
            defaultValue: "Data import shortcuts",
          })}
        >
          <a
            href="#start-import"
            className="inline-flex min-h-(--control-height) items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {t("settings.importTask.startShortcut", {
              defaultValue: "Start import",
            })}
          </a>
          <a
            href="#continue-import"
            className="inline-flex min-h-(--control-height) items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {t("settings.importTask.continueShortcut", {
              defaultValue: "Continue saved import",
            })}
          </a>
          {historyLink}
          <a
            href="#guided-import"
            className="inline-flex min-h-(--control-height) items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {t("settings.importTask.guidedShortcut", {
              defaultValue: "Guided import and review",
            })}
          </a>
        </nav>
      ) : null}
      <details className="rounded-(--panel-radius) border px-3 text-sm" onToggle={(event) => setProfilesOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer py-3 font-medium">
          {t("settings.sourceProfiles.title", { defaultValue: "Source profiles and review requests" })}
        </summary>
        {profilesOpen && (
          <Suspense fallback={<p role="status">{t("settings.sourceProfiles.loading", { defaultValue: "Loading profiles…" })}</p>}>
            <SourceProfiles scope={scope} />
          </Suspense>
        )}
      </details>
      {!initialReviewId || taskId ? (
        <SavedImportEntries
          scope={scope}
          onSaved={(id) => {
            setResumeSavedTask(false)
            navigate({ taskId: id, companyId, view: "sources" })
          }}
          onSelect={(id) => {
            setResumeSavedTask(true)
            navigate({ taskId: id, companyId, view: "sources" }, true)
          }}
        />
      ) : null}
      {history}
      {preparationTarget ? null : (
        <LegacyWorkspace
          organizationId={organizationId}
          initialReviewId={initialReviewId}
          workbookSearch={syncUrl ? urlSearch : undefined}
        />
      )}
    </div>
  )
}

function SavedImportEntries({
  scope,
  onSaved,
  onSelect,
}: {
  scope: SavedImportScope
  onSaved: (id: string) => void
  onSelect: (id: string) => void
}) {
  const query = useSavedImportTaskList(scope)
  const canUseIntake =
    query.isSuccess && (!query.isFetching || query.isFetchingNextPage)
  return (
    <>
      <SavedImportTaskIntake
        scope={scope}
        onSaved={onSaved}
        available={canUseIntake}
      />
      <SavedImportTaskPicker query={query} onSelect={onSelect} />
    </>
  )
}

function LegacyWorkspace({
  organizationId,
  initialReviewId,
  workbookSearch,
}: {
  organizationId: number
  initialReviewId?: string
  workbookSearch?: string
}) {
  const wizard = useRef<GuidedImportWizardHandle>(null)
  const [continuationBlock, setContinuationBlock] =
    useState<GuidedImportContinuationBlock>(null)
  const [reviewId, setReviewId] = useState<string | undefined>(initialReviewId)
  const search = new URLSearchParams(workbookSearch)
  const requestedWorkbook = search.get("workbookId")
  const initialWorkbookId = requestedWorkbook && /^[a-f0-9]{32}$/.test(requestedWorkbook) ? requestedWorkbook : undefined
  const requestedProposal = search.get("proposalId")
  const initialWorkbookProposalId = requestedProposal && /^[a-f0-9]{32}$/.test(requestedProposal) ? requestedProposal : undefined
  return (
    <div
      id="guided-import"
      tabIndex={-1}
      className="flex min-w-0 scroll-mt-6 flex-col gap-(--group-gap)"
    >
      <GuidedImportWizard
        key={initialWorkbookId}
        ref={wizard}
        organizationId={organizationId}
        connectedWorkbooks
        initialWorkbookId={initialWorkbookId}
        initialWorkbookProposalId={initialWorkbookProposalId}
        onReviewSaved={setReviewId}
        onContinuationBlockChange={setContinuationBlock}
      />
      <ImportReviewWorkspace
        organizationId={organizationId}
        selectedId={reviewId}
        continuationBlock={continuationBlock}
        onContinue={(source) => {
          void wizard.current?.continueFromReview(source)
        }}
      />
    </div>
  )
}
