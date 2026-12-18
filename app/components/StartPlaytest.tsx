"use client";
import DisclosureHeading from "./DisclosureHeading";
import DisclosureControl from "./DisclosureControl";
import {intentCounts,intentText} from "@/lib/intent-counts";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createClient } from "../../lib/supabase";

import { CampaignPlaces, FeedbackSignal, useTestingCapacityPolicy, PlacesRules } from "./TestingPolicy";
import { CampaignAudienceAvailabilityCheck, audienceSelectionKey, type AudienceAvailability } from "./CampaignAudienceFields";
import {useDeveloperPlan,allowanceError} from "./DeveloperPlan";
import DurationPicker from "./DurationPicker";
import { createPortal } from "react-dom";
import PrintFeedback, { PrintFeedbackButton } from "./PrintFeedback";
import {openGameTraffic} from "./GameLinksEngagement";
import { FeedbackActions } from "./FeedbackActions";
import FeedbackUsefulness, { type FeedbackUsefulnessValue } from "./FeedbackUsefulness";
import UsefulFeedbackBadge from "./UsefulFeedbackBadge";
import {emitBuildReception,receptionFromReports} from "./BuildReceptionSummary";
import AnonymousTesterLabel from "./AnonymousTesterLabel";
import { summarizePlaytime, formatPlaytime } from "@/lib/playtime";
import TesterInvitationAction, {type TesterInvitationStatus} from "./TesterInvitationAction";
import { canPurchaseReciprocityUnlock } from "@/lib/developer-reciprocity/eligibility.mjs";

type GameSource = {
  importedGameId: string | null;
  approvedGameId: string | null;
  submissionId: string | null;
};

function asDateTimeLocal(value: string) {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function formatSteamKeyDraft(value: string) {
  const key = value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 15);
  return [key.slice(0, 5), key.slice(5, 10), key.slice(10, 15)]
    .filter(Boolean)
    .join("-");
}

function isCompleteSteamKey(value: string) {
  return /^[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(value.trim().toUpperCase());
}

function formatSteamKeyCooldown(value: string) {
  return new Date(value).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

type PlaytestStatus = "draft" | "open" | "paused" | "closed";
type PlaytestAccessType =
  | "steam_demo"
  | "steam_game"
  | "browser_game"
  | "download_build"
  | "other";
type PlaytestAudience =
  | "playtested_testers"
  | "own_community"
  | "both";

type ExistingPlaytest = {
  id: string;
  status: PlaytestStatus;
  shareToken: string;
  accessLink: string;
  accessType?: PlaytestAccessType;
  instructions: string;
  focusAreas: string[];
  audience: PlaytestAudience;
  targetTesters: number;
  estimatedMinutes: number | null;
  releaseLabel: string | null;
  createdAt: string;
  publishedAt: string | null;
  completedAt?: string | null;
};

type SteamCampaignKeySlot = {
  slot_number: number;
  has_key: boolean;
  assigned: boolean;
  revealed: boolean;
  assigned_at: string | null;
  replace_available_at: string | null;
  cooldown_hours?: number;
};

type PlaytestedTestProgress = {
  total_testers: number;
  claimed_count: number;
  in_progress_count: number;
  submitted_count: number;
  accepted_count: number;
  rejected_count: number;
};

export type AcceptedIndependentFeedback = {
  test_id: string;
  overall_score: number | null;
  gameplay_score: number | null;
  performance_score: number | null;
  continue_playing: string | null;
  recommend_game: string | null;
  enjoyed_most: string | null;
  frustrations: string | null;
  bugs_found: string | null;
  biggest_improvement: string | null;
  feedback: string | null;
  hours_played: number | null;
  focus_responses: Record<string, unknown> | null;
  submitted_at: string | null;
};

type PrivateEvidenceLink = {test_id: string; document_url: string | null; recording_url: string | null};

export function DeveloperEvidenceLinks({evidence}:{evidence?:PrivateEvidenceLink}) {
  if(!evidence?.document_url && !evidence?.recording_url)return null;
  return <section aria-label="Private supporting evidence" className="mt-4 space-y-3 rounded-lg border border-emerald-300/20 bg-emerald-300/[0.035] p-3">
    <h5 className="font-semibold text-emerald-200">Additional evidence private to you</h5>
    {evidence.document_url?.startsWith("https://") && <div><p className="mb-1 text-xs text-zinc-400">Additional Playtested feedback form</p><a className="break-all text-sm text-emerald-300 underline underline-offset-2" href={evidence.document_url} target="_blank" rel="noopener noreferrer">Open feedback document</a></div>}
    {evidence.recording_url?.startsWith("https://") && <div><p className="mb-1 text-xs text-zinc-400">Gameplay recording</p><a className="break-all text-sm text-emerald-300 underline underline-offset-2" href={evidence.recording_url} target="_blank" rel="noopener noreferrer">Watch gameplay recording</a></div>}
    <p className="text-xs text-zinc-500">External file permissions may reveal the sharer’s identity. Links are not embedded automatically.</p>
  </section>;
}

type CommunityFeedbackResponse = {
  feedback_id: string;
  participant_id: string;
  overall_score: number;
  gameplay_score: number | null;
  controls_score: number | null;
  performance_score: number | null;
  enjoyed: string;
  struggled: string;
  improvements: string;
  bugs: string | null;
  recommendation: "yes" | "maybe" | "no";
  additional_comments: string | null;
  submitted_at: string;
};

type CommunityPlaytestResults = {
  playtest_id: string;
  title: string;
  status: PlaytestStatus;
  audience: PlaytestAudience;
  summary: {
    community_testing: number;
    community_completed: number;
    community_total: number;
    average_overall: number | null;
    average_gameplay: number | null;
    average_controls: number | null;
    average_performance: number | null;
    recommend_yes: number;
    recommend_maybe: number;
    recommend_no: number;
  };
  responses: CommunityFeedbackResponse[];
};

type StartPlaytestProps = {
  studioId?:string;
  readOnly?:boolean;
  sharedMember?:boolean;
  developerName: string;
  gameTitle: string;
  gameGenre: string;
  gameSource: GameSource;
  existingPlaytest: ExistingPlaytest | null;
  playtests: ExistingPlaytest[];
  accountHasActivePlaytest?: boolean;
  gameLinkId?: string;
  unlockReturnSessionId?: string;
};

type PlaytestEligibility = {
  has_active_playtest: boolean;
  active_playtest_id: string | null;
  active_playtest_status: string | null;
  tester_hub_eligible: boolean;
  tester_hub_reason: string;
  next_tester_hub_at: string | null;
  tester_hub_rounds_last_30_days: number;
};

function CampaignAllowancePanel({eligibility,loading,error,currentPlaytest,onRetry}:{eligibility:PlaytestEligibility|null;loading:boolean;error:string;currentPlaytest:ExistingPlaytest|null;onRetry:()=>void}){
 const active=currentPlaytest?.status==="open"||currentPlaytest?.status==="paused"||(eligibility?.has_active_playtest&&["open","paused"].includes(eligibility.active_playtest_status||""));
 return <>{active&&<p className="my-3 text-sm text-amber-200">This game&apos;s current round must be closed before another round can launch.</p>}{error&&<p role="alert" className="my-3 text-sm text-amber-200">{error} <button type="button" onClick={onRetry} disabled={loading} className="rounded border border-amber-300/30 px-3 py-2">Retry eligibility</button></p>}</>;
}

const RELEASE_LABEL_MAX_LENGTH = 30;

const focusOptions = [
  "Overall experience",
  "Gameplay",
  "Controls",
  "Difficulty & balance",
  "Tutorial / onboarding",
  "Performance",
  "Bugs",
  "UI / UX",
  "Art & presentation",
  "Audio",
];

function playtestStatusClasses(status: PlaytestStatus) {
  if (status === "open") {
    return "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#77f29b]";
  }

  if (status === "draft") {
    return "border-amber-300/30 bg-amber-300/10 text-amber-200";
  }

  if (status === "paused") {
    return "border-sky-300/30 bg-sky-300/10 text-sky-200";
  }

  return "border-white/10 bg-white/[0.04] text-zinc-300";
}

function playtestStatusLabel(status: PlaytestStatus, completedAt?: string | null) {
  if (status === "closed" && completedAt) {
    return "Completed";
  }

  if (status === "open") {
    return "Playtest open";
  }

  if (status === "draft") {
    return "Draft playtest";
  }

  if (status === "paused") {
    return "Playtest paused";
  }

  return "Playtest closed";
}

function audienceLabel(audience: PlaytestAudience) {
  if (audience === "playtested_testers") {
    return "Playtested testers";
  }

  if (audience === "own_community") {
    return "Own community";
  }

  return "Playtested testers + own community";
}

function includesPlaytestedTesters(audience: PlaytestAudience) {
  return audience === "playtested_testers" || audience === "both";
}

function includesOwnCommunity(audience: PlaytestAudience) {
  return audience === "own_community" || audience === "both";
}

function historyFormatScore(score: number | null) {
  return score === null ? "Not rated" : `${score}/10`;
}

function historyFormatDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function HistoricalPlaytestCard({
  playtest,
}: {
  playtest: ExistingPlaytest;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [communityResults, setCommunityResults] =
    useState<CommunityPlaytestResults | null>(null);
  const [independentProgress, setIndependentProgress] =
    useState<PlaytestedTestProgress | null>(null);
  const [acceptedFeedback, setAcceptedFeedback] = useState<
    AcceptedIndependentFeedback[]
  >([]);
  const [testerGenres, setTesterGenres] = useState<Record<string, string[]>>({});
  const [privateEvidence, setPrivateEvidence] = useState<Record<string, PrivateEvidenceLink>>({});

  async function loadResults() {
    if (loading) {
      return;
    }

    setLoading(true);
    setError("");

    const supabase = createClient();

    const [communityResult, progressResult, feedbackResult, genresResult, evidenceResult] =
      await Promise.all([
        supabase.rpc("get_developer_community_playtest_results", {
          p_playtest_id: playtest.id,
        }),
        supabase.rpc("get_developer_playtested_test_progress", {
          p_playtest_id: playtest.id,
        }),
        supabase.rpc("get_developer_accepted_playtest_feedback", {
          p_playtest_id: playtest.id,
        }),
        supabase.rpc("get_developer_feedback_genres", { p_playtest_id: playtest.id }),
        supabase.rpc("get_developer_private_playtest_evidence", { p_playtest_id: playtest.id }),
      ]);

    if (
      communityResult.error ||
      progressResult.error ||
      feedbackResult.error || genresResult.error || evidenceResult.error
    ) {
      setError(
        communityResult.error?.message ??
          progressResult.error?.message ??
          feedbackResult.error?.message ?? genresResult.error?.message ?? evidenceResult.error?.message ??
          "Could not load historical playtest results."
      );
      setLoading(false);
      setTesterGenres({});
      return;
    }

    setCommunityResults(
      (communityResult.data ?? null) as CommunityPlaytestResults | null
    );

    const progressRows = (progressResult.data ??
      []) as PlaytestedTestProgress[];

    setIndependentProgress(progressRows[0] ?? null);
    setAcceptedFeedback(
      (feedbackResult.data ?? []) as AcceptedIndependentFeedback[]
    );
    setPrivateEvidence(Object.fromEntries(((evidenceResult.data ?? []) as PrivateEvidenceLink[]).map(row=>[row.test_id,row])));

    setTesterGenres(Object.fromEntries(
      ((genresResult.data ?? []) as {test_id:string;preferred_genres:string[]|null}[])
        .map(row => [row.test_id, row.preferred_genres ?? []])
    ));

    setLoading(false);
  }

  function toggle() {
    const next = !expanded;
    setExpanded(next);

    if (
      next &&
      !communityResults &&
      !independentProgress &&
      acceptedFeedback.length === 0 &&
      !error
    ) {
      void loadResults();
    }
  }

  return (
    <div className="rounded-xl border border-white/10 bg-black/20">
      <button
        type="button"
        onClick={toggle}
        className="flex w-full items-start justify-between gap-4 p-4 text-left"
      >
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-semibold text-zinc-300">
              Closed
            </span>

            <span className="text-sm font-semibold text-zinc-100">
              {playtest.releaseLabel
                ? `Release / build ${playtest.releaseLabel}`
                : "Previous playtest"}
            </span>
          </div>

          <p className="mt-2 text-xs text-zinc-500">
            Started{" "}
            {historyFormatDate(
              playtest.publishedAt ?? playtest.createdAt
            )}
          </p>
        </div>

        <span className="pt-1 text-lg text-zinc-400">
          {expanded ? "−" : "+"}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-white/10 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-xs text-zinc-500">
                Hub places
              </p>
              <p className="mt-1 text-sm font-semibold text-zinc-200">
                {includesPlaytestedTesters(playtest.audience)
                  ? `${playtest.targetTesters} Tester Hub places`
                  : "Not used"}
              </p>
            </div>

            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-xs text-zinc-500">Test time</p>
              <p className="mt-1 text-sm font-semibold text-zinc-200">
                {playtest.estimatedMinutes
                  ? `~${playtest.estimatedMinutes} minutes`
                  : "Not specified"}
              </p>
            </div>

            <div className="rounded-lg border border-white/10 bg-black/20 p-3">
              <p className="text-xs text-zinc-500">Audience</p>
              <p className="mt-1 text-sm font-semibold text-zinc-200">
                {audienceLabel(playtest.audience)}
              </p>
            </div>
          </div>



          {loading && (
            <p className="mt-5 text-sm text-zinc-400">
              Loading historical results...
            </p>
          )}

          {error && (
            <div className="mt-5 rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-200">
              {error}
            </div>
          )}

          {!loading && !error && (
            <div className="mt-5 grid gap-4 xl:grid-cols-2">
              {includesPlaytestedTesters(playtest.audience) && (
                <div className="rounded-xl border border-[#77f29b]/20 bg-[#77f29b]/[0.035] p-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#77f29b]">
                    Playtested testers
                  </p>

                  {independentProgress ? (
                    <>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Test history
                          </p>
                          <p className="mt-1 text-lg font-semibold text-zinc-100">
                            {independentProgress.total_testers}
                          </p>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Submitted
                          </p>
                          <p className="mt-1 text-lg font-semibold text-amber-200">
                            {independentProgress.submitted_count}
                          </p>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Accepted
                          </p>
                          <p className="mt-1 text-lg font-semibold text-[#77f29b]">
                            {independentProgress.accepted_count}
                          </p>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Not accepted
                          </p>
                          <p className="mt-1 text-lg font-semibold text-zinc-100">
                            {independentProgress.rejected_count}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 border-t border-white/10 pt-4">
                        <p className="text-sm font-semibold text-zinc-100">
                          Accepted independent responses
                        </p>
                        <p className="mt-1 text-xs text-zinc-500">
                          {acceptedFeedback.length} accepted{" "}
                          {acceptedFeedback.length === 1
                            ? "response"
                            : "responses"}
                        </p>

                        <div className="mt-3 space-y-2">
                          {acceptedFeedback.length === 0 ? (
                            <p className="rounded-lg border border-dashed border-white/10 p-3 text-sm text-zinc-500">
                              No accepted independent responses for
                              this round.
                            </p>
                          ) : (
                            acceptedFeedback.map((response, index) => (
                              <details
                                key={response.test_id}
                                className="rounded-lg border border-white/10 bg-black/20"
                              >
                                <FeedbackSignal testId={response.test_id} />
                                <summary className="cursor-pointer list-none p-3">
                                  <p className="text-sm font-semibold text-zinc-200">
                      <AnonymousTesterLabel
                        testId={response.test_id}
                        genres={testerGenres?.[response.test_id]}
                      />
                                  </p>
                                  <p className="mt-1 text-xs font-normal text-zinc-500">
                                    {response.submitted_at
                                      ? historyFormatDate(response.submitted_at)
                                      : "Submission date unavailable"}
                                  </p>
                                </summary>

                                <div className="border-t border-white/10 p-3">
                                  <div className="grid grid-cols-3 gap-2 text-sm">
                                    <div>
                                      <p className="text-xs text-zinc-500">
                                        Gameplay
                                      </p>
                                      <p className="mt-1 text-zinc-200">
                                        {historyFormatScore(
                                          response.gameplay_score
                                        )}
                                      </p>
                                    </div>

                                    <div>
                                      <p className="text-xs text-zinc-500">
                                        Performance
                                      </p>
                                      <p className="mt-1 text-zinc-200">
                                        {historyFormatScore(
                                          response.performance_score
                                        )}
                                      </p>
                                    </div>

                                    <div>
                                      <p className="text-xs text-zinc-500">
                                        Time
                                      </p>
                                      <p className="mt-1 text-zinc-200">
                                        {response.hours_played === null
                                          ? "Not provided"
                                          : `${response.hours_played} ${
                                              response.hours_played === 1
                                                ? "hour"
                                                : "hours"
                                            }`}
                                      </p>
                                    </div>
                                  </div>

                                  <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                                    {response.feedback ||
                                      "No feedback provided."}
                                  </p>

                                  <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-zinc-400">
                                    Bugs:{" "}
                                    {response.bugs_found ||
                                      "No bugs reported."}
                                  </p>
                                  <DeveloperEvidenceLinks evidence={privateEvidence[response.test_id]} />
                                </div>
                              </details>
                            ))
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="mt-3 text-sm text-zinc-500">
                      No Tester Hub participation recorded.
                    </p>
                  )}
                </div>
              )}

              {includesOwnCommunity(playtest.audience) && (
                <div className="rounded-xl border border-violet-300/20 bg-violet-300/[0.035] p-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-200">
                    Community feedback
                  </p>

                  {communityResults ? (
                    <>
                      <div className="mt-3 grid grid-cols-3 gap-2">
                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Joined
                          </p>
                          <p className="mt-1 text-lg font-semibold text-zinc-100">
                            {communityResults.summary.community_total}
                          </p>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Completed
                          </p>
                          <p className="mt-1 text-lg font-semibold text-zinc-100">
                            {communityResults.summary.community_completed}
                          </p>
                        </div>

                        <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                          <p className="text-xs text-zinc-500">
                            Overall
                          </p>
                          <p className="mt-1 text-lg font-semibold text-[#77f29b]">
                            {historyFormatScore(
                              communityResults.summary.average_overall
                            )}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 border-t border-white/10 pt-4">
                        <p className="text-sm font-semibold text-zinc-100">
                          Community responses
                        </p>
                        <p className="mt-1 text-xs text-zinc-500">
                          {communityResults.responses.length} completed{" "}
                          {communityResults.responses.length === 1
                            ? "response"
                            : "responses"}
                        </p>

                        <div className="mt-3 space-y-2">
                          {communityResults.responses.length === 0 ? (
                            <p className="rounded-lg border border-dashed border-white/10 p-3 text-sm text-zinc-500">
                              No completed community responses for this
                              round.
                            </p>
                          ) : (
                            communityResults.responses.map(
                              (response, index) => (
                                <details
                                  key={response.feedback_id}
                                  className="rounded-lg border border-white/10 bg-black/20"
                                >
                                  <summary className="cursor-pointer list-none p-3 text-sm font-semibold text-zinc-200">
                                    Community tester {index + 1} ·{" "}
                                    {response.overall_score}/10
                                  </summary>

                                  <div className="border-t border-white/10 p-3 text-sm text-zinc-300">
                                    <p className="leading-6">
                                      <span className="text-zinc-500">
                                        Enjoyed:{" "}
                                      </span>
                                      {response.enjoyed}
                                    </p>
                                    <p className="mt-2 leading-6">
                                      <span className="text-zinc-500">
                                        Struggled:{" "}
                                      </span>
                                      {response.struggled}
                                    </p>
                                    <p className="mt-2 leading-6">
                                      <span className="text-zinc-500">
                                        Improvements:{" "}
                                      </span>
                                      {response.improvements}
                                    </p>
                                    <p className="mt-2 leading-6">
                                      <span className="text-zinc-500">
                                        Bugs:{" "}
                                      </span>
                                      {response.bugs?.trim() ||
                                        "No bugs or technical issues reported."}
                                    </p>
                                  </div>
                                </details>
                              )
                            )
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="mt-3 text-sm text-zinc-500">
                      No community results recorded.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function averageScore(values: Array<number | null>) {
  const rated = values.filter((value): value is number => value !== null);

  if (rated.length === 0) {
    return null;
  }

  return Math.round((rated.reduce((total, value) => total + value, 0) / rated.length) * 10) / 10;
}


const FEEDBACK_STRESS_TEST_PLAYTEST_ID =
  "a2fe9b0b-f556-4517-86c5-9687c33c8f40";

const feedbackStressTestReviews: AcceptedIndependentFeedback[] = [
  {
    test_id: "preview-negative-1",
    overall_score: 3,
    gameplay_score: 4,
    performance_score: 5,
    continue_playing: "definitely_not",
    recommend_game: "probably_not",
    enjoyed_most:
      "Some of the environments have a nice atmosphere and the basic idea has potential.",
    frustrations:
      "I spent too much time trying to work out what I was meant to do. The opening gives very little direction and I never felt properly introduced to the mechanics.",
    bugs_found:
      "The game froze when changing areas and there was noticeable stuttering during movement.",
    biggest_improvement:
      "Add a proper introduction or tutorial that explains the objective and basic mechanics before leaving the player on their own.",
    feedback: null,
    hours_played: 0.8,
    focus_responses: { preview_stress_test: true },
    submitted_at: "2026-10-20T18:00:00.000Z",
  },
  {
    test_id: "preview-negative-2",
    overall_score: 2,
    gameplay_score: 3,
    performance_score: 4,
    continue_playing: "definitely_not",
    recommend_game: "definitely_not",
    enjoyed_most:
      "The premise sounded interesting and a few individual scenes looked good.",
    frustrations:
      "The dialogue felt generic and disconnected from what was happening. Characters often sounded like they were delivering filler rather than reacting to the situation.",
    bugs_found:
      "I had two crashes in the first hour and one loading screen hung until I restarted.",
    biggest_improvement:
      "The writing needs a substantial pass. Give the characters clearer personalities and make conversations feel connected to what the player is doing.",
    feedback:
      "At the moment the different parts do not feel connected into a finished game with a consistent identity.",
    hours_played: 1.1,
    focus_responses: { preview_stress_test: true },
    submitted_at: "2026-10-21T18:00:00.000Z",
  },
  {
    test_id: "preview-negative-3",
    overall_score: 3,
    gameplay_score: 3,
    performance_score: 6,
    continue_playing: "probably_not",
    recommend_game: "probably_not",
    enjoyed_most:
      "Some of the artwork looks good individually and performance was reasonable once I was actually playing.",
    frustrations:
      "The gameplay became repetitive quickly. I kept doing similar actions without enough progression or new mechanics being introduced.",
    bugs_found:
      "There were several short freezes and some animation glitches, although I did not have a full crash.",
    biggest_improvement:
      "Add more gameplay depth and a stronger sense of progression so there is a reason to keep playing beyond seeing the next environment.",
    feedback: null,
    hours_played: 1.4,
    focus_responses: { preview_stress_test: true },
    submitted_at: "2026-10-22T18:00:00.000Z",
  },
  {
    test_id: "preview-negative-4",
    overall_score: 4,
    gameplay_score: 5,
    performance_score: 5,
    continue_playing: "maybe",
    recommend_game: "probably_not",
    enjoyed_most:
      "I liked the colour palette and there were a few moments where exploring was enjoyable.",
    frustrations:
      "The presentation feels inconsistent. Some areas look polished while others have a noticeably different visual style, so the world does not feel cohesive.",
    bugs_found:
      "Performance dipped badly in one larger area and objects sometimes popped into view close to the player.",
    biggest_improvement:
      "Make the visual direction more consistent so the assets feel like they belong to the same game.",
    feedback: null,
    hours_played: 0.9,
    focus_responses: { preview_stress_test: true },
    submitted_at: "2026-10-23T18:00:00.000Z",
  },
  {
    test_id: "preview-negative-5",
    overall_score: 2,
    gameplay_score: 2,
    performance_score: 3,
    continue_playing: "definitely_not",
    recommend_game: "definitely_not",
    enjoyed_most:
      "There are some decent ideas underneath the current build.",
    frustrations:
      "Technical problems kept interrupting the session. After several restarts I stopped trusting that I could make progress without losing it.",
    bugs_found:
      "Three crashes, one failed startup and a section where the game stopped responding completely.",
    biggest_improvement:
      "Stability should be the priority. Fix the crashes and startup reliability before adding more content.",
    feedback:
      "I would not recommend the current build because the technical problems interfere with actually playing it.",
    hours_played: 0.7,
    focus_responses: { preview_stress_test: true },
    submitted_at: "2026-10-24T18:00:00.000Z",
  },
  {
    test_id: "preview-negative-6",
    overall_score: 4,
    gameplay_score: 4,
    performance_score: 6,
    continue_playing: "probably_not",
    recommend_game: "maybe",
    enjoyed_most:
      "The environments can look striking and I can see the type of experience the developer is aiming for.",
    frustrations:
      "The story did not give me enough reason to care about what was happening. Objectives were vague and several conversations felt unnatural.",
    bugs_found:
      "There was stuttering and a couple of interactions did not respond on the first attempt.",
    biggest_improvement:
      "Give the game a clearer opening, stronger objectives and more deliberate writing so the player understands why they should care.",
    feedback:
      "There are promising pieces here, but they do not yet feel connected into a convincing complete experience.",
    hours_played: 1.2,
    focus_responses: { preview_stress_test: true },
    submitted_at: "2026-10-25T18:00:00.000Z",
  },
];

type FeedbackTab="said"|"follow-up"|"individual";
function preferredFeedbackTabFor(_playtestId:string,_defaultTab:FeedbackTab):FeedbackTab{return "individual";}
const feedbackTabs=[["said","What testers said"],["follow-up","Feedback to follow up"],["individual","Individual responses"]] as const;

function ResultsDashboard({
  readOnly=false, sharedMember=false,
  printTarget,
  gameTitle, developerName,
  playtest,
  communityResults,
  independentProgress,
  acceptedFeedback,
  testerGenres,
  privateEvidence,
  usefulnessByTest,
  invitationStatus,onInvitationStatusChange,
  usefulnessPrefetched,
  onUsefulnessChange,
  feedbackTab,onFeedbackTabChange,actionFilter,onActionFilterChange,individualResponsesRequest,individualResponsesId,
}: {
  gameTitle: string;
  developerName: string;
  playtest: ExistingPlaytest;
  communityResults: CommunityPlaytestResults | null;
  independentProgress: PlaytestedTestProgress | null;
  acceptedFeedback: AcceptedIndependentFeedback[];
  usefulnessByTest: Record<string, FeedbackUsefulnessValue>;
  invitationStatus: Record<string,TesterInvitationStatus[]>;
  onInvitationStatusChange: (testId:string,row:TesterInvitationStatus)=>void;
  usefulnessPrefetched: boolean;
  onUsefulnessChange: (testId: string, value: FeedbackUsefulnessValue) => void;
  readOnly?:boolean;
  sharedMember?:boolean;
  printTarget: HTMLDivElement | null;
  testerGenres?: Record<string, string[]>;
  privateEvidence?: Record<string, PrivateEvidenceLink>;
  feedbackTab?:FeedbackTab;onFeedbackTabChange?:(tab:FeedbackTab)=>void;actionFilter?:string;onActionFilterChange?:(filter:string)=>void;
  individualResponsesRequest?:number;individualResponsesId:string;
}) {
  const [snapshotExpanded,setSnapshotExpanded]=useState(true);
  const [localTab,setLocalTab]=useState<FeedbackTab>('individual');
  const [localActionFilter,setLocalActionFilter]=useState('All reports');
  // Saved ratings are prefetched once per campaign and updated only on confirmed saves.
  const activeTab=feedbackTab??localTab;
  const changeTab=onFeedbackTabChange??setLocalTab;
  const feedbackTabRefs=useRef<Array<HTMLButtonElement|null>>([]);
  const feedbackTabsRef=useRef<HTMLDivElement>(null);
  const feedbackPanelRef=useRef<HTMLElement>(null);
  const printRanksRef = useRef<HTMLDivElement>(null);
  const {studioId}=useDeveloperPlan();
  const issueResponsesRef=useRef<HTMLDivElement>(null);
  const feedbackId=useId();
  const issueResponsesId=useId();
  const [navigation,setNavigation]=useState<{target:'issues'|'individual'}|null>(null);
  const handledNavigation=useRef<typeof navigation>(null);
  const handledIndividualRequest=useRef<number>(0);
  function revealFeedback(target:'issues'|'individual'){changeTab(target==='issues'?'said':'individual');setNavigation({target});}
  useEffect(()=>{if(!navigation||navigation===handledNavigation.current)return;const target=navigation.target==='issues'?issueResponsesRef.current:feedbackPanelRef.current;if(!target)return;handledNavigation.current=navigation;target.focus({preventScroll:true});target.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});},[navigation,activeTab,playtest.id]);
  useEffect(()=>{
    if(!individualResponsesRequest||individualResponsesRequest===handledIndividualRequest.current)return;
    if(activeTab!=='individual'){changeTab('individual');return;}
    const target=feedbackTabsRef.current;
    if(!target)return;
    handledIndividualRequest.current=individualResponsesRequest;
    target.scrollIntoView({block:'start',inline:'nearest',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  },[individualResponsesRequest,activeTab,changeTab,playtest.id]);

  const isFeedbackStressTest =
    process.env.NODE_ENV === "development" && playtest.id === FEEDBACK_STRESS_TEST_PLAYTEST_ID;

  const displayedAcceptedFeedback = isFeedbackStressTest
    ? [...acceptedFeedback, ...feedbackStressTestReviews]
    : acceptedFeedback;

  const communityResponses = communityResults?.responses ?? [];
  const independentCount = displayedAcceptedFeedback.length;
  const communityCount = communityResponses.length;
  const totalResponses = independentCount + communityCount;
  // Real accepted evidence only: preview fixtures never complete a target.
  const acceptedForTarget = independentProgress?.accepted_count ?? acceptedFeedback.length;



  const averageGameplay = averageScore([
    ...displayedAcceptedFeedback.map((response) => response.gameplay_score),
    ...communityResponses.map((response) => response.gameplay_score),
  ]);

  const averagePerformance = averageScore([
    ...displayedAcceptedFeedback.map((response) => response.performance_score),
    ...communityResponses.map((response) => response.performance_score),
  ]);

  const averageOverall = averageScore([
    ...displayedAcceptedFeedback.map((response) => response.overall_score),
    ...communityResponses.map((response) => response.overall_score),
  ]);

  const playtime = summarizePlaytime(displayedAcceptedFeedback.map(response => response.hours_played));

  const independentBugs = displayedAcceptedFeedback.filter(
    (response) => response.bugs_found?.trim()
  );
  const communityBugs = communityResponses.filter(
    (response) => response.bugs?.trim()
  );
  const bugReportCount = independentBugs.length + communityBugs.length;

  const continuation = intentCounts(displayedAcceptedFeedback.map(response => response.continue_playing?.trim().toLowerCase()));
  const recommendation = intentCounts(displayedAcceptedFeedback.map(response => response.recommend_game?.trim().toLowerCase()));
  const continuationText = intentText(continuation);
  const recommendationText = intentText(recommendation);

  function positiveIntentPercent(counts: typeof continuation) {
    return counts.answered ? Math.round(((counts.definitely + counts.probably) / counts.answered) * 100) : null;
  }

  const continuePercent = positiveIntentPercent(continuation);
  const recommendPercent = positiveIntentPercent(recommendation);
  const sampleNote = totalResponses < 10
    ? "Early feedback: results are directional while the sample is small."
    : "Feedback sample for this build.";
  const ratedOverallCount = displayedAcceptedFeedback.filter(
    (response) => response.overall_score !== null
  ).length;

  const hasReliableReceptionSample = ratedOverallCount >= 5;
  const poorReception =
    hasReliableReceptionSample &&
    averageOverall !== null &&
    averageOverall < 5 &&
    (continuePercent ?? 100) < 40 &&
    (recommendPercent ?? 100) < 40;

  function score(value: number | null) {
    return value === null ? "—" : `${value}/10`;
  }

  function intent(value: string | null) {
    if (!value) {
      return "Not answered";
    }

    return value
      .replaceAll("_", " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  type TesterFeedbackDisplayItem = { id: string; source: string; sourceClass: string; text: string; testId?: string; testerNumber?: number };

  const enjoyedResponses: TesterFeedbackDisplayItem[] = [
    ...displayedAcceptedFeedback
      .filter((response) => response.enjoyed_most?.trim())
      .map((response, index) => ({
        id: `independent-enjoyed-${response.test_id}`,
        source: `Playtested ${index + 1}`,
        sourceClass: "text-[#77f29b]",
        testId: response.test_id,
        testerNumber: index + 1,
        text: response.enjoyed_most as string,
      })),
    ...communityResponses
      .filter((response) => response.enjoyed?.trim())
      .map((response, index) => ({
        id: `community-enjoyed-${response.feedback_id}`,
        source: `Community ${index + 1}`,
        sourceClass: "text-violet-200",
        text: response.enjoyed,
      })),
  ];

  const frustrationResponses: TesterFeedbackDisplayItem[] = [
    ...displayedAcceptedFeedback
      .filter((response) => response.frustrations?.trim())
      .map((response, index) => ({
        id: `independent-frustration-${response.test_id}`,
        source: `Playtested ${index + 1}`,
        sourceClass: "text-[#77f29b]",
        testId: response.test_id,
        testerNumber: index + 1,
        text: response.frustrations as string,
      })),
    ...communityResponses
      .filter((response) => response.struggled?.trim())
      .map((response, index) => ({
        id: `community-frustration-${response.feedback_id}`,
        source: `Community ${index + 1}`,
        sourceClass: "text-violet-200",
        text: response.struggled,
      })),
  ];

  const improvementResponses: TesterFeedbackDisplayItem[] = [
    ...displayedAcceptedFeedback
      .filter((response) => response.biggest_improvement?.trim())
      .map((response, index) => ({
        id: `independent-improvement-${response.test_id}`,
        source: `Playtested ${index + 1}`,
        sourceClass: "text-[#77f29b]",
        testId: response.test_id,
        testerNumber: index + 1,
        text: response.biggest_improvement as string,
      })),
    ...communityResponses
      .filter((response) => response.improvements?.trim())
      .map((response, index) => ({
        id: `community-improvement-${response.feedback_id}`,
        source: `Community ${index + 1}`,
        sourceClass: "text-violet-200",
        text: response.improvements,
      })),
  ];

  return (
    <div className="space-y-5">
      {printTarget && createPortal(
        <PrintFeedback playtestId={playtest.id} studioId={studioId} gameTitle={gameTitle} developerName={developerName} releaseLabel={playtest.releaseLabel || "Unlabelled build"} responses={acceptedFeedback} rankRef={activeTab === 'individual' ? feedbackPanelRef : printRanksRef}
          snapshot={{
            averageOverall, averageGameplay, averagePerformance,
            continuation: continuation.answered ? continuationText : null,
            recommendation: recommendation.answered ? recommendationText : null,
            averageHours: playtime.averageHours, totalHours: playtime.totalHours,
            issueResponses: totalResponses ? bugReportCount : null, sampleNote,
          }}
        />,
        printTarget
      )}
      {printTarget && activeTab !== 'individual' && acceptedFeedback.length > 0 && (
        <div ref={printRanksRef} hidden>
          {acceptedFeedback.map(response => (
            <span key={response.test_id} data-print-tester-rank><AnonymousTesterLabel testId={response.test_id} /></span>
          ))}
        </div>
      )}
      {playtest.focusAreas.length>0&&<div aria-label="Testing focus" className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-zinc-300">Testing focus</span>{playtest.focusAreas.map(focus=><span key={focus} className="rounded bg-white/5 px-2 py-1 text-zinc-300">{focus}</span>)}</div>}
      <section aria-label="Results snapshot" className="overflow-hidden rounded-xl border border-[#77f29b]/20 bg-[#0c100e]">
        <div className="border-b border-white/10 p-4">
          <DisclosureHeading title="Results snapshot" expanded={snapshotExpanded} controls={feedbackId+'-snapshot'} onToggle={()=>setSnapshotExpanded(value=>!value)}/>
          <p className="mt-1 break-words text-sm text-zinc-400">{playtest.releaseLabel?`Build: ${playtest.releaseLabel}`:"Current playtest round"}</p><p className="mt-1 text-sm text-zinc-400">{independentCount} accepted independent | {communityCount} community{isFeedbackStressTest?" | Includes labelled preview responses":""}</p>
        </div>
        <div id={feedbackId+'-snapshot'} hidden={!snapshotExpanded} className="p-3 sm:p-4">

          {poorReception && (
            <div className="mb-4 rounded-xl border border-red-400/25 bg-red-400/[0.06] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-red-300/25 bg-red-300/[0.08] px-2.5 py-1 text-xs font-semibold uppercase tracking-[0.12em] text-red-200">
                  Poor reception
                </span>
                <span className="text-xs text-zinc-500">
                  Based on {ratedOverallCount} rated accepted responses
                </span>
              </div>
              <p className="mt-2 text-sm text-zinc-300">
                Tester sentiment is currently negative across multiple independent responses.
                Review the feedback below for the specific issues testers reported.
              </p>
            </div>
          )}

          <p className="mt-2 text-sm text-zinc-500">{sampleNote}</p>

          <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr))]">
            <div className="rounded-xl border border-[#77f29b]/20 bg-[#77f29b]/[0.04] p-4">
              <p className="text-xs text-zinc-500">Overall experience</p>
              <p className="mt-2 text-2xl font-semibold text-[#77f29b]">
                {score(averageOverall)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                {displayedAcceptedFeedback.filter((response) => response.overall_score !== null).length} rated response{displayedAcceptedFeedback.filter((response) => response.overall_score !== null).length === 1 ? "" : "s"}
              </p>
            </div>

            <div className="rounded-xl border border-cyan-300/20 bg-cyan-300/[0.035] p-4">
              <p className="text-xs text-zinc-500">Would continue playing</p>
              <p className="mt-2 text-xl font-semibold text-cyan-200">
                {continuationText}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                {continuation.answered === 0
                  ? "No answers yet"
                  : `${continuation.definitely} definitely · ${continuation.probably} probably`}
              </p>
              <p className="mt-1 text-[11px] text-zinc-600">Independent testers who answered</p>
            </div>

            <div className="rounded-xl border border-violet-300/20 bg-violet-300/[0.035] p-4">
              <p className="text-xs text-zinc-500">Would recommend</p>
              <p className="mt-2 text-xl font-semibold text-violet-200">
                {recommendationText}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                {recommendation.answered === 0
                  ? "No answers yet"
                  : `${recommendation.definitely} definitely · ${recommendation.probably} probably`}
              </p>
              <p className="mt-1 text-[11px] text-zinc-600">Independent testers who answered</p>
            </div>

            <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.035] p-4">
              <p className="text-xs text-zinc-500">Average play time</p>
              <p className="mt-2 text-xl font-semibold text-amber-200 [overflow-wrap:normal]">
                {formatPlaytime(playtime.averageHours)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-600">
                Playtested tester reports
              </p>
            </div>
            <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.035] p-4">
              <p className="text-xs text-zinc-500">Total reported playtime</p>
              <p className="mt-2 text-xl font-semibold text-amber-200 [overflow-wrap:normal]">{formatPlaytime(playtime.totalHours)}</p>
              <p className="mt-1 text-[11px] text-zinc-500">Sum of {playtime.count} accepted independent report{playtime.count === 1 ? "" : "s"} for this build</p>
            </div>
          </div>


          <div className="mt-3 flex flex-wrap items-stretch gap-2">
            <div className="min-w-[112px] rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2.5">
              <p className="text-xs text-zinc-500">Gameplay</p>
              <p className="mt-1 text-lg font-semibold text-zinc-100">
                {score(averageGameplay)}
              </p>
            </div>
            <div className="min-w-[112px] rounded-xl border border-white/10 bg-white/[0.025] px-3 py-2.5">
              <p className="text-xs text-zinc-500">Performance</p>
              <p className="mt-1 text-lg font-semibold text-zinc-100">
                {score(averagePerformance)}
              </p>
            </div>
            <div className="grid min-w-[190px] max-w-[280px] grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-xl border border-red-300/15 bg-red-300/[0.025] px-3 py-2.5">
              <p className="col-span-2 text-xs text-zinc-500">Bugs &amp; Technical Issues</p>
              <p className="text-lg font-semibold text-red-200">{bugReportCount}</p>
              <p className="min-w-0 text-[11px] leading-4 text-zinc-500">
                {totalResponses === 0
                  ? "No feedback yet"
                  : `${bugReportCount} of ${totalResponses} reports include issue notes`}
              </p>
              {bugReportCount > 0 && (
                <button
                  type="button"
                  aria-controls={issueResponsesId}
                  onClick={() => revealFeedback("issues")}
                  className="col-span-2 inline-flex min-h-8 w-fit items-center rounded-lg border border-red-300/20 bg-red-300/[0.04] px-2.5 py-1.5 text-xs font-semibold text-red-200 transition-colors hover:border-red-300/40 hover:bg-red-300/[0.08] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-red-200"
                >
                  View bug reports
                </button>
              )}
            </div>
          </div>



        </div>
      </section>
      {includesPlaytestedTesters(playtest.audience)&&<section aria-label="Tester Hub feedback progress" className="space-y-2 border-y border-white/10 py-3 text-sm">
        <CampaignPlaces id={playtest.id} compact showRefreshButton={false}/>
        <div className="flex flex-wrap items-center gap-3"><p>{acceptedForTarget} quality-accepted reports{independentProgress&&independentProgress.total_testers!==acceptedForTarget?` | ${independentProgress.total_testers} participating testers`:""}</p></div>
        <details className="text-sm text-zinc-400"><summary className="w-fit cursor-pointer py-2 font-semibold">How places and review work</summary><PlacesRules inline/><p className="mt-2">Quality review measures feedback usefulness. Pending feedback and valid reservations occupy places. Provisional rejection and an active dispute keep the original place. Only final rejection releases it, followed by a 24-hour same-game cooldown. Accepted feedback counts toward the target. Community responses are separate.</p>{independentProgress&&<p className="mt-2">Tester Hub statuses: {independentProgress.submitted_count} awaiting review/dispute | {independentProgress.accepted_count} accepted | {independentProgress.rejected_count} not accepted.</p>}<p className="mt-2">Campaigns complete when their accepted-feedback target is reached. Rejection does not reopen a paused or closed round. {playtest.status==='closed'?'This round is closed.':'You can also pause or close recruitment deliberately.'}</p></details>
      </section>}

      <div ref={feedbackTabsRef} role="tablist" aria-label="Build feedback" className="grid grid-cols-3 gap-1 border-b border-white/10 scroll-mt-4">{feedbackTabs.map(([tab,label],index)=><button key={tab} ref={node=>{feedbackTabRefs.current[index]=node;}} type="button" role="tab" id={feedbackId+'-tab-'+tab} aria-selected={activeTab===tab} aria-controls={tab==='individual'?individualResponsesId:feedbackId+'-panel-'+tab} tabIndex={activeTab===tab?0:-1} onClick={()=>changeTab(tab)} onKeyDown={event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?2:(index+(event.key==='ArrowRight'?1:2))%3;changeTab(feedbackTabs[next][0]);feedbackTabRefs.current[next]?.focus();}} className={`min-w-0 whitespace-normal border-b-2 px-2 py-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-emerald-300 sm:text-sm ${activeTab===tab?'border-emerald-300 text-emerald-200':'border-transparent text-zinc-400 hover:text-white'}`}>{label}</button>)}</div>
      <section key={playtest.id+activeTab} ref={feedbackPanelRef} role="tabpanel" id={activeTab==='individual'?individualResponsesId:feedbackId+'-panel-'+activeTab} aria-labelledby={feedbackId+'-tab-'+activeTab} tabIndex={0} className="min-w-0 w-full scroll-mt-6 py-4 outline-none focus:outline-none sm:py-5">
       {activeTab==='said'&&<><p className="text-xs leading-5 text-zinc-400">Verbatim feedback for this build, grouped without rewriting tester responses.</p><div className="mt-4 grid gap-4">
          <div className="rounded-xl border border-[#77f29b]/20 bg-[#77f29b]/[0.035] p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.13em] text-[#77f29b]">
              Enjoyed most
            </p>
            <div className="mt-3 space-y-3">
              {enjoyedResponses.length === 0 ? (
                <p className="text-sm text-zinc-500">No responses yet.</p>
              ) : (
                enjoyedResponses.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-white/10 bg-black/20 p-3"
                  >
                    <p className={`text-[11px] font-semibold ${item.sourceClass}`}>
                      {item.testId ? (
                        <AnonymousTesterLabel testId={item.testId} compact />
                      ) : item.source}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {item.text}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.035] p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.13em] text-amber-200">
              Frustrations
            </p>
            <div className="mt-3 space-y-3">
              {frustrationResponses.length === 0 ? (
                <p className="text-sm text-zinc-500">No responses yet.</p>
              ) : (
                frustrationResponses.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-white/10 bg-black/20 p-3"
                  >
                    <p className={`text-[11px] font-semibold ${item.sourceClass}`}>
                      {item.testId ? (
                        <AnonymousTesterLabel testId={item.testId} compact />
                      ) : item.source}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {item.text}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-xl border border-sky-300/20 bg-sky-300/[0.035] p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.13em] text-sky-200">
              Suggested improvements
            </p>
            <div className="mt-3 space-y-3">
              {improvementResponses.length === 0 ? (
                <p className="text-sm text-zinc-500">No responses yet.</p>
              ) : (
                improvementResponses.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-white/10 bg-black/20 p-3"
                  >
                    <p className={`text-[11px] font-semibold ${item.sourceClass}`}>
                      {item.testId ? (
                        <AnonymousTesterLabel testId={item.testId} compact />
                      ) : item.source}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {item.text}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div ref={issueResponsesRef} id={issueResponsesId} tabIndex={-1} className="scroll-mt-6 rounded-xl border border-red-300/20 bg-red-300/[0.035] p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.13em] text-red-200">
              Technical feedback
            </p>
            <p className="mt-2 text-xs leading-5 text-zinc-500">Verbatim issue notes. Different testers may describe the same issue; these are not counts of unique bugs.</p>
            <div className="mt-3 space-y-3">
              {bugReportCount === 0 ? (
                <p className="text-sm text-zinc-500">
                  No bugs or technical issues reported.
                </p>
              ) : (
                <>
                  {independentBugs.map((response, index) => (
                    <div
                      key={`independent-bug-${response.test_id}`}
                      className="rounded-lg border border-white/10 bg-black/20 p-3"
                    >
                      <p className="text-[11px] font-semibold text-[#77f29b]">
                        <AnonymousTesterLabel testId={response.test_id} compact />
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                        {response.bugs_found}
                      </p>
                    </div>
                  ))}
                  {communityBugs.map((response, index) => (
                    <div
                      key={`community-bug-${response.feedback_id}`}
                      className="rounded-lg border border-white/10 bg-black/20 p-3"
                    >
                      <p className="text-[11px] font-semibold text-violet-200">
                        Community {index + 1}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                        {response.bugs}
                      </p>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div></>}
       {activeTab==='follow-up'&&<FeedbackActions readOnly={readOnly} campaignId={playtest.id} filter={actionFilter??localActionFilter} onFilterChange={onActionFilterChange??setLocalActionFilter} compactHeading reports={[
        ...displayedAcceptedFeedback.map((response,index)=>({id:`independent:${response.test_id}`,source:`Playtested tester${isFeedbackStressTest ? " · includes preview data" : ""}`,testId:response.test_id,testerNumber:index+1,date:response.submitted_at,enjoyed:response.enjoyed_most || response.feedback,frustration:response.frustrations,improvement:response.biggest_improvement,bugs:response.bugs_found})),
        ...communityResponses.map((response,index)=>({id:`community:${response.feedback_id}`,source:`Community tester ${index+1}`,date:response.submitted_at,enjoyed:response.enjoyed,frustration:response.struggled,improvement:response.improvements,bugs:response.bugs})),
      ]}/>}
       {activeTab==='individual'&&<><p className="text-xs leading-5 text-zinc-400">Open a report to read the complete response as submitted.</p><div className="mt-4 space-y-3">
          {[...displayedAcceptedFeedback].sort((a,b)=>{
            const dateDifference=Date.parse(b.submitted_at||"")-Date.parse(a.submitted_at||"");
            return (Number.isFinite(dateDifference)?dateDifference:0)||a.test_id.localeCompare(b.test_id);
          }).map((response, index) => (
            <details
              key={response.test_id}
              open={index===0}
              className="rounded-xl border border-[#77f29b]/15 bg-[#77f29b]/[0.025]"
            >
              <summary className="cursor-pointer list-none p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="text-sm font-semibold text-zinc-100">
                      <span data-print-tester-rank><AnonymousTesterLabel testId={response.test_id} /></span>
                    </p>
                    {Boolean(testerGenres?.[response.test_id]?.length) && (
                      <div className="mt-2 flex flex-wrap gap-1.5 text-sm">
                        {testerGenres![response.test_id].map(genre => (
                          <span key={genre} className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] font-semibold text-zinc-400">{genre}</span>
                        ))}
                      </div>
                    )}
                    <p className={`${testerGenres?.[response.test_id]?.length ? "mt-2.5" : "mt-1"} text-xs text-zinc-500`}>
                      {response.submitted_at
                        ? historyFormatDate(response.submitted_at)
                        : "Submission date unavailable"}
                    </p>
                  </div>
                  <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">
                    <span className="max-w-full rounded-full border border-[#77f29b]/20 bg-[#77f29b]/[0.06] px-2.5 py-1 text-xs font-semibold text-[#b9f9ca]">
                      Independent · Accepted
                    </span>
                    <UsefulFeedbackBadge value={usefulnessByTest[response.test_id]} />
                  </div>
                </div>
              </summary>

              <div className="border-t border-white/10 p-4">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                  <div>
                    <p className="text-xs text-zinc-500">Overall</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.overall_score)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Gameplay</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.gameplay_score)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Performance</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.performance_score)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Continue playing</p>
                    <p className="mt-1 text-sm font-semibold text-cyan-200">
                      {intent(response.continue_playing)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Recommend</p>
                    <p className="mt-1 text-sm font-semibold text-violet-200">
                      {intent(response.recommend_game)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Time played</p>
                    <p className="mt-1 text-sm font-semibold text-amber-200">
                      {response.hours_played === null
                        ? "Not provided"
                        : `${response.hours_played} ${
                            response.hours_played === 1 ? "hour" : "hours"
                          }`}
                    </p>
                  </div>
                </div>

                <div className="mt-5 grid gap-3 ">
                  <div className="rounded-lg border border-[#77f29b]/15 bg-[#77f29b]/[0.025] p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#77f29b]">
                      Enjoyed most
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {response.enjoyed_most || "Not answered."}
                    </p>
                  </div>

                  <div className="rounded-lg border border-amber-300/15 bg-amber-300/[0.025] p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-amber-200">
                      Frustrations
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {response.frustrations || "Not answered."}
                    </p>
                  </div>

                  <div className="rounded-lg border border-red-300/15 bg-red-300/[0.025] p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-red-200">
                      Bugs & technical issues
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {response.bugs_found || "No bugs reported."}
                    </p>
                  </div>

                  <div className="rounded-lg border border-sky-300/15 bg-sky-300/[0.025] p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-sky-200">
                      Biggest improvement
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {response.biggest_improvement || "Not answered."}
                    </p>
                  </div>
                </div>

                {response.feedback?.trim() && (
                  <div className="mt-3 rounded-lg border border-white/10 bg-white/[0.02] p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                      Anything else
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
                      {response.feedback}
                    </p>
                  </div>
                )}
                <DeveloperEvidenceLinks evidence={privateEvidence?.[response.test_id]} />
                {!sharedMember && !response.test_id.startsWith("preview-") && (
                  <FeedbackUsefulness
                    testId={response.test_id}
                    onRatingChange={onUsefulnessChange}
                    prefetched={usefulnessPrefetched}
                    initialRating={usefulnessByTest[response.test_id] ?? null}
                  />
                )}
                {!sharedMember&&!response.test_id.startsWith("preview-")&&<TesterInvitationAction testId={response.test_id} initialStatuses={invitationStatus[response.test_id]} onStatusChange={onInvitationStatusChange}/>}
              </div>
            </details>
          ))}

          {communityResponses.map((response, index) => (
            <details
              key={response.feedback_id}
              className="rounded-xl border border-violet-300/15 bg-violet-300/[0.025]"
            >
              <summary className="cursor-pointer list-none p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-zinc-100">
                      Community tester {index + 1}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {historyFormatDate(response.submitted_at)}
                    </p>
                  </div>
                  <span className="rounded-full border border-violet-300/20 bg-violet-300/[0.06] px-2.5 py-1 text-xs font-semibold text-violet-200">
                    Community · {response.overall_score}/10
                  </span>
                </div>
              </summary>

              <div className="border-t border-white/10 p-4">
                <div className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-3">
                  <div>
                    <p className="text-xs text-zinc-500">Overall</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.overall_score)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Gameplay</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.gameplay_score)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Controls</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.controls_score)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-zinc-500">Performance</p>
                    <p className="mt-1 text-sm font-semibold text-zinc-200">
                      {score(response.performance_score)}
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid gap-3 text-sm leading-6 text-zinc-300">
                  <p>
                    <span className="text-zinc-500">Enjoyed: </span>
                    {response.enjoyed}
                  </p>
                  <p>
                    <span className="text-zinc-500">Struggled: </span>
                    {response.struggled}
                  </p>
                  <p>
                    <span className="text-zinc-500">Improvements: </span>
                    {response.improvements}
                  </p>
                  <p>
                    <span className="text-zinc-500">Bugs: </span>
                    {response.bugs?.trim() ||
                      "No bugs or technical issues reported."}
                  </p>
                  <p>
                    <span className="text-zinc-500">Would recommend: </span>
                    {response.recommendation === "yes"
                      ? "Yes"
                      : response.recommendation === "maybe"
                        ? "Maybe"
                        : "No"}
                  </p>
                  {response.additional_comments?.trim() && (
                    <p>
                      <span className="text-zinc-500">
                        Additional comments:{" "}
                      </span>
                      {response.additional_comments}
                    </p>
                  )}
                </div>
              </div>
            </details>
          ))}

          {totalResponses === 0 && (
            <div className="rounded-lg border border-dashed border-white/10 p-4 text-sm text-zinc-500">
              No accepted or completed responses yet.
            </div>
          )}
        </div></>}
      </section>
    </div>
  );
}


function BuildResultsPanel({
  readOnly=false, sharedMember=false,
  gameTitle, developerName,
  currentPlaytest,
  playtests,
}: {
  gameTitle: string;
  developerName: string;
  readOnly?:boolean;
  sharedMember?:boolean;
  currentPlaytest: ExistingPlaytest;
  playtests: ExistingPlaytest[];
}) {
  const historicalBuilds = playtests
    .filter((playtest) => playtest.id !== currentPlaytest.id)
    .filter((playtest, index, items) => items.findIndex((item) => item.id === playtest.id) === index)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const allBuilds = [currentPlaytest, ...historicalBuilds];

  const [selectedId, setSelectedId] = useState(currentPlaytest.id);
  const [showAllBuilds, setShowAllBuilds] = useState(false);
  const selectedPlaytest = allBuilds.find((playtest) => playtest.id === selectedId) ?? currentPlaytest;
  const recentBuilds = allBuilds.slice(0, 3);
  const visibleBuilds = showAllBuilds || recentBuilds.some((playtest) => playtest.id === selectedPlaytest.id)
    ? (showAllBuilds ? allBuilds : recentBuilds)
    : [...recentBuilds.slice(0, 2), selectedPlaytest];
  const hiddenBuildCount = allBuilds.length - visibleBuilds.length;
  const defaultFeedbackTab:FeedbackTab="individual";
  const [feedbackTab,setFeedbackTab]=useState<FeedbackTab>("individual");
  const [feedbackTabManuallySelected,setFeedbackTabManuallySelected]=useState(false);
  const [individualResponsesRequest,setIndividualResponsesRequest]=useState(0);
  const handleFeedbackTabChange=(next:FeedbackTab)=>{setFeedbackTab(next);setFeedbackTabManuallySelected(true);};
  const individualResponsesId=useId()+'-panel-individual';

  const [actionFilters,setActionFilters]=useState<Record<string,string>>({});
  useEffect(()=>{if(!feedbackTabManuallySelected)setFeedbackTab(preferredFeedbackTabFor(selectedPlaytest.id,defaultFeedbackTab));},[selectedPlaytest.id,defaultFeedbackTab,feedbackTabManuallySelected]);
  
  const [communityResults, setCommunityResults] = useState<CommunityPlaytestResults | null>(null);
  const [independentProgress, setIndependentProgress] = useState<PlaytestedTestProgress | null>(null);
  const [acceptedFeedback, setAcceptedFeedback] = useState<AcceptedIndependentFeedback[]>([]);
  const [usefulnessByTest, setUsefulnessByTest] = useState<Record<string, FeedbackUsefulnessValue>>({});
  const [invitationStatus,setInvitationStatus]=useState<Record<string,TesterInvitationStatus[]>>({});
  const onInvitationStatusChange=useCallback((testId:string,row:TesterInvitationStatus)=>setInvitationStatus(previous=>({...previous,[testId]:[row,...(previous[testId]??[]).filter(existing=>existing.id!==row.id)]})),[setInvitationStatus]);
  const [usefulnessPrefetched, setUsefulnessPrefetched] = useState(false);
  const onUsefulnessChange = useCallback((testId: string, value: FeedbackUsefulnessValue) => {
    setUsefulnessByTest(previous => previous[testId] === value ? previous : {...previous, [testId]: value});
  }, [setUsefulnessByTest]);
  const [testerGenres, setTesterGenres] = useState<Record<string, string[]>>({});
  const [privateEvidence, setPrivateEvidence] = useState<Record<string, PrivateEvidenceLink>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [loadedBuildId,setLoadedBuildId] = useState<string|null>(null);
  const resultRequest = useRef(0);
  const [printTarget, setPrintTarget] = useState<HTMLDivElement | null>(null);
  const plan=useDeveloperPlan();
  const canPrint=!plan.loading&&plan.data?.plan==="pro";
  useEffect(()=>{if(typeof window==="undefined")return;let active=true;const sync=()=>{const params=new URLSearchParams(window.location.search);const campaign=params.get("campaign");if(campaign&&[currentPlaytest.id,...playtests.map(p=>p.id)].includes(campaign))queueMicrotask(()=>{if(active){setSelectedId(campaign);setFeedbackTab("individual");setFeedbackTabManuallySelected(false);if(params.get("responses")==="individual")setIndividualResponsesRequest(value=>value+1);}});};sync();window.addEventListener("popstate",sync);return()=>{active=false;window.removeEventListener("popstate",sync);};},[currentPlaytest.id,playtests]);

  const isCurrent = selectedPlaytest.id === currentPlaytest.id;
  const resultsReady = !loading && loadedBuildId === selectedPlaytest.id && !error;
  useEffect(() => {
    // Update the top header instantly when switching between builds.
    const build = [currentPlaytest,...playtests].find(p=>p.id===selectedId) ?? currentPlaytest;
    emitBuildReception({...receptionFromReports(build,[]),state:"loading"});
  },[selectedId,currentPlaytest,playtests]);

  async function loadResults(playtestId: string) {
    const request=++resultRequest.current;
    setLoading(true);
    setError("");
    setUsefulnessPrefetched(false);

    const supabase = createClient();
    try {
    const [communityResult, progressResult, feedbackResult, genresResult, evidenceResult, usefulnessResult] = await Promise.all([
      supabase.rpc("get_developer_community_playtest_results", { p_playtest_id: playtestId }),
      supabase.rpc("get_developer_playtested_test_progress", { p_playtest_id: playtestId }),
      supabase.rpc("get_developer_accepted_playtest_feedback", { p_playtest_id: playtestId }),
      supabase.rpc("get_developer_feedback_genres", { p_playtest_id: playtestId }),
      sharedMember ? Promise.resolve({data:[],error:null}) : supabase.rpc("get_developer_private_playtest_evidence", { p_playtest_id: playtestId }),
      sharedMember ? Promise.resolve({data:[],error:null}) : supabase.rpc("get_developer_feedback_usefulness_for_campaign", { p_playtest_id: playtestId }),
    ]);
    if(request!==resultRequest.current)return;
    setLoadedBuildId(playtestId);

    if (communityResult.error || progressResult.error || feedbackResult.error || genresResult.error || evidenceResult.error) {
      const failedBuild = [currentPlaytest,...playtests].find(p=>p.id===playtestId) ?? currentPlaytest;
      emitBuildReception({...receptionFromReports(failedBuild,[]),state:"error"});
      setCommunityResults(null);
      setIndependentProgress(null);
      setAcceptedFeedback([]);
      setTesterGenres({});
      setPrivateEvidence({});
      setError(
        communityResult.error?.message ??
          progressResult.error?.message ??
          feedbackResult.error?.message ?? genresResult.error?.message ?? evidenceResult.error?.message ??
          "Could not load results for this build."
      );
      setLoading(false);
      return;
    }

    setCommunityResults((communityResult.data ?? null) as CommunityPlaytestResults | null);
    const progressRows = (progressResult.data ?? []) as PlaytestedTestProgress[];
    setIndependentProgress(progressRows[0] ?? null);
    const acceptedRows = (feedbackResult.data ?? []) as AcceptedIndependentFeedback[];
    setAcceptedFeedback(acceptedRows);
    const loadedBuild = [currentPlaytest,...playtests].find(p=>p.id===playtestId) ?? currentPlaytest;
    emitBuildReception(receptionFromReports(loadedBuild,acceptedRows));
    // If the optional batch RPC is unavailable, preserve the old per-report fallback.
    setUsefulnessPrefetched(!usefulnessResult.error);
    setUsefulnessByTest(Object.fromEntries(
      ((usefulnessResult.data ?? []) as {test_id:string;usefulness:FeedbackUsefulnessValue}[])
        .map(row=>[row.test_id,row.usefulness])
    ));
    if(!sharedMember&&acceptedRows.length){
      const invitationResult=await supabase.rpc("get_developer_tester_invitation_statuses",{p_source_test_ids:acceptedRows.map(row=>row.test_id)});
      if(request!==resultRequest.current)return;
      setInvitationStatus((invitationResult.error?{}:invitationResult.data??{}) as Record<string,TesterInvitationStatus[]>);
    }else setInvitationStatus({});
    setPrivateEvidence(Object.fromEntries(((evidenceResult.data ?? []) as PrivateEvidenceLink[]).map(row=>[row.test_id,row])));

    setTesterGenres(Object.fromEntries(
      ((genresResult.data ?? []) as {test_id:string;preferred_genres:string[]|null}[])
        .map(row => [row.test_id, row.preferred_genres ?? []])
    ));

    setLoading(false);
    } catch {
      if(request!==resultRequest.current)return;
      setLoadedBuildId(playtestId);
      setError("Results could not be loaded. Use Refresh results to try again.");
      const failedBuild = [currentPlaytest,...playtests].find(p=>p.id===playtestId) ?? currentPlaytest;
      emitBuildReception({...receptionFromReports(failedBuild,[]),state:"error"});
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => loadResults(selectedId), 0);
    return()=>{resultRequest.current++;clearTimeout(timer);};
  }, [selectedId]);

  return (
    <section data-build-feedback className="min-w-0 scroll-mt-6">
      <div className="border-b border-white/10 py-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h4 className="text-base font-semibold text-zinc-100">
              Feedback by build
            </h4>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-zinc-500">
              Switch between tested builds to compare exactly what players reported in each round.
            </p>
          </div>

          <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadResults(selectedPlaytest.id)}
              className="rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:border-white/30 hover:text-white disabled:opacity-50"
            >
              {loading ? "Refreshing..." : "Refresh results"}
            </button>
            <button
              type="button"
              aria-controls={individualResponsesId}
              onClick={() => {setFeedbackTab("individual");setFeedbackTabManuallySelected(true);setIndividualResponsesRequest(request=>request+1);}}
              className="rounded-lg border border-white/20 px-3 py-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-emerald-300 sm:text-sm"
            >
              View individual responses
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2" data-build-selection-row>
          <div className="flex min-w-0 flex-wrap gap-2">
            {visibleBuilds.map((playtest) => {
              const selected = playtest.id === selectedPlaytest.id;
              const current = playtest.id === currentPlaytest.id;
              return (
                <button
                  key={playtest.id}
                  type="button"
                  onClick={() => setSelectedId(playtest.id)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                    selected
                      ? "border-[#77f29b]/45 bg-[#77f29b]/10 text-[#b9f9ca]"
                      : "border-white/10 bg-black/20 text-zinc-400 hover:border-white/20 hover:text-zinc-200"
                  }`}
                >
                  <span className="font-semibold">
                    {playtest.releaseLabel?.trim() || "Unlabelled build"}
                  </span>
                  {current && (
                    <span className="ml-2 rounded-full border border-[#77f29b]/25 bg-[#77f29b]/10 px-1.5 py-0.5 text-[10px] font-bold text-[#77f29b]">
                      CURRENT
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {hiddenBuildCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllBuilds(true)}
              className="rounded-lg border border-white/10 bg-white/[0.025] px-3 py-2 text-xs font-semibold text-zinc-400 transition hover:border-white/20 hover:text-zinc-200"
              aria-label={`Show ${hiddenBuildCount} more builds`}
            >
              More builds ({hiddenBuildCount})
            </button>
          )}
          {showAllBuilds && allBuilds.length > 3 && (
            <button
              type="button"
              onClick={() => setShowAllBuilds(false)}
              className="rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-zinc-400 transition hover:border-white/20 hover:text-zinc-200"
            >
              Show less
            </button>
          )}
          {canPrint&&<div ref={setPrintTarget} className="ml-auto max-w-full">
            {(!resultsReady || !printTarget) && <PrintFeedbackButton disabled />}
          </div>}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
          <span>{isCurrent ? "Current build" : "Historical build"}</span>
          <span>·</span>
          <span>{playtestStatusLabel(selectedPlaytest.status, selectedPlaytest.completedAt)}</span>
          <span>·</span>
          <span>{historyFormatDate(selectedPlaytest.publishedAt ?? selectedPlaytest.createdAt)}</span>
        </div>
      </div>

      <div className="py-4">
        {error && loadedBuildId===selectedPlaytest.id && (
          <div role="alert" className="mb-4 rounded-lg border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-200">
            {error}
          </div>
        )}

        {loading || loadedBuildId!==selectedPlaytest.id ? (
          <p className="text-sm text-zinc-400">Loading results for this build...</p>
        ) : !error ? (
          <ResultsDashboard
            gameTitle={gameTitle} developerName={developerName}
            individualResponsesId={individualResponsesId}
            individualResponsesRequest={individualResponsesRequest}
            feedbackTab={feedbackTab} onFeedbackTabChange={handleFeedbackTabChange} actionFilter={actionFilters[selectedPlaytest.id]??"All reports"} onActionFilterChange={filter=>setActionFilters(previous=>({...previous,[selectedPlaytest.id]:filter}))}
            playtest={selectedPlaytest}
            printTarget={canPrint?printTarget:null} readOnly={readOnly} sharedMember={sharedMember}
            communityResults={communityResults}
            independentProgress={independentProgress}
            acceptedFeedback={acceptedFeedback}
            usefulnessByTest={usefulnessByTest}
            invitationStatus={invitationStatus}
            onInvitationStatusChange={onInvitationStatusChange}
            usefulnessPrefetched={usefulnessPrefetched}
            onUsefulnessChange={onUsefulnessChange}
            testerGenres={testerGenres}
            privateEvidence={privateEvidence}
          />
        ) : null}
      </div>
    </section>
  );
}

export default function StartPlaytest(props: StartPlaytestProps) {
  if (props.readOnly) {
    return props.existingPlaytest ? <BuildResultsPanel
      gameTitle={props.gameTitle} developerName={props.developerName} currentPlaytest={props.existingPlaytest}
      playtests={props.playtests} readOnly sharedMember /> : <p className="mt-4 text-sm text-zinc-400">No playtests yet.</p>;
  }
  return <PlaytestManager {...props} />;
}

function PlaytestManager({
  sharedMember, studioId,
  developerName,
  gameTitle,
  gameGenre,
  gameSource,
  existingPlaytest,
  playtests,
  accountHasActivePlaytest = false,
  gameLinkId,
  unlockReturnSessionId,
}: StartPlaytestProps) {
  const router = useRouter();
  const capacityPolicy=useTestingCapacityPolicy();
  const developerPlan=useDeveloperPlan();
  const [eligibilityRetry,setEligibilityRetry]=useState(0);
  const retryAllowance=()=>{void developerPlan.refresh();setEligibilityRetry(v=>v+1);};

  const [historicalPlaytests, setHistoricalPlaytests] = useState<
    ExistingPlaytest[]
  >(
    playtests.filter(
      (playtest) =>
        playtest.status === "closed" &&
        playtest.id !== existingPlaytest?.id
    )
  );

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [accessLink, setAccessLink] = useState("");
  const [testerTipBudgetAvailable, setTesterTipBudgetAvailable] = useState<boolean | null>(null);
  const [accessType, setAccessType] = useState<PlaytestAccessType>("steam_demo");
  const [steamKeys, setSteamKeys] = useState<string[]>([]);
  const [steamKeySlots, setSteamKeySlots] = useState<SteamCampaignKeySlot[]>([]);
  const [steamKeyDrafts, setSteamKeyDrafts] = useState<Record<number, string>>({});
  const [steamKeySlotsLoading, setSteamKeySlotsLoading] = useState(false);
  const [steamKeySlotsError, setSteamKeySlotsError] = useState("");
  const [steamKeySavingSlot, setSteamKeySavingSlot] = useState<number | null>(null);
  const [steamKeyManagementNotice, setSteamKeyManagementNotice] = useState("");
  const [instructions, setInstructions] = useState("");
  const [focusAreas, setFocusAreas] = useState<string[]>([
    "Overall experience",
  ]);
  const [audience, setAudience] =
    useState<PlaytestAudience>("playtested_testers");
  const [audienceAvailability,setAudienceAvailability] = useState<AudienceAvailability|null>(null);
  const [savedAudienceKey,setSavedAudienceKey] = useState<string|null>(null);
  const [settingsCampaignId,setSettingsCampaignId] = useState<string|null>(null);
  const [settingsError,setSettingsError] = useState("");
  const [testingGenre,setTestingGenre] = useState(gameGenre);
  const [rawEstimatedMinutes, setRawEstimatedMinutes] = useState("30");
  const estimatedMinutes =
    developerPlan.data?.plan !== "pro" &&
    Number(rawEstimatedMinutes) > 30
      ? "30"
      : rawEstimatedMinutes;
  const [releaseLabel, setReleaseLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<
    "success" | "error" | ""
  >("");

  const [playtestResults, setPlaytestResults] =
    useState<CommunityPlaytestResults | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState("");
  const [playtestedProgress, setPlaytestedProgress] =
    useState<PlaytestedTestProgress | null>(null);
  const [acceptedIndependentFeedback, setAcceptedIndependentFeedback] =
    useState<AcceptedIndependentFeedback[]>([]);
  const [setupExpanded, setSetupExpanded] = useState(false);
  const setupPanelId=useId();

  const [resultsExpanded, setResultsExpanded] = useState(true);
  const resultsPanelId=useId();
  const [eligibility, setEligibility] = useState<PlaytestEligibility | null>(null);
  const [eligibilityLoading, setEligibilityLoading] = useState(true);
  const [eligibilityError, setEligibilityError] = useState("");

  const [reciprocityStatus, setReciprocityStatus] = useState<{
    enabled: boolean;
    published_campaigns_since_activation: number;
    free_campaign_remaining: boolean;
    available_unlock_count: number;
    eligible_to_publish: boolean;
    activation_at: string | null;
  } | null>(null);
  const [reciprocityLoading, setReciprocityLoading] = useState(true);
  const [reciprocityError, setReciprocityError] = useState("");
  const [hasTesterRole, setHasTesterRole] = useState(false);
  const [hasAdminRole, setHasAdminRole] = useState(false);
  const [testerRoleLoading, setTesterRoleLoading] = useState(true);
  const [unlockCheckoutLoading, setUnlockCheckoutLoading] = useState(false);
  const [unlockCheckoutError, setUnlockCheckoutError] = useState("");
  const [unlockReviewOpen, setUnlockReviewOpen] = useState(false);
  const [unlockReturnMessage, setUnlockReturnMessage] = useState("");
  const [unlockCardCountry, setUnlockCardCountry] = useState("");
  const [unlockPriceQuote, setUnlockPriceQuote] = useState<{
    currency: string;
    amountMinor: number;
    formattedAmount: string;
    fxReferenceDate: string | null;
  } | null>(null);
  const [unlockPriceLoading, setUnlockPriceLoading] = useState(false);
  const [unlockPriceError, setUnlockPriceError] = useState("");

  const [evidenceLocked,setEvidenceLocked] = useState(false);
  const buildLocked = evidenceLocked || acceptedIndependentFeedback.length > 0;
  const testerHubSelected = includesPlaytestedTesters(audience);
  const selectedAudienceKey = audienceSelectionKey(0,testingGenre,false);
  const needsAudienceCheck = testerHubSelected && (!existingPlaytest || existingPlaytest.status !== "open" || !includesPlaytestedTesters(existingPlaytest.audience) || savedAudienceKey !== selectedAudienceKey);
  const audienceBlocked = needsAudienceCheck && (audienceAvailability?.key !== selectedAudienceKey || !audienceAvailability.available);
  const testerHubBlocked =
    testerHubSelected && (
      developerPlan.loading ||
      Boolean(developerPlan.error) ||
      developerPlan.data === null ||
      eligibilityLoading ||
      Boolean(eligibilityError) ||
      eligibility === null ||
      !eligibility.tester_hub_eligible
    );
  const reciprocityUnlockPurchaseAllowed = canPurchaseReciprocityUnlock(eligibility);
  // Normal paid checkout is available only when reciprocity is the sole publication
  // blocker. The enabled admin test account has a separately gated preview path.
  // It may inspect the real regional Checkout even
  // when its controlled legacy game is not admitted for public launch. This is
  // preview-only UI; the server keeps this path restricted to enabled admins.
  const adminCheckoutPreviewOnly =
    hasAdminRole &&
    reciprocityStatus?.enabled === true &&
    reciprocityStatus.published_campaigns_since_activation > 0 &&
    reciprocityStatus.available_unlock_count === 0 &&
    !eligibilityLoading &&
    !eligibilityError &&
    eligibility !== null &&
    !reciprocityUnlockPurchaseAllowed;
  const showOneTimeCampaignCheckout =
    reciprocityStatus?.enabled === true &&
    reciprocityStatus.published_campaigns_since_activation > 0 &&
    (reciprocityUnlockPurchaseAllowed || adminCheckoutPreviewOnly);

  useEffect(() => {
    let active = true;
    const supabase = createClient();
    async function refreshTesterRole() {
      try {
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (userError || !userData.user) {
          if (active) {
            setHasTesterRole(false);
            setHasAdminRole(false);
          }
          return;
        }
        const { data: profile, error } = await supabase
          .from("profiles")
          .select("role, roles")
          .eq("id", userData.user.id)
          .maybeSingle();
        if (!active) return;
        setHasTesterRole(!error && Array.isArray(profile?.roles) && profile.roles.includes("tester"));
        setHasAdminRole(!error && profile?.role === "admin");
      } catch {
        if (active) {
          setHasTesterRole(false);
          setHasAdminRole(false);
        }
      } finally {
        if (active) setTesterRoleLoading(false);
      }
    }
    const handleRoleUpdate = () => { void refreshTesterRole(); };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void refreshTesterRole();
    };
    void refreshTesterRole();
    window.addEventListener("playtested-roles-updated", handleRoleUpdate);
    window.addEventListener("focus", handleRoleUpdate);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      active = false;
      window.removeEventListener("playtested-roles-updated", handleRoleUpdate);
      window.removeEventListener("focus", handleRoleUpdate);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  useEffect(()=>{if(!existingPlaytest || existingPlaytest.status === "closed")return; let active=true;void createClient().rpc("get_campaign_testing_details",{p_id:existingPlaytest.id}).then(({data,error})=>{if(active){setSettingsError(error?.message||(!data?"Campaign eligibility settings unavailable.":""));if(data){setSavedAudienceKey(audienceSelectionKey(0,gameGenre,false));setEvidenceLocked(data.build_locked);setTestingGenre(gameGenre);setTesterTipBudgetAvailable(data.tester_tip_budget_available ?? null);setSettingsCampaignId(existingPlaytest.id);}}});return()=>{active=false;};},[existingPlaytest,gameGenre]);

  useEffect(() => {
    if (!editing || !existingPlaytest || !["steam_demo", "steam_game"].includes(accessType)) {
      setSteamKeySlots([]);
      setSteamKeySlotsError("");
      setSteamKeyDrafts({});
      return;
    }

    let active = true;
    setSteamKeySlotsLoading(true);
    setSteamKeySlotsError("");
    setSteamKeyManagementNotice("");

    void (async () => {
      try {
        const { data, error } = await createClient().rpc(
          "get_my_steam_campaign_key_slots",
          { p_playtest_id: existingPlaytest.id }
        );
        if (!active) return;
        if (error) {
          setSteamKeySlots([]);
          setSteamKeySlotsError(error.message);
          return;
        }
        setSteamKeySlots((Array.isArray(data) ? data : []) as SteamCampaignKeySlot[]);
        setSteamKeyDrafts({});
      } catch {
        if (active) setSteamKeySlotsError("Could not load Steam key slot status. Refresh and try again.");
      } finally {
        if (active) setSteamKeySlotsLoading(false);
      }
    })();

    return () => { active = false; };
  }, [editing, existingPlaytest?.id, accessType]);

  // Deep-linked manage mode still needs accepted/target progress for the header.
  const progressRequestedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!editing || !existingPlaytest || progressRequestedFor.current === existingPlaytest.id) return;
    progressRequestedFor.current = existingPlaytest.id;
    void loadPlaytestResults(existingPlaytest.id);
  }, [editing, existingPlaytest?.id]);
  useEffect(() => {
    let active = true;
    async function loadReciprocityStatus() {
      setReciprocityLoading(true);
      setReciprocityError("");
      const { data, error } = await createClient().rpc("get_my_developer_reciprocity_status");
      if (!active) return;
      if (error) {
        setReciprocityStatus(null);
        setReciprocityError(error.message);
      } else {
        const row = Array.isArray(data) ? data[0] : data;
        if (row && typeof row.enabled === "boolean") {
          setReciprocityStatus(row);
        } else {
          setReciprocityStatus(null);
          setReciprocityError("Unexpected reciprocity status response.");
        }
      }
      setReciprocityLoading(false);
    }
    void loadReciprocityStatus();
    return () => { active = false; };
  }, [existingPlaytest?.id, existingPlaytest?.status, open, editing]);

  async function refreshReciprocityStatus() {
    const { data, error } = await createClient().rpc("get_my_developer_reciprocity_status");
    if (error) {
      setReciprocityError(error.message);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (row && typeof row.enabled === "boolean") {
      setReciprocityStatus(row);
      setReciprocityError("");
    }
  }

  // Re-check both the credit count and this game's publish eligibility when
  // the developer returns from tipping or completing another playtest.
  useEffect(() => {
    let active = true;
    const refreshOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      setReciprocityLoading(true);
      setEligibilityLoading(true);
      void (async () => {
        const supabase = createClient();
        const [statusResult, eligibilityResult] = await Promise.all([
          supabase.rpc("get_my_developer_reciprocity_status"),
          supabase.rpc("get_playtest_eligibility", {
            p_imported_game_id: gameSource.importedGameId,
            p_approved_game_id: gameSource.approvedGameId,
            p_submission_id: gameSource.submissionId,
          }),
        ]);
        if (!active) return;

        if (statusResult.error) {
          setReciprocityError(statusResult.error.message);
        } else {
          const statusRow = Array.isArray(statusResult.data) ? statusResult.data[0] : statusResult.data;
          if (statusRow && typeof statusRow.enabled === "boolean") {
            setReciprocityStatus(statusRow);
            setReciprocityError("");
          }
        }

        if (eligibilityResult.error) {
          setEligibility(null);
          setEligibilityError(allowanceError("get_playtest_eligibility", eligibilityResult.error));
        } else {
          const rows = Array.isArray(eligibilityResult.data)
            ? eligibilityResult.data as PlaytestEligibility[] : [];
          const row = rows[0];
          if (!row || typeof row.tester_hub_eligible !== "boolean" ||
              typeof row.has_active_playtest !== "boolean") {
            setEligibility(null);
            setEligibilityError("Allowance unavailable: unexpected get_playtest_eligibility response.");
          } else {
            setEligibility(row);
            setEligibilityError("");
          }
        }
        setEligibilityLoading(false);
        setReciprocityLoading(false);
      })();
    };
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      active = false;
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [
    gameSource.importedGameId,
    gameSource.approvedGameId,
    gameSource.submissionId,
  ]);

  useEffect(() => {
    if (!unlockCardCountry) return;
    let active = true;
    async function loadUnlockPrice() {
      try {
        const response = await fetch(
          `/api/developer-reciprocity/checkout/quote?cardCountry=${encodeURIComponent(unlockCardCountry)}`,
          { cache: "no-store" },
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok || typeof result.currency !== "string" ||
            !Number.isSafeInteger(result.amountMinor) ||
            typeof result.formattedAmount !== "string") {
          throw new Error(typeof result.error === "string" ? result.error : "The local-currency price could not be confirmed.");
        }
        if (active) {
          setUnlockPriceQuote({
            currency: result.currency,
            amountMinor: result.amountMinor,
            formattedAmount: result.formattedAmount,
            fxReferenceDate: typeof result.fxReferenceDate === "string" ? result.fxReferenceDate : null,
          });
          setUnlockPriceError("");
          setUnlockPriceLoading(false);
        }
      } catch (error) {
        if (active) {
          setUnlockPriceQuote(null);
          setUnlockPriceError(error instanceof Error ? error.message : "The local-currency price could not be confirmed.");
          setUnlockPriceLoading(false);
        }
      }
    }
    void loadUnlockPrice();
    return () => { active = false; };
  }, [unlockCardCountry]);

  async function startReciprocityUnlockCheckout(adminPreview = false) {
    if (!gameLinkId || studioId) {
      setUnlockCheckoutError("This campaign unlock is available from your personal My Games workspace.");
      return;
    }
    if (!unlockCardCountry || !unlockPriceQuote || unlockPriceLoading) {
      setUnlockCheckoutError("Choose your card's issuing country and wait for the local price to load.");
      return;
    }
    setUnlockCheckoutLoading(true);
    setUnlockCheckoutError("");
    try {
      const response = await fetch("/api/developer-reciprocity/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gameLinkId, cardCountryEstimate: unlockCardCountry, adminPreview }),
        cache: "no-store",
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || typeof result.url !== "string") {
        throw new Error(typeof result.error === "string" ? result.error : "Stripe Checkout could not be started.");
      }
      if (
        result.amountMinor !== unlockPriceQuote.amountMinor ||
        result.currency !== unlockPriceQuote.currency ||
        result.cardCountryEstimate !== unlockCardCountry
      ) {
        if (Number.isSafeInteger(result.amountMinor) && typeof result.currency === "string" &&
            typeof result.formattedAmount === "string") {
          setUnlockPriceQuote({
            currency: result.currency,
            amountMinor: result.amountMinor,
            formattedAmount: result.formattedAmount,
            fxReferenceDate: typeof result.fxReferenceDate === "string" ? result.fxReferenceDate : null,
          });
        }
        throw new Error("The regional price has updated. Review the new total before continuing to Stripe.");
      }
      window.location.assign(result.url);
    } catch (error) {
      setUnlockCheckoutError(error instanceof Error ? error.message : "Stripe Checkout could not be started.");
      setUnlockCheckoutLoading(false);
    }
  }

  useEffect(() => {
    if (!unlockReturnSessionId || !gameLinkId) return;
    let active = true;
    async function verifyPaidUnlock() {
      try {
        const query = new URLSearchParams({
          session_id: unlockReturnSessionId!,
          game_link_id: gameLinkId!,
        });
        const response = await fetch(`/api/developer-reciprocity/checkout/verify?${query.toString()}`, {
          method: "GET",
          cache: "no-store",
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.paid !== true) {
          throw new Error(typeof result.error === "string" ? result.error : "Payment confirmation is still pending. Refresh this section shortly.");
        }
        if (result.payment_mode === "test" && result.campaign_unlock_granted === false) {
          if (!active) return;
          setUnlockReturnMessage("Stripe test checkout completed successfully. No real payment or campaign credit was created.");
          setOpen(true);
          return;
        }
        const supabase = createClient();
        const { data, error } = await supabase.rpc("get_my_developer_reciprocity_status");
        const row = Array.isArray(data) ? data[0] : data;
        if (error || !row || row.enabled !== true || row.available_unlock_count < 1) {
          throw new Error("Payment was confirmed, but the campaign unlock is not yet visible. Refresh this page shortly before publishing.");
        }
        const { data: refreshedEligibilityData, error: refreshedEligibilityError } = await supabase.rpc(
          "get_playtest_eligibility",
          {
            p_imported_game_id: gameSource.importedGameId,
            p_approved_game_id: gameSource.approvedGameId,
            p_submission_id: gameSource.submissionId,
          },
        );
        const refreshedEligibility = Array.isArray(refreshedEligibilityData)
          ? refreshedEligibilityData[0] : refreshedEligibilityData;
        if (refreshedEligibilityError || !refreshedEligibility || refreshedEligibility.tester_hub_eligible !== true) {
          throw new Error("Payment was confirmed, but this campaign is not currently eligible to publish. The unlock remains available in your account.");
        }
        if (!active) return;
        setReciprocityStatus(row);
        setEligibility(refreshedEligibility);
        setEligibilityError("");
        setEligibilityLoading(false);
        const paidAmount = typeof result.amount_minor === "number" ? result.amount_minor : 0;
        const paidCurrency = typeof result.currency === "string" ? result.currency.toUpperCase() : "GBP";
        const formattedPaidAmount = paidAmount > 0
          ? new Intl.NumberFormat("en-GB", { style: "currency", currency: paidCurrency }).format(paidAmount / 100)
          : "your payment";
        setUnlockReturnMessage(`Payment confirmed. ${formattedPaidAmount} has unlocked one campaign. Continue setting up this playtest below.`);
        setOpen(true);
      } catch (error) {
        if (active) setUnlockCheckoutError(error instanceof Error ? error.message : "Payment confirmation could not be checked.");
      }
    }
    void verifyPaidUnlock();
    return () => { active = false; };
  }, [unlockReturnSessionId, gameLinkId]);

  const reciprocityPanel = reciprocityStatus?.enabled && !studioId &&
    (reciprocityStatus.available_unlock_count === 0 || hasAdminRole) ? (
    <section
      aria-labelledby="community-reciprocity-title"
      className="mx-auto w-full min-w-0 max-w-2xl rounded-xl border border-violet-400/45 bg-violet-500/[0.09] p-3 shadow-[0_0_0_1px_rgba(167,139,253,0.12)] sm:p-4"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-violet-300 shadow-[0_0_10px_rgba(196,181,253,0.8)]" />
        <div className="min-w-0 flex-1">
          <h3 id="community-reciprocity-title" className="text-sm font-semibold text-violet-100">
            Community reciprocity
          </h3>
          <p className="mt-2 break-words text-sm leading-6 text-zinc-100">
            {reciprocityStatus.free_campaign_remaining
              ? "Your first campaign after activation is free."
              : "Your next campaign needs one fresh qualifying action."}
          </p>
          <p className="mt-1.5 break-words text-sm leading-6 text-zinc-300">
            {reciprocityStatus.free_campaign_remaining
              ? "After your free campaign, earn additional free unlocks by tipping a tester or completing another developer's playtest with approved feedback. A one-time paid unlock is also available when the Free allowance or same-game cooldown is the only blocker and the game is otherwise eligible."
              : "Earn a fresh free unlock by tipping a tester or completing another developer's playtest with approved feedback. After your first campaign has launched, you can also buy one one-time unlock for the next campaign when the game is otherwise eligible."}
          </p>
        </div>
      </div>

      <div className="mt-4 grid min-w-0 grid-cols-1 gap-2 sm:flex sm:flex-wrap">
        <a
          href={(() => { const feedbackCampaignId = existingPlaytest?.id ?? playtests[0]?.id; return feedbackCampaignId ? `/my-submissions?campaign=${encodeURIComponent(feedbackCampaignId)}&responses=individual` : "/my-submissions"; })()}
          className="inline-flex min-h-11 w-full min-w-0 items-center justify-center rounded-lg border border-violet-300/35 bg-violet-300/10 px-3 py-2 text-center text-sm font-semibold leading-5 text-violet-100 transition hover:bg-violet-300/15 sm:w-auto"
        >
          View individual feedback and tip a tester
        </a>
        {testerRoleLoading ? (
          <span className="inline-flex min-h-11 w-full min-w-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-center text-sm text-zinc-500 sm:w-auto">
            Checking tester access…
          </span>
        ) : hasTesterRole ? (
          <a
            href="/tester"
            className="inline-flex min-h-11 w-full min-w-0 items-center justify-center rounded-lg border border-violet-300/35 bg-violet-300/10 px-3 py-2 text-center text-sm font-semibold leading-5 text-violet-100 transition hover:bg-violet-300/15 sm:w-auto"
          >
            Open Tester Hub
          </a>
        ) : (
          <a
            href="/account#roles"
            className="inline-flex min-h-11 w-full min-w-0 items-center justify-center rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-center text-sm font-semibold leading-5 text-zinc-100 transition hover:border-violet-300/40 hover:bg-white/[0.06] sm:w-auto"
          >
            Become a tester or manage roles
          </a>
        )}
      </div>

      {!testerRoleLoading && !hasTesterRole && (
        <p className="mt-2 break-words text-xs leading-5 text-zinc-400">
          To test another game, add the Tester role to your existing account. Your Developer role and games will remain unchanged.
        </p>
      )}

      {reciprocityStatus.free_campaign_remaining ? (
        <p className="mt-3 break-words text-xs leading-5 text-emerald-200">
          Your first campaign after activation is free. No payment is needed for this launch.
        </p>
      ) : reciprocityStatus.available_unlock_count > 0 ? (
        <p className="mt-3 break-words text-xs leading-5 text-emerald-200">
          One campaign unlock is available on this account.
        </p>
      ) : reciprocityLoading || eligibilityLoading ? (
        <p className="mt-3 break-words text-xs leading-5 text-zinc-400">
          Checking whether this game can use a one-time campaign unlock…
        </p>
      ) : showOneTimeCampaignCheckout ? (
        <div className="mt-4 w-full min-w-0 max-w-full rounded-lg border border-violet-300/25 bg-black/20 p-3 sm:p-4">
          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-violet-100">One-time campaign unlock</p>
              <label htmlFor={`unlock-card-country-${gameLinkId ?? "game"}`} className="mt-2 block text-xs font-medium text-zinc-300">
                Where was your payment card issued?
              </label>
              <select
                id={`unlock-card-country-${gameLinkId ?? "game"}`}
                value={unlockCardCountry}
                onChange={(event) => {
                  setUnlockCardCountry(event.target.value);
                  setUnlockPriceQuote(null);
                  setUnlockPriceLoading(Boolean(event.target.value));
                  setUnlockPriceError("");
                  setUnlockCheckoutError("");
                }}
                className="mt-1 block w-full min-w-0 max-w-full rounded-lg border border-violet-300/25 bg-[#101512] px-3 py-2.5 text-sm text-zinc-100 outline-none focus:border-violet-300/60"
              >
                <option value="">Select card-issuing country</option>
                <option value="GB">United Kingdom (GBP)</option>
                <option value="FR">EEA / Europe (EUR)</option>
                <option value="US">United States (USD)</option>
                <option value="CA">Canada (CAD)</option>
              </select>
              <p className="mt-1.5 break-words text-xs leading-5 text-zinc-400">
                Review the total before continuing to secure card payment.
              </p>
            </div>
            <div className="flex min-w-0 flex-col gap-2 sm:items-end">
              <div className="min-w-0 sm:text-right">
                <p className="text-xs text-zinc-400">Total to pay</p>
                <p className="text-xl font-semibold tabular-nums text-white">
                  {unlockPriceLoading ? "Calculating…" : unlockPriceQuote?.formattedAmount ?? "—"}
                </p>
              </div>
              <button
                type="button"
                disabled={unlockCheckoutLoading || unlockPriceLoading || !unlockPriceQuote || !gameLinkId || Boolean(studioId) || (!adminCheckoutPreviewOnly && accountHasActivePlaytest)}
                onClick={() => {
                  setUnlockCheckoutError("");
                  setUnlockReviewOpen(true);
                }}
                className="inline-flex min-h-11 w-full min-w-0 items-center justify-center rounded-lg border border-violet-300/40 bg-violet-300/15 px-4 py-2.5 text-center text-sm font-semibold leading-5 text-violet-100 transition hover:bg-violet-300/20 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                {unlockPriceQuote ? `Pay ${unlockPriceQuote.formattedAmount}` : "Pay campaign unlock"}
              </button>
            </div>
          </div>
          {unlockPriceError && <p role="alert" className="mt-2 break-words text-xs text-amber-200">{unlockPriceError}</p>}
          {accountHasActivePlaytest && !adminCheckoutPreviewOnly && <p className="mt-2 break-words text-xs text-amber-200">Close your other active playtest before paying for or publishing another campaign.</p>}
          {(!gameLinkId || studioId) && <p className="mt-2 break-words text-xs text-amber-200">Paid campaign unlocks are currently available for personal game workspaces only.</p>}
          {!unlockReviewOpen && unlockCheckoutError && <p role="alert" className="mt-2 break-words text-xs text-amber-200">{unlockCheckoutError}</p>}
          {unlockReviewOpen && unlockPriceQuote && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 sm:p-6">
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="reciprocity-order-review-title"
                className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#101512] p-5 shadow-2xl sm:p-6"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#77f29b]">Checkout</p>
                    <h3 id="reciprocity-order-review-title" className="mt-1 text-xl font-semibold text-white">
                      Review your order
                    </h3>
                    <p className="mt-1 text-sm text-zinc-400">
                      Check the amount before continuing to Stripe.
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close order review"
                    disabled={unlockCheckoutLoading}
                    onClick={() => setUnlockReviewOpen(false)}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/15 text-zinc-300 transition hover:bg-white/[0.06] disabled:opacity-50"
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </div>

                <div className="mt-5 rounded-xl border border-white/10 bg-black/20 p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="font-semibold text-white">One-time campaign unlock</p>
                      <p className="mt-1 text-sm text-zinc-400">Unlock one additional campaign for this game.</p>
                    </div>
                    <p className="shrink-0 text-base font-semibold tabular-nums text-white">
                      {unlockPriceQuote.formattedAmount}
                    </p>
                  </div>
                  <div className="my-4 border-t border-white/10" />
                  <dl className="space-y-3 text-sm">
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-zinc-400">Card issued in</dt>
                      <dd className="text-right font-medium text-zinc-100">
                        {unlockCardCountry === "GB" ? "United Kingdom" :
                         unlockCardCountry === "FR" ? "EEA / Europe" :
                         unlockCardCountry === "US" ? "United States" : "Canada"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-zinc-400">Stripe processing fee</dt>
                      <dd className="text-right font-semibold text-emerald-300">Covered by Playtested</dd>
                    </div>
                  </dl>
                </div>

                <div className="mt-4 flex items-start gap-3 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.09] p-3.5">
                  <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-400/15 text-sm font-bold text-emerald-300" aria-hidden="true">
                    ✓
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-emerald-200">Playtested covers the processing fee</p>
                    <p className="mt-1 text-sm leading-5 text-emerald-100/80">
                      We pay Stripe’s card-processing costs. No processing fee is added to your total.
                    </p>
                  </div>
                </div>

                <div className="mt-5 flex items-center justify-between gap-4 border-t border-white/10 pt-4">
                  <span className="text-sm font-semibold text-zinc-300">Total to pay</span>
                  <span className="text-2xl font-bold tabular-nums text-white">{unlockPriceQuote.formattedAmount}</span>
                </div>

                {unlockCheckoutError && (
                  <p role="alert" className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/[0.06] p-3 text-sm text-amber-200">
                    {unlockCheckoutError}
                  </p>
                )}

                <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={unlockCheckoutLoading}
                    onClick={() => setUnlockReviewOpen(false)}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-zinc-200 transition hover:bg-white/[0.06] disabled:opacity-50"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={unlockCheckoutLoading || !unlockPriceQuote || !gameLinkId || Boolean(studioId)}
                    onClick={() => {
                      void startReciprocityUnlockCheckout(adminCheckoutPreviewOnly);
                    }}
                    className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#77f29b]/35 bg-[#77f29b]/15 px-4 py-2.5 text-sm font-semibold text-[#a7f5bb] transition hover:bg-[#77f29b]/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {unlockCheckoutLoading ? "Opening Stripe…" : "Continue to Stripe"}
                  </button>
                </div>
              </section>
            </div>
          )}
        </div>
      ) : (
        <p className="mt-3 break-words text-xs leading-5 text-amber-200">
          {eligibility?.tester_hub_reason || "This game must be eligible for Tester Hub before a paid campaign unlock can be purchased."}
        </p>
      )}
      {reciprocityError && <p className="mt-2 break-words text-xs text-amber-200">Status refresh issue: {reciprocityError}</p>}
    </section>
  ) : reciprocityLoading ? (
    <p className="text-xs text-zinc-500">Checking community reciprocity…</p>
  ) : null;

  useEffect(() => {
    let active = true;
    async function loadEligibility() {
      setEligibilityLoading(true);
      setEligibilityError("");

      const supabase = createClient();
      const { data, error } = await supabase.rpc("get_playtest_eligibility", {
        p_imported_game_id: gameSource.importedGameId,
        p_approved_game_id: gameSource.approvedGameId,
        p_submission_id: gameSource.submissionId,
      });

      if (!active) {
        return;
      }

      if (error) {
        setEligibility(null);
        setEligibilityError(allowanceError("get_playtest_eligibility",error));
        setEligibilityLoading(false);
        return;
      }

      const rows = Array.isArray(data) ? data as PlaytestEligibility[] : [];
      const row=rows[0];
      if(!row||typeof row.tester_hub_eligible!=="boolean"||typeof row.has_active_playtest!=="boolean"){setEligibility(null);setEligibilityError("Allowance unavailable: unexpected get_playtest_eligibility response. Check the deployed RPC version.");}else setEligibility(row);
      setEligibilityLoading(false);
    }

    void loadEligibility();

    return () => {
      active = false;
    };
  }, [
    gameSource.importedGameId,
    gameSource.approvedGameId,
    gameSource.submissionId,
    existingPlaytest?.id,
    existingPlaytest?.status,
    developerPlan.data,
    eligibilityRetry,
  ]);

  useEffect(() => {
    let active = true;

    async function loadHistoricalPlaytests() {
      if(studioId)return;
      const supabase = createClient();

      let query = supabase
        .from("community_playtests")
        .select(
          `
            id,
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
        .eq("status", "closed")
        .order("created_at", { ascending: false });

      if (gameSource.importedGameId) {
        query = query.eq(
          "imported_game_id",
          gameSource.importedGameId
        );
      } else if (gameSource.approvedGameId) {
        query = query.eq(
          "approved_game_id",
          gameSource.approvedGameId
        );
      } else if (gameSource.submissionId) {
        query = query.eq(
          "submission_id",
          gameSource.submissionId
        );
      } else {
        if (active) {
          setHistoricalPlaytests([]);
        }
        return;
      }

      const { data, error } = await query;

      if (!active) {
        return;
      }

      if (error) {
        console.error("Could not load historical playtests:", error);
        return;
      }

      const rows = (data ?? []) as Array<{
        id: string;
        share_token: string;
        access_link: string;
        access_type: PlaytestAccessType | null;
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
      }>;

      setHistoricalPlaytests(
        rows
          .filter((row) => row.id !== existingPlaytest?.id)
          .map((row) => ({
            id: row.id,
            status: row.status,
            shareToken: row.share_token,
            accessLink: row.access_link,
            accessType: row.access_type ?? "other",
            instructions: row.instructions,
            focusAreas: row.focus_areas ?? [],
            audience: row.audience,
            targetTesters: row.target_testers,
            estimatedMinutes: row.estimated_minutes,
            releaseLabel: row.release_label,
            createdAt: row.created_at,
            publishedAt: row.published_at,
            completedAt: row.completed_at,
          }))
      );
    }

    void loadHistoricalPlaytests();

    return () => {
      active = false;
    };
  }, [
    gameSource.importedGameId,
    gameSource.approvedGameId,
    gameSource.submissionId,
    studioId,
    existingPlaytest?.id,
  ]);

  useEffect(() => {
    if (!existingPlaytest || !editing) {
      return;
    }

    const timer = setTimeout(() => {
      setAccessLink(existingPlaytest.accessLink);
      setAccessType(existingPlaytest.accessType ?? "other");
      setInstructions(existingPlaytest.instructions);
      setFocusAreas(
        existingPlaytest.focusAreas.length > 0
          ? existingPlaytest.focusAreas
          : ["Overall experience"]
      );
      setAudience(existingPlaytest.audience);
      setRawEstimatedMinutes(
        existingPlaytest.estimatedMinutes === null
          ? ""
          : String(existingPlaytest.estimatedMinutes)
      );
      setReleaseLabel(existingPlaytest.releaseLabel ?? "");
    }, 0);
    return () => clearTimeout(timer);
  }, [editing, existingPlaytest]);

  useEffect(() => {
    if (!existingPlaytest || existingPlaytest.status !== "closed") {
      return;
    }

    const timer = setTimeout(() => loadPlaytestResults(existingPlaytest.id), 0);
    return () => clearTimeout(timer);
  }, [existingPlaytest?.id, existingPlaytest?.status]);

  function clearMessage() {
    setMessage("");
    setMessageType("");
  }

  function resetNewPlaytestForm() {
    setAccessLink("");
    setTesterTipBudgetAvailable(null);
    setAccessType("steam_demo");
    setSteamKeys([]);
    setInstructions("");
    setTestingGenre(gameGenre);
    setFocusAreas(["Overall experience"]);
    setAudience("playtested_testers");
    setRawEstimatedMinutes("30");
    setReleaseLabel("");
    clearMessage();
  }

  function toggleFocusArea(area: string) {
    setFocusAreas((current) =>
      current.includes(area)
        ? current.filter((item) => item !== area)
        : [...current, area]
    );
  }

  function validateForm() {
    const trimmedAccessLink = accessLink.trim();
    const trimmedInstructions = instructions.trim();
    const trimmedReleaseLabel = releaseLabel.trim();

    if (testerTipBudgetAvailable === null) {
      return { error: "Please select whether this campaign has a budget available to tip testers.", accessLink: "", instructions: "", target: 0, minutes: null as number | null };
    }

    if (trimmedReleaseLabel.length > RELEASE_LABEL_MAX_LENGTH) {
      return {
        error: "Build / release label must be 30 characters or fewer.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    if (!trimmedAccessLink) {
      return {
        error: "Enter a playable game or build link.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    if (
      !trimmedAccessLink.startsWith("http://") &&
      !trimmedAccessLink.startsWith("https://")
    ) {
      return {
        error:
          "The game access link must start with http:// or https://.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    if (trimmedInstructions.length < 20) {
      return {
        error:
          "Testing instructions must contain at least 20 characters.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    if (focusAreas.length === 0) {
      return {
        error: "Select at least one area for testers to focus on.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    const target = 2;

      const minutes =
        rawEstimatedMinutes.trim() === ""
          ? null
          : Number(rawEstimatedMinutes);

    if (
      minutes !== null &&
      (!Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > 1440)
    ) {
      return {
        error:
          "Estimated testing time must be between 1 and 1440 minutes.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    if (
      developerPlan.data?.plan !== "pro" &&
      minutes !== null &&
      minutes > 30
    ) {
      return {
        error:
          "Free campaigns can have an estimated test time of up to 30 minutes.",
        accessLink: "",
        instructions: "",
        target: 0,
        minutes: null as number | null,
      };
    }

    return {
      error: "",
      accessLink: trimmedAccessLink,
      instructions: trimmedInstructions,
      releaseLabel: trimmedReleaseLabel,
      target,
      minutes,
    };
  }





  async function loadPlaytestResults(playtestId: string) {
    setResultsLoading(true);
    setResultsError("");

    const supabase = createClient();

    const [communityResult, playtestedResult, independentFeedbackResult] =
      await Promise.all([
        supabase.rpc("get_developer_community_playtest_results", {
          p_playtest_id: playtestId,
        }),
        supabase.rpc("get_developer_playtested_test_progress", {
          p_playtest_id: playtestId,
        }),
        supabase.rpc("get_developer_accepted_playtest_feedback", {
          p_playtest_id: playtestId,
        }),
      ]);

    if (
      communityResult.error ||
      playtestedResult.error ||
      independentFeedbackResult.error
    ) {
      setPlaytestResults(null);
      setPlaytestedProgress(null);
      setAcceptedIndependentFeedback([]);
      setResultsError(
        communityResult.error?.message ??
          playtestedResult.error?.message ??
          independentFeedbackResult.error?.message ??
          "Could not load playtest results."
      );
      setResultsLoading(false);
      return;
    }

    setPlaytestResults(
      (communityResult.data ?? null) as CommunityPlaytestResults | null
    );

    const progressRows = (playtestedResult.data ?? []) as PlaytestedTestProgress[];
    setPlaytestedProgress(progressRows[0] ?? null);

    setAcceptedIndependentFeedback(
      (independentFeedbackResult.data ?? []) as AcceptedIndependentFeedback[]
    );

    setResultsLoading(false);
  }

  async function createPlaytest(publish: boolean) {
    clearMessage();

    if (publish && accountHasActivePlaytest) {
      setMessage("Another game already has an active playtest. Close it before publishing a new campaign.");
      setMessageType("error");
      return;
    }

    const validated = validateForm();

    if (validated.error) {
      setMessage(validated.error);
      setMessageType("error");
      return;
    }

    const enteredSteamKeys = steamKeys.slice(0, capacityPolicy?.places ?? 0).map(key => key.trim().toUpperCase()).filter(Boolean);
    if (enteredSteamKeys.some(key => !/^[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(key))) {
      setMessage("Check the Steam keys. Use the standard XXXXX-XXXXX-XXXXX format.");
      setMessageType("error");
      return;
    }
    if (new Set(enteredSteamKeys).size !== enteredSteamKeys.length) {
      setMessage("Each Steam key must be unique.");
      setMessageType("error");
      return;
    }

    if (publish && reciprocityStatus?.enabled && !reciprocityStatus.eligible_to_publish) {
      setMessage("Your next campaign is locked. Tip a tester, complete another developer's playtest and have your feedback accepted, or pay £6.99 for a one-time campaign unlock.");
      setMessageType("error");
      return;
    }
    if (publish && audienceBlocked) { setMessage(audienceAvailability?.key === selectedAudienceKey ? audienceAvailability.message : "Wait for the tester availability check before publishing."); setMessageType("error"); return; }
    if (publish && includesPlaytestedTesters(audience)) {
      if (developerPlan.loading || developerPlan.error || !developerPlan.data || eligibilityLoading || eligibilityError || !eligibility) {
        setMessage("Your launch allowance could not be confirmed. Use Retry allowance before publishing.");
        setMessageType("error");
        return;
      }
      if (!eligibility.tester_hub_eligible) {
        setMessage(eligibility.tester_hub_reason);
        setMessageType("error");
        return;
      }
    }

    if(!capacityPolicy){setMessage("Capacity rules are unavailable. Enable the reservation migration before creating a campaign.");setMessageType("error");return;}
    setSaving(true);

    const supabase = createClient();
    const rpcArgs = {
      p_imported_game_id: gameSource.importedGameId,
      p_approved_game_id: gameSource.approvedGameId,
      p_submission_id: gameSource.submissionId,
      p_access_link: validated.accessLink,
      p_access_type: accessType,
      p_instructions: validated.instructions,
      p_focus_areas: focusAreas,
      p_audience: audience,
      p_target_testers: capacityPolicy?.places ?? 0,
      p_minimum_rank: 0, p_testing_genre: testingGenre || null, p_genre_restricted: false,
      p_estimated_minutes: validated.minutes,
      p_release_label: validated.releaseLabel === "" ? null : validated.releaseLabel,
      p_publish: publish,
      p_tester_tip_budget_available: testerTipBudgetAvailable,
    };
    const steamKeysToSave = enteredSteamKeys;
    const { data: createdId, error } = steamKeysToSave.length
      ? await supabase.rpc("create_community_playtest_with_steam_keys", { ...rpcArgs, p_steam_keys: steamKeysToSave })
      : await supabase.rpc("create_community_playtest", rpcArgs);

    if (error) {
      setMessage(error.message);
      setMessageType("error");
      setSaving(false);
      return;
    }


    setSaving(false);
    setOpen(false);
    resetNewPlaytestForm();
    await developerPlan.refresh();
    await refreshReciprocityStatus();
    router.refresh();
  }

  async function refreshSteamKeySlots() {
    if (!existingPlaytest) return;
    const { data, error } = await createClient().rpc(
      "get_my_steam_campaign_key_slots",
      { p_playtest_id: existingPlaytest.id }
    );
    if (error) throw new Error(error.message);
    setSteamKeySlots((Array.isArray(data) ? data : []) as SteamCampaignKeySlot[]);
  }

  async function saveSteamCampaignKey(slotNumber: number) {
    if (!existingPlaytest || steamKeySavingSlot !== null) return;
    const slot = steamKeySlots.find(item => item.slot_number === slotNumber);
    if (slot?.replace_available_at && Date.parse(slot.replace_available_at) > Date.now()) {
      setSteamKeyManagementNotice(`This key can be replaced or removed again after ${formatSteamKeyCooldown(slot.replace_available_at)}.`);
      return;
    }
    const value = (steamKeyDrafts[slotNumber] ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(value)) {
      setSteamKeyManagementNotice("Enter a valid key in XXXXX-XXXXX-XXXXX format.");
      return;
    }

    setSteamKeySavingSlot(slotNumber);
    setSteamKeyManagementNotice("");
    setSteamKeySlotsError("");
    try {
      const { error } = await createClient().rpc("update_my_steam_campaign_key", {
        p_playtest_id: existingPlaytest.id,
        p_slot_number: slotNumber,
        p_key: value,
      });
      if (error) throw new Error(error.message);
      setSteamKeyDrafts(current => {
        const next = { ...current };
        delete next[slotNumber];
        return next;
      });
      await refreshSteamKeySlots();
      setSteamKeyManagementNotice(`Tester key ${slotNumber} saved. It remains private until allocated to a tester.`);
    } catch (error) {
      setSteamKeyManagementNotice(error instanceof Error ? error.message : "Steam key could not be saved. Refresh and check its status.");
    } finally {
      setSteamKeySavingSlot(null);
    }
  }

  async function removeSteamCampaignKey(slotNumber: number) {
    if (!existingPlaytest || steamKeySavingSlot !== null) return;
    const slot = steamKeySlots.find(item => item.slot_number === slotNumber);
    if (slot?.replace_available_at && Date.parse(slot.replace_available_at) > Date.now()) {
      setSteamKeyManagementNotice(`This key can be replaced or removed again after ${formatSteamKeyCooldown(slot.replace_available_at)}.`);
      return;
    }
    setSteamKeySavingSlot(slotNumber);
    setSteamKeyManagementNotice("");
    setSteamKeySlotsError("");
    try {
      const { error } = await createClient().rpc("update_my_steam_campaign_key", {
        p_playtest_id: existingPlaytest.id,
        p_slot_number: slotNumber,
        p_key: null,
      });
      if (error) throw new Error(error.message);
      await refreshSteamKeySlots();
      setSteamKeyManagementNotice(`Tester key ${slotNumber} removed. The slot is available for a new key.`);
    } catch (error) {
      setSteamKeyManagementNotice(error instanceof Error ? error.message : "Steam key could not be removed. Refresh and check its status.");
    } finally {
      setSteamKeySavingSlot(null);
    }
  }

  async function updatePlaytest(status: PlaytestStatus) {
    if (status === "open" && existingPlaytest?.status === "draft" && reciprocityStatus?.enabled && !reciprocityStatus.eligible_to_publish) {
      setMessage("Your next campaign is locked. Tip a tester, complete another developer's playtest and have your feedback accepted, or pay £6.99 for a one-time campaign unlock.");
      setMessageType("error");
      return;
    }
    if (status === "open" && audienceBlocked) { setMessage(audienceAvailability?.key === selectedAudienceKey ? audienceAvailability.message : "Wait for the tester availability check before publishing."); setMessageType("error"); return; }
    if (existingPlaytest && settingsCampaignId !== existingPlaytest.id) { setMessage(settingsError || "Wait for campaign eligibility settings to load before saving."); setMessageType("error"); return; }
    if (!existingPlaytest) {
      return;
    }

    clearMessage();

    // Closing a round must never be blocked by launch-only validation
    // (for example, a Free-plan estimated-time limit). Preserve the saved
    // build details and update only the round status when closing.
    const validated = status === "closed"
      ? {
          error: "",
          accessLink: existingPlaytest.accessLink,
          instructions: existingPlaytest.instructions,
          releaseLabel: existingPlaytest.releaseLabel ?? "",
          target: existingPlaytest.targetTesters,
          minutes: existingPlaytest.estimatedMinutes,
        }
      : validateForm();

    if (validated.error) {
      setMessage(validated.error);
      setMessageType("error");
      return;
    }

    setSaving(true);

    const supabase = createClient();

    const { error } = await supabase.rpc(
      "update_community_playtest",
      {
        p_playtest_id: existingPlaytest.id,
        p_access_link: validated.accessLink,
        p_access_type: accessType,
        p_instructions: validated.instructions,
        p_focus_areas: focusAreas,
        p_audience: audience,
        p_target_testers: existingPlaytest?.targetTesters ?? 0,
        p_minimum_rank: 0, p_testing_genre: testingGenre || null, p_genre_restricted: false,
        p_estimated_minutes: validated.minutes,
        p_release_label: validated.releaseLabel,
        p_status: status,
        p_tester_tip_budget_available: testerTipBudgetAvailable,
      }
    );

    if (error) {
      setMessage(error.message);
      setMessageType("error");
      setSaving(false);
      return;
    }

    if (existingPlaytest.status === "draft") {
    }

    setSaving(false);
    setEditing(false);
    setMessage(
      status === "closed"
        ? "Playtest closed."
        : status === "paused"
          ? "Playtest paused."
          : status === "open" &&
              existingPlaytest.status === "paused"
            ? "Playtest resumed."
            : status === "open" &&
                existingPlaytest.status === "draft"
              ? "Playtest published."
              : "Playtest updated."
    );
    setMessageType("success");
    await developerPlan.refresh();
    await refreshReciprocityStatus();
    router.refresh();
  }

  function handlePublish(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();
    void createPlaytest(true);
  }

  function handleUpdate(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (!existingPlaytest) {
      return;
    }

    const nextStatus = existingPlaytest.status === "draft" ? "open" : existingPlaytest.status;

    void updatePlaytest(nextStatus);
  }

  function startManaging() {
    clearMessage();

    setSetupExpanded(true);
    setResultsExpanded(false);
    setEditing(true);

    if (existingPlaytest) {
      progressRequestedFor.current = existingPlaytest.id;
      void loadPlaytestResults(existingPlaytest.id);
    }
  }

  function cancelManaging() {
    clearMessage();

    setEditing(false);
  }

  const shareSource={kind:gameSource.importedGameId?'imported' as const:gameSource.approvedGameId?'approved' as const:'submission' as const,id:(gameSource.importedGameId||gameSource.approvedGameId||gameSource.submissionId)!};
  const shareControls=existingPlaytest?.status==='open'&&existingPlaytest.publishedAt?<div className="my-3 flex flex-wrap gap-3">{(['share','traffic'] as const).map(target=><button key={target} type="button" onClick={event=>{if(!openGameTraffic(event.currentTarget,shareSource,existingPlaytest.id,target)){setMessage('Open Traffic & playtest results in My Games.');setMessageType('error');}}} className="rounded-lg border border-white/25 px-3 py-2 text-sm">{target==='share'?'Share':'View traffic & results'}</button>)}</div>:null;
  if (existingPlaytest && editing) {
    return (
      <div className="mt-5 rounded-xl border border-[#77f29b]/20 bg-black/20 p-5 lg:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#77f29b]">
              Manage playtest
            </p>

            <h4 className="mt-2 text-xl font-semibold">{gameTitle}</h4>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${playtestStatusClasses(
                  existingPlaytest.status
                )}`}
              >
                {playtestStatusLabel(existingPlaytest.status, existingPlaytest.completedAt)}
              </span>
              <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-300">
                {playtestedProgress
                  ? `${playtestedProgress.accepted_count} of ${existingPlaytest.targetTesters} accepted, target ${existingPlaytest.targetTesters}`
                  : `Target ${existingPlaytest.targetTesters} accepted tests`}
              </span>
              {playtestedProgress &&
                playtestedProgress.submitted_count > 0 && (
                  <span className="rounded-full border border-amber-300/25 bg-amber-300/[0.06] px-3 py-1.5 text-xs font-medium text-amber-200">
                    Awaiting review or dispute
                  </span>
                )}
            </div>

            <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">
              Manage the current testing round, community sharing and player
              feedback from one place.
            </p>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={cancelManaging}
            className="shrink-0 self-end rounded-lg border border-white/10 px-4 py-2 text-sm text-zinc-300 transition hover:border-white/20 hover:text-white disabled:opacity-50 sm:self-auto"
          >
            Close
          </button>
        </div>

        <CampaignAllowancePanel
          eligibility={eligibility}
          loading={eligibilityLoading}
          error={eligibilityError}
          currentPlaytest={existingPlaytest}
          onRetry={retryAllowance}
        />
        {shareControls}

        <div className="mt-6 grid items-start gap-5">
          <div className="space-y-4">
            <section className="rounded-xl border border-white/10 bg-white/[0.02]">
              <button
                type="button"
                aria-expanded={setupExpanded}
                aria-controls={setupPanelId}
                onClick={() => setSetupExpanded((current) => !current)}
                className="flex w-full items-center justify-between gap-4 p-5 text-left focus-visible:outline-2 focus-visible:outline-emerald-300"
              >
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#77f29b]">
                    Playtest setup
                  </p>
                  <p className="mt-1 text-sm text-zinc-400">
                    Build access, instructions, focus and tester settings.
                  </p>
                </div>

                <DisclosureControl expanded={setupExpanded}/>
              </button>

              {setupExpanded && (
                <div id={setupPanelId} className="border-t border-white/10 p-5">
              <CampaignAudienceAvailabilityCheck genre={testingGenre} onAvailability={setAudienceAvailability} enabled={testerHubSelected} />
                  <fieldset className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
  <legend className="px-1 text-sm font-semibold text-zinc-100">Do you have a small budget available to tip testers for particularly useful feedback?</legend>
  <p className="mt-1 text-xs leading-5 text-zinc-400">Tipping is optional. This lets testers know whether you may be able to reward especially helpful feedback for this campaign.</p>
  <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:gap-6">
    <label className="flex cursor-pointer items-center gap-3 text-sm text-zinc-200"><input type="radio" name="campaignTesterTipBudgetAvailable" value="true" required checked={testerTipBudgetAvailable === true} onChange={() => setTesterTipBudgetAvailable(true)} className="h-4 w-4 accent-[#77f29b]" />Yes, I may tip testers</label>
    <label className="flex cursor-pointer items-center gap-3 text-sm text-zinc-200"><input type="radio" name="campaignTesterTipBudgetAvailable" value="false" required checked={testerTipBudgetAvailable === false} onChange={() => setTesterTipBudgetAvailable(false)} className="h-4 w-4 accent-[#77f29b]" />No, I don&apos;t currently have a tip budget</label>
  </div>
</fieldset>
                <form
                  className="mt-5 space-y-6 border-t border-white/10 pt-5"
                  onSubmit={handleUpdate}
                >
                  <label className="block">
                    <span className="text-sm font-medium text-zinc-200">
                      How will testers access this build?
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-zinc-500">
                      This controls the action testers see when they start testing.
                    </span>
                    <select
                      value={accessType}
                      disabled={buildLocked}
                      onChange={(event) =>
                        setAccessType(event.target.value as PlaytestAccessType)
                      }
                      className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <option value="steam_demo">Steam demo</option>
                      <option value="steam_game">Steam game</option>
                      <option value="browser_game">Browser game</option>
                      <option value="download_build">Downloadable build</option>
                      <option value="other">Other external access</option>
                    </select>
                  </label>

                  {(accessType === "steam_demo" || accessType === "steam_game") && (
                    <section className="space-y-3 rounded-xl border border-[#77f29b]/20 bg-[#77f29b]/[0.035] p-4">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-100">Steam access keys</h3>
                        <p className="mt-1 text-xs leading-5 text-zinc-400">
                          Stored keys are never displayed here. Adding a key to an empty slot for the first time is unrestricted.
                          Each slot allows two successful changes within 24 hours. Reaching that limit starts an escalating cooldown: 1, 2, 5, 10, then 24 hours maximum.
                          Once a tester starts and receives a key, that slot is locked permanently.
                        </p>
                      </div>

                      {steamKeySlotsLoading && (
                        <p role="status" className="text-sm text-zinc-400">Checking key slots...</p>
                      )}
                      {steamKeySlotsError && (
                        <p role="alert" className="rounded-lg border border-amber-300/25 p-3 text-sm text-amber-100">
                          {steamKeySlotsError}
                        </p>
                      )}

                      {!steamKeySlotsLoading && !steamKeySlotsError && steamKeySlots.map(slot => {
                        const replacementCooldownActive = Boolean(
                          slot.replace_available_at &&
                          Date.parse(slot.replace_available_at) > Date.now()
                        );
                        const replacementCooldownLabel = replacementCooldownActive && slot.replace_available_at
                          ? formatSteamKeyCooldown(slot.replace_available_at)
                          : "";
                        return (
                        <div key={slot.slot_number} className="grid min-w-0 gap-3 rounded-lg border border-white/10 bg-black/20 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-zinc-100">Tester key {slot.slot_number}</span>
                              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${slot.assigned ? "border-amber-300/30 bg-amber-300/10 text-amber-200" : "border-white/15 bg-white/[0.04] text-zinc-300"}`}>
                                {slot.assigned
                                  ? (slot.revealed ? "Assigned · shown to tester" : "Assigned · not yet shown")
                                  : replacementCooldownActive
                                    ? `${slot.cooldown_hours ?? 1}-hour cooldown`
                                    : slot.has_key ? "Key stored · editable" : "Empty · editable"}
                              </span>
                            </div>
                            {slot.assigned ? (
                              <p className="mt-1 text-xs text-zinc-500">This key has been assigned to a tester and shown in their Playtested account. It is now locked.</p>
                            ) : (
                              <>
                                {replacementCooldownActive && (
                                  <p className="mt-1 text-xs text-amber-200" id={`steam-key-slot-${slot.slot_number}-cooldown`}>
                                    This slot is in its {slot.cooldown_hours ?? 1}-hour cooldown. You can add, replace or remove a key again after {replacementCooldownLabel}. The cooldown increases on each limit hit, up to 24 hours.
                                  </p>
                                )}
                              <input
                                type="text"
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={17}
                                value={steamKeyDrafts[slot.slot_number] ?? ""}
                                onChange={event => setSteamKeyDrafts(current => ({
                                  ...current,
                                  [slot.slot_number]: formatSteamKeyDraft(event.target.value),
                                }))}
                                placeholder={slot.has_key ? "Enter replacement key" : "XXXXX-XXXXX-XXXXX"}
                                aria-label={`New value for tester key ${slot.slot_number}`}
                                aria-describedby={replacementCooldownActive ? `steam-key-slot-${slot.slot_number}-cooldown` : undefined}
                                className="mt-2 block w-full min-w-0 rounded-lg border border-white/10 bg-[#111412] px-3 py-2.5 font-mono text-sm tracking-wide text-white outline-none focus:border-[#77f29b]"
                              />
                              </>
                            )}
                          </div>

                          {!slot.assigned && (
                            <div className="flex flex-wrap items-center gap-2 sm:pb-0">
                              <button
                                type="button"
                                disabled={steamKeySavingSlot !== null || replacementCooldownActive || !isCompleteSteamKey(steamKeyDrafts[slot.slot_number] ?? "")}
                                onClick={() => void saveSteamCampaignKey(slot.slot_number)}
                                className="min-h-10 whitespace-nowrap rounded-lg bg-[#77f29b] px-3 py-2 text-xs font-semibold text-[#071009] disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {steamKeySavingSlot === slot.slot_number ? "Saving..." : slot.has_key ? "Replace key" : "Save key"}
                              </button>
                              {slot.has_key && (
                                <button
                                  type="button"
                                  disabled={steamKeySavingSlot !== null || replacementCooldownActive}
                                  onClick={() => void removeSteamCampaignKey(slot.slot_number)}
                                  className="min-h-10 whitespace-nowrap rounded-lg border border-red-300/20 px-3 py-2 text-xs font-semibold text-red-200 disabled:opacity-40"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        );
                      })}

                      {steamKeyManagementNotice && (
                        <p role="status" className="text-sm text-zinc-300">{steamKeyManagementNotice}</p>
                      )}
                    </section>
                  )}

                  <label className="block">
                    <span className="text-sm font-medium text-zinc-200">
                      Tester access link
                    </span>

                    <span className="mt-1 block text-xs leading-5 text-zinc-500">
                      The exact page or download location testers should use for this round.
                      Do not replace it with a materially different build once results have
                      been collected. Start a new playtest for a new release instead.
                    </span>

                    <input
                      type="url"
                      required
                      value={accessLink}
                      disabled={buildLocked}
                      onChange={(event) => setAccessLink(event.target.value)}
                      placeholder="https://..."
                      className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b] disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </label>

                  <label className="block">
                    <span className="text-sm font-medium text-zinc-200">
                      Testing instructions
                    </span>

                    <span className="mt-1 block text-xs leading-5 text-zinc-500">
                      Explain what testers should play and anything they need
                      to know.
                    </span>

                    <textarea
                      required
                      minLength={30}
                      maxLength={1000}
                      rows={4}
                      aria-describedby="playtest-instructions-count"
                      value={instructions}
                      onChange={(event) => setInstructions(event.target.value)}
                      placeholder="For this test, please play through the opening section and focus on how clear the controls and objectives feel."
                      className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b]"
                    />
                    <span id="playtest-instructions-count" className={`mt-1 block text-right text-xs tabular-nums ${instructions.trim().length < 30 ? "text-amber-300" : "text-zinc-400"}`}>{instructions.length} / 1,000 characters · minimum 30</span>
                  </label>

                  <div>
                    <p className="text-sm font-medium text-zinc-200">
                      What should testers focus on?
                    </p>

                    <p className="mt-1 text-xs text-zinc-500">
                      Select as many areas as you need.
                    </p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      {focusOptions.map((area) => {
                        const selected = focusAreas.includes(area);

                        return (
                          <button
                            key={area}
                            type="button"
                            onClick={() => toggleFocusArea(area)}
                            className={`rounded-full border px-3 py-2 text-xs font-medium transition ${
                              selected
                                ? "border-[#77f29b]/40 bg-[#77f29b]/10 text-[#77f29b]"
                                : "border-white/10 text-zinc-400 hover:border-white/20 hover:text-white"
                            }`}
                          >
                            {area}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <p className="text-sm font-medium text-zinc-200">
                      Testing audience
                    </p>

                    <p className="mt-1 text-xs leading-5 text-zinc-500">
                      Choose independent Playtested testers, your own community,
                      or both.
                    </p>

                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() =>
                          setAudience(
                            includesPlaytestedTesters(audience)
                              ? audience === "both"
                                ? "own_community"
                                : "own_community"
                              : "both"
                          )
                        }
                        className={`rounded-lg border p-4 text-left transition ${
                          includesPlaytestedTesters(audience)
                            ? "border-[#77f29b]/40 bg-[#77f29b]/[0.07]"
                            : "border-white/10 bg-white/[0.02] hover:border-white/20"
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <span
                            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs ${
                              includesPlaytestedTesters(audience)
                                ? "border-[#77f29b] bg-[#77f29b] text-black"
                                : "border-white/20 text-transparent"
                            }`}
                          >
                            ✓
                          </span>

                          <div>
                            <p className="text-sm font-semibold text-zinc-100">
                              Playtested testers
                            </p>
                            <p className="mt-1 text-xs leading-5 text-zinc-500">
                              Available in Tester Hub.
                            </p>
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setAudience(
                            includesOwnCommunity(audience)
                              ? audience === "both"
                                ? "playtested_testers"
                                : "playtested_testers"
                              : "both"
                          )
                        }
                        className={`rounded-lg border p-4 text-left transition ${
                          includesOwnCommunity(audience)
                            ? "border-[#77f29b]/40 bg-[#77f29b]/[0.07]"
                            : "border-white/10 bg-white/[0.02] hover:border-white/20"
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <span
                            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs ${
                              includesOwnCommunity(audience)
                                ? "border-[#77f29b] bg-[#77f29b] text-black"
                                : "border-white/20 text-transparent"
                            }`}
                          >
                            ✓
                          </span>

                          <div>
                            <p className="text-sm font-semibold text-zinc-100">
                              My own community
                            </p>
                            <p className="mt-1 text-xs leading-5 text-zinc-500">
                              Invite players with the share link.
                            </p>
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>

                  {includesPlaytestedTesters(audience) && (
                    <label className="block">
                      <span className="text-sm font-medium text-zinc-200">
                        {existingPlaytest?.targetTesters ?? capacityPolicy?.places ?? "Checking"} Tester Hub places
                      </span>

                      <span className="mt-1 block text-xs leading-5 text-zinc-500">
                        Community responses are counted separately.
                      </span>

                      <PlacesRules/>
                    </label>
                  )}

                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-sm font-medium text-zinc-200">
                        Estimated test time
                      </span>

                      <DurationPicker
                        value={estimatedMinutes}
                        onChange={setRawEstimatedMinutes}
                        isPro={developerPlan.data?.plan === "pro"}
                        className="mt-2"
                      />
                    </label>

                    <label className="block">
                      <span className="text-sm font-medium text-zinc-200">
                        Build / release label
                      </span>

                      <input
                        type="text"
                        maxLength={RELEASE_LABEL_MAX_LENGTH}
                        value={releaseLabel}
                        disabled={buildLocked}
                        onChange={(event) =>
                          setReleaseLabel(event.target.value)
                        }
                        placeholder="Demo 0.3"
                        className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b] disabled:cursor-not-allowed disabled:opacity-60"
                      />
              <span className="mt-1 block text-right text-xs text-zinc-500">
                {releaseLabel.length}/{RELEASE_LABEL_MAX_LENGTH}
              </span>
                    </label>
                  </div>

                  {buildLocked && (
                    <div className="rounded-lg border border-amber-300/25 bg-amber-300/[0.06] p-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full border border-amber-300/25 bg-amber-300/[0.08] px-2.5 py-1 text-xs font-semibold uppercase tracking-[0.12em] text-amber-200">
                          Build locked
                        </span>
                        <span className="text-xs text-zinc-500">
                          Accepted tester evidence has been collected
                        </span>
                      </div>
                      <p className="mt-2 text-sm leading-6 text-zinc-300">
                        The access method, build link and release label are now fixed for this round so its feedback always remains tied to the exact build testers played. Instructions, focus areas and other management settings can still be updated.
                      </p>
                    </div>
                  )}

                  {message && (
                    <div
                      role={messageType === "error" ? "alert" : "status"}
                      className={`rounded-lg border p-4 text-sm ${
                        messageType === "error"
                          ? "border-red-400/40 bg-red-400/10 text-red-200"
                          : "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#b9f9ca]"
                      }`}
                    >
                      {message}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-3 border-t border-white/10 pt-5">
                    <button
                      type="submit"
                      disabled={saving || audienceBlocked}
                      className="rounded-lg bg-[#77f29b] px-5 py-3 text-sm font-semibold text-[#09100b] transition hover:bg-[#9af8b4] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {saving
                        ? "Saving..."
                        : existingPlaytest.status === "draft"
                          ? "Publish playtest"
                          : "Save changes"}
                    </button>

                    {existingPlaytest.status === "open" && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void updatePlaytest("paused")}
                        className="rounded-lg border border-sky-300/20 px-5 py-3 text-sm font-semibold text-sky-200 transition hover:border-sky-300/40 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Pause playtest
                      </button>
                    )}

                    {existingPlaytest.status === "paused" && (
                      <button
                        type="button"
                        disabled={saving || audienceBlocked}
                        onClick={() => void updatePlaytest("open")}
                        className="rounded-lg border border-[#77f29b]/25 px-5 py-3 text-sm font-semibold text-[#77f29b] transition hover:border-[#77f29b]/50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Resume playtest
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        if (
                          window.confirm(
                            "Close this playtest? Existing results will be preserved, but new testers will no longer be able to join."
                          )
                        ) {
                          void updatePlaytest("closed");
                        }
                      }}
                      className="rounded-lg border border-red-400/20 px-5 py-3 text-sm font-semibold text-red-300 transition hover:border-red-400/40 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Close playtest
                    </button>
                  </div>
                </form>
                </div>
              )}
            </section>


          </div>

          <section className="rounded-xl border border-white/10 bg-white/[0.02]">
            <button
              type="button"
              onClick={() => setResultsExpanded((current) => !current)}
              data-results-toggle
              aria-expanded={resultsExpanded}
              aria-controls={resultsPanelId}
              className="flex w-full items-center justify-between gap-4 p-5 text-left focus-visible:outline-2 focus-visible:outline-emerald-300"
            >
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#77f29b]">
                  Playtest results
                </p>
                <p className="mt-1 text-sm text-zinc-400">
                  Feedback, scores and individual responses for each tested build.
                </p>
              </div>

              <DisclosureControl expanded={resultsExpanded}/>
            </button>


              <div id={resultsPanelId} hidden={!resultsExpanded} className="border-t border-white/10 p-5">
                <BuildResultsPanel
                  sharedMember={sharedMember} gameTitle={gameTitle} developerName={developerName}
                  currentPlaytest={existingPlaytest}
          playtests={[existingPlaytest, ...historicalPlaytests]}
                />
              </div>
          </section>
        </div>
      </div>
    );
  }

  if (!open && existingPlaytest) {
    return (
      <div className="mt-5 rounded-xl border border-white/10 bg-black/20 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${playtestStatusClasses(
                  existingPlaytest.status
                )}`}
              >
                {existingPlaytest.status === "open" && (
                  <span className="mr-1.5">●</span>
                )}

                {playtestStatusLabel(existingPlaytest.status, existingPlaytest.completedAt)}
              </span>

              {existingPlaytest.releaseLabel && (
                <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-zinc-300">
                  {existingPlaytest.releaseLabel}
                </span>
              )}
            </div>

            <h4 className="mt-4 text-lg font-semibold text-zinc-100">
              {existingPlaytest.status === "open"
                ? "Players can test this game"
                : existingPlaytest.status === "draft"
                  ? "Playtest setup in progress"
                  : existingPlaytest.status === "paused"
                    ? "This playtest is paused"
                    : "Previous playtest"}
            </h4>

            <p className="mt-2 text-sm leading-6 text-zinc-400">
              {existingPlaytest.status === "open"
                ? "This playtest is published and available to the selected testing audience."
                : existingPlaytest.status === "draft"
                  ? "This playtest has been saved but is not visible to testers yet."
                  : existingPlaytest.status === "paused"
                    ? "This playtest is currently unavailable to new testers."
                    : "This playtest has finished and is no longer accepting new testers."}
            </p>
          </div>

          {existingPlaytest.status !== "closed" && (
            <button
              type="button"
              onClick={startManaging}
              className="rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-zinc-200 transition hover:border-[#77f29b]/40 hover:text-[#77f29b]"
            >
              Manage playtest
            </button>
          )}
        </div>

        {existingPlaytest.status === "closed" && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.025] p-3">
            <div>
              <p className="text-sm font-semibold text-zinc-100">Ready for another playtest?</p>
              {accountHasActivePlaytest && <p className="mt-1 text-xs text-amber-200">You can review the unlock options now, but close your other active playtest before publishing this campaign.</p>}
            </div>
            <button type="button" onClick={() => { resetNewPlaytestForm(); setOpen(true); }} className="rounded-lg bg-[#77f29b] px-4 py-2.5 text-sm font-semibold text-[#09100b] transition hover:bg-[#9af8b4]">Start another playtest</button>
            {reciprocityStatus?.enabled && reciprocityStatus.available_unlock_count > 0 && <p className="basis-full text-xs text-violet-200">One additional campaign is unlocked by your community activity.</p>}
          </div>
        )}
        <CampaignAllowancePanel
          eligibility={eligibility}
          loading={eligibilityLoading}
          error={eligibilityError}
          currentPlaytest={existingPlaytest}
          onRetry={retryAllowance}
        />
        {shareControls}

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-white/10 bg-white/[0.025] p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              {includesPlaytestedTesters(existingPlaytest.audience)
                ? "Tester Hub capacity"
                : "Target"}
            </p>

            <p className="mt-2 text-sm font-medium text-zinc-200">
              {includesPlaytestedTesters(existingPlaytest.audience)
                ? `${existingPlaytest.targetTesters} Tester Hub places`
                : "Community testers"}
            </p>
          </div>

          <div className="rounded-lg border border-white/10 bg-white/[0.025] p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Test time
            </p>

            <p className="mt-2 text-sm font-medium text-zinc-200">
              {existingPlaytest.estimatedMinutes
                ? `~${existingPlaytest.estimatedMinutes} minutes`
                : "Not specified"}
            </p>
          </div>

          <div className="rounded-lg border border-white/10 bg-white/[0.025] p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Audience
            </p>

            <p className="mt-2 text-sm font-medium text-zinc-200">
              {audienceLabel(existingPlaytest.audience)}
            </p>
          </div>
        </div>





        {message && (
          <div
            role={
              messageType === "error" ? "alert" : "status"
            }
            className={`mt-5 rounded-lg border p-4 text-sm ${
              messageType === "error"
                ? "border-red-400/40 bg-red-400/10 text-red-200"
                : "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#b9f9ca]"
            }`}
          >
            {message}
          </div>
        )}

        <div className="mt-6 border-t border-white/10 pt-6">
          <BuildResultsPanel
            sharedMember={sharedMember} gameTitle={gameTitle} developerName={developerName}
                  currentPlaytest={existingPlaytest}
          playtests={[existingPlaytest, ...historicalPlaytests]}
          />
        </div>

        {existingPlaytest.status === "closed" && (
          <div className="mt-5 border-t border-white/10 pt-5">
            {developerPlan.loading ? <p className="text-sm text-zinc-400">Checking your next campaign allowance…</p> : developerPlan.data && developerPlan.data.rounds_used >= developerPlan.data.launch_limit ? (
              <div className="rounded-lg border border-amber-300/20 bg-amber-300/[0.04] p-4">
                <p className="font-semibold text-zinc-100">Get more playtests</p>
                <p className="mt-2 text-sm text-zinc-300">You&apos;ve used your {developerPlan.data.plan === "free" ? "free" : "Pro"} campaign allowance for this rolling 30-day period. Your completed feedback stays available.</p>
                {developerPlan.data.next_at && <p className="mt-2 text-sm text-zinc-400">Next included campaign: {new Date(developerPlan.data.next_at).toLocaleString("en-GB")}.</p>}
                <p className="mt-3 text-sm text-zinc-400">Pro upgrades and additional campaign purchases are coming soon; no payment will be taken here.</p>
                <button type="button" onClick={() => void developerPlan.refresh()} className="mt-3 rounded-lg border border-white/20 px-4 py-2 text-sm font-semibold text-zinc-100 hover:border-emerald-300/50">Refresh allowance</button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    );
  }

  if (!open) {
    return (
      <div className="mt-5 rounded-xl border border-dashed border-white/15 bg-black/10 p-5">
        <p className="font-semibold text-zinc-200">
          No active playtest
        </p>

        <p className="mt-2 text-sm leading-6 text-zinc-400">
          Start a playtest to collect structured feedback from
          players about this game.
        </p>

        {accountHasActivePlaytest && <p className="mt-3 text-sm text-amber-200">Another game already has an active playtest. Close it before starting a new one.</p>}
        <button
          type="button"
          disabled={accountHasActivePlaytest}
          onClick={() => {
            resetNewPlaytestForm();
            setOpen(true);
          }}
          className="mt-4 rounded-lg bg-[#77f29b] px-4 py-2.5 text-sm font-semibold text-[#09100b] transition hover:bg-[#9af8b4] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Start playtest
        </button>
      </div>
    );
  }

  return (
    <div className="mt-5 rounded-xl border border-[#77f29b]/20 bg-black/20 p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#77f29b]">
            New playtest
          </p>

          <h4 className="mt-2 text-lg font-semibold">
            Start testing {gameTitle}
          </h4>

          <p className="mt-2 text-sm leading-6 text-zinc-400">
            Give testers access to the game and tell them what you
            want feedback on.
          </p>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => setOpen(false)}
          className="shrink-0 self-end rounded-lg border border-white/10 px-4 py-2 text-sm text-zinc-400 transition hover:border-white/20 hover:text-white disabled:opacity-50 sm:self-auto"
        >
          Close
        </button>
      </div>

      <form
        className="mt-6 space-y-6"
        onSubmit={handlePublish}
      >
        {unlockReturnMessage && <div role="status" className="rounded-xl border border-emerald-300/30 bg-emerald-300/[0.08] p-4 text-sm text-emerald-100">{unlockReturnMessage}</div>}
        <CampaignAllowancePanel
          eligibility={eligibility}
          loading={eligibilityLoading}
          error={eligibilityError}
          currentPlaytest={existingPlaytest}
          onRetry={retryAllowance}
        />
        {reciprocityPanel}
        {shareControls}

        <label className="block">
          <span className="text-sm font-medium text-zinc-200">
            How will testers access this build?
          </span>
          <span className="mt-1 block text-xs leading-5 text-zinc-500">
            Choose the access method so Playtested can show testers the right action.
          </span>
          <select
            value={accessType}
            onChange={(event) => {
              const nextType = event.target.value as PlaytestAccessType;
              setAccessType(nextType);
              if (nextType !== "steam_demo" && nextType !== "steam_game") setSteamKeys([]);
            }}
            className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b]"
          >
            <option value="steam_demo">Steam demo</option>
            <option value="steam_game">Steam game</option>
            <option value="browser_game">Browser game</option>
            <option value="download_build">Downloadable build</option>
            <option value="other">Other external access</option>
          </select>
        </label>

        {(accessType === "steam_demo" || accessType === "steam_game") && (
          <section className="space-y-3 rounded-xl border border-[#77f29b]/20 bg-[#77f29b]/[0.035] p-4">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Steam access keys <span className="font-normal text-zinc-400">(optional)</span></h3>
              <p className="mt-1 text-xs leading-5 text-zinc-400">Add one key for each tester place you want to provide. A key is assigned privately when an accepted tester selects Start testing. Leave fields blank if you want testers to use normal Steam access.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {Array.from({ length: Math.max(1, capacityPolicy?.places ?? 3) }, (_, index) => (
                <label key={index} className="block text-sm text-zinc-300">
                  <span>Tester key {index + 1}</span>
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={17}
                    value={steamKeys[index] ?? ""}
                    onChange={event => setSteamKeys(current => {
                      const next = [...current];
                      next[index] = formatSteamKeyDraft(event.target.value);
                      return next;
                    })}
                    placeholder="XXXXX-XXXXX-XXXXX"
                    className="mt-1 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 font-mono text-sm tracking-wide text-white outline-none focus:border-[#77f29b]"
                  />
                </label>
              ))}
            </div>
            <p className="text-xs text-zinc-500">Keys are stored privately and are not shown on the public game listing. Each key can only be allocated to one tester.</p>
          </section>
        )}

        <label className="block">
          <span className="text-sm font-medium text-zinc-200">
            Tester access link
          </span>

          <span className="mt-1 block text-xs leading-5 text-zinc-500">
            Paste the exact Steam page, browser game, private build or download
            location testers should use for this playtest round.
          </span>

          <input
            type="url"
            required
            value={accessLink}
            onChange={(event) =>
              setAccessLink(event.target.value)
            }
            placeholder="https://..."
            className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b]"
          />
        </label>

        <label className="block">
          <span className="text-sm font-medium text-zinc-200">
            Testing instructions
          </span>

          <span className="mt-1 block text-xs leading-5 text-zinc-500">
            Explain what testers should play and anything they need
            to know.
          </span>

          <textarea
            required
            minLength={20}
            maxLength={5000}
            rows={5}
            value={instructions}
            onChange={(event) =>
              setInstructions(event.target.value)
            }
            placeholder="For this test, please play through the opening section and focus on how clear the controls and objectives feel."
            className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b]"
          />
        </label>

        <div>
          <p className="text-sm font-medium text-zinc-200">
            What should testers focus on?
          </p>

          <p className="mt-1 text-xs text-zinc-500">
            Select as many areas as you need.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {focusOptions.map((area) => {
              const selected = focusAreas.includes(area);

              return (
                <button
                  key={area}
                  type="button"
                  onClick={() => toggleFocusArea(area)}
                  className={`rounded-full border px-3 py-2 text-xs font-medium transition ${
                    selected
                      ? "border-[#77f29b]/40 bg-[#77f29b]/10 text-[#77f29b]"
                      : "border-white/10 text-zinc-400 hover:border-white/20 hover:text-white"
                  }`}
                >
                  {area}
                </button>
              );
            })}
          </div>
        </div>

        <label className="block">
          <span className="text-sm font-medium text-zinc-200">
            Testing audience
          </span>

          <select
            value={audience}
            onChange={(event) =>
              setAudience(
                event.target.value as PlaytestAudience
              )
            }
            className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b]"
          >
            <option value="playtested_testers">
              Playtested testers
            </option>

            <option value="own_community">
              My own community
            </option>

            <option value="both">
              Playtested testers + my community
            </option>
          </select>
        </label>

        <CampaignAudienceAvailabilityCheck genre={testingGenre} onAvailability={setAudienceAvailability} enabled={testerHubSelected} />
        <fieldset className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
  <legend className="px-1 text-sm font-semibold text-zinc-100">Do you have a small budget available to tip testers for particularly useful feedback?</legend>
  <p className="mt-1 text-xs leading-5 text-zinc-400">Tipping is optional. This lets testers know whether you may be able to reward especially helpful feedback for this campaign.</p>
  <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:gap-6">
    <label className="flex cursor-pointer items-center gap-3 text-sm text-zinc-200"><input type="radio" name="campaignTesterTipBudgetAvailable" value="true" required checked={testerTipBudgetAvailable === true} onChange={() => setTesterTipBudgetAvailable(true)} className="h-4 w-4 accent-[#77f29b]" />Yes, I may tip testers</label>
    <label className="flex cursor-pointer items-center gap-3 text-sm text-zinc-200"><input type="radio" name="campaignTesterTipBudgetAvailable" value="false" required checked={testerTipBudgetAvailable === false} onChange={() => setTesterTipBudgetAvailable(false)} className="h-4 w-4 accent-[#77f29b]" />No, I don&apos;t currently have a tip budget</label>
  </div>
</fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          {includesPlaytestedTesters(audience) && (<label className="block">
            <span className="text-sm font-medium text-zinc-200">
              {capacityPolicy?.places ?? "Checking"} Tester Hub places
            </span>

            {developerPlan.data?.plan === "pro" && <PlacesRules/>}
          </label>)}

          <label className="block">
            <span className="text-sm font-medium text-zinc-200">
              Estimated test time
            </span>

            <DurationPicker
              value={estimatedMinutes}
              onChange={setRawEstimatedMinutes}
              isPro={developerPlan.data?.plan === "pro"}
              className="mt-2"
            />
          </label>
        </div>

        <label className="block">
          <span className="text-sm font-medium text-zinc-200">
            Build / release label
          </span>

          <span className="mt-1 block text-xs leading-5 text-zinc-500">
            Optional. For example: Demo 0.3, Alpha 2 or October
            build.
          </span>

          <input
            type="text"
            maxLength={RELEASE_LABEL_MAX_LENGTH}
            value={releaseLabel}
            onChange={(event) =>
              setReleaseLabel(event.target.value)
            }
            placeholder="Demo 0.3"
            className="mt-2 w-full rounded-lg border border-white/10 bg-[#111412] px-3 py-3 text-sm text-white outline-none focus:border-[#77f29b]"
          />
              <span className="mt-1 block text-right text-xs text-zinc-500">
                {releaseLabel.length}/{RELEASE_LABEL_MAX_LENGTH}
              </span>
        </label>

        {message && (
          <div
            role={
              messageType === "error" ? "alert" : "status"
            }
            className={`rounded-lg border p-4 text-sm ${
              messageType === "error"
                ? "border-red-400/40 bg-red-400/10 text-red-200"
                : "border-[#77f29b]/30 bg-[#77f29b]/10 text-[#b9f9ca]"
            }`}
          >
            {message}
          </div>
        )}

        <div className="flex flex-wrap gap-3 border-t border-white/10 pt-5">
          <button
            type="submit"
            disabled={saving || testerHubBlocked || audienceBlocked}
            className="rounded-lg bg-[#77f29b] px-5 py-3 text-sm font-semibold text-[#09100b] transition hover:bg-[#9af8b4] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Publishing..." : "Publish playtest"}
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => void createPlaytest(false)}
            className="rounded-lg border border-white/15 px-5 py-3 text-sm font-semibold text-zinc-300 transition hover:border-white/30 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save draft"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => setOpen(false)}
            className="px-4 py-3 text-sm text-zinc-400 transition hover:text-white disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}