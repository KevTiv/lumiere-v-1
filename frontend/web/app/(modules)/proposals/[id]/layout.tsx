/**
 * Workspace layout override: removes the default module padding so the
 * ProposalWorkspace can fill the available viewport height edge-to-edge.
 */
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-4 -my-4 flex h-[calc(100dvh-var(--workspace-header-height,3rem))] min-h-0 flex-col overflow-hidden sm:-mx-6 lg:-mx-7 lg:-my-6">
      {children}
    </div>
  )
}
