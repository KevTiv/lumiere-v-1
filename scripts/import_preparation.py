"""Bounded, reproducible import rules. These rules only prepare review proposals."""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
import hashlib
import json
import re
from typing import Any
from unicodedata import combining, normalize


class PreparationError(ValueError):
    """An actionable preparation error which contains no source cell values."""


def fingerprint(value: Any) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"),
                         ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def object_keys(value: Any, allowed: set[str], required: set[str], label: str) -> dict:
    if not isinstance(value, dict) or set(value) - allowed or not required <= set(value):
        raise PreparationError(f"{label} contains missing or unsupported options.")
    return value


def bounded_text(value: Any, maximum: int, label: str) -> str:
    if (not isinstance(value, str) or not value or len(value.encode("utf-8")) > maximum
            or any(ord(character) < 32 for character in value)):
        raise PreparationError(f"{label} must be bounded text without control characters.")
    return value


def positive_int(value: Any, maximum: int, label: str) -> int:
    if type(value) is not int or not 1 <= value <= maximum:
        raise PreparationError(f"{label} is outside the supported range.")
    return value


def field_key(value: Any) -> str:
    if (not isinstance(value, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,99}", value)
            or value in {"constructor", "prototype"}):
        raise PreparationError("A preparation field name is invalid.")
    return value


# Deliberately excludes IDs, money, quantities, dates, status and approval fields.
# Localized numbers/dates have their own strict rules; aliases never convert units.
# Explicit recipe destinations. Never classify historical or payroll files
# by filename or a few matching headers.
SUBMITTED_REQUIRED = {
    "mrp_workcenter": ["name", "capacity", "active"],
    "mrp_bom": ["product_id", "product_qty", "product_uom_id"],
    "mrp_production": ["product_id", "product_qty", "product_uom_id", "warehouse_id", "location_src_id", "location_dest_id", "picking_type_id", "date_planned_start", "date_planned_finished"],
    "project_project": ["name", "currency_id"],
    "project_task": ["name", "project_id"],
    "project_timesheet": ["project_id", "employee_id", "date", "unit_amount", "currency_id"],
    "hr_contract": ["name", "employee_id", "date_start", "wage", "currency_id"],
    "hr_leave": ["employee_id", "leave_type_id", "date_from", "date_to", "number_of_days"],
    "hr_payslip": ["employee_id", "struct_id", "date_from", "date_to", "basic_wage", "gross_wage", "net_wage"],
}

TEXT_RULE_FIELDS = frozenset({
    "name", "description", "internal_reference", "barcode", "first_name", "last_name",
    "title", "email", "email_secondary", "phone", "mobile", "fax", "website", "street",
    "street2", "city", "state_code", "zip", "country_code", "tax_id", "company_registry",
    "industry", "notes", "complete_name", "product_label", "category", "counterparty",
    "document_reference", "external_reference", "currency", "business_interpretation",
})
SHOP_SALE_AMOUNTS = ("sold_quantity", "sale_unit_price", "sale_amount")
SHOP_SALE_REQUIRED = frozenset({"shop", "sale_date", "product_label", "currency_code", *SHOP_SALE_AMOUNTS})
SALE_LINE_IDENTITY = ("sale_line_issuer", "sale_line_reference")
OBSERVATION_DECIMALS = frozenset({"amount", "quantity", "pieces", "kilograms", "debit", "credit", *SHOP_SALE_AMOUNTS})
OBSERVATION_DATES = frozenset({"date", "business_date", "as_of", "invoice_date", "count_date", "balance_date", "sale_date"})
OBSERVATION_FIELDS = frozenset({
    "description", "name", "product_label", "category", "counterparty", "document_reference",
    "external_reference", "currency", "unit", "reported_method", "reported_destination",
    "business_interpretation", "observation_kind", "shop", "currency_code", "source_unit", *SALE_LINE_IDENTITY,
    "internal_reference", "barcode",
}) | OBSERVATION_DECIMALS | OBSERVATION_DATES


def normalized_header(value: str) -> str:
    plain = "".join(char for char in normalize("NFKD", value.casefold()) if not combining(char))
    return re.sub(r"[\W_]+", " ", plain).strip()


def product_term(value: str) -> str:
    """Keep punctuation, accents and qualifiers significant for exact product aliases."""
    return " ".join(normalize("NFC", value).lower().split())


@dataclass(frozen=True)
class ProductTarget:
    product_id: str
    label: str
    sku: str | None
    barcode: str | None


@dataclass(frozen=True)
class ProductVocabulary:
    revision: int
    terms: dict[str, tuple[str, ProductTarget] | None]


def parse_product_vocabulary(value: Any) -> ProductVocabulary:
    """Parse a single API-authorized snapshot. It is never a user recipe option."""
    keys = {"version", "organizationId", "companyId", "revision", "entries"}
    snapshot = object_keys(value, keys, keys, "Product vocabulary")
    positive_int(snapshot["version"], 1, "Product vocabulary version")
    revision = positive_int(snapshot["revision"], 2_147_483_647, "Product vocabulary revision")
    entries = snapshot["entries"]
    if not isinstance(entries, list) or len(entries) > 100:
        raise PreparationError("Product vocabulary exceeds the 100-entry limit.")

    def identifier(raw: Any) -> str:
        if (not isinstance(raw, str) or not re.fullmatch(r"[1-9][0-9]{0,19}", raw)
                or int(raw) > 2**64 - 1):
            raise PreparationError("Product vocabulary contains an invalid identifier.")
        return raw

    def text(raw: Any) -> str:
        result = bounded_text(raw, 160, "Product vocabulary value")
        if result.strip().lower() in {"", "unknown"} or any(127 <= ord(c) <= 159 for c in result):
            raise PreparationError("Product vocabulary contains an unsupported value.")
        return result.strip()

    identifier(snapshot["organizationId"])
    identifier(snapshot["companyId"])
    terms: dict[str, tuple[str, ProductTarget] | None] = {}
    labels: dict[str, set[ProductTarget]] = defaultdict(set)
    required = {"term", "productId", "label"}
    for entry in entries:
        object_keys(entry, required | {"sku", "barcode"}, required, "Product vocabulary entry")
        target = ProductTarget(identifier(entry["productId"]), text(entry["label"]),
                               text(entry["sku"]) if "sku" in entry else None,
                               text(entry["barcode"]) if "barcode" in entry else None)
        term = text(entry["term"])
        key = product_term(term)
        terms[key] = (term, target) if key not in terms else None
        labels[product_term(target.label)].add(target)
    # Treat a term shadowing another product or a non-unique target label as
    # ambiguous. Never use entry order to break a tie or chain aliases.
    for key, match in terms.items():
        if match is not None:
            _, target = match
            label = product_term(target.label)
            chained = label in terms and (terms[label] is None or terms[label][1] != target)
            if chained or len(labels[label]) > 1 or labels.get(key, {target}) != {target}:
                terms[key] = None
    return ProductVocabulary(revision, terms)


SHOP_SALE_HEADER_ALIASES = {
    "shop": {"shop name", "boutique", "magasin", "iduka"},
    "sale_date": {"date", "date of sale", "date de vente", "itariki", "itariki yo kugurisha"},
    "product_label": {"product", "sold product", "produit", "nom du produit", "igicuruzwa"},
    "sold_quantity": {"quantity sold", "quantite vendue", "quantites vendues", "qte s", "qtes s",
                      "ingano yagurishijwe", "umubare wagurishijwe"},
    "sale_unit_price": {"unit price", "sales unit price", "prix unitaire", "prix unitaire de vente",
                        "igiciro kuri kimwe"},
    "sale_amount": {"sales amount", "sales total", "total sale amount", "montant des ventes", "montant total",
                    "montant", "amafaranga yose", "igiteranyo"},
    "currency_code": {"currency", "devise", "code devise", "ifaranga"},
    "source_unit": {"unit", "unit of measure", "unite", "unite de mesure"},
    "sale_line_issuer": {"issuing system", "issuer", "systeme emetteur"},
    "sale_line_reference": {"pos line", "ligne pos", "reference de ligne de vente"},
    "internal_reference": {"sku", "product sku", "reference interne", "code article"},
    "barcode": {"bar code", "code-barres", "code barre"},
}
SHOP_SALE_HEADER_KEYS = {
    normalized_header(alias): key
    for key, aliases in SHOP_SALE_HEADER_ALIASES.items()
    for alias in aliases | {key}
}
SHOP_SALE_OPERATION_HEADERS = {"sold_quantity", "sale_unit_price", "sale_amount"}
PRICE_EFFECTIVE_DATE_HEADERS = frozenset({
    "date d effet", "date d application", "date d entree en vigueur", "date entree en vigueur",
    "effective date", "price effective date", "valid from",
})
HISTORICAL_HEADERS = frozenset({
    "date", "business date", "invoice date", "as of", "count date", "balance date", "source count date",
    "date de facturation", "date de comptage", "date de vente",
    "itariki", "itariki yo kugurisha", "quantity", "quantite", "amount", "montant", "balance", "solde",
    "debit", "credit", "pieces", "kilograms", "valid until",
}) | PRICE_EFFECTIVE_DATE_HEADERS | {
    alias for alias, key in SHOP_SALE_HEADER_KEYS.items() if key in SHOP_SALE_OPERATION_HEADERS | {"sale_date"}
}


def exact_shop_sale_fields(headers: Sequence[str]) -> set[str]:
    return {SHOP_SALE_HEADER_KEYS.get(normalized_header(header), "") for header in headers} & SHOP_SALE_REQUIRED


def single_header_edit(label: str, alias: str) -> bool:
    if abs(len(label) - len(alias)) > 1 or label == alias:
        return False
    if len(label) == len(alias):
        differences = [index for index, (left, right) in enumerate(zip(label, alias)) if left != right]
        if len(differences) == 1:
            return True
        return (len(differences) == 2 and differences[1] == differences[0] + 1
                and label[differences[0]:differences[1] + 1] == alias[differences[0]:differences[1] + 1][::-1])
    shorter, longer = sorted((label, alias), key=len)
    difference = next((index for index, (left, right) in enumerate(zip(shorter, longer)) if left != right), len(shorter))
    return shorter == longer[:difference] + longer[difference + 1:]


def has_historical_header(headers: list[str]) -> bool:
    normalized = {normalized_header(header) for header in headers}
    if normalized & HISTORICAL_HEADERS:
        return True
    # A possible effective-date typo can hold a price sheet for review without
    # assigning the ambiguous column any date semantics.
    return bool(normalized & {"sale price", "cost price"}) and any(
        7 <= len(label) <= 64 and single_header_edit(label, alias)
        for label in normalized for alias in PRICE_EFFECTIVE_DATE_HEADERS
    )


def classify_shop_sale_headers(headers: list[str]) -> dict[str, str] | None:
    """Detect a flat sale contract from role-labelled columns and a complete signature."""
    normalized = [normalized_header(header) for header in headers]
    # Reserve fields for the complete source row, worksheet and classified kind.
    if len(headers) > 29 or len(set(normalized)) != len(headers) or "observation kind" in normalized:
        return None
    fields = [SHOP_SALE_HEADER_KEYS.get(header) for header in normalized]
    known = [key for key in fields if key is not None]
    if len(set(known)) != len(known):
        return None
    missing = SHOP_SALE_REQUIRED - set(known)
    # Generic price and total labels only count alongside an explicit sales quantity.
    if "sold_quantity" in missing or len(missing) > 1:
        return None
    repairs = []
    for index, label in enumerate(normalized):
        if fields[index] is not None or not 7 <= len(label) <= 64:
            continue
        candidates = {key for alias, key in SHOP_SALE_HEADER_KEYS.items()
                      if len(alias) >= 7 and single_header_edit(label, alias)}
        if candidates.intersection(known):
            return None
        if candidates & missing:
            if candidates != missing:
                return None
            repairs.append(index)
    if missing:
        if len(repairs) != 1:
            return None
        fields[repairs[0]] = next(iter(missing))
    return {header: key for header, key in zip(headers, fields) if key is not None}


@dataclass(frozen=True)
class Section:
    key: str
    header_record: int
    first_record: int
    last_record: int
    target_entity: str
    expected_headers: tuple[str, ...]
    header_map: dict[str, str]
    aliases: tuple[dict[str, str], ...]
    transforms: tuple[dict[str, str], ...]
    first_column: int
    last_column: int
    identity_namespace: str | None
    identity_fields: tuple[str, ...]
    worksheet_name: str | None


@dataclass(frozen=True)
class ManagedSelection:
    sheet_name: str
    first_row: int
    last_row: int
    first_column: int
    last_column: int
    encoding: str | None
    header_row: int | None

    def includes_row(self, row: int) -> bool:
        return row == self.header_row or self.first_row <= row <= self.last_row


def parse_managed_selection(value: Any) -> ManagedSelection:
    required = {"documentId", "versionId", "current", "sheetName", "firstRow", "lastRow", "firstColumn", "lastColumn"}
    row = object_keys(value, required | {"encoding", "headerRow"}, required, "Document selection")
    for key in ("documentId", "versionId"):
        if not isinstance(row[key], str) or not re.fullmatch(r"[1-9][0-9]{0,19}", row[key]):
            raise PreparationError("The managed document and version identities are required.")
    if type(row["current"]) is not bool:
        raise PreparationError("The managed document version selector is invalid.")
    sheet = bounded_text(row["sheetName"], 255, "Worksheet name")
    first_row = positive_int(row["firstRow"], 1_048_576, "First selected row")
    last_row = positive_int(row["lastRow"], 1_048_576, "Last selected row")
    first_column = positive_int(row["firstColumn"], 200, "First selected column")
    last_column = positive_int(row["lastColumn"], 200, "Last selected column")
    encoding = row.get("encoding")
    header = positive_int(row["headerRow"], first_row, "Selected header row") if "headerRow" in row else None
    if encoding is not None and (not isinstance(encoding, str)
                                 or encoding not in {"utf-8", "utf-16le", "utf-16be", "windows-1252"}):
        raise PreparationError("Choose a supported CSV encoding.")
    if (first_row > last_row or first_column > last_column
            or (last_row - first_row + 1) * (last_column - first_column + 1) > 5000):
        raise PreparationError("Choose up to 5,000 cells in an ordered document selection.")
    return ManagedSelection(sheet, first_row, last_row, first_column, last_column, encoding, header)


@dataclass(frozen=True)
class FilePreparation:
    file_name: str
    source_sha256: str
    delimiter: str | None
    decimal_separator: str | None
    grouping_separator: str
    date_order: str
    sections: tuple[Section, ...]
    expected_layout_sha256: str | None = None
    managed_selection: ManagedSelection | None = None
    worksheet_names: tuple[str, ...] = ()


def parse_section(value: Any) -> Section:
    allowed = {"key", "headerRecord", "firstRecord", "lastRecord", "targetEntity",
               "expectedHeaders", "headerMap", "aliases", "transforms", "firstColumn",
               "lastColumn", "identityNamespace", "identityFields", "worksheetName"}
    row = object_keys(value, allowed, {"key", "headerRecord", "firstRecord", "lastRecord",
                                     "targetEntity", "expectedHeaders"}, "A source section")
    key = bounded_text(row["key"], 64, "Section identity")
    if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]*", key):
        raise PreparationError("Section identity must use letters, digits, underscores or hyphens.")
    header = positive_int(row["headerRecord"], 25_000, "Header record")
    first = positive_int(row["firstRecord"], 25_000, "First source record")
    last = positive_int(row["lastRecord"], 25_000, "Last source record")
    if not header < first <= last:
        raise PreparationError("A section needs a header before its ordered data records.")
    target = row["targetEntity"]
    if not isinstance(target, str) or target not in {*SUBMITTED_REQUIRED, "product", "contact", "stock_location", "source_observation", "farm_event"}:
        raise PreparationError("This destination requires a registered preparation contract.")
    headers = row["expectedHeaders"]
    if (not isinstance(headers, list) or not 1 <= len(headers) <= 200
            or any(not isinstance(item, str) or len(item.encode("utf-8")) > 2000 for item in headers)):
        raise PreparationError("A section needs its exact bounded source headers.")
    start_column = positive_int(row.get("firstColumn", 1), 200, "First source column")
    end_column = positive_int(row.get("lastColumn", start_column + len(headers) - 1), 200,
                              "Last source column")
    if end_column - start_column + 1 != len(headers):
        raise PreparationError("Section columns must match its expected source headers.")
    mapping = row.get("headerMap", {})
    if not isinstance(mapping, dict) or len(mapping) > 200 or not set(mapping) <= set(headers):
        raise PreparationError("Header mappings must name columns from the reviewed section.")
    for target_field in mapping.values():
        field_key(target_field)
    if len(set(mapping.values())) != len(mapping):
        raise PreparationError("Several source columns cannot silently replace the same field.")
    aliases = row.get("aliases", [])
    transforms = row.get("transforms", [])
    if not isinstance(aliases, list) or len(aliases) > 100 or not isinstance(transforms, list) or len(transforms) > 100:
        raise PreparationError("A section exceeds the bounded alias or transform limit.")
    seen_aliases: set[tuple[str, str]] = set()
    for alias in aliases:
        object_keys(alias, {"field", "from", "to"}, {"field", "from", "to"}, "An alias")
        if field_key(alias["field"]) not in TEXT_RULE_FIELDS:
            raise PreparationError("Aliases may only suggest text labels; amounts, units, identities and states require explicit review.")
        bounded_text(alias["from"], 2000, "Alias source")
        bounded_text(alias["to"], 2000, "Alias proposal")
        identity = (alias["field"], alias["from"])
        if identity in seen_aliases:
            raise PreparationError("Competing aliases need a separate review decision.")
        seen_aliases.add(identity)
    for transform in transforms:
        object_keys(transform, {"field", "operation"}, {"field", "operation"}, "A transform")
        if (field_key(transform["field"]) not in TEXT_RULE_FIELDS
                or not isinstance(transform["operation"], str)
                or transform["operation"] not in {"trim", "uppercase", "lowercase"}):
            raise PreparationError("Only reviewed text trimming and letter-case transforms are supported.")
    identity_fields = row.get("identityFields", [])
    namespace = row.get("identityNamespace")
    if (not isinstance(identity_fields, list) or len(identity_fields) > 8
            or any(not isinstance(item, str) for item in identity_fields)
            or len(set(identity_fields)) != len(identity_fields)):
        raise PreparationError("A business identity needs at most eight distinct fields.")
    for item in identity_fields:
        field_key(item)
    if bool(identity_fields) != (namespace is not None):
        raise PreparationError("An explicit identity namespace and its fields must be selected together.")
    if namespace is not None:
        bounded_text(namespace, 200, "Identity namespace")
    worksheet = bounded_text(row["worksheetName"], 255, "Worksheet name") if "worksheetName" in row else None
    return Section(key, header, first, last, target, tuple(headers), dict(mapping), tuple(aliases),
                   tuple(transforms), start_column, end_column, namespace, tuple(identity_fields), worksheet)


def parse_preparation(value: Any) -> dict[str, FilePreparation]:
    if value is None:
        return {}
    body = object_keys(value, {"version", "recipe", "files"}, {"version", "files"}, "Preparation")
    if type(body["version"]) is not int or body["version"] != 1:
        raise PreparationError("This preparation version is unsupported.")
    recipe = body.get("recipe")
    if recipe is not None:
        object_keys(recipe, {"key", "version"}, {"key", "version"}, "A preparation recipe")
        bounded_text(recipe["key"], 100, "Recipe key")
        positive_int(recipe["version"], 2_147_483_647, "Recipe version")
    files = body["files"]
    if not isinstance(files, list) or len(files) > 20:
        raise PreparationError("Preparation supports up to 20 file configurations.")
    result = {}
    for value in files:
        row = object_keys(value, {"fileName", "sourceSha256", "delimiter", "decimalSeparator",
                                 "groupingSeparator", "dateOrder", "sections", "expectedLayoutSha256", "managedSelection",
                                 "worksheetNames"},
                          {"fileName", "sourceSha256"}, "File preparation")
        name = bounded_text(row["fileName"], 300, "Prepared filename")
        digest = row["sourceSha256"]
        if name in result or not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise PreparationError("File preparation needs one exact source hash per filename.")
        layout = row.get("expectedLayoutSha256")
        if layout is not None and (not isinstance(layout, str) or not re.fullmatch(r"[a-f0-9]{64}", layout)):
            raise PreparationError("A reused source layout needs its exact structural fingerprint.")
        delimiter = row.get("delimiter")
        decimal = row.get("decimalSeparator")
        grouping = row.get("groupingSeparator", "none")
        order = row.get("dateOrder", "iso")
        if delimiter is not None and (not isinstance(delimiter, str) or delimiter not in {",", ";", "\t", "|"}):
            raise PreparationError("Choose a supported CSV delimiter.")
        if decimal is not None and (not isinstance(decimal, str) or decimal not in {".", ","}):
            raise PreparationError("Choose a supported decimal separator.")
        if (not isinstance(grouping, str) or grouping not in {".", ",", " ", "none"} or grouping == decimal
                or (decimal is None and grouping != "none")):
            raise PreparationError("Grouping needs a distinct, explicit decimal separator.")
        if not isinstance(order, str) or order not in {"iso", "dmy", "mdy"}:
            raise PreparationError("Choose ISO, day/month/year or month/day/year dates.")
        source_sections = row.get("sections", [])
        if not isinstance(source_sections, list) or len(source_sections) > 50:
            raise PreparationError("File preparation supports up to 50 reviewed sections.")
        sections = tuple(parse_section(section) for section in source_sections)
        if len({section.key for section in sections}) != len(sections):
            raise PreparationError("Section identities must be distinct within a file.")
        worksheets = row.get("worksheetNames", [])
        if not isinstance(worksheets, list) or len(worksheets) > 20 or ("worksheetNames" in row and not worksheets):
            raise PreparationError("Choose between 1 and 20 worksheets.")
        for worksheet in worksheets:
            bounded_text(worksheet, 255, "Worksheet name")
        if len(set(worksheets)) != len(worksheets):
            raise PreparationError("Choose distinct worksheets.")
        if worksheets and (not name.lower().endswith(".xlsx") or delimiter is not None or "managedSelection" in row):
            raise PreparationError("Choose workbook sheets only for original XLSX uploads.")
        for index, section in enumerate(sections):
            if ((section.worksheet_name is not None and section.worksheet_name not in worksheets)
                    or (len(worksheets) > 1 and section.worksheet_name is None)):
                raise PreparationError("Bind each source section to a selected worksheet.")
            for previous in sections[:index]:
                rows_overlap = max(section.header_record, previous.header_record) <= min(section.last_record, previous.last_record)
                columns_overlap = max(section.first_column, previous.first_column) <= min(section.last_column, previous.last_column)
                same_worksheet = len(worksheets) <= 1 or section.worksheet_name == previous.worksheet_name
                if same_worksheet and rows_overlap and columns_overlap:
                    raise PreparationError("Source sections cannot reuse the same source cells.")
        selection = parse_managed_selection(row["managedSelection"]) if "managedSelection" in row else None
        if selection and (recipe or layout or sections):
            raise PreparationError("A document selection cannot be combined with reusable preparation rules.")
        result[name] = FilePreparation(name, digest, delimiter, decimal, grouping, order, sections, layout, selection,
                                       tuple(worksheets))
    return result


def parse_decimal(raw: str, options: FilePreparation | None = None) -> str | None:
    """Return an exact fixed-point value only under the approved locale, never round."""
    value = raw.strip()
    if not value:
        return None
    decimal = options.decimal_separator if options and options.decimal_separator else "."
    grouping = options.grouping_separator if options else "none"
    sign = "-" if value.startswith("-") else ""
    unsigned = value[1:] if value.startswith(("-", "+")) else value
    parts = unsigned.split(decimal)
    if len(parts) > 2:
        return None
    whole = parts[0]
    fraction = parts[1] if len(parts) == 2 else ""
    if len(parts) == 2 and not re.fullmatch(r"[0-9]{1,6}", fraction):
        return None
    if grouping != "none" and grouping in whole:
        if not re.fullmatch(r"[0-9]{1,3}(?:" + re.escape(grouping) + r"[0-9]{3})+", whole):
            return None
        whole = whole.replace(grouping, "")
    if not re.fullmatch(r"[0-9]+", whole):
        return None
    whole = whole.lstrip("0") or "0"
    if len(whole) > 12:
        return None
    fraction = fraction.rstrip("0")
    if whole == "0" and not fraction:
        sign = ""
    return sign + whole + ("." + fraction if fraction else "")


def parse_date(raw: str, order: str = "iso") -> dict[str, str]:
    value = raw.strip()
    if not value:
        return {"precision": "undated", "raw": raw}
    try:
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            parsed = date.fromisoformat(value)
        elif order in {"dmy", "mdy"}:
            match = re.fullmatch(r"([0-9]{1,2})([/.-])([0-9]{1,2})\2([0-9]{4})", value)
            if not match:
                raise ValueError("date format")
            first, second, year = int(match[1]), int(match[3]), int(match[4])
            parsed = date(year, second if order == "dmy" else first, first if order == "dmy" else second)
        else:
            raise ValueError("date order requires review")
        return {"precision": "day", "from": parsed.isoformat(),
                "toExclusive": (parsed + timedelta(days=1)).isoformat(), "raw": raw}
    except (ValueError, OverflowError):
        return {"precision": "invalid", "raw": raw}


def text_rule_result(value: str | None, field: str, section: Section) -> tuple[str | None, bool]:
    if value is None:
        return None, False
    candidate = value
    for rule in section.transforms:
        if rule["field"] == field:
            candidate = {"trim": str.strip, "uppercase": str.upper, "lowercase": str.lower}[rule["operation"]](candidate)
    alias_applied = False
    for rule in section.aliases:
        if rule["field"] == field and rule["from"] == candidate:
            alias_applied = candidate != rule["to"]
            candidate = rule["to"]
            break
    if len(candidate.encode("utf-8")) > 2000:
        raise PreparationError("A transformed value exceeds the source review field limit.")
    return candidate, alias_applied


def apply_text_rules(value: str | None, field: str, section: Section) -> str | None:
    return text_rule_result(value, field, section)[0]


def reconcile_identities(records: list[dict]) -> list[dict]:
    """Classify reviewed stable keys across exports. This never authorizes a merge."""
    grouped: dict[tuple[str, str], list[dict]] = defaultdict(list)
    result = []
    for record in records:
        values = record["identityValues"]
        if any(value is None or not str(value).strip() for value in values):
            result.append({"status": "missing_identity", "identitySha256": None,
                           "sources": [record["source"]]})
            continue
        identity = fingerprint({"namespace": record["namespace"], "fields": record["identityFields"], "values": values})
        grouped[(record["targetEntity"], identity)].append(record)
    for (_, identity), matches in sorted(grouped.items()):
        if len(matches) < 2:
            continue
        same = len({fingerprint(record["facts"]) for record in matches}) == 1
        result.append({"status": "same_record" if same else "conflicting_version",
                       "identitySha256": identity,
                       "sources": [record["source"] for record in matches]})
    return sorted(result, key=lambda item: (item["status"], item["identitySha256"] or "", fingerprint(item["sources"])))
