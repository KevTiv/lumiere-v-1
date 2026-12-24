"""Private v1 preview wire types. There is deliberately no command dispatcher here."""
from dataclasses import asdict, dataclass
from enum import Enum
from hashlib import sha256
import json
import re
from typing import Literal


class Kind(str, Enum):
    ADD = "add"
    UPDATE = "update"
    LINK = "link"
    CONFLICT = "conflict"
    UNCHANGED = "unchanged"
    HELD = "held"


class Reason(str, Enum):
    NEW = "new_fact"
    MATCH = "prior_match"
    SOURCE = "source_changed"
    LOCAL = "local_edit"
    BOTH = "concurrent_edit"
    DUPLICATE = "possible_duplicate"
    BASELINE = "missing_baseline"
    EVIDENCE = "needs_evidence"
    OVERLAP = "period_overlap"
    JOURNAL = "journal_match"
    MISMATCH = "journal_mismatch"


@dataclass(frozen=True)
class Adapter:
    module: str
    operations: frozenset[Kind]
    fields: tuple[str, ...]


READ_ONLY = frozenset({Kind.CONFLICT, Kind.HELD, Kind.UNCHANGED})
ADAPTERS = {
    "shop_sale": Adapter("sales", READ_ONLY | {Kind.ADD, Kind.UPDATE, Kind.LINK},
                         ("shop", "product", "start", "endExclusive", "quantity",
                          "unitPrice", "amount", "unit", "currency")),
    "journal": Adapter("accounting", READ_ONLY | {Kind.LINK},
                       ("shop", "start", "endExclusive", "amount", "currency")),
}


def digest(value: object) -> str:
    payload = json.dumps(value, separators=(",", ":"), sort_keys=True, allow_nan=False)
    return sha256(payload.encode()).hexdigest()


@dataclass(frozen=True)
class Evidence:
    batchId: str
    itemId: str
    row: int


@dataclass(frozen=True)
class Delta:
    field: str
    before: str | None
    after: str | None
    base: str | None


@dataclass(frozen=True)
class Group:
    id: str
    kind: Kind
    reason: Reason
    record: str
    changes: list[Delta]
    sources: list[Evidence]
    targetId: str | None
    adapter: Literal["shop_sale", "journal"]
    holds: list[str]

    def wire(self) -> dict:
        validate_operation(self.adapter, self.kind, [d.field for d in self.changes])
        return asdict(self)


def validate_operation(adapter: str, kind: str, fields: list[str]) -> None:
    spec = ADAPTERS.get(adapter)
    if not spec or Kind(kind) not in spec.operations or set(fields).difference(spec.fields):
        raise ValueError("unsupported operation")


@dataclass(frozen=True)
class Revision:
    version: int
    organization: str
    company: str
    creator: str
    task: str
    revision: str

    def require(self, current: "Revision") -> None:
        if self.version != 1 or self != current or not re.fullmatch("[a-f0-9]{64}", self.revision):
            raise ValueError("incompatible or stale changeset")


@dataclass(frozen=True)
class Approval:
    expected: Revision
    approver: str
    selection: str
    grantRevision: int

    def require(self, current: Revision, selection: str, grant: int) -> None:
        self.expected.require(current)
        if not self.approver or self.grantRevision != grant or grant < 1:
            raise ValueError("invalid review grant")
        if selection != self.selection or not re.fullmatch("[a-f0-9]{64}", selection):
            raise ValueError("selection changed")


@dataclass(frozen=True)
class Receipt:
    approval: Approval
    executor: str
    requestKey: str
    operationId: str
    targetId: str
    readback: str
    verifiedAt: str
