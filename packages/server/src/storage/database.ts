import type { schema } from "#storage/schema.ts";
import type { BatchOptions, DatabaseAdapter, FindManyOptions, JsonFieldDef, WhereClause } from "#storage/types.ts";

type Models = typeof schema;
export type ModelName = keyof Models;

type Fields<M extends ModelName> = Models[M]["fields"];

type ValueOf<F> =
  F extends JsonFieldDef<infer T> ? T : F extends { type: "string" } ? string : F extends { type: "number" } ? number : boolean;

/** A row of `M` as it is read: every field of the schema, `null` where a nullable one is not set. */
export type RowOf<M extends ModelName> = {
  [K in keyof Fields<M>]: Fields<M>[K] extends { required: false } ? ValueOf<Fields<M>[K]> | null : ValueOf<Fields<M>[K]>;
};

/** The names of `M`'s fields. */
export type FieldOf<M extends ModelName> = keyof RowOf<M> & string;

type NullableFields<M extends ModelName> = {
  [K in keyof RowOf<M>]: null extends RowOf<M>[K] ? K : never;
}[keyof RowOf<M>];

/** A row of `M` as it is written: nullable fields may be left out. */
export type NewRow<M extends ModelName> = Omit<RowOf<M>, NullableFields<M>> & Partial<Pick<RowOf<M>, NullableFields<M>>>;

/** One read of a `findManyBatch`, of the model `M`. */
export interface ModelQuery<M extends ModelName> {
  model: M;
  opts?: FindManyOptions<FieldOf<M>>;
}

/** A read of any one model: its `model` says which, and with it the fields `opts` may name. */
export type AnyQuery = { [M in ModelName]: ModelQuery<M> }[ModelName];

/** The rows each of `Q`'s reads gives, in the order of the reads. */
export type RowsOf<Q extends readonly AnyQuery[]> = { [I in keyof Q]: RowOf<Q[I]["model"]>[] };

// https://github.com/k18k/katrix/issues/128: rows were Record<string, any>, so every field read from the database was
// unchecked and a mistyped field name went unnoticed. The row types are derived from the schema now.
/**
 * The homeserver's database: a `DatabaseAdapter` whose models are those of the schema, so rows
 * come back with the types of their table's fields.
 */
export interface Database {
  findManyBatch?<Q extends readonly AnyQuery[]>(queries: readonly [...Q], options?: BatchOptions): Promise<RowsOf<Q>>;
  create<M extends ModelName>(model: M, data: NewRow<M>): Promise<void>;
  upsert<M extends ModelName>(model: M, data: NewRow<M>): Promise<void>;
  upsertMany?<M extends ModelName>(model: M, rows: NewRow<M>[]): Promise<void>;
  findOne<M extends ModelName>(model: M, where: WhereClause[]): Promise<RowOf<M> | null>;
  /** With `fields`, the rows hold only those. */
  findMany<M extends ModelName, F extends FieldOf<M> = FieldOf<M>>(model: M, options?: FindManyOptions<F>): Promise<Pick<RowOf<M>, F>[]>;
  update<M extends ModelName>(model: M, where: WhereClause[], data: Partial<RowOf<M>>): Promise<number>;
  delete(model: ModelName, where: WhereClause[]): Promise<number>;
  max<M extends ModelName>(model: M, field: FieldOf<M>): Promise<number | null>;
  transaction?<T>(fn: (tx: Database) => Promise<T>): Promise<T>;
  migrate?: DatabaseAdapter["migrate"];
}

/**
 * `adapter` as the homeserver's database. Adapters take any model and give rows of unknown values;
 * that they return what was written, by the schema they migrated to, is their contract
 * (`adapterConformance`).
 */
export function typedDatabase(adapter: DatabaseAdapter) {
  return adapter as Database; // ts-pro-exception: the adapter contract, not the compiler, relates rows to the schema
}
