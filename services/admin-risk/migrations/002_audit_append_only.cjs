/**
 * Make the admin audit trail append-only at the database boundary.
 *
 * The hash chain detects a rewritten row after the fact, but detection is not
 * prevention: an operator with UPDATE rights can still edit an entry and leave
 * an investigation to discover the break later. Postgres triggers reject the
 * write up front. The one deliberate escape hatch is the `gp.audit_maintenance`
 * session setting, used only by throwaway-database fixtures and archival
 * tooling; ordinary application connections never set it.
 */

const GUARD = `
CREATE OR REPLACE FUNCTION admin.audit_logs_append_only() RETURNS trigger AS $$
BEGIN
  IF current_setting('gp.audit_maintenance', true) = 'on' THEN
    -- Row-level triggers must return the row (or NEW for an UPDATE); returning
    -- NULL here would silently skip the write instead of allowing it. TRUNCATE
    -- is statement-level, where the return value is ignored.
    IF TG_OP = 'UPDATE' THEN
      RETURN NEW;
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'admin.audit_logs is append-only (% is not permitted)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;
`;

exports.up = (pgm) => {
  pgm.sql(GUARD);
  pgm.sql(`
    DROP TRIGGER IF EXISTS audit_logs_no_update ON admin.audit_logs;
    CREATE TRIGGER audit_logs_no_update
      BEFORE UPDATE ON admin.audit_logs
      FOR EACH ROW EXECUTE FUNCTION admin.audit_logs_append_only();
  `);
  pgm.sql(`
    DROP TRIGGER IF EXISTS audit_logs_no_delete ON admin.audit_logs;
    CREATE TRIGGER audit_logs_no_delete
      BEFORE DELETE ON admin.audit_logs
      FOR EACH ROW EXECUTE FUNCTION admin.audit_logs_append_only();
  `);
  pgm.sql(`
    DROP TRIGGER IF EXISTS audit_logs_no_truncate ON admin.audit_logs;
    CREATE TRIGGER audit_logs_no_truncate
      BEFORE TRUNCATE ON admin.audit_logs
      FOR EACH STATEMENT EXECUTE FUNCTION admin.audit_logs_append_only();
  `);
};

exports.down = (pgm) => {
  pgm.sql("DROP TRIGGER IF EXISTS audit_logs_no_truncate ON admin.audit_logs;");
  pgm.sql("DROP TRIGGER IF EXISTS audit_logs_no_delete ON admin.audit_logs;");
  pgm.sql("DROP TRIGGER IF EXISTS audit_logs_no_update ON admin.audit_logs;");
  pgm.sql("DROP FUNCTION IF EXISTS admin.audit_logs_append_only();");
};

exports.shorthands = undefined;
