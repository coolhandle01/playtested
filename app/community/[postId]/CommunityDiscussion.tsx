
"use client";

import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import { createClient } from "@/lib/supabase";
import CommunityPostReactions from "@/app/components/CommunityPostReactions";

function hasSuspiciousSpecialCharacters(value: string) {
  return /\\(?:n|r|t|u[0-9a-f]{4}|x[0-9a-f]{2})/i.test(value) ||
    /[^\p{L}\p{N}\s]{4,}/u.test(value) ||
    /([^\p{L}\p{N}\s])\1{2,}/u.test(value) ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}

const SPECIAL_CHARACTER_HELP =
  "Please remove grouped special characters or escaped formatting (for example, literal backslash-n sequences) and use normal line breaks instead.";

type DiscussionPost = {
  id: number;
  community: string;
  title: string;
  body: string;
  user_id: string | null;
  created_at: string;
  edited_at: string | null;
  author: string;
  isOwner: boolean;
  canEdit: boolean;
};

type DiscussionComment = {
  id: number;
  post_id: number;
  parent_comment_id: number | null;
  user_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  author: string;
  isOwner: boolean;
  canEdit: boolean;
};

type DiscussionCommentNode = DiscussionComment & {
  children: DiscussionCommentNode[];
};

function buildCommentTree(comments: DiscussionComment[]): DiscussionCommentNode[] {
  const buildChildren = (parentId: number | null): DiscussionCommentNode[] =>
    comments
      .filter((comment) => comment.parent_comment_id === parentId)
      .map((comment) => ({
        ...comment,
        children: buildChildren(comment.id),
      }));

  return buildChildren(null);
}

function formatTime(dateString: string) {
  const date = new Date(dateString);
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - date.getTime()) / 1000)
  );

  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)} days ago`;

  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function CommunityDiscussion({
  postId,
}: {
  postId: string;
}) {
  const [post, setPost] = useState<DiscussionPost | null>(null);
  const [comments, setComments] = useState<DiscussionComment[]>([]);
  const [commentText, setCommentText] = useState("");
  const [replyingToId, setReplyingToId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editingPost, setEditingPost] = useState(false);
  const [editPostTitle, setEditPostTitle] = useState("");
  const [editPostBody, setEditPostBody] = useState("");
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editCommentBody, setEditCommentBody] = useState("");
  const supabase = createClient();

  const loadDiscussion = useCallback(async () => {
    setLoading(true);
    setError("");

    const { data: { user } } = await supabase.auth.getUser();
    const viewerId = user?.id ?? null;

    const numericPostId = Number(postId);

    if (!Number.isSafeInteger(numericPostId) || numericPostId < 1) {
      setPost(null);
      setComments([]);
      setLoading(false);
      return;
    }

    const { data: postData, error: postError } = await supabase
      .from("community_posts")
      .select("id, community, title, body, user_id, created_at, edited_at")
      .eq("id", numericPostId)
      .maybeSingle();

    if (postError) {
      setError(`Could not load this post: ${postError.message}`);
      setLoading(false);
      return;
    }

    if (!postData) {
      setPost(null);
      setComments([]);
      setLoading(false);
      return;
    }

    let postAuthor = "Community member";
    const postIsOwner = postData.user_id === "1281af8d-0681-4f06-8cfa-9b045b39e883";

    if (postData.user_id) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("display_name")
        .eq("id", postData.user_id)
        .maybeSingle();

      // Owner attribution is tied to the verified account ID, not public role access.
      if (postIsOwner) {
        postAuthor = "N";
      } else if (profile?.display_name) {
        postAuthor = profile.display_name;
      }
    }

    setPost({
      ...postData,
      author: postAuthor,
      isOwner: postIsOwner,
      canEdit: Boolean(viewerId && postData.user_id === viewerId),
    });

    const { data: commentData, error: commentError } = await supabase
      .from("community_comments")
      .select("id, post_id, parent_comment_id, user_id, body, created_at, edited_at")
      .eq("post_id", numericPostId)
      .order("created_at", { ascending: true });

    if (commentError) {
      setError(`The post loaded, but comments could not be loaded: ${commentError.message}`);
      setComments([]);
      setLoading(false);
      return;
    }

    const loadedComments: DiscussionComment[] = (commentData ?? []).map(
      (comment) => ({
        ...comment,
        author: "Community member",
        isOwner: false,
        canEdit: Boolean(viewerId && comment.user_id === viewerId),
      })
    );

    const userIds = [
      ...new Set(
        loadedComments
          .map((comment) => comment.user_id)
          .filter((id): id is string => Boolean(id))
      ),
    ];

    if (userIds.length > 0) {
      const { data: profiles } = await supabase
        .from("profiles")
        .select("id, display_name")
        .in("id", userIds);

      const profileById = new Map((profiles ?? []).map((profile) => [profile.id, profile]));

      const enrichedComments = loadedComments.map((comment) => {
        if (!comment.user_id) return comment;
        const profile = profileById.get(comment.user_id);
        const isOwner = comment.user_id === "1281af8d-0681-4f06-8cfa-9b045b39e883";
        return {
          ...comment,
          isOwner,
          author: isOwner ? "N" : profile?.display_name || "Community member",
        };
      });
      setComments(enrichedComments);
    } else {
      setComments(loadedComments);
    }
    setReplyingToId(null);
    setReplyText("");
    setLoading(false);
  }, [postId, supabase]);

  useEffect(() => {
    const timer = setTimeout(() => loadDiscussion(), 0);
    return () => clearTimeout(timer);
  }, [loadDiscussion]);

  async function submitComment() {
    const body = commentText.trim();

    if (!body || !post || submitting) return;

    if (hasSuspiciousSpecialCharacters(body)) {
      setError(SPECIAL_CHARACTER_HELP);
      return;
    }

    setSubmitting(true);
    setError("");
    setNotice("");

    const { data: userData, error: userError } =
      await supabase.auth.getUser();

    if (userError || !userData.user) {
      setSubmitting(false);
      window.location.href = "/login";
      return;
    }

    const { error: insertError } = await supabase
      .from("community_comments")
      .insert({
        post_id: post.id,
        user_id: userData.user.id,
        body,
      });

    if (insertError) {
      setError(`Could not post your comment: ${insertError.message}`);
      setSubmitting(false);
      return;
    }

    setCommentText("");
    setNotice("Your comment has been posted.");
    await loadDiscussion();
    setSubmitting(false);
  }

  async function submitReply(parentCommentId: number) {
    const body = replyText.trim();
    if (!body || !post || submitting) return;

    if (hasSuspiciousSpecialCharacters(body)) {
      setError(SPECIAL_CHARACTER_HELP);
      return;
    }

    setSubmitting(true);
    setError("");
    setNotice("");

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      setSubmitting(false);
      window.location.assign(`/login?next=${encodeURIComponent(`/community/${post.id}`)}`);
      return;
    }

    const { error: insertError } = await supabase
      .from("community_comments")
      .insert({
        post_id: post.id,
        parent_comment_id: parentCommentId,
        user_id: userData.user.id,
        body,
      });

    if (insertError) {
      setError(`Could not post your reply: ${insertError.message}`);
      setSubmitting(false);
      return;
    }

    setReplyText("");
    setReplyingToId(null);
    setNotice("Your reply has been posted. The person you replied to will be notified.");
    await loadDiscussion();
    setSubmitting(false);
  }

  async function savePostEdit() {
    if (!post || !post.canEdit || submitting) return;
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
    setSubmitting(true);
    setError("");
    setNotice("");
    const { error: saveError } = await supabase.rpc("edit_community_post", {
      p_post_id: post.id,
      p_title: title,
      p_body: body,
    });
    if (saveError) {
      setError(saveError.message.includes("POST_EDIT_RATE_LIMIT")
        ? "You have used this post’s three edits for the last hour. Please try again later."
        : saveError.message);
      setSubmitting(false);
      return;
    }
    setEditingPost(false);
    setNotice("Your post has been updated.");
    await loadDiscussion();
    setSubmitting(false);
  }

  async function saveCommentEdit(commentId: number) {
    const body = editCommentBody.trim();
    if (!body || body.length > 3000 || submitting) return;
    if (hasSuspiciousSpecialCharacters(body)) {
      setError(SPECIAL_CHARACTER_HELP);
      return;
    }
    setSubmitting(true);
    setError("");
    setNotice("");
    const { error: saveError } = await supabase.rpc("edit_community_comment", {
      p_comment_id: commentId,
      p_body: body,
    });
    if (saveError) {
      setError(saveError.message);
      setSubmitting(false);
      return;
    }
    setEditingCommentId(null);
    setEditCommentBody("");
    setNotice("Your comment has been updated.");
    await loadDiscussion();
    setSubmitting(false);
  }

  const commentTree = buildCommentTree(comments);
  const renderCommentTree = (nodes: DiscussionCommentNode[], depth = 0): ReactNode => nodes.map((comment) => (
    <div key={comment.id} className="space-y-3">
      <article
        className="rounded-xl border border-[var(--pt-border)] bg-[var(--pt-surface-card)] p-5"
        style={{ marginLeft: `${Math.min(depth * 18, 54)}px` }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className={`text-sm font-semibold ${comment.isOwner ? "text-orange-400" : "text-[#77f29b]"}`}>
              {comment.author}
            </p>
            {comment.user_id === post?.user_id && !(post?.id === 1 && comment.id === 1) && (
              <span className="rounded-full border border-orange-300/30 bg-orange-300/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-orange-200">
                OP
              </span>
            )}
          </div>
          <span className="text-xs text-zinc-600">{formatTime(comment.created_at)}{comment.edited_at && <span className="ml-1.5 text-zinc-500">(edited)</span>}</span>
        </div>
        {editingCommentId === comment.id ? (
          <div className="mt-3 rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-panel)] p-3">
            <label htmlFor={`edit-comment-${comment.id}`} className="mb-2 block text-xs font-medium text-zinc-300">Edit your comment</label>
            <textarea id={`edit-comment-${comment.id}`} value={editCommentBody} onChange={(event) => setEditCommentBody(event.target.value)} rows={3} maxLength={3000} className="w-full rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-input)] px-3 py-2.5 text-sm leading-6 text-white outline-none focus:border-[#77f29b]/50" />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-xs text-zinc-600">{editCommentBody.length}/3000</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => { setEditingCommentId(null); setEditCommentBody(""); }} className="rounded-md border border-white/10 px-3 py-2 text-xs text-zinc-300">Cancel</button>
                <button type="button" onClick={() => void saveCommentEdit(comment.id)} disabled={!editCommentBody.trim() || submitting} className="rounded-md bg-[#77f29b] px-3 py-2 text-xs font-semibold text-[#09100b] disabled:opacity-40">{submitting ? "Saving..." : "Save edit"}</button>
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-zinc-300">{comment.body}</p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {comment.canEdit && editingCommentId !== comment.id && (
            <button type="button" onClick={() => { setEditingCommentId(comment.id); setEditCommentBody(comment.body); setError(""); }} className="rounded-md border border-white/10 px-3 py-1.5 text-xs font-semibold text-zinc-300 transition hover:border-[#77f29b]/35 hover:text-[#77f29b]">Edit</button>
          )}
          <button
            type="button"
            aria-label={`Reply to ${comment.author}`}
            onClick={() => {
              setReplyingToId((current) => current === comment.id ? null : comment.id);
              setReplyText("");
              setError("");
            }}
            className="rounded-md border border-white/10 px-3 py-1.5 text-xs font-semibold text-zinc-300 transition hover:border-[#77f29b]/35 hover:text-[#77f29b]"
          >
            Reply
          </button>
        </div>
        {replyingToId === comment.id && (
          <div className="mt-3 rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-panel)] p-3">
            <label htmlFor={`reply-${comment.id}`} className="mb-2 block text-xs font-medium text-zinc-300">
              Reply to {comment.author}
            </label>
            <textarea
              id={`reply-${comment.id}`}
              value={replyText}
              onChange={(event) => setReplyText(event.target.value)}
              rows={3}
              maxLength={3000}
              placeholder="Write a reply..."
              className="w-full rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-input)] px-3 py-2.5 text-sm leading-6 text-white outline-none placeholder:text-zinc-600 focus:border-[#77f29b]/50"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-zinc-600">{replyText.length}/3000</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => { setReplyingToId(null); setReplyText(""); }} className="rounded-md border border-white/10 px-3 py-2 text-xs text-zinc-300 hover:text-white">Cancel</button>
                <button
                  type="button"
                  onClick={() => void submitReply(comment.id)}
                  disabled={!replyText.trim() || submitting}
                  className="rounded-md bg-[#77f29b] px-3 py-2 text-xs font-semibold text-[#09100b] transition hover:bg-[#9af8b4] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {submitting ? "Replying..." : "Post reply"}
                </button>
              </div>
            </div>
          </div>
        )}
      </article>
      {comment.children.length > 0 && (
        <div className="space-y-3 border-l border-white/10 pl-3">
          {renderCommentTree(comment.children, depth + 1)}
        </div>
      )}
    </div>
  ));

  return (
    <main className="site-atmosphere-page min-h-screen text-zinc-100">
      <SiteHeader />

      <div className="mx-auto max-w-4xl px-6 py-8">
        <Link
          href="/community"
          className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#111512] px-3.5 py-2.5 text-sm font-medium text-zinc-300 shadow-sm transition hover:border-[#77f29b]/40 hover:bg-[#77f29b]/[0.06] hover:text-[#77f29b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#77f29b]/60"
        >
          <span aria-hidden="true" className="text-base leading-none">‹</span>
          <span>Community</span>
        </Link>

        {loading ? (
          <p className="py-20 text-center text-zinc-400">
            Loading discussion...
          </p>
        ) : error && !post ? (
          <section className="mt-8 rounded-xl border border-red-500/20 bg-[#0e110f] p-6">
            <h1 className="text-xl font-bold">Could not load discussion</h1>
            <p className="mt-3 break-words text-sm text-red-300">{error}</p>
            <button
              onClick={() => void loadDiscussion()}
              className="mt-5 rounded-md bg-[#77f29b] px-4 py-2 text-sm font-semibold text-[#09100b]"
            >
              Try again
            </button>
          </section>
        ) : !post ? (
          <section className="py-20">
            <h1 className="text-2xl font-bold">Discussion not found</h1>
            <p className="mt-3 text-zinc-400">
              This post may have been removed or the link may be incorrect.
            </p>
          </section>
        ) : (
          <>
            <article className="mt-6 rounded-xl border border-white/[0.08] bg-[#0e110f] p-5 sm:p-8">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <span className="font-semibold text-[#77f29b]">
                  p/{post.community.toLowerCase().replaceAll(" ", "-")}
                </span>
                <span>·</span>
                <span className="flex items-center gap-1.5">
                  Posted by <span className={post.isOwner ? "font-semibold text-orange-400" : undefined}>{post.author}</span>
                  <span className="rounded-full border border-orange-300/30 bg-orange-300/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-orange-200">OP</span>
                </span>
                <span>·</span>
                <span>{formatTime(post.created_at)}{post.edited_at && <span className="ml-1.5 text-zinc-500">(edited)</span>}</span>
                {post.canEdit && !editingPost && (
                  <button type="button" onClick={() => { setEditPostTitle(post.title); setEditPostBody(post.body); setEditingPost(true); setError(""); }} className="ml-auto rounded-md border border-white/10 px-3 py-1.5 text-xs font-semibold text-zinc-300 transition hover:border-[#77f29b]/35 hover:text-[#77f29b]">Edit post</button>
                )}
              </div>

              {editingPost ? (
                <div className="mt-5 space-y-3 rounded-xl border border-[var(--pt-border)] bg-[var(--pt-surface-panel)] p-4">
                  <label htmlFor="edit-post-title" className="block text-xs font-medium text-zinc-300">Post title</label>
                  <input id="edit-post-title" value={editPostTitle} onChange={(event) => setEditPostTitle(event.target.value)} maxLength={150} className="w-full rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-input)] px-3 py-2.5 text-sm text-white outline-none focus:border-[#77f29b]/50" />
                  <label htmlFor="edit-post-body" className="block text-xs font-medium text-zinc-300">Post text</label>
                  <textarea id="edit-post-body" value={editPostBody} onChange={(event) => setEditPostBody(event.target.value)} rows={6} maxLength={5000} className="w-full rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-input)] px-3 py-3 text-sm leading-6 text-white outline-none focus:border-[#77f29b]/50" />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-zinc-500">Up to 3 edits per hour for this post.</span>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setEditingPost(false)} className="rounded-md border border-white/10 px-3 py-2 text-xs text-zinc-300">Cancel</button>
                      <button type="button" onClick={() => void savePostEdit()} disabled={!editPostTitle.trim() || !editPostBody.trim() || submitting} className="rounded-md bg-[#77f29b] px-4 py-2 text-xs font-semibold text-[#09100b] disabled:opacity-40">{submitting ? "Saving..." : "Save changes"}</button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <h1 className="mt-5 text-2xl font-bold leading-tight sm:text-3xl">{post.title}</h1>
                  <p className="mt-5 whitespace-pre-wrap text-sm leading-7 text-zinc-300 sm:text-base">{post.body}</p>
                </>
              )}

              <CommunityPostReactions postId={post.id} />

              <div className="mt-6 border-t border-white/[0.08] pt-4 text-sm text-zinc-500">
                {comments.length} {comments.length === 1 ? "comment" : "comments"}
              </div>
            </article>

            {error && (
              <p className="mt-4 break-words rounded-lg border border-red-500/20 bg-red-500/5 p-4 text-sm text-red-300">
                {error}
              </p>
            )}

            {notice && (
              <p className="mt-4 rounded-lg border border-[#77f29b]/20 bg-[#77f29b]/5 p-4 text-sm text-[#77f29b]">
                {notice}
              </p>
            )}

            <section className="mt-8">
              <h2 className="text-xl font-bold">
                Discussion ({comments.length})
              </h2>

              <div className="mt-5 rounded-xl border border-[var(--pt-border)] bg-[var(--pt-surface-panel)] p-5">
                <label
                  htmlFor="comment"
                  className="mb-3 block text-sm font-medium text-zinc-300"
                >
                  Add your comment
                </label>

                <textarea
                  id="comment"
                  value={commentText}
                  onChange={(event) => setCommentText(event.target.value)}
                  rows={4}
                  maxLength={3000}
                  placeholder="Join the discussion..."
                  className="w-full rounded-lg border border-[var(--pt-border)] bg-[var(--pt-surface-input)] px-4 py-3 text-sm leading-6 text-white outline-none placeholder:text-zinc-600 focus:border-[#77f29b]/50"
                />

                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-zinc-600">
                    {commentText.length}/3000
                  </span>
                  <button
                    type="button"
                    onClick={() => void submitComment()}
                    disabled={!commentText.trim() || submitting}
                    className="rounded-md bg-[#77f29b] px-4 py-2.5 text-sm font-semibold text-[#09100b] transition hover:bg-[#9af8b4] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {submitting ? "Posting..." : "Post comment"}
                  </button>
                </div>
                <p className="mt-3 text-xs text-zinc-600">
                  You must be signed in to comment.
                </p>
              </div>

              <div className="mt-5 space-y-3">
                {renderCommentTree(commentTree)}

                {comments.length === 0 && (
                  <p className="rounded-xl border border-[var(--pt-border)] bg-[var(--pt-surface-card)] p-6 text-sm text-zinc-500">
                    No comments yet. Start the discussion.
                  </p>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </main>
  );
}