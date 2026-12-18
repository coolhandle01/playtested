import fs from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = "supabase/migrations/20261217234230_community_threaded_replies.sql";
const discussionPath = "app/community/[postId]/CommunityDiscussion.tsx";
const startPlaytestPath = "app/components/StartPlaytest.tsx";
const checkoutPath = "app/api/developer-reciprocity/checkout/route.ts";
const verifyPath = "app/api/developer-reciprocity/checkout/verify/route.ts";
const webhookPath = "app/api/stripe/webhook/route.ts";
const serverPath = "lib/tester-tips/server.ts";
const payoutSetupPath = "app/components/TesterPayoutSetup.tsx";

const migration = fs.readFileSync(migrationPath, "utf8");
const discussion = fs.readFileSync(discussionPath, "utf8");
const startPlaytest = fs.readFileSync(startPlaytestPath, "utf8");
const checkout = fs.readFileSync(checkoutPath, "utf8");
const verify = fs.readFileSync(verifyPath, "utf8");
const webhook = fs.readFileSync(webhookPath, "utf8");
const server = fs.readFileSync(serverPath, "utf8");
const payoutSetup = fs.readFileSync(payoutSetupPath, "utf8");

assert.match(discussion, /<main className="site-atmosphere-page min-h-screen text-zinc-100">/);
assert.doesNotMatch(discussion, /<main className="min-h-screen bg-\[#090b0a\]/);
const reciprocityPanelStart = startPlaytest.indexOf("  const reciprocityPanel =");
const reciprocityPanelEnd = startPlaytest.indexOf("\n\n  useEffect(", reciprocityPanelStart);
assert.ok(reciprocityPanelStart >= 0 && reciprocityPanelEnd > reciprocityPanelStart);
const reciprocityPanel = startPlaytest.slice(reciprocityPanelStart, reciprocityPanelEnd);
assert.match(reciprocityPanel, /border-violet-400\/45/);
assert.match(reciprocityPanel, /bg-violet-500\/\[0\.09\]/);
assert.match(reciprocityPanel, /text-violet-100/);
assert.doesNotMatch(reciprocityPanel, /hasAdminRole/);
assert.match(reciprocityPanel, /bg-violet-300\/15/);
assert.doesNotMatch(reciprocityPanel.slice(0, reciprocityPanel.indexOf("{unlockReviewOpen && unlockPriceQuote")), /bg-\[#0d1410\]|border-\[#77f29b\]/);
assert.match(reciprocityPanel, /border-emerald-400\/25/);
assert.match(reciprocityPanel, /Playtested covers the processing fee/);
const stripeDashboardStart = payoutSetup.indexOf("  async function openStripeDashboard()");
const stripeDashboardEnd = payoutSetup.indexOf("\n  }", stripeDashboardStart) + 4;
assert.ok(stripeDashboardStart >= 0 && stripeDashboardEnd > stripeDashboardStart);
const stripeDashboardHandler = payoutSetup.slice(stripeDashboardStart, stripeDashboardEnd);
assert.match(stripeDashboardHandler, /window\.open\("about:blank", "_blank"\)/);
assert.match(stripeDashboardHandler, /dashboardWindow\.location\.replace\(data\.url\)/);
assert.match(stripeDashboardHandler, /dashboardWindow\.opener = null/);
assert.match(stripeDashboardHandler, /if \(!dashboardWindow\)/);
assert.doesNotMatch(stripeDashboardHandler, /window\.location\.assign/);
assert.match(discussion, /parent_comment_id/);
assert.match(discussion, /function buildCommentTree/);
assert.match(discussion, /function submitReply/);
assert.match(discussion, /renderCommentTree/);
assert.match(discussion, /comment\.isOwner \? "text-orange-400" : "text-\[#77f29b\]"/);
assert.match(discussion, /comment\.user_id === post\?\.user_id/);
assert.match(discussion, /post\?\.id === 1 && comment\.id === 1/);
assert.match(discussion, /uppercase tracking-wide text-orange-200">\s*OP\s*</);
assert.match(discussion, /bg-\[var\(--pt-surface-card\)\]/);
assert.match(discussion, /bg-\[var\(--pt-surface-panel\)\]/);
assert.match(discussion, /bg-\[var\(--pt-surface-input\)\]/);
assert.match(discussion, /border-\[var\(--pt-border\)\]/);
assert.match(discussion, /Post reply/);
assert.match(startPlaytest, /hasAdminRole/);
assert.doesNotMatch(startPlaytest, /adminTestCheckoutAllowed/);
assert.match(startPlaytest, /const adminCheckoutPreviewOnly =[\s\S]{0,500}hasAdminRole[\s\S]{0,500}published_campaigns_since_activation > 0/);
assert.match(startPlaytest, /const showOneTimeCampaignCheckout =[\s\S]{0,180}reciprocityStatus\.published_campaigns_since_activation > 0[\s\S]{0,140}\(reciprocityUnlockPurchaseAllowed \|\| adminCheckoutPreviewOnly\);/);
assert.doesNotMatch(startPlaytest, /Admin sandbox only|Open test checkout/);
assert.match(startPlaytest, /startReciprocityUnlockCheckout\(adminCheckoutPreviewOnly\)/);
assert.match(startPlaytest, /Re-check both the credit count and this game's publish eligibility/);
assert.match(startPlaytest, /const \[statusResult, eligibilityResult\] = await Promise\.all\(\[/);
assert.match(startPlaytest, /get_my_developer_reciprocity_status/);
assert.match(startPlaytest, /get_playtest_eligibility/);
assert.match(startPlaytest, /setEligibility\(row\);\s*setEligibilityError\(""\);/);
assert.match(startPlaytest, /window\.addEventListener\("focus", refreshOnReturn\)/);
assert.doesNotMatch(startPlaytest, /startReciprocityUnlockCheckout\(adminTestCheckoutAllowed\)/);
assert.match(startPlaytest, /w-full min-w-0 max-w-2xl/);
assert.match(startPlaytest, /grid-cols-1 gap-2 sm:flex sm:flex-wrap/);
assert.match(startPlaytest, /w-full min-w-0 max-w-full/);
assert.ok(startPlaytest.includes('`Pay ${unlockPriceQuote.formattedAmount}`'));
assert.doesNotMatch(checkout, /Playtested admin sandbox campaign unlock|Admin-only Stripe test payment/);
assert.match(checkout, /Playtested one-time campaign unlock/);
assert.match(checkout, /Stripe processing costs are covered by Playtested/);
assert.match(checkout, /STRIPE_RECIPROCITY_TEST_SECRET_KEY/);
assert.match(checkout, /startsWith\("sk_test_"\)/);
assert.match(checkout, /startsWith\("sk_live_"\)/);
assert.match(checkout, /isEnabledAdminTestAccount/);
assert.match(checkout, /const adminPreview = body\?\.adminPreview === true/);
assert.match(checkout, /if \(adminPreview && !isEnabledAdminTestAccount\)/);
assert.match(checkout, /if \(!testMode\) \{/);
assert.match(checkout, /developer_reciprocity_payment_mode/);
assert.match(verify, /sessionId\.startsWith\("cs_test_"\)/);
assert.match(verify, /STRIPE_RECIPROCITY_TEST_SECRET_KEY/);
assert.match(verify, /stripeSecretOverride/);
assert.match(webhook, /STRIPE_RECIPROCITY_TEST_WEBHOOK_SECRET/);
assert.match(server, /stripeV1Get\(path: string, connectedAccountId\?: string, secretOverride\?: string\)/);

const db = new PGlite();
const user = (n) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

try {
  await db.exec("create role anon; create role authenticated;");

  await db.exec(`
    create table public.community_posts (
      id bigint primary key,
      user_id uuid,
      title text not null
    );

    create table public.community_comments (
      id bigint generated by default as identity primary key,
      post_id bigint not null references public.community_posts(id) on delete cascade,
      user_id uuid,
      body text not null,
      created_at timestamptz not null default now()
    );

    create table public.notifications (
      id bigint generated by default as identity primary key,
      recipient_id uuid not null,
      kind text not null,
      title text not null,
      message text not null,
      href text,
      entity_type text,
      entity_id uuid,
      dedupe_key text,
      created_at timestamptz not null default now(),
      unique (recipient_id, dedupe_key)
    );

    create function public._create_notification(
      p_recipient uuid,
      p_kind text,
      p_title text,
      p_message text,
      p_href text default null,
      p_entity_type text default null,
      p_entity_id uuid default null,
      p_dedupe_key text default null
    )
    returns bigint
    language plpgsql
    as $$
    declare v_id bigint;
    begin
      insert into public.notifications(recipient_id,kind,title,message,href,entity_type,entity_id,dedupe_key)
      values(p_recipient,p_kind,p_title,p_message,p_href,p_entity_type,p_entity_id,p_dedupe_key)
      on conflict (recipient_id,dedupe_key) do nothing
      returning id into v_id;
      return v_id;
    end;
    $$;

    insert into public.community_posts(id,user_id,title)
    values
      (1,'${user(1)}','Any feedback for Playtested in general?'),
      (2,'${user(4)}','A different discussion');
  `);

  await db.exec(migration);

  const root = await db.query(
    "insert into public.community_comments(post_id,user_id,body) values(1,$1,'Can you add North America?') returning id",
    [user(2)]
  );
  const rootId = root.rows[0].id;

  let notifications = (await db.query(
    "select recipient_id,kind,title,href from public.notifications order by id"
  )).rows;
  assert.equal(notifications.length, 1, "A top-level comment creates one post-owner notification");
  assert.equal(notifications[0].recipient_id, user(1));
  assert.equal(notifications[0].kind, "community_post_reply");
  assert.equal(notifications[0].title, "New reply to your post");
  assert.equal(notifications[0].href, "/community/1");

  const reply = await db.query(
    "insert into public.community_comments(post_id,parent_comment_id,user_id,body) values(1,$1,$2,'USA and Canada are now open for tips.') returning id",
    [rootId, user(3)]
  );
  const replyId = reply.rows[0].id;

  notifications = (await db.query(
    "select recipient_id,kind,title,href,message from public.notifications order by id"
  )).rows;
  assert.equal(notifications.length, 2, "A nested reply creates one additional direct-reply notification");
  assert.equal(notifications[1].recipient_id, user(2), "The parent commenter, not just the post owner, is notified");
  assert.equal(notifications[1].title, "New reply to your comment");
  assert.match(notifications[1].message, /Any feedback for Playtested in general/);
  assert.equal(notifications[1].href, "/community/1");

  await db.query(
    "insert into public.community_comments(post_id,parent_comment_id,user_id,body) values(1,$1,$2,'Thanks for the update!')",
    [replyId, user(2)]
  );
  notifications = (await db.query("select recipient_id,title from public.notifications order by id")).rows;
  assert.equal(notifications.length, 3, "A second-level nested reply notifies its immediate parent");
  assert.equal(notifications[2].recipient_id, user(3));

  await db.query(
    "insert into public.community_comments(post_id,user_id,body) values(1,$1,'I am the original poster.')",
    [user(1)]
  );
  assert.equal((await db.query("select count(*)::int n from public.notifications")).rows[0].n, 3,
    "The original poster is not notified about their own top-level comment");

  await assert.rejects(
    db.query(
      "insert into public.community_comments(post_id,parent_comment_id,user_id,body) values(2,$1,$2,'Cross-post parent')",
      [rootId, user(3)]
    ),
    /community_comments_parent_same_post_fkey/
  );
  await assert.rejects(
    db.query(
      "insert into public.community_comments(id,post_id,parent_comment_id,user_id,body) values(900,1,900,$1,'Self reply')",
      [user(3)]
    ),
    /community_comments_not_self_parent_check/
  );

  await db.query("delete from public.community_comments where id=$1", [rootId]);
  assert.equal(
    (await db.query("select count(*)::int n from public.community_comments where id in ($1,$2)", [rootId, replyId])).rows[0].n,
    0,
    "Deleting a parent removes its nested thread"
  );

  console.log("PASS community threaded replies: recursive comment UI, OP markers, parent ownership notifications, root post notifications, same-post parent integrity and thread deletion.");
  console.log("PASS admin sandbox checkout guards: test key isolation, test/live session verification and dedicated webhook signature routing.");
} finally {
  await db.close();
}
