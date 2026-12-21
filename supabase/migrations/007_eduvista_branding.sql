-- =============================================================================
-- 007_eduvista_branding.sql
-- Sets the official EduVista platform identity in platform_settings.
-- Safe and idempotent: preserves custom user changes if already customized.
-- =============================================================================

UPDATE platform_settings
SET app_name = 'EduVista',
    brand_tagline = 'Learn • Practice • Excel',
    primary_color = '#2563EB',
    updated_at = now()
WHERE app_name IN ('Coaching ERP + LMS', '') OR brand_tagline LIKE 'Centralized Multi-Institute%';
