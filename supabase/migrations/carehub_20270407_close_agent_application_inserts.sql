-- ============================================================================
-- carehub_20270407: stop anonymous referral-agent applications
--
-- Why
--   CareHub no longer recruits territory referral agents; new partners join through the affiliate programme
--   (/affiliate, carehub_20270401). The public application form (ApplyAgent.jsx) was removed and /apply-agent now
--   redirects to /affiliate. The table's anonymous INSERT policy, created by carehub_20260805 as
--   `with check (true)` for anon and authenticated, was left open: anyone holding the public anon key could still
--   add rows, with any status and any contact address.
--
--   Those rows are now actionable. Admin > Applications can invite every waiting agent applicant to the affiliate
--   programme by email, so an open insert would let a stranger queue CareHub email to addresses of their choosing.
--
-- What
--   Drops only the "agent_applications anon submit" policy. RLS stays enabled, so with no INSERT policy for anon or
--   authenticated, PostgREST inserts by those roles are refused (42501).
--
-- What is kept
--   * Every existing row (14 at the time of writing: 4 approved, 10 submitted). No data is changed.
--   * "agent_applications admin manage" (ALL, is_platform_admin()), so platform admins still read, review, invite
--     and, if ever needed, insert.
--   * The agents, agent_referrals, agent_earnings and payout tables and their policies: existing referral agents
--     keep working.
--
-- Forward-only and idempotent. Rollback, should the form ever return: re-create the policy as in carehub_20260805.
-- ============================================================================

begin;

do $$
begin
  if to_regclass('public.agent_applications') is null then
    raise exception 'public.agent_applications is missing';
  end if;
  if not exists (
    select 1 from pg_class where oid = 'public.agent_applications'::regclass and relrowsecurity
  ) then
    raise exception 'row level security is not enabled on public.agent_applications; dropping the policy would not close inserts';
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'agent_applications'
       and policyname = 'agent_applications admin manage'
  ) then
    raise exception 'admin policy "agent_applications admin manage" is missing; refusing to leave admins without access';
  end if;
end
$$;

drop policy if exists "agent_applications anon submit" on public.agent_applications;

comment on table public.agent_applications is
  'Legacy territory referral-agent applications. Closed to new public submissions by carehub_20270407: CareHub recruits '
  'through the affiliate programme. Platform admins review existing rows or invite applicants to the affiliate programme.';

commit;

-- ============================================================================
-- VERIFY AFTER APPLYING
--   select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'agent_applications';
--     -> one row: "agent_applications admin manage", ALL
--   select status, count(*) from public.agent_applications group by status;
--     -> unchanged counts
-- ============================================================================
