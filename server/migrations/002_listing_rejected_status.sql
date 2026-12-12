-- ============================================================
-- 002: allow 'rejected' listing status (listing approvals)
-- ============================================================
-- ListingApprovalsView sets properties.status to 'available'
-- (approve) or 'rejected' (reject) via PATCH /admin/data/properties/:id.
-- Older databases reject 'rejected':
--   * enum DBs (property_status without 'rejected') -> invalid enum value
--   * Supabase-imported VARCHAR DBs with properties_status_check
--     CHECK (status IN ('available','pending','rented','sold','inactive'))
-- Both surface in the dashboard as "Failed to update admin data".
--
-- This file is split on purpose:
--   * Part A (enum) MUST run outside a transaction block.
--     migrate.js executes it with a standalone query.
--   * Part B (CHECK) is transaction-safe and runs with 001.
-- ============================================================

-- Part B: fix VARCHAR CHECK constraints (no-op on enum DBs).

BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'properties_status_check') THEN
        ALTER TABLE public.properties DROP CONSTRAINT properties_status_check;
    END IF;
END;


BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'properties'
          AND column_name = 'status'
          AND udt_name IN ('varchar', 'text')
    ) THEN
        ALTER TABLE public.properties ADD CONSTRAINT properties_status_check
            CHECK (status IN ('available', 'pending', 'rented', 'sold', 'inactive', 'rejected'));
    END IF;
END ;
