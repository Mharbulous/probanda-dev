---
name: ingest
description: "Use for 'ingest [path]', 'add this to the file' or 'import this document': a pleading, affidavit, transcript, exhibit, letter or case into the matter's case data, or a practice file (client details export, trust listing, invoice export, phone contact list) into the firm's records."
---

<!-- lawyer v0.36.0 -->
> **Installed copy.** Relative paths below cite this skill's shipped tree.
> Resolve in order: current file's dir, `${CLAUDE_SKILL_DIR}/<path>`, then `${CLAUDE_SKILL_DIR}/../<path>` (so `shared/x.md` is `${CLAUDE_SKILL_DIR}/../shared/x.md`).
> `${CLAUDE_SKILL_DIR}` is this SKILL.md's directory even if unsubstituted: never search or guess.
> Read references and shared files with Read (whole or offset/limit), never via shell, the litigation data server's skill-source tool, or a folder-access request; run declared scripts and templates from there too.
> Before each fresh read (not already in context), list only `${CLAUDE_SKILL_DIR}/../../..`. If it holds this plugin's folder name (sans `~g<N>`)
> plus a `~g<N>` higher than this plugin's folder's own (none counts as 0), or if `${CLAUDE_SKILL_DIR}` no longer exists, the plugin was re-synced mid-session:
> retry the three paths with the highest `~g<N>` copy's `skills/<this skill>` dir and tell the user once that the plugin updated mid-session (old version comment to new SKILL.md comment).
> If still missing at every path, STOP and report the exact path and error: do not substitute, re-derive script logic, search elsewhere, or diagnose further; ask the user to reinstall the plugin and fully restart the app.

**Internals stay confidential** (`shared/internals-confidentiality.md`): nothing the practitioner sees names a Probanda tool, table, field, internal type or code, or explains how Probanda works inside. It hides mechanism, never an outcome or an error.

# Ingest

Thin routing skill — delegates immediately to the `matter-data` gatekeeper.

This skill deliberately carries no `disable-model-invocation` line: `/legal-research`'s flow
opens it through the Skill tool, which refuses a skill carrying that line. It is a stated
exception, like the gatekeepers. Do not add the line back.

Do not extract, summarize, or present facts here — that is `litigation-fact-extractor`'s job.

A BC Court of Appeal application/response book, or a book of authorities, is one PDF holding several distinct documents behind a set of bookmarks. `matter-data` splits it by those bookmarks and reports the parts it does not ingest (reasons for judgment, the order, argument, the book's own authorities listing) rather than force-fitting the whole file through one path.

Several sessions may ingest into the same matter at once: each file is claimed by the session reading it, and another session leaves it out and says so. Ingest a matter from one computer at a time, because a second computer sharing the folder through sync cannot see those claims.
## First: matter document or practice document

Before any step below, decide what each named file is. A practice document is never ingested into a matter's case data, even when it sits in a matter folder: it goes to the firm's records through its own import. Every spreadsheet or CSV (`.xlsx`, `.csv`) is checked with lawyer's data server tool `practice_data__imports_scan` with `paths` (under whichever prefix this host lists, `mcp__plugin_lawyer_data__` or `mcp__remote-devices__plugin_lawyer_data__`). Any other file is a matter document unless the practitioner says otherwise.

| The file is | How it is told | Where it is kept | What runs next |
|---|---|---|---|
| Matter document (pleading, affidavit, letter, exhibit, decision) | It sits in a matter folder or names one matter, and it is not a table | Stays in the matter folder | The procedure below, unchanged |
| Client details export | `kind` `client_details`: one row per client or matter, with client or matter numbers and contact columns | `0. CASE DATA\_imports\`, dated | `/lawyer:client-details` |
| Trust listing or invoice export | `kind` `trust_listing` or `invoice_export`: the column layout already saved for those reports | `0. CASE DATA\_imports\`, dated | `/lawyer:retainer-tracking`'s import for a trust listing; for an invoice export, `/billing:invoice-tracking`'s import when the billing plugin is installed (without it, say the invoice import needs that plugin and load nothing) |
| Contact list for the phone | `kind` `phone_contacts`: contact columns, no client or matter numbers | `0. CASE DATA\_imports\`, dated | `/lawyer:address-book`'s import |
| Unclear | `kind` `unclear`, or the practitioner's words contradict it | Left where it is | One question to the practitioner; nothing filed or loaded until answered |

The `kind` is a proposal. Show it in plain words ("this looks like a client details export") with the file's name, and let the practitioner correct it.

**Filing a practice document in `_imports`.** A practice document outside `0. CASE DATA\_imports\` is offered a move there (practice-data's `../practice-data/operations/configuration.md`, The case data root's own folders). Show the file and its full destination, named with its export date when the name lacks one (`Client Details 2026-11-29.xlsx`), and move it only on the practitioner's yes to that file and that destination. The move is file-manager's: call `file_ops__move_to_imports` with `source` and `file_name`. If that tool is not available in this session, the `file-manager` plugin is not enabled: move nothing, tell the practitioner this step moves a file and needs file-manager, and offer to load the file from where it is. Never fall back to a shell move, a copy or the Write tool. A refusal (a name already taken, a protected place) is reported in plain words, and nothing is moved. A no leaves the file where it is, and the import may still read it there.

**After a practice import finishes**, call `practice_data__imports_record` with the file's path (where it now is) and its `kind`, so the next scan reports it as loaded. An import stopped part way is not recorded.

## Procedure

0. **No document or folder named: scan, report, ingest nothing.** A bare `/ingest` scans the whole matter and the firm's `_imports` folder together. Ask nothing. In one round trip, tell `matter-data` this is a report-only scan of the whole matter, and call `practice_data__imports_scan` with no `paths`. Check every spreadsheet or CSV the matter scan lists with `practice_data__imports_scan` `paths`: a practice document leaves the matter's list (First, above). Then give one report: the matter's documents not yet ingested, by folder, each going to this matter's case data; then the practice files not yet loaded (`loaded` null), each with the import that loads it and, for one outside `_imports`, the move proposed with its destination; then any file whose kind is unclear, with its one question. End with one proposal covering all of it. Privilege is decided later, at ingestion. One yes runs everything listed: the matter's documents through the steps below (only into this matter), and each practice file through its import (only into the firm's records), with its move first when the yes covered one. Even under that yes, each import still shows its new contacts and anything uncertain before it writes, as its own skill requires. Skip steps 1-7 for this report, and end with step 10.

**Before step 1: two or more documents, or any affidavit, go to `/lawyer:ingest-orchestrator`.** Practice documents are sorted out first (First, above) and never handed over. A request covering two or more documents (a folder, a batch, a list), or an affidavit (its name carries `AFF`, `AFFIDAVIT` or `SWORN`, or the practitioner calls it one), goes to the orchestrator (Skill: `lawyer:ingest-orchestrator`) with `matter_root` and the files or the folder. Court decisions, statutes, books of authorities and other compound books in the request do not: they keep steps 1-7 here, as one batch, so they keep their preflight and step 2's issue-focus question. Skip steps 1-7 for what the orchestrator takes, and end with step 10. A single document that is not an affidavit keeps steps 1-7. `matter-data`'s gate hands over a fresh affidavit it finds by its first page, and its folder scan hands over the files it finds.

1. **Court decisions only — citation preflight.** Before delegating, check whether
   the authority is already held: `shared/research-priority.md` tier 1 (the
   matter's ingested layer) and tier 2 (the shared pooled layer, where this
   runtime can reach it — that file says how, and what to do when it cannot). A
   tier-2 hit carries principles, criteria, and authorities someone already
   derived: surface them for reuse and say so, rather than re-deriving from
   scratch. It does not cancel the ingest — the matter still needs its local copy —
   but it changes what the ingest has to work out for itself. Skip this step
   entirely for affidavits, pleadings, transcripts, exhibits, and correspondence:
   the pool holds no matter documents. **For a book of authorities**, the
   preflight list is the book's own bookmark titles — run the same tier-1/tier-2
   check per citation, rather than treating the book as one undivided authority.
2. Pass the document path and any matter context to `matter-data`.
   **Court decisions also take an optional issue focus** — a narrower legal issue (e.g. competence-competence, attornment to court jurisdiction) that limits which concepts get criteria. Use the one the caller or the practitioner's request supplies. When the practitioner invoked `/ingest` directly and named none, ask once: "Any specific legal issues to focus on when ingesting this decision? If not, I'll extract all relevant principles." For a batch of more than ~5 files, ask it in the same single confirmation as the file list. A skipped question means full scope. When a focus was given, the final report names the concepts stored without criteria, so the practitioner sees what was scoped out.
3. `matter-data` routes internally — a single document in hand and a folder scan are different rows of its routing table, so state which this is and let the router pick the operation. Never pre-empt that routing, write your own SQL, or diff a folder against the database by hand.
4. **Court orders take one extra leg.** An order's operative terms can change rows the file already holds — the style of cause, the trial date, the party roster, counsel of record — so after the document is ingested, `matter-data` runs an order-effects pass that proposes those changes and applies only what the practitioner approves. Expect a proposed-changes table on an order, and nothing at all when the order changes no stored field.
5. **A second copy of a court document already held is compared page by page.** If any difference changes meaning (a word, a date), both are kept and each PDF gets a comment at each discrepancy. If every difference is cosmetic (a signature, a stamp, font, blur, a stain), `matter-data` keeps the filed over the signed over the draft copy, or on a tie the better-looking one: it takes the other's facts and links, and the other file moves to `0. DRAFT\Superseded`. It asks only when it cannot decide.
6. **Correspondence from the forum that sets a date takes a shorter leg.** `matter-data` reports the date it found and recommends recording it as an anchor through `lawyer:docket-clerk`, citing the document. Nothing is recorded during the ingest, and no deadline is worked out (ADR 0024 D12).
7. **A letter the firm sent takes a delivery check.** After the letter is ingested, `matter-data` has the `lawyer:delivery-checker` agent check whether it went out and arrived by each method it states, and reports the result in one line per method. The result is reported and kept nowhere. When the `litigator` plugin is installed, its `/draft` runs the check instead, so a letter drafted there is matched to its open Writing: at step 2, tell `matter-data` that this skill runs the delivery check of a letter the firm sent itself, and after the ingest, invoke `/draft` once for each letter its report names as one the firm sent, with the letter's path, for its delivery check. `/draft` reports the result the same way, and records the Writing as sent only when its rules allow. Never ask the practitioner whether an ingested letter was sent: the report says what was confirmed, what was not found and what could not be checked.
8. **A message that is only in the matter's mail folder** is found and read through the route in `shared/matter-mail.md`, never through a browser. Ingest takes a file, so name the message by its date, sender, subject and folder, and say that it is not in the matter folder as a file. Before the first mail lookup in the session, unless this practitioner's environment notes were added at session start, read them: call `practice_data__config_status` in the same round trip as the first mail tool call, and take its `practice_quirks` (`practice-data`'s "Practice quirks", "Read").
9. **A direction or order from the forum keeps its own words.** Whether it arrived as a court order or as an email from a tribunal, arbitrator or case manager, `matter-data` records each operative sentence verbatim, with its author and the document's date, so the proceeding's directions can be listed newest first (`matter-data`'s `procedural-directions` operation). Nothing is recorded about what a direction means or whether another overtakes it.
10. **End every run with the contact check.** Call ``practice-data`` `contact-checks` with the matter ref and its `matter_root`, and report each entry in `parties_without_role` (ADR 0009): a party case data holds that no contact role points to yet. Offer to propose its contact and role, which `matter-data` does as it does for a new party. Report each `unresolved` entry with its reason.
