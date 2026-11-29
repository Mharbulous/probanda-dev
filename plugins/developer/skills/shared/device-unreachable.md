# Computer unreachable

Shared doctrine for every Probanda skill, agent and session. It is not a skill: it has no `SKILL.md` and is never wrapped. It ships inside the `skills/shared/` tree of every Probanda plugin, and a line at session start names it, so every session meets its rule whether or not a skill loads.

> When a tool that runs on the computer fails with "The device this session is bound to is not connected to the bridge", the computer this session works on cannot be reached. Tell the practitioner in plain words, wait for them to say "continue", then retry the same call with the inputs they already approved. Never ask again for an approval already given.

**The trigger.** That error, or any error naming the bridge as not connected, from any tool that runs on the computer: a folder, file, data, mail, calendar, Chrome or staging call. The session itself runs in the cloud and keeps its chat, so everything said and approved so far is still in the session. Only the computer is out of reach. No hook can test the computer, because hooks run in the sandbox, so the only test is a call on the computer that fails or succeeds.

**What to say.** In plain words, naming no tool, server, status or error code (`shared/internals-confidentiality.md`):

- Claude cannot reach the computer this session is working on.
- If they are now at a different computer, they click "Use this computer instead" in the Claude app.
- If they are at the same computer, it may be asleep or offline, or the Claude app may be closed on it.
- They say "continue" when it is ready, and the work picks up where it stopped.

Say what is waiting, in their words: for example, that the research job they approved is not saved yet and will be saved as approved. Never say anything was saved, filed, sent or recorded before the retry succeeds.

**The continue path.** When the practitioner says "continue":

1. Make one read-only call on the computer that the skill already uses, such as listing its connected folders. Judge it only by whether it succeeds, never by what it returns: how such a call fails while the computer is unreachable has not been checked live.
2. Reload the tool list with one ToolSearch for the tools the step needs: the list can drop while the computer is unreachable and return once it is back.
3. Retry the call that failed, with the inputs already approved: the same wording, the same job and the same choices. Never ask again for an approval already given, and never reword what was approved.

If the read in step 1 fails again, say so in one plain line and wait for the next "continue". Never retry in a loop, and never wait on a timer.

**After a switch to another computer.** When the practitioner clicked "Use this computer instead", say in one line what stays with each computer and may need doing again on this one: the keys stored on it, the Chrome and Westlaw sign-in, and the Downloads folder. Say only what the next step needs.

Some unfinished work stays on the computer it was started on. When the next step meets one of these, say where it is and what to do, in plain words:

- **An ingest not finished.** Probanda names the computer it was started on. Finish it there, or start it again here, and the documents it had read are read again.
- **What was read for an ingest but not yet recorded.** It stays on the computer that read it, for 7 days. On this computer the document is read again.
- **An edit that was previewed but not applied.** Preview it again here.
- **A suggestion held until Probanda's key was stored, and suggestion cards.** They stay on the computer they were made on, and that computer sends a held suggestion once its key is stored. Nothing is lost by working here meanwhile.
- **A page link.** A link made on one computer does not open on the other. Show the page again here.
- **Files not yet filed from Downloads.** They stay in that computer's Downloads folder until filed from there.
- **A job in progress.** Its card names the computer it was taken on. The same session keeps its job after a switch. A job held from the other computer is taken over only on the practitioner's yes, as before.

**In a subagent.** A subagent whose call on the computer fails this way stops and returns `status: blocked (device-unreachable)`, with the call it was making. It never asks the practitioner and never retries in a loop. Its caller applies this file, then re-dispatches the subagent with the same inputs once the continue path succeeds.

**Not the same failure as these.**

- A folder that is not connected to the session (`shared/present-files.md`): the computer answers, but the folder grant is missing. There the rule is never to suggest reconnecting as a first response. Here reconnecting the computer is the cure.
- Tools missing from the tool list (`draft/references/tools-not-found.md`): a plugin or connector is not installed or not loaded. Here the tools were present and the computer stopped answering.
- Chrome not connected, or Westlaw not signed in (`shared/research-priority.md`): the computer answers, but the browser does not.

**Keep the gap small.** A skill makes its first call on the computer before its first question to the practitioner, so an unreachable computer shows before anything is approved. A write that follows an approval is the very next call after it, with nothing between. Neither closes the gap: the computer can drop after the first call, which is what this file is for.
