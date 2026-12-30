"use client"

import type { JsonObject } from "@lumiere/api-client/json-object"

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "@lumiere/i18n"
import { AlertCircle, BookOpenCheck, Building2, CheckCircle2, Download, MessageSquarePlus, Search, ShieldX } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Badge } from "@lumiere/ui/components/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@lumiere/ui/components/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@lumiere/ui/components/empty"
import { Field, FieldGroup, FieldLabel } from "@lumiere/ui/components/field"
import { Input } from "@lumiere/ui/components/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { Textarea } from "@lumiere/ui/components/textarea"

import { companyRowsToSelectOptions } from "@/lib/form-lookup"
import { evidenceInspectionMatchesTarget, mapEvidenceInspection, type EvidenceInspectionView, type EvidenceTargetKind } from "./evidence-inspection"
import { EvidenceReviewQueuePanel } from "./evidence-review-queue-panel"
import { RagOutcomesPanel } from "./rag-outcomes-panel"
import { HarnessInspector } from "./harness-inspector"
import { availabilityLabel, claimKindLabel, evidenceMethodLabel, evidenceOutcomeLabel, evidenceStatusLabel, linkStateLabel, reviewTargetLabel, runStatusLabel } from "./enum-labels"
import { mapRunObservation, type RunObservationView } from "./run-observation"
import { RunUsageSummary } from "./run-observation-panel"
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

interface EvidenceReviewerPanelProps {
  companies: JsonObject[]
}

type RequestState<T = EvidenceInspectionView> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "denied"; message: string }
  | { status: "error"; message: string }
  | { status: "success"; data: T }

type LinkedRun = { run: RunObservationView; claimId: number | null }

type MutationState = { status: "idle" } | { status: "loading" } | { status: "success"; message: string } | { status: "error"; message: string }

const CHAT_SESSION_KEY = "lumiere:erp-ai-chat-session-key"

function parseIds(value: string): number[] | null {
  const parts = value.split(",").map((part) => part.trim()).filter(Boolean)
  const parsed = parts.map(Number)
  if (parts.length === 0 || parsed.some((id) => !Number.isSafeInteger(id) || id <= 0)) return null
  return [...new Set(parsed)]
}

export function EvidenceReviewerPanel({ companies }: EvidenceReviewerPanelProps) {
  const searchParams = useSearchParams()
  return <EvidenceReviewer
    key={JSON.stringify([searchParams.get("companyId"), searchParams.get("runId")])}
    companies={companies}
    searchParams={searchParams}
  />
}

function EvidenceReviewer({ companies, searchParams }: EvidenceReviewerPanelProps & { searchParams: ReturnType<typeof useSearchParams> }) {
  const { t } = useTranslation()
  const companyOptions = useMemo(() => companyRowsToSelectOptions(companies), [companies])
  const linkedRunId = parsePositiveId(searchParams.get("runId"))
  const [linkedCompanyId] = useState(() => {
    const requested = parsePositiveId(searchParams.get("companyId"))
    return requested !== null ? String(requested) : companyOptions[0]?.value ?? ""
  })
  const [companyId, setCompanyId] = useState(() =>
    linkedRunId !== null ? linkedCompanyId
      : companyOptions.find((option) => option.value === linkedCompanyId)?.value ?? companyOptions[0]?.value ?? "",
  )
  const showLinkedRun = linkedRunId !== null && parsePositiveId(linkedCompanyId) !== null && companyId === linkedCompanyId
  const [kind, setKind] = useState<EvidenceTargetKind>(()=>searchParams.get("kind")==="claim" ? "claim" : "decision")
  const [targetId, setTargetId] = useState(()=>{ const raw=searchParams.get("id"); return raw && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw)) ? raw : "" })
  const [nodeKey, setNodeKey] = useState("")
  const [request, setRequest] = useState<RequestState>({ status: "idle" })
  const [runRequest, setRunRequest] = useState<RequestState<LinkedRun>>({ status: "idle" })
  const [decisionTitle, setDecisionTitle] = useState("")
  const [captureOpen, setCaptureOpen] = useState(false)
  const decisionTitleInput = useRef<HTMLInputElement>(null)
  useEffect(() => { if (captureOpen) decisionTitleInput.current?.focus() }, [captureOpen])
  const [adoptedClaims, setAdoptedClaims] = useState("")
  const [decisionRationale, setDecisionRationale] = useState("")
  const [reviewOutcome, setReviewOutcome] = useState("accepted")
  const [reviewNote, setReviewNote] = useState("")
  const [mutation, setMutation] = useState<MutationState>({ status: "idle" })
  const captureEventRef = useRef<string | null>(null)
  const inspectionRequest = useRef(0)
  const inspectionController = useRef<AbortController | null>(null)
  useEffect(() => () => { inspectionRequest.current += 1; inspectionController.current?.abort() }, [])
  const isLoading = request.status === "loading"

  const changeTarget = (update: () => void) => {
    inspectionRequest.current += 1
    inspectionController.current?.abort()
    update()
    setRequest({ status: "idle" })
  }

  const loadInspection = async (
    override?: { kind: EvidenceTargetKind; id: number; nodeKey?: string; companyId?: number },
  ) => {
    const requestId = ++inspectionRequest.current
    inspectionController.current?.abort()
    const controller = new AbortController()
    inspectionController.current = controller
    const parsedCompanyId = override?.companyId ?? Number(companyId)
    const inspectKind = override?.kind ?? kind
    const parsedTargetId = override?.id ?? Number(targetId)
    const inspectNodeKey = (override ? override.nodeKey : nodeKey.trim()) ?? ""
    if (!Number.isSafeInteger(parsedCompanyId) || parsedCompanyId <= 0
      || !Number.isSafeInteger(parsedTargetId) || parsedTargetId <= 0) {
      setRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.chooseCompanyAndRecord") })
      return
    }
    if (inspectKind === "workflow_step" && !inspectNodeKey) {
      setRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.nodeKeyRequired") })
      return
    }

    setRequest({ status: "loading" })
    try {
      const response = await fetch("/api/ai/evidence/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: parsedCompanyId,
          kind: inspectKind,
          id: parsedTargetId,
          ...(inspectKind === "workflow_step" ? { nodeKey: inspectNodeKey } : {}),
        }),
        signal: controller.signal,
      })
      const payload = await response.json().catch(() => ({})) as JsonObject
      if (controller.signal.aborted || requestId !== inspectionRequest.current) return
      if (response.status === 401 || response.status === 403) {
        setRequest({
          status: "denied",
          message: typeof payload.error === "string" ? payload.error : t("aiHarness.evidenceReviewer.errors.reviewerRequired"),
        })
        return
      }
      if (!response.ok) {
        setRequest({
          status: "error",
          message: response.status === 404
            ? t("aiHarness.evidenceReviewer.errors.lineageNotFound")
            : t("aiHarness.evidenceReviewer.errors.inspectionLoadFailed"),
        })
        return
      }
      const mapped = mapEvidenceInspection(payload)
      if (!mapped || !evidenceInspectionMatchesTarget(mapped, { kind: inspectKind, id: parsedTargetId, nodeKey: inspectNodeKey })) {
        setRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.inspectionIncomplete") })
        return
      }
      setRequest({ status: "success", data: mapped })
    } catch {
      if (controller.signal.aborted || requestId !== inspectionRequest.current) return
      setRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.inspectionUnavailable") })
    }
  }

  useEffect(() => {
    const selectedCompanyId = parsePositiveId(linkedCompanyId)
    if (!showLinkedRun || linkedRunId === null || selectedCompanyId === null) return
    const controller = new AbortController()
    const initialInspection = inspectionRequest.current
    setRunRequest({ status: "loading" })
    void (async () => {
      try {
        const response = await fetch("/api/ai/evidence/runs/inspect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ companyId: selectedCompanyId, runId: linkedRunId, metadataOnly: true }),
          signal: controller.signal,
        })
        if (!response.ok) {
          if (controller.signal.aborted) return
          if (response.status === 401 || response.status === 403) {
            setRunRequest({ status: "denied", message: t("aiHarness.evidenceReviewer.errors.reviewerRequired") })
          } else {
            setRunRequest({ status: "error", message: response.status === 404
              ? t("aiHarness.runLifecycle.errors.runNotFound")
              : t("aiHarness.evidenceReviewer.errors.runInspectionLoadFailed") })
          }
          return
        }
        const payload = await response.json().catch(() => null) as JsonObject | null
        if (controller.signal.aborted) return
        const run = mapRunObservation(payload)
        if (!run || run.runId !== linkedRunId || !Array.isArray(payload?.claimIds)) {
          setRunRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.inspectionIncomplete") })
          return
        }
        // A failed legacy run is not proof of a specific verdict or a released claim.
        const claimId = run.status === "completed" && run.answerOutcome?.released !== false ? run.claimIds[0] ?? null : null
        setRunRequest({ status: "success", data: { run, claimId } })
        if (claimId === null || initialInspection !== inspectionRequest.current) return
        setKind("claim")
        setTargetId(String(claimId))
        setReviewOutcome("supported")
        await loadInspection({ kind: "claim", id: claimId, companyId: selectedCompanyId })
      } catch {
        if (!controller.signal.aborted) {
          setRunRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.runInspectionUnavailable") })
        }
      }
    })()
    return () => controller.abort()
    // Resolve the exact link, not drafts or translation changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedCompanyId, linkedRunId, showLinkedRun])

  const exportLinkedRun = async () => {
    const parsedCompanyId = parsePositiveId(linkedCompanyId)
    if (!showLinkedRun || linkedRunId === null || parsedCompanyId === null) return
    const response = await fetch("/api/ai/evidence/runs/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyId: parsedCompanyId, runId: linkedRunId }),
    })
    if (!response.ok) {
      setRequest({ status: "error", message: t("aiHarness.evidenceReviewer.errors.exportFailed") })
      return
    }
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `lumiere-run-${linkedRunId}-evidence.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  const inspect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void loadInspection()
  }

  const captureDecision = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsedCompanyId = Number(companyId)
    const claimIds = parseIds(adoptedClaims)
    const sessionRef = window.localStorage.getItem(CHAT_SESSION_KEY)
    if (!Number.isSafeInteger(parsedCompanyId) || parsedCompanyId <= 0 || !claimIds || !sessionRef
      || !decisionTitle.trim() || !decisionRationale.trim()) {
      setMutation({ status: "error", message: t("aiHarness.evidenceReviewer.errors.decisionFieldsRequired") })
      return
    }
    setMutation({ status: "loading" })
    try {
      const eventRef = captureEventRef.current ?? crypto.randomUUID()
      captureEventRef.current = eventRef
      const response = await fetch("/api/ai/evidence/decisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: parsedCompanyId,
          sessionRef,
          turnRef: null,
          eventRef,
          title: decisionTitle.trim(),
          adoptedClaimIds: claimIds,
          rationale: decisionRationale.trim(),
          supersedesDecisionId: null,
        }),
      })
      const payload = await response.json().catch(() => ({})) as JsonObject
      if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : t("aiHarness.evidenceReviewer.errors.decisionCaptureFailed"))
      const decisionId = Number(payload.decisionId)
      if (!Number.isSafeInteger(decisionId) || decisionId <= 0) throw new Error(t("aiHarness.evidenceReviewer.errors.decisionResponseIncomplete"))
      setKind("decision")
      setTargetId(String(decisionId))
      setDecisionTitle("")
      setAdoptedClaims("")
      setDecisionRationale("")
      captureEventRef.current = null
      setMutation({ status: "success", message: t("aiHarness.evidenceReviewer.decisionCaptured", { id: decisionId }) })
    } catch (error) {
      setMutation({ status: "error", message: error instanceof Error ? error.message : t("aiHarness.evidenceReviewer.errors.decisionCaptureFailed") })
    }
  }

  const review = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const parsedCompanyId = Number(companyId)
    const parsedTargetId = Number(targetId)
    if (!Number.isSafeInteger(parsedCompanyId) || parsedCompanyId <= 0 || !Number.isSafeInteger(parsedTargetId) || parsedTargetId <= 0) return
    if (request.status !== "success" || !evidenceInspectionMatchesTarget(request.data, { kind, id: parsedTargetId, nodeKey })) return
    setMutation({ status: "loading" })
    try {
      const response = await fetch("/api/ai/evidence/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId: parsedCompanyId, kind, id: parsedTargetId, outcome: reviewOutcome, note: reviewNote.trim() || null }),
      })
      const payload = await response.json().catch(() => ({})) as JsonObject
      if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : t("aiHarness.evidenceReviewer.errors.reviewFailed"))
      setReviewNote("")
      setMutation({ status: "success", message: t("aiHarness.evidenceReviewer.reviewRecorded", { kind: kind === "decision" ? t("aiHarness.evidenceReviewer.decision") : t("aiHarness.evidenceReviewer.claim") }) })
      await loadInspection()
    } catch (error) {
      setMutation({ status: "error", message: error instanceof Error ? error.message : t("aiHarness.evidenceReviewer.errors.reviewFailed") })
    }
  }

  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <BookOpenCheck />
          <h2 className="text-base font-semibold tracking-tight">{t("aiHarness.evidenceReviewer.title")}</h2>

        </div>
        <p className="text-sm text-muted-foreground">
          {t("aiHarness.ux.evidence.description", { defaultValue: "Choose a company, open an item from its review queue, and read the supporting evidence before recording your assessment." })}
        </p>
      </div>

      {showLinkedRun && runRequest.status === "loading" ? <Skeleton className="h-36 w-full" /> : null}
      {showLinkedRun && runRequest.status === "denied" ? (
        <Alert variant="destructive"><ShieldX /><AlertTitle>{t("aiHarness.evidenceReviewer.accessDenied")}</AlertTitle><AlertDescription>{runRequest.message}</AlertDescription></Alert>
      ) : null}
      {showLinkedRun && runRequest.status === "error" ? (
        <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("aiHarness.evidenceReviewer.inspectionUnavailable")}</AlertTitle><AlertDescription>{runRequest.message}</AlertDescription></Alert>
      ) : null}
      {showLinkedRun && runRequest.status === "success" ? (
        <LinkedRunSummary data={runRequest.data} onExport={() => void exportLinkedRun()} />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("aiHarness.ux.evidence.companyTitle", { defaultValue: "Choose what to review" })}</CardTitle>
          <CardDescription>{t("aiHarness.ux.evidence.queueFirst", { defaultValue: "The review queue shows the items available to you. Open an item to check its sources; opening it does not record a verdict." })}</CardDescription>
        </CardHeader>
        <CardContent>
              <Field>
                <FieldLabel htmlFor="evidence-company">{t("aiHarness.evidenceReviewer.company")}</FieldLabel>
                <Select
                  value={companyId}
                  onValueChange={(value) => changeTarget(() => {
                    captureEventRef.current = null
                    setCompanyId(value)
                    setTargetId("")
                    setRunRequest({ status: "idle" })
                    setAdoptedClaims("")
                    setMutation({ status: "idle" })
                  })}
                  disabled={companyOptions.length === 0 || isLoading || mutation.status === "loading"}
                >
                  <SelectTrigger id="evidence-company"><Building2 /><SelectValue placeholder={t("aiHarness.evidenceReviewer.companyPlaceholder")} /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {companyOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
        </CardContent>
      </Card>

      <RagOutcomesPanel key={`rag-outcomes-${companyId}`} companyId={companyId} />

      <EvidenceReviewQueuePanel
        key={companyId}
        companyId={companyId}
        onInspect={(target) => {
          setKind(target.kind)
          setReviewOutcome(target.kind === "decision" ? "accepted" : "supported")
          setReviewNote("")
          setTargetId(String(target.id))
          if (target.nodeKey) setNodeKey(target.nodeKey)
          void loadInspection(target)
        }}
      />

      <HarnessInspector title={t("aiHarness.inspector.evidenceLookup", { defaultValue: "Advanced: find evidence by identifier" })}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("aiHarness.evidenceReviewer.findLineage")}</CardTitle>
          <CardDescription>{t("aiHarness.evidenceReviewer.sessionIdentity")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ValidatedForm className="flex flex-col gap-(--section-gap)" onSubmit={inspect}>
            <FieldGroup className="grid grid-cols-1 gap-(--section-gap) md:grid-cols-3">

              <Field>
                <FieldLabel htmlFor="evidence-record-kind">{t("aiHarness.evidenceReviewer.recordType")}</FieldLabel>
                <Select
                  value={kind}
                  onValueChange={(value) => changeTarget(() => {
                    const nextKind = value as EvidenceTargetKind
                    setKind(nextKind)
                    setReviewOutcome(nextKind === "decision" ? "accepted" : "supported")
                  })}
                  disabled={isLoading}
                >
                  <SelectTrigger id="evidence-record-kind"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="decision">{t("aiHarness.evidenceReviewer.decision")}</SelectItem>
                      <SelectItem value="claim">{t("aiHarness.evidenceReviewer.claim")}</SelectItem>
                      <SelectItem value="workflow_step">{t("aiHarness.evidenceReviewer.workflowStep")}</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="evidence-target-id">{kind === "workflow_step" ? t("aiHarness.evidenceReviewer.workflowVersionId") : t("aiHarness.evidenceReviewer.recordId")}</FieldLabel>
                <Input
                  id="evidence-target-id"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={targetId}
                  disabled={isLoading}
                  onChange={(event) => changeTarget(() => setTargetId(event.target.value))}
                />
              </Field>
              {kind === "workflow_step" ? (
                <Field>
                  <FieldLabel htmlFor="evidence-node-key">{t("aiHarness.evidenceReviewer.stepNodeKey")}</FieldLabel>
                  <Input
                    id="evidence-node-key"
                    maxLength={128}
                    value={nodeKey}
                    disabled={isLoading}
                    onChange={(event) => changeTarget(() => setNodeKey(event.target.value))}
                  />
                </Field>
              ) : null}
            </FieldGroup>
            <Button type="submit" disabled={isLoading || !companyId || !targetId || (kind === "workflow_step" && !nodeKey.trim())}>
              <Search data-icon="inline-start" /> {t("aiHarness.evidenceReviewer.inspectLineage")}
            </Button>
          </ValidatedForm>
        </CardContent>
      </Card>
      </HarnessInspector>

      <HarnessInspector open={captureOpen} onOpenChange={setCaptureOpen} title={t("aiHarness.inspector.proposeDecision", { defaultValue: "Advanced: propose a decision from claim references" })}>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("aiHarness.evidenceReviewer.captureDecisionTitle")}</CardTitle>
          <CardDescription>{t("aiHarness.evidenceReviewer.captureDecisionDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ValidatedForm className="flex flex-col gap-(--section-gap)" onSubmit={captureDecision}>
            <FieldGroup className="grid grid-cols-1 gap-(--section-gap) md:grid-cols-2">
              <Field><FieldLabel htmlFor="decision-title">{t("aiHarness.evidenceReviewer.decisionTitle")}</FieldLabel><Input ref={decisionTitleInput} id="decision-title" maxLength={512} value={decisionTitle} onChange={(event) => { captureEventRef.current = null; setDecisionTitle(event.target.value) }} /></Field>
              <Field><FieldLabel htmlFor="adopted-claims">{t("aiHarness.evidenceReviewer.adoptedClaimIds")}</FieldLabel><Input id="adopted-claims" inputMode="numeric" placeholder={t("aiHarness.evidenceReviewer.adoptedClaimIdsPlaceholder")} value={adoptedClaims} onChange={(event) => { captureEventRef.current = null; setAdoptedClaims(event.target.value) }} /></Field>
            </FieldGroup>
            <Field><FieldLabel htmlFor="decision-rationale">{t("aiHarness.evidenceReviewer.observableRationale")}</FieldLabel><Textarea variant="plain" id="decision-rationale" maxLength={2000} value={decisionRationale} onChange={(event) => { captureEventRef.current = null; setDecisionRationale(event.target.value) }} /></Field>
            <Button type="submit" disabled={mutation.status === "loading" || !companyId}><MessageSquarePlus data-icon="inline-start" /> {t("aiHarness.evidenceReviewer.captureProposedDecision")}</Button>
          </ValidatedForm>
        </CardContent>
      </Card>
      </HarnessInspector>

      {mutation.status === "success" ? <Alert><CheckCircle2 /><AlertTitle>{t("aiHarness.evidenceReviewer.saved")}</AlertTitle><AlertDescription>{mutation.message}</AlertDescription></Alert> : null}
      {mutation.status === "error" ? <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("aiHarness.evidenceReviewer.mutationRejected")}</AlertTitle><AlertDescription>{mutation.message}</AlertDescription></Alert> : null}



      {request.status === "idle" && !showLinkedRun ? <EmptyReviewerState /> : null}
      {request.status === "loading" ? <ReviewerSkeleton /> : null}
      {request.status === "denied" ? (
        <Alert variant="destructive"><ShieldX /><AlertTitle>{t("aiHarness.evidenceReviewer.accessDenied")}</AlertTitle><AlertDescription>{request.message}</AlertDescription></Alert>
      ) : null}
      {request.status === "error" ? (
        <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("aiHarness.evidenceReviewer.inspectionUnavailable")}</AlertTitle><AlertDescription>{request.message}</AlertDescription></Alert>
      ) : null}
      {request.status === "success" ? <>
        <p className="text-sm leading-6 text-muted-foreground">{t("aiHarness.ux.evidence.nextStep", { defaultValue: "Read the statements and their supporting sources below before recording a review. Missing or unavailable evidence should be resolved before you accept a decision." })}</p>
        <InspectionResult inspection={request.data} />
        {request.data.targetKind === "claim" ? <Button type="button" variant="outline" className="self-start whitespace-normal text-left" onClick={() => {
          const claimId = String(request.data.targetId)
          setAdoptedClaims((previous) => [...new Set([...previous.split(",").map((id) => id.trim()).filter(Boolean), claimId])].join(", "))
          captureEventRef.current = null
          setCaptureOpen(true)
        }}>{t("aiHarness.ux.evidence.useClaim", { defaultValue: "Use this claim in a proposed decision" })}</Button> : null}
      </> : null}
      {request.status === "success" && kind !== "workflow_step" ? (
        <Card>
          <CardHeader><CardTitle className="text-base">{t("aiHarness.evidenceReviewer.recordVerdict")}</CardTitle><CardDescription>{t("aiHarness.evidenceReviewer.recordVerdictDescription")}</CardDescription></CardHeader>
          <CardContent>
            <ValidatedForm className="flex flex-col gap-(--section-gap)" onSubmit={review}>
              <FieldGroup className="grid grid-cols-1 gap-(--section-gap) md:grid-cols-2">
                <Field><FieldLabel>{t("aiHarness.evidenceReviewer.outcome")}</FieldLabel><Select value={reviewOutcome} onValueChange={setReviewOutcome}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{kind === "decision" ? <><SelectItem value="accepted">{t("aiHarness.evidenceReviewer.accepted")}</SelectItem><SelectItem value="rejected">{t("aiHarness.evidenceReviewer.rejected")}</SelectItem></> : <><SelectItem value="supported">{t("aiHarness.evidenceReviewer.supported")}</SelectItem><SelectItem value="qualified">{t("aiHarness.evidenceReviewer.qualified")}</SelectItem><SelectItem value="unsupported">{t("aiHarness.evidenceReviewer.unsupported")}</SelectItem></>}</SelectGroup></SelectContent></Select></Field>
                <Field><FieldLabel htmlFor="review-note">{t("aiHarness.evidenceReviewer.reviewNote")}</FieldLabel><Textarea id="review-note" maxLength={2000} value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} /></Field>
              </FieldGroup>
              <Button type="submit" disabled={mutation.status === "loading"}><BookOpenCheck data-icon="inline-start" /> {t("aiHarness.evidenceReviewer.recordReview")}</Button>
            </ValidatedForm>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

function parsePositiveId(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

function LinkedRunSummary({ data: { run, claimId }, onExport }: { data: LinkedRun; onExport: () => void }) {
  const { t } = useTranslation()
  const outcome = run.answerOutcome
  const withheld = outcome?.released === false
  const reason = outcome?.withholdReason
  const repairs = outcome?.repairAttempts
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">{t("aiHarness.runLifecycle.runNumber", { id: run.runId })}</CardTitle>
          <Badge variant="outline">{runStatusLabel(t, run.status)}</Badge>
          {reason ? <Badge variant="outline">{t("aiHarness.evidenceReviewer.run.verificationBlocked")}</Badge> : null}
        </div>
        {withheld ? <CardDescription>{t("aiHarness.evidenceReviewer.run.answerWithheld")}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-sm">
        {reason ? <p>{t("aiHarness.evidenceReviewer.run.reason", { reason: t(`aiHarness.ragOutcomes.reasons.${reason}`) })}</p> : null}
        {!reason && (withheld || (!outcome && run.status === "failed")) ? <p>{t("aiHarness.evidenceReviewer.run.reasonUnavailable")}</p> : null}
        {!withheld && claimId === null ? <p>{t("aiHarness.evidenceReviewer.run.noPublishedClaims")}</p> : null}
        {repairs != null && repairs > 0 ? <p>{t("aiHarness.evidenceReviewer.run.repairAttempts", { count: repairs })}</p> : null}
        {run.tokensUsed !== null ? <p>{t("aiHarness.runLifecycle.tokenCount", { count: run.tokensUsed })}</p> : null}
        <RunUsageSummary economics={run.economics} />
        <Button type="button" variant="outline" className="mt-2 self-start" onClick={onExport}>
          <Download data-icon="inline-start" /> {t("aiHarness.evidenceReviewer.exportRun", { id: run.runId })}
        </Button>
      </CardContent>
    </Card>
  )
}

function EmptyReviewerState() {
  const { t } = useTranslation()
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{t("aiHarness.evidenceReviewer.noEvidenceSelected")}</EmptyTitle>
        <EmptyDescription>
          {t("aiHarness.ux.evidence.empty", { defaultValue: "Open a claim, decision or workflow step from the review queue. If you already have its identifier, use the advanced lookup." })}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

function ReviewerSkeleton() {
  return <div className="flex flex-col gap-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-48 w-full" /><Skeleton className="h-40 w-full" /></div>
}

function InspectionResult({ inspection }: { inspection: EvidenceInspectionView }) {
  const { t } = useTranslation()
  const hasLineage = inspection.decisions.length + inspection.claims.length + inspection.passages.length + inspection.sources.length > 0
  if (!hasLineage) {
    return <Alert><AlertCircle /><AlertTitle>{t("aiHarness.evidenceReviewer.noLineageRecords")}</AlertTitle><AlertDescription>{t("aiHarness.evidenceReviewer.noLineageDescription")}</AlertDescription></Alert>
  }

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">{reviewTargetLabel(t, inspection.targetKind)} #{inspection.targetId}</CardTitle>
            <Badge variant={inspection.lineagePasses ? "default" : "destructive"}>{inspection.lineagePasses ? t("aiHarness.evidenceReviewer.lineagePasses") : t("aiHarness.evidenceReviewer.reviewRequired")}</Badge>
          </div>
        </CardHeader>
        {inspection.findings.length > 0 ? <CardContent><ul className="flex list-disc flex-col gap-1 pl-5 text-sm">{inspection.findings.map((finding, index) => <li key={`${finding.code}-${index}`}>{finding.message}</li>)}</ul></CardContent> : null}
      </Card>

      <HarnessInspector title={t("aiHarness.inspector.lineage", { defaultValue: "Technical inspector: evidence lineage" })}>
        <p className="text-sm">{reviewTargetLabel(t, inspection.targetKind)} <code>#{inspection.targetId}</code></p>
        {inspection.findings.map((finding, index) => <p key={`${finding.code}-${index}`} className="text-sm"><code>{finding.code || finding.severity}</code>{" "}{finding.message}</p>)}
        {inspection.revisions.length > 0 ? <Card>
          <CardHeader><CardTitle className="text-base">{t("aiHarness.evidenceReviewer.stepRevisions")}</CardTitle><CardDescription>{t("aiHarness.evidenceReviewer.stepRevisionsDescription")}</CardDescription></CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-1 text-sm">
              {inspection.revisions.map((revision) => (
                <li key={revision.id} data-testid={`inspection-revision-${revision.id}`}>
                  v{revision.version} · {revision.artifactRef} · {revision.componentKey} · {linkStateLabel(t, revision.linkState)} · {evidenceStatusLabel(t, revision.status)}
                  {revision.parentComponentId ? t("aiHarness.evidenceReviewer.fromRevision", { id: revision.parentComponentId }) : t("aiHarness.evidenceReviewer.originalRevision")}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card> : null}
      </HarnessInspector>

      {inspection.decisions.map((decision) => (
        <Card key={decision.id}><CardHeader><CardTitle className="text-base">{t("aiHarness.evidenceReviewer.decisionHeading", { id: decision.id, title: decision.title || t("aiHarness.evidenceReviewer.untitledDecision") })}</CardTitle><CardDescription>{evidenceStatusLabel(t, decision.status)}</CardDescription></CardHeader><CardContent className="text-sm leading-relaxed">{decision.rationale || t("aiHarness.evidenceReviewer.noRationale")}</CardContent></Card>
      ))}

      {inspection.claims.map((claim) => (
        <Card key={claim.id}><CardHeader><CardTitle className="text-base">{t("aiHarness.evidenceReviewer.claimHeading", { id: claim.id })}</CardTitle><CardDescription>{claimKindLabel(t, claim.kind)} · {evidenceMethodLabel(t, claim.verificationMethod)} · {evidenceOutcomeLabel(t, claim.verificationOutcome)}{claim.reviewerUid ? t("aiHarness.evidenceReviewer.reviewedBy", { reviewer: `${claim.reviewerUid.slice(0, 8)}…` }) : ""}</CardDescription></CardHeader><CardContent className="text-sm leading-relaxed">{claim.statement}</CardContent></Card>
      ))}

      <div className="grid grid-cols-1 gap-(--section-gap) lg:grid-cols-2">
        {inspection.passages.map((passage) => (
          <Card key={passage.id}><CardHeader><CardTitle className="text-base">{t("aiHarness.evidenceReviewer.passageHeading", { id: passage.id })}</CardTitle><CardDescription>{availabilityLabel(t, passage.availability)}{passage.coordinates.length > 0 ? ` · ${passage.coordinates.join(", ")}` : ""}</CardDescription></CardHeader><CardContent><p className="whitespace-pre-wrap text-sm leading-relaxed">{passage.excerpt ?? t("aiHarness.evidenceReviewer.excerptUnavailable")}{passage.excerptTruncated ? " …" : ""}</p></CardContent></Card>
        ))}
        {inspection.sources.map((source) => (
          <Card key={source.id}><CardHeader><CardTitle className="text-base">{t("aiHarness.evidenceReviewer.sourceHeading", { id: source.id })}</CardTitle><CardDescription>{source.outOfScope ? t("aiHarness.evidenceReviewer.outOfScope") : source.scope ?? t("aiHarness.evidenceReviewer.scopeUnknown")}</CardDescription></CardHeader><CardContent className="flex flex-col gap-1 text-sm">{source.outOfScope ? <p className="text-muted-foreground">{t("aiHarness.evidenceReviewer.sourceMetadataHidden")}</p> : <><p className="font-medium">{source.title ?? t("aiHarness.evidenceReviewer.untitledSource")}</p><p className="text-muted-foreground">{source.authors.length > 0 ? source.authors.join(", ") : source.authorAttribution === "unknown" ? t("aiHarness.evidenceReviewer.authorUnknown") : t("aiHarness.evidenceReviewer.noAuthor")}</p></>}</CardContent></Card>
        ))}
      </div>
    </div>
  )
}
