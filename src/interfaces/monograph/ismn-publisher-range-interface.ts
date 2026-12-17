import type { Transaction } from 'kysely';

import HttpStatus from 'http-status';

import { ISMN_PUBLISHER_RANGE_AUDIT_OPERATIONS } from '../../constants/monograph/monograph-audit-operations.ts';

import { ApiError } from '../../utils/api-error.ts';
import { generateRangeArray } from '../../utils/generic-utils.ts';
import {
  finalizeTransaction,
  getCurrentTime,
  getTransaction,
  validateRowsInserted,
  validateRowsUpdatedExact,
} from '../shared-interface-utils.ts';
import {
  canDeleteIsmnPublisherRange,
  generateIsmnIdentifierDbEntry,
  getIsmnIdentifiers,
  getNumberOfIsmnIdentifiers,
  ismnPublisherRangeContainsIdentifier,
} from './ismn-publisher-range-interface-utils.ts';
import { getAvailableIsmnPublisherRanges } from './ismn-range-interface-utils.ts';
import { createMonographAuditEntry } from './monograph-audit-entry-utils.ts';

import { getKysely } from '../../db/database.ts';
import { DB_TABLES, type Database } from '../../db/types.ts';

import type {
  IsmnPublisherRangePublicInfo,
  IsmnPublisherRangeSelect,
} from '../../db/types/monograph/types-ismn-publisher-range.ts';
import type { MonographIdentifierBatchSelectExtended } from '../../db/types/monograph/types-monograph-identifier-batch.ts';
import type { RequestUser } from '../../generic-types.ts';
import type { CreateIsmnPublisherRangeHttp } from '../../validations/monograph/ismn-publisher-range-validation.ts';

interface IsmnPublisherRangeCreateResult {
  id: number;
  publisher_identifier: string;
  identifier_total: number;
  identifier_used: number | null;
  identifier_free: number | null;
  monograph_identifier_batches: MonographIdentifierBatchSelectExtended[];
  created: Date;
}

export async function createIsmnPublisherRange(
  ismnPublisherRangeCreateDoc: CreateIsmnPublisherRangeHttp,
  user: RequestUser,
): Promise<IsmnPublisherRangeCreateResult> {
  const { publisher_identifier, monograph_publisher_id, ismn_range_id } = ismnPublisherRangeCreateDoc;

  const ctx = await getTransaction();

  try {
    const ismnRange = await ctx.transaction
      .selectFrom('ismn_range')
      .selectAll()
      .where('id', '=', ismn_range_id)
      .executeTakeFirst();
    if (!ismnRange) {
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'Not found',
        `Selected ISMN range id ${ismn_range_id} could not be found.`,
      );
    }

    if (!ismnRange.active) {
      throw new ApiError(HttpStatus.CONFLICT, 'Conflict', `Selected ISMN range id ${ismn_range_id} is not active.`);
    }

    if (!ismnPublisherRangeContainsIdentifier(ismnRange, publisher_identifier)) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISMN range id ${ismn_range_id} does not contain publisher identifier of ${publisher_identifier}.`,
      );
    }

    // TODO: fix to utilize locked read within transaction
    // Currently concurrent assignments can result into invalid value for 'active'
    const availableIsmnRangePublisherRanges = await getAvailableIsmnPublisherRanges(ismnRange);
    const isAvailable = availableIsmnRangePublisherRanges.includes(publisher_identifier);
    const isLastAvailable = availableIsmnRangePublisherRanges.filter((v) => v !== publisher_identifier).length === 0;

    if (!isAvailable) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISMN range id ${ismn_range_id} available ISMN publisher ranges do not contain publisher identifier of ${publisher_identifier}.`,
      );
    }

    const monographPublisher = await ctx.transaction
      .selectFrom('monograph_publisher')
      .selectAll()
      .where('id', '=', monograph_publisher_id)
      .executeTakeFirst();

    if (!monographPublisher) {
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'Not found',
        `Selected monograph publisher id ${monograph_publisher_id} could not be found.`,
      );
    }

    if (monographPublisher.has_quitted) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `Selected monograph publisher id ${monograph_publisher_id} has quitted and cannot be assigned ISMN publisher identifiers to.`,
      );
    }

    // Sanity check ISMN publisher identifier does not exist in DB yet
    const existingIsmnPublisherRange = await ctx.transaction
      .selectFrom('ismn_publisher_range')
      .selectAll()
      .where('publisher_identifier', '=', publisher_identifier)
      .executeTakeFirst();

    if (existingIsmnPublisherRange !== undefined) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISMN publisher range ${publisher_identifier} has already been created and assigned to a monograph publisher.`,
      );
    }

    const associatedIsmnIdentifiers = getIsmnIdentifiers(publisher_identifier);
    const currentTime = getCurrentTime();

    // When last ISMN publisher range is assigned, deactivate range
    if (isLastAvailable) {
      const rangeActiveUpdate = await ctx.transaction
        .updateTable('ismn_range')
        .set({
          active: false,
          modified_by: user.id,
          modified: currentTime,
        })
        .where('id', '=', ismn_range_id)
        .executeTakeFirstOrThrow();

      validateRowsUpdatedExact(rangeActiveUpdate, 1);
    }

    const ismnPublisherRangeData = {
      publisher_identifier,
      monograph_publisher_id,
      ismn_range_id,
      created: currentTime,
      created_by: user.id,
      modified: currentTime,
      modified_by: user.id,
    };

    const result = await ctx.transaction
      .insertInto('ismn_publisher_range')
      .values(ismnPublisherRangeData)
      .executeTakeFirstOrThrow();

    validateRowsInserted(result, 1);

    const publisherRangeId = Number(result.insertId);

    await createMonographAuditEntry(
      {
        user: user.id,
        operation: ISMN_PUBLISHER_RANGE_AUDIT_OPERATIONS.CREATE,
        primary_table: DB_TABLES.ISMN_PUBLISHER_RANGE,
        primary_table_primary_key: publisherRangeId,
        created: currentTime,
      },
      ctx.transaction,
    );

    const numBatches = Math.ceil(associatedIsmnIdentifiers.length / 1000);

    // Note: do not change to concurrent processing using Promise.all
    // Note: in here batch is processing reference - it does not reference identifier batch entity which considers set of monograph identifiers that are publisher controlled!
    for (const batchIdx of generateRangeArray(numBatches)) {
      const batchStart = 1000 * batchIdx;
      const batchMaxEnd = batchStart + 1000;
      const batchEnd = associatedIsmnIdentifiers.length >= batchMaxEnd ? batchMaxEnd : associatedIsmnIdentifiers.length;

      const batchIdentifiers = associatedIsmnIdentifiers.slice(batchStart, batchEnd);
      const batchDbEntries = batchIdentifiers.map((identifier) =>
        generateIsmnIdentifierDbEntry(identifier, publisherRangeId),
      );

      const identifierInsertResult = await ctx.transaction
        .insertInto('ismn_identifier')
        .values(batchDbEntries)
        .executeTakeFirstOrThrow();

      validateRowsInserted(identifierInsertResult, batchIdentifiers.length);
    }

    const createResult = {
      id: publisherRangeId,
      publisher_identifier: ismnPublisherRangeData.publisher_identifier,
      identifier_total: associatedIsmnIdentifiers.length,
      identifier_used: 0,
      identifier_free: associatedIsmnIdentifiers.length,
      monograph_identifier_batches: [],
      created: ismnPublisherRangeData.created,
    };

    await finalizeTransaction(ctx, true);

    return createResult;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function readIsmnPublisherRange(
  ismnPublisherRangeId: number,
  trx?: Transaction<Database>,
): Promise<IsmnPublisherRangeSelect> {
  const ctx = await getTransaction(trx);

  try {
    const ismnPublisherRange = await ctx.transaction
      .selectFrom('ismn_publisher_range')
      .selectAll()
      .where('id', '=', ismnPublisherRangeId)
      .forUpdate()
      .executeTakeFirst();

    if (!ismnPublisherRange) {
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'Not found',
        `ISMN publisher range id ${ismnPublisherRangeId} could not be found.`,
      );
    }

    await finalizeTransaction(ctx, true);

    return ismnPublisherRange;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function readIsmnPublisherRangePublicInfo(
  ismnPublisherRangeId: number,
): Promise<IsmnPublisherRangePublicInfo> {
  const db = getKysely();

  const result = await db
    .selectFrom('ismn_publisher_range')
    .leftJoin('monograph_publisher', 'monograph_publisher.id', 'ismn_publisher_range.monograph_publisher_id')
    .select([
      'ismn_publisher_range.publisher_identifier as publisher_identifier',
      'monograph_publisher.official_name as publisher_name',
    ])
    .where('ismn_publisher_range.id', '=', ismnPublisherRangeId)
    .execute();

  const [responseEntry] = result;
  if (result.length !== 1 || !responseEntry) {
    throw new ApiError(
      HttpStatus.NOT_FOUND,
      'Not found',
      `ISMN publisher range id ${ismnPublisherRangeId} could not be found.`,
    );
  }

  const { publisher_identifier, publisher_name } = responseEntry;
  if (!publisher_identifier || !publisher_name) {
    throw new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Unprocessable entity',
      `ISMN publisher range id ${ismnPublisherRangeId} information was not available.`,
    );
  }

  return {
    publisher_identifier,
    publisher_name,
  };
}

export async function deleteIsmnPublisherRange(ismnPublisherRangeId: number, user: RequestUser) {
  const ctx = await getTransaction();

  try {
    const ismnPublisherRange = await readIsmnPublisherRange(ismnPublisherRangeId, ctx.transaction);
    const allowRangeDeletion = await canDeleteIsmnPublisherRange(ismnPublisherRange, ctx.transaction);

    if (allowRangeDeletion.result === false) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISMN publisher range id ${ismnPublisherRangeId} cannot be deleted due to a constraint: ${allowRangeDeletion.reason}`,
      );
    }

    // Remove all associated identifiers in same transaction where the ISMN publisher identifier is removed
    const ismnIdentifierResult = await ctx.transaction
      .deleteFrom('ismn_identifier')
      .where('ismn_publisher_range_id', '=', ismnPublisherRangeId)
      .executeTakeFirstOrThrow();

    // Verify removal of identifiers succeeded
    const expectedIdentifierDeleteCount = getNumberOfIsmnIdentifiers(ismnPublisherRange);

    if (Number(ismnIdentifierResult.numDeletedRows) !== expectedIdentifierDeleteCount) {
      throw new Error(
        `Expected ${expectedIdentifierDeleteCount} ISMN identifiers to be deleted, however ${Number(ismnIdentifierResult.numDeletedRows)} were.`,
      );
    }

    const publisherRangeResult = await ctx.transaction
      .deleteFrom('ismn_publisher_range')
      .where('id', '=', ismnPublisherRangeId)
      .executeTakeFirstOrThrow();

    if (Number(publisherRangeResult.numDeletedRows) !== 1) {
      throw new Error('Only ISMN publisher range should have been deleted.');
    }

    await createMonographAuditEntry(
      {
        user: user.id,
        operation: ISMN_PUBLISHER_RANGE_AUDIT_OPERATIONS.DELETE,
        primary_table: DB_TABLES.ISBN_PUBLISHER_RANGE,
        primary_table_primary_key: ismnPublisherRange.id,
        created: getCurrentTime(),
        comment: `Publisher identifier: ${ismnPublisherRange.publisher_identifier}`,
      },
      ctx.transaction,
    );

    await finalizeTransaction(ctx, true);
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}
