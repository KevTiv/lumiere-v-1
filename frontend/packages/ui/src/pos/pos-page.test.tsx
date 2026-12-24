import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { POSPage, type POSPageProps } from "./pos-page";

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

beforeAll(() => {
  if (typeof globalThis.PointerEvent === "undefined") {
    Object.defineProperty(globalThis, "PointerEvent", {
      value: MouseEvent,
      configurable: true,
    });
  }
});

afterEach(cleanup);

function registerPage(): POSPageProps {
  return {
    cart: [],
    search: "",
    category: "All",
    gridMode: "grid",
    showPayment: true,
    lastOrder: null,
    filteredProducts: [],
    subtotal: 32000,
    taxTotal: 0,
    total: 32000,
    categories: ["All"],
    register: {
      sessions: [{ id: "1", name: "Register" }],
      sessionId: "1",
      paymentMethods: [
        { id: "10", label: "Drawer", kind: "cash" },
        { id: "11", label: "Mobile Money", kind: "digitalwallet" },
      ],
      canCharge: true,
      amountScale: 1,
      currency: "RWF",
      isCharging: false,
      needsReconciliation: false,
      productsLoading: false,
      checkoutError: null,
      productsError: null,
      checkReceipt: vi.fn(),
      setSessionId: vi.fn(),
    },
    setSearch: vi.fn(),
    setCategory: vi.fn(),
    setGridMode: vi.fn(),
    setShowPayment: vi.fn(),
    addToCart: vi.fn(),
    updateQty: vi.fn(),
    removeItem: vi.fn(),
    clearCart: vi.fn(),
    handlePaymentComplete: vi.fn(),
  };
}

it("records only confirmed split tenders, recalculating change after edits", () => {
  const page = registerPage();
  render(<POSPage {...page} />);
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "pos.payment.split" }));
  const cash = dialog.getByLabelText("Drawer");
  const wallet = dialog.getByLabelText("Mobile Money");
  const record = dialog.getByRole("button", { name: "pos.payment.record" });
  const enter = (input: HTMLElement, value: string) =>
    fireEvent.change(input, { target: { value } });
  enter(cash, "22000");
  enter(wallet, "33000");
  expect(dialog.getByRole("status").textContent).toContain(
    "pos.payment.invalid",
  );
  expect(record.hasAttribute("disabled")).toBe(true);
  enter(wallet, "12000");
  expect(dialog.getByRole("status").textContent).toMatch(/2,000/);
  expect(record.hasAttribute("disabled")).toBe(true);
  fireEvent.click(dialog.getByRole("checkbox"));
  expect(record.hasAttribute("disabled")).toBe(false);
  enter(wallet, "12001");
  expect(record.hasAttribute("disabled")).toBe(true);
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.click(record);
  expect(page.handlePaymentComplete).toHaveBeenCalledExactlyOnceWith([
    { methodId: "10", amount: 22000 },
    { methodId: "11", amount: 12001 },
  ]);
});

it("offers readback first and does not automatically retry a lost response", () => {
  const page = registerPage();
  const register = {
    ...page.register,
    needsReconciliation: true,
    canCharge: false,
    pendingTotal: 32000,
  };
  render(<POSPage {...page} register={register} showPayment={false} />);
  expect(
    screen.queryByRole("button", { name: "pos.payment.retry" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "pos.payment.checkReceipt" }),
  );
  expect(register.checkReceipt).toHaveBeenCalledTimes(1);
  expect(page.handlePaymentComplete).not.toHaveBeenCalled();
});
