import type { Kysely } from 'kysely';

import type { Database } from '../../../db/types.ts';

export async function createMonographAuditEntryTable(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('monograph_audit_entry')
    .addColumn('id', 'integer', (col) => col.primaryKey().autoIncrement().notNull())
    .addColumn('operation', 'varchar(64)', (col) => col.notNull())
    .addColumn('primary_table', 'varchar(64)')
    .addColumn('primary_table_primary_key', 'integer')
    .addColumn('comment', 'varchar(300)')
    .addColumn('user', 'varchar(64)', (col) => col.notNull())
    .addColumn('created', 'datetime', (col) => col.notNull())
    .execute();

  return;
}
