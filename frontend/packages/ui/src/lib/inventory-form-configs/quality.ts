import type { TFunction } from "i18next"
import type { FormConfig } from "../form-types"
import { emptySelect } from "./shared"

export const newQualityCheckForm = (t: TFunction): FormConfig => ({
  id: "new-quality-check",
  submitLabel: t("inventory.forms.actions.newQualityCheck", { defaultValue: "Create quality check" }),
  title: t("inventory.forms.newQualityCheck.title"),
  description: t("inventory.forms.newQualityCheck.description"),
  sections: [
    {
      id: "check-main",
      title: t("inventory.forms.newQualityCheck.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("inventory.forms.newQualityCheck.fields.name"),
          placeholder: t("inventory.forms.newQualityCheck.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("inventory.forms.newQualityCheck.fields.productId"),
          placeholder: t("inventory.forms.newQualityCheck.fields.productPlaceholder"),
          required: true,
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "pointId",
          name: "pointId",
          type: "select",
          label: t("inventory.forms.newQualityCheck.fields.pointId"),
          placeholder: t("inventory.forms.newQualityCheck.fields.pointPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "lotId",
          name: "lotId",
          type: "select",
          label: t("inventory.forms.newQualityCheck.fields.lotId"),
          placeholder: t("inventory.forms.newQualityCheck.fields.lotPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "teamId",
          name: "teamId",
          type: "select",
          label: t("inventory.forms.newQualityCheck.fields.teamId"),
          placeholder: t("inventory.forms.newQualityCheck.fields.teamPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "testType",
          name: "testType",
          type: "select",
          label: t("inventory.forms.newQualityCheck.fields.testType"),
          width: "1/2",
          defaultValue: "measure",
          options: [
            { value: "measure", label: t("inventory.forms.newQualityCheck.fields.testTypes.measure") },
            { value: "picture", label: t("inventory.forms.newQualityCheck.fields.testTypes.picture") },
            { value: "instructions", label: t("inventory.forms.newQualityCheck.fields.testTypes.instructions") },
          ],
        },
        {
          id: "qtyTested",
          name: "qtyTested",
          type: "quantity",
          label: t("inventory.forms.newQualityCheck.fields.qtyTested"),
          width: "1/2",
          defaultValue: 0,
        },
      ],
    },
  ],
})

export const newQualityAlertForm = (t: TFunction): FormConfig => ({
  id: "new-quality-alert",
  submitLabel: t("inventory.forms.actions.newQualityAlert", { defaultValue: "Create quality alert" }),
  title: t("inventory.forms.newQualityAlert.title"),
  description: t("inventory.forms.newQualityAlert.description"),
  sections: [
    {
      id: "alert-main",
      title: t("inventory.forms.newQualityAlert.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("inventory.forms.newQualityAlert.fields.name"),
          placeholder: t("inventory.forms.newQualityAlert.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "teamId",
          name: "teamId",
          type: "select",
          label: t("inventory.forms.newQualityAlert.fields.teamId"),
          placeholder: t("inventory.forms.newQualityAlert.fields.teamPlaceholder"),
          required: true,
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("inventory.forms.newQualityAlert.fields.productId"),
          placeholder: t("inventory.forms.newQualityAlert.fields.productPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "pickingId",
          name: "pickingId",
          type: "select",
          label: t("inventory.forms.newQualityAlert.fields.pickingId"),
          placeholder: t("inventory.forms.newQualityAlert.fields.pickingPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("inventory.forms.newQualityAlert.fields.description"),
          width: "full",
        },
        {
          id: "priority",
          name: "priority",
          type: "select",
          label: t("inventory.forms.newQualityAlert.fields.priority"),
          width: "1/2",
          defaultValue: "2",
          options: [
            { value: "0", label: t("inventory.forms.newQualityAlert.fields.priorities.normal") },
            { value: "1", label: t("inventory.forms.newQualityAlert.fields.priorities.low") },
            { value: "2", label: t("inventory.forms.newQualityAlert.fields.priorities.high") },
            { value: "3", label: t("inventory.forms.newQualityAlert.fields.priorities.critical") },
          ],
        },
      ],
    },
  ],
})

export const assignQualityAlertForm = (t: TFunction): FormConfig => ({
  id: "assign-quality-alert",
  title: t("inventory.forms.assignQualityAlert.title"),
  description: t("inventory.forms.assignQualityAlert.description"),
  submitLabel: t("inventory.forms.assignQualityAlert.submitLabel"),
  sections: [
    {
      id: "assign-main",
      fields: [
        {
          id: "userIdentity",
          name: "userIdentity",
          type: "select",
          label: t("inventory.forms.assignQualityAlert.fields.userIdentity"),
          placeholder: t("inventory.forms.assignQualityAlert.fields.userPlaceholder"),
          required: true,
          width: "full",
          options: emptySelect,
        },
      ],
    },
  ],
})

export const solveQualityAlertForm = (t: TFunction): FormConfig => ({
  id: "solve-quality-alert",
  title: t("inventory.forms.solveQualityAlert.title"),
  description: t("inventory.forms.solveQualityAlert.description"),
  submitLabel: t("inventory.forms.solveQualityAlert.submitLabel"),
  sections: [
    {
      id: "solve-main",
      fields: [
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("inventory.forms.solveQualityAlert.fields.description"),
          placeholder: t("inventory.forms.solveQualityAlert.fields.descriptionPlaceholder"),
          width: "full",
          rows: 4,
        },
      ],
    },
  ],
})

export const newQualityPointForm = (t: TFunction): FormConfig => ({
  id: "new-quality-point",
  submitLabel: t("inventory.forms.actions.newQualityPoint", { defaultValue: "Create quality control point" }),
  title: t("inventory.forms.newQualityPoint.title"),
  description: t("inventory.forms.newQualityPoint.description"),
  sections: [
    {
      id: "point-main",
      title: t("inventory.forms.newQualityPoint.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("inventory.forms.newQualityPoint.fields.name"),
          placeholder: t("inventory.forms.newQualityPoint.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("inventory.forms.newQualityPoint.fields.productId"),
          placeholder: t("inventory.forms.newQualityPoint.fields.productPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "productCategId",
          name: "productCategId",
          type: "select",
          label: t("inventory.forms.newQualityPoint.fields.productCategId"),
          placeholder: t("inventory.forms.newQualityPoint.fields.categoryPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "teamId",
          name: "teamId",
          type: "select",
          label: t("inventory.forms.newQualityPoint.fields.teamId"),
          placeholder: t("inventory.forms.newQualityPoint.fields.teamPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "checkType",
          name: "checkType",
          type: "select",
          label: t("inventory.forms.newQualityPoint.fields.checkType"),
          width: "1/2",
          defaultValue: "random",
          options: [
            { value: "random", label: t("inventory.forms.newQualityPoint.fields.checkTypes.random") },
            { value: "all", label: t("inventory.forms.newQualityPoint.fields.checkTypes.all") },
          ],
        },
      ],
    },
  ],
})

export const newQualityTeamForm = (t: TFunction): FormConfig => ({
  id: "new-quality-team",
  submitLabel: t("inventory.forms.actions.newQualityTeam", { defaultValue: "Create quality team" }),
  title: t("inventory.forms.newQualityTeam.title"),
  description: t("inventory.forms.newQualityTeam.description"),
  sections: [
    {
      id: "team-main",
      title: t("inventory.forms.newQualityTeam.sections.main"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("inventory.forms.newQualityTeam.fields.name"),
          placeholder: t("inventory.forms.newQualityTeam.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "email",
          name: "email",
          type: "email",
          label: t("inventory.forms.newQualityTeam.fields.email"),
          width: "1/2",
        },
        {
          id: "companyId",
          name: "companyId",
          type: "select",
          label: t("inventory.forms.newQualityTeam.fields.companyId"),
          placeholder: t("inventory.forms.newQualityTeam.fields.companyPlaceholder"),
          width: "1/2",
          options: emptySelect,
        },
      ],
    },
  ],
})
