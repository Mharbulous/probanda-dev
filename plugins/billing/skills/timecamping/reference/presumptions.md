Read when: Step 6 is about to apply, offer, suspend or restore a standing presumption, a review page click carries `remember`, or the practitioner asks which presumptions are active.

# Standing presumptions

**Void-on-overlap:** before applying any approved presumption, check
whether the block matches more than one approved presumption's identifier
(e.g. a call involving two people who each have a standing presumption to
different matters). If it matches more than one, **neither applies** — the
presumptions may be mentioned as context, never presented as competing
authorities — and the block routes to an ordinary evidence-based ceremony.
Exclude this block from *both* presumptions' running-correlation counts, so
a routine joint occurrence never spuriously suspends an otherwise-good
presumption.

**Drift**: every time an approved presumption is applied, recompute its
running correlation. A drop below the correlation it was approved at
auto-suspends it (no ceremony needed to suspend — this is a consequence of
the evidence, not a decision) and reverts it to per-instance ceremonies
until a fresh approval ceremony, showing the new lower stats, restores it —
possibly at that lower figure. Un-suspending is itself the practitioner's
act, ceremony-gated the same as first creating a presumption. Evidence
always wins regardless of any presumption: direct evidence pointing
elsewhere overrides a standing presumption without a ceremony.

**One presumption per identifier, ever** — channel-forked variants (the
same person's name via Teams vs. email, tracked as two separate
presumptions) are forbidden. Either the identifier discriminates on its
own or it isn't presumption-eligible.

**Phone numbers**: a phone number becomes an identifier only by the practitioner's own act, never by inference from a contact name, a pattern or a count. The act is a Remember click on the review page, which `time_review__wait_click` returns as `remember` (`number`, `matter`), or a rule the practitioner states. The identifier is the 10-digit national number: no country code, spaces or punctuation. A call matches when the last ten digits of its number equal it. The matter may be the word `personal`. Save the rule at once as an approved presumption with no approval correlation, through `/timecamping-data`: identifier the ten digits, `matter_ref` the matter. A number that already has a row keeps that row, with the new matter, approved again and any suspension or void cleared. Drift never suspends it, since it rests on the practitioner's word and not on a correlation.
