import { type ContactIdentityKindId } from "@lumiere/erp-shared/state-registry"
import { contactIdentityKindLabels } from "@lumiere/i18n/state-labels"
import type { TFunction } from "i18next"
import type { FormConfig, FormField } from "./form-types"

export type OpportunityStageOption = { value: string; label: string }
export type OpportunityPartnerOption = { value: string; label: string; disabled?: boolean }

export const newLeadForm = (t: TFunction): FormConfig => ({
  id: "new-lead",
  customFieldCreateCapability: "atomic-configured-v1",
  title: t("crm.forms.newLead.title"),
  description: t("crm.forms.newLead.description"),
  submitLabel: t("crm.forms.newLead.save", { defaultValue: "Save lead" }),
  sections: [
    {
      id: "lead-contact",
      title: t("crm.forms.newLead.sections.contact", { defaultValue: "Contact and company" }),
      fields: [
        {
          id: "contactName",
          name: "contactName",
          type: "text",
          label: t("crm.forms.newLead.fields.contactName"),
          placeholder: t("crm.forms.newLead.fields.contactNamePlaceholder"),
          required: true,
          // width: "1/2",
        },
        {
          id: "partnerName",
          name: "partnerName",
          type: "text",
          label: t("crm.forms.newLead.fields.partnerName"),
          placeholder: t("crm.forms.newLead.fields.partnerNamePlaceholder"),
          // width: "1/2",
        },
        {
          id: "emailFrom",
          name: "emailFrom",
          type: "email",
          label: t("crm.forms.newLead.fields.emailFrom"),
          placeholder: t("crm.forms.newLead.fields.emailFromPlaceholder"),
          // width: "1/2",
        },
        {
          id: "phone",
          name: "phone",
          type: "tel",
          label: t("crm.forms.newLead.fields.phone"),
          placeholder: t("crm.forms.newLead.fields.phonePlaceholder"),
          // width: "1/2",
        },
      ],
    },
    {
      id: "lead-details",
      collapsible: true,
      title: t("crm.forms.newLead.sections.details", { defaultValue: "Qualification and value" }),
      description: t("crm.forms.newLead.qualificationHint", { defaultValue: "Use the current qualification state and your estimate of the potential sale." }),
      fields: [
        {
          id: "state",
          name: "state",
          type: "select",
          label: t("crm.forms.newLead.fields.state"),
          defaultValue: "new",
          options: [
            { value: "new", label: t("crm.leads.states.New") },
            { value: "qualified", label: t("crm.leads.states.Qualified") },
            { value: "lost", label: t("crm.leads.states.Lost") },
          ],
          width: "full",
        },
        {
          id: "expectedRevenue",
          name: "expectedRevenue",
          type: "money",
          label: t("crm.forms.newLead.fields.expectedRevenue"),
          placeholder: "0",
          // width: "1/2",
        },
        {
          id: "probability",
          name: "probability",
          type: "percent",
          label: t("crm.forms.newLead.fields.probability"),
          placeholder: t("crm.forms.newLead.fields.probabilityPlaceholder"),
          // width: "1/2",
        },
      ],
    },
    {
      id: "lead-notes",
      collapsible: true,
      title: t("crm.forms.newLead.sections.notes", { defaultValue: "Notes" }),
      fields: [
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("crm.forms.newLead.fields.description"),
          placeholder: t("crm.forms.newLead.fields.descriptionPlaceholder"),
          width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

export const newOpportunityForm = (
  t: TFunction,
  stageOptions: OpportunityStageOption[] = [],
  partnerOptions: OpportunityPartnerOption[] = [],
): FormConfig => ({
  id: "new-opportunity",
  customFieldCreateCapability: "atomic-configured-v1",
  title: t("crm.forms.newOpportunity.title"),
  description: t("crm.forms.newOpportunity.description"),
  submitLabel: t("crm.forms.newOpportunity.save", { defaultValue: "Save opportunity" }),
  sections: [
    {
      id: "opp-info",
      title: t("crm.forms.newOpportunity.sections.opportunity"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.newOpportunity.fields.name"),
          placeholder: t("crm.forms.newOpportunity.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        ...(stageOptions.length > 0
          ? ([
              {
                id: "stageId",
                name: "stageId",
                type: "select",
                label: t("crm.forms.newOpportunity.fields.stage"),
                required: true,
                width: "full",
                options: stageOptions,
              },
            ] as const satisfies readonly FormField[])
          : ([
              {
                id: "stageId",
                name: "stageId",
                type: "select",
                label: t("crm.forms.newOpportunity.fields.stage"),
                placeholder: t("crm.forms.stagePlaceholder", { defaultValue: "Choose a pipeline stage" }),
                required: true,
                width: "full",
                options: [{ value: "", label: t("crm.forms.noStages", { defaultValue: "No pipeline stages available" }), disabled: true }],
                description: t("crm.forms.stageSetupHint", { defaultValue: "If the list is empty, open Pipeline setup to create a stage. If stages could not load, refresh and try again." }),
              },
            ] as const satisfies readonly FormField[])),
      ],
    },
    {
      id: "opp-customer",
      title: t("crm.forms.newOpportunity.sections.customer", { defaultValue: "Customer" }),
      fields: [
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          searchable: true,
          label: t("crm.forms.newOpportunity.fields.partner", { defaultValue: "Customer" }),
          placeholder: t("crm.forms.newOpportunity.fields.partnerPlaceholder", {
            defaultValue: "Select a customer (optional)",
          }),
          width: "full",
          options: partnerOptions,
        },
      ],
    },
    {
      id: "opp-value",
      collapsible: true,
      title: t("crm.forms.newOpportunity.sections.value", { defaultValue: "Value and expected close" }),
      fields: [
        {
          id: "expectedRevenue",
          name: "expectedRevenue",
          type: "money",
          label: t("crm.forms.newOpportunity.fields.expectedRevenue"),
          placeholder: "0",
          // width: "1/2",
        },
        {
          id: "probability",
          name: "probability",
          type: "percent",
          label: t("crm.forms.newOpportunity.fields.probability"),
          placeholder: t("crm.forms.newOpportunity.fields.probabilityPlaceholder"),
          // width: "1/2",
        },
        {
          id: "dateDeadline",
          name: "dateDeadline",
          type: "date",
          label: t("crm.forms.newOpportunity.fields.dateDeadline"),
          // width: "1/2",
        },
      ],
    },
    {
      id: "opp-follow-up",
      collapsible: true,
      title: t("crm.forms.newOpportunity.sections.followUp", { defaultValue: "Follow-up and notes" }),
      fields: [
        {
          id: "priority",
          name: "priority",
          type: "select",
          label: t("crm.forms.newOpportunity.fields.priority"),
          // width: "1/2",
          options: [
            { value: "Low", label: t("crm.forms.newOpportunity.fields.options.Low") },
            { value: "Medium", label: t("crm.forms.newOpportunity.fields.options.Medium") },
            { value: "High", label: t("crm.forms.newOpportunity.fields.options.High") },
          ],
        },
        {
          id: "color",
          name: "color",
          type: "text",
          label: t("crm.forms.newOpportunity.fields.color"),
          placeholder: t("crm.forms.newOpportunity.fields.colorPlaceholder"),
          width: "1/2",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("crm.forms.newOpportunity.fields.description"),
          placeholder: t("crm.forms.newOpportunity.fields.descriptionPlaceholder"),
          width: "full",
          rows: 3,
        },
        ],
      },
    ],
})

export const changeOpportunityStageForm = (
  t: TFunction,
  stageOptions: OpportunityStageOption[] = [],
): FormConfig => ({
  id: "change-opportunity-stage",
  title: t("crm.forms.changeStage.title"),
  description: t("crm.forms.changeStage.description"),
  submitLabel: t("crm.forms.changeStage.submit"),
  sections: [
    {
      id: "stage",
      title: t("crm.forms.changeStage.sections.stage"),
      fields: [
        ...(stageOptions.length > 0
          ? ([
              {
                id: "stageId",
                name: "stageId",
                type: "select",
                label: t("crm.forms.changeStage.fields.stage"),
                required: true,
                width: "full",
                options: stageOptions,
              },
            ] as const satisfies readonly FormField[])
          : ([
              {
                id: "stageId",
                name: "stageId",
                type: "select",
                label: t("crm.forms.changeStage.fields.stage"),
                placeholder: t("crm.forms.stagePlaceholder", { defaultValue: "Choose a pipeline stage" }),
                required: true,
                width: "full",
                options: [{ value: "", label: t("crm.forms.noStages", { defaultValue: "No pipeline stages available" }), disabled: true }],
                description: t("crm.forms.stageSetupHint", { defaultValue: "If the list is empty, open Pipeline setup to create a stage. If stages could not load, refresh and try again." }),
              },
            ] as const satisfies readonly FormField[])),
      ],
    },
  ],
})

/**
 * CRM-RI-011: the backend now requires a valid `lost_reason_id` before an
 * opportunity may enter the `Lost` state. Mirrors {@link changeOpportunityStageForm}'s
 * options-fallback shape — callers merge real lost-reason options in via
 * `mergeSelectOptionsByFieldName`; the placeholder here is only shown until that merge.
 */
export const markOpportunityLostForm = (t: TFunction): FormConfig => ({
  id: "mark-opportunity-lost",
  title: t("crm.forms.markLost.title"),
  description: t("crm.forms.markLost.description"),
  submitLabel: t("crm.forms.markLost.submit"),
  sections: [
    {
      id: "lost-reason",
      title: t("crm.forms.markLost.sections.reason"),
      fields: [
        {
          id: "lostReasonId",
          name: "lostReasonId",
          type: "select",
          label: t("crm.forms.markLost.fields.lostReasonId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
      ],
    },
  ],
})

export const editOpportunityForm = (t: TFunction): FormConfig => ({
  id: "edit-opportunity",
  title: t("crm.forms.editOpportunity.title"),
  description: t("crm.forms.editOpportunity.description"),
  submitLabel: t("crm.forms.editOpportunity.submit"),
  sections: [
    {
      id: "opp-edit",
      title: t("crm.forms.editOpportunity.sections.opportunity"),
      fields: [
        {
          id: "partnerId",
          name: "partnerId",
          type: "select",
          searchable: true,
          label: t("crm.forms.editOpportunity.fields.partner"),
          width: "full",
          options: [],
        },
        {
          id: "expectedRevenue",
          name: "expectedRevenue",
          type: "money",
          label: t("crm.forms.editOpportunity.fields.expectedRevenue"),
          placeholder: "0",
          width: "1/2",
        },
        {
          id: "dateDeadline",
          name: "dateDeadline",
          type: "date",
          label: t("crm.forms.editOpportunity.fields.dateDeadline"),
          width: "1/2",
        },
        {
          id: "stageId",
          name: "stageId",
          type: "select",
          label: t("crm.forms.editOpportunity.fields.stage"),
          width: "full",
          options: [],
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("crm.forms.editOpportunity.fields.description"),
          placeholder: t("crm.forms.editOpportunity.fields.descriptionPlaceholder"),
          width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

export const newContactForm = (t: TFunction): FormConfig => ({
  id: "new-contact",
  customFieldCreateCapability: "atomic-configured-v1",
  title: t("crm.forms.newContact.title"),
  description: t("crm.forms.newContact.description"),
  submitLabel: t("crm.forms.newContact.save", { defaultValue: "Save contact" }),
  sections: [
    {
      id: "contact-identity",
      title: t("crm.forms.newContact.sections.identity", { defaultValue: "Contact identity" }),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.newContact.fields.name"),
          placeholder: t("crm.forms.newContact.fields.namePlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: "isCompany",
          name: "isCompany",
          type: "checkbox",
          label: t("crm.forms.newContact.fields.isCompany"),
          // width: "1/2",
        },
      ],
    },
    {
      id: "contact-details",
      title: t("crm.forms.newContact.sections.details", { defaultValue: "Email and phone" }),
      fields: [
        {
          id: "email",
          name: "email",
          type: "email",
          label: t("crm.forms.newContact.fields.email"),
          placeholder: t("crm.forms.newContact.fields.emailPlaceholder"),
          // width: "1/2",
        },
        {
          id: "phone",
          name: "phone",
          type: "tel",
          label: t("crm.forms.newContact.fields.phone"),
          placeholder: t("crm.forms.newContact.fields.phonePlaceholder"),
          // width: "1/2",
        },
      ],
    },
    {
      id: "contact-address",
      collapsible: true,
      title: t("crm.forms.newContact.sections.address", { defaultValue: "Address" }),
      fields: [
        {
          id: "city",
          name: "city",
          type: "text",
          label: t("crm.forms.newContact.fields.city"),
          // width: "1/2",
        },
        {
          id: "zip",
          name: "zip",
          type: "text",
          label: t("crm.forms.newContact.fields.zip"),
          // width: "1/2",
        },
      ],
    },
    {
      id: "contact-notes",
      collapsible: true,
      title: t("crm.forms.newContact.sections.notes", { defaultValue: "Notes and appearance" }),
      fields: [
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("crm.forms.newContact.fields.description"),
          placeholder: t("crm.forms.newContact.fields.descriptionPlaceholder"),
          width: "full",
          rows: 3,
        },
        {
          id: "color",
          name: "color",
          type: "text",
          label: t("crm.forms.newContact.fields.color"),
          placeholder: t("crm.forms.newContact.fields.colorPlaceholder"),
          width: "1/2",
        },
      ],
    },
  ],
})

/** Convert a qualified lead to contact / opportunity (form builder). */
export const convertLeadForm = (
  t: TFunction,
  stageOptions: OpportunityStageOption[] = [],
): FormConfig => {
  const stageField: FormField =
    stageOptions.length > 0
      ? {
          id: "opportunityStageId",
          visibleWhen: { field: "createOpportunity", equals: "true" },
          required: true,
          name: "opportunityStageId",
          type: "select",
          label: t("crm.forms.convertLead.fields.opportunityStage"),
          width: "full",
          options: stageOptions,
        }
      : {
          id: "opportunityStageId",
          visibleWhen: { field: "createOpportunity", equals: "true" },
          required: true,
          name: "opportunityStageId",
          type: "select",
          label: t("crm.forms.convertLead.fields.opportunityStage"),
          placeholder: t("crm.forms.stagePlaceholder", { defaultValue: "Choose a pipeline stage" }),
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        }

  return {
    id: "convert-lead",
    title: t("crm.forms.convertLead.title"),
    description: t("crm.forms.convertLead.description"),
    submitLabel: t("crm.forms.convertLead.submit", { defaultValue: "Convert lead" }),
    sections: [
      {
        id: "convert-options",
        title: t("crm.forms.convertLead.sections.options"),
        fields: [
          {
            id: "createContact",
            name: "createContact",
            type: "checkbox",
            label: t("crm.forms.convertLead.fields.createContact"),
            defaultValue: true,
            width: "full",
          },
          {
            id: "createOpportunity",
            name: "createOpportunity",
            type: "checkbox",
            label: t("crm.forms.convertLead.fields.createOpportunity"),
            defaultValue: true,
            width: "full",
          },
          stageField,
        ],
      },
    ],
  }
}

/** Convert opportunity → sale order (requires pricelist + warehouse). */
export const convertOpportunityToOrderForm = (t: TFunction): FormConfig => ({
  id: "convert-opportunity-order",
  title: t("crm.forms.convertToSaleOrder.title"),
  description: t("crm.forms.convertToSaleOrder.description"),
  submitLabel: t("crm.forms.convertToSaleOrder.submit", { defaultValue: "Create sales order" }),
  sections: [
    {
      id: "fulfillment",
      title: t("crm.forms.convertToSaleOrder.sections.fulfillment"),
      fields: [
        {
          id: "pricelistId",
          name: "pricelistId",
          type: "select",
          label: t("crm.forms.convertToSaleOrder.fields.pricelist"),
          required: true,
          width: "full",
          options: [],
        },
        {
          id: "warehouseId",
          name: "warehouseId",
          type: "select",
          label: t("crm.forms.convertToSaleOrder.fields.warehouse"),
          required: true,
          width: "full",
          options: [],
        },
      ],
    },
  ],
})

export const assignTagToContactForm = (t: TFunction): FormConfig => ({
  id: "assign-tag-contact",
  submitLabel: t("crm.forms.actions.assignTagToContact", { defaultValue: "Assign tag" }),
  title: t("crm.forms.assignTag.title"),
  description: t("crm.forms.assignTag.description"),
  sections: [
    {
      id: "tag",
      title: t("crm.forms.assignTag.sections.tag"),
      fields: [
        {
          id: "tagId",
          name: "tagId",
          type: "select",
          label: t("crm.forms.assignTag.fields.tagId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
      ],
    },
  ],
})

export const addContactToSegmentForm = (t: TFunction): FormConfig => ({
  id: "add-contact-segment",
  submitLabel: t("crm.forms.actions.addContactToSegment", { defaultValue: "Add to segment" }),
  title: t("crm.forms.addToSegment.title"),
  description: t("crm.forms.addToSegment.description"),
  sections: [
    {
      id: "segment",
      title: t("crm.forms.addToSegment.sections.segment"),
      fields: [
        {
          id: "segmentId",
          name: "segmentId",
          type: "select",
          label: t("crm.forms.addToSegment.fields.segmentId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
      ],
    },
  ],
})

export const newActivityForm = (t: TFunction, activityTypes?: OpportunityStageOption[]): FormConfig => ({
  id: "new-activity",
  title: t("crm.forms.newActivity.title"),
  description: t("crm.forms.newActivity.description"),
  submitLabel: t("crm.forms.newActivity.submit", { defaultValue: "Schedule activity" }),
  sections: [
    {
      id: "activity-details",
      title: t("crm.forms.newActivity.sections.activityDetails"),
      fields: [
        {
          id: "summary",
          name: "summary",
          type: "text",
          label: t("crm.forms.newActivity.fields.summary"),
          placeholder: t("crm.forms.newActivity.fields.summaryPlaceholder"),
          required: true,
          width: "full",
        },
        {
          id: activityTypes === undefined ? "activityType" : "activityTypeId",
          name: activityTypes === undefined ? "activityType" : "activityTypeId",
          type: "select",
          label: t("crm.forms.newActivity.fields.activityType"),
          required: true,
          defaultValue: activityTypes?.[0]?.value ?? (activityTypes === undefined ? "todo" : undefined),
          width: "1/2",
          options: activityTypes === undefined ? [
            { value: "call", label: t("crm.chatter.activityTypes.call") },
            { value: "email", label: t("crm.chatter.activityTypes.email") },
            { value: "meeting", label: t("crm.chatter.activityTypes.meeting") },
            { value: "todo", label: t("crm.chatter.activityTypes.todo") },
          ] : activityTypes.length ? activityTypes : [{ value: "", label: t("crm.workflow.reasons.activityTypeRequired"), disabled: true }],
        },
        {
          id: "dateDeadline",
          name: "dateDeadline",
          type: "date",
          label: t("crm.forms.newActivity.fields.dateDeadline"),
          required: true,
          width: "1/2",
        },
        {
          id: "note",
          name: "note",
          type: "textarea",
          label: t("crm.forms.newActivity.fields.note"),
          placeholder: t("crm.forms.newActivity.fields.notePlaceholder"),
          // width: "full",
          rows: 3,
        },
      ],
    },
  ],
})

export const newContactTagForm = (t: TFunction): FormConfig => ({
  id: "new-contact-tag",
  submitLabel: t("crm.forms.actions.newContactTag", { defaultValue: "Create contact tag" }),
  title: t("crm.forms.newContactTag.title"),
  description: t("crm.forms.newContactTag.description"),
  sections: [
    {
      id: "tag",
      title: t("crm.forms.newContactTag.sections.tag"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.newContactTag.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "color",
          name: "color",
          type: "text",
          label: t("crm.forms.newContactTag.fields.color"),
          placeholder: t("crm.forms.newContactTag.fields.colorPlaceholder"),
          width: "1/2",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("crm.forms.newContactTag.fields.description"),
          width: "full",
          rows: 2,
        },
      ],
    },
  ],
})

export const newContactCategoryForm = (t: TFunction): FormConfig => ({
  id: "new-contact-category",
  submitLabel: t("crm.forms.actions.newContactCategory", { defaultValue: "Create contact category" }),
  title: t("crm.forms.newContactCategory.title"),
  description: t("crm.forms.newContactCategory.description"),
  sections: [
    {
      id: "category",
      title: t("crm.forms.newContactCategory.sections.category"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.newContactCategory.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "color",
          name: "color",
          type: "text",
          label: t("crm.forms.newContactCategory.fields.color"),
          placeholder: t("crm.forms.newContactCategory.fields.colorPlaceholder"),
          width: "1/2",
        },
        {
          id: "parentId",
          name: "parentId",
          type: "select",
          label: t("crm.forms.newContactCategory.fields.parentId"),
          width: "1/2",
          options: [{ value: "", label: t("crm.forms.newContactCategory.fields.parentIdNone") }],
        },
        {
          id: "isActive",
          name: "isActive",
          type: "checkbox",
          label: t("crm.forms.newContactCategory.fields.isActive"),
          defaultValue: true,
          width: "full",
        },
      ],
    },
  ],
})

/**
 * Edit form for an existing category (CRM-RI-014). `parentId` is a
 * self-referencing optional parent — the backend (`update_contact_category`)
 * rejects cycles, so the client does not attempt to filter the picker;
 * a cycle attempt surfaces as a submit error, same as any other reducer
 * validation failure in this module.
 */
export const editContactCategoryForm = (t: TFunction): FormConfig => ({
  id: "edit-contact-category",
  title: t("crm.forms.editContactCategory.title"),
  description: t("crm.forms.editContactCategory.description"),
  submitLabel: t("crm.forms.editContactCategory.submit"),
  sections: [
    {
      id: "category",
      title: t("crm.forms.editContactCategory.sections.category"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.editContactCategory.fields.name"),
          width: "full",
        },
        {
          id: "color",
          name: "color",
          type: "text",
          label: t("crm.forms.editContactCategory.fields.color"),
          placeholder: t("crm.forms.editContactCategory.fields.colorPlaceholder"),
          width: "1/2",
        },
        {
          id: "parentId",
          name: "parentId",
          type: "select",
          label: t("crm.forms.editContactCategory.fields.parentId"),
          width: "1/2",
          options: [{ value: "", label: t("crm.forms.editContactCategory.fields.parentIdNone") }],
        },
        {
          id: "isActive",
          name: "isActive",
          type: "checkbox",
          label: t("crm.forms.editContactCategory.fields.isActive"),
          width: "full",
        },
      ],
    },
  ],
})

/**
 * Adds a single category to the selected contact (CRM-RI-014). Modelled
 * directly on `assignTagToContactForm`: one select, one submit — genuinely
 * incremental intent, so the submit handler calls `add_contact_categories`
 * (not `replace`, which is reserved for UIs that submit a full desired set).
 */
export const assignCategoryToContactForm = (t: TFunction): FormConfig => ({
  id: "assign-category-contact",
  submitLabel: t("crm.forms.actions.assignCategoryToContact", { defaultValue: "Assign category" }),
  title: t("crm.forms.assignCategory.title"),
  description: t("crm.forms.assignCategory.description"),
  sections: [
    {
      id: "category",
      title: t("crm.forms.assignCategory.sections.category"),
      fields: [
        {
          id: "categoryId",
          name: "categoryId",
          type: "select",
          label: t("crm.forms.assignCategory.fields.categoryId"),
          required: true,
          width: "full",
          options: [{ value: "", label: "—", disabled: true }],
        },
      ],
    },
  ],
})

export const newContactSegmentForm = (t: TFunction): FormConfig => ({
  id: "new-contact-segment",
  submitLabel: t("crm.forms.actions.newContactSegment", { defaultValue: "Create contact segment" }),
  title: t("crm.forms.newContactSegment.title"),
  description: t("crm.forms.newContactSegment.description"),
  sections: [
    {
      id: "segment",
      title: t("crm.forms.newContactSegment.sections.segment"),
      fields: [
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.newContactSegment.fields.name"),
          required: true,
          width: "full",
        },
        {
          id: "isDynamic",
          name: "isDynamic",
          type: "checkbox",
          label: t("crm.forms.newContactSegment.fields.isDynamic"),
          width: "1/2",
        },
        {
          id: "isActive",
          name: "isActive",
          type: "checkbox",
          label: t("crm.forms.newContactSegment.fields.isActive"),
          defaultValue: true,
          width: "1/2",
        },
        {
          id: "description",
          name: "description",
          type: "textarea",
          label: t("crm.forms.newContactSegment.fields.description"),
          width: "full",
          rows: 2,
        },
        {
          id: "domain",
          name: "domain",
          type: "text",
          label: t("crm.forms.newContactSegment.fields.domain"),
          placeholder: t("crm.forms.newContactSegment.fields.domainPlaceholder"),
          width: "full",
        },
      ],
    },
  ],
})

export const editContactForm = (t: TFunction): FormConfig => ({
  id: "edit-contact",
  title: t("crm.forms.editContact.title"),
  description: t("crm.forms.editContact.description"),
  submitLabel: t("crm.forms.editContact.submit"),
  sections: [
    {
      id: "core",
      title: t("crm.forms.editContact.sections.core"),
      fields: [
        { id: "name", name: "name", type: "text", label: t("crm.forms.editContact.fields.name"), width: "full" },
        { id: "email", name: "email", type: "email", label: t("crm.forms.editContact.fields.email"), width: "1/2" },
        { id: "phone", name: "phone", type: "tel", label: t("crm.forms.editContact.fields.phone"), width: "1/2" },
        { id: "mobile", name: "mobile", type: "tel", label: t("crm.forms.editContact.fields.mobile"), width: "1/2" },
        {
          id: "isCustomer",
          name: "isCustomer",
          type: "checkbox",
          label: t("crm.forms.editContact.fields.isCustomer"),
          width: "1/2",
        },
        {
          id: "isVendor",
          name: "isVendor",
          type: "checkbox",
          label: t("crm.forms.editContact.fields.isVendor"),
          width: "1/2",
        },
        {
          id: "isProspect",
          name: "isProspect",
          type: "checkbox",
          label: t("crm.forms.editContact.fields.isProspect"),
          width: "1/2",
        },
      ],
    },
  ],
})

export const editContactAddressForm = (t: TFunction): FormConfig => ({
  id: "edit-contact-address",
  title: t("crm.forms.editContactAddress.title"),
  submitLabel: t("crm.forms.editContactAddress.submit"),
  sections: [
    {
      id: "address",
      title: t("crm.forms.editContactAddress.sections.address"),
      fields: [
        { id: "street", name: "street", type: "text", label: t("crm.forms.editContactAddress.fields.street"), width: "full" },
        { id: "street2", name: "street2", type: "text", label: t("crm.forms.editContactAddress.fields.street2"), width: "full" },
        { id: "city", name: "city", type: "text", label: t("crm.forms.editContactAddress.fields.city"), width: "1/2" },
        { id: "stateCode", name: "stateCode", type: "text", label: t("crm.forms.editContactAddress.fields.stateCode"), width: "1/2" },
        { id: "zip", name: "zip", type: "text", label: t("crm.forms.editContactAddress.fields.zip"), width: "1/2" },
        { id: "countryCode", name: "countryCode", type: "text", label: t("crm.forms.editContactAddress.fields.countryCode"), width: "1/2" },
      ],
    },
  ],
})

export const editContactBusinessForm = (t: TFunction): FormConfig => ({
  id: "edit-contact-business",
  title: t("crm.forms.editContactBusiness.title"),
  submitLabel: t("crm.forms.editContactBusiness.submit"),
  sections: [
    {
      id: "business",
      title: t("crm.forms.editContactBusiness.sections.business"),
      fields: [
        { id: "taxId", name: "taxId", type: "text", label: t("crm.forms.editContactBusiness.fields.taxId"), width: "1/2" },
        { id: "industry", name: "industry", type: "text", label: t("crm.forms.editContactBusiness.fields.industry"), width: "1/2" },
        { id: "companyRegistry", name: "companyRegistry", type: "text", label: t("crm.forms.editContactBusiness.fields.companyRegistry"), width: "1/2" },
        { id: "employeesCount", name: "employeesCount", type: "number", label: t("crm.forms.editContactBusiness.fields.employeesCount"), width: "1/2" },
        { id: "annualRevenue", name: "annualRevenue", type: "money", label: t("crm.forms.editContactBusiness.fields.annualRevenue"), width: "1/2" },
      ],
    },
  ],
})

export const editContactDetailsForm = (t: TFunction): FormConfig => ({
  id: "edit-contact-details",
  title: t("crm.forms.editContactDetails.title"),
  submitLabel: t("crm.forms.editContactDetails.submit"),
  sections: [
    {
      id: "details",
      title: t("crm.forms.editContactDetails.sections.details"),
      fields: [
        { id: "firstName", name: "firstName", type: "text", label: t("crm.forms.editContactDetails.fields.firstName"), width: "1/2" },
        { id: "lastName", name: "lastName", type: "text", label: t("crm.forms.editContactDetails.fields.lastName"), width: "1/2" },
        { id: "title", name: "title", type: "text", label: t("crm.forms.editContactDetails.fields.title"), width: "1/2" },
        { id: "website", name: "website", type: "url", label: t("crm.forms.editContactDetails.fields.website"), width: "1/2" },
        { id: "emailSecondary", name: "emailSecondary", type: "text", label: t("crm.forms.editContactDetails.fields.emailSecondary"), width: "1/2" },
        { id: "fax", name: "fax", type: "tel", label: t("crm.forms.editContactDetails.fields.fax"), width: "1/2" },
        { id: "color", name: "color", type: "text", label: t("crm.forms.editContactDetails.fields.color"), width: "1/2" },
        { id: "description", name: "description", type: "textarea", label: t("crm.forms.editContactDetails.fields.description"), width: "full", rows: 3 },
      ],
    },
  ],
})

export const editLeadDetailsForm = (t: TFunction): FormConfig => ({
  id: "edit-lead-details",
  title: t("crm.forms.editLeadDetails.title"),
  submitLabel: t("crm.forms.editLeadDetails.submit"),
  sections: [
    {
      id: "details",
      title: t("crm.forms.editLeadDetails.sections.details"),
      fields: [
        { id: "contactName", name: "contactName", type: "text", label: t("crm.forms.editLeadDetails.fields.contactName"), width: "full" },
        { id: "title", name: "title", type: "text", label: t("crm.forms.editLeadDetails.fields.title"), width: "1/2" },
        { id: "website", name: "website", type: "url", label: t("crm.forms.editLeadDetails.fields.website"), width: "1/2" },
        { id: "industry", name: "industry", type: "text", label: t("crm.forms.editLeadDetails.fields.industry"), width: "1/2" },
        { id: "referredBy", name: "referredBy", type: "text", label: t("crm.forms.editLeadDetails.fields.referredBy"), width: "1/2" },
        { id: "description", name: "description", type: "textarea", label: t("crm.forms.editLeadDetails.fields.description"), width: "full", rows: 3 },
      ],
    },
  ],
})

export const editLeadAddressForm = (t: TFunction): FormConfig => ({
  id: "edit-lead-address",
  title: t("crm.forms.editLeadAddress.title"),
  submitLabel: t("crm.forms.editLeadAddress.submit"),
  sections: [
    {
      id: "address",
      title: t("crm.forms.editLeadAddress.sections.address"),
      fields: [
        { id: "street", name: "street", type: "text", label: t("crm.forms.editLeadAddress.fields.street"), width: "full" },
        { id: "city", name: "city", type: "text", label: t("crm.forms.editLeadAddress.fields.city"), width: "1/2" },
        { id: "zip", name: "zip", type: "text", label: t("crm.forms.editLeadAddress.fields.zip"), width: "1/2" },
        { id: "countryCode", name: "countryCode", type: "text", label: t("crm.forms.editLeadAddress.fields.countryCode"), width: "1/2" },
      ],
    },
  ],
})

export const editLeadRevenueForm = (t: TFunction): FormConfig => ({
  id: "edit-lead-revenue",
  title: t("crm.forms.editLeadRevenue.title"),
  submitLabel: t("crm.forms.editLeadRevenue.submit"),
  sections: [
    {
      id: "revenue",
      title: t("crm.forms.editLeadRevenue.sections.revenue"),
      fields: [
        { id: "expectedRevenue", name: "expectedRevenue", type: "money", label: t("crm.forms.editLeadRevenue.fields.expectedRevenue"), width: "1/2" },
        { id: "probability", name: "probability", type: "percent", label: t("crm.forms.editLeadRevenue.fields.probability"), width: "1/2" },
      ],
    },
  ],
})

const emptySelect: Array<{ value: string; label: string; disabled?: boolean }> = []

export const addOpportunityLineForm = (t: TFunction): FormConfig => ({
  id: "add-opportunity-line",
  submitLabel: t("crm.forms.actions.addOpportunityLine", { defaultValue: "Add opportunity line" }),
  title: t("crm.forms.addOpportunityLine.title"),
  description: t("crm.forms.addOpportunityLine.description"),
  sections: [
    {
      id: "ol-opportunity",
      title: t("crm.forms.addOpportunityLine.sections.opportunity"),
      fields: [
        {
          id: "opportunityId",
          name: "opportunityId",
          type: "select",
          label: t("crm.forms.addOpportunityLine.fields.opportunityId"),
          placeholder: t("crm.forms.addOpportunityLine.fields.opportunityPlaceholder"),
          required: true,
          width: "full",
          options: emptySelect,
        },
      ],
    },
    {
      id: "ol-product",
      title: t("crm.forms.addOpportunityLine.sections.product"),
      fields: [
        {
          id: "productId",
          name: "productId",
          type: "select",
          label: t("crm.forms.addOpportunityLine.fields.productId"),
          placeholder: t("crm.forms.addOpportunityLine.fields.productPlaceholder"),
          required: true,
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "uomId",
          name: "uomId",
          type: "select",
          label: t("crm.forms.addOpportunityLine.fields.uomId"),
          placeholder: t("crm.forms.addOpportunityLine.fields.uomPlaceholder"),
          required: true,
          width: "1/2",
          options: emptySelect,
        },
        {
          id: "quantity",
          name: "quantity",
          type: "quantity",
          label: t("crm.forms.addOpportunityLine.fields.quantity"),
          required: true,
          width: "1/2",
        },
        {
          id: "priceUnit",
          name: "priceUnit",
          type: "money",
          label: t("crm.forms.addOpportunityLine.fields.priceUnit"),
          required: true,
          width: "1/2",
        },
      ],
    },
    {
      id: "ol-details",
      title: t("crm.forms.addOpportunityLine.sections.details"),
      fields: [
        {
          id: "discount",
          name: "discount",
          type: "percent",
          label: t("crm.forms.addOpportunityLine.fields.discount"),
          width: "1/3",
          defaultValue: 0,
        },
        {
          id: "sequence",
          name: "sequence",
          type: "number",
          label: t("crm.forms.addOpportunityLine.fields.sequence"),
          width: "1/3",
          defaultValue: 10,
        },
        {
          id: "name",
          name: "name",
          type: "text",
          label: t("crm.forms.addOpportunityLine.fields.name"),
          placeholder: t("crm.forms.addOpportunityLine.fields.namePlaceholder"),
          width: "full",
        },
        {
          id: "taxIds",
          name: "taxIds",
          type: "multiselect",
          label: t("crm.forms.addOpportunityLine.fields.taxIds"),
          placeholder: t("crm.forms.addOpportunityLine.fields.taxIdsPlaceholder"),
          description: t("crm.forms.addOpportunityLine.fields.taxIdsHint"),
          width: "full",
          options: [],
        },
      ],
    },
  ],
})

export const mergeContactsForm = (
  t: TFunction,
  survivorOptions: { value: string; label: string }[],
): FormConfig => ({
  id: "merge-contacts",
  submitLabel: t("crm.forms.actions.mergeContacts", { defaultValue: "Merge contacts" }),
  title: t("crm.forms.mergeContacts.title"),
  description: t("crm.forms.mergeContacts.description"),
  sections: [
    {
      id: "merge-survivor",
      title: t("crm.forms.mergeContacts.sections.survivor"),
      fields: [
        {
          id: "targetContactId",
          name: "targetContactId",
          type: "select",
          label: t("crm.forms.mergeContacts.fields.targetContactId"),
          required: true,
          width: "full",
          options: survivorOptions,
        },
      ],
    },
  ],
})

export type ContactIdentityFormOptions = {
  mode?: "create" | "edit"
  kind?: ContactIdentityKindId
  isPreferred?: boolean
}

export const contactIdentityForm = (
  t: TFunction,
  options: ContactIdentityFormOptions = {},
): FormConfig => {
  const editing = options.mode === "edit"
  return {
    id: editing ? "edit-contact-identity" : "create-contact-identity",
    title: t(editing ? "crm.forms.contactIdentity.editTitle" : "crm.forms.contactIdentity.createTitle"),
    description: t("crm.forms.contactIdentity.description"),
    submitLabel: t(editing ? "crm.forms.contactIdentity.save" : "crm.forms.contactIdentity.add"),
    sections: [
      {
        id: "contact-identity",
        title: t("crm.forms.contactIdentity.sections.phone"),
        fields: [
          {
            id: "rawValue",
            name: "rawValue",
            type: "tel",
            label: t("crm.forms.contactIdentity.fields.phone"),
            placeholder: t(
              editing
                ? "crm.forms.contactIdentity.fields.phoneEditPlaceholder"
                : "crm.forms.contactIdentity.fields.phonePlaceholder",
            ),
            description: t("crm.forms.contactIdentity.fields.phoneDescription"),
            required: !editing,
            autoComplete: "tel",
            width: "full",
          },
          ...(!editing
            ? [
                {
                  id: "kind",
                  name: "kind",
                  type: "select" as const,
                  label: t("crm.forms.contactIdentity.fields.kind"),
                  defaultValue: options.kind ?? "Primary",
                  options: contactIdentityKindLabels.options(t),
                  width: "full" as const,
                },
              ]
            : []),
          {
            id: "isPreferred",
            name: "isPreferred",
            type: "checkbox",
            label: t("crm.forms.contactIdentity.fields.preferred"),
            defaultValue: options.isPreferred ?? true,
            width: "full",
          },
        ],
      },
    ],
  }
}

export const assignContactRoleForm = (t: TFunction): FormConfig => ({
  id: "assign-contact-role",
  title: t("crm.forms.assignContactRole.title"),
  description: t("crm.forms.assignContactRole.description"),
  submitLabel: t("crm.forms.assignContactRole.submit"),
  sections: [
    {
      id: "contact-role",
      title: t("crm.forms.assignContactRole.sections.role"),
      fields: [
        {
          id: "role",
          name: "role",
          type: "text",
          label: t("crm.forms.assignContactRole.fields.role"),
          placeholder: t("crm.forms.assignContactRole.fields.rolePlaceholder"),
          description: t("crm.forms.assignContactRole.fields.roleDescription"),
          required: true,
          autoComplete: "off",
          width: "full",
        },
      ],
    },
  ],
})

export const endContactRoleForm = (t: TFunction): FormConfig => ({
  id: "end-contact-role",
  title: t("crm.forms.endContactRole.title"),
  description: t("crm.forms.endContactRole.description"),
  submitLabel: t("crm.forms.endContactRole.submit"),
  sections: [
    {
      id: "role-correction",
      title: t("crm.forms.endContactRole.sections.correction"),
      fields: [
        {
          id: "reason",
          name: "reason",
          type: "text",
          label: t("crm.forms.endContactRole.fields.reason"),
          placeholder: t("crm.forms.endContactRole.fields.reasonPlaceholder"),
          autoComplete: "off",
          width: "full",
        },
      ],
    },
  ],
})

export const crmFormConfigs = (t: TFunction): Record<string, FormConfig> => ({
  "new-lead": newLeadForm(t),
  "new-opportunity": newOpportunityForm(t),
  "edit-opportunity": editOpportunityForm(t),
  "change-opportunity-stage": changeOpportunityStageForm(t),
  "new-contact": newContactForm(t),
  "new-activity": newActivityForm(t),
  "convert-lead": convertLeadForm(t),
  "convert-opportunity-order": convertOpportunityToOrderForm(t),
  "assign-tag-contact": assignTagToContactForm(t),
  "add-contact-segment": addContactToSegmentForm(t),
  "new-contact-tag": newContactTagForm(t),
  "new-contact-category": newContactCategoryForm(t),
  "edit-contact-category": editContactCategoryForm(t),
  "assign-category-contact": assignCategoryToContactForm(t),
  "new-contact-segment": newContactSegmentForm(t),
  "edit-contact": editContactForm(t),
  "edit-contact-address": editContactAddressForm(t),
  "edit-contact-business": editContactBusinessForm(t),
  "edit-contact-details": editContactDetailsForm(t),
  "edit-lead-details": editLeadDetailsForm(t),
  "edit-lead-address": editLeadAddressForm(t),
  "edit-lead-revenue": editLeadRevenueForm(t),
  "add-opportunity-line": addOpportunityLineForm(t),
  "merge-contacts": mergeContactsForm(t, []),
  "create-contact-identity": contactIdentityForm(t),
  "edit-contact-identity": contactIdentityForm(t, { mode: "edit" }),
  "assign-contact-role": assignContactRoleForm(t),
  "end-contact-role": endContactRoleForm(t),
})
