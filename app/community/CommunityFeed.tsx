
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "@/app/components/SiteHeader";
import { createClient } from "@/lib/supabase";
import { CommunityFeedReactionBar, CommunityFeedReactionsProvider } from "@/app/components/CommunityFeedReactions";

function hasSuspiciousSpecialCharacters(value: string) {
  return /\\(?:n|r|t|u[0-9a-f]{4}|x[0-9a-f]{2})/i.test(value) ||
    /[^\p{L}\p{N}\s]{4,}/u.test(value) ||
    /([^\p{L}\p{N}\s])\1{2,}/u.test(value) ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}

const SPECIAL_CHARACTER_HELP =
  "Please remove grouped special characters or escaped formatting (for example, literal backslash-n sequences) and use normal line breaks instead.";

type Post = {
  id: number;
  community: string;
  category: string;
  author: string;
  isOwner: boolean;
  time: string;
  title: string;
  body: string;
  votes: number;
  comments: number;
  tag: string;
  canEdit: boolean;
  editedAt: string | null;
};

type DatabasePost = {
  id: number;
  user_id: string | null;
  community: string;
  title: string;
  body: string;
  created_at: string;
  edited_at: string | null;
};

function formatTime(dateString: string) {
  const date = new Date(dateString);
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));

  if (!Number.isFinite(date.getTime())) return "";
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  if (seconds < 2592000) return `${Math.floor(seconds / 604800)}w ago`;
  if (seconds < 31536000) return `${Math.floor(seconds / 2592000)}mo ago`;

  return `${Math.floor(seconds / 31536000)}y ago`;
}

export default function CommunityPage() {
  const router = useRouter();

  const [posts, setPosts] = useState<Post[]>([]);
  const [hasMorePosts, setHasMorePosts] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageOffset = useRef(0);
  const PAGE_SIZE = 20;
  const [votes, setVotes] = useState<Record<number, number>>({});
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("New");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [userId, setUserId] = useState<string | null>(null);
  const [votingPostId, setVotingPostId] = useState<number | null>(null);

  const voteLock=useRef(false),loadSequence=useRef(0);
  const account=useRef<string|null|undefined>(undefined),accountEpoch=useRef(0),voteRequest=useRef(0);
  const [votesReady,setVotesReady]=useState(false);

  const [showCreatePost, setShowCreatePost] = useState(false);
  const [newCommunity, setNewCommunity] = useState("general");
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [creatingPost, setCreatingPost] = useState(false);
  const [editingPostId, setEditingPostId] = useState<number | null>(null);
  const [editPostTitle, setEditPostTitle] = useState("");
  const [editPostBody, setEditPostBody] = useState("");
  const [savingPostEdit, setSavingPostEdit] = useState(false);

  const loadPosts = useCallback(async (reset = true) => {
    const sequence=++loadSequence.current;
    const pageStart = reset ? 0 : pageOffset.current;
    if (reset) { pageOffset.current = 0; setHasMorePosts(true); setLoading(true); }
    else setLoadingMore(true);
    const epoch=accountEpoch.current;
    if (reset) setVotesReady(false);
    const supabase = createClient();

    try {


      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if(sequence!==loadSequence.current||epoch!==accountEpoch.current)return false;
      if(authError&&authError.name!=="AuthSessionMissingError")throw authError;
      account.current=user?.id??null;
      setUserId(user?.id ?? null);

      const { data: databasePosts, error: postsError } = await supabase
        .from("community_posts")
        .select("id, user_id, community, title, body, created_at, edited_at")
        .order("created_at", { ascending: false })
        .range(pageStart, pageStart + PAGE_SIZE - 1);

      if(sequence!==loadSequence.current)return false;
      if (postsError) throw postsError;

      const rows = (databasePosts ?? []) as DatabasePost[];
      pageOffset.current = pageStart + rows.length;
      setHasMorePosts(rows.length === PAGE_SIZE);

      if (rows.length === 0) {
        if (reset) { setPosts([]); setVotes({}); }
        setError(""); setVotesReady(true);
        return true;
      }

      const postIds = rows.map((post) => post.id);
      const authorIds = [
        ...new Set(
          rows
            .map((post) => post.user_id)
            .filter((id): id is string => Boolean(id))
        ),
      ];

      const [commentsResult, profilesResult, votesResult] = await Promise.all([
        supabase
          .from("community_comments")
          .select("post_id")
          .in("post_id", postIds),

        user && authorIds.length > 0
          ? supabase
              .from("profiles")
              .select("id, display_name")
              .in("id", authorIds)
          : Promise.resolve({ data: [], error: null }),

        supabase
          .from("community_votes")
          .select("post_id, user_id, value").order("id")
          .in("post_id", postIds).range(0,999),
      ]);

      if (commentsResult.error) throw commentsResult.error;
      // Author names are optional: profile privacy must not block public posts.
      if (votesResult.error) throw votesResult.error;

      const voteRows=[...(votesResult.data||[])];
      for(let offset=1000;voteRows.length===offset;offset+=1000){
        const next=await supabase.from("community_votes").select("post_id,user_id,value").order("id").in("post_id",postIds).range(offset,offset+999);
        if(sequence!==loadSequence.current)return false;
        if(next.error)throw next.error;voteRows.push(...(next.data||[]));
        if((next.data?.length||0)<1000)break;
      }
      if(sequence!==loadSequence.current)return false;
      const commentCounts: Record<number, number> = {};

      for (const comment of commentsResult.data ?? []) {
        commentCounts[comment.post_id] =
          (commentCounts[comment.post_id] ?? 0) + 1;
      }

      const authors: Record<string, {name: string; isOwner: boolean}> = {};

      for (const profile of profilesResult.data ?? []) {
        const isOwner = profile.id === "1281af8d-0681-4f06-8cfa-9b045b39e883";
        authors[profile.id] = {
          name: isOwner ? "N" : profile.display_name || "Community member",
          isOwner,
        };
      }

      const scores: Record<number, number> = {};
      const currentVotes: Record<number, number> = {};

      for (const vote of voteRows) {
        scores[vote.post_id] =
          (scores[vote.post_id] ?? 0) + Number(vote.value);

        if (user && vote.user_id === user.id) {
          currentVotes[vote.post_id] = Number(vote.value);
        }
      }

      const loadedPosts: Post[] = rows.map((post) => {
        const community = post.community || "general";

        return {
          id: post.id,
          community,
          category:
            community === "ai-gaming"
              ? "AI Gaming"
              : community === "recommendations"
                ? "Recommendations"
                : community === "reviews"
                  ? "Reviews"
                  : community === "feedback"
                    ? "Feedback"
                    : community === "testing-advice"
                      ? "Testing Advice"
                      : "Discussion",
          author: post.user_id === "1281af8d-0681-4f06-8cfa-9b045b39e883" ? "N" : post.user_id ? authors[post.user_id]?.name || "Community member" : "Community member",
          isOwner: post.user_id === "1281af8d-0681-4f06-8cfa-9b045b39e883",
          time: formatTime(post.created_at),
          title: post.title,
          body: post.body,
          votes: scores[post.id] ?? 0,
          comments: commentCounts[post.id] ?? 0,
          tag: community.replace(/-/g, " "),
          canEdit: Boolean(user && post.user_id === user.id),
          editedAt: post.edited_at,
        };
      });

      setError("");
      setPosts((previous) => reset ? loadedPosts : [...previous, ...loadedPosts]);
      setVotes((previous) => reset ? currentVotes : { ...previous, ...currentVotes });
      setVotesReady(true);return true;
    } catch (err) {
      if(sequence!==loadSequence.current)return false;
      console.error("Error loading community posts:", err);
      const code=typeof err==="object"&&err&&"code" in err?String(err.code):"network";
      setError(`Couldn't load the community feed (${code}). Please retry; if it persists, check your connection.`);
    } finally {
      if(sequence===loadSequence.current) { setLoading(false); setLoadingMore(false); }
    }
  }, []);

  useEffect(() => {
    const pending=loadSequence;
    let timer=setTimeout(()=>void loadPosts(),0);
    const {data:{subscription}}=createClient().auth.onAuthStateChange((_event,session)=>{
      const next=session?.user.id??null;
      if(account.current===next)return;
      account.current=next;accountEpoch.current++;pending.current++;voteRequest.current++;
      voteLock.current=false;setVotingPostId(null);setVotes({});setVotesReady(false);setUserId(next);setPosts([]);setLoading(true);setError("");
      clearTimeout(timer);timer=setTimeout(()=>void loadPosts(),0);
    });
    return()=>{clearTimeout(timer);subscription.unsubscribe();pending.current++;};
  }, [loadPosts]);

  async function castVote(postId: number, direction: number) {
    if (postId < 0) return;

    if (!userId) {
      router.push("/login?next=/community");
      return;
    }

    if(voteLock.current||!votesReady)return;
    voteLock.current=true;
    const request=++voteRequest.current,epoch=accountEpoch.current;

    setVotingPostId(postId);

    const supabase = createClient();
    const existingVote = votes[postId] ?? 0;

    try {
      setError("");

      if (existingVote === direction) {
        const { error: deleteError } = await supabase
          .from("community_votes")
          .delete()
          .eq("post_id", postId)
          .eq("user_id", userId).eq("value",direction);

        if (deleteError) throw deleteError;
      } else {
        const { error: insertError } = await supabase
          .from("community_votes")
          .upsert({
            post_id: postId,
            user_id: userId,
            value: direction,
          },{onConflict:"post_id,user_id"});

        if (insertError) throw insertError;
      }

      if(epoch===accountEpoch.current)await loadPosts();
    } catch (err) {
      if(epoch!==accountEpoch.current)return;
      console.error("Error saving vote:", err);
      const refreshed=await loadPosts();
      if(epoch!==accountEpoch.current)return;
      setError(refreshed?"Your vote request failed or could not be confirmed. Refreshed totals are shown; check your selected arrow before retrying.":"Your vote could not be confirmed. Refresh the feed before voting again.");
    } finally {
      if(request===voteRequest.current){voteLock.current=false;setVotingPostId(null);}
    }
  }

  async function createPost() {
    const title = newTitle.trim();
    const body = newBody.trim();

    if (!title || !body || creatingPost) return;

    if (hasSuspiciousSpecialCharacters(title) || hasSuspiciousSpecialCharacters(body)) {
      setError(SPECIAL_CHARACTER_HELP);
      return;
    }

    const supabase = createClient();

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      router.push("/login");
      return;
    }

    setCreatingPost(true);
    setError("");

    try {
      const { error: insertError } = await supabase
        .from("community_posts")
        .insert({
          user_id: user.id,
          community: newCommunity,
          title,
          body,
        });

      if (insertError) throw insertError;

      setNewTitle("");
      setNewBody("");
      setShowCreatePost(false);

      await loadPosts();
    } catch (err) {
      console.error("Error creating post:", err);
      setError("Your post couldn't be published. Please try again.");
    } finally {
      setCreatingPost(false);
    }
  }

  async function saveFeedPostEdit(postId: number) {
    if (savingPostEdit) return;
    const title = editPostTitle.trim();
    const body = editPostBody.trim();
    if (!title || title.length > 150 || !body || body.length > 5000) {
      setError("Use a title of up to 150 characters and post text of up to 5,000 characters.");
      return;
    }
    if (hasSuspiciousSpecialCharacters(title) || hasSuspiciousSpecialCharacters(body)) {
      setError(SPECIAL_CHARACTER_HELP);
      return;
    }
    setSavingPostEdit(true);
    setError("");
    const { error: saveError } = await createClient().rpc("edit_community_post", {
      p_post_id: postId,
      p_title: title,
      p_body: body,
    });
    if (saveError) {
      setError(saveError.message.includes("POST_EDIT_RATE_LIMIT")
        ? "This post has reached its limit of three edits per hour. Please try again later."
        : saveError.message);
      setSavingPostEdit(false);
      return;
    }
    setEditingPostId(null);
    setEditPostTitle("");
    setEditPostBody("");
    await loadPosts();
    setSavingPostEdit(false);
  }

  const categories = [
    "All",
    "general",
    "ai-gaming",
    "recommendations",
    "reviews",
    "feedback",
    "testing-advice",
  ];

  const filteredPosts = useMemo(() => {
    const query = search.trim().toLowerCase();

    const result = posts.filter((post) => {
      const matchesCategory =
        selectedCategory === "All" || post.community === selectedCategory;

      const matchesSearch =
        !query ||
        `${post.title} ${post.body} ${post.author} ${post.community}`
          .toLowerCase()
          .includes(query);

      return matchesCategory && matchesSearch;
    });

    if (sort === "Top") {
      result.sort((a, b) => b.votes - a.votes);
    } else if (sort === "Hot") {
      result.sort(
        (a, b) =>
          b.votes + b.comments * 2 - (a.votes + a.comments * 2)
      );
    } else {
      result.sort((a, b) => {
        if (a.id < 0 && b.id < 0) return 0;
        if (a.id < 0) return 1;
        if (b.id < 0) return -1;
        return b.id - a.id;
      });
    }

    return result;
  }, [posts, search, selectedCategory, sort]);

  const visiblePosts = filteredPosts;
  const visiblePostIds = useMemo(() => filteredPosts.filter(post => post.id > 0).map(post => post.id), [filteredPosts]);

  return (
    <main className="site-atmosphere-page min-h-screen text-white">
      <SiteHeader />

      <div className="mx-auto max-w-7xl px-5 py-10">
        <div className="mb-10">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.25em] text-[#77f29b]">
            Playtested community
          </p>
          <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
            The player <span className="text-[#77f29b]">community.</span>
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-gray-400">
            Discuss games, share recommendations and help players discover
            games worth their time.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300"
          >
            {error} <button type="button" disabled={loading} onClick={()=>void loadPosts()} className="ml-3 rounded border border-white/30 px-3 py-2 disabled:opacity-50">{loading?"Refreshing feed...":"Refresh feed"}</button>{posts.length>0&&!votesReady&&<p className="mt-2">Showing previously loaded posts. Voting is paused until a refresh succeeds.</p>}
          </div>
        )}

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
          <section className="min-w-0">
            <div className="mb-5 flex flex-col gap-4 sm:flex-row">
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search discussions..."
                aria-label="Search discussions"
                className="min-w-0 flex-1 rounded-xl border border-white/10 bg-[#11151c] px-4 py-3 text-sm outline-none transition placeholder:text-gray-500 focus:border-[#77f29b]/60"
              />

              <button
                onClick={() => {
                  if (!userId) {
                    router.push("/login");
                    return;
                  }
                  setShowCreatePost((current) => !current);
                }}
                className="rounded-xl bg-[#77f29b] px-5 py-3 text-sm font-bold text-[#07110a] transition hover:bg-[#9bffb5]"
              >
                + Create post
              </button>
            </div>

            {showCreatePost && (
              <div className="mb-6 rounded-2xl border border-white/10 bg-[#11151c] p-5">
                <h2 className="mb-4 text-lg font-bold">Create a discussion</h2>

                <label
                  htmlFor="community"
                  className="mb-2 block text-sm text-gray-300"
                >
                  Community
                </label>
                <select
                  id="community"
                  value={newCommunity}
                  onChange={(event) => setNewCommunity(event.target.value)}
                  className="mb-4 w-full rounded-lg border border-white/10 bg-[#090b0f] px-3 py-3 text-sm outline-none focus:border-[#77f29b]/60"
                >
                  <option value="general">General discussion</option>
                  <option value="ai-gaming">AI gaming</option>
                  <option value="recommendations">Recommendations</option>
                  <option value="reviews">Reviews</option>
                  <option value="feedback">Feedback</option>
                  <option value="testing-advice">Testing Advice</option>
                </select>

                <label
                  htmlFor="post-title"
                  className="mb-2 block text-sm text-gray-300"
                >
                  Title
                </label>
                <input
                  id="post-title"
                  value={newTitle}
                  onChange={(event) => setNewTitle(event.target.value)}
                  maxLength={150}
                  placeholder="What do you want to discuss?"
                  className="mb-4 w-full rounded-lg border border-white/10 bg-[#090b0f] px-3 py-3 text-sm outline-none focus:border-[#77f29b]/60"
                />

                <label
                  htmlFor="post-body"
                  className="mb-2 block text-sm text-gray-300"
                >
                  Your post
                </label>
                <textarea
                  id="post-body"
                  value={newBody}
                  onChange={(event) => setNewBody(event.target.value)}
                  maxLength={5000}
                  rows={4}
                  placeholder="Share your thoughts with the community..."
                  className="mb-4 w-full resize-y rounded-lg border border-white/10 bg-[#090b0f] px-3 py-3 text-sm outline-none focus:border-[#77f29b]/60"
                />

                <div className="flex flex-wrap gap-3">
                  <button
                    onClick={() => void createPost()}
                    disabled={
                      creatingPost || !newTitle.trim() || !newBody.trim()
                    }
                    className="rounded-lg bg-[#77f29b] px-5 py-2.5 text-sm font-bold text-[#07110a] transition hover:bg-[#9bffb5] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {creatingPost ? "Publishing..." : "Publish post"}
                  </button>

                  <button
                    onClick={() => setShowCreatePost(false)}
                    className="rounded-lg border border-white/10 px-5 py-2.5 text-sm text-gray-300 transition hover:bg-white/5"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="mb-5 flex flex-wrap gap-2">
              {categories.map((category) => (
                <button
                  key={category}
                  onClick={() => setSelectedCategory(category)}
                  className={`rounded-lg px-3 py-2 text-xs font-semibold capitalize transition ${
                    selectedCategory === category
                      ? "bg-[#77f29b] text-[#07110a]"
                      : "border border-white/10 bg-[#11151c] text-gray-400 hover:text-white"
                  }`}
                >
                  {category === "All"
                    ? "All posts"
                    : category.replace(/-/g, " ")}
                </button>
              ))}
            </div>

            <div className="mb-4 flex items-center justify-between border-b border-white/10">
              <div className="flex gap-5">
                {["Hot", "New", "Top"].map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setSort(tab)}
                    className={`border-b-2 px-1 pb-3 text-sm font-semibold transition ${
                      sort === tab
                        ? "border-[#77f29b] text-white"
                        : "border-transparent text-gray-500 hover:text-gray-300"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <span className="pb-3 text-xs text-gray-500">
                {filteredPosts.length}{hasMorePosts ? "+" : ""} posts loaded
              </span>
            </div>

            <p className="mb-4 text-sm text-gray-400">Choose Up or Down to vote. Choose the highlighted arrow again to remove your vote. {!userId&&<a href="/login?next=/community" className="text-emerald-300 underline underline-offset-4">Sign in to vote</a>}</p>
            {loading ? (
              <div className="rounded-2xl border border-white/10 bg-[#11151c] p-10 text-center text-sm text-gray-400">
                Loading community posts...
              </div>
            ) : filteredPosts.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-[#11151c] p-10 text-center">
                <p className="font-semibold">{error?"No community posts loaded":"No posts found"}</p>
                <p className="mt-2 text-sm text-gray-500">
                  {error?"Use Refresh feed to retry loading real posts.":"Try another search or be the first to start a discussion."}
                </p>
              </div>
            ) : (
              <>
              <CommunityFeedReactionsProvider postIds={visiblePostIds}>
              <div className="space-y-4">
                {visiblePosts.map((post) => {
                  const myVote = votes[post.id] ?? 0;
                  const isSavingVote = votingPostId === post.id;

                  return (
                    <article
                      key={post.id}
                      className="rounded-2xl border border-white/10 bg-[#11151c] p-5 transition hover:border-white/20 sm:p-6"
                    >
                      <div className="flex gap-4">
                        <div className="flex shrink-0 flex-col items-center gap-2 pt-1">
                          <button
                            onClick={() => void castVote(post.id, 1)}
                            disabled={votingPostId!==null || !votesReady || post.id < 0}
                            aria-label={!userId?`Sign in to upvote ${post.title}`:myVote===1?`Remove your upvote for ${post.title}`:`Upvote ${post.title}`}
                            aria-pressed={myVote === 1}
                            title={
                              !userId
                                ? "Sign in to vote"
                                : myVote===1?"Upvote selected; click again to remove":"Add an upvote"
                            }
                            className={`rounded-lg p-1.5 transition disabled:cursor-not-allowed disabled:opacity-40 ${
                              myVote === 1
                                ? "bg-[#77f29b]/15 text-[#77f29b]"
                                : "text-gray-500 hover:bg-white/5 hover:text-[#77f29b]"
                            }`}
                          >
                            <svg
                              width="20"
                              height="20"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="m18 15-6-6-6 6" />
                            </svg>
                          </button>

                          <span
                            className={`min-w-6 text-center text-sm font-bold tabular-nums ${
                              myVote === 1
                                ? "text-[#77f29b]"
                                : myVote === -1
                                  ? "text-orange-400"
                                  : "text-gray-300"
                            }`}
                          >
                            {post.votes}
                            <span className="sr-only"> total votes. Your vote: {myVote===1?"Up":myVote===-1?"Down":"none"}.</span>
                          </span>

                          <button
                            onClick={() => void castVote(post.id, -1)}
                            disabled={votingPostId!==null || !votesReady || post.id < 0}
                            aria-label={!userId?`Sign in to downvote ${post.title}`:myVote===-1?`Remove your downvote for ${post.title}`:`Downvote ${post.title}`}
                            aria-pressed={myVote === -1}
                            title={
                              !userId
                                ? "Sign in to vote"
                                : myVote===-1?"Downvote selected; click again to remove":"Add a downvote"
                            }
                            className={`rounded-lg p-1.5 transition disabled:cursor-not-allowed disabled:opacity-40 ${
                              myVote === -1
                                ? "bg-orange-400/15 text-orange-400"
                                : "text-gray-500 hover:bg-white/5 hover:text-orange-400"
                            }`}
                          >
                            <svg
                              width="20"
                              height="20"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          </button>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                            <span className="rounded-md bg-white/5 px-2 py-1 capitalize text-gray-300">
                              {post.community.replace(/-/g, " ")}
                            </span>
                            <span>·</span>
                            <span className={post.isOwner ? "font-semibold text-orange-400" : undefined}>{post.author}</span>
                            <span>·</span>
                            <span>{post.time}{post.editedAt && <span className="ml-1.5 text-zinc-500">(edited)</span>}</span>
                            {userId&&<span className={myVote===1?"text-[#77f29b]":myVote===-1?"text-orange-400":"text-zinc-400"}>{votesReady?`Your vote: ${myVote===1?"Up":myVote===-1?"Down":"none"}`:"Your vote: not confirmed"}</span>}
                          </div>

                          {editingPostId === post.id ? (
                            <div className="mt-3 space-y-3 rounded-xl border border-white/10 bg-[#090d0b] p-4">
                              <label htmlFor={`edit-post-title-${post.id}`} className="block text-xs font-medium text-zinc-300">Post title</label>
                              <input id={`edit-post-title-${post.id}`} value={editPostTitle} onChange={(event) => setEditPostTitle(event.target.value)} maxLength={150} className="w-full rounded-lg border border-white/10 bg-[#11151c] px-3 py-2.5 text-sm text-white outline-none focus:border-[#77f29b]/50" />
                              <label htmlFor={`edit-post-body-${post.id}`} className="block text-xs font-medium text-zinc-300">Post text</label>
                              <textarea id={`edit-post-body-${post.id}`} value={editPostBody} onChange={(event) => setEditPostBody(event.target.value)} rows={5} maxLength={5000} className="w-full rounded-lg border border-white/10 bg-[#11151c] px-3 py-3 text-sm leading-6 text-white outline-none focus:border-[#77f29b]/50" />
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <span className="text-xs text-zinc-500">Three edits per hour for this post.</span>
                                <div className="flex gap-2">
                                  <button type="button" onClick={() => setEditingPostId(null)} className="rounded-md border border-white/10 px-3 py-2 text-xs text-zinc-300">Cancel</button>
                                  <button type="button" onClick={() => void saveFeedPostEdit(post.id)} disabled={!editPostTitle.trim() || !editPostBody.trim() || savingPostEdit} className="rounded-md bg-[#77f29b] px-4 py-2 text-xs font-semibold text-[#09100b] disabled:opacity-40">{savingPostEdit ? "Saving..." : "Save changes"}</button>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <>
                              {post.id > 0 ? (
                                <Link href={`/community/${post.id}`} className="text-left text-lg font-bold leading-snug transition hover:text-[#77f29b] sm:text-xl">{post.title}</Link>
                              ) : (
                                <span className="text-left text-lg font-bold leading-snug sm:text-xl">{post.title}</span>
                              )}
                              <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-gray-400">{post.body}</p>
                            </>
                          )}
                          {post.canEdit && editingPostId !== post.id && (
                            <button type="button" onClick={() => { setEditingPostId(post.id); setEditPostTitle(post.title); setEditPostBody(post.body); setError(""); }} className="mt-3 rounded-md border border-white/10 px-3 py-1.5 text-xs font-semibold text-zinc-300 transition hover:border-[#77f29b]/35 hover:text-[#77f29b]">Edit post</button>
                          )}

                          {post.id > 0 && <CommunityFeedReactionBar postId={post.id} />}

                          <div className="mt-5 flex flex-wrap items-center gap-5 text-xs text-gray-500">
                            {post.id > 0 ? (
                              <Link
                                href={`/community/${post.id}`}
                                className="flex items-center gap-2 transition hover:text-white"
                              >
                              <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z" />
                              </svg>
                              {post.comments} comments
                              </Link>
                            ) : (
                              <span className="flex items-center gap-2">
                                {post.comments} comments
                              </span>
                            )}

                            {isSavingVote && (
                              <span className="text-[#77f29b]">
                                Saving vote...
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
              </CommunityFeedReactionsProvider>
                {hasMorePosts && (
                  <div className="flex justify-center pt-5">
                    <button type="button" disabled={loadingMore} onClick={() => void loadPosts(false)} className="rounded-xl border border-white/15 bg-[#11151c] px-6 py-3 text-sm font-semibold text-gray-200 transition hover:border-[#77f29b]/50 hover:text-[#77f29b] disabled:cursor-wait disabled:opacity-60">
                      {loadingMore ? "Loading..." : "Load more posts"}
                    </button>
                  </div>
                )}
                {!hasMorePosts && filteredPosts.length > 0 && (
                  <p className="pt-5 text-center text-xs text-gray-500">You are all caught up. You have reached the end of the community feed.</p>
                )}
              </>
            )}
          </section>

          <aside className="space-y-5">
            <div className="rounded-2xl border border-white/10 bg-[#11151c] p-5">
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#77f29b]">
                About Playtested
              </p>
              <h2 className="mt-3 text-xl font-bold">
                Better discovery. Better games.
              </h2>
              <p className="mt-3 text-sm leading-6 text-gray-400">
                A community for players who want to discover worthwhile games
                and understand how they are made.
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#11151c] p-5">
              <h2 className="mb-4 font-bold">Community spaces</h2>

              <div className="space-y-4">
                {[
                  {
                    name: "General discussion",
                    description: "Talk about gaming",
                    value: "general",
                  },
                  {
                    name: "AI gaming",
                    description: "AI disclosure and verification",
                    value: "ai-gaming",
                  },
                  {
                    name: "Recommendations",
                    description: "Find your next game",
                    value: "recommendations",
                  },
                  {
                    name: "Reviews",
                    description: "Share your experiences",
                    value: "reviews",
                  },
                  {
                    name: "Feedback",
                    description: "Discuss playtests and share game feedback",
                    value: "feedback",
                  },
                  {
                    name: "Testing Advice",
                    description: "Tips for better playtesting and useful feedback",
                    value: "testing-advice",
                  },
                ].map((item) => (
                  <button
                    key={item.value}
                    onClick={() => setSelectedCategory(item.value)}
                    className="group flex w-full items-start gap-3 text-left"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/5 text-[#77f29b] transition group-hover:bg-[#77f29b]/10">
                      #
                    </span>
                    <span>
                      <span className="block text-sm font-semibold transition group-hover:text-[#77f29b]">
                        {item.name}
                      </span>
                      <span className="mt-1 block text-xs text-gray-500">
                        {item.description}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-[#77f29b]/20 bg-[#77f29b]/5 p-5">
              <h2 className="font-bold">Your voice matters</h2>
              <p className="mt-2 text-sm leading-6 text-gray-400">
                Helpful votes and thoughtful discussions can help the community
                identify useful recommendations.
              </p>
              <button
                onClick={() => {
                  if (!userId) {
                    router.push("/login");
                  } else {
                    setShowCreatePost(true);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }
                }}
                className="mt-4 text-sm font-bold text-[#77f29b] hover:text-[#9bffb5]"
              >
                Start a discussion →
              </button>
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}
