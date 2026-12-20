CREATE TABLE fieldyield_hits (
  endpoint text NOT NULL,
  viewer bytea NOT NULL,
  seen_at timestamptz NOT NULL
);
CREATE INDEX fieldyield_hit_window ON fieldyield_hits (endpoint, seen_at);

-- Serialize admission for an endpoint, including its aggregate quota. Use the
-- database clock after acquiring the lock, so hosts need no synchronized timers.
CREATE FUNCTION fieldyield_admit(route_name text, viewer_hash bytea, quota integer)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  tick timestamptz;
  oldest timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(3457, hashtext(route_name));
  tick := clock_timestamp();
  DELETE FROM fieldyield_hits
    WHERE endpoint = route_name AND seen_at <= tick - interval '1 minute';

  SELECT CASE
    WHEN count(*) FILTER (WHERE viewer = viewer_hash) >= quota
      THEN min(seen_at) FILTER (WHERE viewer = viewer_hash)
    WHEN count(*) >= quota * 4 THEN min(seen_at)
  END INTO oldest FROM fieldyield_hits WHERE endpoint = route_name;

  IF oldest IS NOT NULL THEN
    RETURN greatest(1, ceil(extract(epoch FROM oldest + interval '1 minute' - tick))::integer);
  END IF;
  INSERT INTO fieldyield_hits VALUES (route_name, viewer_hash, tick);
  RETURN 0;
END;
$$;
