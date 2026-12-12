export type PosTender = { methodId: string; amount: number };
export type RegisterMethod = {
  id: string;
  label: string;
  kind: "cash" | "card" | "bank" | "digitalwallet";
};

export function manualTenderKind(value: string): RegisterMethod["kind"] | null {
  switch (value) {
    case "cash":
    case "card":
    case "bank":
    case "digitalwallet":
      return value;
    default:
      return null;
  }
}

/** Resolve the drawer change in minor units. Only cash can fund change. */
export function tenderBalance(
  total: number,
  scale: number,
  methods: readonly RegisterMethod[],
  tenders: readonly PosTender[],
) {
  const minor = (value: number) => {
    const raw = value * scale;
    const units = Math.round(raw);
    return Number.isSafeInteger(units) && Math.abs(raw - units) < 0.000001
      ? units
      : NaN;
  };
  const due = minor(total);
  if (!Number.isSafeInteger(scale) || scale < 1 || !(due > 0)) return null;
  let paid = 0;
  let nonCash = 0;
  const seen = new Set<string>();
  for (const { methodId, amount } of tenders) {
    const method = methods.find(({ id }) => id === methodId);
    const units = minor(amount);
    if (!method || seen.has(methodId) || !(units > 0)) return null;
    seen.add(methodId);
    paid += units;
    if (method.kind !== "cash") nonCash += units;
  }
  if (!Number.isSafeInteger(paid) || nonCash > due) return null;
  return {
    amount: paid / scale,
    change: Math.max(0, paid - due) / scale,
    remaining: Math.max(0, due - paid) / scale,
    external: nonCash > 0,
  };
}
