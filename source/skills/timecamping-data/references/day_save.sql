-- What a day's save needs beside splice.sql's lines (time_review__save_evidence
-- reads the day itself, running splice.sql and then this file with the same one
-- param, the target local_date). Read-only, and never served to a model.
--
-- Result: three text columns, `kind`, `k` and `v`, one row each:
--   outcome  k = source_name, v = its source_fetch_log status for the date
--   capture  k = syncopaid_captures.id (the member id splice.sql's sc lines
--            name), v = SyncoPaid's own capture id, from raw_payload's `id`
--   entry    k = timecamp_time_entries.id (the member id splice.sql's tte
--            lines name), v = a JSON object {id, start, end, task, note}:
--            TimeCamp's own entry id, start_time, end_time, task_id and
--            description, as TimeCamp's entries read gives them
--   call     k = telus_calls.id (the member id splice.sql's tc lines name),
--            v = a JSON object {number, direction, name, known_as, provider,
--            result, seconds}: the number as stored (null when withheld), the
--            stored direction, the call's own non-empty name, every distinct
--            non-empty name any call on any date gives a number with the same
--            last 10 digits ([] when none or withheld), the provider, the
--            outcome and the duration. known_as is how an iPhone call, which
--            never carries a name, gets the one a carrier's log gave its number.
-- The capture id is what a screenshot's PNG and its capture_reading record go
-- by. It stays out of splice.sql's summary, where it would break every merge.
-- An entry's TimeCamp form is what a judged day's fingerprint keeps and what
-- the session compares against on resume. start_ts and end_ts are converted to
-- UTC, so the times come from raw_payload, TimeCamp's row verbatim.

WITH target(local_date) AS (
  SELECT ?
)
SELECT 'outcome' AS kind, source_name AS k, status AS v
FROM source_fetch_log
WHERE local_date = (SELECT local_date FROM target)

UNION ALL

SELECT 'capture', CAST(id AS TEXT), CAST(json_extract(raw_payload, '$.id') AS TEXT)
FROM syncopaid_captures
WHERE local_date = (SELECT local_date FROM target)

UNION ALL

SELECT 'entry', CAST(id AS TEXT), json_object(
  'id', native_id,
  'start', json_extract(raw_payload, '$.start_time'),
  'end', json_extract(raw_payload, '$.end_time'),
  'task', timecamp_task_id,
  'note', description)
FROM timecamp_time_entries
WHERE local_date = (SELECT local_date FROM target)

UNION ALL

SELECT 'call', CAST(c.id AS TEXT), json_object(
  'number', CASE WHEN COALESCE(c.phone_number, '') IN ('', 'anonymous') THEN NULL ELSE c.phone_number END,
  'direction', NULLIF(json_extract(c.raw_payload, '$.direction'), ''),
  'name', NULLIF(TRIM(c.contact_name), ''),
  'known_as', CASE WHEN COALESCE(c.phone_number, '') IN ('', 'anonymous') THEN json('[]')
                   ELSE (SELECT json_group_array(n) FROM (
                           SELECT DISTINCT TRIM(o.contact_name) AS n
                           FROM telus_calls o
                           WHERE substr(o.phone_number, -10) = substr(c.phone_number, -10)
                             AND NULLIF(TRIM(o.contact_name), '') IS NOT NULL
                           ORDER BY n)) END,
  'provider', COALESCE(json_extract(c.raw_payload, '$.provider'), 'telus'),
  'result', c.action_result,
  'seconds', c.duration_seconds)
FROM telus_calls c
WHERE c.local_date = (SELECT local_date FROM target);
