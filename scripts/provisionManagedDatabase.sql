-- Run as the PostgreSQL bootstrap administrator using a private local connection.
-- The two passwords are supplied by the provisioning process.
\getenv schema_password TRACKFUSION_SCHEMA_PASSWORD
\getenv runtime_password TRACKFUSION_RUNTIME_PASSWORD

SELECT pg_advisory_lock(hashtext('trackfusionweb_role_provisioning')::bigint);
BEGIN;
SET LOCAL password_encryption = 'scram-sha-256';

-- A retry keeps existing role credentials and ownership intact.
SELECT format('CREATE ROLE trackfusionweb_schema LOGIN PASSWORD %L', :'schema_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'trackfusionweb_schema') \gexec
SELECT format('CREATE ROLE trackfusionweb LOGIN PASSWORD %L', :'runtime_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'trackfusionweb') \gexec
COMMIT;

SELECT 'CREATE DATABASE trackfusionweb_db OWNER trackfusionweb_schema'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'trackfusionweb_db') \gexec
\connect trackfusionweb_db
REVOKE ALL ON DATABASE trackfusionweb_db FROM PUBLIC;
GRANT CONNECT ON DATABASE trackfusionweb_db TO trackfusionweb;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
