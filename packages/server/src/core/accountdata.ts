import type { Homeserver } from "#homeserver.ts";

/** Whose account data, of which type; in a room when `roomId` is given, otherwise global. */
export interface AccountDataKey {
  userId: string;
  type: string;
  roomId?: string;
}

/** Store account data and tell the user's clients (their next /sync carries it). */
export async function setAccountData(hs: Homeserver, data: AccountDataKey & { content: Record<string, unknown> }) {
  await hs.streams.write((stream) =>
    hs.db.upsert("account_data", { user_id: data.userId, room_id: data.roomId ?? "", type: data.type, content: data.content, stream }),
  );
  hs.notifier.notify([data.userId]);
}

/** The content of a user's account data, or null when there is none (deleted account data is stored as empty content). */
export async function getAccountData(hs: Homeserver, key: AccountDataKey) {
  const row = await hs.db.findOne("account_data", [
    { field: "user_id", value: key.userId },
    { field: "room_id", value: key.roomId ?? "" },
    { field: "type", value: key.type },
  ]);
  return row && Object.keys(row.content).length > 0 ? row.content : null;
}
