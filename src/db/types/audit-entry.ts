import type { Generated, Insertable, Selectable } from 'kysely';

export interface AuditEntry {
  id: Generated<number>;
  user: string;
  operation: string;
  primary_table: string | null;
  primary_table_primary_key: number | null;
  comment: string | null;
  created: Date;
}

export type AuditEntryInsert = Insertable<AuditEntry>;
export type AuditEntrySelect = Selectable<AuditEntry>;
