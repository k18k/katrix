import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseAdapter, FindManyOptions, Row, Schema, WhereClause } from "#storage/types.ts";

// https://github.com/k18k/katrix/issues/144: range operators compared with JavaScript's, which read a field that is not set
// as 0, so `lt` matched rows an SQL database leaves out. Only two numbers or two strings have an order now.
/** The order of two stored values: of numbers and of strings. Anything else (a `null` among them) has none, as in SQL. */
function compare(a: unknown, b: unknown) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return Number.NaN;
}

export function matches(row: Row, where: WhereClause[] = []) {
  for (const w of where) {
    const v = row[w.field] ?? null;
    const target = w.value ?? null;
    switch (w.operator ?? "eq") {
      case "eq":
        if (v !== target) return false;
        break;
      case "ne":
        if (v === target) return false;
        break;
      case "lt":
        if (!(compare(v, target) < 0)) return false;
        break;
      case "lte":
        if (!(compare(v, target) <= 0)) return false;
        break;
      case "gt":
        if (!(compare(v, target) > 0)) return false;
        break;
      case "gte":
        if (!(compare(v, target) >= 0)) return false;
        break;
      case "in":
        if (!(target as unknown[]).includes(v)) return false;
        break;
    }
  }
  return true;
}

/** In-memory adapter. Data is lost on restart; useful for tests and development. */
export function memoryAdapter() {
  const tables = new Map<string, Map<string, Row>>();
  const pks = new Map<string, string[]>();

  const table = (model: string) => {
    let t = tables.get(model);
    if (!t) tables.set(model, (t = new Map()));
    return t;
  };
  const keyOf = (model: string, row: Row) => JSON.stringify((pks.get(model) ?? Object.keys(row)).map((k) => row[k]));

  const inTransaction = new AsyncLocalStorage<DatabaseAdapter>();
  let gate: Promise<void> = Promise.resolve();

  /** Undo log entries: restore `row` (or delete when undefined) at `key`. */
  type Journal = { model: string; key: string; row: Row | undefined }[];

  const build = (journal: Journal | null) => {
    const set = (model: string, key: string, row: Row | undefined) => {
      const t = table(model);
      journal?.push({ model, key, row: t.get(key) });
      if (row === undefined) t.delete(key);
      else t.set(key, row);
    };
    const adapter: DatabaseAdapter = {
      async migrate(schema: Schema) {
        for (const [name, def] of Object.entries(schema)) pks.set(name, def.primaryKey);
      },
      async create(model, data) {
        const key = keyOf(model, data);
        if (table(model).has(key)) throw new Error(`Duplicate primary key in ${model}`);
        set(model, key, structuredClone(data));
      },
      async upsert(model, data) {
        set(model, keyOf(model, data), structuredClone(data));
      },
      async findOne(model, where) {
        for (const row of table(model).values()) if (matches(row, where)) return structuredClone(row);
        return null;
      },
      async findMany(model, opts: FindManyOptions = {}) {
        let rows = [...table(model).values()].filter((r) => matches(r, opts.where));
        if (opts.sortBy) {
          const { field, direction } = opts.sortBy;
          const dir = direction === "asc" ? 1 : -1;
          rows.sort((a, b) => dir * (compare(a[field], b[field]) || 0));
        }
        if (opts.limit !== undefined) rows = rows.slice(0, opts.limit);
        if (opts.fields?.length) return rows.map((r) => Object.fromEntries(opts.fields!.map((f) => [f, structuredClone(r[f] ?? null)])));
        return rows.map((r) => structuredClone(r));
      },
      async update(model, where, data) {
        let count = 0;
        // oxlint-disable-next-line unicorn/no-useless-spread -- copy on purpose: the loop removes entries
        for (const [key, row] of [...table(model).entries()]) {
          if (!matches(row, where)) continue;
          const updated = { ...row, ...structuredClone(data) };
          set(model, key, undefined);
          set(model, keyOf(model, updated), updated);
          count++;
        }
        return count;
      },
      async delete(model, where) {
        let count = 0;
        // oxlint-disable-next-line unicorn/no-useless-spread -- copy on purpose: the loop removes entries
        for (const [key, row] of [...table(model).entries()]) {
          if (matches(row, where)) {
            set(model, key, undefined);
            count++;
          }
        }
        return count;
      },
      async max(model, field) {
        let max: number | null = null;
        for (const row of table(model).values()) {
          const v = row[field];
          if (typeof v === "number" && (max === null || v > max)) max = v;
        }
        return max;
      },
      async transaction(fn) {
        // Already inside a transaction (on this async path): join it.
        const current = inTransaction.getStore();
        if (current) return fn(current);
        const previous = gate;
        let release!: () => void;
        gate = new Promise((r) => (release = r));
        await previous;
        const log: Journal = [];
        const tx = build(log);
        try {
          return await inTransaction.run(tx, () => fn(tx));
        } catch (err) {
          for (const entry of log.reverse()) {
            if (entry.row === undefined) table(entry.model).delete(entry.key);
            else table(entry.model).set(entry.key, entry.row);
          }
          throw err;
        } finally {
          release();
        }
      },
    };
    if (journal) return adapter;
    // https://github.com/k18k/katrix/issues/101: a rollback restores the values the transaction
    // replaced, so a write made meanwhile outside it was overwritten. Outside transactions, operations wait while
    // one is open; the check and the operation (synchronous in this adapter) run in the same step.
    const run =
      <A extends unknown[], R>(op: (...args: A) => Promise<R>) =>
      async (...args: A) => {
        if (inTransaction.getStore()) return op(...args);
        for (;;) {
          const current = gate;
          await current;
          if (current === gate) return op(...args);
        }
      };
    return {
      ...adapter,
      create: run(adapter.create),
      upsert: run(adapter.upsert),
      findOne: run(adapter.findOne),
      findMany: run(adapter.findMany),
      update: run(adapter.update),
      delete: run(adapter.delete),
      max: run(adapter.max),
    } satisfies DatabaseAdapter;
  };
  return build(null);
}
