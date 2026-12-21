// Finance & Accounting Module Types

export type InvoiceStatus = "draft" | "sent" | "viewed" | "partial" | "paid" | "overdue" | "cancelled"
export type PaymentMethod = "bank_transfer" | "credit_card" | "check" | "cash" | "paypal" | "stripe"
export type PaymentStatus = "pending" | "processing" | "completed" | "failed" | "refunded"
export type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense"
export type TransactionType = "debit" | "credit"
export type BillStatus = "draft" | "pending" | "approved" | "partial" | "paid" | "overdue" | "cancelled"

// Invoice Types
export interface InvoiceLineItem {
  id: string
  description: string
  quantity: number
  unitPrice: number
  taxRate: number
  discount: number
  total: number
  productId?: string
}

export interface Invoice {
  id: string
  invoiceNumber: string
  customerId: string
  customerName: string
  customerEmail: string
  customerAddress: string
  status: InvoiceStatus
  issueDate: string
  dueDate: string
  lineItems: InvoiceLineItem[]
  subtotal: number
  taxTotal: number
  discountTotal: number
  total: number
  amountPaid: number
  amountDue: number
  notes?: string
  terms?: string
  currency: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

// Payment Types
export interface Payment {
  id: string
  paymentNumber: string
  type: "incoming" | "outgoing"
  relatedType: "invoice" | "bill"
  relatedId: string
  relatedNumber: string
  amount: number
  currency: string
  method: PaymentMethod
  status: PaymentStatus
  transactionId?: string
  paidBy: string
  paidTo: string
  paidAt: string
  notes?: string
  createdBy: string
  createdAt: string
}

// Bill Types (Accounts Payable)
export interface BillLineItem {
  id: string
  description: string
  quantity: number
  unitPrice: number
  taxRate: number
  total: number
  accountId: string
  accountName: string
}

export interface Bill {
  id: string
  billNumber: string
  vendorId: string
  vendorName: string
  vendorEmail: string
  vendorAddress: string
  status: BillStatus
  billDate: string
  dueDate: string
  lineItems: BillLineItem[]
  subtotal: number
  taxTotal: number
  total: number
  amountPaid: number
  amountDue: number
  purchaseOrderId?: string
  notes?: string
  currency: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

// Vendor Types
export interface Vendor {
  id: string
  name: string
  email: string
  phone: string
  address: string
  city: string
  country: string
  taxId?: string
  paymentTerms: number // days
  currency: string
  bankAccount?: string
  bankName?: string
  notes?: string
  totalBilled: number
  totalPaid: number
  outstandingBalance: number
  createdAt: string
}

// Chart of Accounts
export interface Account {
  id: string
  code: string
  name: string
  type: AccountType
  parentId?: string
  description?: string
  balance: number
  currency: string
  isActive: boolean
  isSystemAccount: boolean
  createdAt: string
}

// Journal Entry (General Ledger)
export interface JournalEntryLine {
  id: string
  accountId: string
  accountCode: string
  accountName: string
  description: string
  debit: number
  credit: number
}

export interface JournalEntry {
  id: string
  entryNumber: string
  date: string
  description: string
  reference?: string
  referenceType?: "invoice" | "bill" | "payment" | "manual"
  referenceId?: string
  lines: JournalEntryLine[]
  totalDebit: number
  totalCredit: number
  isBalanced: boolean
  isPosted: boolean
  createdBy: string
  createdAt: string
  postedAt?: string
}

// Financial Summary
export interface FinancialSummary {
  totalReceivables: number
  totalPayables: number
  cashBalance: number
  revenueThisMonth: number
  expensesThisMonth: number
  netIncomeThisMonth: number
  overdueReceivables: number
  overduePayables: number
  invoicesPending: number
  billsPending: number
}

// Status configurations
export const invoiceStatusConfig: Record<InvoiceStatus, { label: string; color: string; bgColor: string }> = {
  draft: { label: "Draft", color: "text-muted-foreground", bgColor: "bg-muted" },
  sent: { label: "Sent", color: "text-info", bgColor: "bg-info/10" },
  viewed: { label: "Viewed", color: "text-category-3", bgColor: "bg-category-3/10" },
  partial: { label: "Partial", color: "text-warning", bgColor: "bg-warning/10" },
  paid: { label: "Paid", color: "text-success", bgColor: "bg-success/10" },
  overdue: { label: "Overdue", color: "text-destructive", bgColor: "bg-destructive/10" },
  cancelled: { label: "Cancelled", color: "text-muted-foreground", bgColor: "bg-muted" },
}

export const billStatusConfig: Record<BillStatus, { label: string; color: string; bgColor: string }> = {
  draft: { label: "Draft", color: "text-muted-foreground", bgColor: "bg-muted" },
  pending: { label: "Pending", color: "text-info", bgColor: "bg-info/10" },
  approved: { label: "Approved", color: "text-category-3", bgColor: "bg-category-3/10" },
  partial: { label: "Partial", color: "text-warning", bgColor: "bg-warning/10" },
  paid: { label: "Paid", color: "text-success", bgColor: "bg-success/10" },
  overdue: { label: "Overdue", color: "text-destructive", bgColor: "bg-destructive/10" },
  cancelled: { label: "Cancelled", color: "text-muted-foreground", bgColor: "bg-muted" },
}

export const paymentMethodConfig: Record<PaymentMethod, { label: string; icon: string }> = {
  bank_transfer: { label: "Bank Transfer", icon: "building" },
  credit_card: { label: "Credit Card", icon: "credit-card" },
  check: { label: "Check", icon: "file-text" },
  cash: { label: "Cash", icon: "banknote" },
  paypal: { label: "PayPal", icon: "wallet" },
  stripe: { label: "Stripe", icon: "credit-card" },
}

export const accountTypeConfig: Record<AccountType, { label: string; color: string; normalBalance: TransactionType }> = {
  asset: { label: "Asset", color: "text-category-1", normalBalance: "debit" },
  liability: { label: "Liability", color: "text-category-2", normalBalance: "credit" },
  equity: { label: "Equity", color: "text-category-3", normalBalance: "credit" },
  revenue: { label: "Revenue", color: "text-category-4", normalBalance: "credit" },
  expense: { label: "Expense", color: "text-category-5", normalBalance: "debit" },
}

// ── POS Types ────────────────────────────────────────────────────────────────

export type POSOrderStatus = "open" | "paid" | "refunded" | "voided"
export type POSPaymentMethod = "cash" | "card" | "bank" | "digitalwallet" | "split" | "voucher"

export interface POSProduct {
  id: string
  name: string
  sku: string
  price: number
  taxRate: number
  category: string
  stock: number
  imageColor: string // tailwind bg colour class for placeholder
}

export interface POSCartItem {
  product: POSProduct
  quantity: number
  discountPct: number
  lineTotal: number
}

export interface POSOrder {
  id: string
  orderNumber: string
  cashier: string
  items: POSCartItem[]
  subtotal: number
  taxTotal: number
  discountTotal: number
  total: number
  amountTendered: number
  change: number
  paymentMethod: POSPaymentMethod
  tenders?: readonly { label: string; amount: number }[]
  status: POSOrderStatus
  createdAt: string
}

export const posProducts: POSProduct[] = [
  { id: "pos-1", name: "Wireless Keyboard", sku: "WKB-001", price: 79.99, taxRate: 8, category: "Electronics", stock: 24, imageColor: "bg-info" },
  { id: "pos-2", name: "USB-C Hub (7-in-1)", sku: "UCH-007", price: 49.99, taxRate: 8, category: "Electronics", stock: 41, imageColor: "bg-category-1" },
  { id: "pos-3", name: "Ergonomic Mouse", sku: "EM-003", price: 59.99, taxRate: 8, category: "Electronics", stock: 18, imageColor: "bg-category-3" },
  { id: "pos-4", name: "Monitor Stand", sku: "MS-002", price: 34.99, taxRate: 8, category: "Accessories", stock: 32, imageColor: "bg-neutral-500" },
  { id: "pos-5", name: "Desk Organizer", sku: "DO-005", price: 19.99, taxRate: 6, category: "Office", stock: 55, imageColor: "bg-warning" },
  { id: "pos-6", name: "Notebook (A5)", sku: "NB-A5", price: 9.99, taxRate: 0, category: "Stationery", stock: 120, imageColor: "bg-success" },
  { id: "pos-7", name: "HDMI Cable 2m", sku: "HDMI-2M", price: 14.99, taxRate: 8, category: "Cables", stock: 78, imageColor: "bg-accent" },
  { id: "pos-8", name: "Webcam 1080p", sku: "WC-1080", price: 89.99, taxRate: 8, category: "Electronics", stock: 12, imageColor: "bg-category-7" },
  { id: "pos-9", name: "Mechanical Pencil", sku: "MP-05", price: 4.99, taxRate: 0, category: "Stationery", stock: 200, imageColor: "bg-destructive" },
  { id: "pos-10", name: "Cable Organizer Kit", sku: "COK-01", price: 12.99, taxRate: 6, category: "Accessories", stock: 65, imageColor: "bg-category-7" },
  { id: "pos-11", name: "LED Desk Lamp", sku: "LDL-03", price: 44.99, taxRate: 8, category: "Lighting", stock: 29, imageColor: "bg-primary" },
  { id: "pos-12", name: "Sticky Notes Pack", sku: "SNP-100", price: 6.99, taxRate: 0, category: "Stationery", stock: 300, imageColor: "bg-category-5" },
]

// ── Financial summary calculation ────────────────────────────────────────────
export function calculateFinancialSummary(
  invoices: Invoice[],
  bills: Bill[],
  accounts: Account[]
): FinancialSummary {
  const totalReceivables = invoices.reduce((sum, inv) => sum + inv.amountDue, 0)
  const totalPayables = bills.reduce((sum, bill) => sum + bill.amountDue, 0)
  const cashAccount = accounts.find(a => a.code === "1001")
  const cashBalance = cashAccount?.balance || 0

  const revenueAccounts = accounts.filter(a => a.type === "revenue")
  const expenseAccounts = accounts.filter(a => a.type === "expense")
  const revenueThisMonth = revenueAccounts.reduce((sum, a) => sum + a.balance, 0) * 0.15 // Approximate monthly
  const expensesThisMonth = expenseAccounts.reduce((sum, a) => sum + a.balance, 0) * 0.15

  const overdueInvoices = invoices.filter(inv => inv.status === "overdue")
  const overdueBills = bills.filter(bill => bill.status === "overdue")

  return {
    totalReceivables,
    totalPayables,
    cashBalance,
    revenueThisMonth,
    expensesThisMonth,
    netIncomeThisMonth: revenueThisMonth - expensesThisMonth,
    overdueReceivables: overdueInvoices.reduce((sum, inv) => sum + inv.amountDue, 0),
    overduePayables: overdueBills.reduce((sum, bill) => sum + bill.amountDue, 0),
    invoicesPending: invoices.filter(inv => ["sent", "viewed", "partial"].includes(inv.status)).length,
    billsPending: bills.filter(bill => ["pending", "approved", "partial"].includes(bill.status)).length,
  }
}
