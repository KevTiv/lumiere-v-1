"use client"

import { Table, TableBody } from "../components/table"

import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react"
import { useTranslation } from "@lumiere/i18n"
import { DOCUMENT_FILE_ACCEPT } from "@lumiere/erp-shared/document-file-profile"
import {
  ChevronRight,
  Folder,
  FolderPlus,
  LayoutGrid,
  List,
  MoreHorizontal,
  Lock,
  Search,
  Share2,
  Star,
  Upload,
} from "lucide-react"
import { cn } from "../lib/utils"
import { formatFileSize } from "../lib/file-kind"
import { FileIdentity } from "../components/file-identity"
import { FileUploadField } from "../components/file-upload-field"
import { formatFileDate } from "../lib/file-metadata"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "../components/dropdown-menu"
import { EmptyStateCard } from "../components/empty-state-card"
import { ModuleDataNotice } from "../pages/module-data-notice"
import type { ModuleDataState } from "../lib/module-data-state"

export interface FileBrowserFolder {
  id: string
  name: string
  /** Parent in the actor-visible folder projection; null for a visible root. */
  parentId: string | null
  fileCount: number
  /** Bytes in the folder's files. */
  totalSize: number | null
  /** Epoch ms of the latest change to the folder or a file in it. */
  updatedAt: number | null
  isFavorite?: boolean
}

export interface FileBrowserFile {
  id: string
  name: string
  fileName: string
  mimetype: string
  size: number | null
  folderId: string | null
  /** Epoch ms. */
  updatedAt: number | null
  /** Original creation time, independently of a known modification time. */
  createdAt?: number | null
  /** Display name of whoever last changed the file. */
  modifiedBy: string
  isShared?: boolean
  isLocked?: boolean
  isFavorite?: boolean
}

export type FileBrowserLayout = "grid" | "list"

export interface FileBrowserState {
  folderId: string | null
  search: string
  layout: FileBrowserLayout
  selectedFileId?: string | null
}

export interface FileBrowserProps {
  folders: FileBrowserFolder[]
  files: FileBrowserFile[]
  /** A folder read failure must not masquerade as an empty folder collection. */
  folderState?: ModuleDataState
  /** Uploads into the open folder (null: no folder). Omitted hides the upload button. */
  onUpload?: (files: File[], folderId: string | null) => Promise<void | string>
  /** Creates inside the open folder. Omitted hides the new-folder button. */
  onCreateFolder?: (parentId: string | null) => void
  onOpenFile?: (fileId: string) => void
  onRenameFolder?: (folderId: string) => void
  onMoveFolder?: (folderId: string) => void
  onTrashFolder?: (folderId: string) => void
  /** Remembers the grid/list choice under this key. */
  storageKey?: string
  /** Optional route-owned view state, so opening a record does not lose its list. */
  state?: FileBrowserState
  onStateChange?: (state: FileBrowserState) => void
  className?: string
}

const FOLDER_TILES = [
  "bg-info/10 text-info",
  "bg-warning/15 text-warning",
  "bg-success/10 text-success",
  "bg-category-3/10 text-category-3",
  "bg-destructive/10 text-destructive",
  "bg-primary/10 text-primary",
] as const

function readLayout(key: string | undefined): FileBrowserLayout | null {
  if (!key) return null
  try {
    const stored = window.localStorage.getItem(key)
    return stored === "grid" || stored === "list" ? stored : null
  } catch {
    return null
  }
}

/** Only supplied folders participate in navigation; missing ancestors never become labels. */
function folderNavigation(folders: readonly FileBrowserFolder[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const parents = new Map(folders.map((folder) => [
    folder.id,
    folder.parentId && byId.has(folder.parentId) ? folder.parentId : null,
  ]))
  const visited = new Set<string>()
  for (const folder of folders) {
    const path: string[] = []
    const positions = new Map<string, number>()
    let id: string | null = folder.id
    while (id !== null && !visited.has(id)) {
      const cycleStart = positions.get(id)
      if (cycleStart !== undefined) {
        // Corrupt ancestry must neither trap navigation nor make visible folders unreachable.
        for (const cyclicId of path.slice(cycleStart)) parents.set(cyclicId, null)
        break
      }
      positions.set(id, path.length)
      path.push(id)
      id = parents.get(id) ?? null
    }
    for (const pathId of path) visited.add(pathId)
  }
  return { byId, parents }
}

export function FileBrowser({
  folders,
  files,
  folderState,
  onUpload,
  onCreateFolder,
  onOpenFile,
  onRenameFolder,
  onMoveFolder,
  onTrashFolder,
  storageKey,
  state,
  onStateChange,
  className,
}: FileBrowserProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const [localState, setLocalState] = useState<FileBrowserState>({ folderId: null, search: "", layout: "grid" })
  const { folderId, search, layout, selectedFileId } = state ?? localState
  const [uploading, setUploading] = useState(false)
  const [uploadResults, setUploadResults] = useState<Array<{ file: File; status: "uploaded" | "unconfirmed"; error?: string; fileId?: string }>>([])
  const uploadBusy = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [dropBlocked, setDropBlocked] = useState(false)
  const uploadHintId = useId()

  useEffect(() => {
    const stored = readLayout(storageKey)
    if (stored && !state) setLocalState((current) => ({ ...current, layout: stored }))
  }, [storageKey, state])

  const changeState = (changes: Partial<FileBrowserState>) => {
    const next = { ...(state ?? localState), ...changes }
    setLocalState(next)
    onStateChange?.(next)
  }

  const changeLayout = (next: FileBrowserLayout) => {
    changeState({ layout: next })
    if (!storageKey) return
    try {
      window.localStorage.setItem(storageKey, next)
    } catch {
      /* not remembered */
    }
  }

  const navigation = useMemo(() => folderNavigation(folders), [folders])
  const openFolder = folderId ? navigation.byId.get(folderId) ?? null : null
  // Use the resolved folder immediately, before the effect clears obsolete selection state.
  const activeFolderId = openFolder?.id ?? null
  // A folder deleted while open falls back to all files.
  useEffect(() => {
    if (folderId && !openFolder && !state) setLocalState((current) => ({ ...current, folderId: null }))
  }, [folderId, openFolder, state])

  const childFolders = useMemo(
    () => folders.filter((folder) => navigation.parents.get(folder.id) === activeFolderId),
    [folders, navigation, activeFolderId],
  )
  const breadcrumbs = useMemo(() => {
    const path: FileBrowserFolder[] = []
    let id = activeFolderId
    const seen = new Set<string>()
    while (id !== null && !seen.has(id)) {
      seen.add(id)
      const folder = navigation.byId.get(id)
      if (!folder) break
      path.unshift(folder)
      id = navigation.parents.get(id) ?? null
    }
    return path
  }, [activeFolderId, navigation])

  const visibleFiles = useMemo(() => {
    const q = search.trim().toLowerCase()
    return files
      .filter((file) => (activeFolderId ? file.folderId === activeFolderId : true))
      .filter(
        (file) => !q || file.name.toLowerCase().includes(q) || file.fileName.toLowerCase().includes(q),
      )
      .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
  }, [files, activeFolderId, search])

  const formatDate = (ms: number | null) =>
    formatFileDate(ms, locale)
  const sizeLabel = (bytes: number | null) => formatFileSize(bytes)
  const fileDateLabel = (file: FileBrowserFile) => file.updatedAt != null
    ? t("documents.browser.updated", { date: formatDate(file.updatedAt) })
    : file.createdAt != null
      ? t("documents.browser.created", { defaultValue: "Created {{date}}", date: formatDate(file.createdAt) })
      : "—"

  const upload = async (picked: File[]) => {
    if (!onUpload || picked.length === 0 || uploadBusy.current) return
    uploadBusy.current = true
    setUploading(true)
    setDragging(false)
    setDropBlocked(false)
    setUploadResults([])
    try {
      // Dispatch each file only once. A lost response may have registered it, so an
      // unconfirmed file is never silently included in an automatic batch retry.
      for (const file of picked) {
        try {
          const fileId = await onUpload([file], activeFolderId)
          setUploadResults((results) => [...results, { file, status: "uploaded", fileId: fileId || undefined }])
        } catch (error) {
          setUploadResults((results) => [...results, {
            file, status: "unconfirmed", error: error instanceof Error ? error.message : String(error),
          }])
        }
      }
    } finally {
      uploadBusy.current = false
      setUploading(false)
      setDropBlocked(false)
    }
  }

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.files.length) return
    event.preventDefault()
    setDragging(false)
    if (uploadBusy.current) {
      setDropBlocked(true)
      return
    }
    void upload(Array.from(event.dataTransfer.files))
  }

  const openFromContainer = (file: FileBrowserFile, event: MouseEvent<HTMLElement>) => {
    const target = event.target
    // Filename disclosure is an independent control, including when its popup is portaled.
    if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest("button,a")) return
    onOpenFile?.(file.id)
  }

  const sectionTitle = openFolder ? t("documents.browser.files") : t("documents.browser.allFiles")

  return (
    <div className={cn("space-y-6", className)} data-testid="file-browser">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => changeState({ search: event.target.value })}
            placeholder={t("documents.browser.search")}
            aria-label={t("documents.browser.search")}
            className="pl-9"
          />
        </div>
        <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
          {onCreateFolder ? (
            <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => onCreateFolder(activeFolderId)} data-testid="file-browser-new-folder">
              <FolderPlus className="mr-2 h-4 w-4" />
              {t("documents.browser.newFolder")}
            </Button>
          ) : null}
          {onUpload ? (
            <FileUploadField
              multiple
              accept={DOCUMENT_FILE_ACCEPT}
              disabled={uploading}
              data-testid="file-browser-input"
              chooseTestId="file-browser-upload"
              chooseClassName="min-h-(--control-height) w-full"
              className="flex-1"
              chooseLabel={t("documents.browser.uploadFiles", { defaultValue: "Upload files" })}
              aria-describedby={uploadHintId}
              onSelect={(files) => void upload(files)}
            />
          ) : null}
        </div>
      </div>
      {onUpload ? (
        <div className="-mt-3 space-y-1 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p id={uploadHintId}>{t("documents.browser.uploadHint")}</p>
            <details className="min-w-0">
              <summary className="w-fit cursor-pointer rounded-sm underline underline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11">
                {t("documents.browser.uploadLimitsLabel")}
              </summary>
              <p className="mt-1">{t("documents.browser.uploadLimits")}</p>
            </details>
          </div>
          <p role="status" className="empty:hidden">{uploading ? t("documents.browser.uploading") : null}</p>
        </div>
      ) : null}
      {uploadResults.length > 0 ? (
        <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm" aria-live="polite" data-testid="file-browser-upload-results">
          <ul className="space-y-1">
            {uploadResults.map((result, index) => (
              <li key={index} className="break-words" role={result.status === "unconfirmed" ? "alert" : undefined}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <FileIdentity
                    className="flex-1"
                    fileName={result.file.name}
                    mimetype={result.file.type}
                    size={result.file.size}
                    status={result.status === "uploaded"
                      ? t("documents.browser.uploaded", { defaultValue: "Uploaded" })
                      : t("documents.browser.uploadUnconfirmed", { defaultValue: "Upload not confirmed" })}
                  />
                  {result.fileId && onOpenFile ? <Button variant="link" size="sm" onClick={() => onOpenFile(result.fileId!)}>{t("documents.browser.openUploaded", { defaultValue: "Open file" })}</Button> : null}
                </div>
                {result.error ? <p className="text-destructive">{result.error}</p> : null}
              </li>
            ))}
          </ul>
          {uploadResults.some((result) => result.status === "unconfirmed") ? (
            <p className="text-muted-foreground">{t("documents.browser.checkUploadOutcome", { defaultValue: "Some uploads could not be confirmed. Check the files list before selecting those files again." })}</p>
          ) : null}
        </div>
      ) : null}

      <nav className={openFolder ? undefined : "sr-only"} aria-label={t("documents.browser.folders")}>
        <ol className="flex flex-wrap items-center gap-1 text-sm">
          <li>
            {openFolder ? (
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => changeState({ folderId: null })} data-testid="file-browser-root">
                {t("documents.browser.allFiles")}
              </button>
            ) : (
              <span aria-current="page">{t("documents.browser.allFiles")}</span>
            )}
          </li>
          {breadcrumbs.map((folder) => (
            <li key={folder.id} className="flex min-w-0 items-center gap-1">
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              {folder.id === activeFolderId ? (
                <span className="font-medium [overflow-wrap:anywhere]" aria-current="page">{folder.name}</span>
              ) : (
                <button type="button" className="min-w-0 text-left text-muted-foreground [overflow-wrap:anywhere] hover:text-foreground" onClick={() => changeState({ folderId: folder.id })}>
                  {folder.name}
                </button>
              )}
            </li>
          ))}
        </ol>
      </nav>

      <section className="space-y-3" aria-labelledby="file-browser-folders">
        <h3 id="file-browser-folders" className="text-sm font-semibold text-foreground">
          {t("documents.browser.folders")}
        </h3>
        {folderState && folderState.status !== "ready" ? (
          folderState.status === "loading" ? <p role="status" className="text-sm text-muted-foreground">{t("documents.browser.foldersLoading", { defaultValue: "Loading folders. Upload and new-folder actions will be available when the folders are ready." })}</p> : (
            <ModuleDataNotice state={{
              ...folderState,
              message: folderState.status === "denied"
                ? t("documents.browser.foldersDenied", { defaultValue: "You do not have access to folders. You can still inspect the available files." })
                : t("documents.browser.foldersUnavailable", { defaultValue: "Folders could not be loaded. You can still inspect the available files. Retry folders to restore upload and new-folder actions." }),
            }} />
          )
        ) : childFolders.length === 0 ? (
          <p className="rounded-(--panel-radius) border border-dashed border-border px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
            {t("documents.browser.noFolders")}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
            {childFolders.map((folder, index) => {
              return (
                <div key={folder.id} className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => changeState({ folderId: folder.id })}
                    data-testid={`file-browser-folder-${folder.id}`}
                    className="flex w-full flex-col gap-3 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding) text-left transition-colors hover:border-primary/40"
                  >
                    <div className={cn("flex items-start justify-between gap-2", (onRenameFolder || onMoveFolder || onTrashFolder) && "pr-8")}>
                      <span className={cn("flex h-10 w-10 items-center justify-center rounded-lg", FOLDER_TILES[index % FOLDER_TILES.length])}>
                        <Folder className="h-5 w-5" aria-hidden />
                      </span>
                      {folder.isFavorite ? <Star className="h-4 w-4 fill-warning text-warning" aria-label="Favorite" /> : null}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium [overflow-wrap:anywhere]">{folder.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {t("documents.browser.filesLoaded", { count: folder.fileCount, defaultValue: "{{count}} loaded files" })} · {sizeLabel(folder.totalSize)}
                      </p>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t("documents.browser.updated", { date: formatDate(folder.updatedAt) })}
                    </p>
                  </button>
                  {onRenameFolder || onMoveFolder || onTrashFolder ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="absolute right-2 top-2 h-8 w-8 bg-card" aria-label={t("documents.fileManagement.folderActions", { defaultValue: "Actions for {{name}}", name: folder.name })}>
                          <MoreHorizontal className="h-4 w-4" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {onRenameFolder ? <DropdownMenuItem onSelect={() => onRenameFolder(folder.id)}>{t("documents.fileManagement.editFolder", { defaultValue: "Edit folder" })}</DropdownMenuItem> : null}
                        {onMoveFolder ? <DropdownMenuItem onSelect={() => onMoveFolder(folder.id)}>{t("documents.fileManagement.move", { defaultValue: "Move" })}</DropdownMenuItem> : null}
                        {onTrashFolder ? <DropdownMenuItem className="text-destructive" onSelect={() => onTrashFolder(folder.id)}>{t("documents.fileManagement.trash", { defaultValue: "Move to trash" })}</DropdownMenuItem> : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </section>

      <section
        className={cn("space-y-3 rounded-(--panel-radius) transition-colors", dragging && !uploading && "bg-primary/5 ring-2 ring-dashed ring-primary/40")}
        aria-labelledby="file-browser-files"
        onDragOver={
          onUpload
            ? (event) => {
                if (!event.dataTransfer.types.includes("Files")) return
                event.preventDefault()
                if (uploadBusy.current) {
                  event.dataTransfer.dropEffect = "none"
                  setDropBlocked(true)
                } else {
                  event.dataTransfer.dropEffect = "copy"
                  setDragging(true)
                }
              }
            : undefined
        }
        onDragLeave={onUpload ? () => setDragging(false) : undefined}
        onDrop={onUpload ? onDrop : undefined}
      >
        <div className="flex items-center gap-2">
          <h3 id="file-browser-files" className="flex min-w-0 items-center gap-1 text-sm font-semibold">
            <span className="[overflow-wrap:anywhere]">{sectionTitle}</span>
            <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-xs font-normal tabular-nums text-muted-foreground">
              {visibleFiles.length}
            </span>
          </h3>
          <div className="ml-auto flex items-center rounded-lg border border-border p-1" role="group" aria-label={t("documents.browser.layout")}>
            <Button
              variant={layout === "grid" ? "secondary" : "ghost"}
              size="sm"
              className="h-11 min-w-11 px-2 sm:h-7 sm:min-w-0"
              aria-pressed={layout === "grid"}
              aria-label={t("documents.browser.grid")}
              onClick={() => changeLayout("grid")}
              data-testid="file-browser-layout-grid"
            >
              <LayoutGrid className="h-4 w-4" />
            </Button>
            <Button
              variant={layout === "list" ? "secondary" : "ghost"}
              size="sm"
              className="h-11 min-w-11 px-2 sm:h-7 sm:min-w-0"
              aria-pressed={layout === "list"}
              aria-label={t("documents.browser.list")}
              onClick={() => changeLayout("list")}
              data-testid="file-browser-layout-list"
            >
              <List className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div role="status" className="empty:hidden">
          {dropBlocked ? (
            <p className="text-sm text-muted-foreground">
              {t("documents.browser.dropWhileUploading", {
                defaultValue: "The current upload is still running. Drop these files again when it finishes.",
              })}
            </p>
          ) : null}
        </div>
        {visibleFiles.length === 0 ? (
          <EmptyStateCard
            icon={<Upload />}
            title={search ? t("documents.browser.noMatches") : t("documents.browser.empty")}
            description={onUpload && !uploading && !search ? t("documents.browser.dropHint") : undefined}
          />
        ) : layout === "grid" ? (
          <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3" data-testid="file-browser-grid">
            {visibleFiles.map((file) => (
              <li
                key={file.id}
                className={cn("relative min-w-0 space-y-3 rounded-(--panel-radius) border border-border bg-card px-(--panel-padding) py-(--item-padding) text-sm", selectedFileId === file.id && "border-primary ring-1 ring-primary/20")}
                data-state={selectedFileId === file.id ? "selected" : undefined}
                onClick={onOpenFile ? (event) => openFromContainer(file, event) : undefined}
                data-testid={`file-browser-file-${file.id}`}
              >
                <FileIdentity
                  variant="card"
                  title={file.name}
                  fileName={file.fileName}
                  mimetype={file.mimetype}
                  size={file.size}
                  onOpen={onOpenFile ? () => onOpenFile(file.id) : undefined}
                />
                <FileFlags file={file} className="absolute top-3 right-3" />
                <p className="text-xs text-muted-foreground">{fileDateLabel(file)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <div className="overflow-x-auto rounded-(--panel-radius) border border-border bg-card" data-testid="file-browser-list">
            <Table className="w-full min-w-[36rem] table-fixed text-sm">
              <colgroup>
                <col />
                <col className="w-20" />
                <col className="w-28" />
                <col className="w-40" />
              </colgroup>
              <thead className="bg-muted/25 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("documents.browser.name")}</th>
                  <th className="px-3 py-2 font-medium">{t("documents.browser.size")}</th>
                  <th className="px-3 py-2 font-medium">{t("documents.browser.modifiedBy")}</th>
                  <th className="px-3 py-2 font-medium">{t("documents.browser.date", { defaultValue: "Date" })}</th>
                </tr>
              </thead>
              <TableBody className="divide-y divide-border">
                {visibleFiles.map((file) => (
                  <tr
                    key={file.id}
                    className={cn(onOpenFile && "cursor-pointer hover:bg-muted/40", selectedFileId === file.id && "bg-primary/5")}
                    onClick={onOpenFile ? (event) => openFromContainer(file, event) : undefined}
                    data-state={selectedFileId === file.id ? "selected" : undefined}
                    data-testid={`file-browser-row-${file.id}`}
                  >
                    <td className="px-3 py-2">
                      <div className="flex min-w-0 items-start gap-2">
                        <FileIdentity
                          className="flex-1"
                          title={file.name}
                          fileName={file.fileName}
                          mimetype={file.mimetype}
                          onOpen={onOpenFile ? () => onOpenFile(file.id) : undefined}
                        />
                        <FileFlags file={file} />
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">{sizeLabel(file.size)}</td>
                    <td className="px-3 py-2 text-muted-foreground [overflow-wrap:anywhere]">{file.modifiedBy}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{fileDateLabel(file)}</td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  )
}

function FileFlags({ file, className }: { file: FileBrowserFile; className?: string }) {
  if (!file.isLocked && !file.isShared && !file.isFavorite) return null
  return (
    <span className={cn("flex shrink-0 items-center gap-1 text-muted-foreground", className)}>
      {file.isFavorite ? <Star className="h-3.5 w-3.5 fill-warning text-warning" aria-label="Favorite" /> : null}
      {file.isShared ? <Share2 className="h-3.5 w-3.5" aria-label="Shared" /> : null}
      {file.isLocked ? <Lock className="h-3.5 w-3.5" aria-label="Locked" /> : null}
    </span>
  )
}
