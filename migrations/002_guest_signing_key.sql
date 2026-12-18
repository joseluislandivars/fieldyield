-- One random signing key per installation so all replicas recognize the same
-- browser cookie. No visitor records are needed to issue or verify a cookie.
CREATE TABLE fieldyield_guest_key (
  singleton boolean PRIMARY KEY CHECK (singleton),
  secret bytea NOT NULL
);
INSERT INTO fieldyield_guest_key VALUES (true, uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()));
