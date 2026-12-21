import base64
import hashlib
import io
import json
import sys
import unittest
import zipfile

from test_workbook_extract import NS, run_worker, two_sheets, workbook


def sheet(second, more=""):
    return (
        f'<worksheet xmlns="{NS}"><sheetData><row r="1">'
        '<c r="A1" t="inlineStr"><is><t>Reference</t></is></c>'
        '<c r="B1" t="inlineStr"><is><t>Order ID</t></is></c>'
        '</row>'
        f'<row r="2"><c r="A2" t="inlineStr"><is><t>S-1</t></is></c>{second}'
        '<c r="C2"><f>1+2</f><v>3</v></c></row>'
        f'</sheetData>{more}</worksheet>'
    )


def writeback(data, *, name="Shop.xlsx", sheet_name="Ledger", digest=None, updates=None, delimiter=None):
    return run_worker(
        json.dumps({
            "source": {
                "name": name,
                "sha256": digest or hashlib.sha256(data).hexdigest(),
                "contentBase64": base64.b64encode(data).decode(),
            },
            "sheetName": sheet_name,
            "delimiter": delimiter,
            "matchHeader": "Reference",
            "valueHeader": "Order ID",
            "updates": updates or [{"key": "S-1", "value": "9007199254740993"}],
        }).encode(),
        ("--writeback",),
    )


@unittest.skipUnless(sys.platform == "linux", "Linux seccomp worker")
class WorkbookWritebackTests(unittest.TestCase):
    def test_patch_preserves_other_parts_and_formula_bytes(self):
        source = two_sheets(first=sheet('<c r="B2" s="1"/>'))
        status, result = writeback(source, sheet_name="Dépenses")
        self.assertEqual(status, 0, result)
        output = base64.b64decode(result["contentBase64"])
        self.assertEqual(result["updatedSha256"], hashlib.sha256(output).hexdigest())
        self.assertEqual(result["changes"], [
            {"coordinate": "B2", "key": "S-1", "previous": "", "value": "9007199254740993"},
        ])
        with zipfile.ZipFile(io.BytesIO(source)) as before, zipfile.ZipFile(io.BytesIO(output)) as after:
            self.assertEqual(before.namelist(), after.namelist())
            for name in before.namelist():
                if name not in ("xl/worksheets/sheet1.xml", "xl/workbook.xml"):
                    self.assertEqual(before.read(name), after.read(name))
            self.assertIn(b'fullCalcOnLoad="1" forceFullCalc="1"', after.read("xl/workbook.xml"))
            updated_sheet = after.read("xl/worksheets/sheet1.xml")
            self.assertIn(b'<c r="C2"><f>1+2</f><v>3</v></c>', updated_sheet)
            self.assertIn(b'r="B2" s="1" t="inlineStr"', updated_sheet)
            self.assertIn(b">9007199254740993</t>", updated_sheet)
        status, repeated = writeback(output, sheet_name="Dépenses")
        self.assertEqual(status, 0, repeated)
        self.assertEqual(result["updatedSha256"], repeated["updatedSha256"])

    def test_blank_sparse_cell_is_inserted_in_order(self):
        status, result = writeback(workbook(sheet("")))
        self.assertEqual(status, 0, result)
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result["contentBase64"]))) as output:
            xml = output.read("xl/worksheets/sheet1.xml")
            self.assertLess(xml.index(b'r="B2"'), xml.index(b'r="C2"'))

    def test_guards_changed_bytes_and_cells_that_cannot_be_owned(self):
        data = workbook(sheet(""))
        self.assertEqual(writeback(data, digest="0" * 64), (65, {"error": "writeback_stale_source"}))
        cases = [
            (sheet('<c r="B2"><f>42</f><v>42</v></c>'), "writeback_merged_or_formula_cell"),
            (sheet("", '<mergeCells><mergeCell ref="B2:B3"/></mergeCells>'), "writeback_merged_or_formula_cell"),
            (sheet("", '<sheetProtection sheet="1"/>'), "writeback_protected_sheet"),
            (sheet('<c r="B2"><v>42</v></c>'), "writeback_occupied_cell"),
        ]
        for original, reason in cases:
            with self.subTest(reason=reason):
                self.assertEqual(writeback(workbook(original)), (65, {"error": reason}))
        self.assertEqual(writeback(data, name="Shop.xlsm"), (65, {"error": "writeback_file_type"}))
        signed = workbook(sheet(""), extra={"_xmlsignatures/sig1.xml": "<Signature/>"})
        self.assertEqual(writeback(signed), (65, {"error": "writeback_signed_workbook"}))

    def test_chart_cache_is_invalidated_only_for_edited_references(self):
        chart = (
            '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
            '<c:chart><c:ser>'
            '<c:strRef><c:f>\'Ledger\'!$B$2:$B$3</c:f><c:strCache><c:ptCount val="0"/></c:strCache></c:strRef>'
            '<c:numRef><c:f>Ledger!$C$2</c:f><c:numCache><c:ptCount val="1"/></c:numCache></c:numRef>'
            '</c:ser></c:chart></c:chartSpace>'
        )
        book = workbook(sheet(""), extra={"xl/charts/chart1.xml": chart})
        status, result = writeback(book)
        self.assertEqual(status, 0, result)
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result["contentBase64"]))) as output:
            retained = output.read("xl/charts/chart1.xml").decode()
            self.assertEqual(retained, chart.replace('<c:strCache><c:ptCount val="0"/></c:strCache>', ""))

    def test_excel_calculated_table_output_is_protected(self):
        relationships = (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="t1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table"'
            ' Target="../tables/table1.xml"/></Relationships>'
        )
        table = (
            f'<table xmlns="{NS}" ref="A1:B2"><tableColumns count="2">'
            '<tableColumn id="1" name="Reference"/>'
            '<tableColumn id="2" name="Order ID"><calculatedColumnFormula>1+2</calculatedColumnFormula></tableColumn>'
            '</tableColumns></table>'
        )
        book = workbook(sheet(""), extra={
            "xl/worksheets/_rels/sheet1.xml.rels": relationships,
            "xl/tables/table1.xml": table,
        })
        self.assertEqual(writeback(book), (65, {"error": "writeback_merged_or_formula_cell"}))

    def test_csv_keeps_encoding_delimiters_quoting_and_multiline_fields(self):
        data = b'\xef\xbb\xbfReference;Order ID;Note\r\nS-1;"";"two\r\nlines"\r\n'
        status, result = writeback(data, name="Shop.csv")
        self.assertEqual(status, 0, result)
        self.assertEqual(base64.b64decode(result["contentBase64"]),
                         data.replace(b';"";', b';"9007199254740993";'))
        self.assertEqual(result["changes"][0]["coordinate"], "B2")

    def test_published_xlsx_text_allows_reviewed_status_changes(self):
        source = workbook(sheet(""))
        status, first = writeback(source, updates=[{"key": "S-1", "value": "Created"}])
        self.assertEqual(status, 0, first)
        published = base64.b64decode(first["contentBase64"])
        change = {"key": "S-1", "value": "Updated", "expectedPrevious": "Created"}
        self.assertEqual(writeback(published, updates=[{"key": "S-1", "value": "Updated"}]),
                         (65, {"error": "writeback_occupied_cell"}))
        status, second = writeback(published, updates=[change])
        self.assertEqual(status, 0, second)
        self.assertEqual(second["changes"], [
            {"coordinate": "B2", "key": "S-1", "previous": "Created", "value": "Updated"},
        ])
        changed = base64.b64decode(second["contentBase64"])
        self.assertEqual(writeback(changed, updates=[change]), (65, {"error": "writeback_previous_changed"}))
        status, third = writeback(changed, updates=[{"key": "S-1", "value": "Matched", "expectedPrevious": "Updated"}])
        self.assertEqual(status, 0, third)
        self.assertEqual(third["changes"][0]["previous"], "Updated")

    def test_racing_user_edit_rejects_all_reviewed_csv_updates(self):
        source = b'Reference;Order ID\nS-1;Created\nS-2;Changed by owner\n'
        updates = [
            {"key": "S-1", "value": "Matched", "expectedPrevious": "Created"},
            {"key": "S-2", "value": "Matched", "expectedPrevious": "Created"},
        ]
        self.assertEqual(writeback(source, name="Shop.csv", updates=updates),
                         (65, {"error": "writeback_previous_changed"}))
        self.assertEqual(writeback(source, name="Shop.csv", updates=[
            {"key": "S-1", "value": "Matched", "expectedPrevious": ""},
        ]), (65, {"error": "writeback_previous_changed"}))
        status, receipt = writeback(source.replace(b"Changed by owner", b"Created"), name="Shop.csv", updates=updates)
        self.assertEqual(status, 0, receipt)
        self.assertEqual(base64.b64decode(receipt["contentBase64"]),
                         b'Reference;Order ID\nS-1;Matched\nS-2;Matched\n')

    def test_xlsx_user_retyping_published_id_as_number_conflicts(self):
        source = workbook(sheet('<c r="B2"><v>123</v></c>'))
        self.assertEqual(writeback(source, updates=[
            {"key": "S-1", "value": "456", "expectedPrevious": "123"},
        ]), (65, {"error": "writeback_previous_changed"}))


if __name__ == "__main__":
    unittest.main()
