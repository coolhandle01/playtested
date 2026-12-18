-- Owner-only editing for Community posts, comments and threaded replies.
-- Post edits are limited to three per rolling hour per post. Comments/replies are unlimited.

begin;

alter table public.community_posts
  add column if not exists edited_at timestamptz;

alter table public.community_comments
  add column if not exists edited_at timestamptz,
  add column if not exists edit_count integer not null default 0;

create table if not exists public.community_post_edit_events (
  id bigint generated always as identity primary key,
  post_id bigint not null references public.community_posts(id) on delete cascade,
  editor_id uuid not null references auth.users(id) on delete cascade,
  edited_at timestamptz not null default now()
);

create index if not exists community_post_edit_events_post_time_idx
  on public.community_post_edit_events (post_id, edited_at desc);

alter table public.community_post_edit_events enable row level security;
revoke all on table public.community_post_edit_events from public, anon, authenticated;

create or replace function public.edit_community_post(
  p_post_id bigint,
  p_title text,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_post public.community_posts%rowtype;
  v_editor uuid := auth.uid();
  v_recent_edits integer := 0;
  v_edited_at timestamptz;
begin
  if v_editor is null then
    raise exception using errcode = '42501', message = 'Sign in to edit this post.';
  end if;

  if p_title is null or length(btrim(p_title)) < 1 or length(btrim(p_title)) > 150 then
    raise exception using errcode = '22023', message = 'Post titles must be between 1 and 150 characters.';
  end if;

  if p_body is null or length(btrim(p_body)) < 1 or length(btrim(p_body)) > 5000 then
    raise exception using errcode = '22023', message = 'Post text must be between 1 and 5,000 characters.';
  end if;

  select *
    into v_post
  from public.community_posts
  where id = p_post_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'This post could not be found.';
  end if;

  if v_post.user_id is distinct from v_editor then
    raise exception using errcode = '42501', message = 'Only the original poster can edit this post.';
  end if;

  if v_post.title is not distinct from btrim(p_title)
     and v_post.body is not distinct from btrim(p_body) then
    select count(*)::integer
      into v_recent_edits
    from public.community_post_edit_events
    where post_id = p_post_id
      and editor_id = v_editor
      and edited_at > now() - interval '1 hour';

    return jsonb_build_object(
      'edited', false,
      'edits_used', v_recent_edits,
      'edits_remaining', greatest(0, 3 - v_recent_edits),
      'edited_at', v_post.edited_at
    );
  end if;

  select count(*)::integer
    into v_recent_edits
  from public.community_post_edit_events
  where post_id = p_post_id
    and editor_id = v_editor
    and edited_at > now() - interval '1 hour';

  if v_recent_edits >= 3 then
    raise exception using
      errcode = 'P0001',
      message = 'POST_EDIT_RATE_LIMIT: You can edit this post three times per hour. Please try again later.';
  end if;

  update public.community_posts
  set title = btrim(p_title),
      body = btrim(p_body),
      edited_at = clock_timestamp()
  where id = p_post_id
  returning edited_at into v_edited_at;

  insert into public.community_post_edit_events(post_id, editor_id, edited_at)
  values (p_post_id, v_editor, v_edited_at);

  return jsonb_build_object(
    'edited', true,
    'edits_used', v_recent_edits + 1,
    'edits_remaining', greatest(0, 2 - v_recent_edits),
    'edited_at', v_edited_at
  );
end;
$function$;

create or replace function public.edit_community_comment(
  p_comment_id bigint,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_comment public.community_comments%rowtype;
  v_editor uuid := auth.uid();
  v_edited_at timestamptz;
begin
  if v_editor is null then
    raise exception using errcode = '42501', message = 'Sign in to edit this comment.';
  end if;

  if p_body is null or length(btrim(p_body)) < 1 or length(btrim(p_body)) > 3000 then
    raise exception using errcode = '22023', message = 'Comments and replies must be between 1 and 3,000 characters.';
  end if;

  select *
    into v_comment
  from public.community_comments
  where id = p_comment_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'This comment could not be found.';
  end if;

  if v_comment.user_id is distinct from v_editor then
    raise exception using errcode = '42501', message = 'You can only edit your own comments and replies.';
  end if;

  if v_comment.body is not distinct from btrim(p_body) then
    return jsonb_build_object(
      'edited', false,
      'edit_count', v_comment.edit_count,
      'edited_at', v_comment.edited_at
    );
  end if;

  update public.community_comments
  set body = btrim(p_body),
      edited_at = clock_timestamp(),
      edit_count = edit_count + 1
  where id = p_comment_id
  returning edited_at into v_edited_at;

  return jsonb_build_object(
    'edited', true,
    'edit_count', v_comment.edit_count + 1,
    'edited_at', v_edited_at
  );
end;
$function$;

revoke all on function public.edit_community_post(bigint, text, text) from public, anon, authenticated;
revoke all on function public.edit_community_comment(bigint, text) from public, anon, authenticated;
grant execute on function public.edit_community_post(bigint, text, text) to authenticated;
grant execute on function public.edit_community_comment(bigint, text) to authenticated;

notify pgrst, 'reload schema';
commit;
