"""Company vocabulary is injected by the API, never read from a file or recipe."""
import base64
import hashlib
import json
import sys
import unittest

from test_import_task_prepare import daily_shop_report, module
from test_shop_sales_workbook_acceptance import PRODUCT_HEADERS, csv_source, product_sale, shop_workbook, source_file, worksheet


def entry(term="Poulet entier", label="Whole chicken", product_id="41", **codes):
    return {"term": term, "productId": product_id, "label": label, **codes}


def snapshot(*entries, company="4097", revision=3):
    return {"version": 1, "organizationId": "100", "companyId": company, "revision": revision,
            "entries": list(entries)}


def prepare(*files, vocabulary=None, **options):
    if vocabulary is not None:
        options["productVocabulary"] = vocabulary
    return module.prepare({"mode": "prepare_import", "files": list(files), **options})


def sales(name, *rows):
    return csv_source(name, PRODUCT_HEADERS, rows)


def items(result):
    return [item for batch in result["datasets"] for item in batch["items"]]


class ProductVocabularyTests(unittest.TestCase):
    def test_multilingual_reference_pairs(self):
        # The same reference and facts are required independently of product wording.
        vocab = snapshot(entry(), entry("Inkoko yose"),
                         entry("Inkoko yose 1 kg", "Whole chicken 1 kg", "42", sku="CHKN1"))
        canonical = product_sale("0001", "Whole chicken")
        french = product_sale("0001", "Poulet entier")
        cases = [
            ("French", canonical, french),
            ("spacing", canonical, product_sale("0001", "POULET   ENTIER")),
            ("Kinyarwanda", canonical, product_sale("0001", "Inkoko yose")),
            ("pack", product_sale("0001", "Whole chicken 1 kg", sku="CHKN1"),
             product_sale("0001", "Inkoko yose 1 kg", sku="CHKN1")),
        ]
        for description, left, right in cases:
            with self.subTest(case=description):
                files = [sales("register.csv", left), sales("export.csv", right)]
                before = prepare(*files)
                self.assertEqual(before["coverage"]["reconciliation"][0]["status"], "conflicting_version")
                after = prepare(*files, vocabulary=vocab)
                self.assertEqual(prepare(*files, vocabulary=vocab), after)
                group, = after["coverage"]["reconciliation"]
                self.assertEqual(group["status"], "same_record")
                self.assertEqual(group["productEvidence"],
                                 {"kind": "reviewed_alias", "value": left[2], "labels": [left[2], right[2]]})
                self.assertEqual(after["coverage"]["shopSalesTotals"], [{"rows": 1, "currency": "RWF", "amount": "20"}])
                retained, evidence = items(after)
                self.assertEqual(retained["productVocabulary"]["productId"], "42" if description == "pack" else "41")
                self.assertEqual(retained["productVocabulary"]["revision"], 3)
                self.assertEqual(retained["productVocabulary"]["terms"], [" ".join(right[2].split()).capitalize()])
                self.assertNotIn("productVocabulary", evidence)
                self.assertNotIn("observation_kind", evidence["proposed"])
                self.assertEqual(json.loads(evidence["proposed"]["source_cells"]), right)

        distinct = prepare(sales("register.csv", canonical, product_sale("0002", "Poulet entier")), vocabulary=vocab)
        self.assertEqual(distinct["coverage"]["reconciliation"], [])
        self.assertEqual(distinct["coverage"]["shopSalesTotals"], [{"rows": 2, "currency": "RWF", "amount": "40"}])
        first, second = items(distinct)
        self.assertNotIn("productVocabulary", first)
        self.assertEqual(second["proposed"]["product_label"], "Whole chicken")
        self.assertEqual(next(field["sourceValue"] for field in second["fields"] if field["key"] == "product_label"),
                         "Poulet entier")

    def test_unresolved_or_conflicting_pairs_stay_in_review(self):
        canonical = product_sale("0001", "Whole chicken")
        french = product_sale("0001", "Poulet entier")
        vocab = snapshot(entry())
        cases = [
            ("ambiguous", canonical, french, snapshot(entry(), entry("POULET entier", "Half chicken", "42"))),
            ("typo", canonical, product_sale("0001", "Whole chikcen"), vocab),
            ("SKU", product_sale("0001", "Whole chicken", sku="A"), product_sale("0001", "Poulet entier", sku="B"),
             snapshot(entry(sku="B"))),
            ("price", canonical, product_sale("0001", "Poulet entier", price="11", amount="22"), vocab),
            ("unit", canonical, product_sale("0001", "Poulet entier", unit="kg"), vocab),
            ("pack", product_sale("0001", "Whole chicken 2 kg"), product_sale("0001", "Inkoko yose 1 kg"),
             snapshot(entry("Inkoko yose 1 kg", "Whole chicken 1 kg"))),
            ("cut", canonical, product_sale("0001", "Demi poulet"), snapshot(entry("Demi poulet"))),
            # Scoping happens in the API. Another company's snapshot has no such term.
            ("other company", canonical, french, snapshot(company="4098")),
            ("other field", product_sale("0001", "Whole chicken", unit="Poulet entier"),
             product_sale("0001", "Poulet", unit="Poulet entier"), vocab),
            ("extra qualifier", canonical, product_sale("0001", "Poulet entier mariné"), vocab),
            ("peer code", product_sale("0001", "Whole chicken", barcode="4321"), french, snapshot(entry(barcode="1234"))),
        ]
        for description, left, right, vocabulary in cases:
            with self.subTest(case=description):
                result = prepare(sales("register.csv", left), sales("export.csv", right), vocabulary=vocabulary)
                group, = result["coverage"]["reconciliation"]
                self.assertEqual(group["status"], "conflicting_version")
                self.assertNotIn("retainedSource", group)
                self.assertNotIn("shopSalesTotals", result["coverage"])
                self.assertTrue(all("observation_kind" not in row["proposed"] for row in items(result)))
                self.assertEqual([json.loads(item["proposed"]["source_cells"]) for item in items(result)], [left, right])

    def test_all_terms_bound_to_the_retained_row_and_receipt(self):
        file = sales("sales.csv", *(product_sale("0001", name) for name in
                                     ("WHOLE CHICKEN", "Poulet entier", "Inkoko yose")))
        vocab = snapshot(entry(), entry("Inkoko yose"))
        result = prepare(file, vocabulary=vocab)
        retained, *_ = items(result)
        self.assertEqual(retained["productVocabulary"],
                         {"productId": "41", "revision": 3, "terms": ["Inkoko yose", "Poulet entier"]})
        self.assertEqual(retained["proposed"]["product_label"], "Whole chicken")
        other = prepare(file, vocabulary={**vocab, "revision": 4})
        self.assertNotEqual(result["preparationReceipt"]["optionsSha256"], other["preparationReceipt"]["optionsSha256"])
        self.assertNotEqual(result["preparationReceipt"]["outputSha256"], other["preparationReceipt"]["outputSha256"])

    def test_no_alias_chaining_or_unverified_identifiers(self):
        vocab = snapshot(entry("A", "B", "40"), entry("B", "C", "42"), entry("Demi poulet", sku="SKU", barcode="01"),
                         entry("Poulet entier 2 kg", "Whole chicken 1 kg", "43"),
                         entry("Poulet entier", "Whole chicken", sku="SKU", barcode="01"))
        for label, code in [("A", {}), ("B", {}), ("Demi poulet", {}), ("Poulet entier 2 kg", {}),
                            ("Poulet entier", {"barcode": "1"}), ("Poulet entier", {"sku": "OTHER"})]:
            with self.subTest(label=label, code=code):
                result = prepare(sales("shop.csv", product_sale("1", label, **code)), vocabulary=vocab)
                item, = items(result)
                self.assertIsNone(item["proposed"]["product_label"])
                self.assertNotIn("productVocabulary", item)
                self.assertNotIn("shopSalesTotals", result["coverage"])

    def test_unicode_and_field_boundaries(self):
        vocab = snapshot(entry("Poulet épicé", "Spiced chicken"))
        file = sales("shop.csv", product_sale("1", "POULET  E\u0301PICE\u0301"), product_sale("2", "Poulet epice"),
                     product_sale("3", "Poulet épicé extra"), product_sale("4", "Eggs", unit="Poulet épicé"))
        first, second, third, fourth = items(prepare(file, vocabulary=vocab))
        self.assertEqual(first["proposed"]["product_label"], "Spiced chicken")
        self.assertEqual(first["productVocabulary"]["terms"], ["Poulet épicé"])
        self.assertEqual([it["proposed"]["product_label"] for it in (second, third, fourth)],
                         ["Poulet epice", "Poulet épicé extra", "Eggs"])
        self.assertEqual(fourth["proposed"]["source_unit"], "Poulet épicé")
        self.assertTrue(all("productVocabulary" not in it for it in (second, third, fourth)))

    def test_section_disagreement_requires_review_and_source_identity_stays_literal(self):
        file = sales("shop.csv", product_sale("1", "Poulet entier"))
        section = {"key": "sales", "headerRecord": 1, "firstRecord": 2, "lastRecord": 2,
                   "targetEntity": "source_observation", "expectedHeaders": PRODUCT_HEADERS,
                   "aliases": [{"field": "product_label", "from": "Poulet entier", "to": "Chicken"}]}
        options = {"version": 1, "files": [{"fileName": file["fileName"], "sections": [section],
                    "sourceSha256": hashlib.sha256(base64.b64decode(file["contentBase64"])).hexdigest()}]}
        legacy, = items(prepare(file, preparation=options))
        self.assertEqual(legacy["proposed"]["product_label"], "Chicken")
        held, = items(prepare(file, vocabulary=snapshot(entry()), preparation=options))
        self.assertIn("disagree", held["issue"])
        self.assertIsNone(held["proposed"]["product_label"])
        del section["aliases"]
        section.update({"identityNamespace": "products", "identityFields": ["product_label"]})
        unchanged, = items(prepare(file, vocabulary=snapshot(entry()), preparation=options))
        self.assertEqual(unchanged["proposed"]["product_label"], "Poulet entier")
        self.assertNotIn("productVocabulary", unchanged)

    def test_source_code_rules_cannot_override_catalog_identity(self):
        file = sales("shop.csv", product_sale("1", "Poulet entier", sku="001"))
        section = {"key": "sales", "headerRecord": 1, "firstRecord": 2, "lastRecord": 2,
                   "targetEntity": "source_observation", "expectedHeaders": PRODUCT_HEADERS,
                   "aliases": [{"field": "internal_reference", "from": "001", "to": "1"}]}
        options = {"version": 1, "files": [{"fileName": file["fileName"], "sections": [section],
                    "sourceSha256": hashlib.sha256(base64.b64decode(file["contentBase64"])).hexdigest()}]}
        for sku in ["001", "1"]:
            with self.subTest(sku=sku):
                result = prepare(file, vocabulary=snapshot(entry(sku=sku)), preparation=options)
                item, = items(result)
                self.assertIsNone(item["proposed"]["product_label"])
                self.assertNotIn("productVocabulary", item)
                self.assertNotIn("shopSalesTotals", result["coverage"])

    def test_rejects_malformed_snapshot_or_recipe_injection(self):
        file = sales("shop.csv", product_sale("1", "Poulet entier"))
        vocab = snapshot(entry())
        for wrong in [snapshot(*([entry()] * 101)), snapshot(entry("x" * 161)), snapshot(entry("unknown")),
                      snapshot(entry(product_id="18446744073709551616")), snapshot(entry(product_id="0")),
                      snapshot(entry(term="\n")), snapshot(entry(unsupported=True)), snapshot(company=""),
                      snapshot(revision=True), {**vocab, "version": 2}, {**vocab, "organizationId": 10}]:
            with self.subTest(snapshot=wrong), self.assertRaises(module.PreparationError):
                prepare(file, vocabulary=wrong)
        with self.assertRaises(module.PreparationError):
            prepare(file, vocabulary=vocab, mode="inspect_only")
        with self.assertRaises(module.PreparationError):
            prepare(file, preparation={"version": 1, "files": [], "productVocabulary": vocab})

    def test_audit_layout_proposes_labels_only_for_historical_sales(self):
        rows = daily_shop_report()
        file = csv_source("KIMIRONKO.csv", rows[0], rows[1:])
        result = prepare(file, vocabulary=snapshot(entry("INKOKO")))
        applied = [row for row in items(result) if "productVocabulary" in row]
        self.assertEqual(len(applied), 1)
        self.assertEqual(applied[0]["proposed"]["observation_kind"], "historical_shop_sale")
        self.assertEqual(applied[0]["proposed"]["product_label"], "Whole chicken")

    @unittest.skipUnless(sys.platform == "linux", "Linux workbook worker")
    def test_workbook_and_csv_reconcile_approved_label(self):
        data = shop_workbook(worksheet([(1, PRODUCT_HEADERS), (2, product_sale("1", "Inkoko yose"))]),
                             worksheet([(1, PRODUCT_HEADERS), (2, product_sale("2", "Banana"))]))
        csv = sales("export.csv", product_sale("1", "Whole chicken"))
        result = prepare(source_file("sales.xlsx", data), csv, vocabulary=snapshot(entry("Inkoko yose")),
                         autoSelectWorksheets=True)
        group, = result["coverage"]["reconciliation"]
        self.assertEqual(group["status"], "same_record")
        self.assertEqual(group["retainedSource"]["rowStart"], 2)
        retained, = [item for item in items(result) if "productVocabulary" in item]
        self.assertEqual(retained["productVocabulary"]["terms"], ["Inkoko yose"])
        self.assertEqual(retained["proposed"]["product_label"], "Whole chicken")
