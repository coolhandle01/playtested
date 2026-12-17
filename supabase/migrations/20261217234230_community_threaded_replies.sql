begin;

alter table public.community_comments
  add column if not exists parent_comment_id bigint;

-- The composite key allows a reply to reference only a parent comment on
-- the same post, while the self-FK cascades when its parent is removed.
create unique index if not exists community_comments_id_post_id_key
  on public.community_comments (id, post_id);

do $migration$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.community_comments'::regclass
      and conname = 'community_comments_parent_same_post_fkey'
  ) then
    alter table public.community_comments
      add constraint community_comments_parent_same_post_fkey
      foreign key (parent_comment_id, post_id)
      references public.community_comments (id, post_id)
      on delete cascade;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.community_comments'::regclass
      and conname = 'community_comments_not_self_parent_check'
  ) then
    alter table public.community_comments
      add constraint community_comments_not_self_parent_check
      check (parent_comment_id is null or parent_comment_id <> id);
  end if;
end
$migration$;

create index if not exists community_comments_thread_order_idx
  on public.community_comments (post_id, parent_comment_id, created_at, id);

create or replace function public.notify_community_post_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner uuid;
  v_title text;
begin
  if new.parent_comment_id is not null then
    return new;
  end if;

  select user_id, coalesce(nullif(btrim(title), ''), 'your post')
    into v_owner, v_title
  from public.community_posts
  where id = new.post_id;

  if v_owner is not null and v_owner <> new.user_id then
    perform public._create_notification(
      v_owner,
      'community_post_reply',
      'New reply to your post',
      'Someone has commented on "' || left(v_title, 100) || '".',
      '/community/' || new.post_id::text,
      null,
      null,
      'community:reply:' || new.id::text
    );
  end if;

  return new;
end;
$function$;

create or replace function public.notify_community_comment_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parent_owner uuid;
  v_title text;
begin
  if new.parent_comment_id is null then
    return new;
  end if;

  select parent.user_id, coalesce(nullif(btrim(post.title), ''), 'the discussion')
    into v_parent_owner, v_title
  from public.community_comments parent
  join public.community_posts post on post.id = parent.post_id
  where parent.id = new.parent_comment_id
    and parent.post_id = new.post_id;

  if v_parent_owner is not null and v_parent_owner <> new.user_id then
    perform public._create_notification(
      v_parent_owner,
      'community_post_reply',
      'New reply to your comment',
      'Someone has replied to your comment on "' || left(v_title, 100) || '".',
      '/community/' || new.post_id::text,
      null,
      null,
      'community:comment-reply:' || new.id::text
    );
  end if;

  return new;
end;
$function$;

drop trigger if exists notify_community_post_reply on public.community_comments;
create trigger notify_community_post_reply
  after insert on public.community_comments
  for each row execute function public.notify_community_post_reply();

drop trigger if exists notify_community_comment_reply on public.community_comments;
create trigger notify_community_comment_reply
  after insert on public.community_comments
  for each row execute function public.notify_community_comment_reply();

revoke all on function public.notify_community_post_reply() from public, anon, authenticated;
revoke all on function public.notify_community_comment_reply() from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
