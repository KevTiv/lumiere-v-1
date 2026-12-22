"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { ChangesetInsights } from "../components/changeset-insights"
import { canStage, type Group, type PreviewScope } from "./changeset-review/model"
import { SavedChangeset } from "./changeset-review/saved-changeset"
import { importTaskHref } from "./import-task-navigation"
import type { ChatReviewAccess } from "./import-task-status"

const messages = {
  denied: [
    "Ask the task owner or an administrator for review access.",
    "Demandez l’accès au responsable de la tâche ou à un administrateur.",
    "Saba nyir’igikorwa cyangwa umuyobozi uburenganzira bwo kugenzura.",
    "Omba ruhusa ya kukagua kutoka kwa mwenye jukumu au msimamizi.",
  ],
  coverage: [
    "Check verified sales for this import",
    "Vérifier les ventes confirmées de cet import",
    "Genzura ibyagurishijwe byemejwe muri iyi dosiye",
    "Kagua mauzo yaliyothibitishwa ya faili hili",
  ],
  resume: [
    "Continue this review in Data import",
    "Poursuivre la vérification dans Import de données",
    "Komeza kugenzura aho winjiza amakuru",
    "Endelea kukagua katika uingizaji wa data",
  ],
  effect: [
    "Compare the original and proposed values, then check the impact before approving.",
    "Comparez les valeurs et vérifiez l’impact avant d’approuver.",
    "Gereranya ibyariho n’ibisabwa mbere yo kwemeza.",
    "Linganisha thamani na matokeo kabla ya kuidhinisha.",
  ],
  link: [
    "Check the date, currency and total. If they agree, stage the link to the posted entry.",
    "Vérifiez la date, la devise et le total. S’ils concordent, sélectionnez le lien vers l’écriture comptabilisée.",
    "Genzura itariki, ifaranga n’igiteranyo. Nibihura, hitamo guhuza n’inyandiko yemejwe.",
    "Kagua tarehe, sarafu na jumla. Zikilingana, chagua kiungo cha rekodi iliyothibitishwa.",
  ],
  duplicate: [
    "Compare dates and original receipts. Exclude only a confirmed duplicate.",
    "Comparez les dates et les reçus d’origine. Écartez uniquement un doublon confirmé.",
    "Gereranya amatariki n’inyemezabwishyu. Kuramo gusa ibyemejwe ko byisubiramo.",
    "Linganisha tarehe na risiti asili. Ondoa marudio yaliyothibitishwa pekee.",
  ],
  product: [
    "Confirm the product in the catalog before linking sales. A similar name alone is insufficient.",
    "Confirmez le produit dans le catalogue avant de lier les ventes. Un nom similaire ne suffit pas.",
    "Banza wemeze igicuruzwa mu rutonde. Izina risa n’irindi ntirihagije.",
    "Thibitisha bidhaa kwenye katalogi kabla ya kuunganisha mauzo. Jina linalofanana halitoshi.",
  ],
  accountant: [
    "Leave this group pending. Ask an accountant to reconcile the report with the posted entry.",
    "Laissez ce groupe en attente. Demandez à un comptable de rapprocher le rapport et l’écriture comptabilisée.",
    "Reka iri tsinda ritegereze. Saba umucungamari kugereranya raporo n’inyandiko yemejwe.",
    "Acha kundi hili lisubiri. Mwombe mhasibu alinganishe ripoti na rekodi iliyothibitishwa.",
  ],
  local: [
    "Check who edited the ERP record before choosing which value to keep.",
    "Vérifiez qui a modifié la fiche ERP avant de choisir la valeur à conserver.",
    "Reba uwahinduye inyandiko ya ERP mbere yo guhitamo agaciro ugumana.",
    "Kagua aliyebadilisha rekodi ya ERP kabla ya kuchagua thamani ya kubaki nayo.",
  ],
  keep: [
    "Keep the existing record. No new entry is needed.",
    "Conservez l’enregistrement existant. Aucune nouvelle écriture n’est requise.",
    "Gumana inyandiko isanzwe. Nta yindi ikenewe.",
    "Hifadhi rekodi iliyopo. Hakuna rekodi mpya inayohitajika.",
  ],
  hold: [
    "Leave this group unstaged. Check the source or use the relevant ERP workflow.",
    "Ne sélectionnez pas ce groupe. Vérifiez la source ou utilisez la procédure ERP adaptée.",
    "Reka iri tsinda ritegereze. Genzura inkomoko cyangwa ukoreshe uburyo bwa ERP bubigenewe.",
    "Usichague kundi hili. Kagua chanzo au tumia utaratibu unaofaa wa ERP.",
  ],
} as const

// Advice is presentation only. The shared ERP card owns the selection and every action.
function suggestion(group: Group): keyof typeof messages {
  if (canStage(group)) return group.adapter === "journal" ? "link" : "effect"
  if (group.blocker === "already_verified") return "keep"
  if (group.blocker === "missing_product") return "product"
  if (group.blocker === "unverified_journal" || group.reason === "journal_mismatch")
    return "accountant"
  if (group.reason === "possible_duplicate" || group.reason === "period_overlap") return "duplicate"
  if (group.reason === "local_edit" || group.reason === "concurrent_edit") return "local"
  if (group.kind === "unchanged" && !group.blocker && !group.holds.length) return "keep"
  return "hold"
}

export function ChatChangesetCard({
  scope: { identity, organizationId, companyId },
  taskId,
  access,
  onHandoff,
}: {
  scope: Pick<PreviewScope, "identity" | "organizationId" | "companyId">
  taskId: string
  access: ChatReviewAccess
  onHandoff?: () => void
}) {
  const { i18n } = useTranslation()
  const [coverageOpen, setCoverageOpen] = useState(false)
  const locale = i18n?.language?.toLowerCase().split(/[-_]/)[0]
  const index = locale === "fr" ? 1 : locale === "rw" ? 2 : locale === "sw" ? 3 : 0
  if (!access.canReview)
    return (
      <p role="status" className="text-sm">
        {messages.denied[index]}
      </p>
    )

  const scope = { identity, organizationId, companyId }
  return (
    <div className="min-w-0 space-y-2 text-sm">
      <SavedChangeset
        scope={scope}
        taskId={taskId}
        reviewIds={access.reviewIds}
        grantRevision={access.grantRevision}
        producer="harness"
        onHandoff={access.canManage ? onHandoff : undefined}
        renderSuggestion={(group) => (
          <p className="text-sm text-muted-foreground">{messages[suggestion(group)][index]}</p>
        )}
      />
      <details onToggle={(event) => setCoverageOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer py-2">{messages.coverage[index]}</summary>
        {coverageOpen && <ChangesetInsights {...scope} taskId={taskId} surface="harness" />}
      </details>
      <a
        className="underline underline-offset-4"
        href={importTaskHref({ companyId, taskId, view: "decisions" })}
      >
        {messages.resume[index]}
      </a>
    </div>
  )
}
