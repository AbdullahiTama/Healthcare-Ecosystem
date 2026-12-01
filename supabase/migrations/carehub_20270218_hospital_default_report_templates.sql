-- ============================================================================
-- carehub_20270218_hospital_default_report_templates
-- Hospital Model: default laboratory and radiology report templates, seeded for
-- every hospital that has no template of that type, waiting in review.
-- docs/architecture/Hospital-Radiology-and-Reports.md (§ Default templates)
--
-- STATUS: APPLIED 2026-12-01 as version 20261201001012 (statements unchanged,
--   comments removed). It seeded 8 versions: laboratory and radiology for
--   Lifeplus Hospital, T&T Specialist Hospital, Test Hospital and Test
--   Hospital - QA, each version 1, in review, with no author, passing
--   hospital_report_layout_problem, and 8 system "submit" audit events.
--   A rolled-back live probe on the QA hospital: the owner sees the
--   radiology default as not theirs, and the preview reports no problem;
--   a radiographer and the doctor cannot approve; the owner approved and
--   activated it; a scan reported and verified issued report.radiology v1
--   with the default footer, the findings and the hospital's name. No probe
--   rows remained; all 8 versions are still in review.
-- Written 2026-12-01.
--
-- OWNER DECISIONS (2026-12-01): seed all hospitals; the defaults wait in review
-- (not active), so each hospital's owner or administrator decides to use them.
--
-- WHAT
-- ----
-- For each hospital (businesses.business_type = 'hospital') and each report
-- type (laboratory, radiology) with no report_layout version at all for the
-- hospital-wide key (report.laboratory / report.radiology), version 1 is
-- inserted with status in_review:
--   - definition = the app's starting layout, defaultTemplate(type) in
--     apps/carehub/src/modules/hospital/services/reportTemplates.js (a test
--     there checks that this file holds exactly that layout);
--   - created_by, submitted_by NULL and authors '{}': CareHub wrote it, so
--     no member of the hospital is an author and the owner (or any hospital
--     administrator) may approve it under the four-eyes rule, then activate
--     it, in Hospital Setup > Report templates;
--   - one 'submit' audit event per version, with no actor (the system).
-- The insert passes the shape check trigger (hospital_config_shape_check ->
-- hospital_report_layout_problem), so an invalid default fails the migration.
-- Idempotent: a key that already has any version is left alone.
--
-- SECURITY
-- --------
-- No function, grant or policy changes. Nothing is activated: until a person
-- who can configure the hospital approves and activates a version, released
-- results issue no report document, exactly as before. The approval rule is
-- unchanged; it is satisfied because the content is CareHub's (reviewed in
-- this repository), not a hospital member's.
--
-- ROLLBACK
-- --------
-- Before approval: delete the versions with created_by_name = 'CareHub
-- (default)' and status 'in_review' (no issued report can reference them).
-- After activation they are referenced by issued reports and must stay.
-- ============================================================================

DO $seed$
DECLARE
  t     record;
  b     record;
  v_id  uuid;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('report.laboratory', '{"report_type": "laboratory", "title": "Laboratory report", "page": {"size": "A4", "orientation": "portrait", "margins_mm": {"top": 18, "right": 15, "bottom": 18, "left": 15}, "numbering": true}, "letterhead": {"name": "", "lines": [], "logo": null, "logo_position": "left", "accent": "#0f766e"}, "header": "", "footer": "This report was issued electronically.", "blocks": [{"type": "fields", "title": "Patient", "columns": 3, "fields": [{"field": "patient.full_name"}, {"field": "patient.patient_id"}, {"field": "encounter.reg_no"}, {"field": "patient.sex"}, {"field": "patient.age"}, {"field": "order.requested_by"}]}, {"type": "fields", "title": "Request", "columns": 3, "fields": [{"field": "request.tests"}, {"field": "specimen.types"}, {"field": "specimen.collected_at"}, {"field": "report.status"}]}, {"type": "results_table", "title": "Results", "columns": [{"field": "result.test"}, {"field": "result.component"}, {"field": "result.value"}, {"field": "result.unit"}, {"field": "result.range"}, {"field": "result.flag"}]}, {"type": "text", "field": "report.comments"}, {"type": "signatures", "fields": [{"field": "report.performed_by"}, {"field": "report.validated_by"}, {"field": "report.released_at"}, {"field": "report.number"}]}]}'::jsonb),
      ('report.radiology', '{"report_type": "radiology", "title": "Radiology report", "page": {"size": "A4", "orientation": "portrait", "margins_mm": {"top": 18, "right": 15, "bottom": 18, "left": 15}, "numbering": true}, "letterhead": {"name": "", "lines": [], "logo": null, "logo_position": "left", "accent": "#0f766e"}, "header": "", "footer": "This report was issued electronically.", "blocks": [{"type": "fields", "title": "Patient", "columns": 3, "fields": [{"field": "patient.full_name"}, {"field": "patient.patient_id"}, {"field": "encounter.reg_no"}, {"field": "patient.sex"}, {"field": "patient.age"}, {"field": "order.requested_by"}]}, {"type": "fields", "title": "Examination", "columns": 3, "fields": [{"field": "exam.name"}, {"field": "exam.modality"}, {"field": "exam.body_region"}, {"field": "exam.accession_no"}, {"field": "exam.performed_at"}, {"field": "order.priority"}]}, {"type": "text", "field": "exam.indication"}, {"type": "text", "field": "report.technique"}, {"type": "text", "field": "report.findings"}, {"type": "text", "field": "report.impression"}, {"type": "signatures", "fields": [{"field": "report.reported_by"}, {"field": "report.verified_by"}, {"field": "report.released_at"}, {"field": "report.number"}]}]}'::jsonb)) s(config_key, definition)
  LOOP
    FOR b IN SELECT x.id FROM public.businesses x WHERE x.business_type = 'hospital'
               AND NOT EXISTS (SELECT 1 FROM public.hospital_config_versions v
                                WHERE v.business_id = x.id AND v.config_type = 'report_layout' AND v.config_key = t.config_key)
             ORDER BY x.id
    LOOP
      INSERT INTO public.hospital_config_versions (business_id, config_type, config_key, version, status, definition, change_note,
                                                   created_by, created_by_name, authors, submitted_by, submitted_by_name, submitted_at)
      VALUES (b.id, 'report_layout', t.config_key, 1, 'in_review', t.definition,
              'Default layout supplied by CareHub. Review the preview, then approve and activate it to issue report documents.',
              NULL, 'CareHub (default)', '{}', NULL, 'CareHub (default)', now())
      RETURNING id INTO v_id;
      PERFORM public.hospital_audit(b.id, 'submit', 'config_version', v_id::text, NULL,
        jsonb_build_object('config_type', 'report_layout', 'config_key', t.config_key, 'version', 1, 'seeded', true));
    END LOOP;
  END LOOP;
END
$seed$;
