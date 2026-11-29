-- What a day's save needs beside splice.sql's lines (time_review__save_evidence
-- reads the day itself, running splice.sql and then this file with the same one
-- param, the target local_date). Read-only, and never served to a model.
--
-- Result: three text columns, `kind`, `k` and `v`, one row each:
--   outcome  k = source_name, v = its source_fetch_log status for the date
--   capture  k = syncopaid_captures.id (the member id splice.sql's sc lines
--            name), v = SyncoPaid's own capture id, from raw_payload's `id`
-- The capture id is what a screenshot's PNG and its capture_reading record go
-- by. It stays out of splice.sql's summary, where it would break every merge.

WITH target(local_date) AS (
  SELECT ?
)
SELECT 'outcome' AS kind, source_name AS k, status AS v
FROM source_fetch_log
WHERE local_date = (SELECT local_date FROM target)

UNION ALL

SELECT 'capture', CAST(id AS TEXT), CAST(json_extract(raw_payload, '$.id') AS TEXT)
FROM syncopaid_captures
WHERE local_date = (SELECT local_date FROM target);
