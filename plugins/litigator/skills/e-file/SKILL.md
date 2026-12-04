---
name: e-file
description: >-
  Use when e-filing through CSO or a court portal (or a set-down's filing step);
  do not use for drafting, deadlines, or filing receipts.
metadata:
  author: Probanda Legal
  tags: [litigation, e-filing, bcsc, cso, court-portal]
---

<!-- litigator v0.32.3 -->
> **Installed copy.** Relative paths below cite this skill's shipped tree.
> Resolve in order: current file's dir, `${CLAUDE_SKILL_DIR}/<path>`, then `${CLAUDE_SKILL_DIR}/../<path>` (so `shared/x.md` is `${CLAUDE_SKILL_DIR}/../shared/x.md`).
> `${CLAUDE_SKILL_DIR}` is this SKILL.md's directory even if unsubstituted: never search or guess.
> Read references and shared files with Read (whole or offset/limit), never via shell, the litigation data server's skill-source tool, or a folder-access request; run declared scripts and templates from there too.
> Before each fresh read (not already in context), list only `${CLAUDE_SKILL_DIR}/../../..`. If it holds this plugin's folder name (sans `~g<N>`)
> plus a `~g<N>` higher than this plugin's folder's own (none counts as 0), or if `${CLAUDE_SKILL_DIR}` no longer exists, the plugin was re-synced mid-session:
> retry the three paths with the highest `~g<N>` copy's `skills/<this skill>` dir and tell the user once that the plugin updated mid-session (old version comment to new SKILL.md comment).
> If still missing at every path, STOP and report the exact path and error: do not substitute, re-derive script logic, search elsewhere, or diagnose further; ask the user to reinstall the plugin and fully restart the app.
> **HTML pages.** Every HTML file this plugin writes is a human interface generated from its databases;
> never view, read, grep, parse, script over, author, or request a screenshot of one (you may present it to a human user, staging first where needed, and view screenshots the user provides).
> Rule and data to use instead: `shared/html-pages.md`.

## Contents

| Section | Read when |
|---|---|
| Purpose | Confirming scope and handoffs before starting |
| Prerequisites | Checking required package, browser lane, and companion tools |
| Instructions — 1. Hard rules | Always, first |
| Instructions — 2. Venue index | Choosing the portal's reference file |
| Instructions — 3. Before the portal | Before opening the portal |
| Instructions — 4. One page at a time | Every portal page |
| Instructions — 5. Portal mechanics | Driving the browser |
| Instructions — 6. Checking a portal's copy | The portal flattened or converted a document |
| Instructions — 7. Receipt and after | The practitioner has submitted |
| Instructions — 8. A venue with no reference file | No row in section 2 fits |
| Examples | Formatting page reports, copy checks, and receipt handoffs |
| Limitations | Checking hard boundaries and out-of-scope tasks |
| Troubleshooting | Handling portal validation errors, pop-ups, stale elements, or flattened PDFs |

# E-file a package

## Purpose

E-file a finalized package through a court or tribunal's online filing portal, page by page, with the practitioner reviewing every page and clicking every button that advances, agrees, signs, or submits. First supported venue: the Supreme Court of British Columbia through Court Services Online (CSO).

Out-of-scope handoffs:
- Preparing or rendering documents: `/draft` and `/publish`.
- Computing any date or deadline: the `lawyer:docket-clerk` agent.
- Answering what the law requires: `/legal-research`.
- Naming and filing downloaded receipts: `/file-manager:housekeeping`.

## Prerequisites

- Finalized package documents in the matter's own folder, signed wherever required.
- A live Chrome browser session available as a single lane (no other browser agent, such as Chrome-mode `law-getter`, running concurrently).
- The practitioner present to sign in to the portal, confirm preconditions, review each filled page, and click every advancing, agreement, payment, or submission button.
- The matching venue reference file from the Venue index (if one exists for the forum), plus optional companion tools as needed (`lawyer:docket-clerk`, `/compare-documents`, `/file-manager:housekeeping`).

## Instructions

The session fills each portal page and stops. The practitioner reviews it and clicks to advance. The practitioner signs every document and makes every submission.

### 1. Hard rules

- Never click Next, I Agree, Submit Original, or any final submit or pay button. Never sign anything, never enter or read credentials, and stop at the sign-in page until the practitioner says they are signed in.
- Save links that only add a row to the current page are allowed. They do not advance the page.
- No deadline arithmetic in this skill: every date, including the last day to file or serve, goes to the `lawyer:docket-clerk` agent (`shared/deadline-isolation.md`, "Calling docket-clerk").
- No statements of law. A rule is given only as its quoted text with its source. A question of what the law requires goes to `/legal-research`.
- Files are moved natively, never copied then deleted. Filing downloaded receipts goes through `/file-manager:housekeeping`, which only the practitioner can start.
- Internals stay confidential (`shared/internals-confidentiality.md`): the practitioner sees portal words and outcomes, never tool, agent or file-layout mechanics.
- No client or matter content is written anywhere outside the matter's own folders.
- The Chrome session is one lane. Never drive the portal while another browser agent, such as a Chrome-mode `law-getter` run, is running.

### 2. Venue index

Choose the row from the matter's forum, and read only that row's file.

| Country | Province or state | Venue | Portal | Reference file |
|---|---|---|---|---|
| CAN | BC | Supreme Court of British Columbia | Court Services Online | `references/CAN/BC/BCSC/cso.md` |

No row fits: section 8.

### 3. Before the portal

1. **The package.** Validate it against the reference file's package checklist: each document present, in the matter's folder, in its final form. A missing or unfinished document stops the filing. Say which one.
2. **Signatures.** Render every document that must be signed and look at each signature line. A text check cannot see a signature. Confirm each statement names the right document. An unsigned document stops the filing until the practitioner supplies a signed copy.
3. **Preconditions.** Where the reference file lists conditions that must hold before filing, ask the practitioner to confirm each. A date in one goes to the docket-clerk agent, never counted here.
4. **Sign-in.** Open the portal's start page and stop. The practitioner signs in and says so.

### 4. One page at a time

1. Fill the whole page from the reference file and the package.
2. In one message, report what was entered and any open question.
3. Wait for the practitioner to say they clicked to advance. Then read the new page before filling it.

Leave the practitioner's own actions alone. If they have opened an edit or a dialog, ask before closing it. A portal validation error or message that refuses a page is reported in its own words, with the field it names, and resolved with the practitioner before retrying.

### 5. Portal mechanics

- **Pop-ups are invisible to the browser extension.** Where a page opens a pop-up, open the pop-up's address in your own tab, work it there, close the tab, and type what it shows into the form. The reference file gives the address where it is known.
- **Find elements again after every Save or reload.** A reference from before the reload is stale.
- **Upload with the file-upload tool, never by clicking Choose File**, which opens a native dialog the extension cannot see. Large files take several seconds: wait, then confirm the new row appears before adding the next document.
- **An empty Save adds nothing.** A `"required"` validation error after a Save means the form was empty or the element was stale. Find it again and refill.

### 6. Checking a portal's copy

When a portal flattens or converts a document and asks the filer to confirm nothing was lost:

1. Download the portal's copy as the page offers it.
2. Compare it with the original by `/compare-documents`. Where that skill is not installed, compare deterministically first: page count, page size and rotation, each page's text, and each page's rendered image. Only pages that differ need a model's eyes.
3. Report to the practitioner which pages changed and how, and how many matched. They choose whether to accept the portal's copy or submit the original, and click it themselves.

### 7. Receipt and after

1. Note the package or submission number the receipt page shows.
2. Download each receipt and submission document the page offers, as the reference file lists them. They land in Downloads.
3. Tell the practitioner to run `/file-manager:housekeeping` on those downloads, which names and files them after their approval. Without the file-manager plugin, say the receipts stay in Downloads until moved, and move nothing.
4. Any follow-on date, such as a service or record deadline, goes to the docket-clerk agent.
5. Recording the filing on the Writing's Work Board stays with the `/draft` session working the job. This skill writes nothing to the matter's records.

### 8. A venue with no reference file

Run sections 1 and 3 to 7 against the live portal, reading each page as it comes. At the end, offer to send the portal's page sequence and quirks through `/lawyer:suggestion`, with no names, numbers or matter details, so a reference file can be added for the next filing.

## Examples

### Example 1: Reporting a filled portal page before stopping

```markdown
Step 1 (Identification) is filled and ready for your review:
- File type: Existing
- Court/Case File Number: <file number> (verified style of cause in Vancouver Law Courts, Supreme Civil (General))
- Rejected document / Fee waiver / CFCSA / Protection order / Rush: No
- E-mail notification: Yes
- Your file number: <client-matter number>

Open question: Confirm whether this filing should be marked Rush (currently set to No).
Please review the page and let me know once you have clicked Next.
```

### Example 2: Reporting a flattened-copy check and receipt handoff

```markdown
Flattened copy check for Affidavit #1 (14 pages):
- 13 pages match the original in text, layout, stamps, and signatures.
- Page 9 displays rotated 90 degrees clockwise; no text, stamp, or signature was lost.

Please select I Agree or Submit Original on the portal and let me know when you advance.
```

```markdown
Package #<package number> is submitted.
Downloaded to Downloads:
- CSOSubmissionReport_<date>.pdf
- CSOReceipt_<date>.pdf

Run /file-manager:housekeeping when you are ready to name and file those receipts into the matter folder.
```

## Limitations

- Never clicks Next, I Agree, Submit Original, or any final submit or pay button; never signs documents; never enters or reads portal credentials.
- Never performs deadline arithmetic (delegated to `lawyer:docket-clerk`) or states what the law requires (delegated to `/legal-research`).
- Writes nothing to the matter's records (Work Board updates stay with `/draft`) and writes no client or matter content outside the matter's own folders.
- Never moves downloaded receipts directly; filing them requires `/file-manager:housekeeping` (without `file-manager`, receipts remain in Downloads).
- Browser automation cannot see pop-up windows or native file-chooser dialogs, and Chrome cannot be shared with another active browser agent.
- Built-in venue guidance currently covers BC Supreme Court (CSO) only; other venues run against the live portal under section 8.

## Troubleshooting

| Symptom / Error | Cause | Solution |
| --- | --- | --- |
| Missing, unfinished, or unsigned package document | Pre-filing checklist or rendered signature check failed | Stop the filing, name the specific document, and wait for the practitioner to supply a final signed copy. |
| Pop-up window (such as file-number look-up) is invisible | Browser extension cannot attach to pop-ups | Open the pop-up URL in your own tab, complete the look-up, close the tab, and enter the values into the form. |
| Native file-chooser dialog blocks upload | Clicking Choose File opens an OS dialog the extension cannot see | Close the dialog and upload with the file-upload tool directly; wait and confirm the new row appears before adding the next file. |
| `"required"` validation error after clicking Save | Form was empty or element references became stale after a prior Save or reload | Re-query the page elements, refill the fields, click Save, and confirm the new row appears. |
| Portal refuses a page with a validation error | Field value or required option rejected by the portal | Report the portal's exact message and named field to the practitioner and resolve it before retrying. |
| Portal flattens or rotates a PDF on upload | Compatibility conversion during upload | Download the portal's copy, compare via `/compare-documents` (or deterministically page by page), report differences, and let the practitioner choose I Agree or Submit Original. |
| Another browser agent is using Chrome | Chrome session is single-lane | Wait until the other browser agent (such as Chrome-mode `law-getter`) finishes before driving the portal. |
| `file-manager` plugin is not installed after download | Optional plugin unavailable for moving receipts | Leave the receipts in Downloads, move nothing, and inform the practitioner. |
