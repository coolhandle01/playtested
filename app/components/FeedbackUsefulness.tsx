"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase";
import { showToast } from "./ToastHost";

export type FeedbackUsefulnessValue = "useful" | "not_useful" | null;
type Usefulness = Exclude<FeedbackUsefulnessValue, null>;

type UsefulnessRow = {
  usefulness: Usefulness | null;
  marked_at: string | null;
};
type UsefulnessRequest = {
  testId: string;
  prefetched: boolean;
  initialRating: FeedbackUsefulnessValue;
  onRatingChange?: (testId: string, value: FeedbackUsefulnessValue) => void;
};
type TipStatus = { status:string; tip_amount_pence:number; currency?:string; paid_at:string|null };
type UsefulnessState = {
  request: UsefulnessRequest;
  value: Usefulness | null;
  loading: boolean;
  error: string;
};

const formatMoney = (amountMinor: number, currency: string) => new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: currency.toUpperCase(),
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
}).format(amountMinor / 100);

export default function FeedbackUsefulness({ testId, onRatingChange, initialRating = null, prefetched = false }: {
  testId: string;
  onRatingChange?: (testId: string, value: FeedbackUsefulnessValue) => void;
  initialRating?: FeedbackUsefulnessValue;
  prefetched?: boolean;
}) {
  const request = useMemo(() => ({testId, prefetched, initialRating, onRatingChange}), [testId, prefetched, initialRating, onRatingChange]);
  const [feedbackState, setFeedbackState] = useState<UsefulnessState>(() => ({
    request,
    value: prefetched ? initialRating : null,
    loading: !prefetched,
    error: "",
  }));
  const matchesRequest = feedbackState.request === request;
  const value = matchesRequest ? feedbackState.value : prefetched ? initialRating : null;
  const loading = matchesRequest ? feedbackState.loading : !prefetched;
  const error = matchesRequest ? feedbackState.error : "";
  const [busy, setBusy] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reasonDraft, setReasonDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [tipOpen, setTipOpen] = useState(false);
  const [tipAmount, setTipAmount] = useState("10.00");
  const [tipCurrency, setTipCurrency] = useState("gbp");
  const [tipCurrencyLoading, setTipCurrencyLoading] = useState(false);
  const [tipCurrencyReady, setTipCurrencyReady] = useState(false);
  const [tipSelfTestQuoteOnly, setTipSelfTestQuoteOnly] = useState(false);
  const [tipMinimumAmountPence, setTipMinimumAmountPence] = useState(500);
  const [tipMaximumAmountPence, setTipMaximumAmountPence] = useState(3000);
  const [tipPresetAmountsPence, setTipPresetAmountsPence] = useState([500, 1000, 1500]);
  const [cardCountryEstimate, setCardCountryEstimate] = useState("GB");
  const [previewPayoutCountry, setPreviewPayoutCountry] = useState("GB");
  const [customTipSelected, setCustomTipSelected] = useState(false);
  const [tipQuote, setTipQuote] = useState<{tipAmountPence:number;platformFeePence:number;processingFeeAllowancePence:number|null;applicationFeeAmountPence?:number;totalAmountPence:number|null;currency?:string;processingFeePolicy?:string;feeVerificationPending?:boolean;pricingPreviewOnly?:boolean;pricingBasis?:string;pricingSourceUrl?:string;processingRateBps?:number;processingFixedMinor?:number;estimatedStripeProcessingFeeMinor?:number|null;estimatedStripeFxFeeMinor?:number|null;settlementCurrency?:string;payoutCountry?:string}|null>(null);
  const [authenticatedUserId, setAuthenticatedUserId] = useState<string | null>(null);
  const privateSandboxAllowed = testId === "c34faacc-5877-4ec6-93b4-b0ff67b62e80" && authenticatedUserId === "1281af8d-0681-4f06-8cfa-9b045b39e883";
  const [privateSandboxMode, setPrivateSandboxMode] = useState(false);
  const [tipQuoteBusy, setTipQuoteBusy] = useState(false);
  const [tipCheckoutBusy, setTipCheckoutBusy] = useState(false);
  const [tipError, setTipError] = useState("");
  const [tipStatus,setTipStatus]=useState<TipStatus|null>(null);
  const [tipStatusLoading,setTipStatusLoading]=useState(true);
  const [tipStatusError,setTipStatusError]=useState("");

  useEffect(() => {
    let active = true;
    if (testId === "c34faacc-5877-4ec6-93b4-b0ff67b62e80") {
      void createClient().auth.getUser().then(({ data }) => {
        if (active) setAuthenticatedUserId(data.user?.id ?? null);
      }).catch(() => { if (active) setAuthenticatedUserId(null); });
    }
    return () => { active = false; };
  }, [testId]);

  async function refreshTipStatus(){
    const {data,error}=await createClient().rpc("get_developer_tester_tip",{p_test_id:testId});
    if(error){setTipStatusError("Tip payment status could not be checked. Refresh before trying again.");return;}
    const row=Array.isArray(data)?data[0]:null;
    setTipStatus(row&&typeof row.status==="string"?row as TipStatus:null);
    setTipStatusError("");
    if(row?.status==="paid")setTipOpen(false);
  }

  useEffect(()=>{
    let active=true;
    const load=async()=>{
      const {data,error}=await createClient().rpc("get_developer_tester_tip",{p_test_id:testId});
      if(!active)return;
      if(error){setTipStatusError("Tip payment status could not be checked. Refresh before trying again.");setTipStatusLoading(false);return;}
      const row=Array.isArray(data)?data[0]:null;
      setTipStatus(row&&typeof row.status==="string"?row as TipStatus:null);
      setTipStatusError("");setTipStatusLoading(false);
    };
    void load();
    const timer=window.setInterval(()=>{
      if(tipStatus?.status==="pending"||tipStatus?.status==="checkout_created"||tipStatus?.status==="payment_failed")void refreshTipStatus();
    },3000);
    return()=>{active=false;window.clearInterval(timer);};
  },[testId,tipStatus?.status]);

  useEffect(() => {
    let active = true;
    if (!tipOpen) return () => { active = false; };
    if (privateSandboxMode) {
      return () => { active = false; };
    }
    const params = new URLSearchParams({
      testId,
      cardCountry: cardCountryEstimate,
      currencyOnly: "1",
    });
    params.set("previewPayoutCountry", previewPayoutCountry);
    void fetch("/api/tester-tips/quote?" + params.toString(), { cache: "no-store" })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || typeof data.currency !== "string" ||
            !Number.isSafeInteger(data.minimumTipAmountPence) ||
            !Number.isSafeInteger(data.maximumTipAmountPence) ||
            !Array.isArray(data.presetTipAmountsPence) ||
            data.presetTipAmountsPence.length !== 3 ||
            data.presetTipAmountsPence.some((amount: unknown) => !Number.isSafeInteger(amount) || Number(amount) <= 0) ||
            data.minimumTipAmountPence <= 0 ||
            data.maximumTipAmountPence < data.minimumTipAmountPence) {
          throw new Error(data.error || "The tester's payout currency could not be verified.");
        }
        if (!active) return;
        setTipCurrency(data.currency.toLowerCase());
        setTipSelfTestQuoteOnly(data.selfTestQuoteOnly === true);
        setTipMinimumAmountPence(data.minimumTipAmountPence);
        setTipMaximumAmountPence(data.maximumTipAmountPence);
        setTipPresetAmountsPence(data.presetTipAmountsPence);
        if (!customTipSelected) setTipAmount((data.presetTipAmountsPence[1] / 100).toFixed(2));
        setTipCurrencyReady(true);
      })
      .catch(cause => {
        if (!active) return;
        setTipCurrencyReady(false);
        setTipError(cause instanceof Error ? cause.message : "The tester's payout currency could not be verified.");
      })
      .finally(() => {
        if (active) setTipCurrencyLoading(false);
      });

    return () => { active = false; };
  }, [tipOpen, privateSandboxMode, testId, cardCountryEstimate, customTipSelected, previewPayoutCountry]);

  async function loadTipQuote() {
    const parsed = Number(tipAmount);
    const pence = Math.round(parsed * 100);
    const minimum = privateSandboxMode ? 500 : tipMinimumAmountPence;
    const maximum = privateSandboxMode ? 3000 : tipMaximumAmountPence;
    if (!privateSandboxMode && !tipCurrencyReady) {
      setTipError("The tester's payout currency could not be verified. No payment has been started.");
      return;
    }
    if (!Number.isFinite(parsed) || !Number.isSafeInteger(pence) || pence < minimum || pence > maximum || Math.abs(parsed * 100 - pence) > 0.000001) {
      setTipError("Enter a tip between " + formatMoney(minimum, tipCurrency) + " and " + formatMoney(maximum, tipCurrency) + ".");
      return;
    }
    setTipQuoteBusy(true); setTipError(""); setTipQuote(null);
    try {
      if (privateSandboxMode) {
        const { data: authData, error: authError } = await createClient().auth.getSession();
        const token = authData.session?.access_token;
        if (authError || !token) throw new Error("Your live Playtested session could not be verified. Please sign in again.");
        const response = await fetch("https://playtested-preview.onrender.com/api/tester-tips/sandbox/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify({ tipAmountPence: pence, quoteOnly: true }),
        });
        const data = await response.json().catch(() => ({}));
        const breakdown = data?.breakdown;
        if (!response.ok || data?.sandbox !== true || !breakdown ||
            !Number.isSafeInteger(breakdown.tipAmountPence) ||
            !Number.isSafeInteger(breakdown.platformFeePence) ||
            (breakdown.processingFeeAllowancePence !== null && !Number.isSafeInteger(breakdown.processingFeeAllowancePence)) ||
            (breakdown.totalAmountPence !== null && !Number.isSafeInteger(breakdown.totalAmountPence))) {
          throw new Error(data.error || "Unable to calculate the private sandbox quote.");
        }
        setTipQuote({
          currency: "gbp",
          tipAmountPence: breakdown.tipAmountPence,
          platformFeePence: breakdown.platformFeePence,
          processingFeeAllowancePence: breakdown.processingFeeAllowancePence,
          totalAmountPence: breakdown.totalAmountPence,
          feeVerificationPending: data.feeVerificationPending === true,
        });
      } else {
        const quoteParams = new URLSearchParams({ tipAmountPence: String(pence), testId, cardCountry: cardCountryEstimate });
        if (tipSelfTestQuoteOnly) {
          quoteParams.set("selfTest", "1");
          quoteParams.set("previewPayoutCountry", previewPayoutCountry);
        }
        const response = await fetch("/api/tester-tips/quote?" + quoteParams.toString(), { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Unable to calculate the fee.");
        setTipQuote(data);
      }
    } catch (cause) {
      setTipError(cause instanceof Error ? cause.message : "Unable to calculate the fee.");
    } finally { setTipQuoteBusy(false); }
  }

  async function startTipCheckout() {
    const recovering = tipStatus?.status === "pending" || tipStatus?.status === "checkout_created" || tipStatus?.status === "payment_failed";
    const amountPence = recovering ? tipStatus.tip_amount_pence : tipQuote?.tipAmountPence;
    if (!amountPence || tipCheckoutBusy) return;
    setTipCheckoutBusy(true); setTipError("");
    try {
      let response: Response;
      if (privateSandboxMode) {
        const { data: authData, error: authError } = await createClient().auth.getSession();
        const token = authData.session?.access_token;
        if (authError || !token) throw new Error("Your live Playtested session could not be verified. Please sign in again.");
        response = await fetch("https://playtested-preview.onrender.com/api/tester-tips/sandbox/checkout", {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify({ tipAmountPence: amountPence }),
        });
      } else {
        response = await fetch("/api/tester-tips/checkout", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ testId, tipAmountPence: amountPence, cardCountryEstimate, returnUrl: window.location.pathname + window.location.search + window.location.hash }),
        });
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.url !== "string" || (privateSandboxMode && data.sandbox !== true)) throw new Error(data.error || "Unable to start checkout.");
      window.location.assign(data.url);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unable to start checkout.";
      setTipError(message);
      if (recovering) setTipStatusError(message);
      setTipCheckoutBusy(false);
    }
  }

  function updateFeedbackState(patch: Partial<UsefulnessState>) {
    setFeedbackState(previous => {
      const current = previous.request === request
        ? previous
        : {request, value:prefetched ? initialRating : null, loading:!prefetched, error:""};
      return {...current, ...patch, request};
    });
  }

  // A successful campaign-level batch prefetch completely avoids per-report calls.
  // If that RPC fails, fall back to the previous individual reader.
  useEffect(() => {
    if (request.prefetched) return;
    let active = true;
    const supabase = createClient();

    void Promise.resolve(supabase.rpc("get_test_feedback_usefulness_for_developer", { p_test_id: request.testId }))
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setFeedbackState({request,value:null,loading:false,error:"Feedback rating unavailable."});
          request.onRatingChange?.(request.testId, null);
        } else {
          const rows = (data ?? []) as UsefulnessRow[];
          const savedValue = rows[0]?.usefulness ?? null;
          setFeedbackState({request,value:savedValue,loading:false,error:""});
          request.onRatingChange?.(request.testId, savedValue);
        }
      })
      .catch(() => {
        if (!active) return;
        setFeedbackState({request,value:null,loading:false,error:"Feedback rating unavailable."});
        request.onRatingChange?.(request.testId, null);
      });

    return () => {
      active = false;
    };
  }, [request]);

  async function mark(next: Usefulness, explanation?: string) {
    if (loading || busy) return;
    const trimmed = explanation?.trim() ?? "";
    if (next === "not_useful" && (trimmed.length < 10 || trimmed.length > 500)) {
      updateFeedbackState({error:"Please explain why this feedback wasn't useful (10–500 characters)."});
      return;
    }
    setBusy(true);
    updateFeedbackState({error:""});
    setNotice("");
    try {
      const {data, error: failure} = await createClient().rpc("mark_test_feedback_usefulness", {
        p_test_id: testId, p_usefulness: next, p_reason: next === "not_useful" ? trimmed : null
      });
      if (failure) {
        updateFeedbackState({error:failure.message || "Could not save feedback rating."});
        showToast("Could not save feedback rating", "error");
        return;
      }
      const confirmedValue = (data as Usefulness | null) ?? next;
      updateFeedbackState({value:confirmedValue,error:""});
      onRatingChange?.(testId, confirmedValue);
      setReasonOpen(false);
      setReasonDraft("");
      setNotice(next === "not_useful" ? "Saved. Your explanation was sent privately to administrators." : "Feedback marked as useful.");
      showToast(next === "useful" ? "Feedback marked as useful" : "Feedback marked as not useful");
    } catch {
      updateFeedbackState({error:"Could not save feedback rating. Please try again."});
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-zinc-200">
            Was this feedback useful?
          </p>
          <p className="mt-1 text-xs leading-5 text-zinc-500">
            You earn +10 Developer XP once per accepted feedback review. Useful also awards the tester +5 XP once; Not useful awards no tester XP. Rating changes never repeat either reward.
          </p>
        </div>

        {tipStatus?.paid_at ? (
          <div className="rounded-lg border border-[#77f29b]/25 bg-[#77f29b]/[0.045] px-3 py-2 text-xs font-semibold text-[#aef8c2]" role="status">
            <span className="inline-flex items-center gap-2"><span aria-hidden="true">✓</span> Useful · Rating locked after tip sent</span>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2" aria-label="Feedback usefulness">
            <button
              type="button"
              disabled={loading || busy || tipStatusLoading || Boolean(tipStatusError)}
              aria-pressed={value === "useful"}
              onClick={() => void mark("useful")}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60 ${
                value === "useful"
                  ? "border-[#77f29b]/55 bg-[#77f29b]/12 text-[#aef8c2]"
                  : "border-white/15 text-zinc-300 hover:border-[#77f29b]/35 hover:text-white"
              }`}
            >
              Useful
            </button>
            <button
              type="button"
              disabled={loading || busy || tipStatusLoading || Boolean(tipStatusError)}
              aria-pressed={value === "not_useful"}
              onClick={() => { updateFeedbackState({error:""}); setNotice(""); setReasonOpen(true); }}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60 ${
                value === "not_useful"
                  ? "border-amber-300/45 bg-amber-300/[0.08] text-amber-100"
                  : "border-white/15 text-zinc-300 hover:border-white/30 hover:text-white"
              }`}
            >
              Not useful
            </button>
          </div>
        )}
      </div>

      {reasonOpen && !loading && !tipStatus?.paid_at && (
        <form onSubmit={(event) => {event.preventDefault();void mark("not_useful", reasonDraft);}}
          className="mt-3 min-w-0 space-y-3 rounded-lg border border-amber-300/25 bg-amber-300/[0.035] p-3 sm:p-4">
          <label htmlFor={"feedback-reason-" + testId} className="block text-sm font-semibold leading-6 text-amber-100">
            Can you explain why this wasn&apos;t useful feedback?
          </label>
          <textarea
            id={"feedback-reason-" + testId} required minLength={10} maxLength={500} rows={3}
            value={reasonDraft}
            onChange={(event) => {setReasonDraft(event.target.value);updateFeedbackState({error:""});}}
            placeholder="For example, the feedback didn't address the testing objectives or provide enough detail to act on."
            aria-describedby={"feedback-reason-counter-" + testId}
            className="block w-full min-w-0 resize-y rounded-lg border border-white/20 bg-[#0d120f] p-3 text-sm leading-6 text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-amber-300/70 focus:ring-1 focus:ring-amber-300/35"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p id={"feedback-reason-counter-" + testId} className="text-xs text-zinc-400">10–500 characters required · {reasonDraft.length}/500</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => {setReasonOpen(false);setReasonDraft("");updateFeedbackState({error:""});}} className="rounded-lg border border-white/20 px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-white/40">Cancel</button>
              <button type="submit" disabled={busy || reasonDraft.trim().length < 10 || reasonDraft.trim().length > 500} className="rounded-lg border border-[#77f29b]/35 bg-[#77f29b] px-3 py-2 text-xs font-bold text-[#07120b] disabled:cursor-not-allowed disabled:opacity-40">Submit feedback</button>
            </div>
          </div>
        </form>
      )}
      {value === "useful" && !loading && (
        tipStatusLoading ? <p className="mt-4 text-xs text-zinc-400">Checking tip history...</p> :
        tipStatusError ? <p role="alert" className="mt-4 text-xs text-amber-200">{tipStatusError}</p> :
        tipStatus?.paid_at ? (
          <div className="mt-4 rounded-lg border border-[#77f29b]/25 bg-[#77f29b]/[0.045] p-4">
            <p className="text-base font-bold text-[#aef8c2]">{formatMoney(tipStatus.tip_amount_pence, tipStatus.currency ?? "gbp")} Tip sent!</p>
            <p className="mt-2 text-sm leading-6 text-zinc-200">Thank you for recognising this tester&apos;s contribution.</p>
            <p className="mt-1 text-sm leading-6 text-zinc-400">Your support rewards useful feedback, helps great testers stay engaged and makes the Playtested community stronger.</p>
            <p className="mt-2 text-xs text-zinc-500">Payment completed{tipStatus.paid_at ? " · " + new Date(tipStatus.paid_at).toLocaleString() : ""}.{tipStatus.status === "refunded" ? " This tip was later refunded." : tipStatus.status === "partially_refunded" ? " This tip was partially refunded." : tipStatus.status === "disputed" ? " This payment is under dispute." : ""}</p>
          </div>
        ) : tipStatus?.status === "pending" || tipStatus?.status === "checkout_created" || tipStatus?.status === "payment_failed" ? (
          <div className="mt-4 rounded-lg border border-amber-300/20 bg-amber-300/[0.035] p-3">
            <p className="text-sm font-semibold text-amber-100">{tipStatus.status === "payment_failed" ? "Tip payment needs resolution" : "Tip payment processing"}</p>
            <p className="mt-1 text-xs leading-5 text-zinc-400">{tipStatus.status === "payment_failed" ? "Stripe reported a failed payment, but the checkout may still be open. We're checking its final status; another tip cannot be started yet." : "We're confirming the payment with Stripe. Another tip cannot be started for this feedback while it is being checked."}</p>
            <button type="button" onClick={()=>void refreshTipStatus()} className="mt-2 text-xs font-semibold text-[#aef8c2]">Check payment status</button>
            <button type="button" disabled={tipCheckoutBusy} onClick={()=>void startTipCheckout()} className="ml-4 mt-2 text-xs font-semibold text-[#aef8c2] disabled:opacity-50">Resume secure checkout</button>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#77f29b]/15 bg-[#77f29b]/[0.025] p-3">
            <div>
              <p className="text-sm font-semibold text-zinc-200">Keep great testers coming back</p>
              <p className="mt-1 text-xs leading-5 text-zinc-400">Recognising useful feedback helps great testers stay engaged and keeps the Playtested community active.</p>
              <p className="mt-1 text-xs leading-5 text-zinc-500">Completely optional. Your tester stays anonymous and receives the full tip.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => { setPrivateSandboxMode(false); setTipCurrencyReady(false); setTipCurrencyLoading(true); setTipAmount("10.00"); setCustomTipSelected(false); setTipOpen(true); setTipQuote(null); setTipError(""); }}
                className="rounded-lg border border-[#77f29b]/30 bg-[#77f29b]/10 px-3 py-2 text-xs font-semibold text-[#aef8c2] transition hover:bg-[#77f29b]/15">
                Send a tip
              </button>
              {privateSandboxAllowed && <button type="button" onClick={() => { setPrivateSandboxMode(true); setTipCurrency("gbp"); setTipMinimumAmountPence(500); setTipCurrencyReady(true); setTipCurrencyLoading(false); setTipPresetAmountsPence([500, 1000, 1500]); setTipAmount("10.00"); setCustomTipSelected(false); setTipOpen(true); setTipQuote(null); setTipError(""); }}
                className="rounded-lg border border-amber-300/35 bg-amber-300/10 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-300/15">
                Private sandbox checkout
              </button>}
            </div>
          </div>
        )
      )}

      {tipOpen && !tipStatusLoading && !tipStatusError && !tipStatus?.paid_at && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !tipCheckoutBusy) setTipOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby={"tip-dialog-title-" + testId} className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-[#77f29b]/25 bg-[#0d110f] p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 id={"tip-dialog-title-" + testId} className="text-lg font-bold text-white">{privateSandboxMode ? "Private sandbox checkout" : tipSelfTestQuoteOnly ? "Admin multi-region fee preview" : "Recognise great feedback"}</h3>
                <p className="mt-1 text-sm leading-5 text-zinc-300">Good testers put time and effort into helping you improve your game. A tip is a simple way to thank them and encourage great testers to keep supporting indie developers on Playtested.</p>
                <p className="mt-1 text-xs leading-5 text-zinc-500">Tipping is optional. Your tester stays anonymous and receives the full tip.</p>
                {privateSandboxMode && (
                  <p className="mt-2 text-xs leading-5 text-zinc-400">Private Stripe test-mode checkout. The processing amount is an estimate only. No live payment will be taken.</p>
                )}
              </div>
              <button type="button" onClick={() => setTipOpen(false)} disabled={tipCheckoutBusy} aria-label="Close tip dialog" title="Close" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 text-zinc-400 transition hover:border-white/20 hover:bg-white/5 hover:text-white disabled:cursor-not-allowed disabled:opacity-50">
                <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <path d="m5 5 10 10M15 5 5 15" />
                </svg>
              </button>
            </div>
            {!privateSandboxMode && (
              <div className="mt-4 space-y-3">
                <div>
                  <label htmlFor={"tip-card-country-" + testId} className="block text-xs font-semibold text-zinc-300">
                    {tipSelfTestQuoteOnly ? "Simulated developer payment card issued in" : "Region where your payment card was issued"}
                  </label>
                  <select
                    id={"tip-card-country-" + testId}
                    value={cardCountryEstimate}
                    onChange={(event) => { setCardCountryEstimate(event.target.value); setTipCurrencyReady(false); setTipCurrencyLoading(true); setCustomTipSelected(false); setTipQuote(null); setTipError(""); }}
                    disabled={tipCheckoutBusy}
                    className="mt-2 h-11 w-full rounded-lg border border-white/15 bg-[#090b0a] px-3 text-sm text-white outline-none focus:border-[#77f29b] disabled:opacity-50"
                  >
                    <option value="GB">United Kingdom</option>
                    <option value="FR">EEA / Europe</option>
                    <option value="US">United States</option>
                    <option value="CA">Canada</option>
                  </select>
                  {tipSelfTestQuoteOnly && (
                    <p className="mt-1 text-xs leading-5 text-zinc-500">The card-origin region selects the applicable public Stripe international-card pricing band.</p>
                  )}
                </div>
                {tipSelfTestQuoteOnly && (
                  <div>
                    <label htmlFor={"tip-preview-payout-country-" + testId} className="block text-xs font-semibold text-zinc-300">
                      Simulated tester payout location
                    </label>
                    <select
                      id={"tip-preview-payout-country-" + testId}
                      value={previewPayoutCountry}
                      onChange={(event) => { setPreviewPayoutCountry(event.target.value); setTipCurrencyReady(false); setTipCurrencyLoading(true); setCustomTipSelected(false); setTipQuote(null); setTipError(""); }}
                      disabled={tipCheckoutBusy}
                      className="mt-2 h-11 w-full rounded-lg border border-white/15 bg-[#090b0a] px-3 text-sm text-white outline-none focus:border-[#77f29b] disabled:opacity-50"
                    >
                      <option value="GB">United Kingdom (GBP)</option>
                      <option value="FR">EEA / Europe (EUR representative)</option>
                      <option value="US">United States (USD)</option>
                      <option value="CA">Canada (CAD)</option>
                    </select>
                  </div>
                )}
                {tipSelfTestQuoteOnly ? (
                  <p className="rounded-lg border border-amber-300/20 bg-amber-300/[0.04] p-3 text-xs leading-5 text-amber-100">
                    Admin-only, quote-only simulation. The payout location is simulated and does not change the tester&apos;s real Stripe account. No checkout, payment, onboarding email or production fee rule is created.
                  </p>
                ) : (
                  <p className="mt-1 text-xs leading-5 text-zinc-500">This estimates the card fee only. Stripe confirms the actual card country after payment.</p>
                )}
              </div>
            )}
            <p className="mt-5 text-xs font-semibold text-zinc-300">Choose a tip amount</p>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {tipPresetAmountsPence.map((amountMinor) => (
                <button key={amountMinor} type="button" disabled={!privateSandboxMode && (!tipCurrencyReady || tipCurrencyLoading)}
                  aria-pressed={!customTipSelected && Number(tipAmount) === amountMinor / 100}
                  onClick={() => { setTipAmount((amountMinor / 100).toFixed(2)); setCustomTipSelected(false); setTipQuote(null); setTipError(""); }}
                  className={"rounded-lg border px-2 py-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 " + (!customTipSelected && Number(tipAmount) === amountMinor / 100 ? "border-[#77f29b] bg-[#77f29b]/10 text-[#aef8c2]" : "border-white/15 text-zinc-300 hover:border-[#77f29b]/50")}>
                  {formatMoney(amountMinor, tipCurrency).replace(/\.00$/, "")}
                </button>
              ))}
              <button type="button" aria-pressed={customTipSelected} disabled={!privateSandboxMode && (!tipCurrencyReady || tipCurrencyLoading)}
                onClick={() => { setCustomTipSelected(true); setTipQuote(null); setTipError(""); }}
                className={"rounded-lg border px-2 py-3 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 " + (customTipSelected ? "border-[#77f29b] bg-[#77f29b]/10 text-[#aef8c2]" : "border-white/15 text-zinc-300 hover:border-[#77f29b]/50")}>
                Custom tip
              </button>
            </div>
            {customTipSelected && (
              <>
                <label className="mt-3 block text-xs font-semibold text-zinc-300" htmlFor={"tip-amount-" + testId}>Custom amount ({formatMoney(privateSandboxMode ? 300 : tipMinimumAmountPence, tipCurrency)}–{formatMoney(privateSandboxMode ? 3000 : tipMaximumAmountPence, tipCurrency)})</label>
                <div className="mt-2 flex h-11 min-w-0 items-center gap-2 rounded-lg border border-white/15 bg-[#090b0a] px-3 transition focus-within:border-[#77f29b] focus-within:ring-1 focus-within:ring-[#77f29b]/30">
                  <span className="shrink-0 text-sm tabular-nums text-zinc-400" aria-label={"Amount in " + tipCurrency.toUpperCase()}>{tipCurrency.toUpperCase()}</span>
                  <input id={"tip-amount-" + testId} type="number" min={(privateSandboxMode ? 300 : tipMinimumAmountPence) / 100} max={(privateSandboxMode ? 3000 : tipMaximumAmountPence) / 100} step="0.01" value={tipAmount} disabled={!privateSandboxMode && !tipCurrencyReady}
                    onChange={(event) => { setTipAmount(event.target.value); setTipQuote(null); setTipError(""); }}
                    className="h-full min-w-0 flex-1 bg-transparent text-right text-sm tabular-nums text-white outline-none" />
                </div>
              </>
            )}
            <button type="button" onClick={() => void loadTipQuote()} disabled={tipQuoteBusy || tipCheckoutBusy || tipCurrencyLoading || (!privateSandboxMode && !tipCurrencyReady)}
              className="mt-3 w-full rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-zinc-200 hover:bg-white/5 disabled:opacity-50">
              {tipCurrencyLoading ? "Checking currency..." : tipQuoteBusy ? "Calculating..." : "Calculate total"}
            </button>
            {tipQuote && (
              <div className="mt-4 space-y-2 rounded-lg border border-white/10 bg-[#090b0a] p-4 text-sm">
                <div className="flex justify-between gap-3 text-zinc-300"><span>Tester receives</span><span className="shrink-0 tabular-nums">{formatMoney(tipQuote.tipAmountPence, tipQuote.currency ?? tipCurrency)}</span></div>
                <div className="flex justify-between gap-3 text-zinc-400"><span>Playtested fee</span><span className="shrink-0 tabular-nums">{formatMoney(tipQuote.platformFeePence, tipQuote.currency ?? tipCurrency)}</span></div>
                {tipQuote.pricingPreviewOnly && typeof tipQuote.estimatedStripeProcessingFeeMinor === "number" && (
                  <div className="flex justify-between gap-3 text-zinc-400"><span>Estimated Stripe card processing fee</span><span className="shrink-0 tabular-nums">{formatMoney(tipQuote.estimatedStripeProcessingFeeMinor, tipQuote.currency ?? tipCurrency)}</span></div>
                )}
                {tipQuote.pricingPreviewOnly && typeof tipQuote.estimatedStripeFxFeeMinor === "number" && (
                  <div className="flex justify-between gap-3 text-zinc-400"><span>Estimated Stripe currency conversion fee</span><span className="shrink-0 tabular-nums">{formatMoney(tipQuote.estimatedStripeFxFeeMinor, tipQuote.currency ?? tipCurrency)}</span></div>
                )}
                <div className="flex justify-between gap-3 text-zinc-400"><span>Processing and FX allowance added to total</span><span className="shrink-0 tabular-nums">{tipQuote.processingFeeAllowancePence == null ? "Awaiting verification" : formatMoney(tipQuote.processingFeeAllowancePence, tipQuote.currency ?? tipCurrency)}</span></div>
                {tipQuote.pricingPreviewOnly && typeof tipQuote.processingRateBps === "number" && typeof tipQuote.processingFixedMinor === "number" && (
                  <div className="flex justify-between gap-3 text-zinc-500">
                    <span>Published processing benchmark</span>
                    <span className="shrink-0 tabular-nums">{(tipQuote.processingRateBps / 100).toFixed(2)}% + {formatMoney(tipQuote.processingFixedMinor, tipQuote.currency ?? tipCurrency)}</span>
                  </div>
                )}
                <div className="flex justify-between gap-3 border-t border-white/10 pt-2 font-bold text-white"><span>Total you pay</span><span className="shrink-0 tabular-nums">{tipQuote.totalAmountPence == null ? "Awaiting verification" : formatMoney(tipQuote.totalAmountPence, tipQuote.currency ?? tipCurrency)}</span></div>
                {tipQuote.pricingPreviewOnly && (
                  <div className="border-t border-white/10 pt-2">
                    <p className="text-xs leading-5 text-amber-200">
                      Admin preview only. {tipQuote.pricingBasis} No live pricing rule has been enabled and no payment can be made from this self-test.
                    </p>
                    {tipQuote.pricingSourceUrl && (
                      <a href={tipQuote.pricingSourceUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-xs font-semibold text-[#aef8c2] underline underline-offset-2">
                        View Stripe&apos;s published pricing for this region
                      </a>
                    )}
                  </div>
                )}
                {privateSandboxMode && <p className="border-t border-white/10 pt-2 text-xs leading-5 text-amber-200">{tipQuote.feeVerificationPending ? "Stripe processing rates are still awaiting verification. This is a quote preview only. Payment is disabled until the fee allowance is confirmed." : "Sandbox estimate only. Stripe's final processing charge may differ."}</p>}
              </div>
            )}
            {tipSelfTestQuoteOnly && tipQuote && (
              <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/[0.04] p-3 text-xs leading-5 text-amber-100">
                Test calculation only. You cannot send a payment to yourself.
              </p>
            )}
            {tipError && <p role="alert" className="mt-3 text-xs text-red-300">{tipError}</p>}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setTipOpen(false)} disabled={tipCheckoutBusy} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-zinc-300 hover:bg-white/5 disabled:opacity-50">Cancel</button>
              {!tipSelfTestQuoteOnly && (
                <button type="button" onClick={() => void startTipCheckout()} disabled={!tipQuote || (!privateSandboxMode && !tipCurrencyReady) || (privateSandboxMode && Boolean(tipQuote.feeVerificationPending)) || tipCheckoutBusy}
                  className="rounded-lg bg-[#77f29b] px-4 py-2.5 text-sm font-bold text-[#071009] hover:bg-[#8af6a8] disabled:cursor-not-allowed disabled:opacity-40">
                  {tipCheckoutBusy ? "Opening checkout..." : "Continue to secure checkout"}
                </button>
              )}
            </div>
          </section>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-red-200">{error}</p>}
      {notice && <p role="status" className="mt-2 text-xs text-emerald-200">{notice}</p>}
    </div>
  );
}
