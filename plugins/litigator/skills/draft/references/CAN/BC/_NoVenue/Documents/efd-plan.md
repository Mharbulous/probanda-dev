```json
{
  "renderer": "general",
  "needs_forum_parts": false,
  "title": "EFD plan",
  "exhibit_numbering": "writing",
  "goal_criteria": ["open-items", "counsel-review"],
  "parts": [
    { "heading": null, "heading_numbering": "none", "paragraph_numbering": "none", "source": "examination-details" },
    { "heading": null, "heading_numbering": "none", "paragraph_numbering": "none", "source": "examination-preliminaries" },
    { "heading": null, "heading_numbering": "none", "paragraph_numbering": "none", "source": "examination-topics" },
    { "heading": null, "heading_numbering": "none", "paragraph_numbering": "none", "source": "exhibits-shown" }
  ]
}
```

# EFD plan

An examination for discovery plan: the questions counsel means to ask one witness, grouped by goal, with the exhibits to show. It is internal, never sent, served or filed.

Draft it by `/draft`'s `SKILL.md`, as any Writing. Its title is `Examination for Discovery Plan for <Last>, <First>`, the witness's names as the appointment gives them. Every item in this file is the firm's own practice (`source: practitioner`).

## Slots

Fixed wording, checkboxes, numbering and `Ex. ___` are printed by the runtime. Write only these slots. Copy each value from its source word for word, never retyped from memory.

| Slot | Holds |
|---|---|
| `witness` | The witness's full name, as on the Appointment for Examination for Discovery |
| `time`, `location` | The appointment's date and time, and its address. Left empty, each prints a fixed placeholder |
| `interpreter` | Any text when an interpreter will attend, else empty |
| `preparation` | One item to bring per paragraph. The pleadings are always listed first |
| `terms_defined` | One line per short name: `{party:N} = <short name> \| person` or `\| corporation`, with `*` after `}` on the examinee's line |
| `topics` | Paragraphs in order: `# <part heading>`, then `goal: <key> \| <goal>` lines, then questions and `{exhibit:N}` paragraphs. Each `goal:` line is one short outcome phrase, with pinpoints and pleading context left to the questions. A question may end with its pleading pinpoint in brackets, `[NOCC para. 33]`. Goal keys: `admit-document`, `admit-fact`, `information`, `exhaust-memory`, `request-production` |
| `exhibit_sources` | One line per exhibit: `{exhibit:N} = <number> \| <description> \| {party:A},{party:B}`, N being the best copy's document id, the number and description as its List of Documents prints them, and the parties those that listed it |

A `{exhibit:N}` paragraph shows the best copy of N's label group (`/drafting-data`'s `filing-checklists.md` §16).

## Check before presenting

After every render that changes a slot, and before the mockup is presented, dispatch `litigator:efd-plan-checker` with:

- the mockup's path;
- one line per List of Documents the exhibits come from: its path and the source wording the plan prints for it;
- the Appointment for Examination for Discovery's path, or `none`.

For each `differs` or `not on list`, write the source's words into the slot, and add each `UNDEFINED NAMES` entry to `terms_defined`. Render and dispatch again until the report holds neither. A `NOTES` entry or `no appointment on file` goes to the practitioner beside the mockup.
