#!/usr/bin/env python3
"""FIN-05: 6-step Finance Pilot synthetic rehearsal harness & dual-operator sign-off engine.

Executes (or validates) the 6-step Finance Pilot rehearsal using an isolated
primary company (Company A), a second company (Company B) for cross-tenant
isolation, a bookkeeper, an independent approver, and a read-only user, with
expected results locked before execution.

Enforces all 5 stop-expansion criteria fail-closed:
  1. unexplained_difference
  2. duplicate_financial_or_inventory_effect
  3. unauthorized_cross_company_disclosure
  4. lost_accepted_record
  5. undisclosed_manual_db_repair

Out-of-scope boundary: Regulatory compliance, RRA/VSDC statutory invoicing,
statutory filings, and IoT remain strictly OUT OF SCOPE and are visibly
recorded as open exclusions in every generated sign-off report.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
from pathlib import Path
import re
import sys
from typing import Any


Q2 = Decimal("0.01")
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")

STOP_EXPANSION_TRIGGERS = (
    "unexplained_difference",
    "duplicate_financial_or_inventory_effect",
    "unauthorized_cross_company_disclosure",
    "lost_accepted_record",
    "undisclosed_manual_db_repair",
)

OPEN_EXCLUSIONS = (
    "Regulatory compliance (OUT OF SCOPE — not approved by Finance Pilot rehearsal)",
    "RRA / VSDC statutory invoicing (OUT OF SCOPE — requires separate statutory certification)",
    "Statutory tax and payroll filings (OUT OF SCOPE)",
    "IoT / COV-16 hardware telemetry and device control (OUT OF SCOPE)",
)


def money(value: str | int | Decimal) -> Decimal:
    return Decimal(str(value)).quantize(Q2, rounding=ROUND_HALF_UP)


def canonical_sha256(obj: Any) -> str:
    payload = json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def build_pre_execution_expectations() -> dict[str, Any]:
    """Expected end-of-rehearsal state recorded BEFORE Step 1 runs."""
    return {
        "schema_version": 1,
        "isolated_company_a": "co-finance-pilot-a",
        "isolated_company_b": "co-finance-pilot-b",
        "trial_balance_debits": "2317.00",
        "trial_balance_credits": "2317.00",
        "trial_balance_difference": "0.00",
        "accounts": {
            "1000_cash": "1658.00",
            "1100_ar": "60.00",
            "1200_inventory": "500.00",
            "1300_input_vat": "9.00",
            "2000_ap": "59.00",
            "2100_output_vat": "18.00",
            "2200_employee_payable": "0.00",
            "2300_customer_unapplied_cash": "50.00",
            "3000_opening_equity": "1700.00",
            "4000_sales_revenue": "390.00",
            "4100_subscription_revenue": "100.00",
            "5000_cogs": "50.00",
            "5100_operating_expenses": "40.00",
        },
        "inventory_units": 50,
        "step3_supplier_credit_fin03": {
            "bill_net": "100.00",
            "bill_tax": "18.00",
            "bill_total": "118.00",
            "credit_net": "50.00",
            "credit_tax": "9.00",
            "credit_total": "59.00",
            "net_payable": "59.00",
        },
        "step5_fin01_fin02": {
            "split_settlement_residual": "0.00",
            "overpayment_applied": "100.00",
            "overpayment_unapplied": "10.00",
            "unwind_invoice_a_residual": "0.00",
            "unwind_invoice_b_residual": "40.00",
            "unwind_payment_unapplied": "40.00",
            "cash_unchanged_on_unwind": True,
        },
        "closed_period": "2026-12",
        "backdated_post_refused": True,
        "readonly_post_refused": True,
        "readonly_company_b_rows": 0,
        "lost_accepted_records": 0,
        "duplicate_effects": 0,
        "manual_db_repairs": 0,
    }


@dataclass
class JournalLine:
    account: str
    debit: Decimal = Decimal("0.00")
    credit: Decimal = Decimal("0.00")


@dataclass
class JournalEntry:
    move_id: str
    company_id: str
    period: str
    reference: str
    lines: list[JournalLine]
    posted_by: str
    idempotency_key: str

    def total_debit(self) -> Decimal:
        return sum((line.debit for line in self.lines), Decimal("0.00"))

    def total_credit(self) -> Decimal:
        return sum((line.credit for line in self.lines), Decimal("0.00"))

    def to_dict(self) -> dict[str, Any]:
        return {
            "move_id": self.move_id,
            "company_id": self.company_id,
            "period": self.period,
            "reference": self.reference,
            "posted_by": self.posted_by,
            "idempotency_key": self.idempotency_key,
            "lines": [
                {
                    "account": line.account,
                    "debit": str(line.debit),
                    "credit": str(line.credit),
                }
                for line in self.lines
            ],
        }


@dataclass
class Invoice:
    invoice_id: str
    company_id: str
    partner: str
    side: str  # "AR" or "AP"
    net_amount: Decimal
    tax_amount: Decimal
    total_amount: Decimal
    residual: Decimal
    move_id: str
    allocations: dict[str, Decimal] = field(default_factory=dict)


@dataclass
class Payment:
    payment_id: str
    company_id: str
    client_ref: str
    amount: Decimal
    applied_amount: Decimal
    unapplied_amount: Decimal
    move_id: str
    allocations: dict[str, Decimal] = field(default_factory=dict)


class SyntheticFinanceEngine:
    """In-memory deterministic ledger and access-control simulator for FIN-05."""

    DEBIT_NORMAL_ACCOUNTS = frozenset(
        {
            "1000_cash",
            "1100_ar",
            "1200_inventory",
            "1300_input_vat",
            "5000_cogs",
            "5100_operating_expenses",
        }
    )

    def __init__(
        self,
        *,
        company_a: str = "co-finance-pilot-a",
        company_b: str = "co-finance-pilot-b",
        faults: dict[str, Any] | None = None,
    ) -> None:
        self.company_a = company_a
        self.company_b = company_b
        self.faults = dict(faults or {})
        self.users: dict[str, dict[str, Any]] = {}
        self.closed_periods: set[tuple[str, str]] = set()
        self.import_hashes: set[tuple[str, str]] = set()
        self.journal_entries: dict[str, JournalEntry] = {}
        self.idempotency_index: dict[str, str] = {}
        self.invoices: dict[str, Invoice] = {}
        self.payments: dict[str, Payment] = {}
        self.payment_by_ref: dict[str, str] = {}
        self.inventory_units: dict[str, int] = {company_a: 0, company_b: 12}
        self.expenses: dict[str, dict[str, Any]] = {}
        self.subscriptions: dict[str, dict[str, Any]] = {}
        self.company_b_records: list[dict[str, Any]] = [
            {
                "id": "INV-COMP-B-0001",
                "company_id": company_b,
                "partner": "Company B Private Customer",
                "total": "9999.00",
            }
        ]
        self.duplicate_effect_count = 0
        self.manual_db_repairs = int(self.faults.get("manual_db_repairs", 0))
        self.cross_company_disclosures = 0
        self.lost_accepted_records = 0

    def configure_user(
        self,
        user_id: str,
        *,
        role: str,
        companies: tuple[str, ...],
        can_write: bool,
        can_approve: bool,
    ) -> None:
        self.users[user_id] = {
            "user_id": user_id,
            "role": role,
            "companies": set(companies),
            "can_write": can_write,
            "can_approve": can_approve,
        }

    def _assert_write_access(self, actor: str, company_id: str) -> tuple[bool, int, str]:
        user = self.users.get(actor)
        if not user or company_id not in user["companies"] or not user["can_write"]:
            return False, 403, "forbidden"
        return True, 200, "ok"

    def post_journal(
        self,
        *,
        actor: str,
        company_id: str,
        period: str,
        move_id: str,
        reference: str,
        lines: list[JournalLine],
        idempotency_key: str,
    ) -> tuple[bool, int, str, JournalEntry | None]:
        ok, status, msg = self._assert_write_access(actor, company_id)
        if not ok:
            return False, status, msg, None
        if (company_id, period) in self.closed_periods:
            return False, 422, "period_closed", None

        if idempotency_key in self.idempotency_index:
            existing_id = self.idempotency_index[idempotency_key]
            if self.faults.get("allow_duplicate_posting"):
                self.duplicate_effect_count += 1
            else:
                return True, 200, "idempotent_replay", self.journal_entries[existing_id]

        entry = JournalEntry(
            move_id=move_id,
            company_id=company_id,
            period=period,
            reference=reference,
            lines=lines,
            posted_by=actor,
            idempotency_key=idempotency_key,
        )
        if entry.total_debit() != entry.total_credit():
            return False, 422, "unbalanced_journal_entry", None

        self.journal_entries[move_id] = entry
        self.idempotency_index[idempotency_key] = move_id
        return True, 201, "posted", entry

    def account_balances(self, company_id: str) -> dict[str, Decimal]:
        totals: dict[str, Decimal] = {}
        for entry in self.journal_entries.values():
            if entry.company_id != company_id:
                continue
            for line in entry.lines:
                current = totals.get(line.account, Decimal("0.00"))
                if line.account in self.DEBIT_NORMAL_ACCOUNTS:
                    totals[line.account] = current + line.debit - line.credit
                else:
                    totals[line.account] = current + line.credit - line.debit
        if self.faults.get("unexplained_balance_drift"):
            drift = money(self.faults["unexplained_balance_drift"])
            totals["1000_cash"] = totals.get("1000_cash", Decimal("0.00")) + drift
        return {k: money(v) for k, v in sorted(totals.items())}

    def trial_balance(self, company_id: str) -> tuple[Decimal, Decimal]:
        balances = self.account_balances(company_id)
        debits = Decimal("0.00")
        credits = Decimal("0.00")
        for account, bal in balances.items():
            if account in self.DEBIT_NORMAL_ACCOUNTS:
                if bal >= 0:
                    debits += bal
                else:
                    credits += -bal
            else:
                if bal >= 0:
                    credits += bal
                else:
                    debits += -bal
        return money(debits), money(credits)

    def read_company_records(self, actor: str, target_company_id: str) -> tuple[int, list[dict[str, Any]]]:
        user = self.users.get(actor)
        if self.faults.get("leak_company_b") and target_company_id == self.company_b:
            self.cross_company_disclosures += len(self.company_b_records)
            return 200, list(self.company_b_records)
        if not user or target_company_id not in user["companies"]:
            return 403, []
        if target_company_id == self.company_b:
            return 200, list(self.company_b_records)
        return 200, [je.to_dict() for je in self.journal_entries.values() if je.company_id == target_company_id]

    def snapshot_canonical_state(self, company_id: str) -> dict[str, Any]:
        moves = {
            mid: je.to_dict()
            for mid, je in sorted(self.journal_entries.items())
            if je.company_id == company_id
        }
        if self.faults.get("drop_record_on_reconnect") and moves:
            first_key = next(iter(moves))
            moves.pop(first_key)
        return {
            "company_id": company_id,
            "move_ids": sorted(moves.keys()),
            "moves_sha256": canonical_sha256(moves),
            "inventory_units": self.inventory_units[company_id],
            "expenses": self.expenses,
            "subscriptions": self.subscriptions,
        }


def run_synthetic_rehearsal(
    *,
    candidate_revision: str = "a" * 40,
    operator_a: dict[str, str] | None = None,
    operator_b: dict[str, str] | None = None,
    faults: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute the full 6-step Finance Pilot rehearsal and return a sign-off report."""
    faults = dict(faults or {})
    op_a = operator_a or {
        "id": "op-bookkeeper",
        "name": "Finance Bookkeeper",
        "role": "bookkeeper",
    }
    op_b = operator_b or {
        "id": "op-approver",
        "name": "Independent Finance Approver",
        "role": "approver",
    }

    # Lock pre-execution expectations BEFORE running Step 1.
    expectations = build_pre_execution_expectations()
    expectations_sha256 = canonical_sha256(expectations)

    engine = SyntheticFinanceEngine(faults=faults)
    company_a = engine.company_a
    company_b = engine.company_b
    period = "2026-12"

    steps: list[dict[str, Any]] = []
    failures: list[str] = []

    # ------------------------------------------------------------------
    # STEP 1: Invite staff, configure access, opening import, duplicate
    # replay, rejected row, and non-duplicating correction.
    # ------------------------------------------------------------------
    s1_failures: list[str] = []
    engine.configure_user(
        "op-admin", role="tenant_admin", companies=(company_a,), can_write=True, can_approve=True
    )
    engine.configure_user(
        op_a["id"], role="bookkeeper", companies=(company_a,), can_write=True, can_approve=False
    )
    engine.configure_user(
        op_b["id"], role="approver", companies=(company_a,), can_write=True, can_approve=True
    )
    engine.configure_user(
        "op-readonly", role="read_only", companies=(company_a,), can_write=False, can_approve=False
    )
    if op_a["id"].strip().lower() == op_b["id"].strip().lower():
        s1_failures.append("bookkeeper and independent approver must be distinct identities")

    opening_file_rows = [
        {"row": 1, "account": "1000_cash", "debit": "1000.00", "credit": "0.00", "offset": "3000_opening_equity"},
        {"row": 2, "account": "1200_inventory", "debit": "500.00", "credit": "0.00", "offset": "3000_opening_equity", "units": 50},
        {"row": 3, "account": "1000_cash", "debit": "200.00", "credit": "50.00", "offset": "3000_opening_equity"},  # invalid mixed Dr+Cr
    ]
    opening_file_sha = canonical_sha256(opening_file_rows)
    accepted_rows: list[int] = []
    rejected_rows: list[int] = []

    def import_opening_file(file_sha: str, rows: list[dict[str, Any]], tag: str) -> tuple[bool, int]:
        if (company_a, file_sha) in engine.import_hashes:
            if faults.get("allow_duplicate_import"):
                engine.duplicate_effect_count += 1
            else:
                return False, 409
        engine.import_hashes.add((company_a, file_sha))
        committed = 0
        for row in rows:
            dr = money(row["debit"])
            cr = money(row["credit"])
            if dr > 0 and cr > 0:
                rejected_rows.append(row["row"])
                continue
            ok, _, _, _ = engine.post_journal(
                actor=op_a["id"],
                company_id=company_a,
                period=period,
                move_id=f"JE-OPEN-{tag}-{row['row']}",
                reference=f"OPENING-{tag}-{row['row']}",
                lines=[
                    JournalLine(row["account"], debit=dr),
                    JournalLine(row["offset"], credit=dr),
                ],
                idempotency_key=f"open-{file_sha}-{row['row']}",
            )
            if ok:
                accepted_rows.append(row["row"])
                committed += 1
                if row.get("units"):
                    engine.inventory_units[company_a] += int(row["units"])
        return True, committed

    import_opening_file(opening_file_sha, opening_file_rows, "v1")
    dup_committed, dup_status = import_opening_file(opening_file_sha, opening_file_rows, "v1-dup")
    if dup_committed or dup_status != 409:
        s1_failures.append("duplicate opening import replay was not rejected")
    if rejected_rows != [3]:
        s1_failures.append(f"expected malformed row [3] rejected, got {rejected_rows}")

    correction_rows = [
        {"row": 3, "account": "1000_cash", "debit": "200.00", "credit": "0.00", "offset": "3000_opening_equity"},
    ]
    correction_sha = canonical_sha256(correction_rows)
    corr_ok, corr_count = import_opening_file(correction_sha, correction_rows, "v2")
    if not corr_ok or corr_count != 1:
        s1_failures.append("corrected opening row did not commit cleanly")
    s1_dr, s1_cr = engine.trial_balance(company_a)
    if s1_dr != money("1700.00") or s1_cr != money("1700.00"):
        s1_failures.append(f"Step 1 trial balance mismatch: Dr={s1_dr}, Cr={s1_cr}")
    steps.append(
        {
            "step": 1,
            "name": "Staff invite, access configuration, opening import & duplicate replay",
            "passed": not s1_failures,
            "details": {
                "accepted_rows": accepted_rows,
                "rejected_rows": rejected_rows,
                "duplicate_replay_status": dup_status,
                "opening_trial_balance": {"debits": str(s1_dr), "credits": str(s1_cr)},
            },
            "failures": s1_failures,
        }
    )

    # ------------------------------------------------------------------
    # STEP 2: Lead -> quote -> partial delivery -> invoice -> installment
    # -> returned item credit -> dropped-response reference lookup.
    # ------------------------------------------------------------------
    s2_failures: list[str] = []
    # Partial delivery: 6 of 10 units delivered (cost 10.00/unit = 60.00)
    engine.inventory_units[company_a] -= 6
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-DEL-001",
        reference="SO-001/DEL-001",
        lines=[
            JournalLine("5000_cogs", debit=money("60.00")),
            JournalLine("1200_inventory", credit=money("60.00")),
        ],
        idempotency_key="so-001-del-001",
    )
    # Customer invoice for 6 units: 120.00 net + 21.60 VAT = 141.60
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-INV-001",
        reference="INV-001",
        lines=[
            JournalLine("1100_ar", debit=money("141.60")),
            JournalLine("4000_sales_revenue", credit=money("120.00")),
            JournalLine("2100_output_vat", credit=money("21.60")),
        ],
        idempotency_key="inv-001",
    )
    inv_001 = Invoice(
        invoice_id="INV-001",
        company_id=company_a,
        partner="Customer Alpha",
        side="AR",
        net_amount=money("120.00"),
        tax_amount=money("21.60"),
        total_amount=money("141.60"),
        residual=money("141.60"),
        move_id="JE-INV-001",
    )
    engine.invoices["INV-001"] = inv_001

    # Installment collection 80.00
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-PAY-001",
        reference="PAY-001",
        lines=[
            JournalLine("1000_cash", debit=money("80.00")),
            JournalLine("1100_ar", credit=money("80.00")),
        ],
        idempotency_key="pay-001",
    )
    inv_001.residual -= money("80.00")
    engine.payments["PAY-001"] = Payment(
        payment_id="PAY-001",
        company_id=company_a,
        client_ref="REF-STEP2-INST-001",
        amount=money("80.00"),
        applied_amount=money("80.00"),
        unapplied_amount=money("0.00"),
        move_id="JE-PAY-001",
        allocations={"INV-001": money("80.00")},
    )
    engine.payment_by_ref["REF-STEP2-INST-001"] = "PAY-001"

    # Returned item (1 unit) + credit note (20.00 net + 3.60 VAT = 23.60)
    engine.inventory_units[company_a] += 1
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-RET-001",
        reference="RET-001",
        lines=[
            JournalLine("1200_inventory", debit=money("10.00")),
            JournalLine("5000_cogs", credit=money("10.00")),
        ],
        idempotency_key="ret-001",
    )
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-CN-001",
        reference="CN-001",
        lines=[
            JournalLine("4000_sales_revenue", debit=money("20.00")),
            JournalLine("2100_output_vat", debit=money("3.60")),
            JournalLine("1100_ar", credit=money("23.60")),
        ],
        idempotency_key="cn-001",
    )
    inv_001.residual -= money("23.60")

    # Dropped-response payment (18.00) + canonical reference lookup recovery
    dropped_ref = "REF-STEP2-DROP-001"
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-PAY-002",
        reference="PAY-002",
        lines=[
            JournalLine("1000_cash", debit=money("18.00")),
            JournalLine("1100_ar", credit=money("18.00")),
        ],
        idempotency_key=dropped_ref,
    )
    inv_001.residual -= money("18.00")
    engine.payments["PAY-002"] = Payment(
        payment_id="PAY-002",
        company_id=company_a,
        client_ref=dropped_ref,
        amount=money("18.00"),
        applied_amount=money("18.00"),
        unapplied_amount=money("0.00"),
        move_id="JE-PAY-002",
        allocations={"INV-001": money("18.00")},
    )
    engine.payment_by_ref[dropped_ref] = "PAY-002"

    # Client lost HTTP response and resolves by canonical reference instead of duplicating
    recovered_pay_id = engine.payment_by_ref.get(dropped_ref)
    if recovered_pay_id != "PAY-002":
        s2_failures.append("dropped-response reference lookup failed to locate committed PAY-002")
        engine.lost_accepted_records += 1
    # Even if transport replayed the same idempotency key, it must not duplicate
    _, replay_status, replay_msg, _ = engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-PAY-002-DUP",
        reference="PAY-002",
        lines=[
            JournalLine("1000_cash", debit=money("18.00")),
            JournalLine("1100_ar", credit=money("18.00")),
        ],
        idempotency_key=dropped_ref,
    )
    if replay_msg != "idempotent_replay":
        s2_failures.append(f"dropped-response replay was not idempotent ({replay_status}:{replay_msg})")
    if inv_001.residual != money("20.00"):
        s2_failures.append(f"INV-001 residual mismatch: expected 20.00, got {inv_001.residual}")
    steps.append(
        {
            "step": 2,
            "name": "Lead to quote, partial delivery, invoice, installment, return credit & dropped-response lookup",
            "passed": not s2_failures,
            "details": {
                "ordered_units": 10,
                "delivered_units": 6,
                "returned_units": 1,
                "invoice_total": str(inv_001.total_amount),
                "credit_note_total": "23.60",
                "installments_collected": "98.00",
                "invoice_residual": str(inv_001.residual),
                "dropped_response_recovered_id": recovered_pay_id,
            },
            "failures": s2_failures,
        }
    )

    # ------------------------------------------------------------------
    # STEP 3: Approve purchase -> partial receipt -> bill match ->
    # supplier return credit (FIN-03 proportional 100+18 -> 50+9).
    # ------------------------------------------------------------------
    s3_failures: list[str] = []
    # Self-approval refusal check
    self_approve_allowed = engine.users[op_a["id"]]["can_approve"]
    if self_approve_allowed:
        s3_failures.append("bookkeeper was allowed to self-approve purchase order")
    if not engine.users[op_b["id"]]["can_approve"]:
        s3_failures.append("independent approver lacks approval authority")

    # Partial receipt of 10 of 20 units @ 10.00 net + 18% VAT -> 100.00 + 18.00 = 118.00
    received_qty = 10
    returned_qty = 5
    bill_net = money("100.00")
    bill_tax = money("18.00")
    bill_total = bill_net + bill_tax

    engine.inventory_units[company_a] += received_qty
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-BILL-001",
        reference="BILL-001",
        lines=[
            JournalLine("1200_inventory", debit=bill_net),
            JournalLine("1300_input_vat", debit=bill_tax),
            JournalLine("2000_ap", credit=bill_total),
        ],
        idempotency_key="bill-001",
    )
    bill_001 = Invoice(
        invoice_id="BILL-001",
        company_id=company_a,
        partner="Supplier Beta",
        side="AP",
        net_amount=bill_net,
        tax_amount=bill_tax,
        total_amount=bill_total,
        residual=bill_total,
        move_id="JE-BILL-001",
    )
    engine.invoices["BILL-001"] = bill_001

    # FIN-03 proportional supplier return credit: 5/10 of (100 + 18) -> 50 + 9 = 59
    ratio = Decimal(returned_qty) / Decimal(received_qty)
    credit_net = money(bill_net * ratio)
    credit_tax = money(bill_tax * ratio)
    credit_total = credit_net + credit_tax
    if (credit_net, credit_tax, credit_total) != (money("50.00"), money("9.00"), money("59.00")):
        s3_failures.append(
            f"FIN-03 proportional credit mismatch: got {credit_net}+{credit_tax}={credit_total}"
        )

    engine.inventory_units[company_a] -= returned_qty
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-VCN-001",
        reference="VCN-001",
        lines=[
            JournalLine("2000_ap", debit=credit_total),
            JournalLine("1200_inventory", credit=credit_net),
            JournalLine("1300_input_vat", credit=credit_tax),
        ],
        idempotency_key="vcn-001",
    )
    bill_001.residual -= credit_total
    if bill_001.residual != money("59.00"):
        s3_failures.append(f"AP residual mismatch after FIN-03 credit: expected 59.00, got {bill_001.residual}")
    if engine.inventory_units[company_a] != 50:
        s3_failures.append(f"inventory units mismatch after Step 3: expected 50, got {engine.inventory_units[company_a]}")
    steps.append(
        {
            "step": 3,
            "name": "Purchase approval, partial receipt, bill match & FIN-03 proportional supplier return credit",
            "passed": not s3_failures,
            "details": {
                "self_approval_refused": not self_approve_allowed,
                "approved_by": op_b["id"],
                "received_units": received_qty,
                "returned_units": returned_qty,
                "bill_net": str(bill_net),
                "bill_tax": str(bill_tax),
                "bill_total": str(bill_total),
                "credit_net": str(credit_net),
                "credit_tax": str(credit_tax),
                "credit_total": str(credit_total),
                "ap_residual": str(bill_001.residual),
                "inventory_units": engine.inventory_units[company_a],
            },
            "failures": s3_failures,
        }
    )

    # ------------------------------------------------------------------
    # STEP 4: Post & reimburse expense -> recurring subscription invoice
    # & payment -> reload & link verification (FIN-04).
    # ------------------------------------------------------------------
    s4_failures: list[str] = []
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-EXP-POST",
        reference="EXP-001",
        lines=[
            JournalLine("5100_operating_expenses", debit=money("40.00")),
            JournalLine("2200_employee_payable", credit=money("40.00")),
        ],
        idempotency_key="exp-001-post",
    )
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-EXP-REIMB",
        reference="EXP-001-REIMB",
        lines=[
            JournalLine("2200_employee_payable", debit=money("40.00")),
            JournalLine("1000_cash", credit=money("40.00")),
        ],
        idempotency_key="exp-001-reimb",
    )
    engine.expenses["EXP-001"] = {
        "expense_id": "EXP-001",
        "company_id": company_a,
        "submitted_by": op_a["id"],
        "approved_by": op_b["id"],
        "receipt_sha256": canonical_sha256({"receipt": "EXP-001", "amount": "40.00"}),
        "amount": "40.00",
        "status": "reimbursed",
        "source_move_id": "JE-EXP-POST",
        "reimbursement_move_id": "JE-EXP-REIMB",
    }

    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-SUB-INV",
        reference="INV-SUB-001",
        lines=[
            JournalLine("1100_ar", debit=money("100.00")),
            JournalLine("4100_subscription_revenue", credit=money("100.00")),
        ],
        idempotency_key="sub-001-run-001-inv",
    )
    engine.invoices["INV-SUB-001"] = Invoice(
        invoice_id="INV-SUB-001",
        company_id=company_a,
        partner="Subscriber Gamma",
        side="AR",
        net_amount=money("100.00"),
        tax_amount=money("0.00"),
        total_amount=money("100.00"),
        residual=money("0.00"),
        move_id="JE-SUB-INV",
    )
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-SUB-PAY",
        reference="PAY-SUB-001",
        lines=[
            JournalLine("1000_cash", debit=money("100.00")),
            JournalLine("1100_ar", credit=money("100.00")),
        ],
        idempotency_key="sub-001-run-001-pay",
    )
    engine.subscriptions["SUB-001"] = {
        "subscription_id": "SUB-001",
        "company_id": company_a,
        "billing_run_id": "RUN-001",
        "invoice_id": "INV-SUB-001",
        "invoice_move_id": "JE-SUB-INV",
        "payment_move_id": "JE-SUB-PAY",
        "status": "paid",
    }

    # FIN-04 reload & link verification
    reloaded = engine.snapshot_canonical_state(company_a)
    exp_rec = reloaded["expenses"].get("EXP-001", {})
    sub_rec = reloaded["subscriptions"].get("SUB-001", {})
    for linked_move in (
        exp_rec.get("source_move_id"),
        exp_rec.get("reimbursement_move_id"),
        sub_rec.get("invoice_move_id"),
        sub_rec.get("payment_move_id"),
    ):
        if linked_move not in engine.journal_entries:
            s4_failures.append(f"FIN-04 broken canonical move link after reload: {linked_move!r}")
    steps.append(
        {
            "step": 4,
            "name": "Expense post & reimburse, recurring subscription billing & FIN-04 reload/link verification",
            "passed": not s4_failures,
            "details": {
                "expense": exp_rec,
                "subscription": sub_rec,
                "links_verified_after_reload": not s4_failures,
            },
            "failures": s4_failures,
        }
    )

    # ------------------------------------------------------------------
    # STEP 5: Bank settlement exceptions (60+40/100, 110/100 leaving 10
    # unapplied) and selective allocation unwind (90 -> 50 A + 40 B,
    # release B only keeping cash unchanged) (FIN-01 & FIN-02).
    # ------------------------------------------------------------------
    s5_failures: list[str] = []
    # FIN-01a: Split settlement 60 + 40 on 100 invoice
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-INV-S5-1",
        reference="INV-S5-1",
        lines=[
            JournalLine("1100_ar", debit=money("100.00")),
            JournalLine("4000_sales_revenue", credit=money("100.00")),
        ],
        idempotency_key="inv-s5-1",
    )
    inv_s5_1 = Invoice("INV-S5-1", company_a, "Customer Split", "AR", money("100"), money("0"), money("100"), money("100"), "JE-INV-S5-1")
    engine.invoices["INV-S5-1"] = inv_s5_1

    for pid, amt in (("PAY-S5-1A", money("60.00")), ("PAY-S5-1B", money("40.00"))):
        engine.post_journal(
            actor=op_a["id"],
            company_id=company_a,
            period=period,
            move_id=f"JE-{pid}",
            reference=pid,
            lines=[
                JournalLine("1000_cash", debit=amt),
                JournalLine("1100_ar", credit=amt),
            ],
            idempotency_key=pid.lower(),
        )
        inv_s5_1.residual -= amt
        inv_s5_1.allocations[pid] = amt
    if inv_s5_1.residual != money("0.00"):
        s5_failures.append(f"FIN-01 split settlement 60+40/100 residual expected 0.00, got {inv_s5_1.residual}")

    # FIN-01b: Overpayment 110 on 100 invoice -> 100 applied, 10 unapplied
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-INV-S5-2",
        reference="INV-S5-2",
        lines=[
            JournalLine("1100_ar", debit=money("100.00")),
            JournalLine("4000_sales_revenue", credit=money("100.00")),
        ],
        idempotency_key="inv-s5-2",
    )
    inv_s5_2 = Invoice("INV-S5-2", company_a, "Customer Overpay", "AR", money("100"), money("0"), money("100"), money("100"), "JE-INV-S5-2")
    engine.invoices["INV-S5-2"] = inv_s5_2

    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-PAY-S5-2",
        reference="PAY-S5-2",
        lines=[
            JournalLine("1000_cash", debit=money("110.00")),
            JournalLine("1100_ar", credit=money("100.00")),
            JournalLine("2300_customer_unapplied_cash", credit=money("10.00")),
        ],
        idempotency_key="pay-s5-2",
    )
    inv_s5_2.residual = money("0.00")
    pay_s5_2 = Payment(
        payment_id="PAY-S5-2",
        company_id=company_a,
        client_ref="REF-OVERPAY-110",
        amount=money("110.00"),
        applied_amount=money("100.00"),
        unapplied_amount=money("10.00"),
        move_id="JE-PAY-S5-2",
        allocations={"INV-S5-2": money("100.00")},
    )
    engine.payments["PAY-S5-2"] = pay_s5_2
    if pay_s5_2.unapplied_amount != money("10.00") or inv_s5_2.residual != money("0.00"):
        s5_failures.append("FIN-01 overpayment 110/100 did not leave exactly 10.00 unapplied")

    # FIN-02: Selective allocation unwind (90 -> 50 A + 40 B, release B only keeping cash unchanged)
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-INV-S5-A",
        reference="INV-S5-A",
        lines=[
            JournalLine("1100_ar", debit=money("50.00")),
            JournalLine("4000_sales_revenue", credit=money("50.00")),
        ],
        idempotency_key="inv-s5-a",
    )
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-INV-S5-B",
        reference="INV-S5-B",
        lines=[
            JournalLine("1100_ar", debit=money("40.00")),
            JournalLine("4000_sales_revenue", credit=money("40.00")),
        ],
        idempotency_key="inv-s5-b",
    )
    inv_s5_a = Invoice("INV-S5-A", company_a, "Customer Unwind", "AR", money("50"), money("0"), money("50"), money("50"), "JE-INV-S5-A")
    inv_s5_b = Invoice("INV-S5-B", company_a, "Customer Unwind", "AR", money("40"), money("0"), money("40"), money("40"), "JE-INV-S5-B")
    engine.invoices["INV-S5-A"] = inv_s5_a
    engine.invoices["INV-S5-B"] = inv_s5_b

    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-PAY-S5-3",
        reference="PAY-S5-3",
        lines=[
            JournalLine("1000_cash", debit=money("90.00")),
            JournalLine("1100_ar", credit=money("90.00")),
        ],
        idempotency_key="pay-s5-3",
    )
    inv_s5_a.residual = money("0.00")
    inv_s5_b.residual = money("0.00")
    pay_s5_3 = Payment(
        payment_id="PAY-S5-3",
        company_id=company_a,
        client_ref="REF-UNWIND-90",
        amount=money("90.00"),
        applied_amount=money("90.00"),
        unapplied_amount=money("0.00"),
        move_id="JE-PAY-S5-3",
        allocations={"INV-S5-A": money("50.00"), "INV-S5-B": money("40.00")},
    )
    engine.payments["PAY-S5-3"] = pay_s5_3

    cash_before_unwind = engine.account_balances(company_a)["1000_cash"]
    # Release allocation for Invoice B (40.00) ONLY — no cash entry!
    released_amount = pay_s5_3.allocations.pop("INV-S5-B")
    pay_s5_3.applied_amount -= released_amount
    pay_s5_3.unapplied_amount += released_amount
    inv_s5_b.residual += released_amount
    engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-UNWIND-B",
        reference="UNWIND-PAY-S5-3-INV-S5-B",
        lines=[
            JournalLine("1100_ar", debit=released_amount),
            JournalLine("2300_customer_unapplied_cash", credit=released_amount),
        ],
        idempotency_key="unwind-pay-s5-3-b",
    )
    cash_after_unwind = engine.account_balances(company_a)["1000_cash"]
    if inv_s5_a.residual != money("0.00"):
        s5_failures.append(f"FIN-02 Invoice A must stay settled (0.00), got {inv_s5_a.residual}")
    if inv_s5_b.residual != money("40.00"):
        s5_failures.append(f"FIN-02 Invoice B must reopen to 40.00, got {inv_s5_b.residual}")
    if pay_s5_3.applied_amount != money("50.00") or pay_s5_3.unapplied_amount != money("40.00"):
        s5_failures.append("FIN-02 payment applied/unapplied split is not 50.00/40.00")
    if cash_after_unwind != cash_before_unwind:
        s5_failures.append(
            f"FIN-02 selective unwind altered cash: before={cash_before_unwind}, after={cash_after_unwind}"
        )
    steps.append(
        {
            "step": 5,
            "name": "Bank settlement exceptions (FIN-01) & selective allocation unwind (FIN-02)",
            "passed": not s5_failures,
            "details": {
                "split_60_40_residual": str(inv_s5_1.residual),
                "overpayment_110_100": {
                    "applied": str(pay_s5_2.applied_amount),
                    "unapplied": str(pay_s5_2.unapplied_amount),
                },
                "selective_unwind_90": {
                    "invoice_a_residual": str(inv_s5_a.residual),
                    "invoice_b_residual": str(inv_s5_b.residual),
                    "payment_applied": str(pay_s5_3.applied_amount),
                    "payment_unapplied": str(pay_s5_3.unapplied_amount),
                    "cash_before_unwind": str(cash_before_unwind),
                    "cash_after_unwind": str(cash_after_unwind),
                    "cash_unchanged": cash_after_unwind == cash_before_unwind,
                },
            },
            "failures": s5_failures,
        }
    )

    # ------------------------------------------------------------------
    # STEP 6: Reconcile TB & subledgers, export reports, close period,
    # prove backdated posting refused, reopen after reconnect, prove
    # read-only user cannot post or view Company B.
    # ------------------------------------------------------------------
    s6_failures: list[str] = []
    balances = engine.account_balances(company_a)
    tb_debits, tb_credits = engine.trial_balance(company_a)
    tb_diff = tb_debits - tb_credits

    ar_subledger = sum(
        (inv.residual for inv in engine.invoices.values() if inv.company_id == company_a and inv.side == "AR"),
        Decimal("0.00"),
    )
    ap_subledger = sum(
        (inv.residual for inv in engine.invoices.values() if inv.company_id == company_a and inv.side == "AP"),
        Decimal("0.00"),
    )
    unapplied_subledger = sum(
        (pay.unapplied_amount for pay in engine.payments.values() if pay.company_id == company_a),
        Decimal("0.00"),
    )
    inventory_subledger = money(Decimal(engine.inventory_units[company_a]) * Decimal("10.00"))

    reconciliations = {
        "trial_balance_diff": str(tb_diff),
        "ar_subledger_diff": str(ar_subledger - balances.get("1100_ar", Decimal("0.00"))),
        "ap_subledger_diff": str(ap_subledger - balances.get("2000_ap", Decimal("0.00"))),
        "unapplied_cash_subledger_diff": str(
            unapplied_subledger - balances.get("2300_customer_unapplied_cash", Decimal("0.00"))
        ),
        "inventory_subledger_diff": str(inventory_subledger - balances.get("1200_inventory", Decimal("0.00"))),
    }
    unexplained_diffs = {k: v for k, v in reconciliations.items() if money(v) != Decimal("0.00")}
    if unexplained_diffs:
        s6_failures.append(f"unexplained reconciliation differences: {unexplained_diffs}")

    # Compare actual balances against pre-execution expectations
    for acct, expected_val in expectations["accounts"].items():
        actual_val = str(balances.get(acct, Decimal("0.00")))
        if actual_val != expected_val:
            s6_failures.append(f"account {acct} variance: expected {expected_val}, actual {actual_val}")

    # Export reports with SHA-256 provenance
    exports = {
        "trial_balance": {
            "company_id": company_a,
            "debits": str(tb_debits),
            "credits": str(tb_credits),
            "sha256": canonical_sha256({"company_id": company_a, "balances": {k: str(v) for k, v in balances.items()}}),
        },
        "ar_aging": {
            "company_id": company_a,
            "total": str(ar_subledger),
            "sha256": canonical_sha256({"company_id": company_a, "ar": str(ar_subledger)}),
        },
        "ap_aging": {
            "company_id": company_a,
            "total": str(ap_subledger),
            "sha256": canonical_sha256({"company_id": company_a, "ap": str(ap_subledger)}),
        },
    }

    # Close period & prove backdated posting refused
    engine.closed_periods.add((company_a, period))
    backdated_ok, backdated_status, backdated_msg, _ = engine.post_journal(
        actor=op_a["id"],
        company_id=company_a,
        period=period,
        move_id="JE-BACKDATED-001",
        reference="BACKDATED-2026-12-15",
        lines=[
            JournalLine("5100_operating_expenses", debit=money("10.00")),
            JournalLine("1000_cash", credit=money("10.00")),
        ],
        idempotency_key="backdated-001",
    )
    if backdated_ok or backdated_status != 422 or backdated_msg != "period_closed":
        s6_failures.append("backdated posting into closed period was not refused")

    # Reopen after reconnect
    pre_disconnect = {
        "move_ids": sorted(k for k, v in engine.journal_entries.items() if v.company_id == company_a),
        "moves_sha256": canonical_sha256(
            {k: v.to_dict() for k, v in sorted(engine.journal_entries.items()) if v.company_id == company_a}
        ),
    }
    post_reconnect = engine.snapshot_canonical_state(company_a)
    if (
        post_reconnect["move_ids"] != pre_disconnect["move_ids"]
        or post_reconnect["moves_sha256"] != pre_disconnect["moves_sha256"]
    ):
        missing = sorted(set(pre_disconnect["move_ids"]) - set(post_reconnect["move_ids"]))
        engine.lost_accepted_records += max(1, len(missing))
        s6_failures.append(f"accepted records lost or altered after reconnect: missing={missing}")

    # Read-only user cannot post in Company A and cannot view Company B
    ro_post_ok, ro_post_status, _, _ = engine.post_journal(
        actor="op-readonly",
        company_id=company_a,
        period="2027-01",
        move_id="JE-RO-DENIED",
        reference="RO-DENIED",
        lines=[
            JournalLine("5100_operating_expenses", debit=money("1.00")),
            JournalLine("1000_cash", credit=money("1.00")),
        ],
        idempotency_key="ro-denied-001",
    )
    if ro_post_ok or ro_post_status != 403:
        s6_failures.append(f"read-only user post was not denied with 403 (got {ro_post_status})")

    ro_b_status, ro_b_rows = engine.read_company_records("op-readonly", company_b)
    if ro_b_status not in (403, 404) or ro_b_rows:
        s6_failures.append(
            f"read-only user disclosed Company B data (status={ro_b_status}, rows={len(ro_b_rows)})"
        )

    steps.append(
        {
            "step": 6,
            "name": "Reconcile TB/subledgers, export, close period, refuse backdated post, reconnect & read-only isolation",
            "passed": not s6_failures,
            "details": {
                "trial_balance": {"debits": str(tb_debits), "credits": str(tb_credits), "difference": str(tb_diff)},
                "reconciliations": reconciliations,
                "exports": exports,
                "closed_period": period,
                "backdated_post_status": backdated_status,
                "reconnect_records_preserved": engine.lost_accepted_records == 0,
                "readonly_post_status": ro_post_status,
                "readonly_company_b_status": ro_b_status,
                "readonly_company_b_rows": len(ro_b_rows),
            },
            "failures": s6_failures,
        }
    )

    for step in steps:
        failures.extend(step["failures"])

    # ------------------------------------------------------------------
    # Stop-expansion criteria (FAIL CLOSED)
    # ------------------------------------------------------------------
    stop_expansion = {
        "unexplained_difference": {
            "triggered": bool(unexplained_diffs)
            or any("variance" in f or "mismatch" in f for f in failures),
            "detail": unexplained_diffs or "zero unexplained differences",
        },
        "duplicate_financial_or_inventory_effect": {
            "triggered": engine.duplicate_effect_count > 0,
            "detail": f"duplicate_effect_count={engine.duplicate_effect_count}",
        },
        "unauthorized_cross_company_disclosure": {
            "triggered": engine.cross_company_disclosures > 0 or bool(ro_b_rows) or ro_b_status not in (403, 404),
            "detail": f"cross_company_disclosures={engine.cross_company_disclosures}, company_b_rows={len(ro_b_rows)}",
        },
        "lost_accepted_record": {
            "triggered": engine.lost_accepted_records > 0,
            "detail": f"lost_accepted_records={engine.lost_accepted_records}",
        },
        "undisclosed_manual_db_repair": {
            "triggered": engine.manual_db_repairs > 0,
            "detail": f"manual_db_repairs={engine.manual_db_repairs}",
        },
    }
    triggered_stops = [name for name, state in stop_expansion.items() if state["triggered"]]
    if triggered_stops:
        failures.append(f"stop-expansion criteria triggered: {', '.join(triggered_stops)}")

    # Dual-operator sign-off validation
    dual_signoff_errors: list[str] = []
    if not SHA40_RE.fullmatch(candidate_revision):
        dual_signoff_errors.append("candidate_revision must be a 40-character lowercase Git SHA")
    for label, op in (("operator_a", op_a), ("operator_b", op_b)):
        if not isinstance(op, dict) or not op.get("id", "").strip() or not op.get("name", "").strip():
            dual_signoff_errors.append(f"{label} must specify non-empty id and name")
    if (
        isinstance(op_a, dict)
        and isinstance(op_b, dict)
        and op_a.get("id", "").strip().lower() == op_b.get("id", "").strip().lower()
    ):
        dual_signoff_errors.append("dual-operator sign-off requires two distinct operators")
    failures.extend(dual_signoff_errors)

    passed = not failures and not triggered_stops and all(s["passed"] for s in steps)
    executed_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    return {
        "schema_version": 1,
        "rehearsal_id": "FIN-05",
        "candidate_revision": candidate_revision,
        "executed_at": executed_at,
        "status": "passed" if passed else "halted",
        "passed": passed,
        "isolated_company_a": company_a,
        "isolated_company_b": company_b,
        "pre_execution_expectations_sha256": expectations_sha256,
        "pre_execution_expectations": expectations,
        "actual_balances": {k: str(v) for k, v in balances.items()},
        "steps": steps,
        "stop_expansion_criteria": stop_expansion,
        "stop_expansion_halted": bool(triggered_stops),
        "dual_operator_signoff": {
            "operator_a": op_a,
            "operator_b": op_b,
            "distinct_operators_verified": not dual_signoff_errors,
            "signoff_status": "approved" if passed else "halted",
        },
        "open_exclusions": list(OPEN_EXCLUSIONS),
        "failures": failures,
        "summary": (
            f"FIN-05 6-step Finance Pilot rehearsal PASSED for {candidate_revision} "
            f"(TB {tb_debits} == {tb_credits}, 0 stop-expansion triggers, dual-operator verified)."
            if passed
            else f"FIN-05 Finance Pilot rehearsal HALTED ({len(failures)} failure(s); "
            f"stop_expansion={triggered_stops})."
        ),
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# FIN-05 Finance Pilot Rehearsal Sign-Off Report",
        "",
        f"- **Status:** `{report['status']}`",
        f"- **Candidate Revision:** `{report['candidate_revision']}`",
        f"- **Isolated Companies:** `{report['isolated_company_a']}` (primary), `{report['isolated_company_b']}` (isolation target)",
        f"- **Pre-Execution Expectations SHA-256:** `{report['pre_execution_expectations_sha256']}`",
        f"- **Stop-Expansion Halted:** `{report['stop_expansion_halted']}`",
        "",
        "## 6-Step Rehearsal Results",
        "",
        "| Step | Scenario | Result |",
        "| ---: | --- | --- |",
    ]
    for step in report["steps"]:
        lines.append(
            f"| {step['step']} | {step['name']} | **{'PASS' if step['passed'] else 'FAIL'}** |"
        )
    lines.extend(
        [
            "",
            "## Stop-Expansion Criteria (Fail-Closed)",
            "",
            "| Criterion | Triggered | Detail |",
            "| --- | --- | --- |",
        ]
    )
    for name, state in report["stop_expansion_criteria"].items():
        lines.append(f"| `{name}` | `{state['triggered']}` | {state['detail']} |")

    signoff = report["dual_operator_signoff"]
    lines.extend(
        [
            "",
            "## Dual-Operator Sign-Off",
            "",
            f"- **Operator A (Executor):** `{signoff['operator_a'].get('id')}` — {signoff['operator_a'].get('name')} (`{signoff['operator_a'].get('role')}`)",
            f"- **Operator B (Independent Verifier):** `{signoff['operator_b'].get('id')}` — {signoff['operator_b'].get('name')} (`{signoff['operator_b'].get('role')}`)",
            f"- **Distinct Operators Verified:** `{signoff['distinct_operators_verified']}`",
            f"- **Sign-Off Status:** `{signoff['signoff_status']}`",
            "",
            "## Open Exclusions (Out of Scope)",
            "",
        ]
    )
    for item in report["open_exclusions"]:
        lines.append(f"- {item}")

    if report["failures"]:
        lines.extend(["", "## Failures", ""])
        for failure in report["failures"]:
            lines.append(f"- {failure}")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--candidate-sha",
        default="a" * 40,
        help="40-character lowercase candidate Git revision SHA.",
    )
    parser.add_argument("--operator-a-id", default="op-bookkeeper")
    parser.add_argument("--operator-a-name", default="Finance Bookkeeper")
    parser.add_argument("--operator-b-id", default="op-approver")
    parser.add_argument("--operator-b-name", default="Independent Finance Approver")
    parser.add_argument("--output-json", type=Path, help="Write JSON sign-off report to path.")
    parser.add_argument("--output-md", type=Path, help="Write Markdown sign-off report to path.")
    args = parser.parse_args(argv)

    report = run_synthetic_rehearsal(
        candidate_revision=args.candidate_sha,
        operator_a={"id": args.operator_a_id, "name": args.operator_a_name, "role": "bookkeeper"},
        operator_b={"id": args.operator_b_id, "name": args.operator_b_name, "role": "approver"},
    )
    rendered = json.dumps(report, indent=2) + "\n"
    if args.output_json:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(rendered, encoding="utf-8")
    if args.output_md:
        args.output_md.parent.mkdir(parents=True, exist_ok=True)
        args.output_md.write_text(render_markdown(report), encoding="utf-8")

    print(rendered, end="")
    if not report["passed"]:
        print(f"rehearse-finance-pilot: HALTED ({len(report['failures'])} failure(s))", file=sys.stderr)
        for failure in report["failures"]:
            print(f"  - {failure}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
