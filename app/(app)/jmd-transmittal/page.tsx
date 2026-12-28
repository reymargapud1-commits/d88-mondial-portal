"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import RequireRole from "@/components/RequireRole";
import { createClient } from "@/lib/supabase/client";
import { dateToMonthValue } from "@/lib/dateHelpers";
import type { Invoice, InvoiceCategory, Principal } from "@/types/database";

/**
 * JMD Transmittal -- a proof-of-handoff document for the invoices D88
 * forwards to JMD (the outside trucking/logistics contractor) before those
 * invoices are released to JMD for delivery. Requested so Logistics has
 * something JMD signs to acknowledge exactly which documents were handed
 * over, mirroring the existing internal Transmittals feature (which does
 * the same thing for the Invoice Department) but pointed at JMD instead.
 *
 * Deliberately NOT persisted like transmittals/transmittal_items -- this is
 * a one-time "check the boxes, print" flow with no saved batch record, no
 * transmittal_id stamped on the invoice, and no history/status tracking.
 * Any currently-encoded invoice can be selected any number of times.
 *
 * Access matches Encode Invoices' edit roles (ADMIN/LOGISTICS_OFFICER/
 * LOGISTICS_ASSOCIATE) -- the people who actually hand documents to JMD --
 * not JMD's own roles, which only get view access to Encode Invoices.
 *
 * Selection is a cart lifted to this top-level component (keyed by invoice
 * id, holding the full row) rather than local state inside each tab. That
 * lets a planner search for one invoice on one tab/date, check it, search
 * for a completely different one (different tab, different date, different
 * doc #), check that too, and keep doing this across as many searches as
 * needed -- then print everything they've checked as ONE transmittal from
 * the cart panel at the bottom. All four category tabs stay mounted (hidden
 * via CSS, not unmounted) so switching tabs never drops a tab's filters or
 * the global cart. "All dates" defaults ON, since filtering to a single
 * encoded date before searching was the main source of "iisa lang pwedeng
 * ilagay" friction -- planners search by doc #/branch across any date now,
 * and can still narrow to one encoded date if they want to.
 */

const TABS: { value: InvoiceCategory; label: string }[] = [
  { value: "CONSIGNMENT", label: "Consignment" },
  { value: "OUTRIGHT", label: "Outright" },
  { value: "MERCURY_DRUG", label: "Mercury Drug" },
  { value: "FLO_PRINCIPAL", label: "FLO-Principal" },
];

function formatMoney(value: number | null | undefined) {
  return (value ?? 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatMonthLabel(dateValue: string | null): string {
  const monthValue = dateToMonthValue(dateValue);
  if (!monthValue) return "—";
  const [y, m] = monthValue.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

const PAGE_SIZE = 50;

export default function JmdTransmittalPage() {
  const [tab, setTab] = useState<InvoiceCategory>("CONSIGNMENT");

  // The transmittal cart: every invoice checked so far, across every tab,
  // date filter, and search -- keyed by id so re-checking the same invoice
  // twice is a no-op. This is the single source of truth for what prints.
  const [cart, setCart] = useState<Map<string, Invoice>>(new Map());

  const toggleCart = useCallback((inv: Invoice) => {
    setCart((prev) => {
      const next = new Map(prev);
      if (next.has(inv.id)) next.delete(inv.id);
      else next.set(inv.id, inv);
      return next;
    });
  }, []);

  const removeFromCart = useCallback((id: string) => {
    setCart((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const clearCart = useCallback(() => setCart(new Map()), []);

  const cartItems = useMemo(
    () =>
      Array.from(cart.values()).sort((a, b) =>
        (a.document_no_sort ?? "").localeCompare(b.document_no_sort ?? "")
      ),
    [cart]
  );
  const cartTotal = useMemo(() => cartItems.reduce((sum, i) => sum + (i.amount ?? 0), 0), [cartItems]);

  function handlePrint() {
    if (cartItems.length === 0) return;
    const ids = cartItems.map((i) => i.id).join(",");
    window.open(`/jmd-transmittal/print?ids=${encodeURIComponent(ids)}`, "_blank");
  }

  return (
    <RequireRole roles={["ADMIN", "LOGISTICS_OFFICER", "LOGISTICS_ASSOCIATE"]}>
      <div>
        <div className="page-header border-b-0 pb-0">
          <div>
            <h1 className="page-title">JMD Transmittal</h1>
            <p className="page-subtitle">
              Search and check off invoices being forwarded to JMD -- across any tab, date, or
              search -- then print one transmittal for everything you&apos;ve checked below.
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {TABS.map((t) => {
            const countInTab = cartItems.filter((i) => i.category === t.value).length;
            return (
              <button
                key={t.value}
                type="button"
                className={tab === t.value ? "tab-button tab-button-active" : "tab-button tab-button-inactive"}
                onClick={() => setTab(t.value)}
              >
                {t.label}
                {countInTab > 0 && (
                  <span className="ml-1.5 rounded-full bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    {countInTab}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* All four tabs stay mounted -- only hidden via CSS -- so each
            tab's own filters/search/results survive switching tabs, the
            same way the shared cart below survives it. */}
        {TABS.map((t) => (
          <div key={t.value} className={tab === t.value ? "" : "hidden"}>
            <SelectTab category={t.value} cart={cart} onToggle={toggleCart} />
          </div>
        ))}

        <TransmittalCart
          items={cartItems}
          total={cartTotal}
          onRemove={removeFromCart}
          onClear={clearCart}
          onPrint={handlePrint}
        />
      </div>
    </RequireRole>
  );
}

function SelectTab({
  category,
  cart,
  onToggle,
}: {
  category: InvoiceCategory;
  cart: Map<string, Invoice>;
  onToggle: (inv: Invoice) => void;
}) {
  const label = TABS.find((t) => t.value === category)?.label ?? category;

  const [encodedDate, setEncodedDate] = useState(todayStr());
  // Defaults ON: a planner building a transmittal is usually hunting for
  // specific invoices by doc #/branch, not by when they happened to get
  // encoded -- defaulting to one day meant most searches came up empty.
  const [allDates, setAllDates] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [principalOptions, setPrincipalOptions] = useState<Principal[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const buildQuery = useCallback(() => {
    const supabase = createClient();
    let query = supabase.from("invoices").select("*").eq("category", category);
    if (!allDates && encodedDate) {
      // "Encoded on" -- created_at is a timestamp, so match the calendar day
      // by range rather than equality.
      const start = `${encodedDate}T00:00:00`;
      const end = `${encodedDate}T23:59:59.999`;
      query = query.gte("created_at", start).lte("created_at", end);
    }
    if (search) {
      query = query.or(
        `document_no.ilike.%${search}%,company_name_raw.ilike.%${search}%,branch_address.ilike.%${search}%`
      );
    }
    return query.order("document_no_sort", { ascending: true });
  }, [category, allDates, encodedDate, search]);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await buildQuery().range(0, PAGE_SIZE - 1);
      if (error) {
        setErrorMsg("Could not load invoices. Connect a Supabase project to see live data.");
        setInvoices([]);
        setHasMore(false);
        return;
      }
      const rows = (data ?? []) as Invoice[];
      setInvoices(rows);
      setHasMore(rows.length === PAGE_SIZE);
      // Selection lives in the parent's cart now, not here -- changing the
      // search/date/tab must NOT clear what's already been checked.
    } catch {
      setErrorMsg("Could not load invoices. Connect a Supabase project to see live data.");
      setInvoices([]);
      setHasMore(false);
    } finally {
      setLoading(false);
    }
  }, [buildQuery]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    async function loadPrincipals() {
      try {
        const supabase = createClient();
        const { data } = await supabase.from("principals").select("*").order("name");
        setPrincipalOptions((data ?? []) as Principal[]);
      } catch {
        setPrincipalOptions([]);
      }
    }
    if (category === "FLO_PRINCIPAL") loadPrincipals();
  }, [category]);

  async function handleLoadMore() {
    setLoadingMore(true);
    try {
      const { data, error } = await buildQuery().range(invoices.length, invoices.length + PAGE_SIZE - 1);
      if (!error) {
        const rows = (data ?? []) as Invoice[];
        setInvoices((prev) => [...prev, ...rows]);
        setHasMore(rows.length === PAGE_SIZE);
      }
    } finally {
      setLoadingMore(false);
    }
  }

  function selectAllShown() {
    invoices.forEach((inv) => {
      if (!cart.has(inv.id)) onToggle(inv);
    });
  }

  function deselectShown() {
    invoices.forEach((inv) => {
      if (cart.has(inv.id)) onToggle(inv);
    });
  }

  function retailChainLabel(inv: Invoice) {
    if (category === "MERCURY_DRUG") return "Mercury Drug Corporation";
    if (category === "FLO_PRINCIPAL") {
      return principalOptions.find((p) => p.id === inv.principal_id)?.name ?? "—";
    }
    return inv.company_name_raw ?? "—";
  }

  const shownSelected = useMemo(() => invoices.filter((i) => cart.has(i.id)), [invoices, cart]);
  const shownSelectedAmount = useMemo(
    () => shownSelected.reduce((sum, i) => sum + (i.amount ?? 0), 0),
    [shownSelected]
  );

  return (
    <div className="card mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex items-center gap-2 pb-2 text-sm text-gray-600">
            <input
              type="checkbox"
              checked={allDates}
              onChange={(e) => setAllDates(e.target.checked)}
            />
            All dates
          </label>
          <div>
            <label className="label" htmlFor={`encodedDate-${category}`}>
              Encoded On
            </label>
            <input
              id={`encodedDate-${category}`}
              type="date"
              className="input"
              value={encodedDate}
              onChange={(e) => setEncodedDate(e.target.value)}
              disabled={allDates}
            />
          </div>
          <div className="min-w-[220px]">
            <label className="label" htmlFor={`search-${category}`}>
              Search
            </label>
            <input
              id={`search-${category}`}
              type="text"
              className="input"
              placeholder="Doc #, retail chain, branch…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-wide text-gray-500">Checked In This List</p>
          <p className="text-xl font-bold text-brand-700">
            {shownSelected.length} <span className="text-sm font-normal text-gray-500">/ {formatMoney(shownSelectedAmount)}</span>
          </p>
        </div>
      </div>

      <h2 className="mt-6 text-lg font-semibold text-gray-800">{label} Invoices</h2>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="tab-button tab-button-inactive" onClick={selectAllShown} disabled={invoices.length === 0}>
          Select All Shown
        </button>
        <button type="button" className="tab-button tab-button-inactive" onClick={deselectShown} disabled={shownSelected.length === 0}>
          Deselect Shown
        </button>
      </div>

      {loading && <p className="mt-3 text-sm text-gray-400">Loading…</p>}
      {!loading && errorMsg && <p className="mt-3 text-sm text-gray-400">{errorMsg}</p>}
      {!loading && !errorMsg && invoices.length === 0 && (
        <p className="mt-3 text-sm text-gray-400">
          No {label.toLowerCase()} invoices {allDates ? "found" : `encoded on ${new Date(encodedDate).toLocaleDateString()}`}.
        </p>
      )}
      {!loading && !errorMsg && invoices.length > 0 && (
        <div className="mt-3 table-scroll-container">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase text-gray-500">
                <th className="py-2 pr-4">Include</th>
                <th className="py-2 pr-4">Document #</th>
                <th className="py-2 pr-4">{category === "FLO_PRINCIPAL" ? "Principal" : "Retail Chain"}</th>
                <th className="py-2 pr-4">Branch/Store Address</th>
                <th className="py-2 pr-4">Month of Invoice</th>
                <th className="py-2 pr-4">Posting Date</th>
                <th className="py-2 pr-4">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {invoices.map((inv) => (
                <tr key={inv.id} className={cart.has(inv.id) ? "bg-brand-50/60" : undefined}>
                  <td className="py-2 pr-4">
                    <input type="checkbox" checked={cart.has(inv.id)} onChange={() => onToggle(inv)} />
                  </td>
                  <td className="py-2 pr-4 font-medium text-gray-800">{inv.document_no}</td>
                  <td className="py-2 pr-4">{retailChainLabel(inv)}</td>
                  <td className="py-2 pr-4">{inv.branch_address ?? "—"}</td>
                  <td className="py-2 pr-4">{formatMonthLabel(inv.billing_period)}</td>
                  <td className="py-2 pr-4">
                    {inv.posting_date ? new Date(inv.posting_date).toLocaleDateString() : "—"}
                  </td>
                  <td className="py-2 pr-4">{formatMoney(inv.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && !errorMsg && hasMore && (
        <div className="mt-3 flex justify-center">
          <button type="button" className="tab-button tab-button-inactive" onClick={handleLoadMore} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}

function TransmittalCart({
  items,
  total,
  onRemove,
  onClear,
  onPrint,
}: {
  items: Invoice[];
  total: number;
  onRemove: (id: string) => void;
  onClear: () => void;
  onPrint: () => void;
}) {
  function categoryLabel(cat: InvoiceCategory) {
    return TABS.find((t) => t.value === cat)?.label ?? cat;
  }

  return (
    <div className="card mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-800">Selected for Transmittal</h2>
          <p className="text-sm text-gray-500">
            Everything checked above -- from any tab, date, or search -- prints together as one
            transmittal.
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-wide text-gray-500">Total Amount</p>
          <p className="text-xl font-bold text-brand-700">{formatMoney(total)}</p>
        </div>
      </div>

      {items.length === 0 ? (
        <p className="mt-3 text-sm text-gray-400">
          No invoices checked yet. Check the boxes above (on any tab) to add them here.
        </p>
      ) : (
        <div className="mt-3 max-h-80 table-scroll-container">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase text-gray-500">
                <th className="py-2 pr-4">Document #</th>
                <th className="py-2 pr-4">Category</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2 pr-4" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {items.map((inv) => (
                <tr key={inv.id}>
                  <td className="py-2 pr-4 font-medium text-gray-800">{inv.document_no}</td>
                  <td className="py-2 pr-4">{categoryLabel(inv.category)}</td>
                  <td className="py-2 pr-4">{formatMoney(inv.amount)}</td>
                  <td className="py-2 pr-4 text-right">
                    <button
                      type="button"
                      className="text-xs font-medium text-red-600 hover:underline"
                      onClick={() => onRemove(inv.id)}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" onClick={onPrint} disabled={items.length === 0}>
          Print Transmittal ({items.length})
        </button>
        <button
          type="button"
          className="tab-button tab-button-inactive"
          onClick={onClear}
          disabled={items.length === 0}
        >
          Clear All
        </button>
      </div>
    </div>
  );
}
