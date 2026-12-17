-- ─────────────────────────────────────────────────────────────────────────────
-- carehub_20270333_publication_function_grants_capture
-- Brings into the repository, unchanged, the migration applied to production on 2026-12-14 as
-- carehub_20261214_publication_function_grants (version 20261214224204). No branch of the repository had it (CODE_AUDIT A129).
-- What it holds: the follow-up that removes anon's default EXECUTE on set_product_publication and
-- can_manage_ecommerce_image, and every API role's on the trigger function product_publications_guard.
-- Docs:  docs/architecture/Product-Publication-and-Business-Websites.md (section 1)
-- Tests: apps/carefind/src/test/carehub-platform/productPublication.db.test.js (PGlite)
--
-- Status: LIVE in production since 2026-12-14 (version 20261214224204); do not apply it there again. Any other database built
-- from this repository applies it in order, like every other migration.
-- Provenance: everything after the marker line below is byte-identical to the statements production recorded for
-- version 20261214224204 in supabase_migrations.schema_migrations (md5 3f2824b0376b80e1e70cfde522545068, 1,135 bytes), read on 2026-12-17.
-- ─────────────────────────────────────────────────────────────────────────────
-- ── live text (byte-identical to production; do not edit below this line) ──────────────────────────────────
-- Phase 1 security follow-up: Supabase's default function privileges explicitly grant EXECUTE
-- to anon and authenticated on new public functions. Revoking from PUBLIC alone does not remove
-- those explicit grants, so the publication RPC and image helper were still callable by anon
-- after the main migration. Neither function should be exposed to anon:
--   * set_product_publication() rejects an unauthenticated caller, but least privilege requires
--     the grant to be absent as well.
--   * can_manage_ecommerce_image() returns false for anon, but it is a tenant-path helper.
--   * product_publications_guard() is a trigger function and should not be directly executable.

REVOKE ALL ON FUNCTION public.set_product_publication(uuid, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_manage_ecommerce_image(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.product_publications_guard() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.set_product_publication(uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_ecommerce_image(text) TO authenticated;
