"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase";
import { TESTER_TIP_PAYOUT_COUNTRY_GROUPS } from "@/lib/tester-tips/supported-countries";

export default function TesterPayoutSetup() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<"checking" | "not_connected" | "pending" | "active" | "currency_unsupported" | "unavailable">("checking");
  const [tipTotals, setTipTotals] = useState<Array<{ currency: string; total: number; count: number }>>([]);
  const [payoutCountry, setPayoutCountry] = useState("");
  const [accountCountry, setAccountCountry] = useState<string | null>(null);
  const [hasLegacyExpressAccount, setHasLegacyExpressAccount] = useState(false);
  const [pricingModel, setPricingModel] = useState<{ feeCollector: string; lossesCollector: string; dashboard: string } | null>(null);
  const [settlementCurrency, setSettlementCurrency] = useState<string | null>(null);
  const payoutCountries: Array<[string, string]> = TESTER_TIP_PAYOUT_COUNTRY_GROUPS.flatMap(group =>
    group.countries.map(([code, name]) => [code, name] as [string, string])
  );

  useEffect(() => {
    let mounted = true;
    void createClient().rpc("get_my_tester_tip_totals").then(({ data, error }) => {
      if (!mounted || error) return;
      const rows = Array.isArray(data) ? data : [];
      const totals = rows.flatMap((row: { currency?: unknown; total_tip_amount_pence?: unknown; tip_count?: unknown }) => {
        const currency = typeof row.currency === "string" ? row.currency.toLowerCase() : "";
        const total = Number(row.total_tip_amount_pence);
        const count = Number(row.tip_count);
        if (!/^[a-z]{3}$/.test(currency) || !Number.isSafeInteger(total) ||
            total < 0 || !Number.isSafeInteger(count) || count < 0) return [];
        return [{ currency, total, count }];
      });
      setTipTotals(totals);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (window.location.hash !== "#tester-payouts") return;

    window.requestAnimationFrame(() => {
      document.getElementById("tester-payouts")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    let checking = false;

    async function refreshStatus() {
      if (checking) return;
      checking = true;
      try {
        const response = await fetch("/api/tester-tips/connect/status", { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!mounted) return;
        if (!response.ok) { setStatus("unavailable"); return; }
        if (!data.connected) {
          setAccountCountry(null);
          setHasLegacyExpressAccount(data.hasLegacyExpressAccount === true);
          setStatus("not_connected");
          return;
        }
        setHasLegacyExpressAccount(false);
        setPricingModel({
          feeCollector: typeof data.feeCollector === "string" ? data.feeCollector : "unknown",
          lossesCollector: typeof data.lossesCollector === "string" ? data.lossesCollector : "unknown",
          dashboard: typeof data.dashboard === "string" ? data.dashboard : "unknown",
        });
        if (typeof data.country === "string") { setAccountCountry(data.country); setPayoutCountry(data.country); }
        setSettlementCurrency(typeof data.settlementCurrency === "string" ? data.settlementCurrency.toUpperCase() : null);
        setStatus(data.canReceiveTips === true ? "active" : data.ready === true && data.tipCurrencySupported === false ? "currency_unsupported" : "pending");
      } catch {
        if (mounted) setStatus("unavailable");
      } finally {
        checking = false;
      }
    }

    void refreshStatus();
    const handleFocus = () => { void refreshStatus(); };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void refreshStatus();
    };
    window.addEventListener("focus", handleFocus);
    window.addEventListener("pageshow", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      mounted = false;
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("pageshow", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  async function startSetup() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/tester-tips/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country: payoutCountry }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.url !== "string") {
        throw new Error(typeof data.error === "string" ? data.error : "Unable to start payout setup.");
      }
      window.location.assign(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start payout setup.");
      setBusy(false);
    }
  }

  async function openStripeDashboard() {
    if (busy) return;

    // Open synchronously from the click handler so popup blockers recognise
    // this as user initiated. Navigate only after the secure URL is returned.
    const dashboardWindow = window.open("about:blank", "_blank");
    if (!dashboardWindow) {
      setError("Your browser blocked the new Stripe tab. Allow pop-ups for Playtested, then try again.");
      return;
    }
    dashboardWindow.opener = null;
    dashboardWindow.document.title = "Opening Stripe Dashboard";

    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/tester-tips/connect/dashboard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.url !== "string") {
        throw new Error(typeof data.error === "string" ? data.error : "Unable to open your Stripe dashboard.");
      }
      dashboardWindow.location.replace(data.url);
      setBusy(false);
    } catch (cause) {
      if (!dashboardWindow.closed) dashboardWindow.close();
      setError(cause instanceof Error ? cause.message : "Unable to open your Stripe dashboard.");
      setBusy(false);
    }
  }

  return (
    <section id="tester-payouts" className="mt-8 scroll-mt-8 rounded-2xl border border-[#77f29b]/20 bg-[#0d110f] p-5 sm:p-7">
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#77f29b]">Tester rewards</p>
      <h2 className="mt-2 text-lg font-semibold text-white">Set up tip payouts</h2>
      {tipTotals.length > 0 && <div className="mt-4 rounded-lg border border-[#77f29b]/20 bg-[#77f29b]/[0.04] p-4"><p className="text-xs font-medium text-zinc-400">Playtested tips received</p><div className="mt-2 space-y-2">{tipTotals.map(row => <div key={row.currency} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"><p className="text-xl font-bold text-[#aef8c2]">{new Intl.NumberFormat("en-GB", { style: "currency", currency: row.currency.toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(row.total / 100)}</p><p className="text-xs text-zinc-500">{row.count} {row.count === 1 ? "paid tip" : "paid tips"}</p></div>)}</div><p className="mt-2 text-xs text-zinc-500">Totals are shown separately by currency and are separate from your overall Stripe balance and payout schedule.</p></div>}
      <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
        Connect a Stripe account to receive tips from developers when they find your accepted feedback particularly useful. Stripe securely collects your identity and bank details. Your personal details are not shown to the developer.
      </p>
      {hasLegacyExpressAccount && status === "not_connected" && (
        <div className="mt-4 rounded-lg border border-amber-300/25 bg-amber-300/[0.06] p-4">
          <p className="text-sm font-semibold text-amber-100">A new Stripe setup is required</p>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            Your existing Stripe Express account cannot be converted in place. To receive new Playtested tips, create a new Stripe account using the secure setup below. Your existing Express account and historical Playtested tip records are not deleted.
          </p>
        </div>
      )}
      {(status === "not_connected" || status === "pending") && (
        <div className="mt-4 rounded-lg border border-[#77f29b]/20 bg-[#77f29b]/[0.04] p-4">
          <p className="text-sm font-semibold text-[#aef8c2]">New Stripe account setup</p>
          <p className="mt-2 text-sm leading-6 text-zinc-300">
            Playtested now uses a new Stripe Merchant account with Stripe-managed pricing. Stripe is responsible for collecting payment-processing fees and covering connected-account negative balances.
          </p>
        </div>
      )}
      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="w-full max-w-xs">
          <label htmlFor="tester-payout-country" className="mb-2 block text-xs font-medium text-zinc-400">Country where your Stripe account is registered</label>
          {status === "not_connected" || status === "checking" ? (
            <select id="tester-payout-country" value={payoutCountry} onChange={event => setPayoutCountry(event.target.value)}
              disabled={busy || status === "checking"}
              className="w-full rounded-lg border border-white/10 bg-[#090b0a] px-3 py-3 text-sm text-white disabled:opacity-60">
              <option value="">Select your Stripe account country</option>
              {TESTER_TIP_PAYOUT_COUNTRY_GROUPS.map(group => <optgroup key={group.label} label={group.label}>{group.countries.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</optgroup>)}
            </select>
          ) : (
            <p className="rounded-lg border border-white/10 bg-[#090b0a] px-3 py-3 text-sm text-white">
              {payoutCountries.find(([code]) => code === (accountCountry ?? payoutCountry))?.[1] ?? accountCountry ?? "Stripe account country"}
            </p>
          )}
            <p className="mt-2 text-xs leading-5 text-zinc-500">Choose the country where you legally live or your business is registered for this Stripe account. Do not choose the country of the developer or the payment card. Stripe locks the account country after creation.</p>
      </div>
        <button type="button" onClick={() => void (status === "active" || status === "currency_unsupported" ? openStripeDashboard() : startSetup())} disabled={busy || status === "checking" || (status === "not_connected" && !payoutCountry)}
          className="rounded-lg bg-[#77f29b] px-5 py-3 text-sm font-bold text-[#071009] transition hover:bg-[#8af6a8] disabled:cursor-wait disabled:opacity-50">
          {busy ? "Opening Stripe..." : status === "checking" ? "Checking Stripe..." : status === "pending" ? "Continue Stripe setup" : status === "active" || status === "currency_unsupported" ? "Manage Stripe Account" : "Set up Stripe payouts"}
        </button>
      </div>
      {(status === "not_connected" || status === "pending") && (
        <p className="mt-3 text-xs leading-5 text-zinc-500">
          Stripe may offer to reuse business and payout details from an existing Stripe account. This completes your new Playtested payout account; it does not reconnect or replace your existing Stripe account.
        </p>
      )}
      {status === "active" && (
        <div role="status" className="mt-3 rounded-lg border border-[#77f29b]/25 bg-[#77f29b]/[0.05] p-4">
          <p className="text-sm font-semibold text-[#77f29b]">Stripe-managed pricing verified</p>
          <p className="mt-1 text-sm text-zinc-300">Your account is configured with Stripe as the fee collector and loss-liability provider, with the full Stripe Dashboard.</p>
          <p className="mt-2 text-xs text-zinc-500">Verified settings: fees collector {pricingModel?.feeCollector ?? "unknown"} · losses collector {pricingModel?.lossesCollector ?? "unknown"} · dashboard {pricingModel?.dashboard ?? "unknown"}.</p>
        </div>
      )}
      {status === "pending" && <p role="status" className="mt-3 text-sm text-amber-200">Stripe still needs information or payout activation before your account can receive tips. Complete the secure setup, then return here to check again.</p>}
      {status === "currency_unsupported" && (
        <p role="status" className="mt-3 text-sm text-amber-200">
          Your Stripe account is correctly configured for Stripe-managed pricing, but its primary settlement currency ({settlementCurrency ?? "unverified"}) is not yet supported for tips. Playtested is keeping tips disabled for this account until local-currency checkout and refund reconciliation are fully verified. No payment can be started.
        </p>
      )}
      {status === "checking" && <p className="mt-3 text-xs text-zinc-500">Checking Stripe account status...</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
      <p className="mt-3 text-xs leading-5 text-zinc-500">Stripe determines eligibility and payout timing. You must complete its verification before tips can be sent.</p>
    </section>
  );
}
