-- Each job owns its own lease. An abandoned lease expires just after the
-- four-minute stream deadline, even if the worker disappears.
CREATE TABLE fieldyield_estimates (
  job uuid PRIMARY KEY,
  viewer bytea NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE FUNCTION fieldyield_start_estimate(job_id uuid, viewer_hash bytea)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  tick timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(3457, hashtext('active-estimates'));
  tick := clock_timestamp();
  DELETE FROM fieldyield_estimates WHERE expires_at <= tick;
  IF (SELECT count(*) FROM fieldyield_estimates WHERE viewer = viewer_hash) >= 2 THEN
    RETURN false;
  END IF;
  INSERT INTO fieldyield_estimates VALUES (job_id, viewer_hash, tick + interval '250 seconds');
  RETURN true;
END;
$$;
