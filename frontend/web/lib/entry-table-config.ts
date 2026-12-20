import type { EntryTableConfig } from "@lumiere/ui"
import type { FormField } from "@lumiere/ui"
import type { TFunction } from "i18next"

// Sample product form fields for view/edit modal
export const getProductFormFields = (t: TFunction): FormField[] => [
  {
    id: "image",
    name: "image",
    type: "text",
    label: t("demo.tables.products.form.imageUrl"),
    placeholder: t("demo.tables.products.form.imagePlaceholder"),
    width: "full",
  },
  {
    id: "name",
    name: "name",
    type: "text",
    label: t("demo.tables.products.form.productName"),
    placeholder: t("demo.tables.products.form.productPlaceholder"),
    required: true,
    width: "1/2",
  },
  {
    id: "sku",
    name: "sku",
    type: "text",
    label: t("demo.tables.products.form.sku"),
    placeholder: t("demo.tables.products.form.skuPlaceholder"),
    width: "1/2",
  },
  {
    id: "category",
    name: "category",
    type: "select",
    label: t("demo.tables.products.form.category"),
    width: "1/2",
    options: [
      { value: "electronics", label: t("demo.tables.products.categories.electronics") },
      { value: "clothing", label: t("demo.tables.products.categories.clothing") },
      { value: "furniture", label: t("demo.tables.products.categories.furniture") },
      { value: "food", label: t("demo.tables.products.categories.food") },
    ],
  },
  {
    id: "price",
    name: "price",
    type: "number",
    label: t("demo.tables.products.form.price"),
    placeholder: t("demo.tables.products.form.pricePlaceholder"),
    required: true,
    width: "1/2",
  },
  {
    id: "stock",
    name: "stock",
    type: "number",
    label: t("demo.tables.products.form.stockQuantity"),
    placeholder: t("demo.tables.products.form.stockPlaceholder"),
    width: "1/2",
  },
  {
    id: "status",
    name: "status",
    type: "select",
    label: t("demo.tables.products.form.status"),
    width: "1/2",
    options: [
      { value: "active", label: t("demo.tables.products.status.active") },
      { value: "inactive", label: t("demo.tables.products.status.inactive") },
      { value: "out_of_stock", label: t("demo.tables.products.status.outOfStock") },
    ],
  },
  {
    id: "description",
    name: "description",
    type: "textarea",
    label: t("demo.tables.products.form.description"),
    placeholder: t("demo.tables.products.form.descriptionPlaceholder"),
    width: "full",
    rows: 3,
  },
  {
    id: "featured",
    name: "featured",
    type: "switch",
    label: t("demo.tables.products.form.featured"),
    width: "1/2",
  },
]

// Product table configuration
export const getProductTableConfig = (t: TFunction): EntryTableConfig => ({
  id: "products",
  title: t("demo.tables.products.title"),
  description: t("demo.tables.products.description"),
  columns: [
    {
      id: "image",
      key: "image",
      label: t("demo.tables.products.columns.image"),
      type: "image",
      size: "sm",
      rounded: true,
      width: "sm",
    },
    {
      id: "name",
      key: "name",
      label: t("demo.tables.products.columns.name"),
      type: "text",
      sortable: true,
      width: "lg",
    },
    {
      id: "sku",
      key: "sku",
      label: t("demo.tables.products.columns.sku"),
      type: "text",
      width: "md",
    },
    {
      id: "category",
      key: "category",
      label: t("demo.tables.products.columns.category"),
      type: "badge",
      variants: {
        electronics: { label: t("demo.tables.products.categories.electronics"), color: "info" },
        clothing: { label: t("demo.tables.products.categories.clothing"), color: "primary" },
        furniture: { label: t("demo.tables.products.categories.furniture"), color: "warning" },
        food: { label: t("demo.tables.products.categories.food"), color: "success" },
      },
    },
    {
      id: "price",
      key: "price",
      label: t("demo.tables.products.columns.price"),
      type: "currency",
      sortable: true,
      align: "right",
    },
    {
      id: "stock",
      key: "stock",
      label: t("demo.tables.products.columns.stock"),
      type: "number",
      sortable: true,
      align: "right",
    },
    {
      id: "status",
      key: "status",
      label: t("demo.tables.products.columns.status"),
      type: "status",
      statuses: {
        active: { label: t("demo.tables.products.status.active"), color: "green", icon: "check" },
        inactive: { label: t("demo.tables.products.status.inactive"), color: "gray", icon: "minus" },
        out_of_stock: { label: t("demo.tables.products.status.outOfStock"), color: "red", icon: "x" },
      },
    },
  ],
  formFields: getProductFormFields(t),
  features: {
    search: true,
    sort: true,
    pagination: true,
    selection: true,
    export: true,
  },
  pageSize: 5,
  pageSizeOptions: [5, 10, 20],
  onRowClick: "view",
  actions: {
    view: true,
    edit: true,
    delete: true,
  },
  imagePlaceholder: "/placeholder-product.png",
})

// Customer table configuration
export const getCustomerFormFields = (t: TFunction): FormField[] => [
  {
    id: "avatar",
    name: "avatar",
    type: "text",
    label: t("demo.tables.customers.form.avatarUrl"),
    placeholder: t("demo.tables.customers.form.avatarPlaceholder"),
    width: "full",
  },
  {
    id: "name",
    name: "name",
    type: "text",
    label: t("demo.tables.customers.form.fullName"),
    required: true,
    width: "1/2",
  },
  {
    id: "email",
    name: "email",
    type: "email",
    label: t("demo.tables.customers.form.email"),
    required: true,
    width: "1/2",
  },
  {
    id: "phone",
    name: "phone",
    type: "tel",
    label: t("demo.tables.customers.form.phone"),
    width: "1/2",
  },
  {
    id: "company",
    name: "company",
    type: "text",
    label: t("demo.tables.customers.form.company"),
    width: "1/2",
  },
  {
    id: "tier",
    name: "tier",
    type: "select",
    label: t("demo.tables.customers.form.tier"),
    width: "1/2",
    options: [
      { value: "bronze", label: t("demo.tables.customers.tiers.bronze") },
      { value: "silver", label: t("demo.tables.customers.tiers.silver") },
      { value: "gold", label: t("demo.tables.customers.tiers.gold") },
      { value: "platinum", label: t("demo.tables.customers.tiers.platinum") },
    ],
  },
  {
    id: "status",
    name: "status",
    type: "select",
    label: t("demo.tables.customers.form.status"),
    width: "1/2",
    options: [
      { value: "active", label: t("demo.tables.customers.status.active") },
      { value: "inactive", label: t("demo.tables.customers.status.inactive") },
      { value: "pending", label: t("demo.tables.customers.status.pending") },
    ],
  },
  {
    id: "notes",
    name: "notes",
    type: "textarea",
    label: t("demo.tables.customers.form.notes"),
    width: "full",
    rows: 3,
  },
]

export const getCustomerTableConfig = (t: TFunction): EntryTableConfig => ({
  id: "customers",
  title: t("demo.tables.customers.title"),
  description: t("demo.tables.customers.description"),
  columns: [
    {
      id: "avatar",
      key: "avatar",
      label: "",
      type: "avatar",
      fallbackKey: "name",
      size: "sm",
      width: "xs",
    },
    {
      id: "name",
      key: "name",
      label: t("demo.tables.customers.columns.name"),
      type: "text",
      sortable: true,
      width: "lg",
    },
    {
      id: "email",
      key: "email",
      label: t("demo.tables.customers.columns.email"),
      type: "text",
      width: "lg",
    },
    {
      id: "company",
      key: "company",
      label: t("demo.tables.customers.columns.company"),
      type: "text",
      width: "md",
    },
    {
      id: "tier",
      key: "tier",
      label: t("demo.tables.customers.columns.tier"),
      type: "badge",
      variants: {
        bronze: { label: t("demo.tables.customers.tiers.bronze"), color: "default" },
        silver: { label: t("demo.tables.customers.tiers.silver"), color: "secondary" },
        gold: { label: t("demo.tables.customers.tiers.gold"), color: "warning" },
        platinum: { label: t("demo.tables.customers.tiers.platinum"), color: "primary" },
      },
    },
    {
      id: "totalSpent",
      key: "totalSpent",
      label: t("demo.tables.customers.columns.totalSpent"),
      type: "currency",
      sortable: true,
      align: "right",
    },
    {
      id: "status",
      key: "status",
      label: t("demo.tables.customers.columns.status"),
      type: "status",
      statuses: {
        active: { label: t("demo.tables.customers.status.active"), color: "green", icon: "check" },
        inactive: { label: t("demo.tables.customers.status.inactive"), color: "gray", icon: "minus" },
        pending: { label: t("demo.tables.customers.status.pending"), color: "yellow", icon: "clock" },
      },
    },
  ],
  formFields: getCustomerFormFields(t),
  features: {
    search: true,
    sort: true,
    pagination: true,
    selection: true,
  },
  pageSize: 5,
  onRowClick: "view",
  actions: {
    view: true,
    edit: true,
    delete: true,
  },
})

// Backward compatibility exports
import { i18n } from "@lumiere/i18n"
export const productFormFields = getProductFormFields(i18n.t.bind(i18n))
export const productTableConfig = getProductTableConfig(i18n.t.bind(i18n))
export const customerFormFields = getCustomerFormFields(i18n.t.bind(i18n))
export const customerTableConfig = getCustomerTableConfig(i18n.t.bind(i18n))