'use client';

import { useState, useCallback, useMemo } from 'react';
import {
  type POSProduct,
  type POSCartItem,
  type POSOrder,
} from '@lumiere/ui/lib/finance-types';
import { useErpSession } from '@lumiere/erp-session';
import { usePermission } from '@lumiere/ui/lib/rbac-context';
import { variantTag } from '@lumiere/erp-workflows';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { usePosPaymentMethods, usePricelists } from '@lumiere/query-hooks/hooks/sales';
import { useAccountJournals, useAccountTaxes } from '@lumiere/query-hooks/hooks/accounting';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { useProducts, useWarehouses } from '@lumiere/query-hooks/hooks/inventory';
import type { PosConfig, PosSession, PosTerminal, Product } from '@lumiere/stdb/types';
import {
  useActivatePosConfig,
  useClosePosSession,
  useComputePosSessionTotals,
  useCreatePosConfig,
  useCreatePosTerminal,
  useDeactivatePosConfig,
  useOpenPosSession,
  usePosConfigs,
  usePosSessions,
  usePosTerminals,
  useUpdatePosTerminal,
} from '@lumiere/query-hooks/hooks/pos';
import type { CreatePosConfigParams } from '@lumiere/stdb/types';

import { canPostPosProduct, posCheckoutTotals, posSessionOwner } from './pos-checkout';
import { manualTenderKind, type RegisterMethod, type PosTender } from '@lumiere/erp-shared/pos-tenders';
import { useRegisterCheckout } from './use-register-checkout';


export interface UsePOSReturn {
  isHydrated: boolean;
  cart: POSCartItem[];
  search: string;
  category: string;
  gridMode: 'grid' | 'list';
  showPayment: boolean;
  lastOrder: POSOrder | null;
  filteredProducts: POSProduct[];
  subtotal: number;
  taxTotal: number;
  total: number;
  categories: string[];
  terminals: PosTerminal[];
  configs: PosConfig[];
  sessions: PosSession[];
  register: {
    sessions: PosSession[];
    sessionId: string;
    setSessionId: (id: string) => void;
    paymentMethods: RegisterMethod[];
    amountScale: number;
    postReceipts: boolean;
    currency: string | null;

    productsLoading: boolean;
    productsError: string | null;
  } & ReturnType<typeof useRegisterCheckout>['registerState'];
  setupOptions: {
    warehouseId: Array<{ value: string; label: string }>;
    journalId: Array<{ value: string; label: string }>;
    pricelistId: Array<{ value: string; label: string }>;
    additionalMethodIds: Array<{ value: string; label: string }>;
    paymentMethodId: Array<{ value: string; label: string }>;
  };
  terminalReadError: string | null;
  configReadError: string | null;
  sessionReadError: string | null;
  posLifecycleError: string | null;
  isPosLifecyclePending: boolean;
  setSearch: (v: string) => void;
  setCategory: (v: string) => void;
  setGridMode: (v: 'grid' | 'list') => void;
  setShowPayment: (v: boolean) => void;
  addToCart: (product: POSProduct) => void;
  updateQty: (id: string, delta: number) => void;
  removeItem: (id: string) => void;
  clearCart: () => void;
  handlePaymentComplete: (tenders: readonly PosTender[]) => Promise<void>;
  createTerminal: (data: Record<string, unknown>) => Promise<void>;
  updatePrimaryTerminal: (data: Record<string, unknown>) => Promise<void>;
  createDefaultConfig: (data: Record<string, unknown>) => Promise<void>;
  activateConfig: (data: Record<string, unknown>) => Promise<void>;
  deactivateConfig: (data: Record<string, unknown>) => Promise<void>;
  openSession: (data: Record<string, unknown>) => Promise<void>;
  closeSession: (data: Record<string, unknown>) => Promise<void>;
  computeSessionTotals: (data: Record<string, unknown>) => Promise<void>;
}

function toColor(seed: string): string {
  const palette = [
    'bg-info',
    'bg-category-1',
    'bg-category-3',
    'bg-neutral-500',
    'bg-warning',
    'bg-success',
    'bg-accent',
    'bg-category-7',
    'bg-destructive',
    'bg-primary',
    'bg-category-5',
  ];
  let acc = 0;
  for (let i = 0; i < seed.length; i += 1) {
    acc = (acc + seed.charCodeAt(i)) % palette.length;
  }
  return palette[acc];
}


function toPosProduct(row: Product, taxRate: number, price: number): POSProduct {
  const id = String(row.id);
  const name = row.name;
  const sku = row.defaultCode ?? row.code ?? '';
  const category = String(row.categId);
  const stock = Number(row.qtyAvailable);

  return {
    id,
    name,
    sku,
    price,
    taxRate,
    category,
    stock: Number.isFinite(stock) ? Math.max(0, stock) : 0,
    imageColor: toColor(id || name),
  };
}

export function usePOS(
  organizationId: bigint,
  companyId: bigint,
  initialProducts?: Product[],
  initialTerminals?: PosTerminal[],
  initialConfigs?: PosConfig[],
  initialSessions?: PosSession[],
  readSetup = false,
): UsePOSReturn {
  const [cart, setCart] = useState<POSCartItem[]>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [gridMode, setGridMode] = useState<'grid' | 'list'>('grid');
  const [showPayment, setShowPayment] = useState(false);
  const [lastOrder, setLastOrder] = useState<POSOrder | null>(null);
  const [selectedSessionId, setSessionId] = useState('');
  const { identity } = useErpSession();
  const canCreateOrder = usePermission('pos_order', 'create').allowed;
  const { data: warehouses = [] } = useWarehouses(organizationId, undefined, readSetup, companyId);
  const { data: journals = [] } = useAccountJournals(organizationId, { enabled: readSetup });
  const { data: pricelists = [] } = usePricelists(organizationId);
  const { data: paymentRows = [] } = usePosPaymentMethods(companyId);
  const { data: currencies = [] } = useCurrencies();
  const [posLifecycleError, setPosLifecycleError] = useState<string | null>(
    null,
  );

  const { data: productRows = [], isLoading: productsLoading, error: productsError } = useProducts(
    organizationId,
    initialProducts,
  );
  const { data: terminalRows = [], isLoading: terminalsLoading, error: terminalReadError } = usePosTerminals(
    organizationId,
    initialTerminals,
  );
  const { data: configRows = [], isLoading: configsLoading, error: configReadError } = usePosConfigs(
    organizationId,
    initialConfigs,
  );
  const { data: sessionRows = [], isLoading: sessionsLoading, error: sessionReadError } = usePosSessions(
    organizationId,
    initialSessions,
  );
  const terminals = terminalRows.filter((row) => parseStrictU64(row.companyId) === companyId);
  const configs = configRows.filter((row) => parseStrictU64(row.companyId) === companyId);
  const sessions = sessionRows.filter((row) => configs.some((config) => String(config.id) === String(row.configId)));
  const registerSessions = sessions.filter((row) =>
    variantTag(row.state).toLowerCase() === 'opened' && posSessionOwner(row, identity),
  );
  const registerSession = registerSessions.find((row) => String(row.id) === selectedSessionId) ??
    (registerSessions.length === 1 ? registerSessions[0] : undefined);
  const registerConfig = configs.find((config) => String(config.id) === String(registerSession?.configId));
  const taxes = useAccountTaxes(organizationId, { enabled: !!registerConfig });
  const currencyRow = currencies.find((row) => String(row.id) === String(registerConfig?.currencyId));
  const currencyCode = currencyRow?.code;
  const currency = typeof currencyCode === 'string' && /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : null;
  const decimals = Number(currencyRow?.decimalPlaces ?? currencyRow?.decimal_places ?? NaN);
  const amountScale = Number.isInteger(decimals) && decimals >= 0 && decimals <= 9
    ? 10 ** decimals
    : currency ? 10 ** new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits! : 100;
  const setupPaymentMethods = paymentRows.flatMap((row) => {
    const kind = manualTenderKind(variantTag(row.paymentMethodType).toLowerCase());
    if (!row.active || parseStrictU64(row.companyId) !== companyId || !kind || row.usePaymentTerminal?.trim()) return [];
    return [{ id: String(row.id), label: row.name, kind, configIds: row.configIds }];
  });
  const paymentMethods = registerConfig ? setupPaymentMethods.filter((method) => {
    const configured = registerConfig.paymentMethodIds ?? [];
    if (configured.length > 0) return configured.some((id) => String(id) === method.id);
    return !method.configIds?.length || method.configIds.some((id) => String(id) === String(registerConfig.id));
  }) : [];
  const createPosTerminal = useCreatePosTerminal(organizationId, companyId);
  const updatePosTerminal = useUpdatePosTerminal(organizationId);
  const createPosConfig = useCreatePosConfig(organizationId, companyId);
  const activatePosConfig = useActivatePosConfig(organizationId);
  const deactivatePosConfig = useDeactivatePosConfig(organizationId);
  const openPosSession = useOpenPosSession(organizationId);
  const closePosSession = useClosePosSession(organizationId, companyId);
  const computePosSessionTotals = useComputePosSessionTotals(organizationId);

  const isPosLifecyclePending =
    createPosTerminal.isPending ||
    updatePosTerminal.isPending ||
    createPosConfig.isPending ||
    activatePosConfig.isPending ||
    deactivatePosConfig.isPending ||
    openPosSession.isPending ||
    closePosSession.isPending ||
    computePosSessionTotals.isPending;

  const postReceipts = registerConfig?.updateStockQuantities === 'real_time';
  const liveProducts = useMemo(() => {
    if (!registerConfig || registerConfig.usePricelist) return [];
    return productRows.flatMap((row) => {
      if (postReceipts && !canPostPosProduct(row)) return [];
      if (!row.active || !row.availableInPos || !row.saleOk || !parseStrictU64(row.uomId)
          || String(row.currencyId) !== String(registerConfig.currencyId)
          || (registerConfig.restrictCateg && !registerConfig.ifaceAvailableCategIds?.some(
            (id) => String(id) === String(row.categId),
          ))) return [];
      const listPrice = Number(row.listPrice);
      if (!Number.isFinite(listPrice) || listPrice < 0 ||
          Math.abs(listPrice * amountScale - Math.round(listPrice * amountScale)) > 0.0001 ||
          !Array.isArray(row.taxesId)) return [];

      const applicableTaxes = row.taxesId.map((id) =>
        taxes.data?.find((tax) => String(tax.id) === String(id)),
      );
      // The register can price simple percentage taxes. Other tax rules need
      // the canonical calculation before the product can be sold here.
      if (applicableTaxes.some((tax) =>
        !tax?.active || variantTag(tax.amountType).toLowerCase() !== 'percent' ||
        tax.includeBaseAmount || tax.hasNegativeFactor || !Number.isFinite(Number(tax.amount)),
      )) return [];
      const taxRate = applicableTaxes.reduce((rate, tax) => rate + Number(tax?.amount ?? 0), 0);
      if (taxRate < 0) return [];
      const includedRate = applicableTaxes.reduce((rate, tax) =>
        rate + (tax?.priceInclude ? Number(tax.amount) : 0), 0);
      const price = listPrice / (1 + includedRate / 100);
      if (!Number.isFinite(price) || price < 0) return [];
      return [toPosProduct(row, taxRate, price)];
    });
  }, [productRows, registerConfig, taxes.data, amountScale, postReceipts]);

  const filteredProducts = useMemo(
    () =>
      liveProducts.filter((p) => {
        const matchSearch =
          p.name.toLowerCase().includes(search.toLowerCase()) ||
          p.sku.toLowerCase().includes(search.toLowerCase());
        const matchCat = category === 'All' || p.category === category;
        return matchSearch && matchCat;
      }),
    [liveProducts, search, category],
  );

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(liveProducts.map((p) => p.category)))],
    [liveProducts],
  );

  const addToCart = useCallback((product: POSProduct) => {
    setCart((prev) => {
      const existing = prev.find((it) => it.product.id === product.id);
      if (existing) {
        return prev.map((it) =>
          it.product.id === product.id
            ? {
                ...it,
                quantity: it.quantity + 1,
                lineTotal:
                  (it.quantity + 1) *
                  product.price *
                  (1 + product.taxRate / 100) *
                  (1 - it.discountPct / 100),
              }
            : it,
        );
      }
      return [
        ...prev,
        {
          product,
          quantity: 1,
          discountPct: 0,
          lineTotal: product.price * (1 + product.taxRate / 100),
        },
      ];
    });
  }, []);

  const updateQty = useCallback((id: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((it) => {
          if (it.product.id !== id) return it;
          const qty = it.quantity + delta;
          if (qty <= 0) return null as unknown as POSCartItem;
          return {
            ...it,
            quantity: qty,
            lineTotal:
              qty *
              it.product.price *
              (1 + it.product.taxRate / 100) *
              (1 - it.discountPct / 100),
          };
        })
        .filter(Boolean),
    );
  }, []);

  const removeItem = useCallback(
    (id: string) =>
      setCart((prev) => prev.filter((it) => it.product.id !== id)),
    [],
  );

  const clearCart = useCallback(() => {
    setCart([]);
  }, []);

  const { subtotal, tax: taxTotal, total } = posCheckoutTotals(cart, amountScale);

  const firstTerminal = terminals[0] as Record<string, unknown> | undefined;
  const requireNumericId = useCallback((value: unknown, label: string) => {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) throw new Error(`${label} is required`);
    return trimmed;
  }, []);

  const runLifecycle = useCallback(async (fn: () => Promise<void>) => {
    setPosLifecycleError(null);
    try {
      await fn();
    } catch (e) {
      setPosLifecycleError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }, []);

  const createTerminal = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        await createPosTerminal.mutateAsync({
          name: String(data.name ?? 'POS Terminal'),
          locationLabel: data.locationLabel ?? null,
          latitude: data.latitude ?? null,
          longitude: data.longitude ?? null,
        });
      }),
    [createPosTerminal, runLifecycle],
  );

  const updatePrimaryTerminal = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        const terminalId =
          data.terminalId != null && String(data.terminalId).trim() !== ''
            ? data.terminalId
            : firstTerminal?.id;
        if (terminalId == null)
          throw new Error('Create or select a POS terminal first');
        await updatePosTerminal.mutateAsync({
          terminalId: String(terminalId),
          status: String(data.status ?? 'open'),
          dailyRevenue: Number(data.dailyRevenue) || 0,
          openOrders: Number(data.openOrders) || 0,
        });
      }),
    [firstTerminal, runLifecycle, updatePosTerminal],
  );

  const setupWarehouses = warehouses.filter((row) =>
    parseStrictU64(row.companyId) === companyId && row.active &&
    !!parseStrictU64(row.lotStockId) && parseStrictU64(row.outTypeId) !== undefined,
  );
  const setupJournals = journals.filter((row) =>
    parseStrictU64(row.companyId) === companyId && row.active !== false &&
    ['sale', 'pointofsale'].includes(variantTag(row.type).toLowerCase()),
  );
  const setupPricelists = pricelists.filter((row) =>
    row.isActive && (row.companyId == null || parseStrictU64(row.companyId) === companyId),
  );
  const methodOptions = setupPaymentMethods.map(({ id, label }) => ({ value: id, label }));
  const setupOptions = {
    warehouseId: setupWarehouses.map((row) => ({ value: String(row.id), label: row.name })),
    journalId: setupJournals.map((row) => ({ value: String(row.id), label: String(row.name ?? row.id) })),
    pricelistId: setupPricelists.map((row) => ({ value: String(row.id), label: row.name })),
    paymentMethodId: methodOptions,
    additionalMethodIds: methodOptions,
  };

  const createDefaultConfig = (data: Record<string, unknown>) =>
    runLifecycle(async () => {
      const name = String(data.name ?? '').trim();
      const warehouse = setupWarehouses.find((row) => String(row.id) === String(data.warehouseId));
      const journal = setupJournals.find((row) => String(row.id) === String(data.journalId));
      const pricelist = setupPricelists.find((row) => String(row.id) === String(data.pricelistId));
      const paymentMethod = setupPaymentMethods.find((row) => String(row.id) === String(data.paymentMethodId));
      const warehouseId = parseStrictU64(warehouse?.id);
      const journalId = parseStrictU64(journal?.id);
      const pricelistId = parseStrictU64(pricelist?.id);
      const paymentMethodId = parseStrictU64(paymentMethod?.id);
      const stockLocationId = parseStrictU64(warehouse?.lotStockId);
      const pickingTypeId = parseStrictU64(warehouse?.outTypeId);
      const currencyId = parseStrictU64(pricelist?.currencyId);
      if (!name || !warehouseId || !journalId || !pricelistId || !paymentMethodId ||
          !stockLocationId || pickingTypeId === undefined || !currencyId) {
        throw new Error('Choose a warehouse, journal, pricelist and payment method from this company.');
      }
      const paymentMethodIds = new Set([paymentMethodId]);
      for (const id of Array.isArray(data.additionalMethodIds) ? data.additionalMethodIds : []) {
        const method = parseStrictU64(setupPaymentMethods.find((row) => row.id === String(id))?.id);
        if (!method) throw new Error('Choose an active payment method from this company.');
        paymentMethodIds.add(method);
      }
      const params: CreatePosConfigParams = {
        name,
        warehouseId,
        journalId,
        pricelistId,
        currencyId,
        stockLocationId,
        pickingTypeId,
        paymentMethodIds: [...paymentMethodIds],
        invoiceJournalId: undefined,
        tipProductId: undefined,
        ifaceStartCategId: undefined,
        ifaceAvailableCategIds: [],
        fposId: undefined,
        teamId: undefined,
        crmTeamId: undefined,
        routeId: undefined,
        partnerId: undefined,
        analyticAccountId: undefined,
        trustedConfigIds: [],
        receiptHeader: undefined,
        receiptFooter: undefined,
        proxyIp: undefined,
        availablePricelistIds: [],
        moduleConfig: {
          moduleAccount: data.postReceipts === true,
          moduleInvoice: false,
          modulePosHr: false,
          modulePosRestaurant: false,
          modulePosDiscount: false,
          modulePosLoyalty: false,
          modulePosMercury: false,
          modulePosReprint: false,
          modulePosRestaurantAppointment: false,
          modulePosRestaurantPreparationDisplay: false,
          modulePosStripe: false,
          modulePosSix: false,
          modulePosAdyen: false,
          modulePosPaytm: false,
          modulePosVantiv: false,
          modulePosIngenico: false,
          isPosbox: false,
          ifaceTaxIncluded: false,
          taxRegimeSelection: false,
          taxRegime: false,
          cashControl: setupPaymentMethods.some(({ id, kind }) => kind === 'cash' && paymentMethodIds.has(BigInt(id))),
          autoValidateTerminalPayment: false,
        },
      };
      await createPosConfig.mutateAsync(params);
    });

  const activateConfig = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        await activatePosConfig.mutateAsync(
          requireNumericId(data.configId, 'Config ID'),
        );
      }),
    [activatePosConfig, requireNumericId, runLifecycle],
  );

  const deactivateConfig = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        await deactivatePosConfig.mutateAsync(
          requireNumericId(data.configId, 'Config ID'),
        );
      }),
    [deactivatePosConfig, requireNumericId, runLifecycle],
  );

  const openSession = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        await openPosSession.mutateAsync({
          configId: requireNumericId(data.configId, 'Config ID'),
          openingBalance: Number(data.openingBalance) || 0,
        });
      }),
    [openPosSession, requireNumericId, runLifecycle],
  );

  const closeSession = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        await closePosSession.mutateAsync({
          sessionId: requireNumericId(data.sessionId, 'Session ID'),
          closingBalance: Number(data.closingBalance) || 0,
        });
      }),
    [closePosSession, requireNumericId, runLifecycle],
  );

  const computeSessionTotals = useCallback(
    (data: Record<string, unknown>) =>
      runLifecycle(async () => {
        await computePosSessionTotals.mutateAsync(
          requireNumericId(data.sessionId, 'Session ID'),
        );
      }),
    [computePosSessionTotals, requireNumericId, runLifecycle],
  );

  const { handlePaymentComplete, registerState } = useRegisterCheckout({
    postReceipts,
    organizationId, companyId, identity: identity ?? '', sessionId: parseStrictU64(registerSession?.id) ?? 0n,
    currency, scale: amountScale, total, cart, products: productRows, liveProducts, methods: paymentMethods,
    enabled: canCreateOrder && !!registerConfig && !productsError && !sessionReadError &&
      !configReadError && paymentMethods.length > 0,
    closeDialog: () => setShowPayment(false),
    onReceipt: (receipt) => {
      setLastOrder(receipt);
      clearCart();
      setShowPayment(false);
    },
  });

  return {
    isHydrated:
      !productsLoading &&
      !terminalsLoading &&
      !configsLoading &&
      !sessionsLoading,
    cart,
    search,
    category,
    gridMode,
    showPayment,
    lastOrder,
    filteredProducts,
    subtotal,
    taxTotal,
    total,
    categories,
    terminals,
    configs,
    sessions,
    register: {
      sessions: registerSessions,
      sessionId: registerSession ? String(registerSession.id) : '',
      setSessionId,
      paymentMethods,
      currency,
      amountScale,
      postReceipts,
      ...registerState,
      productsLoading,
      productsError: productsError?.message ?? null,
    },
    setupOptions,
    terminalReadError: terminalReadError?.message ?? null,
    configReadError: configReadError?.message ?? null,
    sessionReadError: sessionReadError?.message ?? null,
    posLifecycleError,
    isPosLifecyclePending,
    setSearch,
    setCategory,
    setGridMode,
    setShowPayment,
    addToCart,
    updateQty,
    removeItem,
    clearCart,
    handlePaymentComplete,
    createTerminal,
    updatePrimaryTerminal,
    createDefaultConfig,
    activateConfig,
    deactivateConfig,
    openSession,
    closeSession,
    computeSessionTotals,
  };
}
