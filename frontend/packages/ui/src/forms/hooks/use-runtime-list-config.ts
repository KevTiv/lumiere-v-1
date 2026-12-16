"use client"

import { useMemo } from "react"
import type { EntityTableConfig } from "../../lib/entity-view-types"
import { mergeRuntimeListConfig, runtimeListFiltersFromFields } from "../../lib/runtime-list-config"
import { useFormConfiguration } from "./use-form-config"
import { isCustomField, type FieldType } from "../config/types"

export interface UseRuntimeListConfigOptions {
  base: EntityTableConfig
  moduleId: string
  formId: string
  organizationId: number
  roleId?: string
  /** localStorage key for saved filter state */
  listViewKey?: string
  fieldAliases?: Readonly<Record<string, string | null>>
  /** Shared custom field types whose values and definitions use a separate authoritative reader. */
  projectedCustomFieldTypes?: readonly FieldType[]
}

export function useRuntimeListConfig(options: UseRuntimeListConfigOptions): EntityTableConfig {
  const { base, moduleId, formId, organizationId, roleId, listViewKey, fieldAliases, projectedCustomFieldTypes } = options

  const { config: runtime, isLoading } = useFormConfiguration({
    moduleId,
    formId,
    organizationId,
    roleId,
    useDefaultIfMissing: true,
  })

  return useMemo(() => {
    if (isLoading) return { ...base, listViewKey }
    const listRuntime = runtime && projectedCustomFieldTypes ? {
      ...runtime,
      fields: runtime.fields.filter((field) =>
        !isCustomField(field.fieldId) ||
        !projectedCustomFieldTypes.includes(field.type) ||
        runtime.customFields.includes(field)),
    } : runtime
    const merged = mergeRuntimeListConfig(base, listRuntime, fieldAliases)
    const extraFilters = runtimeListFiltersFromFields(listRuntime, fieldAliases)
    const filters = [...(base.filters ?? []), ...extraFilters]
    return {
      ...merged,
      filters: filters.length > 0 ? filters : undefined,
      listViewKey,
    }
  }, [base, runtime, isLoading, listViewKey, fieldAliases, projectedCustomFieldTypes])
}
