-- ─────────────────────────────────────────────────────────────────────────────
-- carefind_20270324_post_identity_guard — CODE_AUDIT A156
-- APPLIED to production 2026-12-19. Live check (rolled back): a personal post went through with a client-sent name
-- removed; a post as an unrelated business was refused; nothing persisted.
--
-- WHY
-- A CareFind post can be published "as" a business or as a staff position: posted_as_type, posted_as_id,
-- posted_as_name, posted_as_title (and posting_as_business_id, written by an older composer). The posts policies only
-- require user_id = auth.uid(); nothing checked those columns, so any signed-in user could publish a post that the feed
-- shows under any business's name, or any name at all (impersonation of a healthcare provider).
--
-- WHAT
-- 1. carefind_post_identity(type, id): for the signed-in caller, the name and title a post may carry, or an error.
--      business  the business must be one of the caller's (my_carefind_businesses: owner, team, approved claim) and
--                not deleted; name = the business's name.
--      staff     the caller must hold an approved staff claim on that staff record; name = the staff member's
--                business name, title = the staff record's public title (as the CareFind composer shows it).
--    SECURITY DEFINER (it reads staff and businesses rows the caller may not read); it only ever answers about the
--    caller's own identities, so EXECUTE for authenticated is harmless.
-- 2. posts_guard_identity, BEFORE INSERT and BEFORE UPDATE of those columns, for client writes only (current_user is
--    anon or authenticated, as news_guard_write does): the name and title always come from the database, never from
--    the client; an identity the caller does not hold is refused with a plain message; a post with no identity
--    carries none of the fields. Server and maintenance writes (service_role, postgres) are not checked.
--    An UPDATE that leaves the identity columns as they were is not re-checked, so editing an old post's text works.
--
-- EXISTING DATA (read 2026-12-19): 2 posts carry an identity, both posted_as_type 'staff' (July 2026), and their
-- posted_as_id matches no staff record, so they cannot be verified. They are not changed here (no data is altered);
-- listed in CODE_AUDIT A156 for the owner to review.
--
-- SECURITY
-- Narrows what clients can write. No policy or data change. Error messages say what to do, not why internally.
--
-- ROLLBACK
--   DROP TRIGGER posts_guard_identity ON public.posts;
--   DROP FUNCTION public.posts_guard_identity(); DROP FUNCTION public.carefind_post_identity(text, uuid);
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.carefind_post_identity(p_type text, p_id uuid)
returns table (name text, title text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to post as a business or position.' using errcode = 'P0001';
  end if;

  if p_type = 'business' then
    return query
      select b.name, null::text
        from public.businesses b
       where b.id = p_id
         and b.deleted_at is null
         and p_id in (select m.id from public.my_carefind_businesses() m);
  elsif p_type = 'staff' then
    return query
      select b.name, nullif(btrim(s.public_title), '')
        from public.staff s
        join public.businesses b on b.id = s.business_id
       where s.id = p_id
         and b.deleted_at is null
         and exists (select 1 from public.staff_claims c
                      where c.staff_id = s.id and c.user_id = auth.uid() and c.status = 'approved');
  end if;

  if not found then
    raise exception 'You can only post as a business or position you manage.' using errcode = 'P0001';
  end if;
end;
$$;

comment on function public.carefind_post_identity(text, uuid) is
  'The name/title a post by the caller may carry as a business or staff position; raises otherwise. CODE_AUDIT A156.';
revoke all on function public.carefind_post_identity(text, uuid) from public, anon;
grant execute on function public.carefind_post_identity(text, uuid) to authenticated, service_role;

create or replace function public.posts_guard_identity()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_name text;
  v_title text;
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and row(new.posted_as_type, new.posted_as_id, new.posted_as_name, new.posted_as_title, new.posting_as_business_id)
         is not distinct from
         row(old.posted_as_type, old.posted_as_id, old.posted_as_name, old.posted_as_title, old.posting_as_business_id) then
    return new;
  end if;

  -- The older composer sends only posting_as_business_id for a business.
  if new.posted_as_type is null and new.posting_as_business_id is not null then
    new.posted_as_type := 'business';
    new.posted_as_id := new.posting_as_business_id;
  end if;

  if new.posted_as_type is null then
    new.posted_as_id := null;
    new.posted_as_name := null;
    new.posted_as_title := null;
    new.posting_as_business_id := null;
    return new;
  end if;

  if new.posted_as_type not in ('business', 'staff') or new.posted_as_id is null then
    raise exception 'You can only post as a business or position you manage.' using errcode = 'P0001';
  end if;

  select i.name, i.title into v_name, v_title
    from public.carefind_post_identity(new.posted_as_type, new.posted_as_id) i;

  new.posted_as_name := v_name;
  new.posted_as_title := v_title;
  new.posting_as_business_id := case when new.posted_as_type = 'business' then new.posted_as_id end;
  return new;
end;
$$;

revoke all on function public.posts_guard_identity() from public, anon, authenticated;

drop trigger if exists posts_guard_identity on public.posts;
create trigger posts_guard_identity
  before insert or update of posted_as_type, posted_as_id, posted_as_name, posted_as_title, posting_as_business_id
  on public.posts
  for each row execute function public.posts_guard_identity();
