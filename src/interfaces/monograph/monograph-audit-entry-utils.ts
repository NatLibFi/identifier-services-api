import type { Transaction } from 'kysely';

import { validateRowsInserted } from '../shared-interface-utils.ts';

import type { Database } from '../../db/types.ts';
import type { AuditEntryInsert } from '../../db/types/audit-entry.ts';

export async function createMonographAuditEntry(
  auditEntry: AuditEntryInsert,
  trx: Transaction<Database>,
): Promise<number> {
  const insertResult = await trx.insertInto('monograph_audit_entry').values(auditEntry).executeTakeFirstOrThrow();
  validateRowsInserted(insertResult, 1);

  // TODO: remove after development of audit entries for monographs has been finalized
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({ id: Number(insertResult.insertId), ...auditEntry, comment: auditEntry.comment ?? null }),
  );

  return Number(insertResult.insertId);
}
