import { isObject, isValidUserId, M } from "@katrix/shared";
import { errors, MatrixError } from "#core/errors.ts";
import { finalisePdu, roomVersionFeatures, stateKey, SUPPORTED_ROOM_VERSIONS, type PDU } from "#core/events.ts";
import { generateRoomId } from "#core/ids.ts";
import { copyRoomPushRules } from "#core/pushrules.ts";
import { validatePowerLevelContent, type EventDraft } from "#core/rooms.ts";
import type { Homeserver } from "#homeserver.ts";

// https://github.com/k18k/katrix/issues/128: createRoom read its request as Record<string, any> and checked the initial
// state events only while sending them, after the room existed. The request is parsed here, in one place, before anything
// is created; past this point createRoom trusts its options.

const PRESETS = ["public_chat", "private_chat", "trusted_private_chat"] as const;

/** A /createRoom request (https://spec.matrix.org/v1.16/client-server-api/#post_matrixclientv3createroom), checked. */
export function parseCreateRoom(body: Record<string, unknown>, defaultVersion: string) {
  const version = body.room_version ?? defaultVersion;
  if (typeof version !== "string") throw errors.badJson("room_version must be a string");
  if (!SUPPORTED_ROOM_VERSIONS.includes(version)) throw errors.unsupportedRoomVersion();
  const visibility = body.visibility === "public" ? "public" : "private";
  const preset = body.preset ?? (visibility === "public" ? "public_chat" : "private_chat");
  if (!isPreset(preset)) throw errors.invalidParam("Unknown preset");
  const creationContent = body.creation_content ?? {};
  if (!isObject(creationContent)) throw errors.badJson("creation_content must be an object");
  const initialState = body.initial_state ?? [];
  if (!Array.isArray(initialState)) throw errors.badJson("initial_state must be an array");
  const invite = body.invite ?? [];
  if (!Array.isArray(invite) || !invite.every(isValidUserId)) throw errors.invalidParam("invite must be a list of user IDs");
  const { name, topic } = body;
  if (name !== undefined && typeof name !== "string") throw errors.badJson("name must be a string");
  if (topic !== undefined && typeof topic !== "string") throw errors.badJson("topic must be a string");
  if (Array.isArray(body.invite_3pid) && body.invite_3pid.length > 0) throw errors.threepidDenied();
  return {
    version,
    visibility,
    preset,
    creationContent,
    initialState: initialState.map(initialStateEvent),
    invite,
    name,
    topic,
    aliasName: aliasName(body.room_alias_name),
    override: powerLevelOverride(body.power_level_content_override),
    isDirect: !!body.is_direct,
  };
}

function isPreset(value: unknown): value is (typeof PRESETS)[number] {
  return PRESETS.some((p) => p === value);
}

function aliasName(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || /[:\s#]/.test(value) || value.length === 0) throw errors.invalidParam("Invalid room_alias_name");
  return value;
}

function powerLevelOverride(value: unknown) {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw errors.badJson("power_level_content_override must be an object");
  return value;
}

function initialStateEvent(ev: unknown) {
  // https://github.com/k18k/katrix/issues/128: state_key was read as any, so a non-string one was stored as is.
  if (
    !isObject(ev) ||
    typeof ev.type !== "string" ||
    !isObject(ev.content) ||
    (ev.state_key !== undefined && typeof ev.state_key !== "string")
  )
    throw errors.badJson("Invalid initial_state event");
  return { type: ev.type, state_key: ev.state_key ?? "", content: ev.content };
}

/** The initial state event that sets the power levels, if any. */
export function initialPowerLevels(initialState: ReturnType<typeof initialStateEvent>[]) {
  return initialState.find((e) => e.type === M.ROOM.POWER_LEVELS && e.state_key === "");
}

// https://github.com/k18k/katrix/issues/131: this was RoomService.createRoom (core/rooms.ts), beside event storage, state
// and caches. Creating a room is a sequence of events sent through the room service's public methods.
/** Create a room for `sender` from a /createRoom request: the create event, the creator's join, power levels and the rest. */
export async function createRoom(hs: Homeserver, sender: string, body: Record<string, unknown>) {
  const req = parseCreateRoom(body, hs.config.defaultRoomVersion);
  const { version, visibility, preset } = req;
  const features = roomVersionFeatures(version);

  const alias = req.aliasName === undefined ? undefined : `#${req.aliasName}:${hs.serverName}`;
  if (alias && (await hs.db.findOne("room_aliases", [{ field: "alias", value: alias }]))) throw errors.roomInUse();

  // The creator and additional creators are the server's to set: v11 drops `creator`, v12 derives the creators.
  const { creator: _creator, additional_creators: extra, ...requested } = req.creationContent;
  const createContent: Record<string, unknown> = { ...requested, room_version: version, ...(features.v11 ? {} : { creator: sender }) };
  const creators = new Set<string>();
  if (features.v12) {
    if (extra !== undefined && (!Array.isArray(extra) || !extra.every(isValidUserId))) {
      throw errors.badJson("additional_creators must be a list of user IDs");
    }
    const additional = new Set<string>(extra ?? []);
    // trusted_private_chat makes invitees creators instead of giving them PL 100.
    if (preset === "trusted_private_chat") for (const u of req.invite) additional.add(u);
    additional.delete(sender);
    if (additional.size) createContent.additional_creators = [...additional];
    creators.add(sender);
    for (const u of additional) creators.add(u);
  }

  let roomId: string;
  let prebuiltCreate: PDU | undefined;
  if (features.v12) {
    // The room ID is derived from the create event, which therefore has no room_id.
    const create: Omit<PDU, "room_id"> = {
      sender,
      type: M.ROOM.CREATE,
      state_key: "",
      content: createContent,
      origin_server_ts: Date.now(),
      depth: 1,
      prev_events: [],
      auth_events: [],
    };
    prebuiltCreate = finalisePdu(
      create as PDU, // ts-pro-exception: a v12 create event has no room_id; PDU requires it
      version,
      hs.serverName,
      hs.signingKey,
    );
    roomId = `!${prebuiltCreate.event_id!.slice(1)}`;
  } else {
    roomId = generateRoomId(hs.serverName);
  }
  await hs.rooms.register({ roomId, version, creator: sender, isPublic: visibility === "public" });

  const send = (draft: EventDraft) => hs.rooms.sendEvent(roomId, sender, draft);
  if (prebuiltCreate) {
    const pdu = prebuiltCreate;
    await hs.rooms.withLock(roomId, () => hs.rooms.persistEvent(roomId, version, pdu, { local: true }));
  } else {
    await send({ type: M.ROOM.CREATE, state_key: "", content: createContent });
  }
  const profile = await hs.profile(sender);
  await send({ type: M.ROOM.MEMBER, state_key: sender, content: { membership: "join", ...profile } });

  const users: Record<string, number> = features.v12 ? {} : { [sender]: 100 };
  if (preset === "trusted_private_chat" && !features.v12) for (const u of req.invite) users[u] = 100;
  const pl = {
    users,
    users_default: 0,
    events: {
      [M.ROOM.NAME]: 50,
      [M.ROOM.POWER_LEVELS]: 100,
      [M.ROOM.HISTORY_VISIBILITY]: 100,
      [M.ROOM.CANONICAL_ALIAS]: 50,
      [M.ROOM.AVATAR]: 50,
      [M.ROOM.TOMBSTONE]: features.v12 ? 150 : 100,
      [M.ROOM.SERVER_ACL]: 100,
      [M.ROOM.ENCRYPTION]: 100,
    },
    // Like Synapse: in public rooms only moderators invite; private presets let everyone invite.
    events_default: 0,
    state_default: 50,
    ban: 50,
    kick: 50,
    redact: 50,
    invite: preset === "public_chat" ? 50 : 0,
    notifications: { room: 50 },
  };
  const initialState = req.initialState;
  const initialPl = initialPowerLevels(initialState);
  const predecessor = isObject(createContent.predecessor) ? createContent.predecessor.room_id : undefined;
  if (typeof predecessor === "string") await copyRoomPushRules(hs, sender, predecessor, roomId);
  const plContent = { ...pl, ...req.override, ...initialPl?.content };
  validatePowerLevelContent(plContent, creators);
  await send({ type: M.ROOM.POWER_LEVELS, state_key: "", content: plContent });

  if (alias) {
    await hs.db.create("room_aliases", { alias, room_id: roomId, creator: sender });
    await send({ type: M.ROOM.CANONICAL_ALIAS, state_key: "", content: { alias } });
  }

  const presetState: [string, Record<string, unknown>][] = [
    [M.ROOM.JOIN_RULES, { join_rule: preset === "public_chat" ? "public" : "invite" }],
    [M.ROOM.HISTORY_VISIBILITY, { history_visibility: "shared" }],
  ];
  if (preset !== "public_chat") presetState.push([M.ROOM.GUEST_ACCESS, { guest_access: "can_join" }]);
  const initialKeys = new Set(initialState.map((e) => stateKey(e.type, e.state_key)));
  for (const [type, content] of presetState) {
    if (!initialKeys.has(stateKey(type, ""))) await send({ type, state_key: "", content });
  }
  for (const ev of initialState) {
    if (ev.type === M.ROOM.POWER_LEVELS || ev.type === M.ROOM.CREATE || ev.type === M.ROOM.MEMBER) continue;
    await send(ev);
  }
  const { name, topic } = req;
  if (name !== undefined) await send({ type: M.ROOM.NAME, state_key: "", content: { name } });
  if (topic !== undefined) {
    await send({
      type: M.ROOM.TOPIC,
      state_key: "",
      content: { topic, [M.TOPIC]: { [M.TEXT]: [{ mimetype: "text/plain", body: topic }] } },
    });
  }
  for (const invitee of req.invite) {
    // A user who blocks invites is left out; the room is still created (spec, invite blocking; #88).
    await hs.membership.invite(roomId, sender, invitee, { isDirect: req.isDirect }).catch((err) => {
      if (!(err instanceof MatrixError && err.errcode === "M_INVITE_BLOCKED")) throw err;
    });
  }
  return alias ? { room_id: roomId, room_alias: alias } : { room_id: roomId };
}
