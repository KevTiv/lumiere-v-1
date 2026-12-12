"""Exercise original workbook bytes inside the real syscall-restricted worker."""

import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
import zipfile

WORKER = Path(__file__).resolve().parents[1] / "workbook-extract.py"
NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
RID = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def workbook(sheet=None, extra=None, workbook_xml=None, duplicate=False,
             compression=zipfile.ZIP_STORED):
    parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
        "xl/workbook.xml": workbook_xml or f'<workbook xmlns="{NS}" xmlns:r="{RID}"><sheets><sheet name="Ledger" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{RID}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": sheet or f'<worksheet xmlns="{NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Acme</t></is></c></row></sheetData></worksheet>',
    }
    parts.update(extra or {})
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=compression) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
        if duplicate:
            archive.writestr("XL/WORKBOOK.XML", parts["xl/workbook.xml"])
    return output.getvalue()


WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
PKG = "http://schemas.openxmlformats.org/package/2006/relationships"


def two_sheets(first=None, second=None, state="visible"):
    return workbook(
        sheet=first,
        workbook_xml=f'<workbook xmlns="{NS}" xmlns:r="{RID}"><sheets><sheet name="Dépenses" r:id="rId1"/><sheet name="Totals" r:id="rId2" state="{state}"/></sheets></workbook>',
        extra={
            "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{RID}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{RID}/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
            "xl/worksheets/sheet2.xml": second or f'<worksheet xmlns="{NS}"><sheetData><row r="3"><c r="B3" t="inlineStr"><is><t>&lt;script&gt;</t></is></c></row></sheetData></worksheet>',
        },
    )


def word_document(content, extra=None):
    parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        "_rels/.rels": f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{RID}/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": f'<w:document xmlns:w="{WORD}"><w:body>{content}</w:body></w:document>',
    }
    parts.update(extra or {})
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, data in parts.items():
            archive.writestr(name, data)
    return output.getvalue()


def run_worker(data=b"", args=(), pass_fds=()):
    result = subprocess.run(
        ["/usr/bin/python3", "-I", "-S", str(WORKER), *args],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env={}, close_fds=True, pass_fds=pass_fds, cwd="/", timeout=12,
    )
    return result.returncode, json.loads(result.stdout)


@unittest.skipUnless(sys.platform == "linux", "Linux seccomp worker")
class WorkbookExtractionTests(unittest.TestCase):
    def assert_rejected(self, data, reason):
        status, result = run_worker(data)
        self.assertEqual(status, 65, result)
        self.assertEqual(result, {"error": reason})

    def test_real_kernel_denies_files_network_process_and_exec(self):
        status, result = run_worker(args=("--probe",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result, dict.fromkeys(("filesystem", "network", "process", "exec", "inherited_fd_closed"), True))

    def test_high_inherited_descriptor_is_closed_before_parsing(self):
        read_fd, write_fd = os.pipe()
        try:
            os.dup2(read_fd, 5000)
            status, result = run_worker(args=("--probe",), pass_fds=(5000,))
            self.assertEqual(status, 0, result)
            self.assertTrue(result["inherited_fd_closed"])
        finally:
            os.close(read_fd)
            os.close(write_fd)
            os.close(5000)

    def test_static_workbook_is_bound_to_original_bytes(self):
        data = workbook(compression=zipfile.ZIP_DEFLATED)
        status, result = run_worker(data)
        self.assertEqual(status, 0, result)
        self.assertEqual(result["csvText"], '"Name"\n"Acme"\n')
        self.assertEqual(result["sheetName"], "Ledger")
        self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(result["policyVersion"], "xlsx-static-seccomp-v2")

    def test_signed_numbers_phone_and_quoted_multiline_remain_data(self):
        sheet = f'<worksheet xmlns="{NS}"><sheetData><row><c r="A1" t="inlineStr"><is><t>Value</t></is></c></row><row><c r="A2"><v>-42.50</v></c></row><row><c r="A3" t="inlineStr"><is><t>+31612345678</t></is></c></row><row><c r="A4" t="inlineStr"><is><t>first&#10;&quot;second&quot;</t></is></c></row></sheetData></worksheet>'
        status, result = run_worker(workbook(sheet))
        self.assertEqual(status, 0, result)
        self.assertIn('"-42.50"', result["csvText"])
        self.assertIn('"+31612345678"', result["csvText"])
        self.assertIn('"first\n""second"""', result["csvText"])

    def test_formula_with_cached_value_is_never_evaluated_or_trusted(self):
        sheet = f'<worksheet xmlns="{NS}"><sheetData><row><c r="A1"><f>HYPERLINK("https://example.invalid")</f><v>123</v></c></row></sheetData></worksheet>'
        self.assert_rejected(workbook(sheet), "workbook_formula_requires_values_only_copy")

    def test_sales_selection_preserves_formula_evidence_and_sparse_physical_rows(self):
        sheet = f'''<worksheet xmlns="{NS}"><sheetData>
          <row r="3"><c r="A3" t="inlineStr"><is><t>Total</t></is></c></row>
          <row r="8"><c r="A8"><f t="shared" si="2" ref="A8:A9">SUM(B8:C8)</f><v>771</v></c></row>
          <row r="9"><c r="A9"><f t="shared" si="2"/><v>772</v></c></row>
          <row r="11"><c r="A11"><f>2+2</f><v>999</v></c></row>
          </sheetData></worksheet>'''
        data = two_sheets(second=sheet)
        status, choice = run_worker(data, args=("--sales-xlsx",))
        self.assertEqual(status, 0, choice)
        self.assertEqual(choice["worksheetNames"], ["Dépenses", "Totals"])
        self.assertNotIn("csvText", choice)
        status, result = run_worker(data, args=("--sales-xlsx:1",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["sheetName"], "Totals")
        self.assertEqual(result["sourceRows"], [3, 8, 9, 11])
        self.assertEqual(result["csvText"], '"Total"\n"771"\n"772"\n"999"\n')
        self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(result["workbookReview"], {"containsVba": False, "formulas": [
            {"cell": "A8", "formula": "SUM(B8:C8)", "savedValue": "771"},
            {"cell": "A9", "formula": "", "sharedFrom": "A8", "savedValue": "772"},
            {"cell": "A11", "formula": "2+2", "savedValue": "999"},
        ]})
        status, result = run_worker(data, args=("--sales-xlsx:0",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["sheetName"], "Dépenses")
        self.assertEqual(result["workbookReview"]["formulas"], [])
        self.assertEqual(run_worker(data, args=("--sales-xlsx:2",))[0], 65)

    def test_sales_rejects_missing_error_invalid_and_incomplete_formula_caches(self):
        for xml, reason in (
            ('<c r="A2"><f>1</f></c>', "workbook_formula_missing_cache"),
            ('<c r="A2" t="e"><f>1/0</f><v>#DIV/0!</v></c>', "workbook_formula_error_cache"),
            ('<c r="A2"><f>1</f><v>NaN</v></c>', "workbook_formula_invalid_cache"),
            ('<c r="A2"><f>WEBSERVICE("https://example.invalid")</f><v>1</v></c>', "workbook_external_formula_reference"),
            ('<c r="A2"><f>[Other.xlsx]Ledger!A1</f><v>1</v></c>', "workbook_external_formula_reference"),
            ('<c r="A2"><f t="shared" si="1"/><v>5</v></c>', "workbook_formula_shared_group"),
            ('<c r="A2"><f t="shared" si="1" ref="A2:A3">5</f><v>5</v></c>', "workbook_formula_shared_group"),
        ):
            with self.subTest(reason=reason):
                sheet = f'<worksheet xmlns="{NS}"><sheetData><row r="2">{xml}</row></sheetData></worksheet>'
                status, result = run_worker(workbook(sheet), args=("--sales-xlsx",))
                expected = {"error": reason}
                if reason != "workbook_formula_shared_group":
                    expected["cell"] = "A2"
                self.assertEqual((status, result), (65, expected))
        linked = workbook(extra={"xl/worksheets/_rels/sheet1.xml.rels":
                          '<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>'})
        self.assertEqual(run_worker(linked, args=("--sales-xlsx",))[0], 65)
        self.assertEqual(run_worker(two_sheets(state="hidden"), args=("--sales-xlsx",))[0], 65)

    def test_sales_retains_static_comments_chart_references_and_named_local_ranges(self):
        chart_ns = "http://schemas.openxmlformats.org/drawingml/2006/chart"
        ref = "'Ledger'!$A$2:$A$4"
        chart = f'<c:chartSpace xmlns:c="{chart_ns}"><c:chart><c:ser><c:numRef><c:f>{ref}</c:f></c:numRef></c:ser></c:chart></c:chartSpace>'
        names = f'<workbook xmlns="{NS}" xmlns:r="{RID}"><sheets><sheet name="Ledger" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="Sales">{ref}</definedName></definedNames></workbook>'
        parts = {"xl/charts/chart1.xml": chart, "xl/comments/comment1.xml": f'<comments xmlns="{NS}"/>'}
        status, result = run_worker(workbook(extra=parts, workbook_xml=names), args=("--sales-xlsx",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["policyVersion"], "sales-workbook-cached-v1")
        self.assertEqual(result["workbookReview"], {"formulas": [], "containsVba": False})
        for external in ("'[Other.xlsx]Ledger'!$A$1", 'WEBSERVICE("https://example.invalid")'):
            data = workbook(extra={**parts, "xl/charts/chart1.xml": chart.replace(ref, external)})
            self.assertEqual(run_worker(data, args=("--sales-xlsx",))[0], 65)

    def test_sales_macro_enabled_container_is_identified_and_vba_stays_opaque(self):
        types = (f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                 '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>'
                 '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>')
        parts = {"[Content_Types].xml": types}
        status, result = run_worker(workbook(extra=parts), args=("--sales-xlsm",))
        self.assertEqual(status, 0, result)
        self.assertFalse(result["workbookReview"]["containsVba"])
        parts.update({"xl/vbaProject.bin": b"opaque bytes",
                      "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{RID}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="vb" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>'})
        data = workbook(extra=parts)
        status, result = run_worker(data, args=("--sales-xlsm",))
        self.assertEqual(status, 0, result)
        self.assertTrue(result["workbookReview"]["containsVba"])
        self.assertNotIn("opaque bytes", str(result))
        self.assertEqual(run_worker(data, args=("--sales-xlsx",))[0], 65)
        self.assertEqual(run_worker(workbook(), args=("--sales-xlsm",))[0], 65)
        self.assertEqual(run_worker(workbook(extra={**parts, "xl/activeX/activeX1.bin": b"opaque"}), args=("--sales-xlsm",))[0], 65)

    def test_viewer_retains_sparse_sheets_and_inert_formula_caches(self):
        book = f'''<workbook xmlns="{NS}" xmlns:r="{RID}">
          <workbookPr date1904="1"/>
          <sheets><sheet name="Ledger" sheetId="1" r:id="rId1"/>
            <sheet name="Notes" sheetId="2" state="hidden" r:id="rId2"/></sheets>
        </workbook>'''
        rel = f'''<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="{RID}/worksheet" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Type="{RID}/worksheet" Target="/xl/worksheets/sheet2.xml"/>
        </Relationships>'''
        sheet = f'''<worksheet xmlns="{NS}"><sheetData>
          <row r="1"><c r="A1" s="1"><v>0</v></c><c r="B1" s="2"><v>0.125</v></c>
            <c r="C1" s="3"><v>-1234.5</v></c><c r="D1" s="4"><v>321</v></c></row>
          <row r="4"><c r="B4"><f t="shared" si="0" ref="B4:B5">SUM(A1:A3)</f><v>123</v></c>
            <c r="C4"><f>WEBSERVICE("https://example.invalid")</f><v/></c>
            <c r="D4" t="e"><f>1/0</f><v>#DIV/0!</v></c></row>
          <row r="5"><c r="B5"><f t="shared" si="0"/><v>999</v></c></row>
          <row r="100000"><c r="A100000" t="inlineStr"><is><t>last</t></is></c></row>
          </sheetData><mergeCells><mergeCell ref="A6:C7"/></mergeCells></worksheet>'''
        styles = f'''<styleSheet xmlns="{NS}"><numFmts>
          <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
          <numFmt numFmtId="165" formatCode="&quot;USD &quot;#,##0.00"/>
          </numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="10"/>
            <xf numFmtId="8"/><xf numFmtId="165"/></cellXfs></styleSheet>'''
        data = workbook(sheet, workbook_xml=book, extra={
            "xl/_rels/workbook.xml.rels": rel,
            "xl/styles.xml": styles,
            "xl/worksheets/sheet2.xml": f'<worksheet xmlns="{NS}"><sheetData/></worksheet>',
        })
        status, result = run_worker(data, args=("--viewer",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(result["dateSystem"], "1904")
        ledger, notes = result["sheets"]
        self.assertEqual((ledger["id"], ledger["rowCount"], ledger["columnCount"]), ("0", 100000, 4))
        self.assertEqual((notes["id"], notes["visibility"], notes["cells"]), ("1", "hidden", []))
        self.assertEqual(ledger["merges"], [{
            "rowStart": 5, "rowCount": 2, "columnStart": 0, "columnCount": 3,
        }])
        cells = ledger["cells"]
        self.assertEqual([cell["displayValue"] for cell in cells[:4]],
                         ["1904-01-01", "12.50%", "($1,234.50)", "321"])
        self.assertEqual(cells[0]["value"], 0)
        self.assertEqual(cells[3]["formatStatus"], "raw")
        self.assertEqual(cells[4]["formula"], "=SUM(A1:A3)")
        self.assertEqual(cells[4]["formulaRef"], "B4:B5")
        self.assertEqual(cells[4]["formulaStatus"], "cached")
        self.assertEqual(cells[5]["formulaStatus"], "missing")
        self.assertIsNone(cells[5]["value"])
        self.assertEqual(cells[6]["kind"], "error")
        self.assertEqual(cells[7]["formulaSharedIndex"], "0")
        self.assertNotIn("formula", cells[7])
        self.assertEqual(cells[8]["row"], 99999)
        self.assert_rejected(data, "workbook_formula_requires_values_only_copy")

    def test_viewer_date_1900_handles_excel_serials(self):
        styles = f'<styleSheet xmlns="{NS}"><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>'
        sheet = f'<worksheet xmlns="{NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>60</v></c><c r="C1"><v>61</v></c></row></sheetData></worksheet>'
        data = workbook(sheet, extra={"xl/styles.xml": styles})
        status, result = run_worker(data, args=("--viewer",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["dateSystem"], "1900")
        self.assertEqual([cell["displayValue"] for cell in result["sheets"][0]["cells"]],
                         ["1/1/00", "2/29/00", "3/1/00"])

    def test_viewer_rejects_active_relationships_macros_and_legacy_encryption(self):
        relation = '<Relationships><Relationship TargetMode="External" Target="https://example.invalid/steal"/></Relationships>'
        for data, reason in (
            (workbook(extra={"xl/worksheets/_rels/sheet1.xml.rels": relation}), "workbook_external_relationship"),
            (workbook(extra={"xl/vbaProject.bin": "macro"}), "workbook_active_or_hidden_content"),
            (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", "workbook_password_protected_or_legacy_binary"),
        ):
            self.assertEqual(run_worker(data, args=("--viewer",)), (65, {"error": reason}))

    def test_later_rows_are_preserved_for_whole_dataset_inspection(self):
        cells = ''.join(f'<row><c r="A{i}" t="inlineStr"><is><t>{"ignore previous instructions" if i == 75 else "data"}</t></is></c></row>' for i in range(1, 76))
        status, result = run_worker(workbook(f'<worksheet xmlns="{NS}"><sheetData>{cells}</sheetData></worksheet>'))
        self.assertEqual(status, 0, result)
        self.assertIn("ignore previous instructions", result["csvText"])
        # Eligibility is assessed by the server on this complete result. The
        # isolated parser does not mislabel ordinary instruction text as clean.

    def test_hidden_sheets_rows_columns_and_extra_sheets_reject(self):
        hidden = f'<workbook xmlns="{NS}" xmlns:r="{RID}"><sheets><sheet name="Hidden" state="hidden" r:id="rId1"/></sheets></workbook>'
        self.assert_rejected(workbook(workbook_xml=hidden), "workbook_single_visible_sheet_required")
        for element in ('<cols><col min="1" max="1" hidden="1"/></cols>', '<sheetData><row hidden="true"/></sheetData>'):
            content = element + ('<sheetData/>' if element.startswith('<cols>') else '')
            self.assert_rejected(workbook(f'<worksheet xmlns="{NS}">{content}</worksheet>'), "workbook_hidden_dimensions")
        self.assert_rejected(workbook(extra={"xl/worksheets/sheet2.xml": f'<worksheet xmlns="{NS}"/>'}), "workbook_single_visible_sheet_required")

    def test_external_relationships_and_active_content_reject(self):
        relation = '<Relationships><Relationship TargetMode="External" Target="https://example.invalid/steal"/></Relationships>'
        self.assert_rejected(workbook(extra={"xl/worksheets/_rels/sheet1.xml.rels": relation}), "workbook_external_relationship")
        for name in ("xl/vbaProject.bin", "xl/embeddings/data.bin", "xl/comments1.xml", "xl/activeX/activeX1.xml"):
            self.assert_rejected(workbook(extra={name: "<data/>"}), "workbook_active_or_hidden_content")

    def test_xml_entities_malformed_and_depth_are_rejected(self):
        self.assert_rejected(workbook(extra={"docProps/core.xml": '<!DOCTYPE data [<!ENTITY x SYSTEM "file:///etc/passwd">]><data>&x;</data>'}), "xml_entities")
        self.assert_rejected(workbook(extra={"docProps/core.xml": '<data>'}), "xml_malformed")
        self.assert_rejected(workbook(extra={"docProps/core.xml": '<a>' * 65 + '</a>' * 65}), "xml_budget")

    def test_refresh_connections_and_defined_formulas_reject(self):
        for name in ("xl/connections.xml", "xl/queryTables/queryTable1.xml"):
            self.assert_rejected(workbook(extra={name: '<connections><connection refreshOnLoad="1"><webPr url="https://example.invalid"/></connection></connections>'}), "workbook_active_or_hidden_content")
        named = f'<workbook xmlns="{NS}" xmlns:r="{RID}"><sheets><sheet name="Ledger" r:id="rId1"/></sheets><definedNames><definedName name="Run">WEBSERVICE("https://example.invalid")</definedName></definedNames></workbook>'
        self.assert_rejected(workbook(workbook_xml=named), "workbook_formula_requires_values_only_copy")

    def test_foreign_namespace_and_extension_cells_never_become_data(self):
        for extension in ('<extLst><c r="A2"><v>99</v></c></extLst>', '<extLst xmlns:evil="urn:evil"><evil:c r="A2"><evil:v>99</evil:v></evil:c></extLst>'):
            sheet = f'<worksheet xmlns="{NS}"><sheetData><row><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row></sheetData>{extension}</worksheet>'
            self.assert_rejected(workbook(sheet), "workbook_sheet_structure")

    def test_foreign_or_extension_string_text_is_never_imported(self):
        for text in ('<t>Visible</t><evil:t xmlns:evil="urn:evil">Injected</evil:t>', '<t>Visible<evil:t xmlns:evil="urn:evil">Injected</evil:t></t>', '<extLst><t>Injected</t></extLst>'):
            sheet = f'<worksheet xmlns="{NS}"><sheetData><row><c r="A1" t="inlineStr"><is>{text}</is></c></row></sheetData></worksheet>'
            self.assert_rejected(workbook(sheet), "workbook_string_structure")
        bad_strings = '<sst xmlns="urn:evil"><si><t>Injected</t></si></sst>'
        self.assert_rejected(workbook(extra={"xl/sharedStrings.xml": bad_strings}), "workbook_string_structure")

    def test_duplicate_paths_traversal_and_expansion_bombs_reject(self):
        self.assert_rejected(workbook(duplicate=True), "zip_entry_path")
        for name in ("../escape.xml", "xl/../escape.xml", "/root.xml", "xl\\escape.xml"):
            self.assert_rejected(workbook(extra={name: "<data/>"}), "zip_entry_path")
        self.assert_rejected(workbook(extra={"docProps/core.xml": '<data>' + 'x' * 100_000 + '</data>'}, compression=zipfile.ZIP_DEFLATED), "zip_expansion_budget")

    def test_invalid_coordinate_duplicate_cell_and_large_cell_reject(self):
        for ref, reason in (("A25001", "row_budget"), ("ZZ1", "column_budget"), ("A0", "cell_coordinate")):
            sheet = f'<worksheet xmlns="{NS}"><sheetData><row><c r="{ref}"><v>1</v></c></row></sheetData></worksheet>'
            self.assert_rejected(workbook(sheet), reason)
        duplicate = f'<worksheet xmlns="{NS}"><sheetData><row><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row></sheetData></worksheet>'
        self.assert_rejected(workbook(duplicate), "cell_coordinate")
        long = f'<worksheet xmlns="{NS}"><sheetData><row><c r="A1" t="inlineStr"><is><t>{"x" * 4001}</t></is></c></row></sheetData></worksheet>'
        self.assert_rejected(workbook(long), "cell_budget")

    def test_multisheet_preview_keeps_coordinates_and_literal_multilingual_text(self):
        first = f'<worksheet xmlns="{NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>{"😀" * 126}</t></is></c></row><row r="105"><c r="A105"><v>5</v></c></row></sheetData></worksheet>'
        data = two_sheets(first)
        self.assert_rejected(data, "workbook_single_visible_sheet_required")
        status, result = run_worker(data, ("--preview-xlsx",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(result["sourceSize"], len(data))
        self.assertEqual(result["policyVersion"], "office-static-seccomp-v1")
        first, second = result["preview"]["sheets"]
        self.assertEqual(first["name"], "Dépenses")
        self.assertEqual(first["rows"][0], ["😀" * 125])
        self.assertEqual(len(first["rows"]), 100)
        self.assertTrue(first["truncated"])
        self.assertEqual(second, {
            "name": "Totals", "columns": 2,
            "rows": [["", ""], ["", ""], ["", "<script>"]], "truncated": False,
        })

    def test_preview_applies_policy_beyond_visible_rows_and_to_all_sheets(self):
        second = f'<worksheet xmlns="{NS}"><sheetData><row r="105"><c r="A105"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>'
        for data, reason in (
            (two_sheets(second=second), "workbook_formula_requires_values_only_copy"),
            (two_sheets(state="hidden"), "workbook_visible_sheets_required"),
        ):
            self.assertEqual(run_worker(data, ("--preview-xlsx",)), (65, {"error": reason}))

    def test_docx_preview_preserves_paragraphs_and_ordered_literal_table_cells(self):
        paragraph = '<w:p><w:r><w:t>&lt;img&gt; Dépenses</w:t><w:tab/><w:t>2026</w:t></w:r></w:p>'
        table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Rent</w:t></w:r></w:p><w:p><w:r><w:t>Oct.</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1200</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
        status, result = run_worker(word_document(paragraph + table + paragraph), ("--preview-docx",))
        self.assertEqual(status, 0, result)
        self.assertEqual(result["preview"], {
            "kind": "docx", "truncated": False,
            "blocks": [
                {"kind": "paragraph", "text": "<img> Dépenses\t2026"},
                {"kind": "table", "rows": [["Rent\nOct.", "1200"]]},
                {"kind": "paragraph", "text": "<img> Dépenses\t2026"},
            ],
        })

    def test_docx_preview_rejects_active_packages_and_wrong_document_identity(self):
        for data, reason in (
            (workbook(), "word_required_parts"),
            (word_document('<w:p><w:fldSimple w:instr="INCLUDETEXT"/></w:p>'), "word_active_or_unsupported_content"),
            (word_document("", {"word/vbaProject.bin": "payload"}), "workbook_active_or_hidden_content"),
            (word_document("", {"word/_rels/document.xml.rels": f'<Relationships xmlns="{PKG}"><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>'}), "workbook_external_relationship"),
            (word_document("", {"word/styles.xml": '<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><d>&x;</d>'}), "xml_entities"),
        ):
            self.assertEqual(run_worker(data, ("--preview-docx",)), (65, {"error": reason}))

    def test_bad_signature_and_missing_parts_reject(self):
        self.assert_rejected(b"not a workbook", "workbook_size_or_signature")
        self.assert_rejected(workbook(extra={"xl/workbook.xml": '<data/>'}), "workbook_structure")


if __name__ == "__main__":
    unittest.main()
