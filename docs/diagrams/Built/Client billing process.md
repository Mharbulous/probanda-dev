# How Probanda bills a client: the `/bill` process

Checked against commit `341d34ee` on `main` of probanda-dev, 2026-11-30. First written against commit `c9154155`, 2026-11-06, and last brought up to date before this against commit `237d488c`, 2026-11-11.

This is the prose behind the diagram `Client billing.html` in this folder. It describes the process as built, not as it might be improved.

## 1. What the process promises

`/bill` takes one matter from its last signed invoice to a new invoice ready for the lawyer's signature. It sends nothing, issues nothing, records no invoice before signature and moves no trust money. `/issue-invoice` does the recording, after the lawyer signs.

The promise about completeness is narrower than "every minute is billed". It is that every **day with an indicator of work** since the last invoice is either:
- billed, from evidence or an approved estimate, or
- written off with a reason, or
- listed as unexplained, with a reason.

A script, not the model, refuses to produce invoice lines until that is true (section 4).

## 2. Who takes part

### Skills

| Plugin | Skill | Role in billing |
|---|---|---|
| billing | `/bill` | The conductor. Runs Steps 1 to 9 in order, keeps the bill record, renders the invoice. Typed by the practitioner, or started by a session when the practitioner asks to start or carry on a bill. |
| lawyer | `/practice-data` | The matter's client number, invoice history, invoice import, firm profile (template, letterhead, style, billing settings), rates, trust balance, time-entry records. |
| lawyer | `/matter-data` | Supplies the client number (profile) only when the firm's records give no single match for the matter. |
| lawyer | `/show-me` | The presentation rules for every question asked of the practitioner: one decision per question, the actual evidence shown. |
| billing | `/issue-invoice` | After signature: freezes the record, issues the invoice, locks the reviewed blocks its lines rest on, ends the bill. |
| billing | `/triage-billing-dates` | Builds the candidate dates list. |
| billing | `/timecamping` | In a bill, its parallel mode judges the candidate dates, and its review-page section serves the page and writes each approved change to TimeCamp. Outside a bill it reviews a day in chat, as before. |
| billing | `/build-timeline` | Fetches each day's raw evidence for `/timecamping`. |
| billing | `/timecamping-data` | The time-review database: evidence tables, the evidence gate, proposals, determinations. |
| billing | `/time-pipeline-data` | The key-value store holding the bill record (`bill`), the timeline and the evidence store. |
| billing | `/vet-billable-time` | Turns the reviewed blocks into lines, ties out, and writes the invoice lines and the line map, each line naming its blocks. |

### Custom agents and helpers

| Agent | Where | Role |
|---|---|---|
| A background helper on Sonnet (general-purpose, no custom type) | `/triage-billing-dates`, Phase 2 | Reads a list a script builds from the range's TimeCamp computer activity, each window title once per date, and returns the stretches that show this matter's work. Reads only that file. |
| `billing:screenshot-reader` (Haiku 5.5, effort high, fixed in its file) | `/timecamping` (before the judging, and again to fill the page's screenshots after it) and `/triage-billing-dates`, Phase 2 | Views up to 5 decrypted screenshots of one stretch and reports what each shows: on screen, identifiers, unchanged or not, unreadable parts. Holds only `Read`, and a hook lets it open only `.png` files in a `syncopaid-screens` folder and refuses a dispatch that sets its model or effort. Judges no matter and no billing. |
| `billing:day-reviewer` (Opus 5.5, effort high, fixed in its file) | `/timecamping` parallel mode, up to 10 at once, where the host cannot start a session the practitioner can open | Turns the saved evidence of one day, or of one chunk of a large day, into blocks of time, each with a matter, a description, its evidence and a stated basis. Billing work goes to the matter `BILLING`, never to the client billed. It asks nobody anything: a doubt it cannot settle becomes a flag, which code sets from the stated basis. Holds the day read, the stage tool, the re-check tool and `Read`, and no TimeCamp tool. |
| `billing:activity-classifier` (Sonnet 5.5, effort high, fixed in its file) | No skill dispatches it yet | Labels each capture of one stretch as client work, coding, billing or other. Holds only `Read`, under the same hook as the screenshot reader. Names no matter. |
| `lawyer:scrivener` | `/issue-invoice` Step 4 | Writes the body of the trust-transfer email to accounting. |
| `lawyer:delivery-checker` | `/issue-invoice`, "When it went out" | Checks whether the invoice was sent and delivered before anyone asks. |

Every screenshot a model reads in a bill goes to `billing:screenshot-reader`, and the day reviewer looks at one only when a saved reading leaves a doubt. Apart from these two, `/bill`, `/timecamping` and `/vet-billable-time` dispatch no custom agent.

### Data stores

| Store | Holds |
|---|---|
| The bill record (time-pipeline store, namespace `bill`) | Where each bill stands: its state, its last signed invoice, one row per finished step. A fresh session resumes from it. |
| The time-review database (`timecamping.db`, one per practitioner) | Each day's evidence from seven sources, the fetch log the gate reads (eight entries a day, because phone calls fill two: the carrier's log and the iPhone's), proposals, and the practitioner's answers. |
| The review-date records (time-pipeline store, namespace `item`, one per date) | Which dates have been judged, and which a run holds now. Judging saves a fingerprint of the day's TimeCamp entries. `/bill` exports the judged ones to `<matter-data folder>\timecamping\judged-dates.export.jsonl` for the tie-out. |
| The day and block records (time-pipeline store, namespace `item`) | Each day's saved evidence, and its blocks with their state, flags, acts and links. The review page is built from them, and `/bill` exports them to `<matter-data folder>\vet-billable-time\blocks.json` for the tie-out. |
| The practice database | Invoices, rates, time entries, firm profile, trust. |
| TimeCamp | The system of record for time entries. Each entry has exactly one task. |

## 3. The process, step by step

### Step 1: Identify the matter

`/bill` takes the matter number from the folder name and the client number from the firm's records, through `/practice-data`. Only when those records hold no row for the matter, or more than one, does it turn to `/matter-data`'s profile, and a matter never set up is set up first. Then it reads the bill record. A bill already under way is resumed (see "Resuming" below). Otherwise a new bill starts.

### Step 2: Look up the last invoice in the records

`/bill` reads the matter's recorded invoices from `/practice-data` first, because file names are not trusted on their own. It then hashes every file in `2. SOLICITOR CLIENT` and notes any signed invoice newer than the latest recorded one.

### Step 3: Find the last invoice

The latest recorded invoice is the most recently sent bill, unless the records hold none or the folder holds a newer signed invoice. Then the newest invoice in the folder is read and verified as Steps 4 and 5 do.

**Human:** only when it is still unclear which file is the last signed invoice, the practitioner is asked that one question.

### Step 4: Read the last billed date

`/bill` reads the invoice PDF itself, scanned pages from images. It reads the exact latest date with billed time from the bar chart or itemized list, never rounding to the invoice date. It records each billed date with its hours. An invoice with no service dates uses its invoice date, and the practitioner is told that is an assumption.

### Step 5: Cross-check the records

`/practice-data`'s invoice history is compared with what is on disk. Where they differ, each candidate invoice PDF is opened to confirm the signature and the invoice number printed inside it. The verified invoices are then imported. Amount paid is left blank unless the document proves it.

The bill record is created here, because a bill is identified by its last signed invoice.

### Step 6.1: Candidate dates (`/triage-billing-dates`)

This narrows the unbilled period to the days with any indicator of work on the matter. For L145, 168 days became 97 candidate dates.

1. **The service list:** every party, counsel, staff member and witness, with their email addresses and phone numbers.
2. **The sources,** fastest first:
   - the drafts folder and other matter folders (documents dated by file name and internal metadata, never by modified date)
   - sent mail, deduplicated by Message-ID
   - calls in the call logs of every phone provider switched on, matched to the service list. A forwarded call that the iPhone also logged counts once. A date no phone provider is set up for is not a lead
   - court filings
   - the calendar
   - TimeCamp entries on the matter's task, for all users
   - a phone-number scan of every TimeCamp window title, which runs on every run
   - computer activity: a script lists each TimeCamp window title once per date, and the background helper reads that list for this matter's work, with no second fetch
   - SyncoPaid captures, only when SyncoPaid's evidence access is on. **Review point:** any screenshot is viewed by `billing:screenshot-reader`.
3. **Reconcile with the last bill:**
   - a date the bill already covers is dropped, unless the evidence shows more work than was billed ("under-billed")
   - if the bill is over three months old, earlier dates are written off without review
   - otherwise a date before the last billed date that the bill missed is kept and flagged "suspicious"
4. **Save:** the list goes to `BILLING\YYYY-MM-DD Candidate dates.md`. Each date has a strength (Strong, Medium or Weak) and a Lawyer, Staff or Both label. The evidence behind each date goes to the evidence store.

**Human:** saving a newly found phone number to a contact waits for the practitioner's yes. Where the loaded call logs do not reach some dates, the practitioner is asked once per run for a newer carrier export or one iPhone backup.

### Step 6.2: Judge the days (`/timecamping`, parallel mode)

In Cowork, the bill stops here, because the screen captures and the review page work only on the PC. Elsewhere, `/timecamping` works the Strong and Medium dates, strongest first, with this bill's id as the holder, and puts no question to the practitioner. The Weak dates are judged only on a yes. A Staff-only date is not worked.

For each date:

1. **Claim** it. A date already judged, or held by another bill, is skipped, and picked up once its holder has judged it. A date judged in chat before the page existed has no blocks: it is opened for one more judgment to build them, and the run says which dates.
2. **Gather** the day's evidence through `/build-timeline`, one date at a time, from the seven sources, and save it. **The evidence gate:** a day is not judged unless all eight gate sources have reported (phone calls count twice, the carrier's log and the iPhone's), and a day that fails is released and reported. An earlier date whose phone log falls short waits at the gate, and today is skipped. This is enforced by the database, which reads the day's evidence itself, not by an instruction to the model.
3. **Pick and read screenshots.** A block here is one TimeCamp entry's span, or one run of captures SyncoPaid matched to the same single matter, under 5 minutes apart. For each block a script picks the first, a middle and the last capture, skipping a capture that shows the same screenshot as the one kept before it. **Review point:** `billing:screenshot-reader` views them, and each reading is saved.
4. **Cut a large day.** The saved day comes back with its size in characters. A day over 400,000 characters is cut at its quiet gaps into chunks, each judged on its own.
5. **Judge.** Up to 10 day reviewers run at once, one per day or per chunk: each a session the practitioner can open (Opus 5.5, medium effort) where the host can start one, else a background `billing:day-reviewer` agent. Each turns its day or chunk into blocks, states the basis of each block's matter and of what goes on the bill, and stages them. Billing work goes to the matter `BILLING`, never to the client billed. Code, not the agent, sets a block flagged or auto-assigned from those bases, so a doubt stated truthfully is never staged unflagged. A reviewer that fails is replaced once by a fresh one. The date is marked judged once every chunk is staged.
6. **Fill the page's screenshots.** The captures the staged blocks cite but that were not picked in item 3 are unlocked and read by `billing:screenshot-reader`. Where SyncoPaid kept no screenshot, the reason is saved and the card says so.
7. **On a resume,** each judged date's TimeCamp entries, fetched once for the whole judged range, are compared with the fingerprint saved when it was judged. A changed, added or removed entry returns its block to flagged, or adds a flagged block. Other blocks keep their approvals.

At the end, `/timecamping` reports each date left unjudged and why, and offers the Weak dates. **Human:** the Weak dates are judged only on a yes.

### Step 6.3: The review page

The review page is served from the PC, built from the stored blocks with no model drawing it. Each card shows the matter, the description, the times, the state and flags, the screenshots and their readings (or why one is missing) and, below them, the evidence rows. A call block shows the other party's number. It has a date picker, a matter filter, Previous, Next and Next flagged.

**Human:** only flagged blocks need action. For each, the practitioner clicks Approve, Correct, Write off, Split here, Merge with next or Undo. Approve then moves on to the next flagged block of the chosen matter. A card whose only evidence is calls with one number has a Remember box: ticked, that number is remembered for the matter. A new presumption of this kind comes only from the practitioner. A block records an approval only from a click on that block. The session then:
- writes a changed matter or description to TimeCamp one entry at a time, in a write that re-reads the entry itself, and saves the outcome to the block. A block that cites no entry, or more than one, is not written, and its card shows why. A staff member's TimeCamp note is left alone, and a locked entry is reported, never written.
- redrafts both halves of a split from the stored evidence and readings, opening no image. A merge joins descriptions by script. Originals are kept and linked, so Undo restores them until the time is on an issued invoice.

With TimeCamp switched off in the firm's settings, the session makes no TimeCamp call, and an approved card waits for no TimeCamp write.

Work that no TimeCamp entry covers appears as a flagged block that states an estimate, and is approved or written off on the page. The session never creates a TimeCamp entry. A day reads as clear when it is judged and no block on it is flagged.

### Step 6.4: Tie out the reviewed blocks (`/vet-billable-time`)

1. **Pull** the matter's billable TimeCamp entries since the last billed date, only when TimeCamp is switched on. With it off, the reviewed blocks are the only path.
2. **First tie-out** (`tie_out.py pull`, described in section 4). An unjudged date goes back to Step 6.2.
3. **Rates, initials and firm rules** come from the practice database, or from the retainer letter. **Human:** a missing rate, missing initials, and whether clerical staff work is billed are each asked once.
4. **Export the blocks** to a file and turn them into the lines `tie_out.py` reads (`blocks_export.py`). Each TimeCamp entry joins the live blocks that cite it: a written-off block, or one that moved the time to another matter, writes the entry off, and an approved or auto-assigned block bills it, with the evidence its block cites. A block with no entry becomes an approved estimate. A late date (under-billed or suspicious, on or before the last billed date) is answered on the page like any other day, and is not asked about again in chat. A row whose matter is not this matter is flagged "wrong matter" and goes back to `/timecamping`. The export refuses, writing nothing, while any day is not clear, an entry has no block, or a block with no entry states no estimate. **Human:** a refusal sends the practitioner back to the page for the flagged block.
5. **Final tie-out** (`tie_out.py final`). On a pass it writes the billable time summary and audit file to `BILLING`, plus `invoice_lines.json`, the line map and the time entries. The line map gives each invoice line the ids of its blocks, so a line opens its block on the page.
6. **Record the time entries** in the practice database.

### Step 7: The chart

If the last signed invoice had a time-entry bar chart, or the practitioner asks for one, a chart is built from `invoice_lines.json` only.

### Step 8: Render the draft

**Human:** the practitioner chooses Word or PDF.
- **Template:** if the firm has no invoice template yet, one is built from the registered letterhead and the last invoice's closing wording. **Human:** the practitioner corrects it in Word and approves saving it.
- **Invoice details:** the addressee, Re lines and salutation come from the last signed invoice. The invoice date is today. The bill number stays `DRAFT`.
- **Taxes:** each rate is worked out from the last invoice and shown to the practitioner once.
- **Trust:** the trust balance is stated if the last invoice stated trust applied. Nothing moves.
- **Disbursements:** `collect_disbursements.py` collects receipts and Court Services Online sheets from the day after the last billed date to today, counting each fee once. **Human:** every flagged line, undecided tax status, unread file and out-of-period item is shown, and the practitioner decides each one. Probanda never guesses a tax status.
- **Render:** `render_invoice.py` recomputes every amount and refuses anything that does not tie (section 4).

### Step 9: Ready for signature

The draft, the summary and the audit file are presented, with the summary's gaps section in full. **Human:** the practitioner says whether the draft is ready for signature. That yes **closes the billing period** at once: new work goes to the next bill. **Human:** the bill number comes from accounting, and Probanda never assigns one. The unmarked copy is then rendered. **Human:** only the lawyer signs.

### After signature: `/issue-invoice`

**Human:** this runs only on the practitioner's word that the invoice is signed.
1. **Read** the signed PDF: confirm the signature, and take the figures from the document.
2. **Freeze** the record (`freeze_invoice.py`). A total that differs from the vetted time stops it.
3. **Issue** it in the practice database, which locks the records. **Human:** this is one-way, so it needs the practitioner's approval. The bill record moves to "Issued", and the reviewed blocks the invoice's lines rest on are locked: an Undo, a split or a merge of that time is refused from then on.
4. **Trust:** if trust is applied, `lawyer:scrivener` drafts an unsent email to accounting. **Human:** the practitioner names the recipient and sends it.
5. **Delivery:** later, `lawyer:delivery-checker` checks whether the invoice went out before the practitioner is asked. A correction after issue is recorded as an adjustment, never an edit.

### Resuming, reopening and starting over

- **Resuming:** a fresh session re-tests Steps 2 to 5 cheaply, by hashing the recorded invoice and looking for a newer signed one. Steps 6 to 9 always run again.
- **Re-checking:** only when the practitioner asks for a second opinion on a date or a bill. One fresh day reviewer per judged date, or per chunk, judges from the evidence alone. A stored block it disagrees with, on times or on matter, goes back to flagged with its approval kept. Nothing stored is overwritten and nothing is written to TimeCamp.
- **Reopening:** a bill waiting for signature can be reopened on the practitioner's request, with a reason. The unmarked copy is then superseded.
- **Starting over:** this needs the practitioner's confirmation. It keeps the evidence, the review decisions and TimeCamp changes, and asks everything else afresh.

## 4. How the process makes sure all the work is billed

Each guard below names what enforces it. A script check refuses outright; a skill rule depends on the model following it.

| # | Guard | What it catches | Enforced by |
|---|---|---|---|
| 1 | The start of the period is read from the signed invoice itself, then hash-checked on every resume | Starting from the wrong invoice, or from a rounded date | Skill rule; hash test |
| 2 | Candidate dates come from up to nine independent sources, not from TimeCamp alone | A day of work TimeCamp never recorded under the matter | Skill rule |
| 3 | Reconciliation against the last bill: "under-billed" and "suspicious" flags | Work the last bill missed or under-counted | Skill rule |
| 4 | Each date's whole day is reviewed, for every client | Matter time sitting in another client's entry, or in a review queue. On L145's 30 reviewed dates this was up to 44% of the matter's time. | Skill rule |
| 5 | The evidence gate: no judging until all eight gate sources report for the day | A judgment made on partial evidence | **Database query** |
| 6 | Work with no TimeCamp entry appears as a flagged block that states an estimate | Work with no TimeCamp entry at all | Skill rule; **code sets the flag** |
| 7 | A click on the page writes each approved change to TimeCamp one entry at a time with a re-read, a block citing no single entry is refused, and a changed entry flags its block on the next resume | The bill pulls only the matter's own task, so a judgment not written back is not billed | Skill rule; re-read; **fingerprint compare** |
| 8 | First tie-out: entries are inside the period, tie to TimeCamp's own count and hours, and every Strong and Medium non-staff date is judged | Missing or stray entries, and unreviewed dates | **`tie_out.py pull`** |
| 9 | One line per entry, each billed line with evidence or a confirmed estimate, and every write-off with a reason | An entry silently dropped, or billed without support | **`tie_out.py final`** |
| 9a | Every block is answered, every entry has a block, and a block with no entry carries an approved estimate | A flagged doubt reaching the bill unanswered, or an entry the review never saw | **`blocks_export.py`** |
| 10 | Coverage: every Strong and Medium candidate date is billed, written off or listed unexplained, with a reason | A candidate day that simply vanished | **`tie_out.py final`** |
| 11 | Run scope: evidence fetched during this run stays on this matter's dates | A stray fetch that pads the bill | **`tie_out.py final`** |
| 12 | Accuracy: the draft's fees must be within 80% to 120% of a "perfect-tracking" total built from what each line's evidence supports | A bill far above or below what the evidence shows | **`tie_out.py final`** |
| 13 | The renderer recomputes every amount, and refuses lines without a pass stamp, a line with no evidence or estimate basis, an undecided disbursement, or an old dollar figure in the template wording | A figure that does not tie reaching the page | **`render_invoice.py`** |
| 14 | Disbursements are counted once each across receipts and court sheets, with every doubtful fee flagged rather than dropped | A missed or double-counted fee | **`collect_disbursements.py`** |
| 15 | The yes at Step 9 closes the period, and issue locks the records and the reviewed blocks | Work billed twice across two bills, or invoiced time split or undone later | Bill record; practice database lock; **block lock** |

## 5. Where completeness is not guaranteed

These are facts about the current build, not proposals.

- **A day is judged once, for every matter.** Its blocks cover all the day's work, so a second bill that shares the day reads the same blocks. A date held by another bill waits until that bill has judged it.
- **A judgment counts only once it reaches TimeCamp.** If an approved move is never written back, the bill misses that time, or bills time that belongs elsewhere. On L145, 4.19 h judged as L145 still sit on other tasks, and 2.56 h judged as other matters still sit on L145.
- **A judged day is not judged again.** Its blocks are staged once. A TimeCamp entry changed afterwards flags its block on the next resume. A change nobody makes through TimeCamp, such as new evidence for a judged day, is not found until a re-check is asked for.
- **Staff time is never reviewed day by day.** Staff lines are vetted from their notes and the surrounding evidence.
- **Weak dates are reviewed only on request.**
- **Sources have limits.** Sent mail before its `copy_from` date cannot be searched. Call logs cover only the dates of the exports and iPhone backups loaded. A date they do not reach is asked about once, and without a newer export its calls show only through window titles. Received mail with no reply is checked only when the practitioner asks for a thorough list.
- **Days outside the candidate list are never reviewed.** A day with work but no indicator in any source cannot become a candidate.
- **The 80% to 120% accuracy check** compares the bill with its own evidence. It cannot see work no source recorded.

## 6. Every point where the practitioner acts

| Where | What the practitioner does |
|---|---|
| Start | Types `/bill`, or asks to start or carry on a bill. Chooses which bill to continue, if two are live. |
| Step 3 | Says which file is the last signed invoice, only if asked. |
| Step 6.1 | Approves saving a new phone number to a contact. Supplies a newer carrier export or an iPhone backup, if asked. |
| Step 6.2 | Accepts or declines the Weak dates. |
| Step 6.3 | Opens the review page and acts on each flagged block: Approve, Correct, Write off, Split, Merge or Undo. Ticks Remember to keep a caller's number for the matter. Every other block needs nothing. |
| Step 6.4 | Supplies any missing rate, initials and clerical-billing rule. Returns to the page if the export names a flagged block. |
| Step 8 | Chooses Word or PDF. Corrects and approves the template, and the firm style if absent. Sees the tax rates. Decides every flagged disbursement. |
| Step 9 | Says the draft is ready for signature. Gives the bill number from accounting. |
| Signature | The lawyer signs. |
| `/issue-invoice` | Says the invoice is signed. Approves issuing it. Names the trust email's recipient and sends it. Reports accounting's confirmation. |
| Any time | Asks for a reopen, with a reason, or confirms a start-over. |

## Sources

`source/skills/bill/SKILL.md` and its `scripts/` (`render_invoice.py`, `collect_disbursements.py`, `freeze_invoice.py`, `build_invoice_template.py`) and `references/chart.md`; `source/skills/issue-invoice/SKILL.md`; `source/skills/triage-billing-dates/SKILL.md`; `source/skills/timecamping/SKILL.md`, its `reference/` (`inference.md`, `sources.md`, `SyncoPaidCaptures.md`) and `scripts/` (`screenshot_pick.py`, `day_plan.py`); `source/skills/timecamping-data/SKILL.md`; `source/skills/vet-billable-time/SKILL.md` and its `scripts/` (`tie_out.py`, `blocks_export.py`); `source/skills/build-timeline/SKILL.md`; `source/skills/time-pipeline-data/SKILL.md`; `source/billing/agents/` (`day-reviewer.md`, `screenshot-reader.md`, `activity-classifier.md`). `source/assignment.json` says which plugin ships each. The L145 figures come from read-only queries of the time-review database on 2026-11-06.
