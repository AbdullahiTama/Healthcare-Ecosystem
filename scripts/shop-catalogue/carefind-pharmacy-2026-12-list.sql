-- CareFind Shop demonstration catalogue: list 23 in-stock products of Carefind pharmacy
-- ===================================================================================
--
-- What: creates an Active CareFind Shop listing (ecommerce_products) and one image (ecommerce_product_images) for 23
-- products that Carefind pharmacy (business 384dc8d7-092e-47bc-84ef-2799a62ba123) already stocks in CareHub. It is the
-- same result as the pharmacy listing each product in CareHub > E-commerce (description, category, image, Activate).
--
-- Not a migration: it changes data for one business, not the schema. It is kept here so the catalogue can be
-- reviewed, repeated and undone (carefind-pharmacy-2026-12-unlist.sql). Notes: docs/architecture/Shop-Demo-Catalogue.md.
--
-- Data rules:
--   * Real stock only. No product, stock or price is created or changed. The shop price is the product's current
--     selling price (products.price, naira) in kobo, read at the time this runs.
--   * Only products the database does not treat as prescription-restricted (ecommerce_product_sellable) and that are in
--     stock; descriptions repeat what the pack says. Units are stated where the shop sells less than the pack shown.
--   * Images are served by CareFind itself from apps/carefind/public/images/shop/ (CC0 photos from Wikimedia
--     Commons, credited in the doc). Run this only after that folder is deployed: the script checks nothing remote.
--
-- Security: runs as the database owner (Supabase SQL), so it passes RLS; the table triggers still apply and are relied
-- on: the vendor must be approved for e-commerce and must not be a representative account. Public visibility is still
-- decided by the existing "ecommerce_products public read" policy (Active, not restricted, approved vendor, no
-- prescription, sellable). Nothing is widened.
--
-- Idempotent: a product that already has a listing is left exactly as it is (ON CONFLICT DO NOTHING) and gets no image.
-- The final check fails the whole transaction unless every catalogue product ends up with an Active listing whose image
-- points at the CareFind shop folder, so a partial run cannot be committed.
--
-- Status: not applied.

begin;

create temporary table shop_demo_catalogue (
  product_id  uuid primary key,
  category    text not null,
  image       text not null,
  description text not null,
  warnings    text
) on commit drop;

insert into shop_demo_catalogue (product_id, category, image, description, warnings) values
  ('34c45114-1773-49b9-8e94-5f2f4f4ddba3', 'medicine', 'panadol-pain-fever-caplets',
   'Panadol Pain & Fever caplets (paracetamol 500 mg) for relief of mild to moderate pain and fever. Sold per strip of 10 caplets.',
   'Do not take more than the dose on the pack, or with any other medicine that contains paracetamol. Ask the pharmacist before use if you are pregnant, breastfeeding or have liver problems.'),
  ('8b0691a0-c697-4a25-ad7a-3ff179184c2e', 'medicine', 'ibucap-cold-and-flu-syrup',
   'Ibucap Cold and Flu syrup, 100 ml. For relief of catarrh, cold and fever.',
   'Read the leaflet before use. Ask the pharmacist before giving it to a child or if you take other medicines.'),
  ('ad92b001-8f4b-4c2d-b4c3-4905753fa887', 'medicine', 'cofex-cough-syrup',
   'Cofex cough syrup for children and adults, 100 ml. For relief of cough and its congestive symptoms.',
   'Follow the dose for the age on the pack. Ask the pharmacist if the cough lasts more than a week.'),
  ('c584a281-2040-4d3f-8621-e01332c47a80', 'medicine', 'procold-cold-tablets',
   'Procold cold tablets for cold and catarrh. Sold per sachet of 4 tablets.',
   'Read the leaflet before use. Do not take with other cold or flu medicines without asking the pharmacist.'),
  ('83dea13c-6c10-4942-a9b7-ff2e47f05e5d', 'medicine', 'diclomol-gel',
   'Diclomol Gel, a pain-relief gel for muscular and joint pains. Rub gently into the painful area.',
   'For external use only. Do not apply to broken skin or near the eyes. Wash hands after use.'),
  ('0b648a9c-d1f5-408f-bd61-167936c03c71', 'medicine', 'lofnac-gel',
   'Lofnac Gel, 30 g, for quick relief from pain, swelling and inflammation.',
   'For external use only. Do not apply to broken skin or near the eyes. Wash hands after use.'),
  ('2afe3c01-769d-4554-ba2a-6b6a1a9c25d2', 'medicine', 'lofnac-roll-on',
   'Lofnac Roll-On, 50 ml, for relief from headache, back pain, joint and muscle pain, inflammation and sprains.',
   'For external use only. Do not apply to broken skin or near the eyes.'),
  ('9d6ec3f7-3e00-4a9a-9880-c31f4e6e9b8f', 'medicine', 'antallerge-eye-drops',
   'Antallerge sterile eye drops (antazoline and tetrahydrozoline) for itchy, red eyes caused by allergy.',
   'Do not touch the dropper tip. Remove contact lenses before use. See a doctor if your eyes are painful or your sight changes.'),
  ('00ef4222-cb48-4c6d-aa49-8e036ee888bc', 'medicine', 'diastop-suspension',
   'Diastop antidiarrhoeal suspension (Kaolin Light B.P. 200 mg/ml), 100 ml.',
   'Drink plenty of fluids. See a doctor if diarrhoea lasts more than two days, or at once for a young child, blood in the stool or a high fever.'),
  ('e8ed9754-86e1-42d5-a9c6-382497cc6994', 'medicine', 'gestid-suspension-200ml',
   'Gestid suspension, 200 ml. Fast relief from heartburn, gas, indigestion and acidity.',
   'Shake well before use. Ask the pharmacist if symptoms continue for more than two weeks.'),
  ('ddc74e17-ce28-470a-9f57-c34ac815e619', 'medicine', 'polygel-suspension-200ml',
   'Polygel antacid suspension, 200 ml, with simethicone. Rapid relief from hyperacidity and flatulence. Mint flavour.',
   'Shake well before use. Take other medicines at least two hours apart from an antacid.'),
  ('bc3cc425-d196-45cd-b938-faa75abb716f', 'medicine', 'rulox-suspension-100ml',
   'Rulox antacid and anti-flatulent suspension, 100 ml, with simethicone, for heartburn, indigestion and acidity.',
   'Shake well before use. Take other medicines at least two hours apart from an antacid.'),
  ('0eac2d97-5b75-4773-96b5-fb0fa4dbf3e4', 'medicine', 'gascol-antacid-suspension',
   'Gascol antacid suspension for hyperacidity, indigestion, heartburn, reflux and gas.',
   'Shake well before use. Ask the pharmacist if symptoms continue for more than two weeks.'),
  ('ae1bc190-eca3-40c6-8cf1-277a8aabf674', 'medicine', 'danacid-tablets',
   'Danacid compound magnesium trisilicate tablets B.P. for hyperacidity, heartburn and gaseous distension. Sold per strip of 8 tablets.',
   'Chew the tablets before swallowing. Take other medicines at least two hours apart from an antacid.'),
  ('0c189588-d0ac-49e0-96fa-ff5f09b44f73', 'medicine', 'moko-mist-pot-cit-200ml',
   'Moko Mist. Pot. Cit. B.P.C. (potassium citrate mixture), 200 ml.',
   'Dilute with water before taking. Ask the pharmacist before use if you have kidney or heart problems.'),
  ('44e5fb03-881b-47e3-93eb-95d7db46c794', 'medicine', 'moko-liquid-paraffin-200ml',
   'Moko Liquid Paraffin B.P., 200 ml, a lubricant laxative for constipation.',
   'For short-term use only. Do not give to children under 3 years. Do not take at bedtime or lying down.'),
  ('982d3f54-e3aa-4130-a568-85d76c543adb', 'medicine', 'moko-benzyl-benzoate-lotion',
   'Moko Benzyl Benzoate Lotion (25%), 100 ml, for scabies.',
   'For external use only. Keep away from the eyes and mouth. Ask the pharmacist before using on a child.'),
  ('f79e43a0-0edd-4912-8f38-bf2324d81c7b', 'medicine', 'moko-calamine-lotion',
   'Moko Calamine Lotion B.P., 100 ml. Soothes itchy, irritated skin. Apply liberally to the affected parts.',
   'For external use only. Shake the bottle before use.'),
  ('1f859498-b30d-403c-8f4b-bcb3e2da7c12', 'medicine', 'nixoderm-ointment',
   'Nixoderm ointment for skin problems.',
   'For external use only. Ask the pharmacist if the skin problem does not improve.'),
  ('96e131ce-0060-4b0a-ba49-f003161cec75', 'wellness', 'dexorange-syrup-200ml',
   'Dexorange blood-building syrup, 200 ml, with vitamin B12 and folic acid.',
   'Follow the dose on the pack. Keep out of the reach of children: iron can be harmful to them.'),
  ('ae0904f2-ba07-4acb-82af-b2a409eb2e47', 'medicine', 'moko-epsom-salts',
   'Moko Epsom Salts (magnesium sulphate B.P.), 25 g sachet.',
   'Follow the directions on the sachet. Ask the pharmacist before use if you have kidney problems.'),
  ('052aca46-794b-4d6e-83cf-aa64c2121502', 'medicine', 'moko-gentian-violet-paint',
   'Moko Gentian Violet Paint (crystal violet 0.5% w/v), 60 ml, an antiseptic paint for the skin.',
   'For external use only. Stains skin and clothing. Do not use on open wounds or near the eyes.'),
  ('c99ac61d-5d5f-4f77-afe1-d9460b4d63bd', 'medicine', 'moko-iodine-tincture',
   'Moko Iodine Tincture B.P.C., 15 ml, an antiseptic for the skin.',
   'For external use only. Do not use on large wounds or if you are allergic to iodine.');

with listed as (
  insert into public.ecommerce_products
    (business_id, product_id, status, description, category, ecommerce_price_kobo,
     prescription_required, warnings, is_restricted, active_at)
  select p.business_id, p.id, 'Active', c.description, c.category, round(p.price * 100)::int,
         false, c.warnings, false, now()
    from shop_demo_catalogue c
    join public.products p on p.id = c.product_id
   where p.business_id = '384dc8d7-092e-47bc-84ef-2799a62ba123'
  on conflict (business_id, product_id) do nothing
  returning id, product_id
)
insert into public.ecommerce_product_images (ecommerce_product_id, url, position)
select l.id, 'https://www.carefind.app/images/shop/' || c.image || '.jpg', 0
  from listed l
  join shop_demo_catalogue c on c.product_id = l.product_id;

-- Every catalogue product must now have an Active listing with a CareFind-hosted image, priced at its selling price.
do $$
declare
  v_expected int;
  v_ok int;
begin
  select count(*) into v_expected from shop_demo_catalogue;
  select count(*) into v_ok
    from shop_demo_catalogue c
    join public.ecommerce_products e
      on e.product_id = c.product_id and e.business_id = '384dc8d7-092e-47bc-84ef-2799a62ba123'
    join public.products p on p.id = c.product_id
   where e.status = 'Active'
     and not e.is_restricted
     and not e.prescription_required
     and e.ecommerce_price_kobo = round(p.price * 100)::int
     and public.ecommerce_product_sellable(c.product_id)
     and exists (select 1 from public.ecommerce_product_images i
                  where i.ecommerce_product_id = e.id
                    and i.url = 'https://www.carefind.app/images/shop/' || c.image || '.jpg');
  if v_ok <> v_expected then
    raise exception 'shop demo catalogue: % of % products listed as expected; nothing committed', v_ok, v_expected;
  end if;
  raise notice 'shop demo catalogue: % products listed', v_ok;
end $$;

commit;
