/** Bramki automatycznej retencji. Każda wątpliwość = nic nie kasujemy. */
export type Schema = Record<string, string[]>;

/** Tabele i kolumny, których nie było przy ostatnim przeglądzie (RETENTION SCHEMA REVIEW REQUIRED). */
export function unknownSchema(baseline: Schema, current: Schema): string[] {
  return Object.entries(current).flatMap(([table, columns]) => columns.filter((column) => !baseline[table]?.includes(column)).map((column) => `${table}.${column}`));
}
