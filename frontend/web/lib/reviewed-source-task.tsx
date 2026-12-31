"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useDocuments } from "@lumiere/query-hooks/hooks/documents"
import { Button } from "@/components/ui/button"
import { apiFetch } from "./api-fetch"
import type { ReviewDetail } from "./import-review-model"
import { importTaskHref } from "./import-task-navigation"
import { connectionTaskId, reviewedSources } from "./reviewed-source"
import { OptionSelect } from "@lumiere/ui/components/option-select"

const labels = {
  open: [
    "Open saved comparison",
    "Ouvrir la comparaison enregistrée",
    "Fungura igereranya ryabitswe",
    "Fungua ulinganisho uliohifadhiwa",
  ],
  connect: [
    "Connect reviewed source",
    "Relier la source vérifiée",
    "Huza inkomoko yagenzuwe",
    "Unganisha chanzo kilichokaguliwa",
  ],
  choose: [
    "Select the original CSV",
    "Sélectionner le CSV original",
    "Hitamo CSV y’umwimerere",
    "Chagua CSV asili",
  ],
  missing: [
    "No matching CSV version is available in Documents. Check the original file and your access.",
    "Aucun CSV correspondant dans Documents. Vérifiez le fichier et vos droits.",
    "Nta CSV ihuye na yo mu nyandiko. Genzura dosiye n’uburenganzira bwawe.",
    "Hakuna CSV inayolingana kwenye hati. Kagua faili na ruhusa yako.",
  ],
  explain: [
    "Reuse these decisions and save the selected originals for comparison. No business records will change.",
    "Réutilisez ces décisions et conservez les originaux pour comparaison. Aucune opération métier ne sera modifiée.",
    "Koresha ibyemezo byabitswe n’amadosiye y’umwimerere mu kugereranya. Nta nyandiko z’ubucuruzi zihinduka.",
    "Tumia maamuzi haya na hifadhi faili asili kwa ulinganisho. Rekodi za biashara hazitabadilika.",
  ],
  save: [
    "Save for comparison",
    "Enregistrer pour comparer",
    "Bika kugira ngo ugereranye",
    "Hifadhi kwa ulinganisho",
  ],
  error: [
    "Could not connect. Refresh the review and check the document version or saved task access.",
    "Échec de la liaison. Actualisez la vérification et contrôlez la version ou l’accès à la tâche.",
    "Guhuza byanze. Ongera ufungure igenzura urebe verisiyo n’uburenganzira.",
    "Haiwezi kuunganisha. Pakia ukaguzi upya na ukague toleo la hati na ruhusa ya kazi.",
  ],
}

type Props = {
  detail: ReviewDetail
  organizationId: number
  companyId: number
  disabled: boolean
}

export function ReviewedSourceTask(props: Props) {
  const { detail, companyId, disabled } = props
  const { i18n } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [saved, setSaved] = useState<string>()
  const locale = i18n?.language?.toLowerCase().split(/[-_]/)[0]
  const index = locale === "fr" ? 1 : locale === "rw" ? 2 : locale === "sw" ? 3 : 0
  const label = (id: keyof typeof labels) => labels[id][index]
  const taskId = saved ?? detail.comparisonTaskId
  if (taskId && /^[a-f0-9]{32}$/.test(taskId)) {
    return (
      <a
        className="text-sm underline"
        href={importTaskHref({
          companyId,
          taskId,
          view: "decisions",
          reviewId: detail.id,
        })}
      >
        {label("open")}
      </a>
    )
  }
  return (
    <section className="grid gap-3 text-sm">
      <Button
        type="button"
        className="w-fit"
        variant="outline"
        aria-expanded={expanded}
        disabled={disabled}
        onClick={() => setExpanded(!expanded)}
      >
        {label("connect")}
      </Button>
      {expanded && <SourcePicker {...props} label={label} onSaved={setSaved} />}
    </section>
  )
}

function SourcePicker({
  detail,
  organizationId,
  companyId,
  disabled,
  label,
  onSaved,
}: Props & {
  label: (id: keyof typeof labels) => string
  onSaved: (id: string) => void
}) {
  const { t } = useTranslation()
  const query = useDocuments(BigInt(organizationId))
  const [selected, setSelected] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const sources = reviewedSources(
    { organizationId: BigInt(organizationId), companyId: BigInt(companyId) },
    detail.items.map((item) => item.source.source),
    query.data ?? [],
  )
  if (query.isLoading) return <p role="status">{t("common.loading")}</p>
  if (query.isError || !sources.length || sources.some((source) => !source.choices.length))
    return <p role="status">{label("missing")}</p>
  const documents = sources.flatMap(({ key, choices }) =>
    choices.filter((choice) => choice.documentId + ":" + choice.versionId === selected[key]),
  )
  const ready = !disabled && !busy && documents.length === sources.length
  async function save() {
    if (!ready) return
    setBusy(true)
    setFailed(false)
    try {
      const response = await apiFetch("/api/import-reviews/" + detail.id + "/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId,
          documents,
          revisions: detail.items.map(({ id, revision }) => ({ itemId: id, revision })),
        }),
      })
      const id = response.ok && connectionTaskId(await response.json(), companyId, detail.id)
      if (id) onSaved(id)
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-3 rounded-(--panel-radius) border p-(--panel-padding)">
      <p>{label("explain")}</p>
      {sources.map(({ key, file, choices }) => (
        <label key={key} className="grid min-w-0 gap-1 break-all">
          {file}
          <OptionSelect
            disabled={busy || disabled}
            value={selected[key] ?? ""}
            onValueChange={(value) => {
              setSelected({ ...selected, [key]: value })
              setFailed(false)
            }}
          >
            <option value="">{label("choose")}</option>
            {choices.map(({ documentId, versionId }) => (
              <option key={documentId} value={documentId + ":" + versionId}>
                #{documentId} · v{versionId}
              </option>
            ))}
          </OptionSelect>
        </label>
      ))}
      <Button type="button" className="w-fit" disabled={!ready} onClick={save}>
        {label("save")}
      </Button>
      {failed && <p role="alert">{label("error")}</p>}
    </div>
  )
}
