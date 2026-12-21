"use client"

import { useState, useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import { cn } from "@/lib/utils"
import { severitySolidBarClass, statusSolidBarClass } from "@/lib/theme-colors"
import { Button } from "@/components/ui/button"
import { StatCard } from "@/components/ui/stat-card"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { WorkspaceTabsList as TabsList, WorkspaceTabsTrigger as TabsTrigger } from "../components/workspace-tabs"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Search,
  Plus,
  LayoutGrid,
  List,
  AlertTriangle,
  AlertCircle,
  Clock,
  FileText,
  BarChart3,
  Download,
} from "lucide-react"
import { downloadCsv } from "@/lib/export-csv"
import { forensicReportsToCsv } from "@/lib/ui-exports"
import { ReportCard } from "./report-card"
import { ReportDetailModal } from "./report-detail-modal"
import { CreateReportModal } from "./create-report-modal"
import type { ForensicReport, IncidentSeverity, IncidentStatus, IncidentCategory, ForensicAnalytics } from "@/lib/forensic-report-types"
import { sampleForensicReports, severityConfig, statusConfig, incidentCategories } from "@/lib/forensic-report-types"

const filterTriggerClass =
  "h-auto min-h-9 gap-1 px-2 text-left [&>span]:line-clamp-none [&>span]:whitespace-normal [&>span]:[overflow-wrap:anywhere] [&>svg]:shrink-0"

interface ForensicsViewProps {
  className?: string
}

export function ForensicsView({ className }: ForensicsViewProps) {
  const { t } = useTranslation()
  const [reports, setReports] = useState<ForensicReport[]>(sampleForensicReports)
  const [searchQuery, setSearchQuery] = useState("")
  const [selectedReport, setSelectedReport] = useState<ForensicReport | null>(null)
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid")
  const [filterStatus, setFilterStatus] = useState<string>("all")
  const [filterSeverity, setFilterSeverity] = useState<string>("all")
  const [filterCategory, setFilterCategory] = useState<string>("all")
  const [activeTab, setActiveTab] = useState("reports")

  // Computed analytics
  const analytics: ForensicAnalytics = useMemo(() => {
    const bySeverity = reports.reduce((acc, r) => {
      acc[r.severity] = (acc[r.severity] || 0) + 1
      return acc
    }, {} as Record<IncidentSeverity, number>)

    const byCategory = reports.reduce((acc, r) => {
      acc[r.category] = (acc[r.category] || 0) + 1
      return acc
    }, {} as Record<IncidentCategory, number>)

    const byStatus = reports.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1
      return acc
    }, {} as Record<IncidentStatus, number>)

    const byDepartment = reports.reduce((acc, r) => {
      acc[r.department] = (acc[r.department] || 0) + 1
      return acc
    }, {} as Record<string, number>)

    // Calculate average resolution time for resolved/closed reports
    const resolvedReports = reports.filter(r => r.resolvedDate)
    const avgResolutionTime = resolvedReports.length > 0
      ? resolvedReports.reduce((acc, r) => {
          const start = new Date(r.incidentDate).getTime()
          const end = new Date(r.resolvedDate!).getTime()
          return acc + (end - start) / (1000 * 60 * 60)
        }, 0) / resolvedReports.length
      : 0

    // Root cause frequency
    const rootCauseMap = new Map<string, number>()
    reports.forEach(r => {
      r.rootCauses.forEach(rc => {
        const key = rc.category
        rootCauseMap.set(key, (rootCauseMap.get(key) || 0) + 1)
      })
    })
    const topRootCauses = Array.from(rootCauseMap.entries())
      .map(([cause, count]) => ({ cause, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)

    return {
      totalReports: reports.length,
      openReports: reports.filter(r => r.status === "open" || r.status === "investigating").length,
      avgResolutionTime: Math.round(avgResolutionTime),
      bySeverity,
      byCategory,
      byStatus,
      byDepartment,
      trendsLastMonth: [],
      topRootCauses,
    }
  }, [reports])

  // Filtered reports
  const filteredReports = useMemo(() => {
    return reports.filter(report => {
      const matchesSearch = searchQuery === "" ||
        report.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        report.reportNumber.toLowerCase().includes(searchQuery.toLowerCase()) ||
        report.summary.toLowerCase().includes(searchQuery.toLowerCase()) ||
        report.tags.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()))

      const matchesStatus = filterStatus === "all" || report.status === filterStatus
      const matchesSeverity = filterSeverity === "all" || report.severity === filterSeverity
      const matchesCategory = filterCategory === "all" || report.category === filterCategory

      return matchesSearch && matchesStatus && matchesSeverity && matchesCategory
    })
  }, [reports, searchQuery, filterStatus, filterSeverity, filterCategory])

  const handleOpenReport = (report: ForensicReport) => {
    setSelectedReport(report)
    setIsDetailOpen(true)
  }

  const handleUpdateStatus = (reportId: string, status: ForensicReport["status"]) => {
    setReports(prev => prev.map(r => 
      r.id === reportId 
        ? { ...r, status, updatedAt: new Date().toISOString() }
        : r
    ))
    if (selectedReport?.id === reportId) {
      setSelectedReport(prev => prev ? { ...prev, status } : null)
    }
  }

  const handleCreateReport = (data: Partial<ForensicReport>) => {
    const newReport: ForensicReport = {
      id: `FR-${String(reports.length + 1).padStart(3, "0")}`,
      reportNumber: `INC-2024-${String(reports.length + 43).padStart(4, "0")}`,
      title: data.title || "New Incident Report",
      summary: data.summary || "",
      category: data.category || "other",
      severity: data.severity || "medium",
      status: "open",
      incidentDate: data.incidentDate || new Date().toISOString(),
      reportedDate: new Date().toISOString(),
      reportedBy: data.reportedBy || "Current User",
      assignedTo: data.assignedTo || "Unassigned",
      teamMembers: data.teamMembers || [],
      description: data.description || "",
      timeline: [],
      rootCauses: [],
      impact: {},
      immediateActions: data.immediateActions || [],
      correctiveActions: [],
      preventiveActions: [],
      lessonsLearned: [],
      attachments: [],
      tags: data.tags || [],
      department: data.department || "Operations",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    setReports(prev => [newReport, ...prev])
    setIsCreateOpen(false)
  }

  return (
    <div className={cn("@container/forensics min-w-0", className)}>
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t("forensics.view.title")}</h2>
          <p className="text-sm text-muted-foreground">
            {t("forensics.view.subtitle")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 [&>button]:px-2.5">
          <Button
            variant="outline"
            disabled={filteredReports.length === 0}
            onClick={() => downloadCsv("forensic-reports", forensicReportsToCsv(filteredReports))}
          >
            <Download className="size-4" />
            {t("forensics.view.exportCsv")}
          </Button>
          <Button onClick={() => setIsCreateOpen(true)}>
            <Plus className="size-4" />
            {t("forensics.view.newReport")}
          </Button>
        </div>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 @2xl/forensics:grid-cols-4">
        <StatCard label={t("forensics.view.totalReports")} value={analytics.totalReports} icon={FileText} />
        <StatCard label={t("forensics.view.openIssues")} value={analytics.openReports} icon={AlertCircle} tone="destructive" />
        <StatCard label={t("forensics.view.avgResolution")} value={`${analytics.avgResolutionTime}h`} icon={Clock} tone="info" />
        <StatCard label={t("forensics.view.critical")} value={analytics.bySeverity.critical || 0} icon={AlertTriangle} tone="warning" />
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0 flex-col">
        <TabsList className="mb-4">
          <TabsTrigger value="reports" className="gap-2">
            <FileText className="h-4 w-4" />
            {t("forensics.view.tabReports")}
          </TabsTrigger>
          <TabsTrigger value="analytics" className="gap-2">
            <BarChart3 className="h-4 w-4" />
            {t("forensics.view.tabAnalytics")}
          </TabsTrigger>
        </TabsList>

        {/* Reports Tab */}
        <TabsContent value="reports" className="mt-0 min-w-0">
          {/* Toolbar */}
          <div className="mb-4 grid min-w-0 grid-cols-2 items-center gap-2 @2xl/forensics:grid-cols-3 @5xl/forensics:grid-cols-[minmax(0,1fr)_10rem_10rem_12rem_auto]">
            <div className="relative col-span-full min-w-0 @2xl/forensics:col-span-2 @5xl/forensics:col-span-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                aria-label={t("forensics.view.searchPlaceholder")}
                placeholder={t("forensics.view.searchPlaceholder")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>

            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger aria-label={t("forensics.view.filterStatus")} className={filterTriggerClass}>
                <SelectValue placeholder={t("forensics.view.filterStatus")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("forensics.view.filterStatusAll")}</SelectItem>
                <SelectItem value="open">{t("forensics.view.filterStatusOpen")}</SelectItem>
                <SelectItem value="investigating">{t("forensics.view.filterStatusInvestigating")}</SelectItem>
                <SelectItem value="resolved">{t("forensics.view.filterStatusResolved")}</SelectItem>
                <SelectItem value="closed">{t("forensics.view.filterStatusClosed")}</SelectItem>
              </SelectContent>
            </Select>

            <Select value={filterSeverity} onValueChange={setFilterSeverity}>
              <SelectTrigger aria-label={t("forensics.view.filterSeverity")} className={filterTriggerClass}>
                <SelectValue placeholder={t("forensics.view.filterSeverity")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("forensics.view.filterSeverityAll")}</SelectItem>
                <SelectItem value="critical">{t("forensics.view.filterSeverityCritical")}</SelectItem>
                <SelectItem value="high">{t("forensics.view.filterSeverityHigh")}</SelectItem>
                <SelectItem value="medium">{t("forensics.view.filterSeverityMedium")}</SelectItem>
                <SelectItem value="low">{t("forensics.view.filterSeverityLow")}</SelectItem>
              </SelectContent>
            </Select>

            <Select value={filterCategory} onValueChange={setFilterCategory}>
              <SelectTrigger aria-label={t("forensics.view.filterCategory")} className={filterTriggerClass}>
                <SelectValue placeholder={t("forensics.view.filterCategory")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("forensics.view.filterCategoryAll")}</SelectItem>
                {Object.entries(incidentCategories).map(([key, { label }]) => (
                  <SelectItem key={key} value={key}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="flex items-center justify-self-end gap-1 @2xl/forensics:col-start-3 @2xl/forensics:row-start-1 @5xl/forensics:col-start-auto @5xl/forensics:row-start-auto">
              <Button
                variant={viewMode === "grid" ? "secondary" : "ghost"}
                size="icon"
                aria-label={t("common.entityView.gridView")}
                aria-pressed={viewMode === "grid"}
                onClick={() => setViewMode("grid")}
              >
                <LayoutGrid className="h-4 w-4" />
              </Button>
              <Button
                variant={viewMode === "list" ? "secondary" : "ghost"}
                size="icon"
                aria-label={t("common.entityView.listView")}
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
              >
                <List className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Reports Grid/List */}
          <div className="min-w-0">
            {filteredReports.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                <FileText className="h-12 w-12 mb-4 opacity-50" />
                <p className="text-lg font-medium">{t("forensics.view.noReportsFound")}</p>
                <p className="text-sm">{t("forensics.view.noReportsHint")}</p>
              </div>
            ) : viewMode === "grid" ? (
              <div className="grid grid-cols-1 gap-4 @2xl/forensics:grid-cols-2 @5xl/forensics:grid-cols-3">
                {filteredReports.map((report) => (
                  <ReportCard
                    key={report.id}
                    report={report}
                    onClick={() => handleOpenReport(report)}
                  />
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                {filteredReports.map((report) => (
                  <ReportCard
                    key={report.id}
                    report={report}
                    onClick={() => handleOpenReport(report)}
                    compact
                  />
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Analytics Tab */}
        <TabsContent value="analytics" className="flex-1 mt-0">
          <div className="grid gap-4 @2xl/forensics:grid-cols-2">
            {/* By Status */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{t("forensics.view.chartByStatus")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {(["open", "investigating", "resolved", "closed"] as IncidentStatus[]).map((status) => {
                    const count = analytics.byStatus[status] || 0
                    const percentage = analytics.totalReports > 0 ? (count / analytics.totalReports) * 100 : 0
                    const config = statusConfig[status]
                    return (
                      <div key={status} className="flex items-center gap-3">
                        <div className="w-24 text-sm capitalize">{config.label}</div>
                        <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all",
                              config.color in statusSolidBarClass
                                ? statusSolidBarClass[config.color as keyof typeof statusSolidBarClass]
                                : "bg-muted-foreground",
                            )}
                            style={{ width: `${percentage}%` }}
                          />
                        </div>
                        <div className="w-8 text-sm text-muted-foreground text-right">{count}</div>
                      </div>
                    )
                  })}
                </div>
              </CardContent>
            </Card>

            {/* By Severity */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{t("forensics.view.chartBySeverity")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {(["critical", "high", "medium", "low"] as IncidentSeverity[]).map((severity) => {
                    const count = analytics.bySeverity[severity] || 0
                    const percentage = analytics.totalReports > 0 ? (count / analytics.totalReports) * 100 : 0
                    const config = severityConfig[severity]
                    return (
                      <div key={severity} className="flex items-center gap-3">
                        <div className="w-24 text-sm capitalize">{config.label}</div>
                        <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                          <div
                            className={cn(
                              "h-full rounded-full transition-all",
                              config.color in severitySolidBarClass
                                ? severitySolidBarClass[config.color as keyof typeof severitySolidBarClass]
                                : "bg-muted-foreground",
                            )}
                            style={{ width: `${percentage}%` }}
                          />
                        </div>
                        <div className="w-8 text-sm text-muted-foreground text-right">{count}</div>
                      </div>
                    )
                  })}
                </div>
              </CardContent>
            </Card>

            {/* By Category */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{t("forensics.view.chartByCategory")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {Object.entries(analytics.byCategory)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 6)
                    .map(([category, count]) => {
                      const config = incidentCategories[category as IncidentCategory]
                      return (
                        <div key={category} className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm">{config?.label || category}</span>
                          <Badge variant="secondary">{count}</Badge>
                        </div>
                      )
                    })}
                </div>
              </CardContent>
            </Card>

            {/* Top Root Causes */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{t("forensics.view.chartTopRootCauses")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {analytics.topRootCauses.map(({ cause, count }) => (
                    <div key={cause} className="flex items-center justify-between">
                      <span className="text-sm capitalize">{cause}</span>
                      <Badge variant="secondary">{count}</Badge>
                    </div>
                  ))}
                  {analytics.topRootCauses.length === 0 && (
                    <p className="text-sm text-muted-foreground">{t("forensics.view.noRootCauses")}</p>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* By Department */}
            <Card className="col-span-full">
              <CardHeader>
                <CardTitle className="text-base">{t("forensics.view.chartByDepartment")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-4">
                  {Object.entries(analytics.byDepartment).map(([dept, count]) => (
                    <div key={dept} className="flex items-center gap-2 px-3 py-2 bg-muted rounded-lg">
                      <span className="text-sm font-medium">{dept}</span>
                      <Badge>{count}</Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* Modals */}
      <ReportDetailModal
        report={selectedReport}
        open={isDetailOpen}
        onClose={() => {
          setIsDetailOpen(false)
          setSelectedReport(null)
        }}
        onUpdateStatus={handleUpdateStatus}
      />

      <CreateReportModal
        open={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSubmit={handleCreateReport}
      />
    </div>
  )
}
