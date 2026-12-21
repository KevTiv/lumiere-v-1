const listQueryKeys = new Set(["tab", "filter", "period", "periodTimeZone", "ownerQueue", "kpi", "listSort"]);

/** Accept list state only from the same module and tab as the record's return link. */
export function validRecordListRoute(value: string | null, fallback: string): string | undefined {
  if (!value || value.length > 16_384 || /[\\\s]/.test(value)) return undefined;

  const [listPath, defaultQuery] = fallback.split("?");
  const [path, query, extra] = value.split("?");
  if (path !== listPath || !query || extra !== undefined || value.includes("#")) return undefined;

  const params = new URLSearchParams(query);
  const expectedTab = new URLSearchParams(defaultQuery).get("tab");
  if (params.getAll("tab").length !== 1 || params.get("tab") !== expectedTab) return undefined;

  for (const key of params.keys()) {
    if (!listQueryKeys.has(key)) return undefined;
    if (key === "listSort" && (params.getAll(key).length !== 1 ||
      !/^[a-zA-Z_][\w.]{0,80}\.(asc|desc)$/.test(params.get(key)!))) return undefined;
    if (key === "kpi" && (listPath !== "/sales" || expectedTab !== "orders" ||
      params.getAll(key).length !== 1 || !/^[1-9]\d{0,19}\.[1-9]\d{0,19}\.[a-zA-Z]{1,32}$/.test(params.get(key)!))) return undefined;
  }
  return `${listPath}?${params.toString()}`;
}

export function recordListRoute(value: string | null, fallback: string): string {
  return validRecordListRoute(value, fallback) ?? fallback;
}

export function recordHrefWithListRoute(href: string, returnHref?: string): string {
  if (!returnHref) return href;
  const separator = href.includes("?") ? "&" : "?";
  return `${href}${separator}${new URLSearchParams({ returnTo: returnHref })}`;
}

export function listRouteFromQuery(fallback: string, query: string): string {
  const params = new URLSearchParams(query);
  for (const key of new Set(params.keys())) {
    if (!listQueryKeys.has(key)) params.delete(key);
  }
  return recordListRoute(`${fallback.split("?")[0]}?${params.toString()}`, fallback);
}

/** Carry only a validated list and the originating order. Never accept a redirect URL. */
export function orderDocumentHref(href: string, pathname: string, list: string | null) {
  const match = /^\/(sales|purchasing)\/orders\/([1-9]\d{0,19})$/.exec(pathname);
  if (!match || !/^\/accounting\/invoices\/[1-9]\d{0,19}$/.test(href)) return href;
  const query = new URLSearchParams({ fromOrder: match[1] + "." + match[2] });
  const validated = validRecordListRoute(list, "/" + match[1] + "?tab=orders");
  if (validated) query.set("returnTo", validated);
  return href + "?" + query;
}

/** Call with the order linked by the loaded document, never an ID supplied by the URL. */
export function linkedOrderHref(
  module: "sales" | "purchasing",
  orderId: string,
  moveId: string,
  params: Pick<URLSearchParams, "get" | "getAll">,
) {
  const href = "/" + module + "/orders/" + orderId;
  if (params.getAll("fromOrder").length !== 1 || params.get("fromOrder") !== module + "." + orderId) return href;
  const kind = module === "sales" ? "invoice" : "bill";
  const query = new URLSearchParams({ tab: "handoffs", relatedRecord: kind + ":" + moveId });
  const list = validRecordListRoute(params.get("returnTo"), "/" + module + "?tab=orders");
  if (list) query.set("returnTo", list);
  return href + "?" + query;
}
