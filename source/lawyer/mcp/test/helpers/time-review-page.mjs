// The time review page as one text: the first response followed by every day's cards, as a tab
// holds it once each day has been opened. For tests that check what a card shows.
const { loadDay, loadReadings, loadShell, renderDayCards, renderReviewPage } = await import("../../build/time-review/page.js");

export async function wholePage(seams, imgBase = null) {
  const shell = await loadShell(seams);
  const readings = await loadReadings(seams);
  const cards = [];
  for (const date of new Set(shell.blocks.map((b) => b.date))) {
    cards.push(...renderDayCards(date, shell.blocks, await loadDay(date, seams), readings, imgBase).map((c) => c.html));
  }
  return [renderReviewPage(shell), ...cards].join("\n");
}
