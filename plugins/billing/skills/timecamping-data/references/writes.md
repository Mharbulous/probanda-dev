# Write recipes

The write-only rules and recipes of `timecamping-data`. Read before any `execute` or `bulk_upsert` write, or a re-run of one.

- **What a re-run costs is per-table.** Source-row ingests are self-protecting (`native_id` upserts), and so is `source_fetch_log` (`UNIQUE (source_name, local_date)`) — a re-run overwrites rather than duplicates. `determinations.proposal_id` and `presumptions.identifier` are `UNIQUE`, so a re-run errors loudly instead of duplicating. **`proposals` has no unique key**: re-running a supersede-then-insert script supersedes the rows the first run inserted and inserts a second copy under new ids, silently. Verify with a read before re-running any `proposals` write.
- **A day's source rows arrive through `bulk_upsert`, never through an `execute` script.** Its `ON CONFLICT ... DO UPDATE` keeps each row's `id`, so `proposals.evidence_chain` stays valid across re-fetches. A bulk re-ingest is additive: it updates and inserts but never deletes, so a row that a later re-fetch no longer returns stays in the table with its older `fetched_at`.
- **A source row's `native_id` is the idempotent re-fetch key** (`UNIQUE` on every source table) — re-fetching a day upserts by `native_id`, it never blindly re-inserts and duplicates.
- **`source_fetch_log` upserts on `(source_name, local_date)`.** Re-running a day's fetch overwrites that day's row per source rather than accumulating history — the gate only ever needs to know the *current* terminal status, not a log of attempts. **`source_name` is the source's table name** — the gate joins on it, so a status filed under a source's informal name (`gcal` rather than `gcal_events`) leaves the real source looking never-fetched and blocks the day.
- **Re-running a day's inference pass supersedes, never accumulates.** Before inserting new `proposals` rows for a `local_date` already populated, set the prior rows' `status = 'superseded'` first. A **terminal** proposal (`written_back = 1`, or `entered_by_hand_at` set) is exempt: leave it as it is, since superseding it would re-categorize something already in TimeCamp. Before a re-run's inference pass, hand the caller the day's terminal spans: `SELECT id, start_ts, end_ts, proposed_matter_ref FROM proposals WHERE local_date = ? AND status <> 'superseded' AND (written_back = 1 OR entered_by_hand_at IS NOT NULL)`. Time those spans cover is covered for the uncovered-time rule. A reopened proposal (below) keeps `written_back = 1` as history but is `superseded`, so its span is covered by its successor, not by it.
- **Manual-completion record: an uncovered proposal entered by hand is `entered_by_hand_at`, never `written_back`.** An uncovered proposal has no entry to write to, so the practitioner creates the entry by hand. Only on the practitioner's explicit confirmation for that one proposal, stamp it with a guarded update: `UPDATE proposals SET entered_by_hand_at = <UTC now> WHERE id = <id> AND entered_by_hand_at IS NULL AND written_back = 0 AND status IN ('committed_silent','committed_after_ceremony')`, then re-read the row. `status` keeps its Step 6 outcome and `written_back` stays 0, because no API write happened. A `pending` proposal has not passed Step 6 and the guard leaves it untouched. No `determinations` row is written: that table holds the block's ceremony answer, one per proposal. The pending write-back report and the unbilled-time list both exclude rows with `entered_by_hand_at` set.
- **Reopen record: the only way a committed proposal changes after Step 6** (#1270). When a backfill's newly ingested evidence contradicts a committed proposal and the practitioner answers the ceremony, write one `execute` script for that one answered item, with the caller's literals substituted. `<old>` is a `proposal_id` the backfill overlay returned. The script is idempotent on retry:

  ```sql
  UPDATE proposals SET status = 'superseded'
   WHERE id = <old> AND status IN ('committed_silent','committed_after_ceremony');
  INSERT INTO proposals (local_date, start_ts, end_ts, proposed_timecamp_task_id, proposed_matter_ref,
      proposed_description, evidence_chain, rationale, corroboration, has_conflict, needs_ceremony,
      ceremony_grid_row, status, proposed_at, written_back, written_back_at, entered_by_hand_at)
  SELECT local_date, start_ts, end_ts, <task_id>, <matter_ref>, <description>, <chain>,
         'REOPENS proposal ' || id || ': ' || <why>, 'conflict', 1, 1, <grid_row>, <new_status>, <now>,
         CASE WHEN <decision> = 'approved' THEN written_back ELSE 0 END,
         CASE WHEN <decision> = 'approved' THEN written_back_at END,
         CASE WHEN <decision> = 'approved' THEN entered_by_hand_at END
    FROM proposals WHERE id = <old> AND status = 'superseded'
     AND NOT EXISTS (SELECT 1 FROM proposals r WHERE r.rationale LIKE 'REOPENS proposal <old>:%');
  INSERT INTO determinations (proposal_id, decided_at, decision, final_timecamp_task_id, final_matter_ref,
      final_description, practitioner_note, ceremony_kind, corroborates)
  SELECT id, <now>, <decision>, <final_task_id>, <final_matter_ref>, <final_description>, <note>, 'conflict', <corroborates>
    FROM proposals WHERE rationale LIKE 'REOPENS proposal <old>:%'
     AND NOT EXISTS (SELECT 1 FROM determinations d WHERE d.proposal_id = proposals.id);
  ```

  `<chain>` is the old proposal's evidence chain plus the contradicting `sent_mail` or `icloud_events` rows, each with `role: 'conflict'`. `<decision>` is `approved` (the old categorization stands), `corrected` or `written_off`, and `<new_status>` is always `committed_after_ceremony`. `rejected` is never a reopen answer, because it leaves the span with no live terminal proposal, so a later run re-flags it. A partial answer (only part of the span was another matter) is `corrected`, with the split stated in `<note>` for the practitioner to apply by hand, because the successor copies the old span and Step 7 cannot split entries. A `pending` or `rejected` old proposal is never reopened: the first guard leaves it untouched, so the script writes nothing, and the caller's re-read shows it. An `approved` answer ("the old categorization stands") copies the old row's `written_back`, `written_back_at` and `entered_by_hand_at`, because TimeCamp already carries exactly that categorization, so the successor never enters the Step 7 report. Any other answer leaves `written_back = 0`, and the successor goes through Step 7, or through the manual-completion record when the old row had `entered_by_hand_at`. After the script, re-read the old row, the successor and its determination before any retry (the verify-before-retry rule above).
- **Possible-unrecorded-work record** (#1270). A backfill item with no covering TimeCamp entry (`timecamp_entries` NULL in the overlay), or whose recipients map to no matter, or a sent email that contradicts its covering entry's task when no proposal overlaps it (every proposal column NULL, `timecamp_entries` not NULL), is answered with a fresh proposal and its determination in one `execute` script, guarded by its own rationale prefix, `BACKFILL <source_table> <row id>:`. `<source_table>` is `sent_mail` or `icloud_events`, the full table name of the overlay's `sm` or `ic` row, and `<row id>` its `source_row_id`:

  ```sql
  INSERT INTO proposals (local_date, start_ts, end_ts, proposed_timecamp_task_id, proposed_matter_ref,
      proposed_description, evidence_chain, rationale, corroboration, has_conflict, needs_ceremony,
      ceremony_grid_row, status, proposed_at)
  SELECT <date>, <start_ts>, <end_ts>, <task_id>, <matter_ref>, <description>, <chain>,
         'BACKFILL <source_table> <row id>: ' || <why>, <corroboration>, 0, 1, <grid_row>, <new_status>, <now>
   WHERE NOT EXISTS (SELECT 1 FROM proposals WHERE rationale LIKE 'BACKFILL <source_table> <row id>:%');
  INSERT INTO determinations (proposal_id, decided_at, decision, final_timecamp_task_id, final_matter_ref,
      final_description, practitioner_note, ceremony_kind, corroborates)
  SELECT id, <now>, <decision>, <final_task_id>, <final_matter_ref>, <final_description>, <note>, 'elicitation', <corroborates>
    FROM proposals WHERE rationale LIKE 'BACKFILL <source_table> <row id>:%'
     AND NOT EXISTS (SELECT 1 FROM determinations d WHERE d.proposal_id = proposals.id);
  ```

  `<new_status>` is `committed_after_ceremony` for `approved`, `corrected` and `written_off`, and `rejected` for `rejected`. The span and matter come from the practitioner's answer, and `<note>` records the times he gave. When no TimeCamp entry covers the span, `<why>` also carries `UNCOVERED — no TimeCamp entry`, so the proposal lands in the Possible unbilled time list. "Nothing to record" is a proposal with `status = 'rejected'` and a determination with `decision = 'rejected'`, so the item is never raised again. Re-read both rows before any retry.
- **A presumption offer or re-approval is NOT a `determinations` row.** It stamps the `presumptions` row directly (`approved_at`, `correlation_at_approval`, `suspended_at`, `suspension_reason`, `voided_at`) — `determinations` is exclusively for block-level ceremony answers (design doc step 7), keyed one-to-one to a `proposals` row.
- **Void-on-overlap is recorded on the proposal, not the presumption.** When a block matches 2+ approved presumptions, neither applies; stamp `proposals.overlapping_presumption_ids` (JSON array of the matched `presumptions.id` values) so both presumptions' running-correlation recomputation can exclude this proposal from their counts — a presumption's own row is untouched by an overlap event.
- **Migrations are additive and self-contained.** A future hop in `references/migrations.sql` must end by stamping `db_meta.schema_version` to its own target version — the runner applies the hop's SQL verbatim and does no stamping of its own.
