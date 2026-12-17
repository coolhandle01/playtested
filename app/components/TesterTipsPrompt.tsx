"use client";

import { useEffect, useState } from "react";

export default function TesterTipsPrompt() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetch("/api/tester-tips/connect/status", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!mounted) return;
        // The server's ready flag includes card payments, Stripe Balance Payouts
        // and the immutable Stripe-managed pricing configuration.
        setShow(response.ok && (!data.connected || !data.ready));
      })
      .catch(() => {
        if (mounted) setShow(false);
      });
    return () => { mounted = false; };
  }, []);

  if (!show) return null;

  return (
    <section className="mt-6 flex flex-col gap-4 rounded-xl border border-[#77f29b]/25 bg-[#0d110f] p-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="max-w-2xl">
        <p className="text-sm font-semibold text-[#aef8c2]">Developers can now tip useful feedback</p>
        <p className="mt-1 text-sm leading-6 text-zinc-300">
          Connect your Stripe account to receive tips when developers find your accepted feedback particularly useful. Tips are optional and never guaranteed.
        </p>
      </div>
      <a href="/account#tester-payouts" className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#77f29b] px-5 py-3 text-sm font-bold text-[#071009] transition hover:bg-[#8af6a8]">
        Set up tip payouts
      </a>
    </section>
  );
}
