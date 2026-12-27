/**
 * Checks that a database file really has the structure this app would have
 * written. The schema hash inside a file only says what the file *claims* to
 * be, and the hash is public, so a file can carry the right hash and still
 * hold triggers, views or weakened rules. Run before trusting any opened file.
 */
import type { CompiledSchema } from '../types.js';
import { META_TABLE, createTableSql, quoteIdent } from './sql.js';

export class IceboltTamperedError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      `This file was changed outside the app, so it was not opened and nothing was changed: ${problems.join('; ')}. In Google Drive, "Manage versions" on the file lets you go back to an earlier copy.`,
    );
    this.name = 'IceboltTamperedError';
    this.problems = problems;
  }
}

interface Queryable {
  all(sql: string, params: readonly []): Array<Record<string, unknown>>;
}

/**
 * The parts of a CREATE TABLE, sorted: one entry per column or constraint,
 * then the options after the closing parenthesis. Ignores what a legitimate
 * upgrade changes (order of parts, spacing, quotes around names) and keeps
 * everything else. Text inside string literals is compared exactly.
 */
export function tableParts(sql: string): string[] {
  const open = sql.indexOf('(');
  if (open < 0) return [sql];
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  let i = open + 1;
  const push = (): void => {
    parts.push(cur.trim());
    cur = '';
  };
  for (; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "'") {
      let j = i + 1;
      for (; j < sql.length; j++) {
        if (sql[j] !== "'") continue;
        if (sql[j + 1] === "'") j++;
        else break;
      }
      cur += sql.slice(i, j + 1);
      i = j;
    } else if (ch === '"') {
      let j = i + 1;
      let name = '';
      for (; j < sql.length; j++) {
        if (sql[j] !== '"') name += sql[j];
        else if (sql[j + 1] === '"') {
          name += '""';
          j++;
        } else break;
      }
      // Plain names compare equal with or without quotes; anything unusual keeps them.
      cur += /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name}"`;
      i = j;
    } else if (/\s/.test(ch)) {
      if (cur !== '' && !cur.endsWith(' ')) cur += ' ';
    } else if (ch === '(') {
      depth++;
      cur += ch;
    } else if (ch === ')') {
      if (depth === 0) break;
      depth--;
      cur += ch;
    } else if (ch === ',' && depth === 0) push();
    else cur += ch;
  }
  push();
  const options = sql.slice(i + 1).replace(/;\s*$/, '').trim().toUpperCase();
  return [...parts.sort(), `options:${options}`];
}

/** Triggers, views and virtual tables run code; Icebolt never writes any. Must run before anything else touches the file. */
export function assertNoActiveContent(db: Queryable): void {
  const problems: string[] = [];
  for (const r of db.all("SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view') OR sql LIKE 'CREATE VIRTUAL%'", [])) {
    problems.push(`it contains a ${r['type'] === 'table' ? 'virtual table' : String(r['type'])} named ${JSON.stringify(String(r['name']))}`);
  }
  if (problems.length) throw new IceboltTamperedError(problems);
}

/** Every table of `schema` must be defined exactly as this app defines it, and the rows must obey those rules. */
export function assertStructure(db: Queryable, schema: CompiledSchema | null, strict: boolean): void {
  const problems: string[] = [];
  if (schema) {
    const actual = new Map(db.all("SELECT name, sql FROM sqlite_master WHERE type = 'table'", []).map((r) => [String(r['name']), String(r['sql'])]));
    const expected = new Map(schema.tables.map((t) => [t.name, createTableSql(t, strict)]));
    expected.set(META_TABLE, `CREATE TABLE ${quoteIdent(META_TABLE)} ("key" TEXT PRIMARY KEY NOT NULL, "value" TEXT NOT NULL)${strict ? ' STRICT' : ''}`);
    for (const [name, sql] of expected) {
      const found = actual.get(name);
      if (found === undefined) problems.push(`table ${JSON.stringify(name)} is missing`);
      else if (JSON.stringify(tableParts(found)) !== JSON.stringify(tableParts(sql))) problems.push(`the rules of table ${JSON.stringify(name)} were altered`);
    }
  }
  if (!problems.length) {
    const check = db.all('PRAGMA integrity_check(1)', [])[0];
    const verdict = check ? String(Object.values(check)[0]) : 'ok';
    if (verdict !== 'ok') problems.push(`its contents break the app's rules (${verdict})`);
  }
  if (problems.length) throw new IceboltTamperedError(problems);
}
