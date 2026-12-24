"""Read-only shop sales evidence adapter for prepared and saved review items.

The result includes restricted source evidence for comparison inside the service.
It is neither a public response nor an instruction to create a business record.
"""
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP, localcontext
import re


# Only known sale fields or explicitly reviewed legacy labels express a mapping.
# Never infer one from a filename, neighboring product or unrestricted notes.
ALIASES = {
    "shop": ("shop", "business_location", "location"),
    "product": ("product_label", "original_product_label", "source_product_label", "product"),
    "quantity": ("sold_quantity", "quantity", "quantity_kg", "sold_quantity_kg", "sold_kg",
                 "source_quantity", "recorded_quantity"),
    "unit_price": ("sale_unit_price", "unit_price", "unit_price_rwf", "sale_unit_price_rwf",
                   "source_unit_price", "price_unit"),
    "amount": ("sale_amount", "sales_total", "sale_amount_rwf", "sales_total_rwf", "amount_rwf", "amount", "total"),
    "unit": ("source_unit", "unit", "uom"),
    "currency": ("currency_code", "currency", "report_currency"),
    "date": ("sale_date",),
    "period_start": ("period_start", "report_start"),
    "period_end": ("period_end", "report_end"),  # inclusive in legacy evidence
    "issuer": ("sale_line_issuer",),
    "reference": ("sale_line_reference",),
    "subtotal": ("reported_sales_subtotal",),
    "line_sum": ("source_sales_line_sum",),
}
FIELD_NAMES = {key: name for name, keys in ALIASES.items() for key in keys}
LEGACY_LABELS = {
    "business location": "business_location",
    "report period start": "period_start",
    "period start": "period_start",
    "period start (yyyy-mm-dd)": "period_start",
    "report period end": "period_end",
    "period end": "period_end",
    "period end (yyyy-mm-dd)": "period_end",
    "original product label": "original_product_label",
    "source product label": "source_product_label",
    "recorded sold quantity (kg)": "quantity_kg",
    "quantity (kg)": "quantity_kg",
    "recorded quantity (unit to confirm)": "recorded_quantity",
    "source quantity unit": "source_unit",
    "recorded sales unit price (rwf/kg)": "unit_price_rwf",
    "unit price (rwf)": "unit_price_rwf",
    "recorded price per source unit (rwf)": "unit_price_rwf",
    "recorded sales amount (rwf)": "amount_rwf",
    "sales total (rwf)": "sales_total_rwf",
    "recorded sales total (rwf)": "sales_total_rwf",
}
REPORT_HOLDS = {
    "duplicate_audit_dataset": "duplicate_report",
    "conflicting_same_title_audits": "conflicting_report",
    "overlapping_shop_periods": "overlapping_reports",
    "file_and_title_shop_disagree": "conflicting_shop",
    "sale_amount_subtotal_mismatch": "subtotal_mismatch",
    "missing_primary_subtotal": "missing_subtotal",
    "unlabeled_primary_subtotal": "unverified_subtotal",
    "conflicting_currency": "conflicting_currency",
    "unverified_heading": "unverified_heading",
    "unverified_layout": "unverified_layout",
}
NUMBERS = {"quantity", "unit_price", "amount", "subtotal", "line_sum"}
ONE_DAY = timedelta(days=1)


def _iso_day(value: str) -> date:
    day = date.fromisoformat(value)
    if day.isoformat() != value:
        raise ValueError("Expected YYYY-MM-DD")
    return day


def _interval(business_date: dict | None, day: str | None, start: str | None,
              end: str | None, holds: set[str]) -> tuple[str | None, str | None]:
    candidates = set()
    try:
        if business_date:
            precision = business_date.get("precision")
            if precision not in ("day", "interval", "month", "year"):
                raise ValueError("Unresolved business date")
            first = _iso_day(business_date.get("from"))
            stop = _iso_day(business_date.get("toExclusive"))
            if precision == "day" and stop != first + ONE_DAY:
                raise ValueError("Inconsistent daily precision")
            if precision == "month" and (first.day != 1 or stop != (first + timedelta(days=31)).replace(day=1)):
                raise ValueError("Inconsistent monthly precision")
            if precision == "year" and (first != date(first.year, 1, 1) or stop != date(first.year + 1, 1, 1)):
                raise ValueError("Inconsistent annual precision")
            candidates.add((first, stop))
        if day:
            first = _iso_day(day)
            candidates.add((first, first + ONE_DAY))
        if start or end:
            candidates.add((_iso_day(start), _iso_day(end) + ONE_DAY))
        if any(stop <= first for first, stop in candidates):
            raise ValueError("Invalid date range")
    except (TypeError, ValueError, OverflowError):
        holds.add("invalid_date")
        return None, None
    if len(candidates) != 1:
        holds.add("conflicting_date" if candidates else "missing_date")
        return None, None
    first, stop = candidates.pop()
    return first.isoformat(), stop.isoformat()


def _normalize(name: str, value: str) -> str | None:
    if name in NUMBERS:
        # Match the proposal limits in import_preparation.parse_decimal.
        if not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,6})?", value) or Decimal(value) <= 0:
            return None
        return format(Decimal(value).normalize(), "f")
    if name == "currency":
        code = value.upper()
        if code == "FRW":
            return "RWF"
        return code if re.fullmatch(r"[A-Z]{3}", code) and code != "XXX" else None
    if name == "unit":
        return value.lower()
    if name in ("issuer", "reference") and len(value.encode("utf-8")) > 160:
        return None
    return value


def normalize_item(item: dict) -> dict | None:
    """Keep unknowns unresolved. Only explicit sales lines and controls participate."""
    proposed = dict(item.get("proposed") or {})
    if proposed.get("observation_kind") in (
        "historical_customer_sales_summary", "historical_inventory_count", "historical_balance_snapshot"
    ):
        return None
    fields = {field["key"]: field for field in item.get("fields", [])}
    holds = set()
    price_per_kg = False
    if item.get("state") == "confirmed":
        # Older reviews used generated keys. Keep the original key in lineage
        # and reject competing destinations instead of taking the last value.
        for field in item.get("fields", []):
            key = field["key"]
            label = (field.get("label") or "").strip().casefold()
            alias = LEGACY_LABELS.get(label)
            if label == "recorded sales unit price (rwf/kg)":
                price_per_kg = True
            if not alias or alias == key:
                continue
            conflicting_key = key in FIELD_NAMES and FIELD_NAMES[key] != FIELD_NAMES[alias]
            if alias in fields or alias in proposed or conflicting_key:
                holds.add("unverified_layout")
                continue
            fields[alias] = field
            if key in proposed:
                proposed[alias] = proposed[key]
    keys = fields.keys() | proposed.keys()
    control = "reported_sales_subtotal" in keys
    sale = proposed.get("observation_kind") == "historical_shop_sale"
    if not control and not sale:
        # Require a sales-specific field or the complete legacy report shape.
        legacy = (keys.intersection(ALIASES["shop"]) and keys.intersection(ALIASES["product"])
                  and keys.intersection(ALIASES["unit_price"]) and keys.intersection(ALIASES["amount"]))
        if not legacy and not keys.intersection({"sold_quantity", "sale_unit_price", "sale_amount"}):
            return None
        activity = [key for name in ("quantity", "amount") for key in ALIASES[name] if key in keys]
        if not any(proposed.get(key) or fields.get(key, {}).get("sourceValue") for key in activity):
            return None  # Stock observations can share the sales columns.

    raw = {key: field.get("sourceValue") for key, field in fields.items()}
    for flag in (raw.get("report_flags") or "").split():
        if flag in REPORT_HOLDS:
            holds.add(REPORT_HOLDS[flag])

    def read(name: str, required: bool = True, implied: str | None = None) -> str | None:
        candidates = set() if implied is None else {implied}
        for key in ALIASES[name]:
            value = proposed.get(key, raw.get(key))
            original = raw.get(key)
            if any(isinstance(v, str) and v.lstrip().startswith("=") for v in (value, original)):
                holds.add("formula_" + name)
                return None
            if value is None or (isinstance(value, str) and value.strip().casefold() in ("", "unknown")):
                if original and original.strip():
                    holds.add("invalid_" + name)
                continue
            if not isinstance(value, str) or re.search(r"[\x00-\x1f\x7f-\x9f]", value):
                holds.add("invalid_" + name)
                return None
            normalized = _normalize(name, value.strip())
            if normalized is None:
                holds.add("invalid_" + name)
                return None
            candidates.add(normalized)
        if len(candidates) > 1:
            holds.add("conflicting_" + name)
            return None
        if not candidates and required and "invalid_" + name not in holds:
            holds.add("missing_" + name)
        return next(iter(candidates), None)

    start, stop = _interval(item.get("businessDate"), read("date", False),
                            read("period_start", False), read("period_end", False), holds)
    precision = None
    if start:
        source_precision = (item.get("businessDate") or {}).get("precision")
        daily = source_precision in (None, "day") and _iso_day(start) + ONE_DAY == _iso_day(stop)
        precision = "day" if daily else "period"
    currency_unit = any(key.endswith("_rwf") for name in ("amount", "unit_price")
                        for key in ALIASES[name] if key in keys)
    currency = read("currency", implied="RWF" if currency_unit else None)
    product = quantity = price = unit = issuer = reference = None
    if control:
        amount = read("subtotal")
        computed = read("line_sum")
    else:
        amount, quantity, price = read("amount"), read("quantity"), read("unit_price")
        product = read("product")
        if any(key in fields and not (raw.get(key) or "").strip() for key in ALIASES["product"]):
            product = None  # Never take an automatically carried label as evidence.
            holds.add("unverified_product")
        kg = price_per_kg or any(key.endswith("_kg") for key in ALIASES["quantity"] if key in keys)
        unit = read("unit", implied="kg" if kg else None)
        issuer, reference = read("issuer", False), read("reference", False)
        if bool(reference) != bool(issuer):
            holds.add("incomplete_reference")
        # A reviewer may edit the proposal, but a business event key must
        # already be present, unchanged and complete in the source itself.
        original_identity = tuple((raw.get(key) or "").strip() or None
                                  for key in ("sale_line_issuer", "sale_line_reference"))
        if (issuer, reference) != original_identity:
            holds.add("unverified_reference")
        if not (issuer and reference) or "unverified_reference" in holds:
            issuer = reference = None
        computed = None

    difference = None
    with localcontext() as context:
        context.prec = 40  # two source values of up to 18 digits each
        if quantity and price:
            computed = format(Decimal(quantity) * Decimal(price), "f")
        if computed and amount:
            difference = format(Decimal(amount) - Decimal(computed), "f")
            if Decimal(difference):
                if control:
                    holds.add("subtotal_mismatch")
                elif currency == "RWF" and Decimal(computed).quantize(1, rounding=ROUND_HALF_UP) == Decimal(amount):
                    holds.add("rounding_policy_required")
                else:
                    holds.add("amount_mismatch")

    def row_number(key: str) -> int | None:
        value = raw.get(key) or ""
        return int(value) if re.fullmatch(r"[1-9][0-9]{0,9}", value) else None

    return {
        "kind": "control" if control else "sale", "precision": precision,
        "shop": read("shop"), "product": product, "unit": unit, "currency": currency,
        "start": start, "endExclusive": stop, "reference": reference, "issuer": issuer,
        "quantity": quantity, "unitPrice": price, "amount": amount,
        "computedAmount": computed, "difference": difference, "holds": sorted(holds),
        "reportRow": row_number("report_row"), "headerRow": row_number("report_header_row"),
        "itemId": item.get("itemId"), "batchId": item.get("batchId"), "revision": item.get("revision"),
        "source": item.get("source"), "businessDate": item.get("businessDate"),
        "fieldSources": {key: {"sourceColumn": field.get("sourceColumn"), "sourceValue": raw[key]}
                         for key, field in fields.items() if key != "source_cells" and key == field["key"]},
    }
