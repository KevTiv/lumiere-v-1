"use client"

import { useState, useRef, useEffect } from "react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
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
  Bot,
  Code,
  FileText,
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
          <pre className="text-xs text-destructive whitespace-pre-wrap font-mono bg-destructive/10 p-2 rounded-(--panel-radius)">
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
          <div className="bg-muted/30 rounded-(--panel-radius) p-(--panel-padding) flex items-center justify-center min-h-[200px]">
            <div className="text-center text-muted-foreground">
              <div className="text-4xl mb-2">📊</div>
              <p className="text-xs">Chart visualization</p>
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
        "group relative border rounded-(--panel-radius) transition-[border-color,box-shadow]",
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

        <span className="inline-flex items-center gap-1 px-1.5 text-xs text-muted-foreground">
          {cell.type === "code" ? <Code className="h-3 w-3" aria-hidden="true" /> : <FileText className="h-3 w-3" aria-hidden="true" />}
          {cell.type}
        </span>

        <div className="flex-1" />

        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
          {cell.type === "code" && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              onClick={(e) => { e.stopPropagation(); onRun() }}
              disabled={!executionAvailable || cell.status === "running"}
              title={executionAvailable ? "Run cell (Shift+Enter)" : "Code execution unavailable"}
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
            title="AI Assist"
          >
            <Bot className="h-3 w-3" aria-hidden="true" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={(e) => { e.stopPropagation(); handleCopy() }}
            title="Copy"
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
                Move Up
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onMoveDown} disabled={!canMoveDown}>
                <ChevronDown className="h-3.5 w-3.5 mr-2" />
                Move Down
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setShowOutput(!showOutput)}>
                {showOutput ? <EyeOff className="h-3.5 w-3.5 mr-2" /> : <Eye className="h-3.5 w-3.5 mr-2" />}
                {showOutput ? "Hide Output" : "Show Output"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onDelete} className="text-destructive">
                <Trash2 className="h-3.5 w-3.5 mr-2" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Cell content */}
      <div className={cell.type === "code" ? "" : "p-(--panel-padding)"}>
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
            placeholder="Enter markdown..."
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
              <span className="text-muted-foreground/50">Enter markdown...</span>
            )}
          </div>
        )}
      </div>

      {/* Output section */}
      {cell.outputs.length > 0 && showOutput && (
        <div className="space-y-2 border-t border-divider bg-muted/20 p-(--panel-padding)">
          {cell.outputs.map((output) => (
            <div key={output.id}>
              {renderOutput(output)}
              {output.executionTime && (
                <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                  Executed in {output.executionTime}ms
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
