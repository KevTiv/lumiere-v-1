"""Verify one frozen POS working set. See reconcile.md for trust boundaries."""

import argparse
import json
import re
from collections import Counter
from datetime import datetime
from decimal import Decimal
from pathlib import Path

ROOT = "pos_order"
TABLES = (ROOT, "pos_order_line", "pos_payment")
MAX_BYTES = 32 * 1024 * 1024


class Mismatch(Exception):
    """The frozen snapshots contradict the fixture."""


class Moving(Exception):
    """A fence or snapshot marker changed during the capture."""


def require(ok: bool, code: str) -> None:
    if not ok:
        raise Mismatch(code)


def number(n: int) -> int:
    if type(n) is not int or not 0 < n < 2**64:
        raise ValueError("invalid identifier or sequence")
    return n


def checksum(value: str) -> str:
    if not re.fullmatch("[0-9a-f]{64}", value):
        raise ValueError("invalid checksum")
    return value


def same(left, right) -> bool:
    # Python otherwise treats true and 1 as equal, including nested values.
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(same(v, right[k]) for k, v in left.items())
    if isinstance(left, list):
        return len(left) == len(right) and all(same(a, b) for a, b in zip(left, right))
    return left == right


def indexed(rows: list, key) -> dict:
    if not isinstance(rows, list):
        raise ValueError("rows must be an array")
    result = {}
    for row in rows:
        identity = key(row)
        require(identity not in result, "duplicate_key")
        result[identity] = row
    return result


def flatten(tables: dict, org: int) -> dict:
    require(set(tables) == set(TABLES), "unknown_or_missing_table")
    result = {}
    for table in TABLES:
        for pk, row in indexed(tables[table], lambda r: number(r["id"])).items():
            require(number(row["organization_id"]) == org, "organization_scope")
            result[table, pk] = row
    return result


def change_key(change: dict) -> tuple:
    identity = change["row_identity_json"]
    require(set(identity) == {"id"} and change["change_kind"] == "upsert", "change")
    return change["table_name"], number(identity["id"])


def check_transfer(proof: dict, cold: dict, order: dict, expected_checksum: str) -> None:
    require(proof["resource"] == ROOT, "transfer_resource")
    require(number(proof["organization_id"]) == order["organization_id"], "transfer_scope")
    require(number(proof["archive_version"]) == number(order["archive_version"]), "version")
    require(proof["stdb_finalized_at"] is not None, "unfinalized")
    start = datetime.fromisoformat(proof["pg_transferred_at"])
    end = datetime.fromisoformat(proof["stdb_finalized_at"])
    require(start.tzinfo and end.tzinfo and end >= start, "unfinalized")
    require(checksum(proof["payload_checksum"]) == checksum(expected_checksum), "checksum")
    require(same(cold, {**order, "payload_checksum": expected_checksum}), "cold_image")


def verify(oracle: dict, pg: dict, capture: dict) -> dict:
    marker = oracle["marker"]
    if not same(marker, capture["before"]) or not same(marker, capture["after"]):
        raise Moving()
    org = number(marker["organization_id"])
    watermark = number(marker["watermark"])
    number(marker["placement_generation"])
    checksum(marker["commit_checksum"])
    for field in ("policy_version", "contract_version", "fence_id"):
        if not isinstance(marker[field], str) or not marker[field].strip():
            raise ValueError("missing marker")
    if marker["fenced"] is not True:
        raise Moving()
    for field in ("organization_id", "watermark", "commit_checksum"):
        if not same(pg[field], marker[field]):
            raise Moving()

    expected = flatten(oracle["rows"], org)
    durable = flatten(pg["rows"], org)
    hot = flatten(capture["rows"], org)
    require(bool(expected) and same(expected, durable), "durable_rows")
    require(hot.keys() <= expected.keys(), "unexpected_hot_key")
    changes = indexed(pg["changes"], change_key)
    sequences = indexed(oracle["changes"], change_key)
    require(expected.keys() == changes.keys() == sequences.keys(), "change_coverage")

    transfers = indexed(pg["transfers"], lambda t: number(t["row_id"]))
    cold = indexed(pg["cold"], lambda t: number(t["id"]))
    archived = indexed(oracle["archived"], lambda t: number(t["id"]))
    require(archived.keys() == transfers.keys() == cold.keys(), "transfer_coverage")
    for pk, fixture in archived.items():
        require((ROOT, pk) in expected, "unknown_archive")
        check_transfer(transfers[pk], cold[pk], expected[ROOT, pk], fixture["payload_checksum"])

    counts = {table: Counter(expected=0, resident=0, archived=0) for table in TABLES}
    for key, row in expected.items():
        table, pk = key
        sequence = number(changes[key]["commit_sequence"])
        require(sequence == number(sequences[key]["commit_sequence"]) <= watermark, "sequence")
        root_id = pk if table == ROOT else number(row["order_id"])
        require((ROOT, root_id) in expected, "orphan")
        company = number(expected[ROOT, root_id]["company_id"])
        require(number(row.get("company_id", company)) == company, "company_scope")
        counts[table]["expected"] += 1
        if root_id in archived:
            require(key not in hot, "partially_archived")
            counts[table]["archived"] += 1
        else:
            require(key in hot and same(row, hot[key]), "resident_image")
            counts[table]["resident"] += 1
    return counts


def unique_object(pairs: list) -> dict:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate JSON field")
    return obj


def reject_constant(_):
    raise ValueError("nonfinite number")


def read(path: Path) -> dict:
    with path.open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("fixture too large")
    return json.loads(data, parse_float=Decimal, parse_constant=reject_constant,
                      object_pairs_hook=unique_object)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("oracle", "postgres", "capture"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        counts = verify(read(args.oracle), read(args.postgres), read(args.capture))
    except Moving:
        print(json.dumps({"result": "inconclusive"}))
        return 2
    except Mismatch as error:
        print(json.dumps({"result": "mismatch", "reason": str(error)}))
        return 1
    except (OSError, ValueError, TypeError, KeyError, RecursionError, OverflowError):
        print(json.dumps({"result": "invalid_input"}))
        return 3
    print(json.dumps({"result": "match", "tables": counts}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
