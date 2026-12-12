#!/usr/bin/python3
"""Bounded Office-to-data worker. Never run without the mandatory Linux sandbox.

Only stdin carries file bytes; stdout carries one JSON result. Import everything
before installing seccomp: afterwards even opening a library or /etc file fails.
The process has no ERP credentials, file handles, network, exec or fork authority.
"""

import csv
import ctypes
import datetime
import decimal
import encodings.cp437  # ZIP's legacy filename codec must be loaded pre-sandbox.
import encodings.utf_8_sig
import errno
import hashlib
import io
import json
import math
import os
import re
import resource
import socket
import stat
import sys
import zipfile
import xml.etree.ElementTree as ET
import zlib  # Load the extension before filesystem access is removed.

POLICY_VERSION = "xlsx-static-seccomp-v2"
SALES_POLICY_VERSION = "sales-workbook-cached-v1"
XLSM_MAIN_TYPE = "application/vnd.ms-excel.sheet.macroenabled.main+xml"
VBA_TYPE = "application/vnd.ms-office.vbaproject"
VBA_REL = "http://schemas.microsoft.com/office/2006/relationships/vbaProject"
VIEWER_POLICY_VERSION = "xlsx-viewer-seccomp-v1"
MAX_VIEWER_SHEETS = 100
MAX_VIEWER_MERGES = 2_000
MAX_VIEWER_ROWS = 1_048_576
MAX_VIEWER_COLUMNS = 16_384
MAX_VIEWER_OUTPUT = 10_000_000
PREVIEW_POLICY_VERSION = "office-static-seccomp-v1"
PREVIEW_SHEETS = 24
IMPORT_SHEETS = 20
PREVIEW_ROWS = 100
PREVIEW_COLUMNS = 20
PREVIEW_BLOCKS = 200
PREVIEW_CELL_BYTES = 500
PREVIEW_SHEET_TEXT_BYTES = 8_000
PREVIEW_DOCUMENT_TEXT_BYTES = 100_000
MAX_INPUT = 5_000_000
MAX_ENTRY = 10_000_000
MAX_EXPANDED = 25_000_000
MAX_ENTRIES = 200
MAX_CELLS = 50_000
MAX_ROWS = 25_000
MAX_COLUMNS = 200
MAX_MATRIX = 1_000_000
MAX_CELL = 4_000
MAX_CSV = 2_000_000
MAX_XML_ELEMENTS = 250_000
MAX_XML_DEPTH = 64
SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
RID_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


class Rejected(ValueError):
    """Unsupported or malformed input, with a bounded, source-free reason."""


def install_sandbox() -> None:
    """Install irreversible syscall restrictions and resource limits or fail."""
    if sys.platform != "linux":
        raise RuntimeError("Linux isolation is required")
    # Do not assume the parent has only low descriptors. A leaked high file
    # descriptor would otherwise remain readable through a file-backed mapping.
    for name in os.listdir("/proc/self/fd"):
        descriptor = int(name)
        if descriptor > 2:
            try:
                os.close(descriptor)
            except OSError as error:
                if error.errno != errno.EBADF:
                    raise
    resource.setrlimit(resource.RLIMIT_AS, (256 * 1024 * 1024,) * 2)
    resource.setrlimit(resource.RLIMIT_CPU, (5, 5))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NPROC, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (16, 16))
    lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
    lib.seccomp_rule_add_array.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint,
        ctypes.c_void_p,
    ]
    lib.seccomp_rule_add_array.restype = ctypes.c_int
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_load.restype = ctypes.c_int
    lib.seccomp_release.argtypes = [ctypes.c_void_p]

    class Compare(ctypes.Structure):
        _fields_ = [
            ("arg", ctypes.c_uint), ("op", ctypes.c_int),
            ("a", ctypes.c_uint64), ("b", ctypes.c_uint64),
        ]

    allow = 0x7FFF0000
    ctx = lib.seccomp_init(0x00050000 | errno.EPERM)
    if not ctx:
        raise RuntimeError("cannot initialize isolation")
    try:
        def permit(name, arg=None, value=0, mask=None):
            number = lib.seccomp_syscall_resolve_name(name.encode("ascii"))
            if number < 0:
                return
            comparison = None
            if arg is not None:
                # SCMP_CMP_EQ=4, SCMP_CMP_MASKED_EQ=7.
                comparison = Compare(arg, 4 if mask is None else 7,
                                     value if mask is None else mask,
                                     0 if mask is None else value)
            count = 0 if comparison is None else 1
            pointer = None if comparison is None else ctypes.byref(comparison)
            if lib.seccomp_rule_add_array(ctx, allow, number, count, pointer) != 0:
                raise RuntimeError("cannot configure isolation")

        for name in (
            "close", "fstat", "newfstatat", "lseek", "brk", "munmap",
            "mremap", "madvise", "futex", "futex_time64", "clock_gettime",
            "clock_gettime64", "gettimeofday", "getrusage", "getpid", "gettid",
            "rt_sigaction", "rt_sigprocmask", "rt_sigreturn", "sigaltstack",
            "sched_yield", "exit", "exit_group", "restart_syscall",
        ):
            permit(name)
        permit("read", 0, 0)
        permit("write", 0, 1)
        permit("write", 0, 2)
        # No executable mappings. No open/openat, socket/connect, exec, fork,
        # clone, ptrace, ioctl, io_uring, or seccomp/prctl modification allowed.
        for name in ("mmap", "mmap2"):
            number = lib.seccomp_syscall_resolve_name(name.encode("ascii"))
            if number >= 0:
                comparisons = (Compare * 2)(Compare(2, 7, 4, 0), Compare(3, 7, 0x20, 0x20))
                if lib.seccomp_rule_add_array(ctx, allow, number, 2, comparisons) != 0:
                    raise RuntimeError("cannot configure memory isolation")
        if lib.seccomp_load(ctx) != 0:
            raise RuntimeError("cannot activate isolation")
    finally:
        lib.seccomp_release(ctx)


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_xml(data: bytes) -> ET.Element:
    try:
        text = data.decode("utf-8-sig", errors="strict")
    except UnicodeError as error:
        raise Rejected("xml_encoding") from error
    if "\x00" in text or re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", text, re.I):
        raise Rejected("xml_entities")
    # Bound allocation as the tree is constructed, not after full parsing.
    parser = ET.XMLPullParser(events=("start", "end"))
    depth = count = 0
    root = None
    try:
        for offset in range(0, len(text), 8192):
            parser.feed(text[offset:offset + 8192])
            for event, node in parser.read_events():
                if event == "start":
                    if root is None:
                        root = node
                    count += 1
                    depth += 1
                    if count > MAX_XML_ELEMENTS or depth > MAX_XML_DEPTH:
                        raise Rejected("xml_budget")
                else:
                    depth -= 1
        parser.close()
    except ET.ParseError as error:
        raise Rejected("xml_malformed") from error
    if root is None or depth:
        raise Rejected("xml_malformed")
    return root


CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"
# Literal local worksheet references used by charts, filters and print areas.
# Workbook names, expressions, external file references and URLs do not match.
LOCAL_AREA = re.compile(
    r"(?:[\w.]+|'(?:[^'\[\]\\/:*?!]|'')+')!"
    r"\$?[A-Z]{1,3}\$?[1-9][0-9]{0,6}(?::\$?[A-Z]{1,3}\$?[1-9][0-9]{0,6})?"
)


def sales_formula_nodes(root, name):
    if re.fullmatch(r"xl/worksheets/[^/]+\.xml", name):
        return set(root.findall("s:sheetData/s:row/s:c/s:f", NS))
    if re.fullmatch(r"xl/charts/[^/]+\.xml", name):
        return {node for parent in root.iter()
                if parent.tag in (f"{{{CHART_NS}}}numRef", f"{{{CHART_NS}}}strRef", f"{{{CHART_NS}}}multiLvlStrRef")
                for node in parent if node.tag == f"{{{CHART_NS}}}f" and not len(node)
                and LOCAL_AREA.fullmatch(node.text or "")}
    if name == "xl/workbook.xml":
        return {node for node in root.findall("s:definedNames/s:definedName", NS)
                if not len(node) and LOCAL_AREA.fullmatch(node.text or "")}
    return set()


def unpack(data: bytes, *, viewer=False, word=False, sales_format=None, preserve_annotations=False) -> tuple[dict[str, ET.Element], set[str]]:
    if viewer and data.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        raise Rejected("workbook_password_protected_or_legacy_binary")
    if not data or len(data) > MAX_INPUT or not data.startswith(b"PK\x03\x04"):
        raise Rejected("workbook_size_or_signature")
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        infos = archive.infolist()
        if not infos or len(infos) > MAX_ENTRIES:
            raise Rejected("zip_entry_budget")
        declared = actual = 0
        seen = set()
        documents = {}
        for info in infos:
            name = info.filename
            if info.orig_filename != name:
                raise Rejected("zip_entry_path")
            lower = name.lower()
            if (not name or "\\" in name or name.startswith("/") or
                    any(part in ("", ".", "..") for part in name.rstrip("/").split("/")) or
                    ":" in name or any(ord(char) < 32 for char in name) or lower in seen):
                raise Rejected("zip_entry_path")
            seen.add(lower)
            if info.flag_bits & 1 or stat.S_ISLNK(info.external_attr >> 16):
                raise Rejected("zip_encrypted_or_link")
            if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise Rejected("zip_compression")
            declared += info.file_size
            if (info.file_size > MAX_ENTRY or declared > MAX_EXPANDED or
                    info.file_size > max(info.compress_size, 1) * 100):
                raise Rejected("zip_expansion_budget")
            # VBA stays opaque even for static review. All ZIP bounds above still
            # apply. The presence of this exact part prevents admission.
            if sales_format == "xlsm" and name == "xl/vbaProject.bin":
                continue
            if (not preserve_annotations and "comment" in lower) or any(part in lower for part in (
                "vbaproject", "macrosheet", "dialogsheet", "externallink",
                "embedding", "activex", "customui",
                "connection", "querytable", "afchunk",
            )) or lower.endswith((".bin", ".exe", ".dll", ".vbs", ".js")):
                raise Rejected("workbook_active_or_hidden_content")
            if info.is_dir():
                continue
            # This alpha profile accepts XML package parts and static raster
            # thumbnails only. Unknown binary parts never become implicitly safe.
            annotation_drawing = preserve_annotations and re.fullmatch(r"xl/drawings/vmldrawing[0-9]+\.vml", lower)
            if not lower.endswith((".xml", ".rels", ".png", ".jpeg", ".jpg")) and not annotation_drawing:
                raise Rejected("workbook_unsupported_part")
            chunks = []
            entry_size = 0
            with archive.open(info) as entry:
                while True:
                    chunk = entry.read(64 * 1024)
                    if not chunk:
                        break
                    entry_size += len(chunk)
                    actual += len(chunk)
                    if entry_size > MAX_ENTRY or actual > MAX_EXPANDED:
                        raise Rejected("zip_expansion_budget")
                    chunks.append(chunk)
            if entry_size != info.file_size:
                raise Rejected("zip_size_mismatch")
            raw = b"".join(chunks)
            if lower.endswith((".xml", ".rels")) or annotation_drawing:
                root = parse_xml(raw)
                formula_nodes = sales_formula_nodes(root, name) if sales_format else set()
                for node in root.iter():
                    kind = local_name(node.tag)
                    if annotation_drawing and (kind in ("script", "iframe", "object")
                            or any(re.fullmatch(r"on[a-z]+", local_name(name).lower()) for name in node.attrib)):
                        raise Rejected("workbook_active_or_hidden_content")
                    if not viewer and node not in formula_nodes and kind in ("f", "formula", "formula1", "formula2", "definedName"):
                        raise Rejected("workbook_formula_requires_values_only_copy")
                    if kind in ("connection", "queryTable", "externalBook", "oleObject", "control", "webPr"):
                        raise Rejected("workbook_active_or_hidden_content")
                    if word and kind in ("altChunk", "subDoc", "object", "instrText", "fldSimple", "fldChar"):
                        raise Rejected("word_active_or_unsupported_content")
                if lower == "[content_types].xml":
                    for node in root:
                        content_type = node.attrib.get("ContentType", "").lower()
                        if preserve_annotations and not sales_format and "digital-signature" in content_type:
                            raise Rejected("writeback_signed_workbook")
                        if sales_format == "xlsm" and (
                            (content_type == XLSM_MAIN_TYPE and node.get("PartName") == "/xl/workbook.xml")
                            or (content_type == VBA_TYPE and (node.get("PartName") == "/xl/vbaProject.bin"
                                                              or node.get("Extension") == "bin"))
                        ):
                            continue
                        if any(s in content_type for s in ("macro", "vba", "activex", "oleobject")):
                            raise Rejected("workbook_active_content_type")
                if lower.endswith(".rels"):
                    for node in root.iter():
                        target = node.attrib.get("Target", "").strip()
                        kind = node.attrib.get("Type", "").lower()
                        if preserve_annotations and not sales_format and "digital-signature" in kind:
                            raise Rejected("writeback_signed_workbook")
                        if node.attrib.get("TargetMode", "").strip().lower() == "external" or re.match(r"(?:[a-z][a-z0-9+.-]*:|//)", target, re.I):
                            raise Rejected("workbook_external_relationship")
                        if (sales_format == "xlsm" and name == "xl/_rels/workbook.xml.rels"
                                and node.get("Type") == VBA_REL and target in ("vbaProject.bin", "/xl/vbaProject.bin")
                                and "xl/vbaproject.bin" in {item.filename.lower() for item in infos}):
                            continue
                        if any(s in kind for s in ("oleobject", "activex", "vba", "externallink", "connection", "querytable")):
                            raise Rejected("workbook_active_relationship")
                if lower in ("xl/workbook.xml", "xl/_rels/workbook.xml.rels",
                             "xl/sharedstrings.xml", "xl/styles.xml") or lower.startswith("xl/worksheets/"):
                    documents[name] = root
                if name in ("[Content_Types].xml", "_rels/.rels", "word/document.xml"):
                    documents[name] = root
        archive.close()
        return documents, seen
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, EOFError, zlib.error) as error:
        raise Rejected("zip_malformed") from error


def bounded_text(node: ET.Element) -> str:
    if node.tag not in ("{%s}si" % SHEET_NS, "{%s}is" % SHEET_NS):
        raise Rejected("workbook_string_structure")
    values = []
    for child in node:
        if child.tag == "{%s}t" % SHEET_NS and not len(child):
            values.append(child.text or "")
        elif child.tag == "{%s}r" % SHEET_NS:
            for part in child:
                if part.tag == "{%s}t" % SHEET_NS and not len(part):
                    values.append(part.text or "")
                elif part.tag != "{%s}rPr" % SHEET_NS:
                    raise Rejected("workbook_string_structure")
        else:
            raise Rejected("workbook_string_structure")
    value = "".join(values)
    if len(value.encode("utf-8")) > MAX_CELL:
        raise Rejected("cell_budget")
    return value


def import_number_styles(styles: ET.Element | None):
    if styles is None:
        return set(), {}
    custom = {}
    for node in styles.iter():
        if local_name(node.tag) == "numFmt":
            custom[int(node.attrib.get("numFmtId", "0"))] = node.attrib.get("formatCode", "")
    dates, padded_identifiers = set(), {}
    xfs = styles.find("{%s}cellXfs" % SHEET_NS)
    for index, node in enumerate(xfs if xfs is not None else []):
        number = int(node.attrib.get("numFmtId", "0"))
        code = re.sub(r'"[^\"]*"|\[[^\]]*\]|\\.', "", custom.get(number, "")).lower()
        if 14 <= number <= 22 or 45 <= number <= 47 or re.search("[ymdhis]", code):
            dates.add(index)
        elif re.fullmatch(r"0{2,255}", custom.get(number, "")):
            padded_identifiers[index] = len(code)
    return dates, padded_identifiers


def workbook_parts(documents, seen, preview=False, visible_selection=False, sheet_limit=PREVIEW_SHEETS, sales_format=None):
    required = ("[content_types].xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels")
    if not all(name in seen for name in required):
        raise Rejected("workbook_required_parts")
    workbook = documents.get("xl/workbook.xml")
    relationships = documents.get("xl/_rels/workbook.xml.rels")
    if workbook is None or relationships is None or workbook.tag != "{%s}workbook" % SHEET_NS:
        raise Rejected("workbook_structure")
    sheets = workbook.findall("{%s}sheets/{%s}sheet" % (SHEET_NS, SHEET_NS))
    worksheet_names = {name for name in documents if re.fullmatch(r"xl/worksheets/[^/]+\.xml", name)}
    if not preview and (len(sheets) != 1 or len(worksheet_names) != 1 or
                        sheets[0].attrib.get("state", "visible") != "visible"):
        raise Rejected("workbook_single_visible_sheet_required")
    allowed_states = {"visible", "hidden", "veryHidden"} if visible_selection else {"visible"}
    if preview and (not sheets or len(sheets) != len(worksheet_names) or
                    any(sheet.attrib.get("state", "visible") not in allowed_states for sheet in sheets)):
        raise Rejected("workbook_visible_sheets_required")
    if preview and len(sheets) > sheet_limit:
        raise Rejected("sheet_budget")
    if preview:
        if relationships.tag != "{%s}Relationships" % REL_NS:
            raise Rejected("workbook_sheet_relationship")
        types = documents.get("[Content_Types].xml")
        overrides = [] if types is None else [
            node.attrib.get("ContentType") for node in types
            if node.tag == "{%s}Override" % CONTENT_NS and node.attrib.get("PartName") == "/xl/workbook.xml"
        ]
        if (types is None or types.tag != "{%s}Types" % CONTENT_NS or overrides != [
            ("application/vnd.ms-excel.sheet.macroEnabled.main+xml" if sales_format == "xlsm"
             else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")
        ]):
            raise Rejected("workbook_content_type")
    sheet_parts = []
    names = set()
    for sheet in sheets:
        rel_id = sheet.attrib.get("{%s}id" % RID_NS)
        refs = [node for node in relationships if node.attrib.get("Id") == rel_id]
        if len(refs) != 1 or not refs[0].attrib.get("Type", "").endswith("/worksheet"):
            raise Rejected("workbook_sheet_relationship")
        if preview and (not rel_id or refs[0].tag != "{%s}Relationship" % REL_NS or
                        refs[0].attrib.get("Type") != RID_NS + "/worksheet"):
            raise Rejected("workbook_sheet_relationship")
        target = refs[0].attrib.get("Target", "")
        target = target[1:] if target.startswith("/") else "xl/" + target
        if target not in worksheet_names:
            raise Rejected("workbook_sheet_relationship")
        worksheet_names.remove(target)
        name = sheet.attrib.get("name", "Sheet 1")
        if len(name.encode("utf-8")) > 255 or (preview and not name.strip()):
            raise Rejected("sheet_name_budget")
        if preview and name.casefold() in names:
            raise Rejected("workbook_duplicate_sheet_name")
        names.add(name.casefold())
        if not visible_selection or sheet.attrib.get("state", "visible") == "visible":
            sheet_parts.append((name, documents[target]))
    if not sheet_parts:
        raise Rejected("workbook_visible_sheets_required")
    strings_root = documents.get("xl/sharedStrings.xml")
    if strings_root is not None and strings_root.tag != "{%s}sst" % SHEET_NS:
        raise Rejected("workbook_string_structure")
    if strings_root is not None and len(strings_root) > MAX_CELLS:
        raise Rejected("shared_strings_budget")
    strings = [] if strings_root is None else [bounded_text(node) for node in strings_root]
    styles = import_number_styles(documents.get("xl/styles.xml"))
    properties = workbook.find("{%s}workbookPr" % SHEET_NS)
    dates1904 = properties is not None and properties.attrib.get("date1904") in ("1", "true")
    return sheet_parts, strings, styles, dates1904


def has_external_formula_reference(formula):
    # String literals can contain punctuation and function names as ordinary text.
    expression = re.sub(r'"(?:[^"]|"")*"', '""', formula)
    return bool(
        re.search(r"\b(?:WEBSERVICE|HYPERLINK|RTD|DDE|CALL|REGISTER\.ID|IMAGE|STOCKHISTORY)\s*\(", expression, re.I)
        or re.search(r"\[[^\]]+\][\w. -]*'?!", expression)
        or "|" in expression
    )


def import_cell_value(node, strings, styles, dates1904, formula_cells=None):
    formulas = [child for child in node if local_name(child.tag) == "f"]
    if formulas and formula_cells is None:
        raise Rejected("workbook_formula_requires_values_only_copy")
    value_nodes = node.findall("{%s}v" % SHEET_NS)
    if len(value_nodes) > 1:
        raise Rejected("workbook_cell_structure")
    value_node = value_nodes[0] if value_nodes else None
    value = "" if value_node is None else value_node.text or ""
    cell_type = node.attrib.get("t", "n")
    if formulas:
        if len(formulas) != 1 or len(formulas[0]) or formulas[0].tag != f"{{{SHEET_NS}}}f":
            raise Rejected("workbook_formula_structure")
        if value_node is None or not value.strip():
            raise Rejected("workbook_formula_missing_cache")
        if len(node) != 2 or len(value_node):
            raise Rejected("workbook_formula_structure")
        if cell_type == "e":
            raise Rejected("workbook_formula_error_cache")
        if cell_type not in ("n", "str", "b", "d"):
            raise Rejected("workbook_formula_invalid_cache")
        if cell_type == "n" and (
            not re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value)
            or not math.isfinite(float(value))
        ):
            raise Rejected("workbook_formula_invalid_cache")
        if cell_type == "d":
            try:
                datetime.datetime.fromisoformat(value)
            except ValueError as error:
                raise Rejected("workbook_formula_invalid_cache") from error
        formula = formulas[0]
        if has_external_formula_reference(formula.text or ""):
            raise Rejected("workbook_external_formula_reference")
        if formula.get("t", "normal") == "normal":
            if formula.attrib.keys() - {"t", "ca"} or not (formula.text or "").strip():
                raise Rejected("workbook_formula_type")
        elif formula.get("t") == "shared":
            if (formula.attrib.keys() - {"t", "ca", "si", "ref"}
                    or not re.fullmatch(r"[0-9]{1,10}", formula.get("si", ""))
                    or bool((formula.text or "").strip()) != bool(formula.get("ref"))):
                raise Rejected("workbook_formula_shared_group")
        else:
            raise Rejected("workbook_formula_type")
    if cell_type == "inlineStr":
        inline = node.findall("{%s}is" % SHEET_NS)
        if len(inline) != 1:
            raise Rejected("workbook_string_structure")
        value = bounded_text(inline[0])
    elif cell_type == "s":
        if not value.isdecimal() or int(value) >= len(strings):
            raise Rejected("shared_string_reference")
        value = strings[int(value)]
    elif cell_type == "b":
        if value not in ("0", "1"):
            raise Rejected("boolean_cell")
        value = "TRUE" if value == "1" else "FALSE"
    elif cell_type == "e":
        raise Rejected("workbook_error_cell")
    elif cell_type not in ("n", "str", "d"):
        raise Rejected("unsupported_cell_type")
    elif cell_type == "n" and value:
        dates, padded_identifiers = styles
        style = int(node.attrib.get("s", "0"))
        if style in dates:
            serial = float(value)
            if not math.isfinite(serial) or (not dates1904 and 60 <= serial < 61):
                raise Rejected("date_cell")
            epoch = (datetime.datetime(1904, 1, 1) if dates1904
                     else datetime.datetime(1899, 12, 31 if serial < 60 else 30))
            try:
                date = epoch + datetime.timedelta(days=serial)
            except OverflowError as error:
                raise Rejected("date_cell") from error
            value = (date.date().isoformat() if serial.is_integer()
                     else date.isoformat(timespec="milliseconds").removesuffix(".000") + "Z")
        elif style in padded_identifiers:
            integer = re.fullmatch(r"([+-]?)([0-9]+)(?:\.0+)?", value)
            if integer:
                value = integer[1] + integer[2].zfill(padded_identifiers[style])
    if len(value.encode("utf-8")) > MAX_CELL or "\x00" in value:
        raise Rejected("cell_budget")
    if formulas:
        evidence = {"cell": node.get("r"), "formula": bounded_metadata(formula.text or ""),
                    "savedValue": value}
        if formula.get("t") == "shared":
            evidence["group"] = int(formula.get("si"))
            if formula.get("ref"):
                evidence["range"] = formula.get("ref")
        formula_cells.append(evidence)
    return value


def worksheet_values(sheet, strings, styles, dates1904, preview=False, preserve_blank_rows=False, formula_cells=None):
    if sheet.tag != "{%s}worksheet" % SHEET_NS:
        raise Rejected("workbook_sheet_structure")
    rows = {}
    coordinates = set()
    width = count = 0
    data_nodes = sheet.findall("{%s}sheetData" % SHEET_NS)
    if len(data_nodes) != 1:
        raise Rejected("workbook_sheet_structure")
    canonical_cells = set()
    original_row_numbers = set()
    for row_node in data_nodes[0]:
        if row_node.tag != "{%s}row" % SHEET_NS:
            raise Rejected("workbook_sheet_structure")
        row_reference = row_node.attrib.get("r")
        if preserve_blank_rows and row_reference is not None:
            if (not re.fullmatch(r"[1-9][0-9]{0,5}", row_reference)
                    or int(row_reference) > MAX_ROWS
                    or row_reference in original_row_numbers):
                raise Rejected("row_budget")
            original_row_numbers.add(row_reference)
            rows[int(row_reference)] = {}
        for cell in row_node:
            if preview and row_reference and cell.tag == "{%s}c" % SHEET_NS:
                if not re.fullmatch(r"[A-Z]+" + re.escape(row_reference), cell.attrib.get("r", "")):
                    raise Rejected("cell_coordinate")
            if cell.tag == "{%s}c" % SHEET_NS:
                canonical_cells.add(cell)
    for node in sheet.iter():
        kind = local_name(node.tag)
        if kind in ("row", "col") and node.attrib.get("hidden") in ("1", "true"):
            raise Rejected("workbook_hidden_dimensions")
        if kind != "c":
            continue
        if node not in canonical_cells:
            raise Rejected("workbook_sheet_structure")
        count += 1
        if count > MAX_CELLS:
            raise Rejected("cell_count_budget")
        reference = node.attrib.get("r", "")
        match = re.fullmatch(r"([A-Z]+)([1-9][0-9]*)", reference)
        if not match or reference in coordinates:
            raise Rejected("cell_coordinate")
        coordinates.add(reference)
        column = 0
        for char in match[1]:
            column = column * 26 + ord(char) - 64
            if column > MAX_COLUMNS:
                raise Rejected("column_budget")
        row = int(match[2])
        if row > MAX_ROWS:
            raise Rejected("row_budget")
        try:
            value = import_cell_value(node, strings, styles, dates1904, formula_cells)
        except Rejected as error:
            if formula_cells is not None and str(error) in (
                "workbook_formula_missing_cache", "workbook_formula_error_cache",
                "workbook_formula_invalid_cache", "workbook_external_formula_reference",
                "workbook_formula_type",
            ):
                error.cell = reference
            raise
        rows.setdefault(row, {})[column - 1] = value
        width = max(width, column)
        if len(rows) * width > MAX_MATRIX:
            raise Rejected("matrix_budget")
    return rows, width, count


def resolve_shared_formulas(formulas):
    groups = {}
    for item in formulas:
        group = item.pop("group", None)
        if group is not None:
            groups.setdefault(group, []).append(item)
    for members in groups.values():
        anchors = [item for item in members if item.get("range")]
        if len(anchors) != 1:
            raise Rejected("workbook_formula_shared_group")
        anchor = anchors[0]
        start, _, end = anchor.pop("range").partition(":")
        top, left = coordinate(start)
        bottom, right = coordinate(end or start)
        if (top > bottom or left > right
                or len(members) != (bottom - top + 1) * (right - left + 1)):
            raise Rejected("workbook_formula_shared_group")
        for item in members:
            row, col = coordinate(item["cell"])
            if not (top <= row <= bottom and left <= col <= right):
                raise Rejected("workbook_formula_shared_group")
            if item is not anchor:
                # The expression belongs to the anchor. Excel owns reference
                # translation. Only each cell's individual cache is imported.
                item["sharedFrom"] = anchor["cell"]


def extract(data: bytes, sales_format=None, worksheet_index=None) -> dict:
    documents, seen = unpack(data, sales_format=sales_format, preserve_annotations=bool(sales_format))
    sheets, strings, styles, dates1904 = workbook_parts(
        documents, seen, preview=bool(sales_format), sales_format=sales_format,
    )
    if sales_format and len(sheets) > 1 and worksheet_index is None:
        return {"worksheetNames": [name for name, _ in sheets],
                "sourceSha256": hashlib.sha256(data).hexdigest(),
                "policyVersion": SALES_POLICY_VERSION}
    if worksheet_index is not None and not 0 <= worksheet_index < len(sheets):
        raise Rejected("workbook_import_worksheet_selection")
    sheet_name, sheet = sheets[worksheet_index or 0]
    formulas = [] if sales_format else None
    rows, width, _ = worksheet_values(sheet, strings, styles, dates1904,
                                       preview=bool(sales_format), formula_cells=formulas)
    source_rows = [row for row in sorted(rows) if any(value.strip() for value in rows[row].values())]
    matrix = [[rows[row].get(i, "") for i in range(width)] for row in source_rows]
    if not matrix or not matrix[0]:
        raise Rejected("header_required")
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n", quoting=csv.QUOTE_ALL)
    writer.writerows(matrix)
    csv_text = output.getvalue()
    if len(csv_text.encode("utf-8")) > MAX_CSV:
        raise Rejected("csv_output_budget")
    result = {"csvText": csv_text, "sheetName": sheet_name, "sourceRows": source_rows,
              "sourceSha256": hashlib.sha256(data).hexdigest(), "policyVersion": POLICY_VERSION}
    rich_parts = sales_format and (
        any(name.startswith("xl/charts/") or "comment" in name or name.endswith(".vml") for name in seen)
        or documents["xl/workbook.xml"].find("s:definedNames/s:definedName", NS) is not None
    )
    if sales_format and (formulas or rich_parts or sales_format == "xlsm" or worksheet_index is not None):
        resolve_shared_formulas(formulas)
        if len(json.dumps(formulas, ensure_ascii=True).encode("ascii")) > 2_000_000:
            raise Rejected("workbook_formula_review_budget")
        result["policyVersion"] = SALES_POLICY_VERSION
        result["workbookReview"] = {"formulas": formulas, "containsVba": "xl/vbaproject.bin" in seen}
    return result


def extract_import_worksheets(data, selected_names, *, automatic=None):
    """Return workbook structure or exact original rows from selected sheets."""
    if len(selected_names) > IMPORT_SHEETS or len(set(selected_names)) != len(selected_names):
        raise Rejected("workbook_import_worksheet_selection")
    documents, seen = unpack(data)
    sheets, strings, styles, dates1904 = workbook_parts(
        documents, seen, preview=True, visible_selection=True, sheet_limit=IMPORT_SHEETS,
    )
    available_names = [name for name, _ in sheets]
    multi_worksheet = len([part for part in documents if re.fullmatch(r"xl/worksheets/[^/]+\.xml", part)]) > 1
    if any(any(ord(character) < 32 or ord(character) == 127 for character in name)
           for name in available_names):
        raise Rejected("sheet_name_budget")
    if set(selected_names) - set(available_names):
        raise Rejected("workbook_import_worksheet_selection")
    if automatic == "visible" or (automatic == "single" and not multi_worksheet):
        selected_names = available_names

    selected = []
    total_matrix = total_cells = total_rows = total_output = 0
    for name, sheet in sheets:
        if name not in selected_names:
            continue
        rows, width, count = worksheet_values(sheet, strings, styles, dates1904, preview=True,
                                              preserve_blank_rows=True)
        total_cells += count
        total_rows += len(rows)
        total_matrix += len(rows) * width
        if total_cells > MAX_CELLS or total_rows > MAX_ROWS or total_matrix > MAX_MATRIX:
            raise Rejected("worksheet_selection_budget")
        matrix = [
            [row_number, [columns.get(index, "") for index in range(max(columns, default=-1) + 1)]]
            for row_number, columns in sorted(rows.items())
        ]
        total_output += len(json.dumps(matrix, ensure_ascii=True, separators=(",", ":")).encode("utf-8"))
        if total_output > MAX_CSV:
            raise Rejected("csv_output_budget")
        selected.append({"name": name, "rows": matrix})
    return {"worksheetNames": available_names, "worksheets": selected,
            "multiWorksheet": multi_worksheet,
            "sourceSha256": hashlib.sha256(data).hexdigest(), "policyVersion": POLICY_VERSION}


def extract_import_range(data, sheet_name, bounds):
    """Read an exact viewer selection without interpreting cells outside it."""
    first_row, last_row, first_column, last_column, header_row = bounds
    if (not 1 <= first_row <= last_row <= MAX_VIEWER_ROWS
            or not 1 <= first_column <= last_column <= MAX_COLUMNS
            or not 0 <= header_row <= first_row
            or (last_row - first_row + 1) * (last_column - first_column + 1) > 5000):
        raise Rejected("workbook_import_range_bounds")
    # A formula in another cell may be present in the viewer. Only the exact
    # selection becomes data. Package-level checks still apply to every part.
    documents, seen = unpack(data, viewer=True)
    sheets, strings, styles, dates1904 = workbook_parts(
        documents, seen, preview=True, visible_selection=True, sheet_limit=MAX_VIEWER_SHEETS,
    )
    matching = [sheet for name, sheet in sheets if name == sheet_name]
    if len(matching) != 1:
        raise Rejected("workbook_import_worksheet_selection")
    sheet = matching[0]
    data_nodes = sheet.findall("{%s}sheetData" % SHEET_NS)
    if sheet.tag != "{%s}worksheet" % SHEET_NS or len(data_nodes) != 1:
        raise Rejected("workbook_sheet_structure")
    rows = []
    previous_row = max_column = 0
    for row_node in data_nodes[0]:
        if row_node.tag != "{%s}row" % SHEET_NS:
            raise Rejected("workbook_sheet_structure")
        row = int(row_node.attrib.get("r", str(previous_row + 1)))
        if not previous_row < row <= MAX_VIEWER_ROWS:
            raise Rejected("row_budget")
        previous_row = row
        selected = row == header_row or first_row <= row <= last_row
        cells = [""] * (last_column - first_column + 1) if selected else []
        previous_column = 0
        for node in row_node.findall("{%s}c" % SHEET_NS):
            cell_row, cell_column = coordinate(node.attrib.get("r", ""))
            column = cell_column + 1
            if cell_row + 1 != row or column <= previous_column:
                raise Rejected("cell_coordinate")
            previous_column = column
            if selected and first_column <= column <= last_column:
                cells[column - first_column] = import_cell_value(node, strings, styles, dates1904)
        max_column = max(max_column, previous_column)
        if selected:
            rows.append([row, cells])
    if previous_row < last_row or max_column < last_column:
        raise Rejected("workbook_import_range_bounds")
    if len(json.dumps(rows, ensure_ascii=True, separators=(",", ":")).encode("utf-8")) > MAX_CSV:
        raise Rejected("csv_output_budget")
    return {"worksheets": [{"name": sheet_name, "rows": rows}],
            "multiWorksheet": len([part for part in documents if re.fullmatch(r"xl/worksheets/[^/]+\.xml", part)]) > 1,
            "sourceSha256": hashlib.sha256(data).hexdigest(), "policyVersion": POLICY_VERSION}


# Number format strings are exposed as source data. Render a subset of common
# formats server-side and keep the original number when no formatter applies.
BUILTIN_FORMATS = {
    0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00",
    5: '"$"#,##0_);("$"#,##0)', 6: '"$"#,##0_);[Red]("$"#,##0)',
    7: '"$"#,##0.00_);("$"#,##0.00)', 8: '"$"#,##0.00_);[Red]("$"#,##0.00)',
    9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
    14: "m/d/yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM",
    19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm",
    37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)",
    39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)",
    45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@",
}
DATE_FORMATS = {
    14: "%m/%d/%y", 15: "%d-%b-%y", 16: "%d-%b", 17: "%b-%y",
    18: "%I:%M %p", 19: "%I:%M:%S %p", 20: "%H:%M", 21: "%H:%M:%S",
    22: "%m/%d/%y %H:%M", 45: "%M:%S", 47: "%M%S",
}


def coordinate(reference: str) -> tuple[int, int]:
    match = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", reference)
    if not match:
        raise Rejected("cell_coordinate")
    column = 0
    for char in match[1]:
        column = column * 26 + ord(char) - 64
    row = int(match[2])
    if row > MAX_VIEWER_ROWS or column > MAX_VIEWER_COLUMNS:
        raise Rejected("cell_coordinate")
    return row - 1, column - 1


def bounded_metadata(value: str, limit: int = MAX_CELL) -> str:
    if len(value.encode("utf-8")) > limit or "\x00" in value:
        raise Rejected("cell_budget")
    return value


def viewer_number_formats(styles: ET.Element | None) -> list[tuple[int, str]]:
    if styles is None:
        return [(0, "General")]
    custom = {
        int(node.attrib["numFmtId"]): bounded_metadata(node.attrib["formatCode"], 255)
        for node in styles.findall("s:numFmts/s:numFmt", NS)
    }
    return [
        (number, custom.get(number, BUILTIN_FORMATS.get(number, "")))
        for node in styles.findall("s:cellXfs/s:xf", NS)
        for number in [int(node.attrib.get("numFmtId", "0"))]
    ] or [(0, "General")]


CUSTOM_DATE_FORMATS = {
    "yyyy-mm-dd": "%Y-%m-%d",
    "yyyy-mm-dd hh:mm": "%Y-%m-%d %H:%M",
    "yyyy-mm-dd hh:mm:ss": "%Y-%m-%d %H:%M:%S",
    "mm/dd/yyyy": "%m/%d/%Y",
    "dd/mm/yyyy": "%d/%m/%Y",
    "hh:mm": "%H:%M",
    "hh:mm:ss": "%H:%M:%S",
}


def viewer_number(text: str, number_format: int, code: str, dates1904: bool):
    # Keep Excel's stored numeric representation separate from display formatting.
    if not re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", text):
        raise Rejected("number_cell")
    number = float(text)
    if not math.isfinite(number):
        raise Rejected("number_cell")
    syntax = re.sub(r'"[^"]*"|\[(?![hms]+\])[^\]]*\]|\\.', "", code).lower()
    is_date = number_format in DATE_FORMATS or number_format == 46 or (
        number_format >= 164 and re.search(r"[ymdhs]", syntax)
    )
    if is_date:
        if number_format == 46 and abs(number) < 1e12:
            total_seconds = round(number * 86400)
            sign = "-" if total_seconds < 0 else ""
            hours, seconds = divmod(abs(total_seconds), 3600)
            return number, "date", f"{sign}{hours}:{seconds // 60:02}:{seconds % 60:02}", False
        pattern = DATE_FORMATS.get(number_format) or CUSTOM_DATE_FORMATS.get(code.lower())
        if pattern is None:
            return number, "date", text, True
        try:
            leap_day = not dates1904 and 60 <= number < 61
            if leap_day:
                # Use a genuine leap day for the month/day fields, then restore
                # Excel's fictitious 1900 year after applying the selected format.
                date = datetime.datetime(2000, 2, 29) + datetime.timedelta(days=number - 60)
            else:
                epoch = datetime.datetime(1904, 1, 1) if dates1904 else datetime.datetime(
                    1899, 12, 31 if number < 60 else 30
                )
                date = epoch + datetime.timedelta(days=number)
        except OverflowError:
            return number, "date", text, True
        display = date.strftime(pattern)
        if leap_day:
            display = display.replace("2000", "1900")
        if number_format in (14, 22):
            display = re.sub(r"(?<![0-9])0([0-9])(?=/)", r"\1", display)
        elif number_format in (18, 19, 20, 21):
            display = display.removeprefix("0")
        elif number_format in (15, 16):
            display = display.removeprefix("0")
        elif number_format == 47:
            display += f".{date.microsecond // 100_000}"
        return number, "date", display, False

    if number_format == 0 or code.lower() == "general":
        return number, "number", text, False
    if number_format == 11 and abs(number) < 1e100:
        return number, "number", format(number, ".2E"), False

    # Render only sections whose literals, grouping, signs and precision are
    # understood. Other Excel format syntax remains available as raw metadata.
    sections = code.split(";")
    if len(sections) > 2:
        return number, "number", text, True
    negative_section = number < 0 and len(sections) == 2
    primary = sections[1 if negative_section else 0].strip()
    primary = re.sub(r"^\[Red\]", "", primary, flags=re.I).removesuffix("_)")
    parentheses = primary.startswith("(") and primary.endswith(")")
    if parentheses:
        primary = primary[1:-1]
    simple = re.fullmatch(r'(?:"([$€£¥])"|([$€£¥]))?((?:#,##)?0+)(?:\.(0+))?(%)?', primary)
    if not simple:
        return number, "number", text, True
    prefix = simple[1] or simple[2] or ""
    digits, decimals, percent = simple[3], len(simple[4] or ""), bool(simple[5])
    scaled = abs(number) * (100 if percent else 1)
    if not math.isfinite(scaled) or decimals > 15 or scaled >= 1e21:
        return number, "number", text, True
    grouping = "," if "," in digits else ""
    with decimal.localcontext() as context:
        context.prec = 50
        amount = abs(decimal.Decimal(text)) * (100 if percent else 1)
        rounded = amount.quantize(decimal.Decimal(1).scaleb(-decimals), rounding=decimal.ROUND_HALF_UP)
    display = format(rounded, f"{grouping}.{decimals}f")
    integer, dot, fraction = display.partition(".")
    if not grouping:
        integer = integer.zfill(len(digits))
    display = prefix + integer + dot + fraction + ("%" if percent else "")
    if parentheses:
        display = f"({display})"
    elif number < 0 and not negative_section:
        display = "-" + display
    return number, "number", display, False


NS = {"s": SHEET_NS}


def viewer_cell(node, strings, formats, dates1904):
    values = node.findall("s:v", NS)
    formulas = node.findall("s:f", NS)
    inline = node.findall("s:is", NS)
    if len(values) > 1 or len(formulas) > 1 or len(inline) > 1:
        raise Rejected("workbook_cell_structure")
    raw = bounded_metadata((values[0].text or "") if values else "")
    cell_type = node.attrib.get("t", "n")
    style = int(node.attrib.get("s", "0"))
    if not 0 <= style < len(formats):
        raise Rejected("workbook_style_reference")
    format_id, format_code = formats[style]
    value, kind, display, raw_format = None, "blank", "", False
    if cell_type == "inlineStr":
        if values or formulas:
            raise Rejected("workbook_string_structure")
        if inline:
            value = display = bounded_text(inline[0])
            kind = "text"
    elif inline:
        raise Rejected("workbook_string_structure")
    elif values and (raw or cell_type == "str"):
        if cell_type == "s":
            if not raw.isascii() or not raw.isdecimal() or int(raw) >= len(strings):
                raise Rejected("shared_string_reference")
            value = display = strings[int(raw)]
            kind = "text"
        elif cell_type == "b" and raw in ("0", "1"):
            value, kind, display = raw == "1", "boolean", "TRUE" if raw == "1" else "FALSE"
        elif cell_type in ("str", "e", "d"):
            value = display = raw
            kind = {"str": "text", "e": "error", "d": "date"}[cell_type]
        elif cell_type == "n":
            value, kind, display, raw_format = viewer_number(raw, format_id, format_code, dates1904)
        else:
            raise Rejected("unsupported_cell_type")
    elif cell_type not in ("n", "str", "b", "d", "e", "s"):
        raise Rejected("unsupported_cell_type")
    row, column = coordinate(node.attrib.get("r", ""))
    cell = {"row": row, "column": column, "value": value, "kind": kind, "displayValue": display}
    if raw_format:
        cell["formatStatus"] = "raw"
    if format_id != 0:
        cell["numberFormatId"] = format_id
        if format_code:
            cell["numberFormat"] = format_code
    if formulas:
        formula = formulas[0]
        if formula.text:
            cell["formula"] = "=" + bounded_metadata(formula.text, MAX_CELL - 1)
        cell["formulaStatus"] = "missing" if kind == "blank" else "cached"
        for attribute, field in (("t", "formulaType"), ("ref", "formulaRef"), ("si", "formulaSharedIndex")):
            if attribute in formula.attrib:
                cell[field] = bounded_metadata(formula.attrib[attribute], 64)
    return cell


def extract_viewer(data: bytes) -> dict:
    documents, seen = unpack(data, viewer=True)
    workbook = documents.get("xl/workbook.xml")
    relationships = documents.get("xl/_rels/workbook.xml.rels")
    if ("[content_types].xml" not in seen or workbook is None or relationships is None
            or workbook.tag != f"{{{SHEET_NS}}}workbook"
            or relationships.tag != f"{{{REL_NS}}}Relationships"):
        raise Rejected("workbook_required_parts")
    refs = {}
    for relation in relationships:
        rel_id = relation.attrib.get("Id")
        if not rel_id or rel_id in refs:
            raise Rejected("workbook_sheet_relationship")
        refs[rel_id] = relation
    sheets = workbook.findall("s:sheets/s:sheet", NS)
    if not 0 < len(sheets) <= MAX_VIEWER_SHEETS:
        raise Rejected("workbook_sheet_budget")
    strings_root = documents.get("xl/sharedStrings.xml")
    if strings_root is not None and (
        strings_root.tag != f"{{{SHEET_NS}}}sst" or len(strings_root) > MAX_CELLS
    ):
        raise Rejected("shared_strings_budget")
    strings = [] if strings_root is None else [bounded_text(node) for node in strings_root]
    formats = viewer_number_formats(documents.get("xl/styles.xml"))
    properties = workbook.find("s:workbookPr", NS)
    dates1904 = properties is not None and properties.attrib.get("date1904") in ("1", "true")
    parsed = []
    cell_count = merge_count = output_size = 0
    targets = set()
    for index, sheet in enumerate(sheets):
        relation = refs.get(sheet.attrib.get(f"{{{RID_NS}}}id"))
        if relation is None or relation.attrib.get("Type") != f"{RID_NS}/worksheet":
            raise Rejected("workbook_sheet_relationship")
        target = relation.attrib.get("Target", "")
        target = target[1:] if target.startswith("/") else "xl/" + target
        if target in targets or not re.fullmatch(r"xl/worksheets/[^/]+\.xml", target):
            raise Rejected("workbook_sheet_relationship")
        targets.add(target)
        root = documents.get(target)
        if root is None or root.tag != f"{{{SHEET_NS}}}worksheet":
            raise Rejected("workbook_sheet_structure")
        data_nodes = root.findall("s:sheetData", NS)
        if len(data_nodes) != 1:
            raise Rejected("workbook_sheet_structure")
        name = bounded_metadata(sheet.attrib.get("name", ""), 255)
        visibility = sheet.attrib.get("state", "visible")
        if not name or visibility not in ("visible", "hidden", "veryHidden"):
            raise Rejected("workbook_sheet_structure")
        cells = []
        positions = set()
        rows = columns = 0
        for row in data_nodes[0]:
            if row.tag != f"{{{SHEET_NS}}}row":
                raise Rejected("workbook_sheet_structure")
            for node in row:
                if node.tag != f"{{{SHEET_NS}}}c":
                    continue
                cell_count += 1
                if cell_count > MAX_CELLS:
                    raise Rejected("cell_count_budget")
                cell = viewer_cell(node, strings, formats, dates1904)
                position = cell["row"], cell["column"]
                if position in positions or (row.get("r") is not None and int(row.get("r")) != position[0] + 1):
                    raise Rejected("cell_coordinate")
                positions.add(position)
                rows = max(rows, position[0] + 1)
                columns = max(columns, position[1] + 1)
                output_size += len(json.dumps(cell, ensure_ascii=True, separators=(",", ":"))) + 1
                if output_size > MAX_VIEWER_OUTPUT:
                    raise Rejected("workbook_output_budget")
                cells.append(cell)
        merges = []
        for node in root.findall("s:mergeCells/s:mergeCell", NS):
            merge_count += 1
            if merge_count > MAX_VIEWER_MERGES:
                raise Rejected("workbook_merge_budget")
            start, _, end = node.get("ref", "").partition(":")
            row, column = coordinate(start)
            bottom, right = coordinate(end)
            if bottom < row or right < column:
                raise Rejected("workbook_merge_range")
            merges.append({"rowStart": row, "columnStart": column,
                           "rowCount": bottom - row + 1, "columnCount": right - column + 1})
            rows, columns = max(rows, bottom + 1), max(columns, right + 1)
        cells.sort(key=lambda cell: (cell["row"], cell["column"]))
        parsed.append({"id": str(index), "name": name, "visibility": visibility,
                       "rowCount": rows, "columnCount": columns, "cells": cells, "merges": merges})
    return {"sheets": parsed, "dateSystem": "1904" if dates1904 else "1900",
            "sourceSha256": hashlib.sha256(data).hexdigest(), "policyVersion": VIEWER_POLICY_VERSION}
class PreviewText:
    def __init__(self, remaining):
        self.remaining = remaining
        self.truncated = False

    def clip(self, value, maximum=PREVIEW_CELL_BYTES):
        encoded = value.encode("utf-8")
        length = min(maximum, self.remaining)
        if len(encoded) > length:
            self.truncated = True
            encoded = encoded[:length]
        self.remaining -= len(encoded)
        return encoded.decode("utf-8", errors="ignore")


def preview_workbook(data):
    documents, seen = unpack(data)
    parts, strings, styles, dates1904 = workbook_parts(documents, seen, preview=True)
    sheets = []
    total_cells = 0
    for name, sheet in parts:
        rows, width, count = worksheet_values(sheet, strings, styles, dates1904, preview=True)
        total_cells += count
        if total_cells > MAX_CELLS:
            raise Rejected("cell_count_budget")
        limit = PreviewText(PREVIEW_SHEET_TEXT_BYTES)
        columns = min(width, PREVIEW_COLUMNS)
        last_row = min(max(rows, default=0), PREVIEW_ROWS)
        matrix = [
            [limit.clip(rows.get(row, {}).get(column, "")) for column in range(columns)]
            for row in range(1, last_row + 1)
        ]
        sheets.append({
            "name": name, "columns": columns, "rows": matrix,
            "truncated": limit.truncated or max(rows, default=0) > last_row or width > columns,
        })
    return {"kind": "xlsx", "sheets": sheets}


def word_tag(name):
    return "{%s}%s" % (WORD_NS, name)


def paragraph_text(paragraph):
    fragments = []
    for container in paragraph:
        # Hyperlinks contribute only their text. The package policy rejects
        # external relationships, and no hyperlink destination is emitted.
        runs = container if container.tag == word_tag("hyperlink") else [container]
        for run in runs:
            if run.tag != word_tag("r"):
                continue
            for element in run:
                if element.tag == word_tag("t") and not len(element):
                    fragments.append(element.text or "")
                elif element.tag == word_tag("tab"):
                    fragments.append("\t")
                elif element.tag in (word_tag("br"), word_tag("cr")):
                    fragments.append("\n")
    return "".join(fragments)


def preview_word(data):
    documents, _ = unpack(data, word=True)
    types = documents.get("[Content_Types].xml")
    relationships = documents.get("_rels/.rels")
    document = documents.get("word/document.xml")
    if (types is None or types.tag != "{%s}Types" % CONTENT_NS or
            relationships is None or relationships.tag != "{%s}Relationships" % REL_NS or
            document is None or document.tag != word_tag("document")):
        raise Rejected("word_required_parts")
    overrides = [
        node for node in types
        if node.tag == "{%s}Override" % CONTENT_NS and node.attrib.get("PartName") == "/word/document.xml"
    ]
    main = [
        node for node in relationships
        if node.tag == "{%s}Relationship" % REL_NS and node.attrib.get("Type") == RID_NS + "/officeDocument"
    ]
    if (len(overrides) != 1 or overrides[0].attrib.get("ContentType") !=
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml" or
            len(main) != 1 or main[0].attrib.get("Target") not in ("word/document.xml", "/word/document.xml")):
        raise Rejected("word_document_relationship")
    bodies = document.findall(word_tag("body"))
    if len(bodies) != 1:
        raise Rejected("word_document_structure")
    limit = PreviewText(PREVIEW_DOCUMENT_TEXT_BYTES)
    blocks = []
    table_cells = 0
    for node in bodies[0]:
        if node.tag == word_tag("sectPr"):
            continue
        if len(blocks) >= PREVIEW_BLOCKS:
            limit.truncated = True
            break
        if node.tag == word_tag("p"):
            text = paragraph_text(node)
            if text.strip():
                blocks.append({"kind": "paragraph", "text": limit.clip(text, 4_000)})
        elif node.tag == word_tag("tbl"):
            rows = []
            for row in node.findall(word_tag("tr")):
                if len(rows) >= PREVIEW_ROWS or table_cells >= 2_000:
                    limit.truncated = True
                    break
                cells = []
                for cell in row.findall(word_tag("tc")):
                    if len(cells) >= PREVIEW_COLUMNS or table_cells >= 2_000:
                        limit.truncated = True
                        break
                    if cell.find(word_tag("tbl")) is not None:
                        limit.truncated = True
                    text = "\n".join(paragraph_text(part) for part in cell.findall(word_tag("p")))
                    cells.append(limit.clip(text))
                    table_cells += 1
                if cells:
                    rows.append(cells)
            if rows:
                blocks.append({"kind": "table", "rows": rows})
        else:
            limit.truncated = True
    return {"kind": "docx", "blocks": blocks, "truncated": limit.truncated}


def preview(data, kind):
    content = preview_workbook(data) if kind == "xlsx" else preview_word(data)
    return {"preview": content, "sourceSha256": hashlib.sha256(data).hexdigest(),
            "sourceSize": len(data),
            "policyVersion": PREVIEW_POLICY_VERSION}


def probe() -> dict[str, bool]:
    """Verify actual kernel denials in a disposable test process."""
    results = {}
    for name, action in (
        ("filesystem", lambda: os.open("/etc/passwd", os.O_RDONLY)),
        ("network", lambda: socket.socket(socket.AF_INET, socket.SOCK_STREAM)),
        ("process", os.fork),
        ("exec", lambda: os.execv("/bin/true", ["true"])),
    ):
        try:
            action()
            results[name] = False
        except PermissionError:
            results[name] = True
    try:
        os.fstat(5000)
        results["inherited_fd_closed"] = False
    except OSError as error:
        results["inherited_fd_closed"] = error.errno == errno.EBADF
    return results


def main() -> int:
    try:
        writeback = None
        if sys.argv[1:] == ["--writeback"]:
            import runpy
            writeback = runpy.run_path(os.path.join(os.path.dirname(__file__), "workbook-writeback.py"))
        install_sandbox()
    except Exception:
        sys.stdout.write('{"error":"isolation_unavailable"}\n')
        return 78
    try:
        if writeback is not None:
            request = sys.stdin.buffer.read(8_000_001)
            if len(request) > 8_000_000:
                raise Rejected("writeback_input_limit")
            try:
                result = writeback["update_workbook"](request, globals())
            except writeback["Rejected"] as error:
                raise Rejected(str(error)) from error
        elif sys.argv[1:] == ["--probe"]:
            result = probe()
            if not all(result.values()):
                raise RuntimeError("isolation probe failed")
        elif len(sys.argv) == 2 and (mode := re.fullmatch(r"--sales-(xlsx|xlsm)(?::([0-9]{1,2}))?", sys.argv[1])):
            index = int(mode[2]) if mode[2] is not None else None
            result = extract(sys.stdin.buffer.read(MAX_INPUT + 1), sales_format=mode[1], worksheet_index=index)
        elif sys.argv[1:] == ["--viewer"]:
            result = extract_viewer(sys.stdin.buffer.read(MAX_INPUT + 1))
        elif sys.argv[1:] in (["--preview-xlsx"], ["--preview-docx"]):
            result = preview(sys.stdin.buffer.read(MAX_INPUT + 1), sys.argv[1][10:])
        elif sys.argv[1:2] == ["--import-worksheets"]:
            result = extract_import_worksheets(sys.stdin.buffer.read(MAX_INPUT + 1), sys.argv[2:])
        elif sys.argv[1:] in (["--import-single-sheet"], ["--import-visible"]):
            automatic = "single" if sys.argv[1] == "--import-single-sheet" else "visible"
            result = extract_import_worksheets(sys.stdin.buffer.read(MAX_INPUT + 1), (), automatic=automatic)
        elif sys.argv[1:2] == ["--import-range"] and len(sys.argv) == 8:
            result = extract_import_range(sys.stdin.buffer.read(MAX_INPUT + 1), sys.argv[2], list(map(int, sys.argv[3:])))
        elif sys.argv[1:]:
            raise Rejected("invalid_protocol")
        else:
            result = extract(sys.stdin.buffer.read(MAX_INPUT + 1))
        sys.stdout.write(json.dumps(result, ensure_ascii=True, separators=(",", ":")) + "\n")
        return 0
    except Rejected as error:
        message = {"error": str(error)}
        if hasattr(error, "cell"):
            message["cell"] = error.cell
        sys.stdout.write(json.dumps(message) + "\n")
        return 65
    except Exception:
        # Never echo filenames, XML snippets, paths, source bytes or tracebacks.
        sys.stdout.write('{"error":"workbook_malformed"}\n')
        return 65


if __name__ == "__main__":
    raise SystemExit(main())
