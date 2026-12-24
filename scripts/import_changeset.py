"""Bounded, side-effect-free comparison of server-selected evidence and records."""
from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from import_changeset_contract import ADAPTERS, Delta, Evidence, Group, Kind, Reason, digest
from import_changeset_evidence import normalize_item


NUMERIC = {"amount", "unitPrice", "quantity"}
COUPLED = NUMERIC | {"currency", "unit", "product"}
FIELDS = ADAPTERS["shop_sale"].fields


def key(value):
    return " ".join((value or "").casefold().split())


def coordinate(line):
    source = line["source"]
    return source["sha256"], source.get("sheet") or "", source["row"]


def identity(line):
    if line.get("issuer") and line.get("reference"):
        return key(line["shop"]), line["issuer"], line["reference"]
    return None


def day(line):
    return key(line["shop"]), line["start"], line["endExclusive"]


def group(lines, kind, reason, target=None, current=None, base=None, *, journal=False,
          proposed=None, extra=()):
    first = lines[0]
    incoming = proposed or first
    adapter = "journal" if journal else "shop_sale"
    refs = [Evidence(line["batchId"], line["itemId"], line["source"]["row"]) for line in lines]
    labels = [first["shop"], None if journal else first["product"], first["start"]]
    if first["precision"] == "period":
        labels.append("… " + str(date.fromisoformat(first["endExclusive"]) - timedelta(days=1)))
    fields = ADAPTERS[adapter].fields
    changes = [Delta(f, (current or {}).get(f), incoming.get(f), (base or {}).get(f)) for f in fields]
    holds = sorted(set(extra).union(*(line["holds"] for line in lines)))
    return Group(digest([adapter, [(r.batchId, r.itemId) for r in refs]]), kind, reason,
                 " · ".join(filter(None, labels)) or "—", changes, refs, target, adapter, holds).wire()


def differences(left, right):
    def value(line, field):
        raw = line.get(field)
        if raw is None:
            return None
        if field in NUMERIC:
            return Decimal(raw)
        return key(raw) if field in ("shop", "unit", "currency") else raw
    return {f for f in FIELDS if value(left, f) != value(right, f)}


def reconcile(line, record):
    """Accepted source and readback may differ after an explicit override."""
    current = record["current"]
    baseline = record.get("accepted")
    saved = record.get("readback")
    if baseline is None or saved is None:
        if not differences(line, current):
            return group([line], Kind.LINK, Reason.MATCH, record["id"], current)
        return group([line], Kind.CONFLICT, Reason.BASELINE, record["id"], current)
    incoming = differences(line, baseline)
    local = differences(current, saved)
    diverged = differences(line, current)
    if not incoming:
        kind, reason = Kind.UNCHANGED, Reason.LOCAL if local else Reason.MATCH
    elif not (incoming & diverged):
        kind, reason = Kind.LINK, Reason.MATCH
    elif (incoming & local & diverged) or (incoming & COUPLED and local & COUPLED):
        kind, reason = Kind.CONFLICT, Reason.BOTH
    elif incoming & {"product", "unit", "currency"}:
        kind, reason = Kind.CONFLICT, Reason.EVIDENCE
    else:
        kind, reason = Kind.UPDATE, Reason.SOURCE
    result = current if kind in (Kind.UNCHANGED, Kind.LINK) else line
    if kind == Kind.UPDATE:
        result = {f: line[f] if f in incoming else current.get(f) for f in FIELDS}
        if (not all(result.values()) or
                Decimal(result["quantity"]) * Decimal(result["unitPrice"]) != Decimal(result["amount"])):
            kind, reason = Kind.CONFLICT, Reason.BOTH
    return group([line], kind, reason, record["id"], current, baseline, proposed=result)


def record_view(record):
    facts = record["facts"]
    current = {**facts, "start": record["start"], "endExclusive": record["endExclusive"],
               "issuer": facts.get("saleLineIssuer"), "reference": facts.get("saleLineReference"),
               "source": record["source"]}
    view = {"current": current, "id": record["id"]}
    if record.get("baseline"):
        baseline = record["baseline"]
        # records.sql proves confirmation at the exact source revision separately.
        # Keep the hashed input unchanged when resolving its original field labels.
        if record.get("acceptedHistory") is True and "state" not in baseline:
            baseline = {**baseline, "state": "confirmed"}
        prior = normalize_item(baseline)
        if prior and not prior["holds"] and coordinate(prior) == coordinate(current):
            view["accepted"] = prior
            # Keep explicit readbacks separate for adapters that accept overrides.
            # Legacy history can prove the baseline only on complete agreement
            # with the exact source decision. Never assume a local edit was accepted.
            if record.get("readback"):
                view["readback"] = record["readback"]
            elif record.get("acceptedHistory") and not differences(prior, current):
                view["readback"] = current
    return view


def compare_sales(lines, records):
    by_key, by_place, possible = defaultdict(set), defaultdict(set), defaultdict(set)
    views = {}
    for raw in records:
        view = record_view(raw)
        row, target = view["current"], view["id"]
        views[target] = view
        by_place[coordinate(row)].add(target)
        if identity(row):
            by_key[identity(row)].add(target)
        possible[(day(row), key(row.get("product")))].add(target)

    incoming = defaultdict(list)
    periods = defaultdict(list)
    observations = defaultdict(set)
    for line in lines:
        if line["kind"] != "sale":
            continue
        if line["precision"] == "period":
            periods[key(line["shop"])].append((line["start"], line["endExclusive"]))
        stable = identity(line)
        # No stable line ID means a repeated observation could be a copy.
        observation = (day(line), key(line["product"]))
        observations[observation].add(stable)
        bucket = ("event", stable) if stable else ("observation", observation)
        incoming[bucket].append(line)

    coverage = {}
    for shop, windows in periods.items():
        starts, ends = [], []
        for start, end in sorted(windows):
            starts.append(start)
            ends.append(max(ends[-1], end) if ends else end)
        coverage[shop] = starts, ends

    for members in incoming.values():
        line = members[0]
        observation = (day(line), key(line["product"]))
        keys = observations[observation]
        if len(members) > 1 or (None in keys and len(keys) > 1):
            yield group(members, Kind.CONFLICT, Reason.DUPLICATE)
            continue
        if line["holds"]:
            yield group(members, Kind.HELD, Reason.EVIDENCE)
            continue
        starts, ends = coverage.get(key(line["shop"]), ([], []))
        index = bisect_right(starts, line["start"]) - 1
        if line["precision"] != "day" or (index >= 0 and line["start"] < ends[index]):
            yield group(members, Kind.HELD, Reason.OVERLAP)
            continue
        event = identity(line)
        matches = by_place[coordinate(line)] | by_key[event]
        suspects = possible[observation] - matches
        if (len(matches) > 1 or any(not event or not identity(views[i]["current"]) for i in suspects)
                or any(identity(views[i]["current"]) != event for i in matches)):
            yield group(members, Kind.CONFLICT, Reason.DUPLICATE)
        elif matches:
            yield reconcile(line, views[next(iter(matches))])
        else:
            yield group(members, Kind.ADD, Reason.NEW)


def journal_coordinate(line):
    """The document viewer exposes one CSV sheet, even for older bare references."""
    checksum, sheet, row = coordinate(line)
    source = line["source"]
    if source.get("rowBasis", "source_line") != "source_line":
        return checksum, None, row
    if (source.get("sheet") is None and not source.get("multiWorksheet")
            and (source.get("file") or "").lower().endswith(".csv")):
        sheet = "CSV"
    return checksum, sheet, row


def compare_journals(lines, journals, groups):
    """Only explicit reviewed spreadsheet bindings can nominate a journal."""
    by_day, by_id = defaultdict(list), defaultdict(list)
    for line in lines:
        by_day[day(line)].append(line)
    # Index the sheet once. A binding that spans several report dates must
    # still block every affected day, even when it appears last in the file.
    coordinates = defaultdict(list)
    for index, line in enumerate(lines):
        checksum, sheet, row = journal_coordinate(line)
        coordinates[(checksum, sheet)].append((row, index))
    for positions in coordinates.values():
        positions.sort()
    candidates, days = defaultdict(set), defaultdict(set)
    for journal in journals:
        target = journal["id"]
        by_id[target].append(journal)
        positions = coordinates[(journal["sha256"], journal["sheet"])]
        start = bisect_left(positions, (journal["first"],))
        end = bisect_right(positions, (journal["last"], len(lines)))
        for _, index in positions[start:end]:
            report = day(lines[index])
            candidates[report].add(target)
            days[target].add(report)
    blocked = {(r["batchId"], r["itemId"]) for g in groups
               if g["kind"] in (Kind.CONFLICT, Kind.HELD) for r in g["sources"]}
    for members in by_day.values():
        sales = [x for x in members if x["kind"] == "sale"]
        controls = [x for x in members if x["kind"] == "control"]
        def covered(entry, line):
            checksum, sheet, row = journal_coordinate(line)
            return (checksum == entry["sha256"] and sheet == entry["sheet"]
                    and entry["first"] <= row <= entry["last"])
        matches = [by_id[target] for target in candidates[day(members[0])]]
        if not matches and not controls:
            continue
        if len(matches) > 1 or len(controls) > 1:
            # A matching date is a review question, never evidence of a second
            # sale. Compare each actual control with its own source line sum.
            question = group(members, Kind.CONFLICT, Reason.DUPLICATE, journal=True,
                             proposed={**members[0], "amount": None})
            if len(controls) > 1:
                question["reports"] = [
                    {"batchId": x["batchId"], "itemId": x["itemId"], "row": x["source"]["row"],
                     "header": x["headerRow"], "amount": x["amount"], "computed": x["computedAmount"],
                     "currency": x["currency"], "holds": x["holds"]} for x in controls
                ]
            yield question
            continue
        ref = (controls or members)[0]
        if (not matches or not sales or ref["precision"] != "day" or
                any(x["holds"] or (x["batchId"], x["itemId"]) in blocked
                    or x["currency"] != ref["currency"] for x in members)):
            yield group(members, Kind.HELD, Reason.EVIDENCE, journal=True, extra=["unverified_coverage"])
            continue
        links = matches[0]
        entry = links[0]
        total = sum(Decimal(x["amount"]) for x in sales)
        proposal = {**ref, "amount": format(total, "f")}
        if (any(not any(covered(e, x) for e in links) for x in members)
                or len(days[entry["id"]]) != 1
                or entry.get("date") != ref["start"] or entry.get("currency") != ref["currency"]
                or entry.get("state") not in ("posted", "draft") or not entry.get("amount")
                or (controls and Decimal(ref["amount"]) != total)):
            yield group(members, Kind.HELD, Reason.EVIDENCE, journal=True, proposed=proposal,
                        extra=["unverified_coverage"])
        elif Decimal(entry["amount"]) == total:
            yield group(members, Kind.LINK, Reason.JOURNAL, entry["id"], entry,
                        journal=True, proposed=proposal)
        else:
            yield group(members, Kind.CONFLICT, Reason.MISMATCH, entry["id"], entry,
                        journal=True, proposed=proposal)


def preview(payload):
    if payload["version"] != 1 or any(
            row["companyId"] != payload["companyId"]
            for name in ("items", "records", "journals") for row in payload[name]):
        raise ValueError("invalid scope or version")
    # Database iteration and workbook extraction order are not business changes.
    payload = {**payload,
               "items": sorted(payload["items"], key=lambda item: (
                   int(item.get("batchId", 0)), int(item.get("itemId", 0)), digest(item))),
               "records": sorted(payload["records"], key=digest),
               "journals": sorted(payload["journals"], key=digest)}
    lines = [fact for item in payload["items"] if (fact := normalize_item(item))]
    groups = list(compare_sales(lines, payload["records"]))
    groups.extend(list(compare_journals(lines, payload["journals"], groups)))
    return {"version": 1, "taskId": payload["taskId"], "companyId": payload["companyId"],
            "revision": digest([payload, groups]), "groups": groups}


if __name__ == "__main__":
    json.dump(preview(json.load(sys.stdin)), sys.stdout, separators=(",", ":"), allow_nan=False)
