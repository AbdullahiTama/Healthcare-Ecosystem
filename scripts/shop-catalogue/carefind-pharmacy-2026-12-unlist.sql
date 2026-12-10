-- Undo the CareFind Shop demonstration catalogue (carefind-pharmacy-2026-12-list.sql)
-- ==================================================================================
--
-- Pauses the 23 listings, which removes them from the public shop at once (the public read policy shows Active
-- listings only). Nothing is deleted: shop orders, reviews and the listing's history may refer to these rows, and the
-- pharmacy can reactivate any of them from CareHub > E-commerce. To also remove the photos, delete each listing's
-- image in CareHub, or delete the rows below by URL.
--
-- The products are named by id rather than by a tag on the listing, because CareHub's save overwrites
-- ecommerce_products.attributes. A listing the pharmacy has since paused or edited is still matched by its product.

begin;

update public.ecommerce_products
   set status = 'Paused'
 where business_id = '384dc8d7-092e-47bc-84ef-2799a62ba123'
   and status = 'Active'
   and product_id in (
     '34c45114-1773-49b9-8e94-5f2f4f4ddba3', '8b0691a0-c697-4a25-ad7a-3ff179184c2e', 'ad92b001-8f4b-4c2d-b4c3-4905753fa887',
     'c584a281-2040-4d3f-8621-e01332c47a80', '83dea13c-6c10-4942-a9b7-ff2e47f05e5d', '0b648a9c-d1f5-408f-bd61-167936c03c71',
     '2afe3c01-769d-4554-ba2a-6b6a1a9c25d2', '9d6ec3f7-3e00-4a9a-9880-c31f4e6e9b8f', '00ef4222-cb48-4c6d-aa49-8e036ee888bc',
     'e8ed9754-86e1-42d5-a9c6-382497cc6994', 'ddc74e17-ce28-470a-9f57-c34ac815e619', 'bc3cc425-d196-45cd-b938-faa75abb716f',
     '0eac2d97-5b75-4773-96b5-fb0fa4dbf3e4', 'ae1bc190-eca3-40c6-8cf1-277a8aabf674', '0c189588-d0ac-49e0-96fa-ff5f09b44f73',
     '44e5fb03-881b-47e3-93eb-95d7db46c794', '982d3f54-e3aa-4130-a568-85d76c543adb', 'f79e43a0-0edd-4912-8f38-bf2324d81c7b',
     '1f859498-b30d-403c-8f4b-bcb3e2da7c12', '96e131ce-0060-4b0a-ba49-f003161cec75', 'ae0904f2-ba07-4acb-82af-b2a409eb2e47',
     '052aca46-794b-4d6e-83cf-aa64c2121502', 'c99ac61d-5d5f-4f77-afe1-d9460b4d63bd');

-- Optional, to remove the photos as well:
-- delete from public.ecommerce_product_images where url like 'https://www.carefind.app/images/shop/%';

commit;
