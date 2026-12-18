import { env } from "cloudflare:workers";
import { z } from "zod";

// The kinds of account note a sales rep writes. An enum means the model can only
// pick one of these, so we never get "Call", "phone call" and "rang them" for the same thing.
export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "other"] as const;

// One schema per shape. Zod gives us the TypeScript type, the runtime check
// and the JSON Schema the model sees, all from the same definition.
export const noteSchema = z.object({
  id: z.string(),
  account: z.string(),
  kind: z.enum(NOTE_KINDS),
  text: z.string(),
  createdAt: z.string(),
});
export type Note = z.infer<typeof noteSchema>;

export const noteSummarySchema = z.object({
  id: z.string(),
  account: z.string(),
  kind: z.enum(NOTE_KINDS),
  preview: z.string(),
  createdAt: z.string(),
});
export type NoteSummary = z.infer<typeof noteSummarySchema>;

// How many characters of a note's text the list shows. Short previews keep
// list_notes small, and get_note returns the full text when the model needs it.
const PREVIEW_LENGTH = 80;

// Whose notes we are working with. It comes from the verified access token (see
// identity.ts), never from a tool argument, so the model can't ask for someone else's notes.
export type NoteOwner = { orgId: string; userId: string };

// Every key starts with the company, then the user: org:<orgId>:user:<userId>:note:<noteId>.
// list() only ever looks under one owner's prefix, so one person's notes can never show
// up in another's list, and a guessed note ID from someone else simply isn't found.
function keyPrefix(owner: NoteOwner): string {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

// Workers KV, not a variable in memory: Cloudflare runs many copies of this Worker,
// and any copy may answer the next call, so the notes must live where every copy can read them.
function store(): KVNamespace {
  return env.NOTES;
}

export async function createNote(owner: NoteOwner, account: string, kind: Note["kind"], text: string): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), account, kind, text, createdAt: new Date().toISOString() };
  const summary = toSummary(note);
  // The summary rides along as KV metadata, so list_notes can show every note
  // on a page without one extra read per note.
  await store().put(keyPrefix(owner) + note.id, JSON.stringify(note), {
    metadata: { account: summary.account, kind: summary.kind, preview: summary.preview, createdAt: summary.createdAt },
  });
  return note;
}

export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
  const raw = await store().get(keyPrefix(owner) + id);
  if (raw === null) return null;
  // Check what came back from storage too, rather than trusting it blindly.
  return noteSchema.parse(JSON.parse(raw));
}

export async function deleteNote(owner: NoteOwner, id: string): Promise<boolean> {
  const key = keyPrefix(owner) + id;
  // KV's delete() succeeds even for a missing key, so check first to tell the model the truth.
  const exists = (await store().get(key)) !== null;
  if (!exists) return false;
  await store().delete(key);
  return true;
}

type SummaryMetadata = Omit<NoteSummary, "id">;

export async function listNotes(
  owner: NoteOwner,
  limit: number,
  cursor: string | undefined,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const prefix = keyPrefix(owner);
  const page = await store().list<SummaryMetadata>({ prefix, limit, cursor });
  const notes = page.keys
    .filter((key) => key.metadata !== undefined)
    .map((key) => ({ id: key.name.slice(prefix.length), ...key.metadata! }));
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

function toSummary(note: Note): NoteSummary {
  const preview = note.text.length > PREVIEW_LENGTH ? note.text.slice(0, PREVIEW_LENGTH - 3) + "..." : note.text;
  return { id: note.id, account: note.account, kind: note.kind, preview, createdAt: note.createdAt };
}
