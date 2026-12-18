-- carehub_20270408_sale_recipient_details
--
-- Status: APPLIED to production 2026-12-18 with the owner's approval (Supabase migration
-- carehub_20270408_sale_recipient_details; the trigger function's source matches this file). Self-check passed;
-- the VERIFY probe below passed as an Owner and a non-Owner staff member (CODE_AUDIT A138). Tested beforehand on
-- PGlite (apps/carefind/src/test/pos/saleRecipientDetails.db.test.js) against the live sales grants and row policy.
--
-- PROBLEM (owner brief 2026-12-17, "Recipient details")
-- ----------------------------------------------------
-- A sale on a customer's account is often collected by someone else: Ibrahim's account, collected by Tama. The till
-- had nowhere to record who collected the products, a note about it, or their signature, so a credit transaction
-- could not later show who took the goods. The customer (client_name / client_id) must stay the account holder: the
-- sale, its debt and the customer's balance are theirs, whoever collects.
--
-- FIX
-- ---
--   1. sales.recipient_name and sales.recipient_note (optional text, trimmed, 120 and 500 characters at most).
--   2. sale_recipient_signatures (sale_id, business_id, signature, created_at): the drawn signature, a PNG data URL of
--      at most 300000 characters, one per sale. Kept out of the sales row because every sales list in the app reads
--      whole rows (select=*); a signature is 18 to 70 KB, so a month's sales report would otherwise carry megabytes of
--      images nobody looks at. It is read only when one transaction is opened, printed or shared.
--   3. The till still records a sale in ONE insert (and parks that one row in its offline queue): it sends the
--      signature in sales.recipient_signature, and the BEFORE INSERT trigger sales_store_recipient_signature moves it
--      into sale_recipient_signatures, clears the column and sets sales.recipient_signed. So the sale and its signature
--      are saved together or not at all (a refused or duplicate sale leaves no signature behind), and the column is
--      always empty once stored (CHECK). The link is DEFERRABLE INITIALLY DEFERRED because the signature row is
--      written a moment before its sale row, in the same statement.
--   4. sales.recipient_signed (boolean, default false): set only by that trigger, so a list can say "signed" and the
--      app reads the image only for a sale that has one.
-- Every sale recorded before this migration keeps NULL name and note and recipient_signed = false: nothing is assumed
-- for historical sales.
--
-- SECURITY IMPLICATIONS
-- ---------------------
--   * sales: no grant changes. authenticated already holds table-level INSERT, so the till can send the new columns
--     when it records a sale; it holds UPDATE on eight held-content columns only (carehub_20270101), so recipient
--     details cannot be changed or removed after the sale is recorded, by the till or any client. The row policy
--     "sales of own business" (business_id IN current_business_ids(), or a platform admin) is unchanged and covers the
--     name and note like every other column of the sale. anon keeps no privilege.
--   * recipient_signed cannot be forged: the trigger sets it from whether a signature was actually stored.
--   * sale_recipient_signatures: row level security on; authenticated may only SELECT, and only rows of a business it
--     belongs to (the same rule and helper as sale_payments, which is also written only by a sales trigger). No
--     INSERT, UPDATE or DELETE for any client role: a signature is written only by the trigger, from the sale being
--     inserted under that sale's own row policy, and never changed afterwards. anon gets nothing. Platform admins do
--     not get signatures through the sales policy's admin clause.
--   * The signature must be a PNG data URL (CHECK), so a stored value is never HTML, a script or a remote address; the
--     app also draws it only as an image (receipts, documents).
--   * sales_store_recipient_signature is SECURITY DEFINER (it writes a table clients cannot write), with a fixed
--     search_path; it only inserts the row for NEW.id / NEW.business_id, which the sales row policy has already
--     checked for this insert. EXECUTE is revoked from PUBLIC, anon and authenticated (a trigger needs none).
--   * service_role and SECURITY DEFINER functions are unaffected. The sales corrections (edit_sale, delete_sale,
--     refund_sale, record_sale_payment) update the row in place and do not touch these columns.
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS sales_store_recipient_signature ON public.sales;
--   DROP FUNCTION IF EXISTS public.sales_store_recipient_signature();
--   DROP TABLE IF EXISTS public.sale_recipient_signatures;
--   ALTER TABLE public.sales DROP COLUMN IF EXISTS recipient_signed, DROP COLUMN IF EXISTS recipient_signature,
--     DROP COLUMN IF EXISTS recipient_note, DROP COLUMN IF EXISTS recipient_name;
--   (Recorded recipient details are lost with it. The app keeps recording sales without recipient details.)
--
-- VERIFY AFTER APPLYING (rolled-back probe, as a business owner and as a non-Owner staff member):
--   * Charge a sale with a name, note and signature: one sales row with the name and note, recipient_signature NULL,
--     recipient_signed true; one sale_recipient_signatures row with the image, readable by that business only.
--   * Charge a sale without recipient details: recipient_signed false, no signature row.
--   * PATCH recipient_name or recipient_signed on any sale: refused (permission denied).
--   * INSERT, UPDATE or DELETE on sale_recipient_signatures: refused. A member of another business reads no row.
--   * A sale whose signature is not a PNG data URL: refused, and no sale is recorded.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS recipient_name text,
  ADD COLUMN IF NOT EXISTS recipient_note text,
  ADD COLUMN IF NOT EXISTS recipient_signature text,
  ADD COLUMN IF NOT EXISTS recipient_signed boolean NOT NULL DEFAULT false;

ALTER TABLE public.sales
  ADD CONSTRAINT sales_recipient_name_check
    CHECK (recipient_name IS NULL OR (recipient_name = btrim(recipient_name) AND char_length(recipient_name) BETWEEN 1 AND 120)),
  ADD CONSTRAINT sales_recipient_note_check
    CHECK (recipient_note IS NULL OR (recipient_note = btrim(recipient_note) AND char_length(recipient_note) BETWEEN 1 AND 500)),
  -- Write-only: sales_store_recipient_signature moves the image into sale_recipient_signatures before the row is stored.
  ADD CONSTRAINT sales_recipient_signature_moved
    CHECK (recipient_signature IS NULL);

COMMENT ON COLUMN public.sales.recipient_name IS
  'Who collected the products, when not the account holder (optional). The customer (client_name/client_id) stays the account holder. Set when the sale is recorded; not updatable by clients.';
COMMENT ON COLUMN public.sales.recipient_note IS
  'Note about the collection (optional). Set when the sale is recorded; not updatable by clients.';
COMMENT ON COLUMN public.sales.recipient_signature IS
  'Write-only: a PNG data URL sent with a new sale is moved into sale_recipient_signatures by sales_store_recipient_signature; always NULL when stored.';
COMMENT ON COLUMN public.sales.recipient_signed IS
  'True when a recipient signature is stored in sale_recipient_signatures for this sale. Set only by sales_store_recipient_signature.';

CREATE TABLE IF NOT EXISTS public.sale_recipient_signatures (
  sale_id uuid PRIMARY KEY REFERENCES public.sales(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  business_id uuid NOT NULL,
  signature text NOT NULL
    CONSTRAINT sale_recipient_signatures_png_check
    CHECK (char_length(signature) <= 300000 AND signature ~ '^data:image/png;base64,[A-Za-z0-9+/=]+$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_recipient_signatures_business_idx ON public.sale_recipient_signatures (business_id);

COMMENT ON TABLE public.sale_recipient_signatures IS
  'The recipient signature drawn when a sale was collected (optional, one per sale). Written only by the sales trigger sales_store_recipient_signature; read by members of the business. Kept apart from sales so sale lists never carry the image.';

ALTER TABLE public.sale_recipient_signatures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_recipient_signatures FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sale_recipient_signatures TO authenticated;
DROP POLICY IF EXISTS "sale recipient signatures readable by own business" ON public.sale_recipient_signatures;
CREATE POLICY "sale recipient signatures readable by own business" ON public.sale_recipient_signatures
  FOR SELECT TO authenticated
  USING (business_id IN (SELECT public.current_business_ids()));

CREATE OR REPLACE FUNCTION public.sales_store_recipient_signature()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.recipient_signature IS NULL THEN
    NEW.recipient_signed := false;
    RETURN NEW;
  END IF;
  -- The image's format and size are checked by sale_recipient_signatures_png_check: a bad one refuses the whole sale.
  INSERT INTO public.sale_recipient_signatures (sale_id, business_id, signature)
  VALUES (NEW.id, NEW.business_id, NEW.recipient_signature);
  NEW.recipient_signature := NULL;
  NEW.recipient_signed := true;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.sales_store_recipient_signature() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sales_store_recipient_signature ON public.sales;
CREATE TRIGGER sales_store_recipient_signature BEFORE INSERT ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_store_recipient_signature();

-- Self-check: the access is exactly as described above, or the migration fails and nothing is committed with it.
DO $$
DECLARE
  c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['recipient_name', 'recipient_note', 'recipient_signature', 'recipient_signed'] LOOP
    IF has_column_privilege('authenticated', 'public.sales', c, 'UPDATE') THEN
      RAISE EXCEPTION 'sale_recipient_details: authenticated must not hold UPDATE on sales.%', c;
    END IF;
    IF has_column_privilege('anon', 'public.sales', c, 'SELECT') OR has_column_privilege('anon', 'public.sales', c, 'INSERT') THEN
      RAISE EXCEPTION 'sale_recipient_details: anon must not read or write sales.%', c;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('authenticated', 'public.sale_recipient_signatures', 'SELECT') THEN
    RAISE EXCEPTION 'sale_recipient_details: authenticated must be able to read sale_recipient_signatures';
  END IF;
  IF has_table_privilege('authenticated', 'public.sale_recipient_signatures', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.sale_recipient_signatures', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'sale_recipient_details: sale_recipient_signatures must be read-only for authenticated and closed to anon';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sale_recipient_signatures'::regclass) THEN
    RAISE EXCEPTION 'sale_recipient_details: row level security must be on for sale_recipient_signatures';
  END IF;
END $$;
