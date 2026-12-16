"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import { useState, useRef, useEffect } from "react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { MarkdownView } from "@/components/ui/markdown-view"
import {
  Play,
  Square,
  Trash2,
  ChevronUp,
  ChevronDown,
  Copy,
  Check,
  MoreHorizontal,
  Code,
  FileText,
  Sparkles,
  GripVertical,
  Eye,
  EyeOff,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { NotebookCell, CellOutput } from "@/lib/notebook-types"
import { Table, TableBody } from "../components/table"
import { CodeMirrorEditor } from "./codemirror-editor"

interface NotebookCellProps {
  cell: NotebookCell
  index: number
  isSelected: boolean
  onSelect: () => void
  onUpdate: (cell: NotebookCell) => void
  onDelete: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onRun: () => void
  onAIAssist: (content: string) => void
  canMoveUp: boolean
  canMoveDown: boolean
  executionAvailable?: boolean
}

export function NotebookCellComponent({
  cell,
  index: _index,
  isSelected,
  onSelect,
  onUpdate,
  onDelete,
  onMoveUp,
  onMoveDown,
  onRun,
  onAIAssist,
  canMoveUp,
  canMoveDown,
  executionAvailable = false,
}: NotebookCellProps) {
  useTranslation()
  const [isEditing, setIsEditing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showOutput, setShowOutput] = useState(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus()
      textareaRef.current.style.height = "auto"
      textareaRef.current.style.height = textareaRef.current.scrollHeight + "px"
    }
  }, [isEditing, cell.content])

  const handleCopy = async () => {
    await navigator.clipboard.writeText(cell.content)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleContentChange = (value: string) => {
    onUpdate({ ...cell, content: value, updatedAt: new Date() })
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && e.shiftKey && executionAvailable) {
      e.preventDefault()
      onRun()
      setIsEditing(false)
    }
    if (e.key === "Escape") {
      setIsEditing(false)
    }
  }

  const getStatusColor = () => {
    switch (cell.status) {
      case "running": return "bg-info"
      case "success": return "bg-success"
      case "error": return "bg-destructive"
      default: return "bg-muted-foreground/30"
    }
  }

  const renderOutput = (output: CellOutput) => {
    switch (output.type) {
      case "text":
        return (
          <pre className="text-xs text-foreground/80 whitespace-pre-wrap font-mono">
            {output.content}
          </pre>
        )
      case "error":
        return (
          <pre className="text-xs text-destructive whitespace-pre-wrap font-mono bg-destructive/10 p-2 rounded">
            {output.content}
          </pre>
        )
      case "table":
        return (
          <div className="overflow-x-auto">
            <Table className="text-xs border-collapse">
              <thead>
                {(output.data as string[][])?.slice(0, 1).map((row) => (
                  <tr key="header">
                    {row.map((cell, index) => (
                      <th key={index} className="border border-border bg-muted px-2 py-1 text-left font-semibold">{cell}</th>
                    ))}
                  </tr>
                ))}
              </thead>
              <TableBody>
                {(output.data as string[][])?.slice(1).map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => (
                      <td key={j} className="border border-border px-2 py-1">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      case "chart":
        return (
          <div className="bg-muted/30 rounded-lg p-4 flex items-center justify-center min-h-[200px]">
            <div className="text-center text-muted-foreground">
              <div className="text-4xl mb-2">📊</div>
              <p className="text-xs">{i18n.t("ui.notebook.notebookCell.chartVisualization")}</p>
              <p className="text-xs text-muted-foreground/60">{output.content}</p>
            </div>
          </div>
        )
      default:
        return <pre className="text-xs whitespace-pre-wrap">{output.content}</pre>
    }
  }

  return (
    <div
      className={cn(
        "group relative border rounded-lg transition-[border-color,box-shadow]",
        isSelected ? "border-primary bg-primary/5" : "border-border hover:border-muted-foreground/50"
      )}
      onClick={onSelect}
    >
      {/* Cell toolbar */}
      <div className="flex items-center gap-1 border-b border-divider bg-muted/30 px-2 py-1.5">
        <div className="flex items-center gap-1">
          <GripVertical className="h-3.5 w-3.5 text-muted-foreground cursor-grab" />
          <div className={cn("w-2 h-2 rounded-full", getStatusColor())} />
          {cell.executionCount !== undefined && (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              [{cell.executionCount}]
            </span>
          )}
        </div>

        <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px]">
          {cell.type === "code" ? <Code className="h-2.5 w-2.5" /> : <FileText className="h-2.5 w-2.5" />}
          {cell.type}
        </Badge>

        <div className="flex-1" />

        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
          {cell.type === "code" && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={(e) => { e.stopPropagation(); onRun() }}
              disabled={!executionAvailable || cell.status === "running"}
              title={executionAvailable ? i18n.t("ui.notebook.notebookCell.runCellShiftEnter") : "Code execution unavailable"}
            >
              {cell.status === "running" ? (
                <Square className="h-3 w-3" />
              ) : (
                <Play className="h-3 w-3" />
              )}
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={(e) => { e.stopPropagation(); onAIAssist(cell.content) }}
            title={i18n.t("ui.notebook.notebookCell.aiAssist")}
          >
            <Sparkles className="h-3 w-3" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={(e) => { e.stopPropagation(); handleCopy() }}
            title={i18n.t("ui.notebook.notebookCell.copy")}
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-6 w-6">
                <MoreHorizontal className="h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onClick={onMoveUp} disabled={!canMoveUp}>
                <ChevronUp className="h-3.5 w-3.5 mr-2" />
                {i18n.t("ui.notebook.notebookCell.moveUp")}</DropdownMenuItem>
              <DropdownMenuItem onClick={onMoveDown} disabled={!canMoveDown}>
                <ChevronDown className="h-3.5 w-3.5 mr-2" />
                {i18n.t("ui.notebook.notebookCell.moveDown")}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setShowOutput(!showOutput)}>
                {showOutput ? <EyeOff className="h-3.5 w-3.5 mr-2" /> : <Eye className="h-3.5 w-3.5 mr-2" />}
                {showOutput ? i18n.t("ui.notebook.notebookCell.hideOutput") : i18n.t("ui.notebook.notebookCell.showOutput")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onDelete} className="text-destructive">
                <Trash2 className="h-3.5 w-3.5 mr-2" />
                {i18n.t("common.delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Cell content */}
      <div className={cell.type === "code" ? "" : "p-3"}>
        {cell.type === "code" ? (
          <CodeMirrorEditor
            value={cell.content}
            onChange={handleContentChange}
            onRunCell={onRun}
            onEscape={() => setIsEditing(false)}
          />
        ) : isEditing || isSelected ? (
          <Textarea variant="plain"
            ref={textareaRef}
            value={cell.content}
            onChange={(e) => handleContentChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={() => setIsEditing(false)}
            onFocus={() => setIsEditing(true)}
            className="field-sizing-fixed min-h-0 rounded-none border-none bg-transparent p-0 font-sans text-xs shadow-none resize-none placeholder:text-muted-foreground/50 focus-visible:ring-0 md:text-xs dark:bg-transparent"
            placeholder={i18n.t("ui.notebook.notebookCell.enterMarkdown")}
            rows={Math.max(3, cell.content.split("\n").length)}
          />
        ) : (
          <div
            className="text-xs cursor-text min-h-[60px] font-sans prose prose-sm dark:prose-invert max-w-none"
            onClick={() => setIsEditing(true)}
          >
            {cell.content ? (
              <MarkdownView value={cell.content} className="[&_.ProseMirror]:text-xs" />
            ) : (
              <span className="text-muted-foreground/50">{i18n.t("ui.notebook.notebookCell.enterMarkdown")}</span>
            )}
          </div>
        )}
      </div>

      {/* Output section */}
      {cell.outputs.length > 0 && showOutput && (
        <div className="space-y-2 border-t border-divider bg-muted/20 p-3">
          {cell.outputs.map((output) => (
            <div key={output.id}>
              {renderOutput(output)}
              {output.executionTime && (
                <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                  {i18n.t("ui.notebook.notebookCell.executionTime", { milliseconds: output.executionTime })}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
