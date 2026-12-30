"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  aiChatMessagesQueryKey,
  aiChatSessionsQueryKey,
} from "@lumiere/query-hooks/hooks/ai-memory";
import { WhatsAppReviewReminder } from "../../../components/whatsapp-review-reminder";
import { WarehouseCountReviews } from "./warehouse-count-reviews";
import { ReviewedCountPosting } from "./reviewed-count-posting";
import { useTranslation } from "@lumiere/i18n";
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex";
import { useWarehouseSyncTransport } from "@lumiere/query-hooks/hooks/inventory";
import { Button } from "@lumiere/ui/components/button";
import { Input } from "@lumiere/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select";
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager";
import { useRBAC } from "@lumiere/ui/lib/rbac-context";
import { watchOfflineRevocation } from "../../../lib/offline-lifecycle";
import {
  discardWarehouseOutboxItem,
  enqueueWarehouseOutboxItem,
  getOrCreateDeviceId,
  quarantineLegacyWarehouseOutbox,
  readWarehouseOutbox,
  syncWarehouseOutboxItem,
  type WarehouseOutboxItem,
  type WarehouseOutboxOpType,
  type WarehouseOutboxScope,
} from "../../../lib/warehouse-sync-outbox";
import {
  canSyncObservation,
  prepareObservation,
  productChoices,
  sessionChoices,
  warehouseChoices,
  type WarehouseSources,
} from "./warehouse-offline-model";
import { ValidatedForm } from "@lumiere/ui/components/validated-form";

interface Props extends WarehouseSources {
  actorIdentity: string;
  allowCapture: boolean;
}

export function WarehouseOfflinePanel(props: Props) {
  const { t } = useTranslation();
  const { checkPermission, permissionsReady, currentUser } = useRBAC();
  const search = useSearchParams();
  const sessionKey = search.get("assistantThread");
  const messageId = search.get("assistantMessage");
  const origin =
    search.get("countOrigin") === "chat" &&
    search.get("assistantCompany") === String(props.companyId) &&
    sessionKey &&
    /^[A-Za-z0-9_-]{1,150}$/.test(sessionKey) &&
    messageId &&
    /^[1-9][0-9]{0,19}$/.test(messageId)
      ? { sessionKey, messageId }
      : undefined;
  const actor = identityHex(props.actorIdentity);
  const canReview =
    checkPermission("stock_cycle_count", "write").allowed &&
    checkPermission("stock_picking", "write").allowed;
  const scan = checkPermission("barcode_scan", "create").allowed;
  const count =
    checkPermission("stock_count_sheet", "create").allowed &&
    [
      "stock_cycle_count",
      "product",
      "stock_location",
      "stock_quant",
      "uom",
    ].every((resource) => checkPermission(resource, "read").allowed);
  if (
    !actor ||
    !props.allowCapture ||
    !permissionsReady ||
    !currentUser ||
    (!scan && !count && !canReview) ||
    !checkPermission("warehouse", "read").allowed ||
    !checkPermission("warehouse_sync_intent", "read").allowed
  ) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("inventory.warehouseWorkspace.scopeChanged")}
      </p>
    );
  }
  // Never reuse a previous user's rows, inputs or pending callbacks across access changes.
  return (
    <div
      className="space-y-4"
      key={[actor, props.organizationId, props.companyId].join(":")}
    >
      {canReview && (
        <WarehouseCountReviews
          actorIdentity={actor}
          organizationId={props.organizationId}
          companyId={props.companyId}
        />
      )}
      {(scan || count) && (
        <ScopedCapture
          key={[scan, count, origin?.sessionKey, origin?.messageId].join(":")}
          origin={origin}
          {...props}
          actorIdentity={actor}
          scan={scan}
          count={count}
        />
      )}
    </div>
  );
}

function Picker({
  label,
  options,
  value,
  select,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  value: string;
  select: (next: string) => void;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={select} disabled={!options.length}>
        <SelectTrigger aria-label={label} className="w-full">
          <SelectValue placeholder={label} />
        </SelectTrigger>
        <SelectContent>
          {options.map((row) => (
            <SelectItem key={row.value} value={row.value}>
              {row.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ScopedCapture(
  props: Props & {
    scan: boolean;
    count: boolean;
    origin?: { sessionKey: string; messageId: string };
  },
) {
  const { organizationId, companyId, actorIdentity, scan, count, origin } =
    props;
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [requestReview, setRequestReview] = useState(false);
  const [returnToChat, setReturnToChat] = useState(false);
  const transport = useWarehouseSyncTransport(
    organizationId,
    companyId,
    actorIdentity,
  );
  const [scope, setScope] = useState<WarehouseOutboxScope>();
  const [items, setItems] = useState<WarehouseOutboxItem[]>([]);
  const [legacy, setLegacy] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<"storage" | "sync" | "invalid">();
  const [saved, setSaved] = useState(false);
  const [discard, setDiscard] = useState("");
  const [site, setSite] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [productId, setProductId] = useState("");
  const [opType, setType] = useState<WarehouseOutboxOpType>(
    scan && !(count && origin) ? "barcode_scan" : "cycle_count_line",
  );
  const [value, setValue] = useState("");
  const active = useRef<AbortController | null>(null);
  const working = useRef(false);
  const permitted = useMemo(
    () =>
      items.filter((item) => (item.opType === "barcode_scan" ? scan : count)),
    [items, scan, count],
  );
  const pager = usePagedRows(permitted, items, 7);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    const updateNetwork = () => setOnline(navigator.onLine);
    updateNetwork();
    window.addEventListener("online", updateNetwork, { signal });
    window.addEventListener("offline", updateNetwork, { signal });
    const stop = watchOfflineRevocation(() => {
      controller.abort();
      setScope(undefined);
      setItems([]);
      setRevoked(true);
    });
    async function open() {
      const deviceId = await getOrCreateDeviceId();
      if (signal.aborted) return;
      const next = {
        actorIdentity,
        organizationId: String(organizationId),
        companyId: String(companyId),
        deviceId,
      };
      const held = await quarantineLegacyWarehouseOutbox(next);
      const rows = await readWarehouseOutbox(next);
      if (signal.aborted) return;
      setScope(next);
      setItems(rows.reverse());
      setLegacy(held);
    }
    void open().catch(() => {
      if (!signal.aborted) setError("storage");
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [organizationId, companyId, actorIdentity]);

  if (revoked)
    return <p role="alert">{t("inventory.warehouseWorkspace.scopeChanged")}</p>;
  if (!scope)
    return error ? (
      <p role="alert">{t("inventory.offlineWarehouse.storageError")}</p>
    ) : (
      <p role="status">{t("common.loading")}</p>
    );

  const sites = warehouseChoices(props);
  const warehouseId =
    sites.find((row) => row.value === site)?.value ??
    (!site && sites.length === 1 ? sites[0].value : "");
  const counting = opType === "cycle_count_line";
  const sessions = counting ? sessionChoices(props, warehouseId) : [];
  const session = sessions.find((row) => row.value === sessionId);
  const products = productChoices(props, session);
  const product = products.find((row) => row.value === productId);
  const visible = pager.pageRows;
  const status = {
    queued: t("inventory.offlineWarehouse.queued"),
    submitting: t("inventory.offlineWarehouse.submitting"),
    unknown: t("inventory.offlineWarehouse.unknown"),
    pending: t("inventory.offlineWarehouse.pending"),
    awaiting_approval: t("inventory.offlineWarehouse.awaitingApproval"),
    synced: t("inventory.offlineWarehouse.synced"),
    conflict: t("inventory.offlineWarehouse.conflict"),
    failed: t("inventory.offlineWarehouse.failed"),
  };

  async function run(
    action: "save" | "sync" | "discard",
    item?: WarehouseOutboxItem,
  ) {
    const signal = active.current?.signal;
    if (!scope || !signal || signal.aborted || working.current) return;
    working.current = true;
    setBusy(item?.idempotencyKey ?? "save");
    setError(undefined);
    setSaved(false);
    setDiscard("");
    try {
      if (action === "save") {
        const draft = prepareObservation(props, {
          warehouseId,
          sessionId,
          productId,
          opType,
          value,
        });
        if (!draft) return setError("invalid");
        if (draft.opType === "cycle_count_line" && requestReview) {
          draft.requestReview = true;
          if (origin && returnToChat) draft.chatOrigin = origin;
        }
        const stored = await enqueueWarehouseOutboxItem(scope, draft);
        if (signal.aborted) return;
        setItems((previous) => [stored, ...previous]);
        setValue("");
        setReturnToChat(false);
        setSaved(true);
      } else if (item && action === "discard") {
        if (item.syncState !== "queued") return;
        await discardWarehouseOutboxItem(scope, item.idempotencyKey);
        if (!signal.aborted)
          setItems((previous) =>
            previous.filter(
              (row) => row.idempotencyKey !== item.idempotencyKey,
            ),
          );
      } else if (item && navigator.onLine && canSyncObservation(item)) {
        const result = await syncWarehouseOutboxItem(
          scope,
          item.idempotencyKey,
          {
            isCurrent: () => !signal.aborted && navigator.onLine,
            lookup: (key) => transport.lookup(scope.deviceId, key, signal),
            create: (params) => transport.create(params, signal),
            apply: (id) => transport.apply(id, signal),
          },
        );
        if (signal.aborted) return;
        setItems((previous) =>
          previous.map((row) =>
            row.idempotencyKey === result.idempotencyKey ? result : row,
          ),
        );
        if (result.syncState === "unknown") setError("sync");
        if (
          result.syncState === "synced" &&
          result.opType === "cycle_count_line" &&
          result.chatOrigin
        ) {
          const org = Number(organizationId);
          void queryClient.invalidateQueries({
            queryKey: aiChatSessionsQueryKey(org),
          });
          void queryClient.invalidateQueries({
            queryKey: aiChatMessagesQueryKey(org, result.chatOrigin.sessionKey),
          });
        }
      }
    } catch {
      if (!signal.aborted) setError(action === "sync" ? "sync" : "storage");
    } finally {
      working.current = false;
      if (!signal.aborted) setBusy("");
    }
  }

  return (
    <div className="min-w-0 space-y-3 text-sm">
      <p className="text-muted-foreground">
        {t("inventory.offlineWarehouse.hint")}
      </p>
      {!online && (
        <p role="status">{t("inventory.offlineWarehouse.offline")}</p>
      )}
      {legacy && <p role="status">{t("inventory.offlineWarehouse.legacy")}</p>}
      {sites.length === 0 ? (
        <p>{t("inventory.offlineWarehouse.noWarehouse")}</p>
      ) : (
        <ValidatedForm
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run("save");
          }}
        >
          <fieldset disabled={!!busy} className="flex flex-wrap gap-1">
            {(
              [
                ["barcode_scan", scan, t("inventory.offlineWarehouse.scan")],
                [
                  "cycle_count_line",
                  count,
                  t("inventory.offlineWarehouse.count"),
                ],
              ] as const
            ).map(
              ([type, allowed, label]) =>
                allowed && (
                  <Button
                    key={type}
                    type="button"
                    size="sm"
                    aria-pressed={type === opType}
                    variant={type === opType ? "secondary" : "ghost"}
                    onClick={() => {
                      setType(type);
                      setValue("");
                      setError(undefined);
                      setSaved(false);
                    }}
                  >
                    {label}
                  </Button>
                ),
            )}
          </fieldset>
          <fieldset
            disabled={!!busy}
            className="grid min-w-0 items-end gap-2 sm:grid-cols-2 lg:grid-cols-4"
          >
            <Picker
              label={t("inventory.offlineWarehouse.warehouse")}
              options={sites}
              value={warehouseId}
              select={(next) => {
                setSite(next);
                setSessionId("");
                setProductId("");
                setValue("");
              }}
            />
            {counting && (
              <>
                <Picker
                  label={t("inventory.offlineWarehouse.cycle")}
                  options={sessions}
                  value={session?.value ?? ""}
                  select={(next) => {
                    setSessionId(next);
                    setProductId("");
                    setValue("");
                  }}
                />
                <Picker
                  label={t("inventory.offlineWarehouse.product")}
                  options={products}
                  value={product?.value ?? ""}
                  select={(next) => {
                    setProductId(next);
                    setValue("");
                  }}
                />
              </>
            )}
            <label className="min-w-0 space-y-1 text-xs text-muted-foreground">
              {counting
                ? t("inventory.offlineWarehouse.quantity")
                : t("inventory.offlineWarehouse.barcode")}
              {product &&
                " · " +
                  t("inventory.offlineWarehouse.unit", { id: product.uomId })}
              <Input
                required
                type="text"
                autoComplete="off"
                inputMode={counting ? "decimal" : "text"}
                value={value}
                maxLength={256}
                onChange={(event) => {
                  setValue(event.target.value);
                  setSaved(false);
                  setError(undefined);
                }}
              />
            </label>
            <Button
              type="submit"
              disabled={!warehouseId || (counting && !product) || !value.trim()}
            >
              {t("inventory.offlineWarehouse.save")}
            </Button>
          </fieldset>
          {counting && (
            <fieldset disabled={!!busy} className="space-y-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={requestReview}
                  onChange={(event) => {
                    setRequestReview(event.target.checked);
                    setReturnToChat(false);
                  }}
                />
                {t("inventory.offlineWarehouse.requestReview")}
              </label>
              {requestReview && origin && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={returnToChat}
                    onChange={(event) => setReturnToChat(event.target.checked)}
                  />
                  {t("inventory.offlineWarehouse.returnToChat")}
                </label>
              )}
            </fieldset>
          )}
          {counting &&
            warehouseId &&
            (!sessions.length || (session && !products.length)) && (
              <p role="status">{t("inventory.offlineWarehouse.noCount")}</p>
            )}
        </ValidatedForm>
      )}
      {saved && <p role="status">{t("inventory.offlineWarehouse.saved")}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error === "sync"
            ? t("inventory.offlineWarehouse.syncError")
            : error === "invalid"
              ? t("inventory.offlineWarehouse.invalid")
              : t("inventory.offlineWarehouse.storageError")}
        </p>
      )}
      {!visible.length && (
        <p className="text-muted-foreground">
          {t("inventory.offlineWarehouse.empty")}
        </p>
      )}
      <ul className="divide-y" aria-live="polite">
        {visible.map((item) => {
          const key = item.idempotencyKey;
          const warehouse = sites.find(
            (site) => site.value === item.warehouseId,
          );
          const processing = busy === key;
          return (
            <li
              key={key}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <div className="min-w-0 break-words">
                <p className="font-medium">
                  {warehouse?.label ?? "#" + item.warehouseId} ·{" "}
                  {item.opType === "barcode_scan"
                    ? item.payload.barcode
                    : t("inventory.offlineWarehouse.detail", {
                        cycle: item.payload.cycle_count_id,
                        product: item.payload.product_id,
                        location: item.payload.location_id,
                        quantity: item.payload.qty_counted,
                      })}
                </p>
                <p className="text-xs text-muted-foreground">
                  <time dateTime={item.createdAt}>
                    {new Date(item.createdAt).toLocaleString()}
                  </time>
                  {" · "}
                  {processing
                    ? t("inventory.offlineWarehouse.busy")
                    : status[item.syncState]}
                  {item.intentId &&
                    " · " +
                      t("inventory.offlineWarehouse.receipt", {
                        id: item.intentId,
                      })}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {discard === key ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => void run("discard", item)}
                    >
                      {t("inventory.offlineWarehouse.confirmDiscard")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setDiscard("")}
                    >
                      {t("inventory.offlineWarehouse.cancel")}
                    </Button>
                  </>
                ) : (
                  <>
                    {online &&
                      item.syncState === "synced" &&
                      item.opType === "cycle_count_line" &&
                      item.requestReview &&
                      item.intentId && (
                        <ReviewedCountPosting
                          lookup={transport.lookup}
                          item={item}
                          organizationId={organizationId}
                          companyId={companyId}
                          actorIdentity={actorIdentity}
                        />
                      )}
                    {online &&
                      item.syncState === "awaiting_approval" &&
                      item.intentId && (
                        <WhatsAppReviewReminder
                          kind="warehouse"
                          id={item.intentId}
                          companyId={String(companyId)}
                          organizationId={String(organizationId)}
                        />
                      )}
                    {canSyncObservation(item) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!warehouse || !online || !!busy}
                        onClick={() => void run("sync", item)}
                      >
                        {item.syncState === "queued"
                          ? t("inventory.offlineWarehouse.sync")
                          : item.syncState === "awaiting_approval"
                            ? t("inventory.offlineWarehouse.checkApproval")
                            : t("inventory.offlineWarehouse.retry")}
                      </Button>
                    )}
                    {item.syncState === "queued" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={() => setDiscard(key)}
                      >
                        {t("inventory.offlineWarehouse.discard")}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <TablePager {...pager} />
    </div>
  );
}
