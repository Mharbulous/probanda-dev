# Which dates are left

Read when: a bill already under way is resumed, or the practitioner asks which of the matter's dates are left to review.

The calendar shows only this matter's candidate dates. `scripts/date_calendar.py` lays it out. Never work out a weekday, a week or a layout yourself, and never edit its output.

1. **Export** the matter's candidate dates: `time_pipeline__export`, namespace `item`, prefix `candidate_date:<matter number>:`, to `<matter-data folder>\bill\candidate-dates.jsonl`.
2. **List the days.** Run `scripts/date_calendar.py --records <that file>` with the host Python (`python`; if that is the WindowsApps stub, the interpreter `COCLERK_PYTHON` names). It prints the days as one JSON list, each day of a range included.
3. **Read their status.** Call `review_date__status` with `dates` that list, and save its reply unchanged as `<matter-data folder>\bill\date-status.json`.
4. **Lay it out.** Run `scripts/date_calendar.py --records <the export> --status <the reply>`.
5. **Show** its output unchanged, after one line: "Bold dates are not started, italic dates are in progress, and a blank day needs nothing more."
6. **In progress.** If any date is italic, add one line: another run is working on those dates until a time, the latest `expires_at` among them in the practitioner's local time. Never say who or what holds them.

If the script refuses, say in plain words that the calendar could not be drawn and why, and carry on with the bill. If there are no candidate dates yet, say that the list of dates is not made yet and skip the calendar.
