import { M } from "@katrix/shared";
import type { StateMap } from "#core/authrules.ts";
import { splitStateKey } from "#core/events.ts";
import { LruCache } from "#core/lru.ts";
import type { Outlier, StoredEvent } from "#core/rooms.ts";

/**
 * What the room service keeps in memory of the database, and how it is dropped when it may be stale.
 * https://github.com/k18k/katrix/issues/131: these were private fields of the room service, so everything that wrote one
 * had to be a method of it. They have an owner now, which the service shares with the modules that store events.
 * @internal
 */
export class RoomCaches {
  readonly events = new LruCache<string, StoredEvent>(20000);
  readonly snapshots = new LruCache<number, Record<string, string>>(2000);
  readonly state = new Map<string, StateMap>();
  readonly extremities = new Map<string, string[]>();
  readonly outliers = new LruCache<string, Outlier>(5000);
  readonly versions = new Map<string, string>();
  readonly snapshotDepths = new LruCache<number, number>(20000);
  readonly sharing = new Map<string, Set<string>>();

  /** Drop what a write may have changed (for this instance only). */
  forget(msg: { rooms?: string[]; events?: string[]; sharing?: boolean }) {
    for (const roomId of msg.rooms ?? []) {
      this.state.delete(roomId);
      this.extremities.delete(roomId);
    }
    for (const id of msg.events ?? []) {
      this.events.delete(id);
      this.outliers.delete(id);
    }
    if (msg.sharing) this.sharing.clear();
  }

  /** Invalidations may have been missed (#92): forget everything that can change. */
  forgetChangeable() {
    for (const c of [this.state, this.extremities, this.sharing, this.events, this.outliers]) c.clear();
  }

  /** Drop all cached data for a room (after it was purged). */
  forgetRoom(roomId: string) {
    this.versions.delete(roomId);
    this.extremities.delete(roomId);
    this.state.delete(roomId);
    this.sharing.clear();
  }

  /**
   * Drop the cached sets of users sharing a room that a membership change in a room can change: those of the users whose
   * membership changed and of the room's joined members. Every join cleared them all, so each sync it woke (every member
   * of the room) computed its own again.
   */
  forgetSharing(state: StateMap, changedUsers: string[]) {
    for (const u of changedUsers) this.sharing.delete(u);
    for (const [key, ev] of state) {
      const [type, member] = splitStateKey(key);
      if (type === M.ROOM.MEMBER && ev.content?.membership === "join") this.sharing.delete(member);
    }
  }
}
