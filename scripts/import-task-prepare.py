#!/usr/bin/env python3
"""Prepare uploaded source files for review. Never execute ERP operations.

The API supplies original bytes over stdin and stores both them and these proposals.
Only bounded, deterministic parsing runs here; cell contents are always data.
"""
import base64
import binascii
import csv
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from datetime import date, timedelta
from decimal import Decimal, DecimalException
from fractions import Fraction
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys

MAX_FILES = 20
MAX_FILE_BYTES = 5_000_000
MAX_TOTAL_BYTES = 20_000_000
MAX_INPUT_BYTES = 28_000_000
# The API negotiates gzip for large reviews. Keep both the pipe and the
# metadata served by task reads bounded independently of expanded datasets.
MAX_OUTPUT_BYTES = 7_500_000
MAX_DECODED_BYTES = 48_000_000
MAX_DATASET_BYTES = 4_000_000
MAX_DATASETS = 100
MAX_ROWS = 25_000
MAX_CELLS = 100_000
MAX_COLUMNS = 200
MAX_VALUE = 2000

_spec = importlib.util.spec_from_file_location(
    "farm_preflight", Path(__file__).with_name("farm-history-preflight.py")
)
farm = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(farm)

_rule_spec = importlib.util.spec_from_file_location(
    "import_preparation_rules", Path(__file__).with_name("import_preparation.py")
)
rules = importlib.util.module_from_spec(_rule_spec)
sys.modules[_rule_spec.name] = rules
_rule_spec.loader.exec_module(rules)

PreparationError = rules.PreparationError


class SelectedWorksheetMissing(PreparationError):
    """A saved selection refers to a worksheet absent from a new version."""


def fail(message):
    raise PreparationError(message)


def checked_value(value):
    if len(value.encode("utf-8")) > MAX_VALUE:
        fail("A source cell exceeds the 2,000-byte review limit. Split the source before retrying.")
    return value


def clipped(value, maximum):
    return value.encode("utf-8")[:maximum].decode("utf-8", errors="ignore")


def csv_reader(text, delimiter):
    return csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)


def csv_delimiter(sample):
    possible = {}
    for delimiter in ",;\t|":
        try:
            header = next((row for row in csv_reader(sample, delimiter) if any(cell.strip() for cell in row)), [])
        except csv.Error:
            continue
        if len(header) > 1:
            possible[delimiter] = header
    recognized = [delimiter for delimiter, header in possible.items()
                  if structured_target("", header_keys(header)) or rules.classify_shop_sale_headers(header)]
    if len(recognized) == 1:
        return recognized[0]
    try:
        return csv.Sniffer().sniff(sample, delimiters=",;\t|").delimiter
    except csv.Error:
        if len(possible) == 1:
            return next(iter(possible))
        if possible:
            fail("Several CSV delimiters fit the header. Save the source with a comma delimiter and retry.")
        return ","


def managed_csv_rows(text, delimiter):
    """Match the preview dialect and retain physical source lines for review."""
    rows, coordinates = [], []
    cells, field = [], []
    state = "start"
    line = row_start = 1
    index = record_start = 0
    while index < len(text):
        character = text[index]
        index += 1
        if character == "\r" and index < len(text) and text[index] == "\n":
            character = "\r\n"
            index += 1
        newline = character in {"\r", "\n", "\r\n"}
        if state == "quoted":
            if character == '"':
                if index < len(text) and text[index] == '"':
                    field.append('"')
                    index += 1
                else:
                    state = "closed"
            else:
                field.append(character)
            line += newline
        elif character == delimiter or newline:
            cells.append("".join(field))
            field.clear()
            state = "start"
            if newline:
                rows.append((row_start, cells))
                coordinates.append((row_start, line))
                cells = []
                line += 1
                row_start = line
                record_start = index
        elif state == "closed":
            if character not in " \t":
                fail(f"CSV record starting at line {row_start} has data after a closing quote.")
        elif character == '"':
            if state != "start":
                fail(f"CSV record starting at line {row_start} has a quote in an unquoted cell.")
            field.clear()
            state = "quoted"
        else:
            field.append(character)
            if character not in " \t":
                state = "unquoted"
        if len(cells) > MAX_COLUMNS or len(rows) > MAX_ROWS:
            fail("The source exceeds the supported CSV row or column limit.")
    if state == "quoted":
        fail(f"CSV record starting at line {row_start} has an unterminated quote.")
    if record_start < len(text):
        rows.append((row_start, cells + ["".join(field)]))
        coordinates.append((row_start, line))
    return rows, coordinates


def csv_rows(data, delimiter=None, selected_encoding=None):
    encoding = selected_encoding or ("utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    if selected_encoding == "utf-8":
        encoding = "utf-8-sig"
    elif selected_encoding in {"utf-16le", "utf-16be"} and data.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    try:
        text = data.decode(encoding)
    except UnicodeDecodeError as error:
        fail(f"CSV encoding is invalid at byte {error.start + 1}. Save the source as UTF-8 CSV and retry.")
    if "\x00" in text:
        fail("The CSV contains unsupported null characters.")
    if selected_encoding is not None:
        return managed_csv_rows(text, delimiter)
    try:
        reader = csv_reader(text, delimiter or csv_delimiter(text[:8192]))
        rows = []
        coordinates = []
        while True:
            start = reader.line_num + 1
            try:
                cells = next(reader)
            except StopIteration:
                break
            rows.append((start, cells))
            coordinates.append((start, reader.line_num))
            if len(rows) > MAX_ROWS:
                fail("The source exceeds the 25,000-row preparation limit. Split the source and retry.")
        return rows, coordinates
    except csv.Error:
        fail(f"CSV record starting at line {start} is malformed. Check its quoting and save it again.")


def import_workbook(data, *arguments):
    """Inspect original bytes in the same isolated worker used for workbook admission."""
    worker = os.environ.get("LUMIERE_WORKBOOK_EXTRACT_SCRIPT") or str(Path(__file__).resolve().with_name("workbook-extract.py"))
    try:
        result = subprocess.run(
            ["/usr/bin/python3", "-I", "-S", worker, *arguments],
            input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={}, cwd="/", timeout=8, check=False,
        )
        extraction = json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        fail("Workbook inspection could not complete. Retry this file or upload a CSV export.")
    if not isinstance(extraction, dict):
        fail("Workbook inspection returned unsupported data. Retry this file or upload a CSV export.")
    if result.returncode:
        error = extraction.get("error")
        if error == "workbook_formula_requires_values_only_copy":
            fail("Workbook formulas require a values-only copy. Save calculated values as XLSX or CSV and retry.")
        if error == "workbook_import_worksheet_selection":
            raise SelectedWorksheetMissing("The selected worksheet is missing or ambiguous. Review the workbook and choose again.")
        if error == "workbook_import_range_bounds":
            fail("The selected cell range is outside the worksheet.")
        fail("The workbook exceeds supported worksheet limits or contains unsupported content. Upload a visible values-only XLSX or CSV.")
    if (extraction.get("sourceSha256") != hashlib.sha256(data).hexdigest()
            or extraction.get("policyVersion") != "xlsx-static-seccomp-v2"):
        fail("Workbook inspection did not match the saved original file.")
    return extraction


def field(key, value, *, kind="text", required=False, export=False, label=None):
    return {"key": key, "label": label or key.replace("_", " "), "kind": kind,
            "sourceValue": value, "required": required, "export": export}


def proposed_value(value, kind, options=None):
    if not value.strip():
        return None
    if kind == "decimal":
        return rules.parse_decimal(value, options)
    return value


TARGET_FIELDS = {
    "mrp_workcenter": {*rules.SUBMITTED_REQUIRED["mrp_workcenter"], "code", "time_efficiency", "oee_target"},
    "mrp_bom": {*rules.SUBMITTED_REQUIRED["mrp_bom"], "type_", "warehouse_id", "location_src_id", "location_dest_id", "picking_type_id"},
    "mrp_production": {*rules.SUBMITTED_REQUIRED["mrp_production"], "origin", "bom_id", "date_deadline"},
    "project_project": {*rules.SUBMITTED_REQUIRED["project_project"], "description", "partner_id", "date_start", "date_end"},
    "project_task": {*rules.SUBMITTED_REQUIRED["project_task"], "description", "parent_id", "stage_id", "planned_hours", "date_start", "date_deadline"},
    "project_timesheet": {*rules.SUBMITTED_REQUIRED["project_timesheet"], "task_id", "name", "validation_status"},
    "hr_contract": {*rules.SUBMITTED_REQUIRED["hr_contract"], "company_id", "state", "department_id", "job_id", "date_end", "notes"},
    "hr_leave": {*rules.SUBMITTED_REQUIRED["hr_leave"], "company_id", "name", "notes", "state"},
    "hr_payslip": {*rules.SUBMITTED_REQUIRED["hr_payslip"], "company_id", "name", "number", "contract_id", "notes", "state"},
    "product": {"name", "internal_reference", "barcode", "sale_price", "cost_price", "uom_id", "uom_po_id", "category_id", "description", "active", "can_be_sold", "can_be_purchased", "type_field", "weight", "volume"},
    "contact": {"name", "first_name", "last_name", "title", "email", "email_secondary", "phone", "mobile", "fax", "website", "street", "street2", "city", "state_code", "zip", "country_code", "tax_id", "company_registry", "industry", "employees_count", "annual_revenue", "notes", "color", "is_customer", "is_vendor", "is_employee", "is_prospect", "is_partner", "type_", "company_id"},
    "stock_location": {"name", "usage", "complete_name", "barcode", "active", "is_scrap"},
    "farm_event": {"flock_reference", "event_reference", "event_kind", "business_date", "species", "location",
                   "count", "sample_count", "total_weight_kg", "feed_product", "quantity_kg",
                   "live_weight_kg", "sellable_weight_kg", "from_exclusive", "journal_line_id",
                   "cost_kind", "expense_report_id", "allocation_basis"},
}
FARM_IDENTITY_FIELDS = {"flock_reference", "event_reference", "event_kind", "business_date"}
FARM_EVENT_FIELDS = {
    "intake": {"count", "species", "location"},
    "mortality": {"count"},
    "transferIn": {"count"},
    "transferOut": {"count"},
    "internalTransfer": {"count"},
    "liveSale": {"count"},
    "processing": {"count"},
    "weighIn": {"sample_count", "total_weight_kg"},
    "feedUsage": {"feed_product", "quantity_kg"},
    "feedCoverage": {"from_exclusive"},
    "costLink": {"journal_line_id", "cost_kind", "allocation_basis"},
}
FARM_DECIMALS = {"count", "sample_count", "total_weight_kg", "quantity_kg", "live_weight_kg", "sellable_weight_kg"}
FARM_HEADER_ALIASES = {
    "flock_reference": {"flock_ref", "batch_reference", "référence_du_lot", "reference_du_lot", "nimero_y_icyiciro"},
    "event_reference": {"event_id", "référence_de_l_événement", "reference_de_l_evenement", "nimero_y_igikorwa"},
    "event_kind": {"event_type", "type_d_événement", "type_d_evenement", "ubwoko_bw_igikorwa"},
    "business_date": {"event_date", "date", "date_de_l_événement", "itariki"},
    "species": {"espèce", "espece", "ubwoko_bw_amatungo"},
    "location": {"house", "emplacement", "aho_bari"},
    "count": {"nombre", "umubare"},
    "sample_count": {"nombre_pesé", "umubare_wapimwe"},
    "total_weight_kg": {"poids_total_kg", "ibiro_byose_kg"},
    "feed_product": {"aliment", "ibiryo"},
    "quantity_kg": {"quantité_kg", "quantite_kg", "ingano_kg"},
    "live_weight_kg": {"poids_vif_kg", "ibiro_mbere_yo_kubaga_kg"},
    "sellable_weight_kg": {"poids_vendable_kg", "ibiro_bigenewe_kugurishwa_kg"},
    "from_exclusive": {"feed_period_start_exclusive", "début_exclusif", "debut_exclusif"},
    "journal_line_id": {"identifiant_ligne_comptable", "posted_journal_line_id"},
    "cost_kind": {"type_de_coût", "type_de_cout"},
    "expense_report_id": {"identifiant_note_de_frais"},
    "allocation_basis": {"base_d_affectation"},
}
FARM_KIND_ALIASES = {
    "intake": "intake", "arrivée": "intake", "arrivee": "intake", "kwakira": "intake",
    "mortality": "mortality", "mortalité": "mortality", "mortalite": "mortality", "impfu": "mortality",
    "transferin": "transferIn", "transfer_in": "transferIn", "transfert_entrant": "transferIn",
    "transferout": "transferOut", "transfer_out": "transferOut", "transfert_sortant": "transferOut",
    "internaltransfer": "internalTransfer", "internal_transfer": "internalTransfer", "transfert_interne": "internalTransfer",
    "livesale": "liveSale", "live_sale": "liveSale", "vente_en_vif": "liveSale",
    "processing": "processing", "transformation": "processing", "kubaga": "processing",
    "weighin": "weighIn", "weigh_in": "weighIn", "pesée": "weighIn", "pesee": "weighIn", "gupima": "weighIn",
    "feedusage": "feedUsage", "feed_usage": "feedUsage", "consommation_d_aliment": "feedUsage", "ibiryo_byakoreshejwe": "feedUsage",
    "feedcoverage": "feedCoverage", "feed_coverage": "feedCoverage", "période_de_relevé_d_aliment": "feedCoverage",
    "costlink": "costLink", "cost_link": "costLink", "affectation_de_coût": "costLink",
}
FARM_COST_KIND_ALIASES = {
    "vendor_bill": "vendor_bill", "facture_fournisseur": "vendor_bill",
    "expense_report": "expense_report", "note_de_frais": "expense_report",
    "journal": "journal", "journal_entry": "journal", "écriture_comptable": "journal",
}
DECIMALS = {"sale_price", "cost_price", "weight", "volume", "capacity", "time_efficiency",
            "oee_target", "product_qty", "planned_hours", "unit_amount", "wage", "number_of_days",
            "basic_wage", "gross_wage", "net_wage"}
CHOICES = {"active": ["true", "false"], "is_scrap": ["true", "false"],
           "can_be_sold": ["true", "false"], "can_be_purchased": ["true", "false"],
           "is_customer": ["true", "false"], "is_vendor": ["true", "false"],
           "is_employee": ["true", "false"], "is_prospect": ["true", "false"], "is_partner": ["true", "false"],
           "usage": ["internal", "customer", "supplier", "transit"],
           "type_field": ["product", "service", "consumable"], "type_": ["contact", "company"]}
AUDIT_ISSUES = {
    "duplicate_audit_dataset": "Repeated audit product data appears in more than one report. Review sources before combining totals.",
    "conflicting_same_title_audits": "Reports with the same location and title contain different values. Choose the supported version before combining totals.",
    "overlapping_shop_periods": "Audit periods overlap for the same location. Review their coverage before combining totals.",
    "missing_or_ambiguous_period": "The reporting period is missing or ambiguous.",
    "invalid_period_year": "The reporting year is invalid.",
    "suspicious_audit_period": "This daily/weekly/monthly report spans more than 62 days. Review its year before using the period.",
    "invalid_period": "The reporting period contains an invalid date.",
    "reversed_period": "The reporting period ends before it starts.",
    "file_and_title_shop_disagree": "The filename and report heading identify different locations.",
    "sale_quantity_price_mismatch": "Sold quantity multiplied by unit price does not equal the recorded sale amount.",
    "stock_equation_mismatch": "Opening quantity plus receipts less closing quantity does not equal consumed quantity.",
    "non_numeric_source_cell": "A numeric source cell contains an invalid value; its original text is retained.",
    "description_carried_from_preceding_product": "The product label was carried from the preceding source row and needs confirmation.",
    "missing_product_label": "The product label is blank. Confirm the product for this line.",
    "negative_source_value": "A source number is negative and needs review.",
    "consumed_cost_subtotal_mismatch": "The reported consumed-cost subtotal differs from the sum of populated source lines.",
    "sale_amount_subtotal_mismatch": "The reported sales subtotal differs from the sum of populated source lines.",
    "missing_primary_subtotal": "The report has no recognized product subtotal.",
    "unlabeled_primary_subtotal": "An unlabeled subtotal was detected and needs review.",
    "settlement_section_without_primary_subtotal": "Settlement entries start before a product subtotal can be identified.",
}
SHOP_SALE_HEADERS = (
    {"qte s", "qtes s", "quantite vendue", "quantites vendues", "sold quantity", "quantity sold", "ingano yagurishijwe", "umubare wagurishijwe"},
    {"pu", "p u", "prix unitaire", "unit price", "igiciro kuri kimwe"},
    {"total", "montant", "montant total", "sale amount", "sales total", "amafaranga yose", "igiteranyo"},
)
SHOP_SALE_CONTROLS = {"total", "subtotal", "grand total", "sous total", "total general", "igiteranyo", "igiteranyo rusange"}
REPORT_CURRENCY = re.compile(r"\b(?:RWF|FRW|BIF|CDF|EUR|GBP|KES|TZS|UGX|USD)\b", re.IGNORECASE)


def mapped_field(key, value, required=False):
    result = field(key, value, kind="decimal" if key in DECIMALS else "text", required=required, export=True)
    if key in CHOICES:
        result.update({"kind": "choice", "options": CHOICES[key]})
    return result


def field_proposal(value, options=None):
    proposal = proposed_value(value["sourceValue"] or "", value["kind"], options)
    if value["kind"] == "choice" and proposal not in value["options"]:
        return None
    return proposal


def structured_target(name, headers):
    farm_headers = farm_header_keys(headers)
    if FARM_IDENTITY_FIELDS <= set(farm_headers) and len(set(farm_headers)) == len(headers):
        return "farm_event"
    if "name" not in headers or len(set(headers)) != len(headers):
        return None
    # Sales, balances, snapshots and staff lists must not become current master data.
    if rules.has_historical_header(headers):
        return None
    basename = Path(name).stem.lower()
    if set(headers) & {"sale_price", "cost_price", "uom_id", "internal_reference"} or re.search(r"\bproducts?\b", basename):
        return "product"
    if "usage" in headers or re.search(r"\b(?:stock[_ -]?)?locations?\b", basename):
        return "stock_location"
    if set(headers) & {"email", "phone", "mobile"} or re.search(r"\bcontacts?\b", basename):
        return "contact"
    return None


def source_ref(file, row):
    source = {"file": file["name"], "row": row, "sha256": file["sha256"],
              "rowBasis": "import_row" if file["sheet"] else "source_line"}
    if file["sheet"]:
        source["sheet"] = file["sheet"]
    if file.get("multi_worksheet"):
        source["multiWorksheet"] = True
    return source


def submitted_proposal(value, options):
    """Keep original cells in evidence. Native reducers take microseconds, not ISO strings."""
    key = value["key"]
    raw = (value["sourceValue"] or "").strip()
    if not raw:
        return None
    if key.endswith("_id"):
        return raw if re.fullmatch(r"[1-9][0-9]{0,19}", raw) and int(raw) < 2**64 else None
    if key == "date" or key.startswith("date_"):
        if re.fullmatch(r"[0-9]{15,16}", raw):
            return raw
        parsed = rules.parse_date(raw, options.date_order if options else "iso")
        if parsed["precision"] != "day":
            return None
        return str((date.fromisoformat(parsed["from"]) - date(1970, 1, 1)).days * 86_400_000_000)
    return field_proposal(value, options)


def standard_items(file, headers, target, data_rows, section=None):
    if target == "farm_event":
        return farm_items(file, farm_header_keys(headers), data_rows, section)
    items = []
    required = rules.SUBMITTED_REQUIRED.get(target)
    for row_number, cells in data_rows:
        fields = []
        issues = ["Review the detected mapping and values before creating records."]
        for index, key in enumerate(headers):
            value = cells[index] if index < len(cells) else ""
            known = key in TARGET_FIELDS[target]
            safe_key = key if known else f"source_column_{index + 1}"
            if known:
                mandatory = key in required if required else key == "name" or key in DECIMALS or key in CHOICES
                mapped = mapped_field(key, value, required=mandatory)
                if target == "mrp_bom" and key == "type_":
                    mapped["options"] = ["manufacture", "kit", "subcontract"]
                if target == "hr_contract" and key == "state":
                    mapped.update({"kind": "choice", "options": ["new", "open", "expired", "cancelled"]})
                fields.append(mapped)
            else:
                fields.append(field(safe_key, value, label=clipped(key, 200) or f"Column {index + 1}"))
                issues.append(f"Source column {index + 1} is evidence only and is not mapped to a record field.")
        if required:
            for key in required:
                if key not in headers:
                    fields.append(mapped_field(key, None, required=True))
            if any(key == "date" or key.startswith("date_") for key in headers):
                issues.append("Dates are proposed as UTC microseconds. Check the original date and time before confirming.")
        if target == "product":
            for key in ["sale_price", "cost_price", "uom_id", "uom_po_id", "category_id", "active", "can_be_sold", "can_be_purchased"]:
                if not any(value["key"] == key for value in fields):
                    fields.append(mapped_field(key, None, required=True))
            issues.append("Confirm current prices, units and category; historical values are not current prices.")
        if target == "stock_location":
            for key in ["usage", "active", "is_scrap"]:
                if not any(value["key"] == key for value in fields):
                    fields.append(mapped_field(key, None, required=True))
        if target == "contact":
            for key in ["type_", "is_customer", "is_vendor", "is_employee", "is_prospect", "is_partner"]:
                if not any(value["key"] == key for value in fields):
                    fields.append(mapped_field(key, None, required=True))
            issues.append("Confirm the contact type and business roles; missing role flags remain unknown.")
        if file["sheet"]:
            fields.append(field("source_worksheet", file["sheet"]))
        if len(fields) > 32:
            fail("A structured table exceeds the 32-field review limit. Split its columns and retry.")
        propose = submitted_proposal if required else field_proposal
        proposed = {value["key"]: propose(value, file.get("options")) for value in fields}
        if required:
            for value in fields:
                if value["export"] and value["sourceValue"] and proposed[value["key"]] is None:
                    value["required"] = True
        if section is not None:
            proposed = {key: rules.apply_text_rules(value, key, section) for key, value in proposed.items()}
            issues.append("The selected preparation recipe proposes these changes; original source values are retained.")
        for value in fields:
            if value["export"] and any(character in (value["sourceValue"] or "") for character in "\r\n"):
                # The prepared and native importers parse one record per line.
                # Keep original text as evidence instead of changing its meaning.
                proposed[value["key"]] = None
                value["required"] = True
                issues.append("Multiline source text needs a single-line correction for this importer.")
        if any(value["sourceValue"] and proposed[value["key"]] is None for value in fields):
            issues.append("An invalid or unsupported value remains unresolved; the original cell is preserved.")
        label_index = headers.index("name") if "name" in headers else 0
        label = cells[label_index] if label_index < len(cells) else ""
        items.append({"key": f"row-{row_number}", "label": clipped(label, 300) or f"Row {row_number}",
                      "source": source_ref(file, row_number), "issue": clipped(" ".join(issues), 2000),
                      "fields": fields, "proposed": proposed})
    return items


def header_keys(cells):
    return [re.sub(r"[\s-]+", "_", value.strip().lower()) for value in cells]


def farm_header_keys(headers):
    aliases = {alias: key for key, equivalents in FARM_HEADER_ALIASES.items() for alias in equivalents}
    return [aliases.get(re.sub(r"['’]", "_", header), header) for header in headers]


def farm_items(file, headers, rows, section=None):
    options = file.get("options")
    selection = options.managed_selection if options else None
    first_column = section.first_column if section else selection.first_column if selection else 1
    items = []
    for row, cells in rows:
        source = {key: (cells[index] if index < len(cells) else "", first_column + index)
                  for index, key in enumerate(headers)}
        raw_kind = source.get("event_kind", ("", None))[0]
        event_kind = FARM_KIND_ALIASES.get(re.sub(r"[\s'’-]+", "_", raw_kind.strip().casefold()))
        required = FARM_IDENTITY_FIELDS | FARM_EVENT_FIELDS.get(event_kind, set())
        fields = []
        proposed = {}
        for key in [*headers, *sorted(TARGET_FIELDS["farm_event"] - set(headers))]:
            raw, column = source.get(key, (None, None))
            known = key in TARGET_FIELDS["farm_event"]
            safe_key = key if known else f"source_column_{column}"
            kind = "decimal" if key in FARM_DECIMALS else "date" if key in {"business_date", "from_exclusive"} else "text"
            if key in {"event_kind", "cost_kind"}:
                kind = "choice"
            item_field = field(safe_key, raw, kind=kind, required=key in FARM_IDENTITY_FIELDS, label=key.replace("_", " "))
            if column is not None:
                item_field["sourceColumn"] = column
            if kind == "choice":
                item_field["options"] = list(FARM_EVENT_FIELDS) if key == "event_kind" else ["vendor_bill", "expense_report", "journal"]
            fields.append(item_field)
            if not known or not raw or not raw.strip():
                proposed[safe_key] = None
            elif key == "event_kind":
                proposed[safe_key] = event_kind
            elif key == "cost_kind":
                proposed[safe_key] = FARM_COST_KIND_ALIASES.get(re.sub(r"[\s'’-]+", "_", raw.strip().casefold()))
            elif kind == "date":
                proposed[safe_key] = rules.parse_date(raw, options.date_order if options else "iso").get("from")
            else:
                proposed[safe_key] = rules.parse_decimal(raw, options) if kind == "decimal" else raw.strip()
        if len(fields) > 32:
            fail("The farm table exceeds the 32-field review limit. Split its columns and retry.")
        label = proposed["event_reference"] or f"Row {row}"
        missing = [key.replace("_", " ") for key in sorted(required) if proposed[key] is None]
        issue = ("Confirm missing or ambiguous farm facts: " + ", ".join(missing) + "." if missing else
                 "Verify the flock, stable event reference, business date and measurements before saving farm activity.")
        items.append({"key": f"row-{row}", "label": clipped(label, 300), "source": source_ref(file, row),
                      "fields": fields, "proposed": proposed, "issue": issue})
    return items


def structured_sections(rows, headers, target):
    sections = []
    data_rows = []
    for number, cells in rows:
        keys = header_keys(cells)
        if len(headers) > 1 and keys == headers:
            continue
        next_target = structured_target("", keys)
        if next_target and data_rows:
            sections.append((target, headers, data_rows))
            target, headers, data_rows = next_target, keys, []
            continue
        if (len(cells) > len(headers)
                or (len(cells) == 1 and len(headers) > 1)
                or next_target or len(rules.exact_shop_sale_fields(cells)) >= 2
                or keys[0] in {"total", "subtotal", "grand_total"}):
            return [], f"Line {number} may start a different section or control row. Review this source before importing."
        data_rows.append((number, cells))
    if not data_rows:
        return [], None
    sections.append((target, headers, data_rows))
    for target, headers, _ in sections:
        if target == "stock_location" and set(headers) & {"parent_id", "location_id", "warehouse_id"}:
            return [], "Linked location columns require reference review; their rows are retained as source observations."
        if target == "contact" and "parent_id" in headers:
            return [], "Parent contact links require reference review; their rows are retained as source observations."
    return sections, None


def raw_observation(file, number, cells, *, key=None, issue=None):
    raw = json.dumps(cells, ensure_ascii=False, separators=(",", ":"))
    if len(raw.encode("utf-8")) > MAX_VALUE:
        fail("A source section exceeds the 2,000-byte review limit. Select fewer source columns.")
    return {"key": key or f"row-{number}",
            "label": clipped(next((value for value in cells if value.strip()), f"Row {number}"), 300),
            "source": source_ref(file, number),
            "issue": issue or "Review this source evidence before proposing business records.",
            "fields": [field("source_cells", raw, required=True)],
            "proposed": {"source_cells": raw}}


def sale_currency(value):
    code = value.strip().upper()
    if code == "FRW":
        return "RWF"
    return code if re.fullmatch(r"[A-Z]{3}", code) else None


def exact_sale_amounts(values):
    if not all(values):
        return False
    quantity, price, amount = map(Fraction, values)
    return min(quantity, price, amount) > 0 and quantity * price == amount


def mapped_observation_items(file, headers, rows, section, *, classified_sales=False):
    sales = rules.SHOP_SALE_REQUIRED <= set(headers)
    options = file["options"]
    items = []
    for number, cells in rows:
        item = raw_observation(file, number, cells)
        dates = []
        for column, key in enumerate(headers):
            original = cells[column] if column < len(cells) else ""
            known = key in rules.OBSERVATION_FIELDS
            safe_key = key if known else f"source_column_{section.first_column + column}"
            kind = ("decimal" if key in rules.OBSERVATION_DECIMALS else
                    "date" if key in rules.OBSERVATION_DATES else "text")
            required = (sales and key in rules.SHOP_SALE_REQUIRED) or (bool(original.strip()) and kind != "text")
            label = clipped(section.expected_headers[column], 200)
            value = field(safe_key, original, kind=kind, required=required, label=label or None)
            value["sourceColumn"] = section.first_column + column
            item["fields"].append(value)
            if kind == "date":
                evidence = source_day(original, order=options.date_order if options else "iso")
                dates.append(evidence)
                candidate = evidence.get("from")
            elif sales and key == "currency_code":
                candidate = sale_currency(original)
            else:
                candidate = field_proposal(value, options)
            item["proposed"][safe_key] = rules.apply_text_rules(candidate, safe_key, section)
        if classified_sales:
            item["fields"].append(field("observation_kind", None))
            item["proposed"]["observation_kind"] = "historical_shop_sale"
        if file["sheet"]:
            item["fields"].append(field("source_worksheet", file["sheet"]))
            item["proposed"]["source_worksheet"] = file["sheet"]
        if len(item["fields"]) > 32:
            fail("A source section exceeds the 32-field review limit. Select fewer source columns.")
        if dates:
            known_dates = {value.get("from") for value in dates if value["precision"] == "day"}
            if any(value["precision"] == "invalid" for value in dates) or len(known_dates) > 1:
                item["businessDate"] = {"precision": "invalid", "raw": clipped("; ".join(value["raw"] for value in dates), MAX_VALUE)}
                item["issue"] = "Source dates are invalid or conflict; confirm the relevant business date."
            else:
                item["businessDate"] = next((value for value in dates if value["precision"] == "day"), dates[0])
        if sales:
            proposed = item["proposed"]
            if not exact_sale_amounts([proposed[key] for key in rules.SHOP_SALE_AMOUNTS]):
                proposed["sale_amount"] = None
                item["issue"] += " Reconcile positive quantity, unit price and the recorded sale amount."
            if bool(proposed.get("sale_line_issuer")) != bool(proposed.get("sale_line_reference")):
                item["issue"] += " A source sale-line reference requires its issuing system."
            if proposed.get("sale_date") is None or item["businessDate"]["precision"] != "day":
                item["issue"] += " Confirm the exact supported sale date."
            if proposed.get("currency_code") is None:
                item["issue"] += " Confirm the sales currency from the source or company records."
        item["issue"] += " These are historical source facts, not verified settlement, current stock, or posted transactions."
        items.append(item)
    return items


def section_metadata(section, target=None):
    return {"key": section.key, "targetEntity": target or section.target_entity,
            "headerRecord": section.header_record, "firstRecord": section.first_record,
            "lastRecord": section.last_record, "firstColumn": section.first_column,
            "lastColumn": section.last_column, "headerSha256": rules.fingerprint(section.expected_headers)}


def is_sale_control(cells, product_column):
    return any(farm.source_notes.normalized(cell_at(cells, index)) in SHOP_SALE_CONTROLS
               for index in {0, product_column})


def identity_source(file, section, item):
    record = file["record_numbers"][item["source"]["row"]]
    start, end = file["coordinates"][record - 1]
    return {"fileName": file["name"], "sourceSha256": file["sha256"],
            "record": record, "rowStart": start, "rowEnd": end,
            "sectionKey": section.key, "itemKey": item["key"],
            **({"worksheet": file["sheet"]} if file["sheet"] else {})}


def is_stable_sale_reference(value):
    return (bool(value) and value.lower() != "unknown" and len(value.encode("utf-8")) <= 160
            and not any(ord(character) < 32 or 127 <= ord(character) <= 159 for character in value))


PRODUCT_CODES = ("internal_reference", "barcode")
PRODUCT_LABELS = {
    "poulet entier": "whole chicken",
    "inkoko yose": "whole chicken",
    "demi poulet": "half chicken",
    "poitrine de poulet": "chicken breast",
}
PRODUCT_CUTS = {
    "whole": "whole", "entier": "whole", "yose": "whole",
    "half": "half", "demi": "half", "igice": "portion",
    "breast": "breast", "poitrine": "breast",
    "thigh": "thigh", "cuisse": "thigh",
    "wing": "wing", "wings": "wing", "aile": "wing", "ailes": "wing",
}
PACK_NUMBER = re.compile(r"[0-9]+(?:[.,][0-9]+)?(?:\s*(kg|g|lb|oz|ml|l|cl)\b)?", re.IGNORECASE)


@dataclass(frozen=True)
class SaleLineEvidence:
    identity: str
    facts: dict
    source: dict
    original_label: str
    proposed_label: str
    original_codes: dict
    alias_applied: bool
    complete: bool
    vocabulary_target: rules.ProductTarget | None
    item: dict


def sale_line_evidence(file, section, item):
    originals = {field["key"]: field["sourceValue"] or "" for field in item["fields"]}
    original_label = originals["product_label"]
    _, alias_applied = rules.text_rule_result(original_label, "product_label", section)
    target = None
    # A configured business key must retain its source-bound interpretation.
    if "product_label" not in section.identity_fields:
        target = apply_product_vocabulary(file, item, originals, alias_applied)
    values = {key: (value or "").strip() for key, value in item["proposed"].items()}
    issuer, reference = (values.get(key, "") for key in rules.SALE_LINE_IDENTITY)
    shop = values["shop"]
    if not shop or not all(map(is_stable_sale_reference, (issuer, reference))):
        return
    identity = rules.fingerprint({"shop": shop.lower(), "issuer": issuer, "reference": reference})
    # Compare business values, independently of worksheet coordinates or display precision.
    facts = {key: values.get(key, "") for key in (
        "sale_date", "source_unit", "currency_code", *rules.SHOP_SALE_AMOUNTS,
    )}
    original_codes = {key: originals.get(key, "").strip() for key in PRODUCT_CODES}
    complete = prepared_sale_amount(item) is not None and all(
        values.get(key, "") == originals.get(key, "").strip()
        for key in (*PRODUCT_CODES, *rules.SALE_LINE_IDENTITY)
    )
    file["sale_lines"].append(SaleLineEvidence(
        identity, facts, identity_source(file, section, item), original_label,
        values["product_label"], original_codes, alias_applied, complete, target, item,
    ))


def pack_signature(label):
    return tuple(re.sub(r"\s+", "", match[0].lower()).replace(",", ".")
                 for match in PACK_NUMBER.finditer(label))


def known_product_cuts(label):
    return frozenset(PRODUCT_CUTS[word] for word in label.split() if word in PRODUCT_CUTS)


def comparable_source_code(value):
    return value if is_stable_sale_reference(value) and not re.match(r"^hist(?:$|[-_:])", value, re.I) else ""


def product_codes_agree(target: rules.ProductTarget, source: dict) -> bool:
    for key, expected in (("internal_reference", target.sku), ("barcode", target.barcode)):
        code = (source.get(key) or "").strip()
        if code and (not comparable_source_code(code) or code != expected):
            return False
    return True


def bind_product(item, target: rules.ProductTarget, revision: int, terms: list[str]):
    if "productVocabulary" not in item:
        item["issue"] = clipped(f"Confirm the product suggested by company dictionary revision {revision}. "
                                + item["issue"], MAX_VALUE)
    item["productVocabulary"] = {"productId": target.product_id, "revision": revision, "terms": terms}
    item["proposed"]["product_label"] = target.label


def apply_product_vocabulary(file, item, originals, recipe_alias=False) -> rules.ProductTarget | None:
    """Propose one approved product for a classified sale, never a transaction identity."""
    snapshot = file.get("product_vocabulary")
    if not snapshot:
        return None
    original = originals["product_label"]
    key = rules.product_term(original)
    if key not in snapshot.terms:
        return None
    match = snapshot.terms[key]
    proposed = item["proposed"]

    def hold(reason):
        proposed["product_label"] = None
        item["issue"] = clipped(f"Review the product. {reason} " + item["issue"], MAX_VALUE)

    if match is None:
        return hold("The company dictionary matches multiple products.")
    term, target = match
    if recipe_alias and rules.product_term(proposed["product_label"]) != rules.product_term(target.label):
        return hold("The source rule and company dictionary disagree.")
    if not product_codes_agree(target, originals) or not product_codes_agree(target, proposed):
        return hold("The source SKU or barcode does not agree with the dictionary product.")
    cuts = known_product_cuts(rules.normalized_header(original))
    target_cuts = known_product_cuts(rules.normalized_header(target.label))
    if (cuts and cuts != target_cuts) or pack_signature(original) != pack_signature(target.label):
        return hold("The source cut or pack size does not agree with the dictionary product.")
    bind_product(item, target, snapshot.revision, [term])
    return target


def compare_sale_products(matches):
    labels = list(dict.fromkeys(match.original_label for match in matches))
    samples = list(dict.fromkeys(clipped(label, 300) for label in labels[:10]))
    normalized = [rules.normalized_header(label) for label in labels]
    cuts = {known for label in normalized if (known := known_product_cuts(label))}
    if len(cuts) > 1 or len({pack_signature(label) for label in labels}) > 1:
        return False, {"productConflict": {"kind": "conflicting_variant", "labels": samples}}
    codes = {key: {match.original_codes[key] for match in matches} for key in PRODUCT_CODES}
    if any(len({value for value in values if value}) > 1 for values in codes.values()):
        return False, {"productConflict": {"kind": "conflicting_identifiers", "labels": samples}}
    targets = {match.vocabulary_target for match in matches if match.vocabulary_target}
    if targets:
        target = next(iter(targets))
        if len(targets) > 1 or not all(product_codes_agree(target, match.original_codes) for match in matches):
            return False, {"productConflict": {"kind": "conflicting_identifiers", "labels": samples}}
        label = rules.product_term(target.label)
        if any(rules.product_term(match.proposed_label) != label for match in matches):
            return False, {"productConflict": {"kind": "unconfirmed_label", "labels": samples}}
        return True, {"productEvidence": {"kind": "reviewed_alias", "value": target.label, "labels": samples}}
    proposed = {match.proposed_label for match in matches}
    if any(match.alias_applied for match in matches):
        if len(proposed) == 1:
            return True, {"productEvidence": {"kind": "reviewed_alias", "value": next(iter(proposed)), "labels": samples}}
        return False, {"productConflict": {"kind": "unconfirmed_label", "labels": samples}}
    if len({label.strip() for label in labels}) == len(proposed) == 1 and all(
        len(values) == 1 for values in codes.values()
    ):
        return True, {}
    if len({PRODUCT_LABELS.get(label, label) for label in normalized}) == 1:
        for key, kind in (("barcode", "source_barcode"), ("internal_reference", "source_sku")):
            if len(codes[key]) == 1 and (value := comparable_source_code(next(iter(codes[key])))):
                return True, {"productEvidence": {"kind": kind, "value": value, "labels": samples}}
    return False, {"productConflict": {"kind": "unconfirmed_label", "labels": samples}}


def reconcile_sale_lines(files, uncertain_identities):
    groups = defaultdict(list)
    for file in files:
        for match in file["sale_lines"]:
            groups[match.identity].append(match)
    for identity, matches in sorted(groups.items()):
        if len(matches) < 2:
            continue
        facts = matches[0].facts
        eligible = all(match.complete and match.facts == facts
                       and reconciliation_item_key(match.source) not in uncertain_identities for match in matches)
        same, details = compare_sale_products(matches) if eligible else (False, {})
        result = {"status": "same_record" if same else "conflicting_version",
                  "identitySha256": identity, "sources": [match.source for match in matches], **details}
        if same:
            retained = max(
                matches, key=lambda match: sum(bool(comparable_source_code(code)) for code in match.original_codes.values())
            )
            result["retainedSource"] = retained.source
            # The retained source may be the canonical label without an alias.
            # Bind every rule used in this decision so revocation can invalidate it.
            matched = [match for match in matches if match.vocabulary_target]
            if matched:
                terms = sorted({term for match in matched for term in match.item["productVocabulary"]["terms"]})
                bind_product(retained.item, matched[0].vocabulary_target,
                             matched[0].item["productVocabulary"]["revision"], terms)
        yield result


def reconciliation_item_key(source):
    return source["fileName"], source.get("worksheet"), source["itemKey"]


def prepared_sale_amount(item):
    facts = item["proposed"]
    if facts.get("observation_kind") != "historical_shop_sale":
        return None
    if any((facts.get(key) or "").strip().lower() in {"", "unknown"} for key in rules.SHOP_SALE_REQUIRED):
        return None
    date = item.get("businessDate", {})
    if date.get("precision") != "day" or date.get("from") != facts["sale_date"]:
        return None
    issuer, reference = ((facts.get(key) or "").strip() for key in rules.SALE_LINE_IDENTITY)
    if (issuer or reference) and not all(map(is_stable_sale_reference, (issuer, reference))):
        return None
    return facts["currency_code"], Decimal(facts["sale_amount"])


def retain_sale_source_evidence(item, issue):
    item.pop("productVocabulary", None)
    fields = [field for field in item["fields"] if field["key"] in {
        "source_cells", "source_worksheet", *rules.SALE_LINE_IDENTITY,
    }]
    item["fields"] = fields
    item["proposed"] = {field["key"]: item["proposed"][field["key"]] for field in fields}
    item["issue"] = issue


def prepare_sections(file, mode, duplicate, *, detected_sales=None):
    """Apply only exact, source-bound sections; unselected cells stay in review."""
    batches = []
    claimed = defaultdict(set)
    file["sections"] = []
    sections = (detected_sales,) if detected_sales else file["options"].sections
    for section in sections:
        if section.last_record > len(file["rows"]):
            fail("A prepared section exceeds this source. Review the changed layout.")
        header = file["rows"][section.header_record - 1][1]
        actual = header[section.first_column - 1:section.last_column]
        if actual != list(section.expected_headers):
            fail("A section header differs from the approved layout. Review its mapping before reusing the recipe.")
        normalized = header_keys(actual)
        headers = [section.header_map.get(original, normalized[index]) for index, original in enumerate(actual)]
        if section.target_entity == "farm_event":
            headers = farm_header_keys(headers)
        if len(set(headers)) != len(headers):
            fail("A section has duplicate mapped headers. Select distinct columns before continuing.")
        known_fields = rules.OBSERVATION_FIELDS if section.target_entity == "source_observation" else TARGET_FIELDS[section.target_entity]
        if any(target not in known_fields for target in section.header_map.values()):
            fail("A header mapping uses a field outside the selected preparation contract.")
        if any(rule["field"] not in headers for rule in (*section.aliases, *section.transforms)):
            fail("A text rule refers to a field outside its selected source section.")
        if any(key not in headers or key not in known_fields for key in section.identity_fields):
            fail("Business identity fields must be explicitly mapped in the source section.")
        if section.target_entity == "farm_event" and not FARM_IDENTITY_FIELDS <= set(farm_header_keys(headers)):
            fail("A farm section requires a flock reference, event reference, event type and business date.")
        if section.target_entity in rules.SUBMITTED_REQUIRED and not set(headers) & known_fields:
            fail("Map at least one source column to the selected destination.")
        if section.target_entity in {"product", "contact", "stock_location"} and "name" not in headers:
            fail("The selected master-data section needs an explicit name column.")
        if ((section.target_entity == "stock_location" and set(headers) & {"parent_id", "location_id", "warehouse_id"})
                or (section.target_entity == "contact" and "parent_id" in headers)):
            fail("Linked master-data columns need a registered reference resolver before native preparation.")
        target = "source_observation" if mode == "inspect_only" or duplicate else section.target_entity
        file["sections"].append(section_metadata(section, target))
        claimed[section.header_record].update(range(section.first_column, section.last_column + 1))
        rows = []
        control_rows = []
        sales = section.target_entity == "source_observation" and rules.SHOP_SALE_REQUIRED <= set(headers)
        classified_sales = (sales and "observation_kind" not in headers
                            and len(headers) + (3 if file["sheet"] else 2) <= 32)
        product_column = headers.index("product_label") if sales else None
        for record in range(section.first_record, section.last_record + 1):
            number, full_cells = file["rows"][record - 1]
            cells = full_cells[section.first_column - 1:section.last_column]
            if len(section.expected_headers) > 1 and cells == list(section.expected_headers):
                claimed[record].update(range(section.first_column, section.last_column + 1))
                continue
            if not any(value.strip() for value in cells):
                continue
            # Control totals remain evidence. They must never become an extra
            # product/contact or another financial transaction.
            if sales and is_sale_control(cells, product_column):
                control_rows.append((number, cells))
                continue
            if header_keys(cells)[0] in {"total", "subtotal", "grand_total"}:
                continue
            claimed[record].update(range(section.first_column, section.last_column + 1))
            rows.append((number, cells))
        # A renamed sales export still supplies facts for comparison with revisions.
        # Unmatched rows from exact copies are held after cross-file reconciliation.
        evidence_only = mode == "inspect_only" or (duplicate and not classified_sales)
        if evidence_only:
            items = [raw_observation(file, number, cells) for number, cells in rows]
        elif target == "source_observation":
            items = mapped_observation_items(file, headers, rows, section, classified_sales=classified_sales)
        else:
            items = standard_items(file, headers, target, rows, section)
        if sales:
            add_mapped_sales_controls(file, section, headers, rows, control_rows)
        for item in items:
            item["key"] = f"{section.key}-{item['key']}"
            if classified_sales and not evidence_only:
                sale_line_evidence(file, section, item)
            if section.identity_fields and not evidence_only:
                file["identities"].append({
                    "namespace": section.identity_namespace, "targetEntity": target,
                    "identityFields": list(section.identity_fields),
                    "identityValues": [item["proposed"].get(key) for key in section.identity_fields],
                    "facts": {key: value for key, value in item["proposed"].items()
                              if key not in {"source_cells", "source_worksheet"}},
                    "source": identity_source(file, section, item),
                })
        if items:
            batches.append((target, items))
    remaining = []
    for record, (number, cells) in enumerate(file["rows"], 1):
        unselected = [value if column not in claimed[record] else "" for column, value in enumerate(cells, 1)]
        if any(value.strip() for value in unselected):
            item = raw_observation(file, number, unselected, key=f"unselected-row-{number}",
                                   issue="These cells are outside the selected data sections or contain control totals. They remain source evidence for review.")
            add_control_evidence(file, item)
            remaining.append(item)
    if remaining:
        batches.append(("source_observation", remaining))
    notes = (["Detected a historical shop-sales table from its column labels. Review the proposed mapping and original cells."]
             if detected_sales else
             ["Prepared sections preserve all unselected source cells as evidence. No business records were created."])
    if detected_sales and rules.exact_shop_sale_fields(detected_sales.expected_headers) != rules.SHOP_SALE_REQUIRED:
        notes.append("One column label needed a spelling correction to propose its mapping.")
    if duplicate:
        notes.append("Another selected file contains the same bytes. Both originals are retained for evidence review.")
    if not batches:
        fail("The selected sections contain no data records to review.")
    blank_count = sum(not any(value.strip() for value in cells) for _, cells in file["rows"])
    reviewed_rows = {item["source"]["row"] for _, items in batches for item in items}
    header_count = sum(any(value.strip() for value in cells) and number not in reviewed_rows for number, cells in file["rows"])
    return batches, notes, blank_count, header_count


def automatic_section(file, key, target, items, headers=None):
    records = [file["record_numbers"][item["source"]["row"]] for item in items]
    first = min(records)
    last = max(records)
    matching_headers = [record for record, (_, cells) in enumerate(file["rows"][:first - 1], 1)
                        if headers is not None and header_keys(cells) == headers]
    return {"key": key, "targetEntity": target, "headerRecord": matching_headers[-1] if matching_headers else None,
            "firstRecord": first, "lastRecord": last, "firstColumn": 1,
            "lastColumn": max((len(file["rows"][record - 1][1]) for record in records), default=0),
            "headerSha256": rules.fingerprint(file["rows"][matching_headers[-1] - 1][1]) if matching_headers else None}


def layout_fingerprint(file):
    """Pin original headers and section starts, allowing an export to grow in rows."""
    sections = []
    for section in file["sections"]:
        sections.append({key: section[key] for key in (
            "key", "targetEntity", "headerRecord", "firstRecord", "firstColumn", "lastColumn", "headerSha256")})
    return rules.fingerprint({"worksheet": file["sheet"], "sections": sections})


def file_coverage(file, batches):
    item_keys = defaultdict(list)
    for _, items in batches:
        for item in items:
            item_keys[item["source"]["row"]].append(item["key"])
    records = []
    for index, ((number, cells), (start, end)) in enumerate(zip(file["rows"], file["coordinates"]), 1):
        disposition = "review" if item_keys[number] else "header" if any(value.strip() for value in cells) else "blank"
        sections = [section["key"] for section in file["sections"]
                    if section["headerRecord"] == index or section["firstRecord"] <= index <= section["lastRecord"]]
        records.append({"record": index, "rowStart": start, "rowEnd": end, "columns": len(cells),
                        "sectionKeys": sections, "disposition": disposition, "itemKeys": item_keys[number]})
    counts = Counter(record["disposition"] for record in records)
    coverage = {"fileName": file["name"], "sourceSha256": file["sha256"], "byteCount": file["byte_count"],
            "status": "prepared", "worksheet": file["sheet"], "recordCount": len(records),
            "reviewRecords": counts["review"], "blankRecords": counts["blank"], "headerRecords": counts["header"],
            "records": records, "sections": file["sections"], "layoutSha256": layout_fingerprint(file), "error": None}
    if file["controls"]:
        coverage["controls"] = [{key: value for key, value in control.items() if key not in {"raw", "column"}}
                                for group in file["controls"].values() for control in group]
    return coverage


def reconcile_report_periods(files):
    """Compare report versions/coverage without treating summary rows as transactions."""
    reports = [(file, block) for file in files for block in file["blocks"]]
    result = []
    for index, (file, block) in enumerate(reports):
        for other_file, other in reports[:index]:
            status = None
            if block["content_hash"] == other["content_hash"]:
                status = "same_record"
            elif block["shop"] is not None and block["shop"] == other["shop"]:
                if block["title"] == other["title"]:
                    status = "conflicting_version"
                elif farm.report_overlap(block, other):
                    status = "overlapping_period"
            if status is None:
                continue
            sources = []
            for selected_file, selected_block in ((other_file, other), (file, block)):
                record = selected_block["source"]["row"]
                start, end = selected_file["coordinates"][record - 1]
                sources.append({"fileName": selected_file["name"], "sourceSha256": selected_file["sha256"],
                                "record": record, "rowStart": start, "rowEnd": end,
                                "sectionKey": "table-1", "itemKey": f"row-{start}",
                                **({"worksheet": selected_file["sheet"]} if selected_file["sheet"] else {})})
            result.append({"status": status,
                           "identitySha256": rules.fingerprint({"kind": "report_coverage", "shop": block["shop"],
                                                                "sources": sources}), "sources": sources})
            if len(result) > 5000:
                fail("Too many overlapping report versions were selected. Review a smaller group of source versions.")
    return result


def prepare_managed_selection(file, mode, duplicate):
    selection = file["options"].managed_selection
    rows = [(number, cells) for number, cells in file["rows"] if any(value.strip() for value in cells)]
    header_number = file["selection_header"]
    header = next((cells for number, cells in rows if number == header_number), [])
    data = [(number, cells) for number, cells in rows if number != header_number]
    if not data:
        fail("The selected source cells contain no data rows to review.")
    headers = header_keys(header)
    target = None if mode == "inspect_only" or duplicate or not header else structured_target("", headers)
    notes = ["Only the selected source cells were prepared for review."]
    if target:
        sections, issue = structured_sections(data, headers, target)
        if sections and len(sections) == 1 and sections[0][0] == target:
            items = standard_items(file, headers, target, sections[0][2])
            section = automatic_section(file, "selected-range", target, items, headers)
        else:
            if issue:
                notes.append(issue)
            target = None
    if not target:
        target = "source_observation"
        items = [raw_observation(file, number, cells,
                                 issue="Review this source evidence; no business-record import was approved."
                                 if mode == "inspect_only" else None)
                 for number, cells in data]
        section = automatic_section(file, "selected-range", target, items)
    section.update({"firstColumn": selection.first_column, "lastColumn": selection.last_column})
    file["sections"] = [section]
    return [(target, items)], notes, len(file["rows"]) - len(rows), len(rows) - len(items)


def detect_flat_sales_section(file, visible):
    header_number, headers = visible[0]
    mapping = rules.classify_shop_sale_headers(headers)
    if mapping is None or len(visible) <= 1:
        return None
    product_column = next(index for index, header in enumerate(headers) if mapping.get(header) == "product_label")
    found_data = False
    control_seen = False
    for _, cells in visible[1:]:
        if len(cells) > len(headers):
            return None
        if is_sale_control(cells, product_column):
            if control_seen or not found_data:
                return None
            control_seen = True
            continue
        if control_seen:
            return None
        if cells == headers:
            continue
        # A neighboring title or differently arranged table needs an explicit section.
        if (sum(bool(cell.strip()) for cell in cells) <= 1
                or len(rules.exact_shop_sale_fields(cells)) >= 2
                or structured_target("", header_keys(cells))):
            return None
        found_data = True
    if not found_data:
        return None
    return rules.parse_section({
        "key": "table-1", "targetEntity": "source_observation",
        "headerRecord": file["record_numbers"][header_number],
        "firstRecord": file["record_numbers"][visible[1][0]],
        "lastRecord": file["record_numbers"][visible[-1][0]],
        "expectedHeaders": headers, "headerMap": mapping,
    })


def prepare_file(file, mode, duplicate):
    if file.get("options") and file["options"].managed_selection:
        return prepare_managed_selection(file, mode, duplicate)
    if file.get("options") and file["options"].sections:
        return prepare_sections(file, mode, duplicate)
    visible = [(number, cells) for number, cells in file["rows"] if any(value.strip() for value in cells)]
    if not visible:
        fail("A selected source has no nonempty rows to review.")
    if mode == "prepare_import" and not file["blocks"]:
        sales = detect_flat_sales_section(file, visible)
        if sales:
            return prepare_sections(file, mode, duplicate, detected_sales=sales)
    headers = header_keys(visible[0][1])
    target = None if mode == "inspect_only" or file["blocks"] or duplicate else structured_target(file["name"], headers)
    notes = []
    if duplicate:
        notes.append("Another selected file contains the same bytes. Both originals are retained for evidence review.")
    if target:
        sections, issue = structured_sections(visible[1:], headers, target)
        if sections:
            batches = [(entity, standard_items(file, keys, entity, rows)) for entity, keys, rows in sections]
            file["sections"] = [automatic_section(file, f"table-{index}", entity, items, keys)
                                for index, ((entity, keys, _), (_, items)) in enumerate(zip(sections, batches), 1)]
        elif issue:
            notes.append(issue)
            batches = [("source_observation", observation_items(file, file["blocks"]))]
        else:
            fail("A selected structured table has no data rows to review.")
    else:
        batches = [("source_observation", observation_items(
            file, file["blocks"], inspection_only=mode == "inspect_only", duplicate=duplicate
        ))]
    if not file["sections"]:
        file["sections"] = [automatic_section(file, f"table-{index}", target, items)
                            for index, (target, items) in enumerate(batches, 1) if items]
    if file["sheet"]:
        notes.append("XLSX source rows refer to original worksheet row numbers.")
    blank_count = len(file["rows"]) - len(visible)
    header_count = len(visible) - sum(len(items) for _, items in batches)
    return batches, notes, blank_count, header_count


def business_date(block):
    period = block["period"]
    if not period:
        return {"precision": "invalid" if "invalid_period" in " ".join(block["issues"]) else "undated",
                "raw": block["title"]}
    try:
        end = (date.fromisoformat(period["end"]) + timedelta(days=1)).isoformat()
    except (ValueError, OverflowError):
        return {"precision": "invalid", "raw": block["title"]}
    return {"precision": "day" if period["start"] == period["end"] else "interval",
            "from": period["start"], "toExclusive": end, "raw": block["title"]}


DATE_HEADERS = {"date", "as of", "invoice date", "business date", "count date", "balance date", "source count date"}


def source_day(raw, *, day_first=False, order="iso"):
    """Locale dates require a reviewed option or an already verified farm layout."""
    return rules.parse_date(raw, "dmy" if day_first else order)


def shop_sale_columns(file, block):
    """Locate the sales triplet within the known report layout."""
    column = block["sale_first_column"]
    header = file["rows"][block["header_row"] - 1][1][column:]
    labels = [farm.source_notes.normalized(REPORT_CURRENCY.sub("", value)) for value in header]
    if (len(labels) < 3 or not all(label in choices for label, choices in zip(labels, SHOP_SALE_HEADERS))
            or any(label in choices for label in labels[3:] for choices in SHOP_SALE_HEADERS)):
        return None
    currencies = {}
    for text in (block["title"], *header[:3]):
        for raw in REPORT_CURRENCY.findall(text):
            currencies[sale_currency(raw)] = raw
    currency, raw_currency = next(iter(currencies.items())) if len(currencies) == 1 else (None, None)
    return column, currency, raw_currency, len(currencies) > 1


def shop_sale_amounts(line, raw_amounts):
    # The source parser also supports loose historical observations. Require
    # ordinary fixed-point source cells and the native operation's value bounds.
    if len(raw_amounts) != 3 or not all(re.fullmatch(r"[+]?[0-9][0-9., ]*", raw.strip()) for raw in raw_amounts):
        return None
    values = [proposed_value(line[key] or "", "decimal") for key in rules.SHOP_SALE_AMOUNTS]
    return dict(zip(rules.SHOP_SALE_AMOUNTS, zip(raw_amounts, values))) if exact_sale_amounts(values) else None


def sales_control(file, section_key, number, column, raw, values, currency, reported, report_row=None):
    total = sum((Decimal(value) for value in values if value is not None), Decimal(0))
    control = {
        "sectionKey": section_key, "label": "Reported shop sales subtotal", "row": number,
        "reported": reported, "computed": format(total, "f"),
        "difference": format(Decimal(reported) - total, "f") if reported is not None else None,
        "currency": currency, "missingLineValues": values.count(None), "raw": raw, "column": column,
    }
    if report_row is not None:
        control["reportRow"] = report_row
    file["controls"][number].append(control)


def cell_at(cells, column):
    return cells[column] if column < len(cells) else ""


def add_mapped_sales_controls(file, section, headers, rows, controls):
    if len(controls) != 1 or not rows:
        return
    number, cells = controls[0]
    if rows[-1][0] >= number:
        return
    column = headers.index("sale_amount")
    currency_column = headers.index("currency_code")
    currencies = {sale_currency(cell_at(row, currency_column)) for _, row in rows}
    if len(currencies) != 1 or None in currencies:
        return
    raw = cell_at(cells, column)
    options = file["options"]
    sales_control(file, section.key, number, section.first_column + column, raw,
                  [rules.parse_decimal(cell_at(row, column), options) for _, row in rows],
                  next(iter(currencies), None), rules.parse_decimal(raw, options))


def add_audit_sales_control(file, block, columns):
    subtotal_record = block["primary_total_row"]
    if subtotal_record is None or not block["lines"]:
        return
    number, subtotal = file["rows"][subtotal_record - 1]
    column, currency, _, currency_conflict = columns
    if currency_conflict:
        return
    column += 2
    options = file.get("options")

    def parse(raw):
        if not re.fullmatch(r"[+]?[0-9][0-9., ]*", raw.strip()):
            return None
        if options and options.decimal_separator:
            return rules.parse_decimal(raw, options)
        return proposed_value(farm.number(raw) or "", "decimal")

    raw = cell_at(subtotal, column)
    sales_control(file, "table-1", number, column + 1, raw,
                  [parse(cell_at(file["rows"][line["source"]["row"] - 1][1], column)) for line in block["lines"]],
                  currency, parse(raw), file["rows"][block["source"]["row"] - 1][0])


def add_control_evidence(file, item):
    controls = file["controls"].get(item["source"]["row"], [])
    if not controls:
        return
    item["issue"] = clipped(item["issue"] + " This subtotal is reconciliation evidence. It does not create a sale.", 2000)
    if len(controls) != 1:
        return
    control = controls[0]
    field_values = (
        ("reported_sales_subtotal", "Reported shop sales subtotal", control["raw"], control["reported"]),
        ("source_sales_line_sum", "Sum of populated source sales lines", None, control["computed"]),
        ("sales_subtotal_difference", "Reported subtotal minus source line sum", None, control["difference"]),
    )
    for key, label, raw, value in field_values:
        evidence = field(key, raw, label=label)
        if raw is not None:
            evidence["sourceColumn"] = control["column"]
        item["fields"].append(evidence)
        item["proposed"][key] = value


def add_report_evidence(file, item, block, columns, duplicate):
    """Keep the original report context on both lines and controls, including held periods."""
    flags = set(block["issues"])
    if duplicate:
        flags.add("duplicate_audit_dataset")
    if columns is None:
        flags.add("unverified_layout")
    elif columns[3]:
        flags.add("conflicting_currency")
    context = {
        "report_row": str(file["rows"][block["source"]["row"] - 1][0]),
        "report_header_row": str(file["rows"][block["header_row"] - 1][0]),
    }
    if block["shop_basis"] != "explicit_report_heading":
        flags.add("unverified_heading")
    elif "shop" not in item["proposed"]:
        context["business_location"] = block["shop"]
    if columns and columns[1] and "currency_code" not in item["proposed"]:
        context["report_currency"] = columns[1]
    if flags:
        context["report_flags"] = " ".join(sorted(flags))
    for key, value in context.items():
        item["fields"].append(field(key, value))
        item["proposed"][key] = value


def audit_observation(block, line, cells, sale_report, inspection_only):
    date_evidence = business_date(block)
    line_issues = set(block["issues"] + line["issues"])
    sale_amounts = None
    if sale_report and line["raw_product_label"]:
        column, currency, raw_currency, currency_conflict = sale_report
        if (not currency_conflict and date_evidence["precision"] == "day" and block["shop_basis"] == "explicit_report_heading"
                and not set(block["issues"]) & {"file_and_title_shop_disagree", "duplicate_audit_dataset",
                                               "conflicting_same_title_audits"}):
            sale_amounts = shop_sale_amounts(line, cells[column:column + 3])
    product_column = block["sale_first_column"] - 8
    product = field("product_label", cell_at(cells, product_column), required=sale_amounts is not None)
    product["sourceColumn"] = product_column + 1
    fields = [product]
    proposed = {"product_label": line["product_label"] or None}
    issues = []
    if sale_amounts is None:
        fields.append(field("unit", None, required=not inspection_only))
        proposed["unit"] = None
        if not sale_report and not inspection_only:
            issues.append("The sales column layout is unfamiliar, ambiguous or duplicated. Review the source column mapping before importing sales.")
        elif sale_report and sale_report[3]:
            issues.append("The report heading and sales columns contain conflicting currency codes. Resolve the currency before importing sales.")
    else:
        sale_date = date_evidence["from"]
        fields.extend([
            field("observation_kind", "historical_shop_sale"),
            field("shop", block["shop"], required=True),
            field("sale_date", sale_date, kind="date", required=True),
            field("currency_code", raw_currency, required=True),
            field("source_unit", None),
        ])
        proposed.update({"observation_kind": "historical_shop_sale", "shop": block["shop"],
                         "sale_date": sale_date, "currency_code": currency, "source_unit": None})
        issues.append("Verify the dated shop sale before saving it in Sales.")
        if currency is None:
            issues.append("Confirm the sales currency from the source or company records.")
        subtotal = block["totals"].get("sale_amount", {})
        declared = subtotal.get("declared")
        if declared is not None and Decimal(declared) != Decimal(subtotal["sum_of_nonblank_lines"]):
            line_issues.add("sale_amount_subtotal_mismatch")
    issues.extend(AUDIT_ISSUES.get(issue, issue.replace("_", " ")) for issue in sorted(line_issues))
    for index, key in enumerate(["opening_quantity", "received_quantity", "available_quantity", "closing_quantity",
                                 "consumed_quantity", "cost_unit_price", "consumed_cost", *rules.SHOP_SALE_AMOUNTS], product_column + 1):
        required = sale_amounts is not None and key in sale_amounts
        if required:
            original, value = sale_amounts[key]
        else:
            original = cell_at(cells, index)
            value = proposed_value(line[key] or "", "decimal")
        evidence = field(key, original, kind="decimal", required=required)
        evidence["sourceColumn"] = index + 1
        fields.append(evidence)
        proposed[key] = value
    return date_evidence, fields, proposed, issues


def supplementary_date_facts(file):
    """Retain dates only for the existing preflight's verified source layouts.

    Filenames select a known layout, never a date. Calendar evidence comes from
    the same source headings and column positions checked by farm preflight.
    """
    rows = [cells for _, cells in file["rows"]]
    facts = {}
    name = file["name"]

    def heading_dates(index):
        return re.findall(r"(?<![0-9])(?:[0-9]{1,2}/){2}[0-9]{4}(?![0-9])", " ".join(rows[index]))

    if (name == "Sheet5-Table 1.csv" and len(rows) >= 15
            and rows[9][3:5] == ["PCS", "KGS"]):
        dates = heading_dates(6)
        if len(dates) == 1:
            evidence = source_day(dates[0], day_first=True)
            for number in range(11, 15):
                if len(rows[number - 1]) >= 5 and rows[number - 1][2].strip():
                    facts[number] = (evidence, "historical_inventory_count")
    elif name == "Sheet2-Table 1.csv" and len(rows) >= 40:
        dates = heading_dates(5)
        if len(dates) == 1:
            evidence = source_day(dates[0], day_first=True)
            for lo, hi in [(8, 14), (17, 25), (28, 31), (35, 39)]:
                for number in range(lo, hi + 1):
                    if (len(rows[number - 1]) >= 4 and rows[number - 1][2].strip()
                            and farm.number(rows[number - 1][3]) is not None):
                        facts[number] = (evidence, "historical_balance_snapshot")
    elif name == "Sheet1-Table 1.csv" and len(rows) >= 16:
        dates = heading_dates(6)
        if len(dates) == 2:
            period, issue = farm.period(" ".join(dates))
            evidence = business_date({"period": period, "title": " ".join(dates), "issues": [issue] if issue else []})
            for number in range(10, 16):
                if (len(rows[number - 1]) >= 7 and rows[number - 1][2].strip()
                        and any(farm.number(cell) is not None for cell in rows[number - 1][3:6])):
                    facts[number] = (evidence, "historical_customer_sales_summary")
    return facts


def observation_items(file, blocks, *, inspection_only=False, duplicate=False):
    by_record = {line["source"]["row"]: (block, line) for block in blocks for line in block["lines"]}
    by_subtotal = {block["primary_total_row"]: block for block in blocks if block["primary_total_row"]}
    sale_reports = {}
    for block in blocks:
        columns = shop_sale_columns(file, block)
        if columns is not None:
            add_audit_sales_control(file, block, columns)
        sale_reports[block["source"]["row"]] = columns
    items = []
    supplementary = supplementary_date_facts(file)
    # Use the same tail interpretation as offline recovery, retaining every raw
    # row here. The API owns revisions and human confirmation of all proposals.
    tail_items = {}
    tail_dates = {}
    if blocks and not inspection_only:
        observations, _ = farm.supplemental_observations(
            [{"file": file["name"], "sha256": file["sha256"],
              "rows": [cells for _, cells in file["rows"]]}], blocks
        )
        for dataset in farm.supplemental_review_datasets(observations):
            for item in dataset["items"]:
                tail_items[item["source"]["row"]] = item
        by_id = {block["id"]: block for block in blocks}
        tail_dates = {observation["source"]["row"]: business_date(by_id[observation["audit_id"]])
                      for observation in observations}
    first = next(((index, cells) for index, (_, cells) in enumerate(file["rows"], 1)
                  if any(cell.strip() for cell in cells)), (0, []))
    date_columns = [index for index, value in enumerate(first[1])
                    if rules.normalized_header(value) in DATE_HEADERS | rules.PRICE_EFFECTIVE_DATE_HEADERS]
    for record_index, (row_number, cells) in enumerate(file["rows"], start=1):
        if not any(value.strip() for value in cells):
            continue
        raw = json.dumps(cells, ensure_ascii=False, separators=(",", ":"))
        if len(raw.encode("utf-8")) > MAX_VALUE:
            fail("A historical source row exceeds the 2,000-byte review limit. Split its columns and retry.")
        fields = [field("source_cells", raw, required=True)]
        proposed = {"source_cells": raw}
        issues = (["File inspection only: retain this source as evidence; no business-record import was approved."]
                  if inspection_only else
                  ["Historical source observation: review its meaning; do not post it as current stock, debt, or a transaction."])
        label = next((cell for cell in cells if cell.strip()), f"Row {row_number}")
        item = {"key": f"row-{row_number}", "source": source_ref(file, row_number)}
        if date_columns and record_index > first[0]:
            raw_dates = [cells[index] if index < len(cells) else "" for index in date_columns]
            known_dates = set(value.strip() for value in raw_dates if value.strip())
            if len(known_dates) > 1:
                item["businessDate"] = {"precision": "invalid", "raw": clipped("; ".join(raw_dates), MAX_VALUE)}
                issues.append("The row contains conflicting date fields; choose its supported historical date.")
            else:
                options = file.get("options")
                item["businessDate"] = source_day(next(iter(known_dates), ""), order=options.date_order if options else "iso")
            if item["businessDate"]["precision"] == "invalid":
                issues.append("The source date is invalid or ambiguous and remains unresolved; use ISO YYYY-MM-DD.")
        if record_index in supplementary:
            item["businessDate"], kind = supplementary[record_index]
            fields.append(field("observation_kind", kind))
            proposed["observation_kind"] = kind
            structured = []
            if kind == "historical_customer_sales_summary":
                period_start = item["businessDate"].get("from")
                exclusive_end = item["businessDate"].get("toExclusive")
                period_end = (date.fromisoformat(exclusive_end) - timedelta(days=1)).isoformat() if exclusive_end else None
                structured = [
                    ("customer_label", "Source customer label", cells[2], "text"),
                    ("period_start", "Period start (YYYY-MM-DD)", period_start, "date"),
                    ("period_end", "Period end (YYYY-MM-DD)", period_end, "date"),
                    ("quantity", "Recorded quantity (unit to confirm)", cells[3], "decimal"),
                    ("unit_price", "Recorded price per source unit (RWF)", cells[4], "decimal"),
                    ("sales_total", "Recorded sales total (RWF)", cells[5], "decimal"),
                    ("source_unit", "Source quantity unit", None, "text"),
                    ("product_scope", "Product or summary scope", None, "text"),
                    ("payment_comment", "Source payment comment", cells[6], "text"),
                ]
                label = cells[2].strip()
            elif kind == "historical_inventory_count":
                structured = [
                    ("count_date", "Count date (YYYY-MM-DD)", item["businessDate"].get("from"), "date"),
                    ("product_label", "Source product label", cells[2], "text"),
                    ("pieces", "Recorded piece count", cells[3], "decimal"),
                    ("kilograms", "Recorded weight (kg)", cells[4], "decimal"),
                    ("business_location", "Business location", None, "text"),
                ]
                label = cells[2].strip()
            for key, field_label, value, field_kind in structured:
                fields.append(field(key, value, kind=field_kind, label=field_label))
                proposed[key] = proposed_value(value or "", field_kind)
        if record_index in by_record:
            block, line = by_record[record_index]
            label = line["product_label"] or f"Row {row_number}"
            item["businessDate"], audit_fields, audit_proposed, audit_issues = audit_observation(
                block, line, cells, None if inspection_only or duplicate else sale_reports[block["source"]["row"]],
                inspection_only
            )
            fields.extend(audit_fields)
            proposed.update(audit_proposed)
            issues.extend(audit_issues)
        if record_index in tail_items:
            tail = tail_items[record_index]
            issues.append(tail["issue"])
            item["businessDate"] = tail_dates[record_index]
            for value in tail["fields"]:
                # source_cells already holds the complete original row.
                if value["key"].startswith("source_text_"):
                    continue
                fields.append(value)
                candidate = tail["proposed"][value["key"]]
                proposed[value["key"]] = (proposed_value(candidate or "", "decimal")
                                           if value["kind"] == "decimal" else candidate)
        if file["sheet"]:
            fields.append(field("source_worksheet", file["sheet"]))
            proposed["source_worksheet"] = file["sheet"]
        item.update({"label": clipped(label, 300), "issue": clipped(" ".join(issues), 2000), "fields": fields, "proposed": proposed})
        if proposed.get("observation_kind") == "historical_shop_sale" and file.get("product_vocabulary"):
            apply_product_vocabulary(file, item, {entry["key"]: entry["sourceValue"] or "" for entry in fields})
        add_control_evidence(file, item)
        if not inspection_only and (record_index in by_record or record_index in by_subtotal):
            report = by_record[record_index][0] if record_index in by_record else by_subtotal[record_index]
            item["businessDate"] = business_date(report)
            add_report_evidence(file, item, report, sale_reports[report["source"]["row"]], duplicate)
        items.append(item)
    return items


def prepare_csv_source(name, data, digest, options, selection):
    if selection and (selection.encoding is None or options.delimiter is None):
        fail("An exact CSV selection requires the viewer encoding and delimiter.")
    rows, coordinates = csv_rows(data, options.delimiter if options else None,
                                 selection.encoding if selection else None)
    selection_header = None
    if selection:
        if (selection.last_row > len(rows)
                or selection.last_column > max((len(cells) for _, cells in rows), default=0)):
            fail("The selected cell range is outside the CSV.")
        indices = [index for index in range(len(rows)) if selection.includes_row(index + 1)]
        selection_header = rows[selection.header_row - 1][0] if selection.header_row else None
        coordinates = [coordinates[index] for index in indices]
        start, end = selection.first_column - 1, selection.last_column
        rows = [rows[index] for index in indices]
        rows = [(number, (cells[start:end] + [""] * (end - start))[:end - start])
                for number, cells in rows]
    validate_source_rows(rows)
    return prepared_source(name, digest, len(data), rows, None, coordinates, options, selection_header)


def validate_source_rows(rows):
    for number, cells in rows:
        if len(cells) > MAX_COLUMNS:
            fail(f"Source row {number} exceeds the 200-column preparation limit.")
        for value in cells:
            checked_value(value)


def prepared_source(name, digest, byte_count, rows, sheet, coordinates, options, selection_header=None):
    return {"name": name, "sha256": digest, "byte_count": byte_count, "rows": rows,
            "sheet": sheet, "coordinates": coordinates, "options": options,
            "selection_header": selection_header,
            "record_numbers": {number: index for index, (number, _) in enumerate(rows, 1)},
            "sections": [], "identities": [], "sale_lines": [], "controls": defaultdict(list)}


def read_original_sources(name, data, digest, options, available_worksheets, *, auto_select_worksheets=False):
    suffix = Path(name).suffix.lower()
    selection = options.managed_selection if options else None
    if suffix == ".csv":
        return [prepare_csv_source(name, data, digest, options, selection)]
    if suffix != ".xlsx":
        fail("Only CSV and XLSX sources are supported.")

    worksheet_names = options.worksheet_names if options else ()
    if selection:
        if selection.encoding or options.delimiter:
            fail("CSV parsing options cannot be applied to a worksheet.")
        bounds = (
            selection.first_row, selection.last_row, selection.first_column, selection.last_column,
            selection.header_row or 0,
        )
        workbook = import_workbook(data, "--import-range", selection.sheet_name, *map(str, bounds))
    elif worksheet_names:
        try:
            workbook = import_workbook(data, "--import-worksheets", *worksheet_names)
        except SelectedWorksheetMissing:
            available_worksheets[name] = import_workbook(data, "--import-worksheets")["worksheetNames"]
            raise
    else:
        mode = "--import-visible" if auto_select_worksheets else "--import-single-sheet"
        workbook = import_workbook(data, mode)

    if not selection and (worksheet_names or workbook["multiWorksheet"]):
        available_worksheets[name] = workbook["worksheetNames"]
    if not workbook["worksheets"]:
        fail("Choose which visible worksheets to prepare.")
    sources = []
    for sheet in workbook["worksheets"]:
        rows = sheet["rows"]
        validate_source_rows(rows)
        selected_options = options
        if options and not selection:
            selected_options = replace(options, sections=tuple(
                section for section in options.sections if section.worksheet_name in {None, sheet["name"]}
            ))
        source = prepared_source(name, digest, len(data), rows, sheet["name"],
                                 [(number, number) for number, _ in rows], selected_options,
                                 selection.header_row if selection else None)
        source["multi_worksheet"] = workbook["multiWorksheet"]
        sources.append(source)
    return sources


def coverage_held(original, message, worksheet=None):
    return {**original, "status": "held", "worksheet": worksheet, "recordCount": None,
            "reviewRecords": 0, "blankRecords": 0, "headerRecords": 0,
            "records": [], "sections": [], "layoutSha256": None, "error": message}


def compact_json(value, *, canonical=False):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=canonical,
                      allow_nan=False).encode("utf-8")


def review_fingerprint(datasets, coverage):
    """Hash the existing sorted JSON representation one bounded dataset at a time."""
    if len(datasets) > MAX_DATASETS:
        fail("The preparation exceeds the 100-review limit. Split the selection and retry.")
    digest = hashlib.sha256()
    size = 0

    def append(chunk):
        nonlocal size
        size += len(chunk)
        if size > MAX_DECODED_BYTES:
            fail("Prepared review exceeds the expanded size limit. Split the selection and retry.")
        digest.update(chunk)

    append(b'{"coverage":')
    append(compact_json(coverage, canonical=True))
    append(b',"datasets":[')
    for index, dataset in enumerate(datasets):
        if index:
            append(b',')
        chunk = compact_json(dataset, canonical=True)
        if len(chunk) > MAX_DATASET_BYTES:
            fail("A prepared review exceeds the supported size. Split the selection and retry.")
        append(chunk)
    append(b']}')
    return digest.hexdigest()


def encode_reply(result, *, accept_gzip):
    """Only negotiated successful replies can use a single gzip member."""
    data = compact_json(result)
    if len(data) > MAX_DECODED_BYTES:
        fail("Prepared review exceeds the expanded size limit. Split the selection and retry.")
    if len(data) > MAX_OUTPUT_BYTES and accept_gzip:
        data = gzip.compress(data, compresslevel=1, mtime=0)
        if len(data) <= MAX_OUTPUT_BYTES:
            return data
    if len(data) > MAX_OUTPUT_BYTES:
        fail("Prepared review exceeds the response limit. Import a smaller selection of files.")
    return data + b"\n"


def prepare(payload):
    mode = payload.get("mode") if isinstance(payload, dict) else None
    if not isinstance(mode, str) or mode not in {"prepare_import", "inspect_only"}:
        fail("Choose an approved preparation or inspection action before processing source files.")
    files = payload.get("files") if isinstance(payload, dict) else None
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
        fail("Choose between 1 and 20 source files.")
    rules.object_keys(payload, {"mode", "files", "preparation", "autoSelectWorksheets", "productVocabulary"}, {"mode", "files"},
                      "Preparation request")
    vocabulary = None
    if "productVocabulary" in payload:
        if mode != "prepare_import":
            fail("Product vocabulary is unavailable during source inspection.")
        vocabulary = rules.parse_product_vocabulary(payload["productVocabulary"])
    auto_select_worksheets = payload.get("autoSelectWorksheets", False)
    if type(auto_select_worksheets) is not bool or (auto_select_worksheets and mode != "prepare_import"):
        fail("Automatic worksheet selection requires import assessment.")
    preparation = payload.get("preparation")
    file_options = rules.parse_preparation(preparation)
    decoded, names, errors, available_worksheets = [], set(), {}, {}
    originals = []
    total_bytes = total_rows = total_cells = 0
    for file in files:
        if not isinstance(file, dict) or set(file) != {"fileName", "contentBase64"}:
            fail("Each source needs its original filename and base64 bytes.")
        name, encoded = file["fileName"], file["contentBase64"]
        if (not isinstance(name, str) or not name or len(name.encode("utf-8")) > 300
                or "/" in name or "\\" in name or any(ord(c) < 32 for c in name) or name in names):
            fail("Source filenames must be distinct plain filenames of at most 300 bytes.")
        if not isinstance(encoded, str) or len(encoded) > ((MAX_FILE_BYTES + 2) // 3) * 4:
            fail("A source exceeds the 5 MB file limit.")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            fail("A source contains invalid base64 bytes.")
        if not data or len(data) > MAX_FILE_BYTES:
            fail("Source files must contain between 1 byte and 5 MB.")
        total_bytes += len(data)
        if total_bytes > MAX_TOTAL_BYTES:
            fail("The source selection exceeds the 20 MB total limit.")
        names.add(name)
        digest = hashlib.sha256(data).hexdigest()
        options = file_options.get(name)
        if options is not None and options.source_sha256 != digest:
            fail("Preparation options refer to different source bytes. Review this version before continuing.")
        originals.append({"fileName": name, "sourceSha256": digest, "byteCount": len(data)})
        try:
            sources = read_original_sources(name, data, digest, options, available_worksheets,
                                            auto_select_worksheets=auto_select_worksheets)
        except PreparationError as error:
            errors[(name, None)] = str(error)
            continue
        total_rows += sum(len(file["rows"]) for file in sources)
        total_cells += sum(len(cells) for file in sources for _, cells in file["rows"])
        if total_rows > MAX_ROWS or total_cells > MAX_CELLS:
            fail("The source selection exceeds 25,000 rows or 100,000 cells. Split the selection and retry.")
        decoded.extend(sources)
    if set(file_options) - names:
        fail("Preparation options refer to a source outside this selection.")

    all_blocks = []
    for file in decoded:
        options = file["options"]
        parse_number = (lambda value: rules.parse_decimal(value, options)) if options and options.decimal_separator else farm.number
        file["blocks"] = ([] if options and options.managed_selection else
                          farm.audit_blocks(file["name"], [cells for _, cells in file["rows"]], parse_number))
        all_blocks.extend(file["blocks"])
    warnings = set()
    for index, block in enumerate(all_blocks):
        for other in all_blocks[:index]:
            issue = None
            if block["data_hash"] == other["data_hash"] and block["content_hash"] == other["content_hash"]:
                issue = "duplicate_audit_dataset"
            elif block["shop"] == other["shop"] and block["title"] == other["title"]:
                issue = "conflicting_same_title_audits"
            elif farm.report_overlap(block, other):
                issue = "overlapping_shop_periods"
            if issue:
                block["issues"].append(issue)
                other["issues"].append(issue)
                warnings.add(AUDIT_ISSUES[issue])
    prepared_files = []
    selected_layouts = defaultdict(list)
    hashes = Counter(original["sourceSha256"] for original in originals)
    for file in decoded:
        try:
            file["product_vocabulary"] = vocabulary
            batches, notes, blanks, headers = prepare_file(file, mode, hashes[file["sha256"]] > 1)
            options = file["options"]
            expected_layout = options.expected_layout_sha256 if options else None
            if options and options.worksheet_names:
                selected_layouts[file["name"]].append([file["sheet"], layout_fingerprint(file)])
            elif expected_layout is not None and layout_fingerprint(file) != expected_layout:
                fail("The source headers or section layout differ from this recipe. Review the changed layout before reusing its rules.")
        except PreparationError as error:
            errors[(file["name"], file["sheet"])] = str(error)
            continue
        label = f'{file["name"]} · {file["sheet"]}' if file["sheet"] and file["name"] in available_worksheets else file["name"]
        for note in notes:
            warnings.add(f'{label} — {note}')
        warnings.add(f'{label} — {len(file["rows"])} source records: '
                     f'{sum(len(items) for _, items in batches)} for review, {blanks} blank, {headers} headers.')
        prepared_files.append((file, batches))

    workbook_layouts = {name: rules.fingerprint(layouts) for name, layouts in selected_layouts.items()
                        if len(layouts) == len(file_options[name].worksheet_names)}
    changed_workbooks = {name for name in selected_layouts if file_options[name].expected_layout_sha256 is not None
                         and workbook_layouts.get(name) != file_options[name].expected_layout_sha256}
    if changed_workbooks:
        for file, _ in prepared_files:
            if file["name"] in changed_workbooks:
                errors[(file["name"], file["sheet"])] = (
                    "A selected worksheet layout changed. Review the changed headers before reusing this recipe."
                )
        prepared_files = [(file, batches) for file, batches in prepared_files if file["name"] not in changed_workbooks]

    reconciliation = rules.reconcile_identities([record for file, _ in prepared_files for record in file["identities"]])
    if mode != "inspect_only":
        reconciliation.extend(reconcile_report_periods([file for file, _ in prepared_files if not (file.get("options") and file["options"].sections)]))
    uncertain_identities = {reconciliation_item_key(source)
                            for decision in reconciliation for source in decision["sources"]}
    if reconciliation:
        counts = Counter(decision["status"] for decision in reconciliation)
        for status, count in sorted(counts.items()):
            warnings.add(f"Business identity review: {count} {status.replace('_', ' ')} group(s). Affected rows remain evidence until their identity is resolved.")
    sales_reconciliation = list(reconcile_sale_lines(
        (file for file, _ in prepared_files), uncertain_identities,
    ))
    reconciled_sales = {}
    for group in sales_reconciliation:
        retained = group.get("retainedSource")
        issue = (
            "This sale line matches another source row with the same stable reference and sale facts. "
            "The matching source row is listed in the reconciliation coverage."
            if retained else
            "This sale line reference has conflicting or incomplete facts across source rows. "
            "Use the reconciliation coverage to review the alternatives and prepare a corrected selection."
        )
        for source in group["sources"]:
            reconciled_sales[reconciliation_item_key(source)] = None if source == retained else issue
    reconciliation.extend(sales_reconciliation)
    datasets, coverage_files = [], {}
    sale_counts, sale_totals = Counter(), defaultdict(Decimal)
    for file, prepared_batches in prepared_files:
        duplicate = hashes[file["sha256"]] > 1
        batches = []
        for target, items in prepared_batches:
            ready, held = [], []
            for item in items:
                source_key = (file["name"], file["sheet"], item["key"])
                duplicate_issue = None
                if duplicate and item["proposed"].get("observation_kind") == "historical_shop_sale":
                    duplicate_issue = ("Another selected file contains the same bytes. "
                                       "Confirm the source sale-line identity before preparing this row.")
                sale_issue = reconciled_sales.get(source_key, duplicate_issue)
                if sale_issue:
                    retain_sale_source_evidence(item, sale_issue)
                    ready.append(item)
                elif source_key in uncertain_identities:
                    item["issue"] = clipped("Resolve the repeated, conflicting or missing business identity before creating records. " + item["issue"], 2000)
                    for value in item["fields"]:
                        value["export"] = False
                    (ready if target == "source_observation" else held).append(item)
                else:
                    ready.append(item)
                    sale = prepared_sale_amount(item)
                    if sale is not None:
                        currency, amount = sale
                        sale_counts[currency] += 1
                        sale_totals[currency] += amount
            if ready:
                batches.append((target, ready))
            if held:
                batches.append(("source_observation", held))
        coverage_files[(file["name"], file["sheet"])] = file_coverage(file, batches)
        for section, (target, items) in enumerate(batches, 1):
            for offset in range(0, len(items), 1000):
                title = clipped(file["name"], 130 if len(batches) > 1 else 160)
                if file["name"] in available_worksheets:
                    title = clipped(f'{clipped(file["name"], 85)} · {file["sheet"]}', 130)
                if len(batches) > 1:
                    title += f" · table {section}"
                if len(items) > 1000:
                    title += f" · rows {offset + 1}–{min(offset + 1000, len(items))}"
                datasets.append({"format": "lumiere-import-review/v1", "title": title, "targetEntity": target,
                                 "sourceFile": file["name"], "items": items[offset:offset + 1000]})
    if not datasets and not decoded and not available_worksheets:
        fail("; ".join(f"{name} — {error}" for (name, _), error in errors.items())[:1000])
    warnings.update(f"{name}{f' · {sheet}' if sheet else ''} — held. {error}"
                    for (name, sheet), error in errors.items())
    coverage = {"version": 1, "complete": not errors, "files": [], "reconciliation": reconciliation}
    if sale_counts:
        coverage["shopSalesTotals"] = [{"currency": currency, "rows": sale_counts[currency],
                                        "amount": format(sale_totals[currency], "f")}
                                       for currency in sorted(sale_counts)]
    for original in originals:
        name = original["fileName"]
        worksheets = available_worksheets.get(name)
        if (name, None) in errors:
            entries = [coverage_held(original, errors[(name, None)])]
        elif worksheets:
            entries = [coverage_files.get((name, sheet)) or coverage_held(original, errors[(name, sheet)], sheet)
                       for sheet in worksheets if (name, sheet) in coverage_files or (name, sheet) in errors]
        else:
            entries = [entry for (file_name, _), entry in coverage_files.items() if file_name == name]
            entries += [coverage_held(original, error, sheet)
                        for (file_name, sheet), error in errors.items() if file_name == name]
        for entry in entries:
            if worksheets:
                entry["availableWorksheets"] = worksheets
            if name in workbook_layouts:
                entry["workbookLayoutSha256"] = workbook_layouts[name]
        coverage["files"].extend(entries)
    receipt_options = ({"preparation": preparation, "productVocabulary": payload["productVocabulary"]}
                       if vocabulary else preparation)
    receipt = {"version": 1, "engineVersion": "lumiere-import-preparation/2",
               "sourceFingerprint": rules.fingerprint([{key: source[key] for key in ("fileName", "sourceSha256")} for source in originals]),
               "optionsSha256": rules.fingerprint(receipt_options),
               "outputSha256": review_fingerprint(datasets, coverage),
               "recipe": preparation.get("recipe") if preparation else None,
               "semantics": "deterministic_review_proposals"}
    summary = {"warnings": sorted(warnings), "coverage": coverage, "preparationReceipt": receipt}
    if len(compact_json(summary)) > MAX_OUTPUT_BYTES:
        fail("Prepared review coverage exceeds the response limit. Split the selection and retry.")
    return {"datasets": datasets, **summary}


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
        if len(raw) > MAX_INPUT_BYTES:
            fail("The preparation request exceeds the source-selection limit.")
        output = encode_reply(prepare(json.loads(raw)), accept_gzip="--accept-gzip" in sys.argv[1:])
    except (ValueError, DecimalException) as error:
        message = (str(error) if isinstance(error, PreparationError) else
                   "A source number exceeds supported decimal limits." if isinstance(error, DecimalException) else
                   "The preparation request is not valid JSON." if isinstance(error, json.JSONDecodeError) else
                   "The source contains an invalid or unsupported encoded value.")
        print(json.dumps({"error": message}))
        return 1
    sys.stdout.buffer.write(output)
    return 0


if __name__ == "__main__":
    sys.exit(main())

