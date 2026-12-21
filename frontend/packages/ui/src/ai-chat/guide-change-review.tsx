import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff } from "../entity-views/history-field-diff"
import { Button } from "../components/button"

export function GuideChangeReview({
  before,
  after,
  beforeLabel,
  afterLabel,
  onAccept,
  onCancel,
  disabled,
}: {
  before: string
  after: string
  beforeLabel: string
  afterLabel: string
  onAccept?: () => void
  onCancel: () => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {onAccept && (
          <Button size="sm" disabled={disabled} onClick={onAccept}>
            {t("aiChat.output.apply")}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onCancel}>
          {t("aiChat.output.back")}
        </Button>
      </div>
      <HistoryFieldDiff
        beforeLabel={beforeLabel}
        afterLabel={afterLabel}
        fields={[
          {
            id: "markdown",
            label: t("aiChat.output.compare"),
            before: { kind: "value", value: before },
            after: { kind: "value", value: after },
          },
        ]}
      />
    </section>
  )
}
