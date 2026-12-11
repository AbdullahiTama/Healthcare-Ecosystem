-- ─────────────────────────────────────────────────────────────────────────────
-- CareFind Live: gifts in live shows (CODE_AUDIT A86).
-- Plan: docs/carefind/CAREFIND_IMPLEMENTATION_PLAN.md §6 Phase 6 (step 6d).
-- Status: APPLIED 2026-12-11 as version 20261211193958 with the owner's approval ("yes apply all the migrations"),
--   without the outer begin/commit (apply_migration runs it in one transaction).
--   Readiness (read-only, just before): one send_gift, the 7-argument one, EXECUTE authenticated and service_role, whose
--   live body matched carefind_20270305's with comments and whitespace aside, so replacing it drops nothing; no
--   gifts.live_show_id; live_shows has host_id and guest_id; 17 gifts. After: one send_gift (8 arguments), security
--   definer, search_path public, EXECUTE authenticated and service_role only, live body md5 22bc16a0... (this file's);
--   the foreign key ON DELETE SET NULL and the partial index present; 17 gifts, none changed. The deployed GiftPanel
--   sends p_live_show_id only for a show, so other gifts call exactly as before.
-- Tested on PGlite: apps/carefind/src/test/live/liveShowGifts.db.test.js
-- Requires: carefind_20270305_news_engagement (applied), whose send_gift this replaces.
-- ─────────────────────────────────────────────────────────────────────────────
--
-- PROBLEM
--   Every gift sent in a live show fails. LiveShow.jsx passes the show's id as p_post_id, and gifts.post_id is a
--   foreign key to posts, so the insert fails and the whole transaction (coins included) rolls back: no coins are
--   lost, but no gift ever arrives (live, 2026-12-05: 0 of 17 gifts belong to a show). The audit suggested passing the
--   id as p_live_session_id instead, but that column points at live_sessions, a different table (the classroom-style
--   sessions of LiveSession.jsx); a show's id would fail there too.
--
-- FIX
--   A. gifts.live_show_id: foreign key to live_shows (on delete set null, like the other targets), indexed, readable by
--      anon and authenticated like every other gift column. (Live, both roles hold table-level select on gifts, so the
--      column grant changes nothing today; it keeps the link readable if that is ever narrowed to columns.)
--   B. send_gift gains p_live_show_id as its last argument (default null), so every existing call (positional or
--      named, including the production build's six named arguments) resolves exactly as before. For a show: the show
--      must exist ('show_not_found'), the recipient must be its host or guest ('not_a_host'), and the gift has no
--      other target ('invalid_target'). Everything else (checks, ledger transfer, gifts row, transactions rows) is the
--      20270305 body unchanged; the ledger entry's meta also records live_show_id.
--
-- NOT CHANGED, ON PURPOSE
--   * Live-session gifts (p_live_session_id, LiveSession.jsx) already work and keep the same rules.
--   * Gifts are allowed on a show whatever its status (scheduled, live or ended): the show page offers support for its
--     host at any time, and the money goes to the person shown, which is what the sender sees.
--   * live_gifts (0 rows, no ledger entry, written by nothing in the app) is left alone; recorded in CODE_AUDIT.
--
-- SECURITY IMPLICATIONS
--   * Money: the new branch only refuses; it cannot move coins anywhere the 20270305 function could not. A sender
--     cannot attach a gift to a show to someone who is not on it (not_a_host), so show totals cannot be inflated by
--     gifts between friends.
--   * The function stays security definer with search_path public; execute for authenticated and service_role only.
--   * gifts stays append-only (gifts_append_only): the foreign key's set-null on show deletion runs at trigger depth 2,
--     which the guard allows, as for posts and news (tested).
--
-- EFFECT ON EXISTING DATA
--   One new nullable column, null on all 17 existing gifts. No row changes.
--
-- ROLLBACK
--   begin;
--   drop function if exists public.send_gift(uuid, integer, text, text, uuid, uuid, uuid, uuid);
--   -- re-create send_gift(uuid, integer, text, text, uuid, uuid, uuid) exactly as in
--   -- carefind_20270305_news_engagement.sql, with its revoke/grant lines
--   drop index if exists public.idx_gifts_live_show_id;
--   alter table public.gifts drop column if exists live_show_id;
--   commit;
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- A. The link from a gift to its show.
alter table public.gifts add column if not exists live_show_id uuid references public.live_shows(id) on delete set null;
create index if not exists idx_gifts_live_show_id on public.gifts (live_show_id) where live_show_id is not null;
grant select (live_show_id) on public.gifts to anon, authenticated;

-- B. send_gift with a show target (the 20270305 body plus the show branch).
drop function if exists public.send_gift(uuid, integer, text, text, uuid, uuid, uuid);
create or replace function public.send_gift(p_recipient uuid, p_coins integer, p_gift_type text, p_gift_emoji text,
                                            p_post_id uuid default null, p_live_session_id uuid default null,
                                            p_news_id uuid default null, p_live_show_id uuid default null)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_sender uuid := auth.uid();
  v_reference text;
begin
  if v_sender is null then
    return 'unauthorized';
  end if;
  if p_recipient is null or v_sender = p_recipient then
    return 'self';
  end if;
  if p_coins is null or p_coins <= 0 then
    return 'invalid_coins';
  end if;
  if not exists (select 1 from auth.users where id = p_recipient) then
    return 'recipient_not_found';
  end if;
  -- A gift on an article goes to one of its authors, on a published story, and to nothing else at the same time.
  if p_news_id is not null then
    if p_post_id is not null or p_live_session_id is not null or p_live_show_id is not null then
      return 'invalid_target';
    end if;
    if not exists (select 1 from public.news where id = p_news_id and status = 'approved') then
      return 'news_not_found';
    end if;
    if not exists (select 1 from public.news where id = p_news_id and author_id = p_recipient)
       and not exists (select 1 from public.news_contributors where news_id = p_news_id and user_id = p_recipient) then
      return 'not_an_author';
    end if;
  end if;
  -- A gift in a live show goes to its host or guest, and to nothing else at the same time (20270307, A86).
  if p_live_show_id is not null then
    if p_post_id is not null or p_live_session_id is not null then
      return 'invalid_target';
    end if;
    if not exists (select 1 from public.live_shows where id = p_live_show_id) then
      return 'show_not_found';
    end if;
    if not exists (select 1 from public.live_shows
                    where id = p_live_show_id and p_recipient in (host_id, guest_id)) then
      return 'not_a_host';
    end if;
  end if;

  v_reference := 'gift_' || gen_random_uuid()::text;
  if not public._post_coin_transfer(v_sender, p_recipient, p_coins, 'gift_sent', 'gift_received', v_reference,
                                    jsonb_build_object('post_id', p_post_id, 'live_session_id', p_live_session_id,
                                                       'news_id', p_news_id, 'live_show_id', p_live_show_id)) then
    return 'insufficient';
  end if;

  insert into public.gifts (sender_id, recipient_id, post_id, live_session_id, news_id, live_show_id, gift_type,
                            gift_emoji, coins)
  values (v_sender, p_recipient, p_post_id, p_live_session_id, p_news_id, p_live_show_id, p_gift_type, p_gift_emoji,
          p_coins);

  insert into public.transactions (user_id, type, amount, reference, status)
  values (v_sender,    'gift_sent',     -p_coins, v_reference, 'success'),
         (p_recipient, 'gift_received',  p_coins, v_reference, 'success');

  return 'ok';
end;
$function$;

revoke all on function public.send_gift(uuid, integer, text, text, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.send_gift(uuid, integer, text, text, uuid, uuid, uuid, uuid) to authenticated, service_role;

commit;
