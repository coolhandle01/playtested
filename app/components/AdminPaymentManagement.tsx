"use client";

import { Fragment, useEffect, useState } from "react";
import { getTesterTipChargeCurrency } from "@/lib/tester-tips/currency.mjs";
import { TESTER_TIP_PAYOUT_COUNTRY_GROUPS } from "@/lib/tester-tips/supported-countries";
import DisclosureControl from "./DisclosureControl";

type Summary = {
  recordedTips: number;
  settledTips: number;
  pendingTips: number;
  unreconciledTips: number;
  verifiedPlatformMarginGbpMinor: number;
  verifiedPlatformMarginTips: number;
  limited: boolean;
  totalTesterAccounts: number;
  legacyAccounts: number;
  legacyAwaitingMigration: number;
  standardActiveAccounts: number;
  standardPendingAccounts: number;
};
type CurrencyTotals = {
  currency: string;
  settledTips: number;
  tipRewardsMinor: number;
  platformFeesMinor: number;
  processingContributionsMinor: number;
  actualProcessingFeesMinor: number;
  actualFxFeesMinor: number;
  actualTotalStripeFeesMinor: number;
  testerReimbursementsMinor: number;
  processingShortfallsMinor: number;
  feeDataComplete: boolean;
};
type RecentTip = {
  id: string;
  status: string;
  createdAt: string;
  currency: string;
  cardIssuingCountry: string | null;
  cardIssuingCountryRecordedAt: string | null;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  tipAmountPence: number;
  platformFeePence: number;
  processingContributionPence: number;
  actualProcessingFeePence: number | null;
  actualFxFeePence: number | null;
  actualTotalStripeFeePence: number | null;
  testerReimbursementPence: number;
  shortfallPence: number;
  reconciliationStatus: string;
};
type Rule = {
  id: string;
  payoutCountry: string;
  chargeCurrency: string;
  settlementCurrency: string;
  cardOrigin: string;
  processingRateBps: number;
  processingFixedPence: number;
  fxRateBps: number;
  fxFixedPence: number;
  enabled: boolean;
  verified: boolean;
  verificationReference: string | null;
  verificationNotes: string | null;
  updatedAt: string;
};
type PricingForm = {
  payoutCountry: string;
  cardOrigin: string;
  processingRateBps: string;
  processingFixedMinor: string;
  fxRateBps: string;
  fxFixedMinor: string;
  verificationReference: string;
  verificationNotes: string;
  enabled: boolean;
};
const emptyPricingForm = (): PricingForm => ({
  payoutCountry: "GB",
  cardOrigin: "domestic",
  processingRateBps: "",
  processingFixedMinor: "",
  fxRateBps: "",
  fxFixedMinor: "",
  verificationReference: "",
  verificationNotes: "",
  enabled: false,
});
type StripeEvidence = {
  accountFlow: string;
  paymentIntent: { id: string; status: string | null; amount: number | null; currency: string | null };
  charge: { id: string; amount: number | null; amountRefunded: number | null; currency: string | null; balanceTransactionId: string; destinationAccountId: string | null; transferId: string | null };
  balanceTransaction: { id: string; amount: number | null; fee: number | null; net: number | null; currency: string | null; exchangeRate: number | null; feeDetails: { type: string | null; amount: number | null; currency: string | null; description: string | null }[] };
  fxFeeTransactions: { id: string | null; amount: number | null; fee: number | null; net: number | null; currency: string | null; exchangeRate: number | null; feeDetails: { type: string | null; amount: number | null; currency: string | null; description: string | null }[] }[];
  applicationFee: { id: string | null; amount: number | null; amountRefunded: number | null; currency: string | null; balanceTransactionId: string | null } | null;
};
type EvidenceState = { loading: boolean; error?: string; data?: StripeEvidence };
type Result = { summary: Summary; currencyTotals: CurrencyTotals[]; recent: RecentTip[]; rules: Rule[] };

const moneyInCurrency = (value: number | null, currency: string | null) =>
  value === null ? "Not available" : currency
    ? (value / 100).toLocaleString("en-GB", { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : String(value);

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="min-w-0 rounded-lg border border-white/10 bg-[#090b0a] p-4">
    <p className="text-xs text-zinc-400">{label}</p>
    <p className="mt-2 break-words text-xl font-semibold tabular-nums text-zinc-100">{value}</p>
    {detail && <p className="mt-1 text-xs leading-5 text-zinc-500">{detail}</p>}
  </div>;
}

function Results() {
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [stripeEvidence, setStripeEvidence] = useState<Record<string, EvidenceState>>({});
  const [pricingForm, setPricingForm] = useState<PricingForm>(emptyPricingForm);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [pricingSaving, setPricingSaving] = useState(false);
  const [pricingError, setPricingError] = useState("");
  const [pricingMessage, setPricingMessage] = useState("");
  const expectedChargeCurrency = getTesterTipChargeCurrency(pricingForm.payoutCountry) ?? "";

  function editPricingRule(rule: Rule) {
    setEditingRuleId(rule.id);
    setPricingForm({
      payoutCountry: rule.payoutCountry,
      cardOrigin: rule.cardOrigin,
      processingRateBps: String(rule.processingRateBps),
      processingFixedMinor: String(rule.processingFixedPence),
      fxRateBps: String(rule.fxRateBps),
      fxFixedMinor: String(rule.fxFixedPence),
      verificationReference: rule.verificationReference ?? "",
      verificationNotes: rule.verificationNotes ?? "",
      enabled: rule.enabled,
    });
    setPricingError("");
    setPricingMessage("");
  }

  function resetPricingForm() {
    setEditingRuleId(null);
    setPricingForm(emptyPricingForm());
    setPricingError("");
    setPricingMessage("");
  }

  function updatePricingNumber(key: "processingRateBps" | "processingFixedMinor" | "fxRateBps" | "fxFixedMinor", value: string) {
    setPricingForm(current => ({
      ...current,
      [key]: value,
      verificationReference: "",
      verificationNotes: "",
      enabled: false,
    }));
  }

  async function savePricingRule(event: { preventDefault(): void }) {
    event.preventDefault();
    setPricingSaving(true);
    setPricingError("");
    setPricingMessage("");
    try {
      const numericFields = [
        pricingForm.processingRateBps,
        pricingForm.processingFixedMinor,
        pricingForm.fxRateBps,
        pricingForm.fxFixedMinor,
      ];
      if (numericFields.some(value => !/^\d+$/.test(value))) {
        throw new Error("Enter whole-number basis points and minor currency units for every fee field.");
      }
      const response = await fetch("/api/admin/payment-management/pricing-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payoutCountry: pricingForm.payoutCountry,
          chargeCurrency: expectedChargeCurrency,
          settlementCurrency: expectedChargeCurrency,
          cardOrigin: pricingForm.cardOrigin,
          processingRateBps: Number(pricingForm.processingRateBps),
          processingFixedMinor: Number(pricingForm.processingFixedMinor),
          fxRateBps: Number(pricingForm.fxRateBps),
          fxFixedMinor: Number(pricingForm.fxFixedMinor),
          verificationReference: pricingForm.verificationReference,
          verificationNotes: pricingForm.verificationNotes,
          enabled: pricingForm.enabled,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.rule) {
        throw new Error(result.error || "The pricing rule could not be saved.");
      }
      setPricingMessage(pricingForm.enabled
        ? "Verified pricing rule saved and enabled."
        : "Pricing rule saved disabled. It will not be used by checkout.");
      setEditingRuleId(result.rule.id);
      setRetry(value => value + 1);
    } catch (cause) {
      setPricingError(cause instanceof Error ? cause.message : "The pricing rule could not be saved.");
    } finally {
      setPricingSaving(false);
    }
  }

  async function loadStripeEvidence(tipId: string) {
    setStripeEvidence(current => ({ ...current, [tipId]: { loading: true } }));
    try {
      const response = await fetch(`/api/admin/payment-management/stripe-evidence?tipId=${encodeURIComponent(tipId)}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Stripe evidence could not be retrieved.");
      setStripeEvidence(current => ({ ...current, [tipId]: { loading: false, data: result } }));
    } catch (cause) {
      setStripeEvidence(current => ({
        ...current,
        [tipId]: { loading: false, error: cause instanceof Error ? cause.message : "Stripe evidence could not be retrieved." },
      }));
    }
  }

  useEffect(() => {
    let active = true;
    void fetch("/api/admin/payment-management", { cache: "no-store" })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Payment management is unavailable.");
        if (active) { setData(result); setError(""); }
      })
      .catch(cause => {
        if (active) setError(cause instanceof Error ? cause.message : "Payment management is unavailable.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry]);

  return <div className="space-y-5 border-t border-white/10 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs leading-5 text-zinc-500">Payment reporting and evidence-backed pricing management. Connected-account eligibility and corridor pricing must still be verified before enabling a rule.</p>
      <button type="button" onClick={() => { setLoading(true); setRetry(value => value + 1); }} className="rounded-lg border border-white/20 px-3 py-2 text-sm hover:bg-white/5">Refresh payment data</button>
    </div>
    {loading && <p role="status" className="text-sm text-zinc-400">Loading payment records…</p>}
    {error && <p role="alert" className="rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-200">{error}</p>}
    {data && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Settled tips" value={data.summary.settledTips.toLocaleString("en-GB")} detail={`${data.summary.pendingTips} awaiting completion`}/>
        <Metric label="Awaiting reconciliation" value={data.summary.unreconciledTips.toLocaleString("en-GB")}/>
        <Metric label="Verified net platform margin" value={moneyInCurrency(data.summary.verifiedPlatformMarginGbpMinor,"gbp")} detail={`Audited across ${data.summary.verifiedPlatformMarginTips} Standard-managed tips`}/>
        <Metric label="Tester accounts" value={data.summary.totalTesterAccounts.toLocaleString("en-GB")}/>
        <Metric label="Legacy accounts to migrate" value={data.summary.legacyAwaitingMigration.toLocaleString("en-GB")} detail={`${data.summary.legacyAccounts} existing legacy accounts identified`}/>
        <Metric label="New Stripe accounts active" value={data.summary.standardActiveAccounts.toLocaleString("en-GB")} detail={`${data.summary.standardPendingAccounts} awaiting verification`}/>
      </div>
      <section className="space-y-3">
        <h3 className="font-semibold text-zinc-100">Settled payment totals by currency</h3>
        <p className="text-xs text-zinc-500">Currency totals are kept separate. Values in GBP, USD, CAD and EEA currencies are never added together.</p>
        {!data.currencyTotals.length ? <p className="text-sm text-zinc-400">No settled tip payments yet.</p> :
          <div className="grid gap-3 xl:grid-cols-2">{data.currencyTotals.map(row=>
            <section key={row.currency} className="space-y-3 rounded-lg border border-white/10 bg-[#090b0a] p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="font-semibold text-zinc-100">{row.currency.toUpperCase()}</h4>
                <span className="text-xs text-zinc-500">{row.settledTips} settled {row.settledTips === 1 ? "tip" : "tips"}</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Metric label="Tester rewards" value={moneyInCurrency(row.tipRewardsMinor,row.currency)}/>
                <Metric label="Playtested fees" value={moneyInCurrency(row.platformFeesMinor,row.currency)}/>
                <Metric label="Processing contributions" value={moneyInCurrency(row.processingContributionsMinor,row.currency)}/>
                <Metric label="Actual processing fees" value={moneyInCurrency(row.actualProcessingFeesMinor,row.currency)} detail={row.feeDataComplete ? "Recorded for all settled tips in this currency" : "Some tips are awaiting actual fee data"}/>
                <Metric label="Actual FX fees" value={moneyInCurrency(row.actualFxFeesMinor,row.currency)}/>
                <Metric label="Total Stripe fees recorded" value={moneyInCurrency(row.actualTotalStripeFeesMinor,row.currency)}/>
                <Metric label="Tester reimbursements" value={moneyInCurrency(row.testerReimbursementsMinor,row.currency)}/>
                <Metric label="Processing shortfalls" value={moneyInCurrency(row.processingShortfallsMinor,row.currency)}/>
              </div>
            </section>)}</div>}
      </section>
      {data.summary.limited && <p className="text-xs text-amber-200">The report is limited to the latest 5,000 tip records.</p>}
      <section className="space-y-3">
        <h3 className="font-semibold text-zinc-100">Processing pricing rules</h3>
        <form onSubmit={savePricingRule} className="space-y-4 rounded-lg border border-white/10 bg-[#090b0a] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h4 className="font-semibold text-zinc-100">{editingRuleId ? "Edit processing pricing rule" : "Add processing pricing rule"}</h4>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-zinc-500">
                Only enter rates verified for this specific Stripe account and payout corridor. Enabling requires a dated account-verification or Stripe Support reference and supporting notes. Disabled rules never affect checkout.
              </p>
            </div>
            {editingRuleId && <button type="button" onClick={resetPricingForm} className="rounded-md border border-white/20 px-3 py-2 text-xs hover:bg-white/5">New rule</button>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Payout country</span>
              <select value={pricingForm.payoutCountry} onChange={event => { setPricingForm(value => ({ ...value, payoutCountry: event.target.value, processingRateBps: "", processingFixedMinor: "", fxRateBps: "", fxFixedMinor: "", verificationReference: "", verificationNotes: "", enabled: false })); setEditingRuleId(null); }} className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100">
                {TESTER_TIP_PAYOUT_COUNTRY_GROUPS.map(group => <optgroup key={group.label} label={group.label}>
                  {group.countries.map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
                </optgroup>)}
              </select>
            </label>
            <div className="space-y-1 text-xs text-zinc-400">
              <span className="block">Charge / settlement currency</span>
              <p className="rounded-md border border-white/10 bg-[#141714] px-3 py-2 text-sm font-semibold text-zinc-100">{expectedChargeCurrency ? expectedChargeCurrency.toUpperCase() : "Unsupported"}</p>
              <p className="text-[11px] text-zinc-500">Automatically mapped from the payout country. Mismatched settlement is blocked.</p>
            </div>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Card-origin pricing group</span>
              <select value={pricingForm.cardOrigin} onChange={event => { setPricingForm(value => ({ ...value, cardOrigin: event.target.value, verificationReference: "", verificationNotes: "", enabled: false })); setEditingRuleId(null); }} className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100">
                <option value="domestic">Domestic</option>
                <option value="eea">EEA</option>
                <option value="uk">UK-issued card</option>
                <option value="international">International</option>
                <option value="unknown">Unknown / conservative ceiling</option>
              </select>
            </label>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Processing rate (basis points)</span>
              <input inputMode="numeric" pattern="[0-9]*" value={pricingForm.processingRateBps} onChange={event => updatePricingNumber("processingRateBps", event.target.value)} placeholder="e.g. 150" className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100"/>
            </label>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Fixed processing amount ({expectedChargeCurrency.toUpperCase()} minor units)</span>
              <input inputMode="numeric" pattern="[0-9]*" value={pricingForm.processingFixedMinor} onChange={event => updatePricingNumber("processingFixedMinor", event.target.value)} placeholder="e.g. 20" className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100"/>
            </label>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>FX rate (basis points)</span>
              <input inputMode="numeric" pattern="[0-9]*" value={pricingForm.fxRateBps} onChange={event => updatePricingNumber("fxRateBps", event.target.value)} placeholder="0 when none" className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100"/>
            </label>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Fixed FX amount ({expectedChargeCurrency.toUpperCase()} minor units)</span>
              <input inputMode="numeric" pattern="[0-9]*" value={pricingForm.fxFixedMinor} onChange={event => updatePricingNumber("fxFixedMinor", event.target.value)} placeholder="0 when none" className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100"/>
            </label>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Dated verification reference</span>
              <input value={pricingForm.verificationReference} onChange={event => setPricingForm(value => ({ ...value, verificationReference: event.target.value }))} placeholder="ACCOUNT_VERIFIED:YYYY-MM-DD:reference or STRIPE_SUPPORT_CASE:..." className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100"/>
            </label>
            <label className="space-y-1 text-xs text-zinc-400">
              <span>Verification notes</span>
              <textarea value={pricingForm.verificationNotes} onChange={event => setPricingForm(value => ({ ...value, verificationNotes: event.target.value }))} rows={2} placeholder="Record the Stripe account, pricing source, payout eligibility and corridor evidence." className="w-full rounded-md border border-white/15 bg-[#141714] px-3 py-2 text-sm text-zinc-100"/>
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm text-zinc-200">
              <input type="checkbox" checked={pricingForm.enabled} onChange={event => setPricingForm(value => ({ ...value, enabled: event.target.checked }))} className="h-4 w-4 accent-emerald-400"/>
              Enable this rule for checkout
            </label>
            <button type="submit" disabled={pricingSaving || !expectedChargeCurrency} className="rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-4 py-2 text-sm font-semibold text-emerald-200 hover:bg-emerald-400/15 disabled:cursor-not-allowed disabled:opacity-50">
              {pricingSaving ? "Saving…" : pricingForm.enabled ? "Save and enable verified rule" : "Save disabled rule"}
            </button>
          </div>
          {pricingError && <p role="alert" className="text-sm text-amber-200">{pricingError}</p>}
          {pricingMessage && <p role="status" className="text-sm text-emerald-300">{pricingMessage}</p>}
        </form>
        {!data.rules.length ? <p className="text-sm text-amber-200">No pricing rules are configured. New tip checkouts remain blocked until verified rules are added.</p> :
          <div className="overflow-x-auto rounded-lg border border-white/10">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-white/5 text-xs text-zinc-400"><tr>{["Payout country / charge","Settlement currency","Card origin","Rate","Fixed fee","FX rate","Status",""].map((label,index)=><th key={index} className="p-3">{label}</th>)}</tr></thead>
              <tbody>{data.rules.map(rule=><tr key={rule.id} className="border-t border-white/10">
                <td className="p-3">{rule.payoutCountry} · {rule.chargeCurrency.toUpperCase()}</td>
                <td className="p-3">{rule.settlementCurrency.toUpperCase()}</td>
                <td className="p-3 capitalize">{rule.cardOrigin}</td>
                <td className="p-3 tabular-nums">{(rule.processingRateBps / 100).toFixed(2)}%</td>
                <td className="p-3 tabular-nums">{moneyInCurrency(rule.processingFixedPence, rule.chargeCurrency)}</td>
                <td className="p-3 tabular-nums">{(rule.fxRateBps / 100).toFixed(2)}% + {moneyInCurrency(rule.fxFixedPence, rule.chargeCurrency)}</td>
                <td className="p-3">{rule.enabled && rule.verified ? <span className="text-emerald-300">Enabled · verified</span> : <span className="text-amber-200">Disabled / unverified</span>}</td>
                <td className="p-3"><button type="button" onClick={() => editPricingRule(rule)} className="rounded-md border border-white/20 px-2 py-1 text-xs hover:bg-white/5">Edit</button></td>
              </tr>)}</tbody>
            </table>
          </div>}
      </section>
      <section className="space-y-3">
        <h3 className="font-semibold text-zinc-100">Recent tip payments</h3>
        {!data.recent.length ? <p className="text-sm text-zinc-400">No tip records yet.</p> :
          <div className="overflow-x-auto rounded-lg border border-white/10">
            <table className="w-full min-w-[1100px] text-left text-sm">
              <thead className="bg-white/5 text-xs text-zinc-400"><tr>{["Date","Status","Currency","Card country","Stripe references","Tester reward","Platform fee","Contribution","Processing fee","FX fee","Total Stripe fee","Reimbursed","Shortfall","Reconciliation","Stripe evidence"].map(label=><th key={label} className="p-3">{label}</th>)}</tr></thead>
              <tbody>{data.recent.map(tip=>{ const evidence = stripeEvidence[tip.id]; return <Fragment key={tip.id}><tr key={tip.id} className="border-t border-white/10">
                <td className="p-3 whitespace-nowrap">{new Date(tip.createdAt).toLocaleString("en-GB")}</td>
                <td className="p-3 capitalize">{tip.status.replaceAll("_"," ")}</td>
                <td className="p-3 font-semibold">{tip.currency.toUpperCase()}</td>
                <td className="p-3">{tip.cardIssuingCountry ?? "Not reported"}</td>
                <td className="p-3 text-xs"><div className="space-y-1">{tip.stripePaymentIntentId && <div><span className="text-zinc-500">PI </span><code>{tip.stripePaymentIntentId}</code></div>}{tip.stripeChargeId && <div><span className="text-zinc-500">Charge </span><code>{tip.stripeChargeId}</code></div>}{!tip.stripePaymentIntentId && !tip.stripeChargeId && <span className="text-zinc-500">Not recorded</span>}</div></td>
                <td className="p-3">{moneyInCurrency(tip.tipAmountPence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.platformFeePence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.processingContributionPence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.actualProcessingFeePence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.actualFxFeePence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.actualTotalStripeFeePence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.testerReimbursementPence,tip.currency)}</td>
                <td className="p-3">{moneyInCurrency(tip.shortfallPence,tip.currency)}</td>
                <td className="p-3 capitalize">{tip.reconciliationStatus.replaceAll("_"," ")}</td>
                <td className="p-3">{tip.stripePaymentIntentId
                  ? <button type="button" onClick={() => void loadStripeEvidence(tip.id)} disabled={evidence?.loading}
                    className="rounded-md border border-white/20 px-2 py-1 text-xs hover:bg-white/5 disabled:opacity-50">
                    {evidence?.loading ? "Loading…" : evidence?.data ? "Refresh evidence" : "Retrieve evidence"}
                  </button>
                  : <span className="text-zinc-500">No PaymentIntent</span>}</td>
              </tr>
              {evidence?.error && <tr className="border-t border-white/10"><td colSpan={15} className="p-3 text-sm text-amber-200">{evidence.error}</td></tr>}
              {evidence?.data && <tr className="border-t border-white/10 bg-white/[0.02]">
                <td colSpan={15} className="p-4">
                  <div className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-4">
                    <div><p className="text-zinc-500">Stripe flow</p><p className="mt-1 text-zinc-100">{evidence.data!.accountFlow.replaceAll("_"," ")}</p></div>
                    <div><p className="text-zinc-500">Charge</p><p className="mt-1 text-zinc-100">{evidence.data!.charge.id} · {moneyInCurrency(evidence.data!.charge.amount, evidence.data!.charge.currency)}</p></div>
                    <div><p className="text-zinc-500">Balance transaction fee</p><p className="mt-1 text-zinc-100">{moneyInCurrency(evidence.data!.balanceTransaction.fee, evidence.data!.balanceTransaction.currency)}</p></div>
                    <div><p className="text-zinc-500">Application fee</p><p className="mt-1 text-zinc-100">{evidence.data!.applicationFee ? moneyInCurrency(evidence.data!.applicationFee!.amount, evidence.data!.applicationFee!.currency) : "Not found"}</p></div>
                  </div>
                  <div className="mt-3 space-y-1">
                    <p className="text-zinc-500">Itemised Stripe fee details</p>
                    {evidence.data!.balanceTransaction.feeDetails.length
                      ? evidence.data!.balanceTransaction.feeDetails.map((fee, index) => <p key={index} className="text-zinc-300">{fee.type ?? "Unknown"}: {moneyInCurrency(fee.amount, fee.currency)}{fee.description ? ` · ${fee.description}` : ""}</p>)
                      : <p className="text-zinc-400">Stripe returned no itemised fee details.</p>}
                  </div>
                  <div className="mt-3 space-y-1">
                    <p className="text-zinc-500">Separate platform FX fee transactions</p>
                    {evidence.data!.fxFeeTransactions.length
                      ? evidence.data!.fxFeeTransactions.map((fee, index) => <p key={fee.id ?? index} className="text-zinc-300">{moneyInCurrency(fee.fee ?? fee.amount, fee.currency)} · {fee.id ?? "Stripe FX fee"}</p>)
                      : <p className="text-zinc-400">No separate Stripe FX fee transaction was returned for this Charge.</p>}
                  </div>
                  <p className="mt-3 text-xs text-zinc-500">Read-only Stripe API evidence. No refunds, reimbursements or ledger changes were made.</p>
                </td>
              </tr>}</Fragment>; })}</tbody>
            </table>
          </div>}
      </section>
    </>}
  </div>;
}

export default function AdminPaymentManagement() {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return <section className="mb-8 overflow-hidden rounded-2xl border border-zinc-800 bg-[#101210]">
    <button type="button" aria-expanded={open} aria-controls="admin-payment-management-panel"
      onClick={() => { setOpen(value => !value); setLoaded(true); }}
      className="flex min-h-14 w-full items-center justify-between gap-4 p-5 text-left focus-visible:outline-2 focus-visible:outline-emerald-300">
      <span><span className="block text-lg font-semibold">Payment Management</span>
        <span className="mt-1 block text-sm text-zinc-500">Tips, Stripe processing costs, tester reimbursements, pricing rules and reconciliation.</span></span>
      <DisclosureControl expanded={open}/>
    </button>
    <div id="admin-payment-management-panel" hidden={!open}>{loaded && <Results/>}</div>
  </section>;
}
