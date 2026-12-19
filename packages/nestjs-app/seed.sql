TRUNCATE "user", "group";

-- Ids are derived from n so fastify-yoga's seed can reference these users across databases.
INSERT INTO
  "user"
SELECT
  md5('user-' || n)::uuid,
  'John',
  'Doe'
FROM
  generate_series (1, 100) n;

INSERT INTO
  "group"
SELECT
  gen_random_uuid (),
  'Group ' || n,
  'The description of group 1'
FROM
  generate_series (1, 10) n;
