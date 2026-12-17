# International tester-tip pricing decision record

**Research snapshot:** 14 December 2026  
**Status:** Reference only. No fee rules are seeded or enabled from this document.

## Scope and architecture

Playtested intends to use Stripe-managed pricing with separate full-dashboard Stripe Merchant connected accounts for testers in the UK, Stripe-supported EEA countries, the USA and Canada. New transactions are intended to be direct charges on the tester's connected Merchant account.

The account configuration requests Stripe to collect payment fees and cover connected-account losses. Under direct charges, processing fees are charged to the connected account, while Playtested receives its application fee. The developer-funded processing allowance/reimbursement is a separate application-level mechanism and must be verified against the actual account balance transaction before production rules are enabled.

The pricing below is Stripe's publicly advertised standard online card pricing for businesses/accounts in the named country. It is a research baseline, **not confirmation of the exact negotiated or connected-account price for Playtested's Stripe platform**. Account-specific pricing and supported corridors must be confirmed in the Stripe Dashboard or with a Connect specialist.

## Published online card pricing baselines

| Connected account country | Card origin | Published processing price |
|---|---|---|
| UK | Standard UK card | 1.5% + £0.20 |
| UK | EEA card | 2.5% + £0.20 |
| UK | Other international card | 3.15% + £0.20 |
| EEA | Standard EEA card | 1.5% + €0.25 |
| EEA | UK card | 2.5% + €0.25 |
| EEA | Other international card | 3.15% + €0.25 |
| USA | Domestic card | 2.9% + US$0.30 |
| USA | International card | Additional 1.5% |
| Canada | Domestic card | 2.9% + C$0.30 |
| Canada | International card | Additional 0.8% |

Published conversion add-ons:
- UK and EEA pricing pages list an additional 2% where currency conversion is required.
- US pricing lists an additional 1% where currency conversion is required.
- Canada's current online card pricing page lists an additional 2% where currency conversion is required (corrected from the earlier 1% research note).

Card origin and currency conversion are separate variables. The tester's connected-account country selects the local pricing schedule; the developer's card origin selects the card-origin band; the charge and settlement currencies determine whether conversion applies.

## Live eligibility gate (17 December 2026)

The final release branch now includes the local-currency Checkout, ledger, webhook, refund and platform-settlement reconciliation implementation for GBP, USD, CAD and supported EEA payout currencies. It verifies the connected Merchant account's country, default settlement currency and bank-account currencies before quoting or taking payment. Automatic reconciliation is allowed only where the charge and settlement currencies match and Stripe returns all required evidence. Mixed-currency, unsupported or incomplete configurations fail closed to manual review.

The 20 new Standard/local-currency release migrations were applied to production on 17 December 2026. The application is still on the pre-release `v11` deployment, and no new Standard account has been created yet. The processing-allowance table remains empty by design. Checkout will fail closed until an enabled, dated, evidence-backed rule matches the exact payout country, charge currency, settlement currency and card-origin group. Public list prices and sandbox-mode fees are not evidence of Playtested's live negotiated rates.

For the first live onboarding verification, use the user's UK tester account and confirm GBP as the primary settlement currency, Stripe-managed fee/loss responsibility and full dashboard access. Card-origin estimates for UK, EEA, US and Canadian cards remain separate from the tester's payout country. Do not unpause tips until pricing/settlement evidence is recorded for each route being opened.

## Multi-currency settlement update (16 December 2026)

Stripe's current Connect guidance says a multi-currency settlement fee is charged when funds settle into an account balance in a currency other than that account's primary currency. Since October 2026, the fee is recorded when the eligible payment settles, rather than when the payout is created. A payment settling in the connected account's primary currency does not incur this multi-currency settlement fee. The fee follows the account where the funds settle.

This is distinct from a currency-conversion fee: a payment converted into the account's primary currency incurs the FX fee instead of the multi-currency settlement fee. The current Stripe guidance does not by itself establish whether the application-fee movement from a connected Merchant account to Playtested incurs a separate cross-border or currency-conversion cost in this exact direct-charge configuration. Obtain Stripe's written confirmation and inspect the platform-side balance transactions before enabling the relevant allowance rules.

Source: https://support.stripe.com/questions/understand-your-multi-currency-settlement-fees

For each completed tester-tip charge, the integration reads Stripe's connected-account Charge field `payment_method_details.card.country` and stores the two-letter issuing country in `tester_tips.stripe_card_country` with a timestamp. The private test UI's selected card country is only a test scenario; it is not used as payment evidence and cannot overwrite the country returned by Stripe. If Stripe does not return a valid country, the ledger remains blank rather than inferring it from the tester's payout country or the developer's selection.

## Connect pricing model

Stripe's UK Connect pricing page says that, under **Stripe handles pricing**, Stripe bills connected accounts directly for payment processing and there are no platform account, payout-volume, tax-reporting or per-payout fees. The same page separately lists cross-border payout fees starting at 0.25% of payout volume under both pricing models.

Playtested's implementation uses direct charges on the connected Merchant account rather than a platform charge followed by a transfer to the tester. The charge therefore settles in the connected account's balance. Do not automatically add a 0.25% cross-border payout allowance to every transaction: Stripe must confirm whether the cross-border payout line applies to this direct-charge/application-fee arrangement, including the application-fee movement back to the UK platform.

## Required verification before pricing rules can be enabled

For each connected-account country and each supported charge/settlement currency, obtain written confirmation of:
1. Exact connected-account card rates for UK, EEA and other international card origins.
2. Whether the GBP charge settles as GBP or is automatically converted into the connected account's default currency.
3. The exact currency-conversion fee and whether an additional multi-currency settlement or payout fee applies.
4. Whether the Connect cross-border payout charge applies to this direct-charge flow or to application-fee transfers.
5. Who pays non-refundable processing fees after a refund, and how dispute fees and losses are allocated.
6. Whether this UK platform is enabled to create and operate the relevant connected-account country in this exact integration.

## What sandbox testing can and cannot establish

The private sandbox can validate Stripe-hosted onboarding, account capability state, Checkout creation, connected-account charge handling, webhook delivery, refunds and dispute-event handling. It records the BalanceTransaction fields returned by Stripe, including any fee, currencies, exchange rate and fee details.

**Do not treat test-mode BalanceTransaction fees as live processing prices.** Stripe test payments simulate payment flows and do not move real money. A zero or simulated fee in test mode is not evidence that the corresponding live transaction is free, nor does it establish the negotiated rate for this Stripe account. The test transaction is technical integration evidence only.

Set production processing allowances from Stripe's account-specific written pricing confirmation and the applicable published country/card-origin schedule. Use sandbox records to validate the shape and currency handling of the fee data and to exercise the refund/reconciliation logic, not to infer live fee amounts. Once the rates are confirmed, configure the evidence-backed rules and run a second sandbox pass to validate the calculation and the three-leg reimbursement/unused-allowance workflow.

## Release preparation status (17 December 2026)

### Combined production release

- PR #272 combines Standard Stripe-managed tester accounts, settlement-aware pricing, local-currency checkout and platform-side fee/refund reconciliation, targeting `v11`.
- All three full-release GitHub workflows passed on the current candidate head: Stripe managed pricing and currency regressions, Merge 26 privacy, and Merge 26.1 release readiness. The PR is still a draft and has not yet been merged.
- The 20 new production migrations were applied in order through Supabase on 17 December 2026. Supabase recorded generated execution timestamps from the apply operation. The resulting schema, fee function and release ledger objects were verified.
- The existing production migration history already had timestamp drift from the repository. A CLI dry-run still reports older local/remote migration-history discrepancies, so do not run a general `supabase db push` or blanket `migration repair` against production. The new release migrations are applied; the remaining task is to reconcile legacy migration history separately without replaying older schema changes.
- Production still runs the previous `v11` application deployment. The production service must deploy the merged combined release before users can access Standard onboarding and the new local-currency flow.
- Production retains the two historic tester-tip rows: one successful £5 payment and one failed attempt. There are no open checkout tips. Both historical records remain unchanged.
- The new Standard account mapping schema is present, but no Standard account has been created. Existing Express mappings remain separate and are not converted in place.
- The approved Playtested fee schedule is active in the production SQL fee function: £1.40 through £5, 2% of the portion from £5 to £10, and 4% above £10. Live calculation checks passed at £3, £4, £5, £10, £15, £20, £25 and £30.
- Production tipping remains paused. The processing-allowance table has zero rows and zero enabled rules; this is an intentional fail-closed state, not a migration failure. No live account-specific pricing evidence has been entered yet.

### Required remaining release steps

1. Mark PR #272 ready and merge the combined release to `v11` after the green full-release workflows.
2. Verify Render deploys the merged `v11` commit and the production routes are running the new implementation.
3. Have the user's tester account complete the new Stripe-hosted Standard onboarding. Verify the returned account country, `fees_collector=stripe`, `losses_collector=stripe`, `dashboard=full`, active card-payments and active Stripe Balance Payouts.
4. Check the newly created Standard account's actual live pricing/billing setup. The account creation response verifies the requested collection settings; absence of any monthly active-account fee can only be confirmed from Stripe billing once it posts.
5. Populate evidence-backed processing allowance rules only for routes whose live account-specific rates, card-origin pricing and settlement/FX costs have been verified. Keep all unverified routes blocked.
6. Keep tips paused until the onboarding and rule checks are complete. No additional live payment is required merely to deploy the code; monitor the first normal payment after a route is deliberately enabled.

### Existing security advisory

Supabase's security checks also report two existing `playtested_studios` tables with RLS disabled: `tester_tip_payout_setup_waitlist` and `tester_rank_overrides`. Read-only checks found that the `playtested_studios` schema and these tables currently have no `USAGE`/table access granted to `anon` or `authenticated`, so those roles cannot access them through the Data API as configured. Do not enable RLS blindly without designing the appropriate service-role policies. This is an existing schema-hardening follow-up, not part of the tester-tip migration set.

## Sources

- UK online card rates: https://stripe.com/gb/pricing
- EEA online card rates: https://stripe.com/en-de/payments/pricing
- US online card rates: https://stripe.com/payments/pricing
- Canada online card rates: https://stripe.com/en-ca/payments/pricing
- UK Stripe Connect pricing: https://stripe.com/gb/connect/pricing
- Stripe global supported countries: https://stripe.com/global
- Stripe cross-border connected-account payout guidance: https://support.stripe.com/questions/pay-out-to-connected-accounts-in-other-countries?locale=en-GB
