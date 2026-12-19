import ListingControls from "../components/ListingControls";
import GameplayEditor from "../components/GameplayEditor";
import { compareSubmissions } from "@/lib/submission-order";
import SubmissionContact from "../components/SubmissionContact";
import PulseAvailability,{PulseJobStatus} from "../components/PulseAvailability";
import {pulseMessage} from "@/lib/pulse-availability";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import SiteHeader from "../components/SiteHeader";
import GameLinksEngagement from "../components/GameLinksEngagement";
import LegacyPrivateEvidence from "../components/LegacyPrivateEvidence";
import StartPlaytest from "../components/StartPlaytest";
import {overallReceptionAcrossBuilds} from "@/lib/developer-overall-reception";
import {listingUpdates,listingNotice} from "@/lib/listing-updates";
import DeveloperWorkspace, {WorkspaceRetry} from "../components/DeveloperWorkspace";
import type {DeveloperPlan} from "../components/DeveloperPlan";
import {submissionIssues,submissionReviewPresentation} from "../../lib/submission-completeness";
import { createClient } from "../../lib/supabase-server";
import { platformOf, platformDisplayName } from "@/lib/platforms";

type ClaimStatus =
  | "Pending"
  | "Approved"
  | "Rejected"
  | "Needs More Information";

type PlaytestStatus =
  | "draft"
  | "open"
  | "paused"
  | "closed";

type PlaytestAudience =
  | "playtested_testers"
  | "own_community"
  | "both";

type PlaytestAccessType =
  | "steam_demo"
  | "steam_game"
  | "browser_game"
  | "download_build"
  | "other";

type SubmissionRow = {
  id: string;
  title: string;
  developer_name: string;
  genre: string;
  description: string;
  game_link: string;
  steam_url: string | null;
  image_url: string | null;
  ai_type: string;
  ai_areas: string[];
  ai_explanation: string;
  evidence_link: string;
  release_status: string | null;
  release_date: string | null;
  platform: string | null;
  price: string;
  status: string;
  submitted_at: string;
  review_reason: string | null;
  updated_at?: string | null;
};

type PulseJobRow = {
  id: string;
  submission_id: string;
  technical_run_id: string | null;
  status: string;
  engine_version: string;
  worker_version: string;
  test_suite_version: string;
  build_sha256: string | null;
  error_message: string | null;
  report_json: unknown | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  updated_at?: string;
};

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function asNumber(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function asString(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function getPulseReportSummary(reportJson: unknown) {
  const report = asRecord(reportJson);
  const build = asRecord(report.build);
  const security = asRecord(report.securityScan);

  const totalChecks = asNumber(report.totalChecks);
  const successfulLoads = asNumber(build.successfulLoads);
  const launchPassed = asNumber(report.launchPassed);
  const launchTotal = asNumber(report.launchTotal);
  const restartPassed = asNumber(report.restartPassed);
  const restartTotal = asNumber(report.restartTotal);
  const runtimeErrors = asNumber(report.sessionsWithErrors);
  const failedRequests = asNumber(report.sessionsWithFailedRequests);
  const stalls = asNumber(report.sessionsWithStalls);
  const workerErrors = asNumber(report.workerSessionErrors);
  const immediateCrashes = asNumber(report.immediateCrashes);
  const issueCount = asNumber(report.issueCount);
  const durationMs = asNumber(report.durationMs);
  const medianLoadMs = asNumber(build.medianLoadMs);
  const interactionConfirmed = asNumber(report.interactionConfirmed);
  const interactionFailed = asNumber(report.interactionFailed);
  const interactionInconclusive = asNumber(report.interactionInconclusive);

  return {
    available: Object.keys(report).length > 0,
    summary: asString(
      report.summary,
      issueCount === 0 ? "No technical issues detected." : "PULSE run completed."
    ),
    totalChecks,
    successfulLoads,
    launchPassed,
    launchTotal,
    restartPassed,
    restartTotal,
    runtimeErrors,
    failedRequests,
    stalls,
    workerErrors,
    immediateCrashes,
    issueCount,
    durationMs,
    medianLoadMs,
    interactionConfirmed,
    interactionFailed,
    interactionInconclusive,
    securityStatus: asString(security.status),
    securityBlocked: security.blocked === true,
    packageValid: build.packageValid === true,
    entryPointFound: build.entryPointFound === true,
  };
}

type GameClaimRow = {
  id: string;
  imported_game_id: string | null;
  approved_game_id: string | null;
  submission_id: string | null;
  relationship: string;
  claim_reason: string;
  evidence_url: string | null;
  status: ClaimStatus;
  admin_notes: string | null;
  created_at: string;
};

type DeveloperClaim = GameClaimRow & {
  gameTitle: string;
  developerName: string;
};

type GameDeveloperLinkRow = {
  id: string;
  developer_id: string;
  imported_game_id: string | null;
  approved_game_id: string | null;
  submission_id: string | null;
  relationship: string;
  source_claim_id: string | null;
  created_at: string;
};

type CommunityPlaytestRow = {
  studio_link_id?: string;
  id: string;
  developer_id: string;
  imported_game_id: string | null;
  approved_game_id: string | null;
  submission_id: string | null;
  title: string;
  share_token: string;
  access_link: string;
  access_type: PlaytestAccessType;
  instructions: string;
  focus_areas: string[] | null;
  audience: PlaytestAudience;
  target_testers: number;
  estimated_minutes: number | null;
  release_label: string | null;
  status: PlaytestStatus;
  created_at: string;
  published_at: string | null;
  scheduled_start_at: string | null;
  completed_at: string | null;
};

type LinkedPlaytest = {
  id: string;
  status: PlaytestStatus;
  shareToken: string;
  accessLink: string;
  accessType: PlaytestAccessType;
  instructions: string;
  focusAreas: string[];
  audience: PlaytestAudience;
  targetTesters: number;
  estimatedMinutes: number | null;
  releaseLabel: string | null;
  createdAt: string;
  publishedAt: string | null;
  scheduledStartAt: string | null;
  completedAt: string | null;
};

type DeveloperReceptionRow = {
  playtest_id: string;
  imported_game_id: string | null;
  approved_game_id: string | null;
  submission_id: string | null;
  release_label: string;
  playtest_status: string;
  target_testers: number;
  accepted_test_count: number | string;
  rated_test_count: number | string;
  average_overall_score: number | string | null;
  average_gameplay_score: number | string | null;
  average_performance_score: number | string | null;
  recommend_positive_percent: number | string | null;
  continue_positive_percent: number | string | null;
  technical_feedback_count: number | string;
  average_hours_played: number | string | null;
  created_at: string;
};

type DeveloperReception = {
  playtestId: string;
  releaseLabel: string;
  playtestStatus: string;
  targetTesters: number;
  acceptedTests: number;
  ratedTests: number;
  overallScore: number | null;
  gameplayScore: number | null;
  performanceScore: number | null;
  recommendPercent: number | null;
  continuePercent: number | null;
  technicalFeedbackCount: number;
  averageHoursPlayed: number | null;
};

type GameCardMetadata = {title:string;developerName:string;genre:string;imageUrl:string|null;steamAppId:string|null;platform:string|null};

type LinkedGame = {
  listingNotice?: string;
  approvedClaimIds: string[];
  identity: string;
  linkId: string;
  gameId: string;
  importedGameId: string | null;
  approvedGameId: string | null;
  submissionId: string | null;
  gameTitle: string;
  developerName: string;
  genre: string;
  platform: string | null;
  relationship: string;
  sourceType:
    | "Imported Steam game"
    | "Approved game"
    | "Submitted game";
  verificationStatus:
    | "Verified"
    | "Assessed"
    | "Not yet verified";
  linkedAt: string;
  imageUrl: string | null;
  latestPlaytest: LinkedPlaytest | null;
  playtests: LinkedPlaytest[];
  currentReception: DeveloperReception | null;
};

function LoadingDashboard() {
  return (
    <p role="status" className="mt-8 text-zinc-400">
      Loading your developer dashboard...
    </p>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}

function claimStatusClasses(status: ClaimStatus) {
  if (status === "Rejected") {
    return "border-red-400/30 bg-red-400/10 text-red-300";
  }

  if (status === "Needs More Information") {
    return "border-amber-300/30 bg-amber-300/10 text-amber-200";
  }

  if (status === "Approved") {
    return "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#77f29b]";
  }

  return "border-sky-300/30 bg-sky-300/10 text-sky-200";
}

function submissionStatusClasses(status: string) {
  if (status === "Approved") {
    return "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#77f29b]";
  }

  if (status === "Rejected") {
    return "border-red-400/30 bg-red-400/10 text-red-300";
  }

  if (status === "Needs More Information") {
    return "border-amber-300/30 bg-amber-300/10 text-amber-200";
  }

  if (status === "Pending Review") {
    return "border-sky-300/30 bg-sky-300/10 text-sky-200";
  }

  return "border-white/10 bg-white/[0.04] text-zinc-300";
}

function pulseStatusClasses(status: string) {
  if (status === "COMPLETE") {
    return "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#77f29b]";
  }

  if (status === "FAILED" || status === "BLOCKED") {
    return "border-red-400/30 bg-red-400/10 text-red-300";
  }

  if (status === "QUEUED") {
    return "border-white/10 bg-white/[0.04] text-zinc-300";
  }

  return "border-sky-300/30 bg-sky-300/10 text-sky-200";
}

function toLinkedPlaytest(playtest: CommunityPlaytestRow): LinkedPlaytest {
  return {
    id: playtest.id,
    status: playtest.status,
    shareToken: playtest.share_token,
    accessLink: playtest.access_link,
    accessType: playtest.access_type ?? "other",
    instructions: playtest.instructions,
    focusAreas: playtest.focus_areas ?? [],
    audience: playtest.audience,
    targetTesters: playtest.target_testers,
    estimatedMinutes: playtest.estimated_minutes,
    releaseLabel: playtest.release_label,
    createdAt: playtest.created_at,
    publishedAt: playtest.published_at,
    scheduledStartAt: playtest.scheduled_start_at,
    completedAt: playtest.completed_at,
  };
}

function findPlaytestsForGame(
  game: {
    linkId: string;
    importedGameId: string | null;
    approvedGameId: string | null;
    submissionId: string | null;
  },
  playtests: CommunityPlaytestRow[]
): LinkedPlaytest[] {
  return playtests
    .filter((playtest) => {
      if (playtest.studio_link_id) return playtest.studio_link_id === game.linkId;

      if (
        game.importedGameId &&
        playtest.imported_game_id === game.importedGameId
      ) {
        return true;
      }

      if (
        game.approvedGameId &&
        playtest.approved_game_id === game.approvedGameId
      ) {
        return true;
      }

      if (
        game.submissionId &&
        playtest.submission_id === game.submissionId
      ) {
        return true;
      }

      return false;
    })
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() -
        new Date(a.created_at).getTime()
    )
    .map(toLinkedPlaytest);
}


function nullableNumber(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function requiredNumber(value: number | string | null | undefined) {
  return nullableNumber(value) ?? 0;
}

function receptionForGame(
  game: {
    importedGameId: string | null;
    approvedGameId: string | null;
    submissionId: string | null;
  },
  receptions: DeveloperReceptionRow[]
): DeveloperReception | null {
  const row = receptions.find((item) => {
    if (game.submissionId && item.submission_id === game.submissionId) return true;
    if (game.approvedGameId && item.approved_game_id === game.approvedGameId) return true;
    if (game.importedGameId && item.imported_game_id === game.importedGameId) return true;
    return false;
  });

  if (!row) return null;

  return {
    playtestId: row.playtest_id,
    releaseLabel: row.release_label || "Unlabelled build",
    playtestStatus: row.playtest_status,
    targetTesters: row.target_testers ?? 0,
    acceptedTests: requiredNumber(row.accepted_test_count),
    ratedTests: requiredNumber(row.rated_test_count),
    overallScore: nullableNumber(row.average_overall_score),
    gameplayScore: nullableNumber(row.average_gameplay_score),
    performanceScore: nullableNumber(row.average_performance_score),
    recommendPercent: nullableNumber(row.recommend_positive_percent),
    continuePercent: nullableNumber(row.continue_positive_percent),
    technicalFeedbackCount: requiredNumber(row.technical_feedback_count),
    averageHoursPlayed: nullableNumber(row.average_hours_played),
  };
}

function sidebarFeedback(game: LinkedGame, rows: DeveloperReceptionRow[], unavailable: boolean) {
  const feedback=receptionForGame(game,rows.filter(row=>requiredNumber(row.accepted_test_count)>0).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)||a.playtest_id.localeCompare(b.playtest_id)));
  return {
    context: game.latestPlaytest ? `Current build: ${game.latestPlaytest.releaseLabel || "Unlabelled build"}` : undefined,
    feedback: unavailable ? "Feedback unavailable" : feedback ? [
      ...(feedback.playtestId!==game.latestPlaytest?.id ? [`Latest feedback: ${feedback.releaseLabel}`] : []),
      `${feedback.acceptedTests} accepted Tester Hub report${feedback.acceptedTests===1?"":"s"}`,
    ].join("\n") : game.latestPlaytest ? "No Tester Hub feedback yet for this build" : "No feedback yet",
  };
}

function xpRequiredForNextLevel(level: number) {
  return 100 + (level - 1) * 50;
}

function getDeveloperProgress(totalXp: number) {
  let level = 1;
  let xpIntoLevel = Math.max(0, totalXp);

  while (xpIntoLevel >= xpRequiredForNextLevel(level)) {
    xpIntoLevel -= xpRequiredForNextLevel(level);
    level += 1;
  }

  const xpForNextLevel = xpRequiredForNextLevel(level);

  return {
    level,
    xpIntoLevel,
    xpForNextLevel,
    progressPercent: Math.min(
      100,
      Math.round((xpIntoLevel / xpForNextLevel) * 100)
    ),
  };
}

function getDeveloperTitle(level: number) {
  if (level >= 50) return "Playtested Creator";
  if (level >= 40) return "Veteran Developer";
  if (level >= 30) return "Master Developer";
  if (level >= 25) return "Accomplished Developer";
  if (level >= 20) return "Proven Developer";
  if (level >= 15) return "Experienced Developer";
  if (level >= 10) return "Established Developer";
  if (level >= 5) return "Indie Developer";
  return "New Developer";
}


type StudioWorkspace = {
  role: "owner" | "editor" | "viewer" | null;
  studios: {id:string;name:string;role:"owner"|"editor"|"viewer"}[];
  personal_exclusions: string[];
  links: GameDeveloperLinkRow[];
  campaigns: CommunityPlaytestRow[];
  receptions: DeveloperReceptionRow[];
  listings: {kind:string;id:string;title:string|null;developer_name:string|null;genre:string|null;image_url:string|null;steam_app_id:string|null}[];
};

type MyGamesSearchParams = {
  studio?: string;
  reciprocity_unlock?: string;
  session_id?: string;
  game_link_id?: string;
};

async function DeveloperDashboard({ searchParams }: { searchParams?: Promise<MyGamesSearchParams> } = {}) {
  await connection();

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login?next=/my-submissions");
  }

  const resolvedSearchParams = await searchParams;
  const studioId = resolvedSearchParams?.studio || "";
  const unlockReturnSessionId =
    !studioId && resolvedSearchParams?.reciprocity_unlock === "success" &&
    typeof resolvedSearchParams.session_id === "string"
      ? resolvedSearchParams.session_id : undefined;
  const unlockReturnGameLinkId = resolvedSearchParams?.game_link_id || "";
  if (studioId && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(studioId)) {
    return <WorkspaceRetry message="Studio unavailable." />;
  }
  // These checks are independent; avoid waiting for two sequential network round trips.
  const [studioResult, { data: profile, error: profileError }] = await Promise.all([
    supabase.rpc("get_studio_workspace",{p_studio:studioId||null}),
    supabase
      .from("profiles")
      .select("role, roles, developer_xp")
      .eq("id", user.id)
      .single(),
  ]);
  const studio = studioResult.data as StudioWorkspace | null;
  const studioRole = studioId ? studio?.role : null;
  if (studioId && (studioResult.error || !studioRole)) return <WorkspaceRetry message="Studio unavailable." />;
  const canEdit = studioRole !== "viewer";
  const canPublish = !studioId || studioRole === "owner";
  const ownerView = !studioId || studioRole === "owner";

  // Fetch the plan alongside game data rather than after browser hydration.
  const planPromise = (async () => {
    try {
      return studioId
        ? await supabase.rpc("get_studio_developer_plan", {p_studio:studioId})
        : await supabase.rpc("get_my_developer_plan");
    } catch {
      return null;
    }
  })();

  if(profileError) return <WorkspaceRetry message="Could not verify your developer access. Please retry."/>;
  if (
    !profile ||
    (!studioRole && profile.role !== "admin" && (!Array.isArray(profile.roles) || !profile.roles.includes("developer")))
  ) {
    if (studio?.studios?.[0]) redirect("/my-submissions?studio="+studio.studios[0].id);
    redirect("/account");
  }

  const [
    { data: submissions, error: submissionsError },
    { data: claimRows, error: claimsError },
    { data: linkRows, error: linksError },
    { data: playtestRows, error: playtestsError },
    { data: pulseJobRows, error: pulseJobsError },
    { data: receptionRows, error: receptionError },
  ] = await Promise.all([
    supabase
      .from("game_submissions")
      .select("id, title, developer_name, genre, description, game_link, steam_url, image_url, ai_type, ai_areas, ai_explanation, evidence_link, release_status, release_date, platform, price, status, submitted_at, review_reason")
      .eq("developer_id", user.id)
      .order("submitted_at", { ascending: false }),

    // Studio workspaces already supply their own games, campaigns and feedback.
    studioId ? Promise.resolve({ data: [], error: null }) : supabase
      .from("game_claims")
      .select(
        `
          id,
          imported_game_id,
          approved_game_id,
          submission_id,
          relationship,
          claim_reason,
          evidence_url,
          status,
          admin_notes,
          created_at
        `
      )
      .eq("claimant_id", user.id)
      .order("created_at", { ascending: false }),

    // Studio workspaces already supply their own games, campaigns and feedback.
    studioId ? Promise.resolve({ data: [], error: null }) : supabase
      .from("game_developer_links")
      .select(
        `
          id,
          developer_id,
          imported_game_id,
          approved_game_id,
          submission_id,
          relationship,
          source_claim_id,
          created_at
        `
      )
      .eq("developer_id", user.id)
      .order("created_at", { ascending: false }),

    // Studio workspaces already supply their own games, campaigns and feedback.
    studioId ? Promise.resolve({ data: [], error: null }) : supabase
      .from("community_playtests")
      .select(
        `
          id,
          developer_id,
          imported_game_id,
          approved_game_id,
          submission_id,
          title,
          share_token,
          access_link,
          access_type,
          instructions,
          focus_areas,
          audience,
          target_testers,
          estimated_minutes,
          release_label,
          status,
          created_at,
          published_at,
          scheduled_start_at,
          completed_at
        `
      )
      .eq("developer_id", user.id)
      .order("created_at", { ascending: false }),

    // Studio workspaces already supply their own games, campaigns and feedback.
    studioId ? Promise.resolve({ data: [], error: null }) : supabase
      .from("pulse_jobs")
      .select(
        `
          id,
          submission_id,
          technical_run_id,
          status,
          engine_version,
          worker_version,
          test_suite_version,
          build_sha256,
          error_message,
          report_json,
          created_at,
          started_at,
          completed_at,
          updated_at
        `
      )
      .eq("developer_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50),

    studioId ? Promise.resolve({ data: [], error: null }) : supabase.rpc("get_developer_all_build_receptions"),
  ]);

  if (submissionsError) {
    console.error(
      "Could not load developer submissions:",
      submissionsError
    );

    return (
      <WorkspaceRetry message={"Could not load your submissions. Please try again."} />
    );
  }

  if (claimsError) {
    console.error(
      "Could not load developer claims:",
      claimsError
    );

    return (
      <WorkspaceRetry message={"Could not load your developer claims. Please try again."} />
    );
  }

  if (linksError) {
    console.error(
      "Could not load linked developer games:",
      linksError
    );

    return (
      <WorkspaceRetry message={"Could not load your linked games. Please try again."} />
    );
  }

  if (playtestsError) {
    console.error(
      "Could not load developer playtests:",
      playtestsError
    );

    return (
      <WorkspaceRetry message={"Could not load your playtests. Please try again."} />
    );
  }

  if (receptionError) {
    console.error(
      "Could not load current community reception:",
      receptionError
    );
  }

  const ownedSubmissions = (studioId ? [] : submissions ?? []) as SubmissionRow[];
  // Submission activity and game metadata are independent: run both queries together.
  const activityPromise = ownedSubmissions.length
    ? supabase.from("submission_review_events").select("submission_id,created_at").in("submission_id", ownedSubmissions.map(row => row.id))
    : Promise.resolve({data: [] as {submission_id:string;created_at:string}[], error: null});
  const rawClaims = (studioId ? [] : claimRows ?? []) as GameClaimRow[];
  const rawLinks =
    studioId ? studio!.links : ((linkRows ?? []) as GameDeveloperLinkRow[]).filter(link => !studio?.personal_exclusions?.includes(link.id));
  const rawPlaytests =
    studioId ? studio!.campaigns : (playtestRows ?? []) as CommunityPlaytestRow[];
  // Only campaigns attached to games in this workspace can block a new launch.
  // Ignore orphaned/legacy campaign rows that are not linked to a current game.
  const accountHasActivePlaytest = rawPlaytests.some(playtest =>
    (playtest.status === "open" || playtest.status === "paused") &&
    rawLinks.some(link =>
      (playtest.studio_link_id && playtest.studio_link_id === link.id) ||
      (!playtest.studio_link_id && (
        (!!link.imported_game_id && playtest.imported_game_id === link.imported_game_id) ||
        (!!link.approved_game_id && playtest.approved_game_id === link.approved_game_id) ||
        (!!link.submission_id && playtest.submission_id === link.submission_id)
      ))
    )
  );
  const pulseJobs =
    (studioId ? [] : pulseJobRows ?? []) as PulseJobRow[];
  const rawReceptions =
    studioId ? studio!.receptions : (receptionRows ?? []) as DeveloperReceptionRow[];

  const importedIds = Array.from(
    new Set(
      [...rawClaims, ...rawLinks]
        .map((item) => item.imported_game_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  const approvedIds = Array.from(
    new Set(
      [...rawClaims, ...rawLinks]
        .map((item) => item.approved_game_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  const submissionIds = Array.from(
    new Set(
      [...rawClaims, ...rawLinks]
        .map((item) => item.submission_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  const publishedPlatformIds = Array.from(new Set([...approvedIds, ...submissionIds]));
  const gameDetailsPromise = Promise.all([
    importedIds.length > 0
      ? supabase
          .from("imported_games")
          .select("id, title, developer_name, genre, image_url, steam_app_id, platform")
          .in("id", importedIds)
      : Promise.resolve({
          data: [] as {
            id: string;
            title: string;
            developer_name: string | null;
            genre: string | null;
            image_url: string | null;
          }[],
          error: null,
        }),

    approvedIds.length > 0
      ? supabase
          .rpc("m26_my_approved_games",{p_ids:approvedIds})
      : Promise.resolve({
          data: [] as {
            id: string;
            title: string | null;
            developer_name: string | null;
            genre: string | null;
            image_url: string | null;
          }[],
          error: null,
        }),

    submissionIds.length > 0
      ? supabase
          .from("game_submissions")
          .select("id, title, developer_name, genre, image_url, steam_app_id, platform")
          .in("id", submissionIds)
      : Promise.resolve({
          data: [] as {
            id: string;
            title: string;
            developer_name: string | null;
            genre: string | null;
            image_url: string | null;
          }[],
          error: null,
        }),
    // The owner-scoped approved-game RPC omits platform; this read-only lookup
    // runs in parallel and also covers shared studio games.
    publishedPlatformIds.length
      ? supabase.from("approved_games").select("id, platform").in("id", publishedPlatformIds)
      : Promise.resolve({data: [] as {id:string;platform:string|null}[], error: null}),
  ]);
  const [{data:activityRows,error:activityError}, [importedResult,approvedResult,submissionResult,publishedPlatformResult]] =
    await Promise.all([activityPromise, gameDetailsPromise]);
  if (activityError) return <WorkspaceRetry message="Could not load submission activity. Please retry."/>;
  const latestActivity = new Map<string, string>();
  for (const event of activityRows ?? []) if (Date.parse(event.created_at) > Date.parse(latestActivity.get(event.submission_id) || "1970-01-01")) latestActivity.set(event.submission_id, event.created_at);
  const games = ownedSubmissions.map(row => ({...row, updated_at: latestActivity.get(row.id) || row.submitted_at})).sort(compareSubmissions);

  if (importedResult.error) {
    console.error(
      "Could not resolve imported developer games:",
      importedResult.error
    );
  }

  if (approvedResult.error) {
    console.error(
      "Could not resolve approved developer games:",
      approvedResult.error
    );
  }

  if (submissionResult.error) {
    console.error(
      "Could not resolve submitted developer games:",
      submissionResult.error
    );
  }

  const publishedPlatforms = new Map<string,string>();
  for (const row of publishedPlatformResult.data ?? []) {
    const value=platformOf(row.platform);
    if(value)publishedPlatforms.set(row.id,value);
  }
  const importedMap = new Map<string,GameCardMetadata>(
    (importedResult.data ?? []).map((game) => [
      game.id,
      {
        title: game.title,
        developerName:
          game.developer_name ?? "Unknown developer",
        genre: game.genre ?? "Genre not listed",
        imageUrl: game.image_url ?? null,
        steamAppId: "steam_app_id" in game && /^[0-9]+$/.test(String(game.steam_app_id||"")) ? String(game.steam_app_id) : null,
        platform: platformOf("platform" in game ? game.platform : null) ?? "steam",
      },
    ])
  );

  const approvedMap = new Map<string,GameCardMetadata>(
    ((approvedResult.data ?? []) as {id:string;title:string|null;developer_name:string|null;genre:string|null;image_url:string|null;steam_app_id:string|null}[]).map((game) => [
      game.id,
      {
        title: game.title ?? "Unknown game",
        developerName:
          game.developer_name ?? "Unknown developer",
        genre: game.genre ?? "Genre not listed",
        imageUrl: game.image_url ?? null,
        steamAppId: "steam_app_id" in game && /^[0-9]+$/.test(String(game.steam_app_id||"")) ? String(game.steam_app_id) : null,
        platform: publishedPlatforms.get(game.id) ?? null,
      },
    ])
  );

  const submissionMap = new Map<string,GameCardMetadata>(
    (submissionResult.data ?? []).map((game) => [
      game.id,
      {
        title: game.title,
        developerName:
          game.developer_name ?? "Unknown developer",
        genre: game.genre ?? "Genre not listed",
        imageUrl: game.image_url ?? null,
        steamAppId: "steam_app_id" in game && /^[0-9]+$/.test(String(game.steam_app_id||"")) ? String(game.steam_app_id) : null,
        platform: platformOf("platform" in game ? game.platform : null) ?? publishedPlatforms.get(game.id) ?? null,
      },
    ])
  );

  for(const row of studioId ? studio?.listings ?? [] : []) {
    const map = row.kind === "imported" ? importedMap : row.kind === "approved" ? approvedMap : submissionMap;
    const existing=map.get(row.id);
    map.set(row.id,{title:row.title||"Unknown game",developerName:row.developer_name||"Unknown developer",genre:row.genre||"Genre not listed",imageUrl:row.image_url,steamAppId:row.steam_app_id,platform:existing?.platform??publishedPlatforms.get(row.id)??(row.kind==="imported"?"steam":null)});
  }

  const claims: DeveloperClaim[] = rawClaims.map(
    (claim) => {
      let target:
        | {
            title: string;
            developerName: string;
          }
        | undefined;

      if (claim.imported_game_id) {
        target = importedMap.get(
          claim.imported_game_id
        );
      }

      if (!target && claim.approved_game_id) {
        target = approvedMap.get(
          claim.approved_game_id
        );
      }

      if (!target && claim.submission_id) {
        target = submissionMap.get(
          claim.submission_id
        );
      }

      return {
        ...claim,
        gameTitle: target?.title ?? "Unknown game",
        developerName:
          target?.developerName ?? "Unknown developer",
      };
    }
  );

  const linkedGamesWithoutPlaytests = rawLinks.map(
    (link) => {
      const approvedClaimIds=claims.filter(claim=>claim.status==="Approved"
        && (!link.source_claim_id || claim.id===link.source_claim_id)
        && ((!!link.imported_game_id && claim.imported_game_id===link.imported_game_id)
          || (!!link.approved_game_id && claim.approved_game_id===link.approved_game_id)
          || (!!link.submission_id && claim.submission_id===link.submission_id)))
        .map(claim=>claim.id);
      if (link.imported_game_id) {
        const target = importedMap.get(
          link.imported_game_id
        );

        return {
          linkId: link.id,
          approvedClaimIds,
          identity: target?.steamAppId ? `steam:${target.steamAppId}` : `game:${link.imported_game_id}`,
          gameId: link.imported_game_id,
          importedGameId: link.imported_game_id,
          approvedGameId: null,
          submissionId: null,
          gameTitle: target?.title ?? "Unknown game",
          developerName:
            target?.developerName ?? "Unknown developer",
          genre: target?.genre ?? "Genre not listed",
          platform: target?.platform ?? "steam",
          imageUrl: target?.imageUrl ?? null,
          relationship: link.relationship,
          sourceType: "Imported Steam game" as const,
          verificationStatus: "Not yet verified" as const,
          linkedAt: link.created_at,
        };
      }

      if (link.approved_game_id) {
        const target = approvedMap.get(
          link.approved_game_id
        );

        return {
          linkId: link.id,
          approvedClaimIds,
          identity: target?.steamAppId ? `steam:${target.steamAppId}` : `game:${link.approved_game_id}`,
          gameId: link.approved_game_id,
          importedGameId: null,
          approvedGameId: link.approved_game_id,
          submissionId: null,
          gameTitle: target?.title ?? "Unknown game",
          developerName:
            target?.developerName ?? "Unknown developer",
          genre: target?.genre ?? "Genre not listed",
          platform: target?.platform ?? null,
          imageUrl: target?.imageUrl ?? null,
          relationship: link.relationship,
          sourceType: "Approved game" as const,
          verificationStatus: "Not yet verified" as const,
          linkedAt: link.created_at,
        };
      }

      const target = link.submission_id
        ? submissionMap.get(link.submission_id)
        : undefined;

      return {
        linkId: link.id,
          approvedClaimIds,
        identity: target?.steamAppId ? `steam:${target.steamAppId}` : `game:${link.submission_id||link.id}`,
        gameId: link.submission_id ?? link.id,
        importedGameId: null,
        approvedGameId: null,
        submissionId: link.submission_id,
        gameTitle: target?.title ?? "Unknown game",
        developerName:
          target?.developerName ?? "Unknown developer",
        genre: target?.genre ?? "Genre not listed",
        platform: target?.platform ?? null,
        imageUrl: target?.imageUrl ?? null,
        relationship: link.relationship,
        sourceType: "Submitted game" as const,
        verificationStatus: "Not yet verified" as const,
        linkedAt: link.created_at,
      };
    }
  );

  const linkedGameCandidates: LinkedGame[] =
    linkedGamesWithoutPlaytests
      .map((game) => {
        const playtests = findPlaytestsForGame(game, rawPlaytests);

        return {
          ...game,
          latestPlaytest: playtests.find(p=>p.status!=="closed") ?? playtests[0] ?? null,
          playtests,
          currentReception: receptionForGame(game, rawReceptions),
        };
      })
      .sort((a, b) => {
        const aHasOpenPlaytest = a.playtests.some(
          (playtest) => playtest.status === "open"
        );
        const bHasOpenPlaytest = b.playtests.some(
          (playtest) => playtest.status === "open"
        );

        if (aHasOpenPlaytest !== bHasOpenPlaytest) {
          return aHasOpenPlaytest ? -1 : 1;
        }

        const aLatestPlaytestTime = a.latestPlaytest
          ? new Date(a.latestPlaytest.createdAt).getTime()
          : 0;
        const bLatestPlaytestTime = b.latestPlaytest
          ? new Date(b.latestPlaytest.createdAt).getTime()
          : 0;

        if (aLatestPlaytestTime !== bLatestPlaytestTime) {
          return bLatestPlaytestTime - aLatestPlaytestTime;
        }

        return (
          new Date(b.linkedAt).getTime() -
          new Date(a.linkedAt).getTime()
        );
      });

  const linkedGames = Array.from(linkedGameCandidates.reduce((groups,game)=>{
    const key=Array.from(groups.entries()).find(([,other])=>other.gameId===game.gameId||other.identity===game.identity)?.[0]||game.identity;
    const previous=groups.get(key);
    if(!previous){groups.set(key,game);return groups;}
    const playtests=Array.from(new Map([...previous.playtests,...game.playtests].map(p=>[p.id,p])).values()).sort((a,b)=>new Date(b.createdAt).getTime()-new Date(a.createdAt).getTime());
    const active=playtests.find(p=>p.status!=="closed");
    const representative=active&&game.playtests.some(p=>p.id===active.id)?game:previous;
    groups.set(key,{...representative,platform:representative.platform??previous.platform??game.platform,approvedClaimIds:[...new Set([...previous.approvedClaimIds,...game.approvedClaimIds])],playtests,latestPlaytest:active||playtests[0]||null,currentReception:representative.currentReception||previous.currentReception||game.currentReception});return groups;
  },new Map<string,LinkedGame>()).values());

  for(let start=0;start<linkedGames.length;start+=12){
    const batch=linkedGames.slice(start,start+12);
    const changes=await listingUpdates(supabase,batch.map(game=>({kind:game.importedGameId?"imported":game.approvedGameId?"approved":"submission",id:(game.importedGameId||game.approvedGameId||game.submissionId)!})));
    for(const game of batch){const update=changes?.find(row=>row.id===(game.importedGameId||game.approvedGameId||game.submissionId));if(update){game.gameTitle=update.fields.title||game.gameTitle;game.developerName=update.fields.developer_name||game.developerName;game.genre=update.fields.genre||game.genre;if(Object.hasOwn(update.fields,"platform"))game.platform=platformOf(update.fields.platform);game.imageUrl=Object.hasOwn(update.fields,"image_url")?update.fields.image_url:game.imageUrl;game.listingNotice=listingNotice(update);}}
  }
  const { data: firstTipBadges } = await supabase
    .from("developer_badges")
    .select("awarded_at")
    .eq("developer_id", user.id)
    .eq("badge_key", "first_tester_tip")
    .limit(1);
  const firstTipBadge = Array.isArray(firstTipBadges) ? firstTipBadges[0] ?? null : null;
  const firstTipBadgeAwardedAt = firstTipBadge?.awarded_at ?? null;

  const developerXp =
    typeof profile.developer_xp === "number"
      ? profile.developer_xp
      : 0;

  const developerProgress =
    getDeveloperProgress(developerXp);

  const developerTitle =
    getDeveloperTitle(developerProgress.level);

  const submissionTitleById = new Map(
    games.map((game) => [game.id, game.title])
  );

  const completedPulseRuns = pulseJobs.filter(
    (job) => job.status === "COMPLETE"
  );

  const planResult = await planPromise;
  const initialPlan = planResult && !planResult.error
    ? ((planResult.data as DeveloperPlan | null) ?? undefined)
    : undefined;

  return <DeveloperWorkspace key={studioId} initialPlan={initialPlan} studioId={studioId} studios={studio?.studios??[]} studioRole={studioRole??undefined} diagnosticsNotice={<PulseAvailability submissions={submissions.map(game=>({id:game.id,title:game.title||"Submitted game"}))}/>} showPlan feedbackCountsReady={!receptionError}
 warnings={[...(pulseJobsError?["PULSE diagnostics could not be loaded. Your games and campaign actions remain available."]:[]),...(receptionError?["Feedback totals could not be loaded. Open a game to retry its build results."]:[]),...((importedResult.error||approvedResult.error||submissionResult.error)?["Some game details could not be loaded; titles or covers may be unavailable."]:[])]}
 games={linkedGames.map(game=>({campaignIds:game.playtests.map(p=>p.id),id:game.linkId,title:game.gameTitle,image:game.imageUrl,platformLabel:platformDisplayName(game.platform),status:game.latestPlaytest?`Playtest ${game.latestPlaytest.completedAt?"completed":game.latestPlaytest.status}`:"No playtest",...sidebarFeedback(game,rawReceptions,!!receptionError),hasPlaytest:game.playtests.length>0,active:game.playtests.some(p=>p.status==="open"||p.status==="paused"),hasFeedback:overallReceptionAcrossBuilds(game.playtests.map(p=>p.id),rawReceptions).acceptedTests>0,content:((game) => {
              const overallReception=overallReceptionAcrossBuilds(game.playtests.map(p=>p.id),rawReceptions);
              const hasPulse = completedPulseRuns.some(
                (run) => run.submission_id === game.submissionId
              );

              return (
              <article
                key={game.linkId}
                className="group overflow-hidden rounded-xl border border-white/10 bg-[#0d110f]"
              >
                <div className="px-5 py-4 sm:px-6" aria-label="Game feedback summary">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md border border-emerald-400/20 bg-emerald-400/[0.05] px-2.5 py-1 text-xs font-semibold text-emerald-200">Overall · All builds</span>
                    <span className="rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-semibold text-zinc-200">
                      {overallReception.overallScore===null ? "No score yet" : `${overallReception.overallScore.toFixed(1)}/10`}
                    </span>
                    <span className="text-xs text-zinc-400">
                      {overallReception.acceptedTests} accepted report{overallReception.acceptedTests===1?"":"s"} · {overallReception.rounds} playtest round{overallReception.rounds===1?"":"s"}
                    </span>
                    <span className="ml-auto text-xs text-zinc-500">
                      {hasPulse ? (game.latestPlaytest ? `Playtest: ${game.latestPlaytest.completedAt ? "completed" : game.latestPlaytest.status} · PULSE complete` : "PULSE complete") : "No PULSE run"}
                    </span>
                  </div>
                </div>

                <div className="border-t border-white/10 p-5 sm:p-6">
                  <div className="grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
                  <div className="rounded-lg border border-white/10 bg-[#101512] p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                      Relationship
                    </p>

                    <p className="mt-2 text-sm text-zinc-200">
                      {game.relationship}
                    </p>
                  </div>

                  <div className="rounded-lg border border-white/10 bg-[#101512] p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                      Added to My Games
                    </p>

                    <p className="mt-2 text-sm text-zinc-200">
                      {formatDate(game.linkedAt)}
                    </p>
                  </div>
                </div>

                {game.approvedClaimIds.length>0 && <div className="mt-5 max-w-2xl rounded-lg border border-[#77f29b]/20 bg-[#77f29b]/[0.05] p-4">
                  <p className="font-semibold text-[#77f29b]">
                    Developer claim approved
                  </p>

                  <p className="mt-2 text-sm leading-6 text-zinc-400">
                    Your developer claim for this game was approved.
                    Playtesting is separate from
                    optional independent gameplay assessment.
                  </p>
                </div>}

                  {canEdit&&<a href={`/submit?edit=${encodeURIComponent(game.importedGameId||game.approvedGameId||game.submissionId||"")}&listing=${game.importedGameId?"imported":game.approvedGameId?"approved":"submission"}`} className="my-4 inline-block rounded-lg border border-emerald-300/30 px-4 py-2 text-sm font-semibold text-emerald-200">Edit listing</a>}
                  <div id={`start-playtest-${game.linkId}`} data-start-playtest className="scroll-mt-24">
                  <StartPlaytest
                    gameLinkId={game.linkId}
                    unlockReturnSessionId={unlockReturnGameLinkId === game.linkId ? unlockReturnSessionId : undefined}
                    gameTitle={game.gameTitle}
                    gameGenre={game.genre === "Genre not listed" ? "" : game.genre}
                    developerName={game.developerName}
                    gameSource={{
                      importedGameId: game.importedGameId,
                      approvedGameId: game.approvedGameId,
                      submissionId: game.submissionId,
                    }}
                    existingPlaytest={game.latestPlaytest}
                    playtests={game.playtests}
                    accountHasActivePlaytest={accountHasActivePlaytest}
                    studioId={studioId||undefined}
                    readOnly={!canEdit}
                    sharedMember={Boolean(studioId&&!ownerView)}
                  />
                  </div>
                  {ownerView&&<LegacyPrivateEvidence submissionId={game.submissionId||game.approvedGameId}/>}
                  <GameLinksEngagement readOnly={!ownerView} playtest={game.latestPlaytest||undefined} source={{kind:game.importedGameId?"imported":game.approvedGameId?"approved":"submission",id:(game.importedGameId||game.approvedGameId||game.submissionId)!}} />
                  {canPublish&&<ListingControls id={(game.importedGameId||game.approvedGameId||game.submissionId)!} kind={game.importedGameId?"imported":"submission"} title={game.gameTitle} approved collapsed/>}
                </div>
              </article>
              );
            })(game)}))}
 submissions={games.map(game=>({id:game.id,title:game.title,status:game.status,missingCount:submissionIssues(game as unknown as Record<string,unknown>,game.title).length,correctionHref:submissionReviewPresentation(game.status).action?`/submit?edit=${encodeURIComponent(game.id)}`:undefined,context:formatDate(game.submitted_at),content:<><SubmissionContact id={game.id}/><GameplayEditor id={game.id}/>{((game) => (
              <article
                key={game.id}
                className="rounded-lg border border-white/[0.08] bg-[#101512] p-4 transition hover:border-white/15 hover:bg-[#141b17]"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="text-xl font-semibold">
                      {game.title}
                    </h3>

                    <p className="mt-1 text-sm text-zinc-400">
                      {game.genre}
                    </p>

                    <p className="mt-2 text-xs text-zinc-500">
                      Submitted{" "}
                      {formatDate(game.submitted_at)}
                    </p>
                  </div>

                  <span
                    className={`rounded-md border px-3 py-2 text-sm ${submissionStatusClasses(
                      game.status
                    )}`}
                  >
                    {game.status}
                  </span>
                </div>
              </article>
            ))(game)}<section className={game.status==="Rejected"?"mt-3 rounded-xl border border-red-400/40 bg-[#211313] p-4 text-sm text-zinc-300":"mt-3 rounded-xl border border-white/10 bg-[#0d110f] p-4 text-sm text-zinc-300"}><h3 className="font-semibold">{game.status==="Rejected"?"Rejection reason":game.status==="Needs More Information"?"Information requested":"Reviewer Notes"}</h3><p className="mt-2 whitespace-pre-wrap">{game.review_reason||"No review reason recorded."}</p><p className="mt-2">{submissionReviewPresentation(game.status).summary}</p>{submissionReviewPresentation(game.status).action&&<a className="mt-4 inline-block rounded-lg bg-emerald-400 px-4 py-3 font-semibold text-black" href={`/submit?edit=${encodeURIComponent(game.id)}`}>{submissionReviewPresentation(game.status).action}</a>}</section><aside className="mt-3 rounded-xl border border-amber-300/20 bg-[#0d110f] p-4 text-sm text-zinc-300"><h3 className="font-semibold">Automatic completeness check</h3><p className="mt-2 whitespace-pre-wrap">{submissionReviewPresentation(game.status,submissionIssues(game as unknown as Record<string,unknown>,game.title)).completeness}</p></aside><ListingControls id={game.id} title={game.title} approved={game.status==="Approved"} collapsed/></>}))}
 claims={claims.map(claim=>({id:claim.id,title:claim.gameTitle,status:claim.status,context:claim.relationship,content:((claim) => (
              <article
                key={claim.id}
                className="overflow-hidden rounded-xl border border-white/10 bg-[#0d110f]"
              >
                <div className="p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-xl font-semibold">
                          {claim.gameTitle}
                        </h3>

                        <span className="rounded-md border border-violet-300/20 bg-violet-300/10 px-2.5 py-1 text-xs font-medium text-violet-200">
                          Developer claim
                        </span>
                      </div>

                      <p className="mt-1 text-sm text-zinc-400">
                        {claim.developerName}
                      </p>

                      <p className="mt-2 text-xs text-zinc-500">
                        Claim submitted{" "}
                        {formatDate(claim.created_at)}
                      </p>
                    </div>

                    <span
                      className={`rounded-md border px-3 py-2 text-xs font-medium ${claimStatusClasses(
                        claim.status
                      )}`}
                    >
                      {claim.status}
                    </span>
                  </div>

                  <div className="mt-5 grid gap-4 sm:grid-cols-2">
                    <div className="rounded-lg border border-white/10 bg-[#101512] p-4">
                      <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                        Relationship
                      </p>

                      <p className="mt-2 text-sm text-zinc-200">
                        {claim.relationship}
                      </p>
                    </div>

                    <div className="rounded-lg border border-white/10 bg-[#101512] p-4">
                      <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                        Claim reason
                      </p>

                      <p className="mt-2 text-sm leading-6 text-zinc-300">
                        {claim.claim_reason}
                      </p>
                    </div>
                  </div>

                  {claim.evidence_url && (
                    <div className="mt-4">
                      <a
                        href={claim.evidence_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-semibold text-[#77f29b] hover:underline"
                      >
                        View submitted evidence ↗
                      </a>
                    </div>
                  )}

                  {claim.status === "Pending" && (
                    <div className="mt-5 rounded-lg border border-sky-300/20 bg-sky-300/[0.06] p-4">
                      <p className="font-semibold text-sky-200">
                        Awaiting admin review
                      </p>

                      <p className="mt-2 text-sm leading-6 text-zinc-400">
                        Playtested is reviewing your relationship
                        with this game. No further action is
                        required unless more information is
                        requested.
                      </p>
                    </div>
                  )}

                  {claim.status ===
                    "Needs More Information" && (
                    <div className="mt-5 rounded-lg border border-amber-300/25 bg-amber-300/[0.07] p-4">
                      <p className="font-semibold text-amber-200">
                        More information required
                      </p>

                      <p className="mt-2 text-sm leading-6 text-zinc-300">
                        {claim.admin_notes ||
                          "Playtested needs some additional information before this claim can be approved."}
                      </p>
                    </div>
                  )}

                  {claim.status === "Rejected" && (
                    <div className="mt-5 rounded-lg border border-red-400/25 bg-red-400/[0.07] p-4">
                      <p className="font-semibold text-red-200">
                        Claim rejected
                      </p>

                      {claim.admin_notes && (
                        <p className="mt-2 text-sm leading-6 text-red-100/80">
                          {claim.admin_notes}
                        </p>
                      )}
                    </div>
                  )}

                  {claim.status === "Approved" && (
                    <div className="mt-5 rounded-lg border border-[#77f29b]/25 bg-[#77f29b]/[0.07] p-4">
                      <p className="font-semibold text-[#77f29b]">
                        Developer relationship approved
                      </p>

                      <p className="mt-2 text-sm leading-6 text-zinc-300">
                        This game is now connected to your
                        developer account and appears in My Games
                        above.
                      </p>

                      <p className="mt-2 text-xs leading-5 text-zinc-500">
                        Ownership approval does not mean the game
                        has a completed independent gameplay assessment.
                      </p>
                    </div>
                  )}
                </div>
              </article>
            ))(claim)}))}
 diagnostics={pulseJobs.map(job=>{
 const latestPulseRun=job;
 const latestPulseSummary=getPulseReportSummary(job.report_json);
 const completedPulseRuns=pulseJobs.filter(run=>run.submission_id===job.submission_id&&run.status==="COMPLETE");
 const gameJobs=pulseJobs.filter(run=>run.submission_id===job.submission_id);
 return {id:job.id,title:submissionTitleById.get(job.submission_id)||"Submitted game unavailable",status:job.status,context:pulseMessage("existing",job)+"\n"+formatDate(job.created_at)+(job.build_sha256?` | Build ${job.build_sha256.slice(0,12)}`:" | Build identifier not recorded"),content:(()=>{const pulseJobs=gameJobs;return (<details open className="group mt-8 overflow-hidden rounded-xl border border-[#77f29b]/20 bg-[#0d110f]">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-5 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#77f29b]">
                PULSE diagnostics
              </p>
              {latestPulseRun && (
                <span className="rounded-full border border-[#77f29b]/20 bg-[#77f29b]/10 px-2 py-0.5 text-[11px] font-semibold text-[#77f29b]">
                  Stored run
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-zinc-400">
              {latestPulseRun
                ? `${completedPulseRuns.length} completed run${completedPulseRuns.length === 1 ? "" : "s"} · ${latestPulseSummary.available ? latestPulseSummary.summary : "No detailed report stored"}`
                : "Automated build, launch, stability and security diagnostics."}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-3 text-sm text-zinc-500">
            <span>{pulseJobs.length} loaded for this game</span>
            <span className="transition group-open:rotate-180">▼</span>
          </div>
        </summary>

        <div className="border-t border-white/10 px-5 py-5 sm:px-6">
          {latestPulseRun ? (
            <>
              <PulseJobStatus status={latestPulseRun.status} updatedAt={latestPulseRun.updated_at}/>
              <p className="mb-4 text-sm text-zinc-400">Technical diagnostics for this submitted game and stored build only. They are not a gameplay-quality assessment or a guarantee of safety.</p>
              <p className="mb-3 break-all text-xs text-zinc-400">Run: {latestPulseRun.id} | Build SHA-256: {latestPulseRun.build_sha256 || "Not recorded"}</p>
              {latestPulseRun.error_message && <p role="alert" className="mb-4 rounded-lg border border-red-300/30 p-3 text-sm text-red-200">{latestPulseRun.error_message}</p>}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-zinc-500">
                    Selected run
                  </p>
                  <h3 className="mt-1 text-lg font-semibold text-zinc-100">
                    {submissionTitleById.get(latestPulseRun.submission_id) ?? "Submitted game"}
                  </h3>
                  <p className="mt-1 text-sm text-zinc-500">
                    {latestPulseRun.completed_at
                      ? formatDate(latestPulseRun.completed_at)
                      : "Completion time not recorded"}
                    {latestPulseRun.worker_version
                      ? ` · Worker ${latestPulseRun.worker_version}`
                      : ""}
                  </p>
                </div>

                <span className={`rounded-md border px-3 py-1.5 text-xs font-semibold ${pulseStatusClasses(latestPulseRun.status)}`}>
                  {latestPulseRun.status}
                </span>
              </div>

              {latestPulseSummary.available ? (
                <>
                  <div className="mt-5 rounded-lg border border-[#77f29b]/20 bg-[#77f29b]/[0.04] px-4 py-3">
                    <p className="font-medium text-zinc-100">
                      {latestPulseSummary.summary}
                    </p>
                    <p className="mt-1 text-sm text-zinc-500">
                      {latestPulseRun.status !== "COMPLETE" ? "This run is not complete; stored metrics may be partial." : latestPulseSummary.issueCount === 0
                        ? "PULSE found no repeatable technical failures in this run."
                        : `${latestPulseSummary.issueCount} technical warning${latestPulseSummary.issueCount === 1 ? "" : "s"} recorded.`}
                    </p>
                  </div>

                  <div className="mt-4 grid gap-px overflow-hidden rounded-lg border border-white/10 bg-white/10 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="bg-[#090b0a] p-4">
                      <p className="text-xs uppercase tracking-wider text-zinc-600">Checks</p>
                      <p className="mt-1 text-lg font-semibold text-zinc-100">
                        {latestPulseSummary.successfulLoads}/{latestPulseSummary.totalChecks}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">Build loads completed</p>
                    </div>
                    <div className="bg-[#090b0a] p-4">
                      <p className="text-xs uppercase tracking-wider text-zinc-600">Launch</p>
                      <p className="mt-1 text-lg font-semibold text-zinc-100">
                        {latestPulseSummary.launchPassed}/{latestPulseSummary.launchTotal}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">Successful starts</p>
                    </div>
                    <div className="bg-[#090b0a] p-4">
                      <p className="text-xs uppercase tracking-wider text-zinc-600">Restart</p>
                      <p className="mt-1 text-lg font-semibold text-zinc-100">
                        {latestPulseSummary.restartPassed}/{latestPulseSummary.restartTotal}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">Successful restarts</p>
                    </div>
                    <div className="bg-[#090b0a] p-4">
                      <p className="text-xs uppercase tracking-wider text-zinc-600">Runtime issues</p>
                      <p className="mt-1 text-lg font-semibold text-zinc-100">
                        {latestPulseSummary.runtimeErrors +
                          latestPulseSummary.failedRequests +
                          latestPulseSummary.stalls +
                          latestPulseSummary.workerErrors}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">Errors, requests, stalls</p>
                    </div>
                  </div>

                  <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                    <div className={`rounded-lg border p-3 ${
                      latestPulseSummary.securityBlocked
                        ? "border-red-400/30 bg-red-400/[0.07]"
                        : "border-[#77f29b]/25 bg-[#77f29b]/[0.055]"
                    }`}>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Malware scan
                      </p>
                      <p className={`mt-1 text-xs font-semibold ${
                        latestPulseSummary.securityBlocked ? "text-red-300" : "text-[#77f29b]"
                      }`}>
                        {latestPulseSummary.securityBlocked
                          ? "Blocked"
                          : latestPulseSummary.securityStatus || "Not recorded"}
                      </p>
                    </div>

                    <div className="rounded-lg border border-white/[0.08] bg-[#101512] p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Package
                      </p>
                      <p className="mt-1 text-xs font-semibold text-zinc-200">
                        {latestPulseSummary.packageValid ? "Valid" : "Not confirmed"}
                      </p>
                    </div>

                    <div className="rounded-lg border border-white/[0.08] bg-[#101512] p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Entry point
                      </p>
                      <p className="mt-1 text-xs font-semibold text-zinc-200">
                        {latestPulseSummary.entryPointFound ? "Found" : "Not confirmed"}
                      </p>
                    </div>

                    <div className="rounded-lg border border-white/[0.08] bg-[#101512] p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Immediate crashes
                      </p>
                      <p className="mt-1 text-xs font-semibold text-zinc-200">
                        {latestPulseSummary.immediateCrashes}
                      </p>
                    </div>

                    <div className="rounded-lg border border-white/[0.08] bg-[#101512] p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Median load
                      </p>
                      <p className="mt-1 text-xs font-semibold text-zinc-200">
                        {latestPulseSummary.medianLoadMs
                          ? `${latestPulseSummary.medianLoadMs} ms`
                          : "—"}
                      </p>
                    </div>
                  </div>

                  <p className="mt-3 text-[11px] text-zinc-600">
                    PULSE run duration:{" "}
                    {latestPulseSummary.durationMs
                      ? `${(latestPulseSummary.durationMs / 1000).toFixed(1)} seconds`
                      : "—"}
                  </p>
                </>
              ) : (
                <div className="mt-5 rounded-lg border border-white/10 bg-[#101512] p-4 text-sm text-zinc-500">
                  {latestPulseRun.status === "COMPLETE" ? "This run completed, but a detailed report is not stored." : "A completed report is not available for this run. Check its status and any error below."}
                </div>
              )}


            </>
          ) : (
            <div className="rounded-lg border border-white/10 bg-[#101512] p-5">
              <p className="font-semibold text-zinc-200">No PULSE diagnostics yet</p>
              <p className="mt-2 text-sm leading-6 text-zinc-500">
                PULSE runs will appear here after you submit a build for technical diagnostics.
              </p>
            </div>
          )}
        </div>
      </details>);})()};
 })}
 diagnosticsReady={!pulseJobsError}
 extras={<><details id="developer-experience" open className="group mt-5 scroll-mt-24 overflow-hidden rounded-xl border border-white/10 bg-[#0d110f]">
        <summary className="cursor-pointer list-none px-5 py-5 sm:px-6 sm:py-6">
          <div className="flex items-start justify-between gap-5">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-zinc-400">
                Developer progression
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span className="whitespace-nowrap text-lg font-semibold text-zinc-100">
                  Level {developerProgress.level}
                </span>

                <span className="whitespace-nowrap rounded-full border border-[#77f29b]/30 bg-[#77f29b]/10 px-4 py-1.5 text-xs font-semibold text-[#77f29b]">
                  {developerTitle}
                </span>

                <span className="whitespace-nowrap text-xs text-zinc-500">
                  {developerXp} XP total
                </span>
              </div>
            </div>

            <span className="shrink-0 text-sm text-zinc-400 transition group-open:rotate-180">
              ▼
            </span>
          </div>

          <div className="mt-6 rounded-lg border border-white/[0.07] bg-[#101512] p-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-zinc-300">
                  XP to Level {developerProgress.level + 1}
                </p>
                <p className="mt-1 text-[11px] text-zinc-400">
                  Keep building experience to unlock the next developer level.
                </p>
              </div>

              <span className="shrink-0 rounded-md border border-[#77f29b]/20 bg-[#77f29b]/[0.07] px-2.5 py-1 text-xs font-semibold text-[#77f29b]">
                {developerProgress.xpIntoLevel} / {developerProgress.xpForNextLevel} XP
              </span>
            </div>

            <div role="progressbar" aria-label="Developer XP toward next level" aria-valuemin={0} aria-valuemax={developerProgress.xpForNextLevel} aria-valuenow={developerProgress.xpIntoLevel} className="mt-4 h-3 w-full overflow-hidden rounded-full border border-white/[0.08] bg-[#151a17]">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${developerProgress.progressPercent}%`,
                  backgroundColor: "#77f29b",
                  boxShadow: "0 0 14px rgba(119, 242, 155, 0.35)",
                }}
              />
            </div>

            <div className="mt-2 flex justify-between text-[10px] text-zinc-400">
              <span>Level {developerProgress.level}</span>
              <span>{developerProgress.progressPercent}%</span>
              <span>Level {developerProgress.level + 1}</span>
            </div>
          </div>
        </summary>

        <div className="grid gap-3 border-t border-white/10 px-5 py-5 sm:grid-cols-3 sm:px-6">
          <div className="rounded-lg bg-[#101512] p-4">
            <p className="text-[10px] uppercase tracking-wider text-zinc-400">
              Current level
            </p>
            <p className="mt-1 text-lg font-semibold text-zinc-100">
              Level {developerProgress.level}
            </p>
          </div>

          <div className="rounded-lg bg-[#101512] p-4">
            <p className="text-[10px] uppercase tracking-wider text-zinc-400">
              Total experience
            </p>
            <p className="mt-1 text-lg font-semibold text-[#77f29b]">
              {developerXp} XP
            </p>
          </div>

          <div className="rounded-lg bg-[#101512] p-4">
            <p className="text-[10px] uppercase tracking-wider text-zinc-400">
              Next milestone
            </p>
            <p className="mt-1 text-lg font-semibold text-zinc-100">
              Level {developerProgress.level + 1}
            </p>
          </div>

          <p className="text-xs leading-5 text-zinc-400 sm:col-span-3">
            Build your Playtested developer experience through validated milestones and meaningful participation.
          </p>
          {firstTipBadge && firstTipBadgeAwardedAt && <div className="sm:col-span-3 flex flex-col items-center justify-center gap-2 py-5 text-center">
            <img src="/badges/first-tester-tip.svg" alt="First Tester Tip achievement badge" width="112" height="112" className="h-28 w-28 object-contain drop-shadow-[0_0_18px_rgba(245,158,11,0.18)]" />
            <p className="text-sm font-semibold text-zinc-100">First Tester Tip</p>
            <p className="text-xs text-zinc-500">{formatDate(firstTipBadgeAwardedAt)}</p>
          </div>}
        </div>
      </details></>}
 />;
}

export default function MySubmissionsPage({searchParams}:{searchParams:Promise<MyGamesSearchParams>}) {
  return (
    <main className="site-atmosphere-page min-h-screen text-zinc-100">
      <SiteHeader />

      <section className="mx-auto max-w-6xl px-6 py-12">
        <p className="text-xs tracking-[0.2em] text-[#77f29b]">
          DEVELOPER DASHBOARD
        </p>

        <h1 className="mt-3 text-4xl font-bold">
          My Games
        </h1>

        <p className="mt-3 max-w-3xl text-zinc-400">
          Manage your games, run playtests and track developer
          activity.
        </p>

        <Suspense fallback={<LoadingDashboard />}>
          <DeveloperDashboard searchParams={searchParams} />
        </Suspense>
      </section>
    </main>
  );
}
