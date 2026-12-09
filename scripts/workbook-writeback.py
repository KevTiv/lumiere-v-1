"""Prepare a replacement from verified bytes and explicit text-cell updates."""

import base64
import csv
import hashlib
import io
import json
import posixpath
import re
import zipfile
from xml.parsers import expat
from xml.sax.saxutils import escape, quoteattr


MAX_UPDATES = 1_000
DELIMITERS = {"comma": ",", "semicolon": ";", "tab": "\t", "pipe": "|"}
ID = re.compile(r"[1-9][0-9]{0,19}\Z")
TAG_END = re.compile(rb"""(?:"[^"]*"|'[^']*'|[^"'>])*?>""")
CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"


class Rejected(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise Rejected(reason)


def bounded_text(value, size):
    return isinstance(value, str) and 0 < len(value) <= size and not any(
        ord(char) < 32 or ord(char) == 127 for char in value
    )


def safe_output(value):
    return bounded_text(value, 80) and (
        (ID.fullmatch(value) and int(value) <= 18446744073709551615)
        or re.fullmatch(r"[A-Za-z][A-Za-z0-9 _-]{0,79}", value)
    )


def edits(payload):
    updates = payload.get("updates")
    require(isinstance(updates, list) and 0 < len(updates) <= MAX_UPDATES, "writeback_update_limit")
    result = {}
    for edit in updates:
        require(isinstance(edit, dict) and {"key", "value"} <= set(edit)
                and set(edit) <= {"key", "value", "expectedPrevious"}, "writeback_update")
        key, value = edit["key"], edit["value"]
        previous = edit.get("expectedPrevious")
        require(bounded_text(key, 400), "writeback_update")
        require(safe_output(value) and (previous in (None, "") or safe_output(previous)),
                "writeback_unsafe_output")
        require(key not in result, "writeback_duplicate_key")
        result[key] = value, previous
    return result


def verify_previous(current, value, expected):
    if expected is None:
        require(current in ("", value), "writeback_occupied_cell")
    else:
        require(current == expected, "writeback_previous_changed")


def headers(cells, match_header, value_header):
    match = [index for index, value in cells.items() if value == match_header]
    target = [index for index, value in cells.items() if value == value_header]
    require(len(match) == len(target) == 1 and match[0] != target[0], "writeback_headers")
    return match[0], target[0]


def col_name(index):
    name = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        name = chr(65 + remainder) + name
    return name


def tag_end(raw, offset):
    match = TAG_END.match(raw, offset)
    require(match is not None, "writeback_sheet_layout")
    return match.end()


def apply_patches(raw, patches):
    chunks = []
    cursor = 0
    for begin, end, replacement in sorted(patches):
        require(cursor <= begin <= end <= len(raw), "writeback_overlapping_cells")
        chunks.extend((raw[cursor:begin], replacement))
        cursor = end
    chunks.append(raw[cursor:])
    return raw[0:0].join(chunks)


def spans(raw, ns, targets):
    """Find lexical ranges without serializing an entire sheet."""
    parser = expat.ParserCreate(namespace_separator="|")
    stack = []
    cells = {}
    row_ends = {}
    cell_start = {}
    tag = lambda value: f"{ns}|{value}"
    row_path = [tag("worksheet"), tag("sheetData"), tag("row")]
    row_number = None

    def start(name, attrs):
        nonlocal row_number
        stack.append(name)
        if stack == row_path:
            row_number = int(attrs.get("r", "0")) - 1
        elif stack == row_path + [tag("c")] and row_number in targets:
            coordinate = attrs.get("r", "")
            offset = parser.CurrentByteIndex
            start_end = tag_end(raw, offset)
            cell_start[coordinate] = (offset, start_end if raw[start_end - 2:start_end] == b"/>" else None)

    def end(name):
        nonlocal row_number
        if stack == row_path + [tag("c")] and row_number in targets:
            require(len(cell_start) == 1, "writeback_sheet_layout")
            coordinate, (begin, close) = cell_start.popitem()
            offset = parser.CurrentByteIndex
            cells[coordinate] = (begin, close if close is not None else tag_end(raw, offset))
        elif stack == row_path:
            if row_number in targets:
                row_ends[row_number] = parser.CurrentByteIndex
            row_number = None
        stack.pop()

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.Parse(raw, True)
    return cells, row_ends


def section_range(reference, coordinate):
    start, _, stop = reference.partition(":")
    top, left = coordinate(start)
    bottom, right = coordinate(stop or start)
    require(top <= bottom and left <= right, "writeback_sheet_layout")
    return top, left, bottom, right


def inside(row, column, ranges):
    return any(top <= row <= bottom and left <= column <= right for top, left, bottom, right in ranges)


def derived_ranges(archive, target, worker):
    """Reserve native Excel calculated columns, totals, and pivot output ranges."""
    namespace = worker["SHEET_NS"]
    tag = lambda name: f"{{{namespace}}}{name}"
    coordinate = worker["coordinate"]
    folder, filename = posixpath.split(target)
    relationships = posixpath.join(folder, "_rels", f"{filename}.rels")
    if relationships not in archive.namelist():
        return []
    ranges = []
    for item in worker["parse_xml"](archive.read(relationships)):
        kind = item.get("Type", "").rsplit("/", 1)[-1]
        if kind not in ("table", "pivotTable"):
            continue
        location = item.get("Target", "")
        part = location[1:] if location.startswith("/") else posixpath.normpath(posixpath.join(folder, location))
        part_folder = "tables" if kind == "table" else "pivotTables"
        require(re.fullmatch(rf"xl/{part_folder}/[^/]+\.xml", part) and part in archive.namelist(),
                "writeback_sheet_layout")
        root = worker["parse_xml"](archive.read(part))
        if kind == "pivotTable":
            spot = root.find(tag("location"))
            require(root.tag == tag("pivotTableDefinition") and spot is not None, "writeback_sheet_layout")
            ranges.append(section_range(spot.get("ref", ""), coordinate))
            continue
        require(root.tag == tag("table"), "writeback_sheet_layout")
        top, left, bottom, right = section_range(root.get("ref", ""), coordinate)
        columns = root.findall(f"{tag('tableColumns')}/{tag('tableColumn')}")
        require(len(columns) == right - left + 1, "writeback_sheet_layout")
        totals = int(root.get("totalsRowCount", "0"))
        require(0 <= totals <= bottom - top, "writeback_sheet_layout")
        if totals:
            ranges.append((bottom - totals + 1, left, bottom, right))
        for offset, column in enumerate(columns, left):
            if column.find(tag("calculatedColumnFormula")) is not None:
                ranges.append((top, offset, bottom, offset))
    require(len(ranges) <= 4_000, "writeback_sheet_layout")
    return ranges


def sheet_replacement(root, raw, match_header, value_header, updates, strings, styles, dates1904, blocked, worker):
    ns = worker["SHEET_NS"]
    tag = lambda name: f"{{{ns}}}{name}"
    coordinate = worker["coordinate"]
    data = root.findall(tag("sheetData"))
    require(len(data) == 1 and root.find(tag("sheetProtection")) is None, "writeback_protected_sheet")
    row_cells = {}
    for node in root.iter(tag("mergeCell")):
        blocked.append(section_range(node.get("ref", ""), coordinate))
    require(len(blocked) <= 4_000 + worker["MAX_VIEWER_MERGES"], "writeback_sheet_layout")
    count = 0
    for row_node in data[0]:
        require(row_node.tag == tag("row"), "writeback_sheet_layout")
        row = int(row_node.get("r", "0")) - 1
        require(row >= 0 and row not in row_cells, "writeback_sheet_layout")
        row_cells[row] = cells = {}
        previous = -1
        for node in row_node.findall(tag("c")):
            count += 1
            require(count <= worker["MAX_CELLS"], "writeback_sheet_layout")
            cell_row, column = coordinate(node.get("r", ""))
            require(cell_row == row and column > previous, "writeback_sheet_layout")
            cells[column] = node
            previous = column
            formula = node.find(tag("f"))
            if formula is not None and formula.get("ref"):
                blocked.append(section_range(formula.attrib["ref"], coordinate))
                require(len(blocked) <= 4_000, "writeback_sheet_layout")

    def text(node):
        if node is None or node.find(tag("f")) is not None:
            return ""
        return worker["import_cell_value"](node, strings, styles, dates1904)

    # Header identity is explicit and the same first row used by guided import.
    key_col, value_col = headers(
        {column: text(node) for column, node in row_cells.get(0, {}).items()},
        match_header, value_header,
    )
    require(not inside(0, key_col, blocked) and not inside(0, value_col, blocked), "writeback_merged_or_formula_cell")
    target_rows = {}
    for row, cells in row_cells.items():
        if row == 0:
            continue
        key = text(cells.get(key_col))
        if key in updates:
            require(key not in target_rows, "writeback_duplicate_key")
            target_rows[key] = row
    require(len(target_rows) == len(updates), "writeback_missing_key")
    cells, row_ends = spans(raw, ns, set(target_rows.values()))
    patches = []
    changes = []
    for key, (value, expected) in updates.items():
        row = target_rows[key]
        require(not inside(row, value_col, blocked) and not inside(row, key_col, blocked), "writeback_merged_or_formula_cell")
        address = f"{col_name(value_col)}{row + 1}"
        node = row_cells[row].get(value_col)
        if node is not None:
            require(node.find(tag("f")) is None and set(node.attrib) <= {"s", "r", "t"}
                    and all(child.tag in {tag("v"), tag("is")} for child in node),
                    "writeback_merged_or_formula_cell")
        old = text(node)
        if old and node is not None:
            require(node.get("t") in ("inlineStr", "s", "str"),
                    "writeback_occupied_cell" if expected is None else "writeback_previous_changed")
        verify_previous(old, value, expected)
        if old != value:
            style = f" s={quoteattr(node.attrib['s'])}" if node is not None and "s" in node.attrib else ""
            xml = f'<c xmlns="{ns}" r="{address}"{style} t="inlineStr"><is><t xml:space="preserve">{escape(value)}</t></is></c>'.encode()
            if node is None:
                following = next((cell for col, cell in row_cells[row].items() if col > value_col), None)
                begin = row_ends[row] if following is None else cells[following.attrib["r"]][0]
                end = begin
            else:
                begin, end = cells[address]
            patches.append((begin, end, xml))
        changes.append({"coordinate": address, "key": key, "previous": old, "value": value})
    return apply_patches(raw, patches), changes


def recalculate_workbook(raw, worker):
    namespace = worker["SHEET_NS"]
    parser = expat.ParserCreate(namespace_separator="|")
    path = []
    calc = None
    subsequent = None
    workbook_end = None
    trailing = {
        "oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes",
        "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst",
    }

    def start(name, attrs):
        nonlocal calc, subsequent
        path.append(name)
        if len(path) != 2 or not name.startswith(namespace + "|"):
            return
        local = name.rsplit("|", 1)[-1]
        if local == "calcPr":
            require(calc is None, "writeback_sheet_layout")
            calc = parser.CurrentByteIndex
        elif local in trailing and subsequent is None:
            subsequent = parser.CurrentByteIndex

    def end(name):
        nonlocal workbook_end
        if len(path) == 1:
            workbook_end = parser.CurrentByteIndex
        path.pop()

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.Parse(raw, True)
    if calc is None:
        offset = subsequent if subsequent is not None else workbook_end
        require(offset is not None, "writeback_sheet_layout")
        new = f'<calcPr xmlns="{namespace}" fullCalcOnLoad="1" forceFullCalc="1"/>'.encode()
        return apply_patches(raw, [(offset, offset, new)])
    end = tag_end(raw, calc)
    opening = raw[calc:end]
    for name in (b"fullCalcOnLoad", b"forceFullCalc"):
        pattern = rb'''(?<=\s)''' + name + rb'''\s*=\s*(?:"[^"]*"|'[^']*')'''
        field = name + b'="1"'
        if re.search(pattern, opening):
            opening = re.sub(pattern, field, opening)
        else:
            marker = -2 if opening.endswith(b"/>") else -1
            opening = opening[:marker] + b" " + field + opening[marker:]
    return apply_patches(raw, [(calc, end, opening)])


def chart_cache_updates(raw, sheet_name, changed, coordinate):
    """Drop optional cached data for direct chart references that intersect an edit."""
    parser = expat.ParserCreate(namespace_separator="|")
    path = []
    reference = None
    patches = []
    refs = {f"{CHART_NS}|{name}" for name in ("numRef", "strRef", "multiLvlStrRef")}
    caches = {f"{CHART_NS}|{name}" for name in ("numCache", "strCache", "multiLvlStrCache")}
    formula_node = f"{CHART_NS}|f"
    addresses = set(changed)

    def start(name, attrs):
        nonlocal reference
        path.append(name)
        if name in refs:
            require(reference is None, "writeback_chart_layout")
            reference = {"depth": len(path), "formula": [], "caches": [], "cacheStart": None}
        elif reference is not None and len(path) == reference["depth"] + 1 and name in caches:
            reference["cacheStart"] = parser.CurrentByteIndex

    def text(data):
        if reference is not None and len(path) == reference["depth"] + 1 and path[-1] == formula_node:
            reference["formula"].append(data)

    def end(name):
        nonlocal reference
        if reference is not None:
            if len(path) == reference["depth"] + 1 and name in caches:
                start = reference["cacheStart"]
                opening_end = tag_end(raw, start)
                end = opening_end if raw[opening_end - 2:opening_end] == b"/>" else tag_end(raw, parser.CurrentByteIndex)
                reference["caches"].append((start, end, b""))
            elif len(path) == reference["depth"]:
                reference_formula = "".join(reference["formula"]).strip()
                name, separator, area = reference_formula.rpartition("!")
                if name.startswith("'") and name.endswith("'"):
                    name = name[1:-1].replace("''", "'")
                if separator and name.casefold() == sheet_name.casefold() and re.fullmatch(
                    r"\$?[A-Za-z]{1,3}\$?[1-9][0-9]*(?::\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)?", area
                ):
                    bounds = section_range(area.replace("$", "").upper(), coordinate)
                    if any(inside(row, column, [bounds]) for row, column in addresses):
                        patches.extend(reference["caches"])
                reference = None
        path.pop()

    parser.StartElementHandler = start
    parser.CharacterDataHandler = text
    parser.EndElementHandler = end
    parser.Parse(raw, True)
    return apply_patches(raw, patches)


def patch_xlsx(data, sheet_name, match_header, value_header, updates, worker):
    require(bounded_text(sheet_name, 255), "writeback_worksheet")
    parsed, seen = worker["unpack"](data, viewer=True, preserve_annotations=True)
    require(not any("signature" in name for name in seen), "writeback_signed_workbook")
    ns = worker["SHEET_NS"]
    tag = lambda name: f"{{{ns}}}{name}"
    content_types = parsed.get("[Content_Types].xml")
    workbook_types = [] if content_types is None else [
        item.get("ContentType") for item in content_types if item.get("PartName") == "/xl/workbook.xml"
    ]
    require(workbook_types == ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"],
            "writeback_file_type")
    workbook = parsed.get("xl/workbook.xml")
    relationships = parsed.get("xl/_rels/workbook.xml.rels")
    require(workbook is not None and workbook.tag == tag("workbook") and relationships is not None
            and workbook.find(tag("workbookProtection")) is None, "writeback_protected_workbook")
    sheets = [sheet for sheet in workbook.findall(f"{tag('sheets')}/{tag('sheet')}") if sheet.get("name") == sheet_name]
    require(len(sheets) == 1 and sheets[0].get("state", "visible") == "visible", "writeback_worksheet")
    rid = worker["RID_NS"]
    relation_id = sheets[0].get(f"{{{rid}}}id")
    relations = [item for item in relationships if item.get("Id") == relation_id]
    require(relation_id and len(relations) == 1 and relations[0].get("Type") == f"{rid}/worksheet", "writeback_worksheet")
    target = relations[0].get("Target", "")
    target = target[1:] if target.startswith("/") else "xl/" + target
    root = parsed.get(target)
    require(root is not None and root.tag == tag("worksheet") and re.fullmatch(r"xl/worksheets/[^/]+\.xml", target), "writeback_worksheet")
    strings = parsed.get("xl/sharedStrings.xml")
    if strings is not None:
        require(strings.tag == tag("sst") and len(strings) <= worker["MAX_CELLS"], "writeback_sheet_layout")
    texts = [] if strings is None else [worker["bounded_text"](node) for node in strings]
    styles = worker["import_number_styles"](parsed.get("xl/styles.xml"))
    props = workbook.find(tag("workbookPr"))
    dates1904 = props is not None and props.get("date1904") in ("1", "true")
    with zipfile.ZipFile(io.BytesIO(data)) as original:
        raw = original.read(target)
        replacement, changes = sheet_replacement(
            root, raw, match_header, value_header, updates, texts, styles, dates1904,
            derived_ranges(original, target, worker), worker,
        )
        if replacement == raw:
            return data, changes
        updated_parts = {target: replacement}
        charts = [item for item in original.namelist() if re.fullmatch(r"xl/charts/chart[^/]*\.xml", item)]
        changed = [worker["coordinate"](edit["coordinate"]) for edit in changes if edit["previous"] != edit["value"]]
        if charts or any(
            name.startswith("xl/worksheets/") and part.find(f".//{tag('f')}") is not None
            for name, part in parsed.items()
        ):
            updated_parts["xl/workbook.xml"] = recalculate_workbook(original.read("xl/workbook.xml"), worker)
        for chart in charts:
            updated_parts[chart] = chart_cache_updates(original.read(chart), sheet_name, changed, worker["coordinate"])
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w") as archive:
            archive.comment = original.comment
            for entry in original.infolist():
                content = updated_parts.get(entry.filename)
                archive.writestr(entry, original.read(entry) if content is None else content)
    value = output.getvalue()
    require(len(value) <= worker["MAX_INPUT"], "writeback_output_limit")
    return value, changes


def csv_spans(text, delimiter):
    """Yield byte-equivalent character spans, including multiline quoted records."""
    start = cursor = 0
    row = []
    quoted = closed = False
    while cursor < len(text):
        char = text[cursor]
        if quoted:
            if char == '"':
                if cursor + 1 < len(text) and text[cursor + 1] == '"':
                    cursor += 2
                    continue
                quoted, closed = False, True
        elif char in (delimiter, "\r", "\n"):
            row.append((start, cursor))
            if char != delimiter:
                yield row
                row = []
                if char == "\r" and cursor + 1 < len(text) and text[cursor + 1] == "\n":
                    cursor += 1
            start, closed = cursor + 1, False
        elif char == '"' and start == cursor:
            quoted = True
        else:
            require(not closed and char != '"', "writeback_csv_format")
        cursor += 1
    require(not quoted, "writeback_csv_format")
    if row or start < len(text):
        yield row + [(start, cursor)]


def patch_csv(data, delimiter, match_header, value_header, updates, worker):
    require(len(data) <= worker["MAX_CSV"] and (delimiter is None or delimiter in DELIMITERS), "writeback_csv_format")
    bom = data.startswith(b"\xef\xbb\xbf")
    text = data.decode("utf-8-sig")
    if delimiter is None:
        candidates = []
        for separator in DELIMITERS.values():
            try:
                first = next(csv.reader(io.StringIO(text, newline=""), delimiter=separator, strict=True))
                headers(dict(enumerate(first)), match_header, value_header)
            except (csv.Error, StopIteration, Rejected):
                continue
            candidates.append(separator)
        require(len(candidates) == 1, "writeback_headers")
        delimiter = candidates[0]
    else:
        delimiter = DELIMITERS[delimiter]
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    matrix = list(reader)
    positions = list(csv_spans(text, delimiter))
    require(0 < len(matrix) == len(positions) <= worker["MAX_ROWS"], "writeback_csv_format")
    key_col, value_col = headers(dict(enumerate(matrix[0])), match_header, value_header)
    found = {}
    for index, row in enumerate(matrix[1:], 1):
        if len(row) <= key_col or row[key_col] not in updates:
            continue
        key = row[key_col]
        require(key not in found, "writeback_duplicate_key")
        require(len(row) == len(positions[index]) and len(row) > value_col, "writeback_csv_format")
        found[key] = index
    require(len(found) == len(updates), "writeback_missing_key")
    patches = []
    changes = []
    for key, (value, expected) in updates.items():
        index = found[key]
        previous = matrix[index][value_col]
        verify_previous(previous, value, expected)
        if previous != value:
            begin, end = positions[index][value_col]
            field = f'"{value}"' if text[begin:end] == '""' else value
            patches.append((begin, end, field))
        changes.append({"coordinate": f"{col_name(value_col)}{index + 1}", "key": key, "previous": previous, "value": value})
    text = apply_patches(text, patches)
    output = text.encode("utf-8-sig" if bom else "utf-8")
    require(len(output) <= worker["MAX_CSV"], "writeback_output_limit")
    return output, changes


def update_workbook(raw, worker):
    payload = json.loads(raw)
    require(isinstance(payload, dict), "writeback_request")
    source = payload.get("source")
    require(isinstance(source, dict), "writeback_request")
    name = source.get("name")
    require(bounded_text(name, 255) and "/" not in name and "\\" not in name, "writeback_file_name")
    data = base64.b64decode(source.get("contentBase64", ""), validate=True)
    require(0 < len(data) <= worker["MAX_INPUT"], "writeback_input_limit")
    digest = hashlib.sha256(data).hexdigest()
    require(source.get("sha256") == digest, "writeback_stale_source")
    match_header, value_header = payload.get("matchHeader"), payload.get("valueHeader")
    require(bounded_text(match_header, 255) and bounded_text(value_header, 255), "writeback_headers")
    updates = edits(payload)
    if name.lower().endswith(".xlsx"):
        result, changes = patch_xlsx(data, payload.get("sheetName"), match_header, value_header, updates, worker)
    elif name.lower().endswith(".csv"):
        result, changes = patch_csv(data, payload.get("delimiter"), match_header, value_header, updates, worker)
    else:
        raise Rejected("writeback_file_type")
    return {
        "sourceSha256": digest,
        "updatedSha256": hashlib.sha256(result).hexdigest(),
        "contentBase64": base64.b64encode(result).decode("ascii"),
        "changes": changes,
    }
