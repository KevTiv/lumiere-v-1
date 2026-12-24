"use client"

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import { toast } from "sonner"
import { WorkspaceProfileProvider, useWorkspaceProfile } from "@lumiere/ui/lib/workspace-profile-context"
import { isWorkspaceSurfaceVisible } from "@lumiere/ui/lib/workspace-profile"
import { AssistantNativeFormProvider, useAssistantNativeFormController } from "@lumiere/ui/components/assistant-native-form-provider"
import {
  DashboardSidebar,
  DashboardWorkspace,
  ErpCommandPalette,
  NotebookPanel,
  JournalPanel,
  ChatterUploaderProvider,
  NotificationBell,
  recentNotifications,
} from "@lumiere/ui"
import { useErpSession } from "@lumiere/erp-session"
import { useApprovalInboxCount } from "@lumiere/query-hooks/hooks/approvals"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCurrentUserProfile } from "@lumiere/query-hooks/hooks/auth"
import {
  useMailMessages,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
} from "@lumiere/query-hooks/hooks/messages"
import { i18n } from "@lumiere/i18n"
import { WorkspaceCalendarChecks } from "./calendar/workspace-calendar-checks"
import { SpecialistTools } from "../../components/specialist-tools"
import { RealtimeStatus } from "../../components/realtime-status"
import { ModulePageCompositionProvider } from "@/lib/module-page-composition"
import { useWebChatterUploader } from "@/lib/chatter-attachment-uploader"
import { AssistantGuideConversationProvider } from "@/lib/assistant-guide-context"
import { EntityCurrencyBoundary } from "@/lib/entity-currency-boundary"
import { ErpAiRouteContextProvider, ErpAiChatControllerProvider } from "@/lib/erp-ai-context"
import { useFarmOperationsEnabled } from "@/lib/use-farm-operations-enabled"
import type { PlannerScope } from "@/lib/chat-planner-scope"
import { performSignOut } from "@/lib/auth-sign-out"
import { revokeOfflineReaders } from "@/lib/offline-lifecycle"
import { assistantHistoryScope } from "@/lib/assistant-history"
import { useChatImportTasks } from "@/lib/chat-import-tasks"
import {
  DocumentSelectionActionsContext,
  documentSelectionAnalysisReference,
  documentSelectionMatchesScope,
  documentSelectionPreparation,
  documentSelectionQuestion,
  readDocumentSelectionFile,
  type DocumentSelectionAction,
  type DocumentSelection,
  type DocumentSelectionDraft,
} from "@/lib/document-selection-actions"
import { recordPageHref } from "@/lib/record-page-href"
import { renderWorkflowResults } from "../../components/command-palette-workflow-results"
import { useWorkflowSearchEvents } from "../../hooks/use-workflow-search-events"
import type { SelectionImportHandler } from "./modules-shell/chat-helpers"
import { ErpAiChatPanel } from "./modules-shell/erp-ai-chat-panel"

function useShellChatImportTasks(
  args: Parameters<typeof useChatImportTasks>[0],
) {
  return useChatImportTasks(args)
}

/** Header bell: unread notifications addressed to the signed-in user. */
function HeaderNotificationBell({ organizationId }: { organizationId: number }) {
  const { identity } = useErpSession()
  const orgId = BigInt(organizationId)
  const { data: messages = [] } = useMailMessages(orgId)
  const markNotificationRead = useMarkNotificationRead(orgId)
  const markAllNotificationsRead = useMarkAllNotificationsRead(orgId)
  const notifications = useMemo(
    () => recentNotifications(messages as unknown as Record<string, unknown>[], identity),
    [messages, identity],
  )
  return (
    <NotificationBell
      notifications={notifications}
      viewAllHref="/messages"
      itemHref={(n) => `/messages/${n.id}`}
      onNotificationOpen={(notification) => markNotificationRead.mutateAsync(notification.id)}
      onMarkAllRead={() => markAllNotificationsRead.mutateAsync()}
      isMarkingRead={markNotificationRead.isPending || markAllNotificationsRead.isPending}
    />
  )
}

function ModulesContent({
  children,
  planner,
  firstOrgProfile,
}: {
  children: ReactNode
  planner?: PlannerScope
  firstOrgProfile: boolean
}) {
  const [workspaceTool, setWorkspaceTool] = useState<"assistant" | "notebook" | null>(null)
  const [isAIChatDocked, setIsAIChatDocked] = useState(true)
  const [isNotebookDocked, setIsNotebookDocked] = useState(true)
  const [isJournalOpen, setIsJournalOpen] = useState(false)
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const searchParams = useSearchParams()
  const activeSearch = searchParams?.toString() ?? ""
  const workspaceProfile = useWorkspaceProfile()
  const journalVisible = isWorkspaceSurfaceVisible(workspaceProfile, "journal")
  const notebookVisible = isWorkspaceSurfaceVisible(workspaceProfile, "notebook")
  const isAIChatOpen = workspaceTool === "assistant"
  const isNotebookOpen = notebookVisible && workspaceTool === "notebook"
  const dockRequest = isAIChatOpen && isAIChatDocked
    ? "assistant"
    : isNotebookOpen && isNotebookDocked ? "notebook" : null
  const { organizationId, identity } = useErpSession()
  const orgId = organizationId ?? 0
  const orgReady = organizationId != null && organizationId > 0
  const signedIn = orgReady && Boolean(identity && identity !== "unknown")
  const operatingCompanyId = useOperatingCompanyId(organizationId)
  const nativeFormScope = assistantHistoryScope(identity, organizationId, operatingCompanyId)
  const previousReaderScope = useRef(nativeFormScope)
  useEffect(() => {
    if (previousReaderScope.current && previousReaderScope.current !== nativeFormScope) {
      revokeOfflineReaders()
    }
    previousReaderScope.current = nativeFormScope
  }, [nativeFormScope])
  const farmOperationsEnabled = useFarmOperationsEnabled(operatingCompanyId)
  const nativeForms = useAssistantNativeFormController(nativeFormScope)
  const searchEvents = useWorkflowSearchEvents(nativeFormScope)
  useEffect(() => {
    const status = nativeForms.outcome?.status
    if (status === "opened") toast.info(i18n.t("aiChat.native.formOpened"))
    else if (status) toast.warning(i18n.t(status === "busy" ? "aiChat.native.formBusy" : "aiChat.native.formUnavailable"))
  }, [nativeForms.outcome])
  const approvalInboxCountQuery = useApprovalInboxCount(orgId, operatingCompanyId, orgReady)
  const currentUserProfile = useCurrentUserProfile()

  const navBadges = useMemo(() => {
    const badges: Record<string, number> = {}
    if (approvalInboxCountQuery.count > 0) badges["/approvals"] = approvalInboxCountQuery.count
    return Object.keys(badges).length > 0 ? badges : undefined
  }, [approvalInboxCountQuery.count])

  const openAiChat = useCallback(() => {
    setIsAIChatDocked(true)
    setWorkspaceTool("assistant")
  }, [])
  const openNotebook = () => setWorkspaceTool("notebook")
  const closeTool = (tool: "assistant" | "notebook") =>
    setWorkspaceTool((current) => current === tool ? null : current)

  const [selectionDraft, setSelectionDraft] = useState<DocumentSelectionDraft | null>(null)
  const selectionImport = useRef<SelectionImportHandler | undefined>(undefined)
  const currentSelectionScope = useRef({ scope: nativeFormScope })
  if (currentSelectionScope.current.scope !== nativeFormScope) currentSelectionScope.current = { scope: nativeFormScope }
  useEffect(() => setSelectionDraft(current => current?.scope === nativeFormScope ? current : null), [nativeFormScope])
  const registerSelectionImport = useCallback((handler?: SelectionImportHandler) => {
    selectionImport.current = handler
    return () => { if (selectionImport.current === handler) selectionImport.current = undefined }
  }, [])
  const onDocumentSelectionAction = useCallback(async (
    action: DocumentSelectionAction, selection: DocumentSelection, signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted()
    const currentScope = currentSelectionScope.current
    if (!nativeFormScope || currentScope.scope !== nativeFormScope ||
      !documentSelectionMatchesScope(selection, organizationId, operatingCompanyId)) {
      throw new Error("Open the file in the current company to continue.")
    }
    if (!selection.source.versionId) throw new Error("The selected file has no saved version.")
    if (action === "prepare") {
      const handler = selectionImport.current
      if (!handler) throw new Error("Check your access to saved imports in the current company.")
      const preparation = documentSelectionPreparation(selection)
      const timeout = AbortSignal.timeout(20_000)
      const blob = await readDocumentSelectionFile(selection, signal ? AbortSignal.any([signal, timeout]) : timeout)
      signal?.throwIfAborted()
      if (currentSelectionScope.current !== currentScope || selectionImport.current !== handler)
        throw new Error("The import session changed. Reopen the file and try again.")
      await handler([new File([blob], selection.source.fileName, { type: selection.source.mimeType })], preparation)
      if (currentSelectionScope.current !== currentScope) throw new Error("The company changed while saving the import.")
    } else {
      const text = documentSelectionQuestion(action, selection)
      documentSelectionAnalysisReference(selection)
      setSelectionDraft({ scope: nativeFormScope, action, selection, id: crypto.randomUUID(), text })
    }
    openAiChat()
  }, [nativeFormScope, organizationId, operatingCompanyId, openAiChat])

  return (
    <AssistantNativeFormProvider value={nativeForms}>
    <DocumentSelectionActionsContext.Provider value={onDocumentSelectionAction}>
    <ErpAiChatControllerProvider open={openAiChat}>
      <DashboardWorkspace
        dockRequest={dockRequest}
        search={activeSearch}
        onOpenSearch={() => setIsSearchOpen(true)}
        onSignOut={performSignOut}
        userProfile={currentUserProfile.data}
        headerTools={<><RealtimeStatus /><SpecialistTools firstOrgProfile={firstOrgProfile} /></>}
        notifications={signedIn ? <HeaderNotificationBell organizationId={orgId} /> : null}
        sidebar={(collapsed) => (
          <DashboardSidebar
            firstOrgProfile={firstOrgProfile}
            farmOperationsEnabled={farmOperationsEnabled}
            forceCollapsed={collapsed}
            navBadges={navBadges}
            onOpenJournal={journalVisible ? () => setIsJournalOpen(true) : undefined}
            onOpenNotebook={notebookVisible ? openNotebook : undefined}
            onOpenAIChat={openAiChat}
            aiChatOpen={isAIChatOpen}
          />
        )}
        overlays={({ container, docked, canDock }) => (
          <>
            <ErpAiChatPanel
              planner={planner}
              firstOrgProfile={firstOrgProfile}
              farmOperationsEnabled={farmOperationsEnabled}
              selectionDraft={selectionDraft}
              registerSelectionImport={registerSelectionImport}
              useImportTasks={useShellChatImportTasks}
              open={isAIChatOpen}
              onClose={() => closeTool("assistant")}
              workspaceHost={container}
              docked={docked === "assistant"}
              onDockToggle={canDock("assistant") ? () => setIsAIChatDocked((prev) => !prev) : undefined}
              onRevealChat={openAiChat}
              onRevealWorkspace={() => {
                setIsAIChatDocked(true)
                if (!canDock("assistant")) closeTool("assistant")
              }}
              config={{
                title: "Lumière Assistant",
                welcomeMessage: "Explore your business, prepare a draft, or turn an insight into a report.",
                placeholder: "Ask about your work or describe what you need...",
              }}
            />

            {notebookVisible && (
              <NotebookPanel
                open={isNotebookOpen}
                onClose={() => closeTool("notebook")}
                onAIChat={openAiChat}
                workspaceHost={container}
                docked={docked === "notebook"}
                onDockToggle={canDock("notebook") ? () => setIsNotebookDocked((prev) => !prev) : undefined}
                dataContext={{}}
              />
            )}

            {journalVisible && <JournalPanel open={isJournalOpen} onClose={() => setIsJournalOpen(false)} />}

            <ErpCommandPalette
              open={isSearchOpen}
              onOpenChange={setIsSearchOpen}
              firstOrgProfile={firstOrgProfile}
              farmOperationsEnabled={farmOperationsEnabled}
              recordHref={recordPageHref}
              renderWorkflowResults={renderWorkflowResults}
              onWorkflowSelect={searchEvents.onWorkflowSelect}
              onEmptySearch={searchEvents.onEmptySearch}
              onOpenAIChat={openAiChat}
              onOpenNotebook={notebookVisible ? openNotebook : undefined}
              onOpenJournal={journalVisible ? () => setIsJournalOpen(true) : undefined}
            />
          </>
        )}
      >
        {children}
      </DashboardWorkspace>
    </ErpAiChatControllerProvider>
    </DocumentSelectionActionsContext.Provider>
    </AssistantNativeFormProvider>
  )
}

export default function ModulesShell({
  children,
  planner,
  firstOrgProfile = false,
}: {
  children: ReactNode
  planner?: PlannerScope
  firstOrgProfile?: boolean
}) {
  return (
    <WorkspaceProfileProvider value="finance-alpha">
      <AssistantGuideConversationProvider>
      <Suspense fallback={null}>
        <ErpAiRouteContextProvider>
          <ChatterUploaderProvider value={useWebChatterUploader}>
            <EntityCurrencyBoundary>
              <ModulePageCompositionProvider>
                <WorkspaceCalendarChecks />
                <ModulesContent planner={planner} firstOrgProfile={firstOrgProfile}>{children}</ModulesContent>
              </ModulePageCompositionProvider>
            </EntityCurrencyBoundary>
          </ChatterUploaderProvider>
        </ErpAiRouteContextProvider>
      </Suspense>
      </AssistantGuideConversationProvider>
    </WorkspaceProfileProvider>
  )
}
