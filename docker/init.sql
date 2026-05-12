-- PostgreSQL initialization script for the Dubai Fraud Storm project.
-- Prisma migrations manage the actual schema; this script ensures the
-- database and required extensions exist before the app connects.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Idempotent role grant (user already created by POSTGRES_USER env var)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = current_user
  ) THEN
    RAISE NOTICE 'Role % already exists', current_user;
  END IF;
END
$$;
