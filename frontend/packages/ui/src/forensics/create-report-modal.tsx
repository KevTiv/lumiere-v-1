"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { calendarDayKey } from "../lib/calendar-dates"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogTitle } from "@/components/ui/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter, ModalStack } from "@lumiere/ui/components/erp-modal"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  FileText,
  Plus,
  X,
  Lightbulb,
} from "lucide-react"
import type { ForensicReport, IncidentCategory, IncidentSeverity } from "@/lib/forensic-report-types"
import { incidentCategories, severityConfig, reportTemplates } from "@/lib/forensic-report-types"
import { DatePicker } from "@/components/ui/date-picker"

interface CreateReportModalProps {
  open: boolean
  onClose: () => void
  onSubmit: (data: Partial<ForensicReport>) => void
}

export function CreateReportModal({ open, onClose, onSubmit }: CreateReportModalProps) {
  const { t } = useTranslation()
  const [step, setStep] = useState<"template" | "details">("template")
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null)

  const [formData, setFormData] = useState<Partial<ForensicReport>>({
    title: "",
    summary: "",
    description: "",
    category: "other",
    severity: "medium",
    incidentDate: calendarDayKey(new Date()),
    reportedBy: "",
    assignedTo: "",
    department: "",
    tags: [],
    immediateActions: [],
  })

  const [newTag, setNewTag] = useState("")
  const [newAction, setNewAction] = useState("")

  const handleTemplateSelect = (templateId: string) => {
    const template = reportTemplates.find(t => t.id === templateId)
    if (template) {
      setSelectedTemplate(templateId)
      setFormData(prev => ({
        ...prev,
        category: template.category,
        severity: template.defaultSeverity,
      }))
    }
    setStep("details")
  }

  const handleSkipTemplate = () => {
    setSelectedTemplate(null)
    setStep("details")
  }

  const handleAddTag = () => {
    if (newTag.trim() && !formData.tags?.includes(newTag.trim())) {
      setFormData(prev => ({
        ...prev,
        tags: [...(prev.tags || []), newTag.trim()],
      }))
      setNewTag("")
    }
  }

  const handleRemoveTag = (tag: string) => {
    setFormData(prev => ({
      ...prev,
      tags: prev.tags?.filter(t => t !== tag) || [],
    }))
  }

  const handleAddAction = () => {
    if (newAction.trim()) {
      setFormData(prev => ({
        ...prev,
        immediateActions: [...(prev.immediateActions || []), newAction.trim()],
      }))
      setNewAction("")
    }
  }

  const handleRemoveAction = (action: string) => {
    setFormData(prev => ({
      ...prev,
      immediateActions: prev.immediateActions?.filter(a => a !== action) || [],
    }))
  }

  const handleSubmit = () => {
    onSubmit(formData)
    // Reset form
    setStep("template")
    setSelectedTemplate(null)
    setFormData({
      title: "",
      summary: "",
      description: "",
      category: "other",
      severity: "medium",
      incidentDate: calendarDayKey(new Date()),
      reportedBy: "",
      assignedTo: "",
      department: "",
      tags: [],
      immediateActions: [],
    })
  }

  const template = selectedTemplate ? reportTemplates.find(t => t.id === selectedTemplate) : null

  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <ErpModalContent size="form">
        <ErpModalHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="size-5 shrink-0 text-primary" />
            {step === "template" ? t("forensics.createModal.titleTemplate") : t("forensics.createModal.titleDetails")}
          </DialogTitle>
        </ErpModalHeader>

        <ErpModalBody className="@container">
          {step === "template" ? (
            <ModalStack>
              <div>
                <h3 className="text-sm font-semibold mb-1">{t("forensics.createModal.startFromTemplate")}</h3>
                <p className="text-sm text-muted-foreground mb-4">
                  {t("forensics.createModal.templateHint")}
                </p>
                <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
                  {reportTemplates.map((template) => {
                    const categoryConfig = incidentCategories[template.category]
                    return (
                      <button
                        type="button"
                        key={template.id}
                        onClick={() => handleTemplateSelect(template.id)}
                        className={cn(
                          "rounded-(--panel-radius) border border-border px-(--panel-padding) py-(--item-padding) text-left transition-colors",
                          "hover:border-primary/50 hover:bg-accent/50",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                            <FileText className="h-5 w-5 text-primary" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-sm">{template.name}</p>
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                              {template.description}
                            </p>
                            <Badge variant="secondary" className="mt-2 text-xs">
                              {categoryConfig.label}
                            </Badge>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t border-border" />
                </div>
 <div className="relative flex justify-center text-xs">
                  <span className="bg-background px-2 text-muted-foreground">{t("forensics.createModal.or")}</span>
                </div>
              </div>

              <Button variant="outline" className="w-full" onClick={handleSkipTemplate}>
                {t("forensics.createModal.startFromScratch")}
              </Button>
            </ModalStack>
          ) : (
            <ModalStack>
              {template && (
                <div className="mb-(--section-gap) rounded-(--panel-radius) border border-primary/20 bg-primary/5 p-(--panel-padding)">
                  <div className="flex items-center gap-2 text-sm">
                    <Lightbulb className="h-4 w-4 text-primary" />
                    <span className="font-medium">{t("forensics.createModal.usingTemplate", { name: template.name })}</span>
                  </div>
                </div>
              )}

              {/* Basic Info */}
              <div className="space-y-4">
                <div>
                  <Label htmlFor="title">{t("forensics.createModal.labelTitle")}</Label>
                  <Input
                    id="title"
                    placeholder={t("forensics.createModal.placeholderTitle")}
                    value={formData.title}
                    onChange={(e) => setFormData(prev => ({ ...prev, title: e.target.value }))}
                    className="mt-1.5"
                  />
                </div>

                <div>
                  <Label htmlFor="summary">{t("forensics.createModal.labelSummary")}</Label>
                  <Textarea
                    id="summary"
                    placeholder={t("forensics.createModal.placeholderSummary")}
                    value={formData.summary}
                    onChange={(e) => setFormData(prev => ({ ...prev, summary: e.target.value }))}
                    className="mt-1.5"
                    rows={2}
                  />
                </div>

                <div>
                  <Label htmlFor="description">{t("forensics.createModal.labelDescription")}</Label>
                  <Textarea
                    id="description"
                    placeholder={t("forensics.createModal.placeholderDescription")}
                    value={formData.description}
                    onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                    className="mt-1.5"
                    rows={4}
                  />
                </div>
              </div>

              {/* Classification */}
              <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @xl:grid-cols-3">
                <div>
                  <Label>{t("forensics.createModal.labelCategory")}</Label>
                  <Select
                    value={formData.category}
                    onValueChange={(value: IncidentCategory) => setFormData(prev => ({ ...prev, category: value }))}
                  >
                    <SelectTrigger className="mt-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(incidentCategories).map(([key, { label }]) => (
                        <SelectItem key={key} value={key}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label>{t("forensics.createModal.labelSeverity")}</Label>
                  <Select
                    value={formData.severity}
                    onValueChange={(value: IncidentSeverity) => setFormData(prev => ({ ...prev, severity: value }))}
                  >
                    <SelectTrigger className="mt-1.5">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(severityConfig).map(([key, { label }]) => (
                        <SelectItem key={key} value={key}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="incidentDate">{t("forensics.createModal.labelIncidentDate")}</Label>
                  <DatePicker
                    id="incidentDate"
                    value={formData.incidentDate?.split("T")[0] ?? ""}
                    onChange={(value) => setFormData(prev => ({ ...prev, incidentDate: value }))}
                    className="mt-1.5"
                  />
                </div>
              </div>

              {/* Assignment */}
              <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @xl:grid-cols-3">
                <div>
                  <Label htmlFor="reportedBy">{t("forensics.createModal.labelReportedBy")}</Label>
                  <Input
                    id="reportedBy"
                    placeholder={t("forensics.createModal.placeholderReportedBy")}
                    value={formData.reportedBy}
                    onChange={(e) => setFormData(prev => ({ ...prev, reportedBy: e.target.value }))}
                    className="mt-1.5"
                  />
                </div>

                <div>
                  <Label htmlFor="assignedTo">{t("forensics.createModal.labelAssignTo")}</Label>
                  <Input
                    id="assignedTo"
                    placeholder={t("forensics.createModal.placeholderAssignTo")}
                    value={formData.assignedTo}
                    onChange={(e) => setFormData(prev => ({ ...prev, assignedTo: e.target.value }))}
                    className="mt-1.5"
                  />
                </div>

                <div>
                  <Label htmlFor="department">{t("forensics.createModal.labelDepartment")}</Label>
                  <Input
                    id="department"
                    placeholder={t("forensics.createModal.placeholderDepartment")}
                    value={formData.department}
                    onChange={(e) => setFormData(prev => ({ ...prev, department: e.target.value }))}
                    className="mt-1.5"
                  />
                </div>
              </div>

              {/* Tags */}
              <div>
                <Label>{t("forensics.createModal.labelTags")}</Label>
                <div className="flex items-center gap-2 mt-1.5">
                  <Input
                    placeholder={t("forensics.createModal.placeholderTag")}
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    className="flex-1"
                  />
                  <Button type="button" variant="secondary" size="icon" onClick={handleAddTag}>
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
                {formData.tags && formData.tags.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {formData.tags.map((tag) => (
                      <Badge key={tag} variant="secondary" className="gap-1">
                        {tag}
                        <button type="button" onClick={() => handleRemoveTag(tag)} className="ml-1 rounded-xs hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <X className="size-3.5" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
                {template && (
                  <p className="text-xs text-muted-foreground mt-2">
                    {t("forensics.createModal.suggestedTags", { tags: template.suggestedActions.slice(0, 3).join(", ") })}
                  </p>
                )}
              </div>

              {/* Immediate Actions */}
              <div>
                <Label>{t("forensics.createModal.labelImmediateActions")}</Label>
                <div className="flex items-center gap-2 mt-1.5">
                  <Input
                    placeholder={t("forensics.createModal.placeholderAction")}
                    value={newAction}
                    onChange={(e) => setNewAction(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddAction();
                      }
                    }}
                    className="flex-1"
                  />
                  <Button type="button" variant="secondary" size="icon" onClick={handleAddAction}>
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
                {formData.immediateActions && formData.immediateActions.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {formData.immediateActions.map((action, idx) => (
                      <li key={Number(idx)} className="flex items-center gap-2 text-sm bg-muted px-3 py-2 rounded-(--panel-radius)">
                        <span className="flex-1">{action}</span>
                        <button type="button" onClick={() => handleRemoveAction(action)} className="rounded-xs text-muted-foreground hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <X className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {template && (
                  <div className="mt-2">
                    <p className="text-xs text-muted-foreground mb-1">{t("forensics.createModal.suggestedActions")}</p>
                    <div className="flex flex-wrap gap-1">
                      {template.suggestedActions.map((action, idx) => (
                        <button
                          key={Number(idx)}
                          type="button"
                          onClick={() => {
                            if (!formData.immediateActions?.includes(action)) {
                              setFormData(prev => ({
                                ...prev,
                                immediateActions: [...(prev.immediateActions || []), action],
                              }))
                            }
                          }}
                          className="rounded bg-primary/10 px-2 py-1 text-xs text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          + {action}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </ModalStack>
          )}
        </ErpModalBody>

        <ErpModalFooter>
          {step === "details" && (
            <Button variant="ghost" onClick={() => setStep("template")}>
              {t("forensics.createModal.back")}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {t("forensics.createModal.cancel")}
          </Button>
          {step === "details" && (
            <Button
              onClick={handleSubmit}
              disabled={!formData.title || !formData.summary}
            >
              {t("forensics.createModal.createReport")}
            </Button>
          )}
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}
