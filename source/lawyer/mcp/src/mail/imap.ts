// One IMAP connection per tool call, raced against a timeout
// (docs/Plans/2026-10-15_imap-mail.md, step 2). Nothing persists between
// calls, so a stalled connection cannot outlive the call that opened it.

import type { Readable } from "node:stream";

import { ImapFlow } from "imapflow";

import { DataServerError } from "../errors.js";
import type { StructureNode, FetchedSummary } from "./body.js";
import type { MailCredential, MailState } from "./config.js";

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface FolderEntry {
  path: string;
  specialUse?: string;
  flags?: Set<string>;
  delimiter?: string;
}

export interface FetchedMessage extends FetchedSummary {
  source?: Buffer;
  bodyStructure?: StructureNode;
  headers?: Buffer;
}

/** What messageMove and messageCopy return: source UID to destination UID, when the server reports it. */
export interface CopyResult {
  destination: string;
  uidMap?: Map<number, number>;
}

// The part of imapflow's ImapFlow the mail tools use. A read opens its folder
// read-only, so the server never sets \Seen as a side effect. Only
// mail__move_messages and the move step of mail__dedupe_apply and
// mail__dedupe_apply_continue open a folder writable, and only they move or remove a message.
export interface ImapClientLike {
  capabilities: Map<string, boolean | number>;
  connect(): Promise<void>;
  logout(): Promise<void>;
  close(): void;
  list(): Promise<FolderEntry[]>;
  status(path: string, query: Record<string, boolean>): Promise<Record<string, unknown>>;
  mailboxOpen(path: string, options: { readOnly: boolean }): Promise<{ exists: number; uidValidity?: bigint | number; uidNext?: number }>;
  mailboxCreate(path: string): Promise<{ path: string; created?: boolean }>;
  mailboxRename(path: string, newPath: string): Promise<{ path: string; newPath: string }>;
  messageMove(range: string, destination: string, options: { uid: true }): Promise<CopyResult | false>;
  messageCopy(range: string, destination: string, options: { uid: true }): Promise<CopyResult | false>;
  messageDelete(range: string, options: { uid: true }): Promise<boolean>;
  fetch(range: string | number[], query: Record<string, unknown>, options?: { uid?: boolean }): AsyncIterable<FetchedMessage>;
  fetchOne(seq: string, query: Record<string, unknown>, options?: { uid?: boolean }): Promise<FetchedMessage | false | undefined>;
  search(query: Record<string, unknown>, options?: { uid?: boolean }): Promise<number[] | false | undefined>;
  download(range: string, part?: string, options?: { uid?: boolean }): Promise<{ content: Readable | AsyncIterable<Buffer> }>;
  append(path: string, content: Buffer, flags?: string[]): Promise<{ destination: string; uid?: number } | false>;
}

export type ImapClientFactory = (credential: MailCredential) => ImapClientLike;

export const defaultImapFactory: ImapClientFactory = (credential) => {
  const client = new ImapFlow({
    host: credential.host,
    port: credential.port,
    secure: credential.secure,
    auth: { user: credential.username, pass: credential.password },
    logger: false,
    socketTimeout: 30_000,
    greetingTimeout: 15_000,
    connectionTimeout: 15_000,
  });
  // Failures surface through the awaited calls; an unhandled 'error' event would crash the server.
  client.on("error", () => {});
  return client as unknown as ImapClientLike;
};

export const NOT_CONFIGURED_HINT =
  "mail is not configured: call mail__configure_credential once with the IMAP host, port and username, " +
  "and have the practitioner type the password on the page it links to, never in chat";

export function requireCredential(state: MailState): MailCredential {
  if (state.credential) return state.credential;
  throw new DataServerError(
    state.credentialError
      ? `${NOT_CONFIGURED_HINT} (the stored credential could not be read: ${state.credentialError})`
      : NOT_CONFIGURED_HINT,
    "mail_not_configured"
  );
}

const describeTimeout = (ms: number): string => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);

// Text from the server's reply, with the password removed should a server ever echo it.
function serverText(error: unknown, credential: MailCredential): string {
  const e = error as { responseText?: unknown; message?: unknown };
  const text = String(e?.responseText || e?.message || error);
  return credential.password ? text.split(credential.password).join("[redacted]") : text;
}

function isAuthFailure(error: unknown): boolean {
  const e = error as { authenticationFailed?: unknown; message?: unknown; responseText?: unknown };
  return e?.authenticationFailed === true || /auth|credential|login/i.test(`${e?.message ?? ""} ${e?.responseText ?? ""}`);
}

/** Runs `fn` on a fresh connection signed in with `credential`, within `timeoutMs`. */
export async function runImap<T>(
  credential: MailCredential,
  factory: ImapClientFactory,
  what: string,
  fn: (client: ImapClientLike) => Promise<T>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<T> {
  const client = factory(credential);
  const work = (async () => {
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  })();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = Symbol("timeout");
  const timeout = new Promise<typeof timedOut>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), timeoutMs);
  });
  try {
    const outcome = await Promise.race([work, timeout]);
    if (outcome === timedOut) {
      // The abandoned call may still reject once its socket closes; that rejection is expected.
      work.catch(() => {});
      client.close();
      throw new DataServerError(
        `mail: the IMAP server did not answer within ${describeTimeout(timeoutMs)} (${what}); the connection was closed. ` +
          "Retry once; if it fails again, report the mail server as unreachable.",
        "mail_timeout"
      );
    }
    return outcome as T;
  } catch (error) {
    if (error instanceof DataServerError) throw error;
    if (isAuthFailure(error)) {
      throw new DataServerError(
        `mail: ${credential.host} refused the sign-in for "${credential.username}" (${serverText(error, credential)}). ` +
          "Check the username and the app-specific password, then enter it again on the sign-in page " +
          "(mail__configure_credential makes a new link).",
        "mail_auth"
      );
    }
    throw new DataServerError(`mail: ${what} failed on ${credential.host}: ${serverText(error, credential)}`, "mail_error");
  } finally {
    clearTimeout(timer);
  }
}

/** runImap with the configured credential; refuses `mail_not_configured` when there is none. */
export function withImap<T>(
  state: MailState,
  factory: ImapClientFactory,
  what: string,
  fn: (client: ImapClientLike) => Promise<T>,
  timeoutMs?: number
): Promise<T> {
  return runImap(requireCredential(state), factory, what, fn, timeoutMs);
}

export async function specialFolder(client: ImapClientLike, use: string, names: string[]): Promise<string | undefined> {
  const list = await client.list();
  const hit = list.find((f) => f.specialUse === use) ?? list.find((f) => names.some((n) => n.toLowerCase() === f.path.toLowerCase()));
  return hit?.path;
}

export const sentFolder = (client: ImapClientLike) => specialFolder(client, "\\Sent", ["Sent Messages", "Sent", "Sent Items"]);
export const draftsFolder = (client: ImapClientLike) => specialFolder(client, "\\Drafts", ["Drafts"]);
export const trashFolder = (client: ImapClientLike) => specialFolder(client, "\\Trash", ["Deleted Messages", "Trash", "Deleted Items"]);

// INBOX is case-insensitive in IMAP; every other folder name is exact.
export function findFolder(list: FolderEntry[], path: string): FolderEntry | undefined {
  const inbox = path.toUpperCase() === "INBOX";
  return list.find((f) => f.path === path || (inbox && f.path.toUpperCase() === "INBOX"));
}

export const folderMissing = (path: string): DataServerError =>
  new DataServerError(`no folder named "${path}"; take the exact name from mail__list_folders`, "mail_not_found");

const leafKey = (path: string, delimiter = "/"): string =>
  path.slice(path.lastIndexOf(delimiter) + 1).replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Runs `act`, a read naming `folder`. When the server refuses and the mailbox lists no such folder,
 * the refusal names the selectable folders with the same last segment. It never opens one, so a
 * leaf name several folders share picks none of them. Any other failure keeps its own error.
 */
export async function namingFolder<T>(client: ImapClientLike, folder: string, act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    const list = await client.list().catch(() => undefined);
    if (!list || findFolder(list, folder)) throw error;
    const sameLeaf = list
      .filter((f) => !f.flags?.has("\\Noselect") && leafKey(f.path, f.delimiter) === leafKey(folder, f.delimiter))
      .map((f) => `"${f.path}"`);
    if (sameLeaf.length === 0) throw folderMissing(folder);
    throw new DataServerError(`no folder named "${folder}"; folders with that last segment: ${sameLeaf.join(", ")}`, "mail_not_found");
  }
}

export const openReadOnly = (client: ImapClientLike, folder: string) =>
  namingFolder(client, folder, () => client.mailboxOpen(folder, { readOnly: true }));

/** Refuses a server with neither MOVE nor UIDPLUS: there, removing an original could purge other messages. */
export function requireMove(client: ImapClientLike): void {
  if (client.capabilities.has("MOVE") || client.capabilities.has("UIDPLUS")) return;
  throw new DataServerError(
    "this mail server offers neither MOVE nor UIDPLUS, so messages cannot be moved without risking other messages; nothing was changed",
    "mail_move_unsupported"
  );
}

// The move on a server without MOVE, after requireMove: without UIDPLUS, imapflow's messageDelete
// would purge every message flagged deleted, not just these UIDs. An original is removed only after
// the server's COPYUID reply confirms its copy.
async function copyThenRemove(client: ImapClientLike, uids: number[], target: string): Promise<CopyResult> {
  const range = uids.join(",");
  const copied = await client.messageCopy(range, target, { uid: true });
  if (!copied) throw new DataServerError(`the server refused to copy the messages to "${target}"; nothing was removed`, "mail_error");
  if (uids.some((u) => !copied.uidMap?.has(u))) {
    throw new DataServerError(`the server did not confirm every copy in "${target}", so the originals were left in place; copies may also be in "${target}"`, "mail_error");
  }
  await client.messageDelete(range, { uid: true });
  return copied;
}

/**
 * Moves these UIDs of the open folder to `target`, after requireMove: by the server's MOVE when it
 * offers one, else copy then remove. imapflow's messageMove, on a server without MOVE, removes the
 * originals even when its copy failed, so it runs only when MOVE is offered.
 */
export const moveUids = (client: ImapClientLike, uids: number[], target: string): Promise<CopyResult | false> =>
  client.capabilities.has("MOVE") ? client.messageMove(uids.join(","), target, { uid: true }) : copyThenRemove(client, uids, target);
