import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261130110000_tester_tip_payout_setup_notifications.sql",
  import.meta.url,
), "utf8");

const minimumMigration = await readFile(new URL(
  "../supabase/migrations/20261214095900_tester_tip_setup_notification_minimum.sql",
  import.meta.url,
), "utf8");

const db = new PGlite();
try {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA playtested_studios;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text);
    CREATE TABLE public.community_playtests(
      id uuid PRIMARY KEY, developer_id uuid NOT NULL, title text
    );
    CREATE TABLE public.community_game_tests(
      id uuid PRIMARY KEY, playtest_id uuid NOT NULL, tester_id uuid,
      status text, review_outcome text, replacement_at timestamptz,
      feedback_usefulness text
    );
    CREATE TABLE public.notifications(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      recipient_id uuid NOT NULL,
      kind text NOT NULL,
      title text NOT NULL,
      message text NOT NULL,
      href text,
      entity_type text,
      entity_id uuid,
      dedupe_key text
    );
    CREATE UNIQUE INDEX notifications_recipient_dedupe_idx
      ON public.notifications(recipient_id,dedupe_key) WHERE dedupe_key IS NOT NULL;
    CREATE TABLE public.notification_delivery_keys(
      recipient_id uuid NOT NULL,
      dedupe_key text NOT NULL,
      PRIMARY KEY(recipient_id,dedupe_key)
    );
    CREATE TABLE playtested_studios.tester_tip_payout_setup_waitlist(
      test_id uuid NOT NULL, developer_id uuid NOT NULL, tester_id uuid NOT NULL,
      tip_amount_pence integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      notified_ready_at timestamptz, PRIMARY KEY(test_id,developer_id)
    );
  `);
  await db.exec(migration);
  await db.exec(minimumMigration);

  const developer = "90000000-0000-4000-8000-000000000001";
  const tester = "90000000-0000-4000-8000-000000000002";
  const admin = "90000000-0000-4000-8000-000000000003";
  const campaign = "20000000-0000-4000-8000-000000000001";
  const feedback = "10000000-0000-4000-8000-000000000001";

  await db.query("INSERT INTO profiles(id,role) VALUES ($1,'developer'),($2,'tester'),($3,'admin')",
    [developer, tester, admin]);
  await db.query("INSERT INTO community_playtests(id,developer_id,title) VALUES ($1,$2,$3)",
    [campaign, developer, "Ashen Hollow"]);
  await db.query(`INSERT INTO community_game_tests(
    id,playtest_id,tester_id,status,review_outcome,replacement_at,feedback_usefulness
  ) VALUES ($1,$2,$3,'reviewed','accepted',NULL,'useful')`, [feedback,campaign,tester]);

  await db.query("SELECT public.notify_tester_tip_payout_setup_required($1,$2,$3)",
    [feedback,developer,1000]);

  const rows = (await db.query("SELECT recipient_id,kind,title,message,href FROM notifications ORDER BY recipient_id")).rows;
  assert.equal(rows.length,2,"tester and admin are both notified");
  const testerNotice = rows.find(row => row.recipient_id === tester);
  const adminNotice = rows.find(row => row.recipient_id === admin);
  assert.equal(testerNotice.kind,"tester_tip_setup_required");
  assert.equal(testerNotice.title,"Set up Stripe to receive your tip");
  assert.match(testerNotice.message,/Ashen Hollow has tried to send you a £10\.00 tip/);
  assert.match(testerNotice.message,/Go to Account to set it up/);
  assert.equal(testerNotice.href,"/account#tester-payouts");
  assert.equal(adminNotice.kind,"admin_tester_tip_setup_required");
  assert.match(adminNotice.message,/£10\.00 tester tip/);
  assert.equal(adminNotice.href,"/admin/submissions");

  await db.query("SELECT public.notify_tester_tip_payout_setup_required($1,$2,$3)",
    [feedback,developer,1000]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notifications")).rows[0].n,2,
    "repeated checkout attempts do not spam either recipient");

  await assert.rejects(db.query("SELECT public.notify_tester_tip_payout_setup_required($1,$2,$3)",
    [feedback,admin,1000]),/developer does not own this tip recipient/);
  await assert.rejects(db.query("SELECT public.notify_tester_tip_payout_setup_required($1,$2,$3)",
    [feedback,developer,200]),/Invalid tester tip payout notification details/);

  const lowTipFeedback = "10000000-0000-4000-8000-000000000002";
  await db.query(`INSERT INTO community_game_tests(
    id,playtest_id,tester_id,status,review_outcome,replacement_at,feedback_usefulness
  ) VALUES ($1,$2,$3,'reviewed','accepted',NULL,'useful')`, [lowTipFeedback,campaign,tester]);
  await db.query("SELECT public.notify_tester_tip_payout_setup_required($1,$2,$3)",
    [lowTipFeedback,developer,300]);
  assert.equal((await db.query("SELECT tip_amount_pence FROM playtested_studios.tester_tip_payout_setup_waitlist WHERE test_id=$1", [lowTipFeedback])).rows[0].tip_amount_pence,300,
    "the minimum £3 tip must be accepted by the setup notification waitlist");

  assert.equal((await db.query("SELECT has_function_privilege('authenticated', 'public.notify_tester_tip_payout_setup_required(uuid,uuid,integer)', 'EXECUTE') AS allowed")).rows[0].allowed,false);
  assert.equal((await db.query("SELECT has_function_privilege('service_role', 'public.notify_tester_tip_payout_setup_required(uuid,uuid,integer)', 'EXECUTE') AS allowed")).rows[0].allowed,true);
  await db.query("SELECT public.notify_developers_tester_tip_payout_ready($1)", [tester]);
  const readyNotice = (await db.query("SELECT * FROM notifications WHERE recipient_id=$1", [developer])).rows[0];
  assert.equal(readyNotice.kind,"developer_tester_tip_payout_ready");
  assert.match(readyNotice.message,/tester has now set up Stripe payouts\. Please try to send the tip again/);
  assert.equal((await db.query("SELECT notified_ready_at IS NOT NULL AS sent FROM playtested_studios.tester_tip_payout_setup_waitlist")).rows[0].sent,true);
  assert.equal((await db.query("SELECT public.notify_developers_tester_tip_payout_ready($1) AS n", [tester])).rows[0].n,0,
    "developer readiness notification is sent only once");

  console.log("PASS tester tip payout setup notifications: tester/admin delivery, account deep link, amount/game copy, deduplication, owner validation and service-role-only access.");
} finally {
  await db.close();
}
