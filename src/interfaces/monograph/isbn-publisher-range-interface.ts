import type { Transaction } from 'kysely';

import HttpStatus from 'http-status';

import { ISBN_PUBLISHER_RANGE_AUDIT_OPERATIONS } from '../../constants/monograph/monograph-audit-operations.ts';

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
  canDeleteIsbnPublisherRange,
  generateIsbnIdentifierDbEntry,
  getIsbnIdentifiers,
  getNumberOfIsbnIdentifiers,
  isbnPublisherRangeContainsIdentifier,
} from './isbn-publisher-range-interface-utils.ts';
import { getAvailableIsbnPublisherRanges } from './isbn-range-interface-utils.ts';
import { createMonographAuditEntry } from './monograph-audit-entry-utils.ts';

import { getKysely } from '../../db/database.ts';
import { DB_TABLES, type Database } from '../../db/types.ts';

import type {
  IsbnPublisherRangePublicInfo,
  IsbnPublisherRangeSelect,
} from '../../db/types/monograph/types-isbn-publisher-range.ts';
import type { MonographIdentifierBatchSelectExtended } from '../../db/types/monograph/types-monograph-identifier-batch.ts';
import type { RequestUser } from '../../generic-types.ts';
import type { CreateIsbnPublisherRangeHttp } from '../../validations/monograph/isbn-publisher-range-validation.ts';

interface IsbnPublisherRangeCreateResult {
  id: number;
  publisher_identifier: string;
  identifier_total: number;
  identifier_used: number | null;
  identifier_free: number | null;
  monograph_identifier_batches: MonographIdentifierBatchSelectExtended[];
  created: Date;
}

export async function createIsbnPublisherRange(
  isbnPublisherRangeCreateDoc: CreateIsbnPublisherRangeHttp,
  user: RequestUser,
): Promise<IsbnPublisherRangeCreateResult> {
  const { publisher_identifier, monograph_publisher_id, isbn_range_id } = isbnPublisherRangeCreateDoc;

  const ctx = await getTransaction();

  try {
    const isbnRange = await ctx.transaction
      .selectFrom('isbn_range')
      .selectAll()
      .forUpdate()
      .where('id', '=', isbn_range_id)
      .executeTakeFirst();

    if (!isbnRange) {
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'Not found',
        `Selected ISBN range id ${isbn_range_id} could not be found.`,
      );
    }

    if (!isbnRange.active) {
      throw new ApiError(HttpStatus.CONFLICT, 'Conflict', `Selected ISBN range id ${isbn_range_id} is not active.`);
    }

    if (!isbnPublisherRangeContainsIdentifier(isbnRange, publisher_identifier)) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN range id ${isbn_range_id} does not contain publisher identifier of ${publisher_identifier}.`,
      );
    }

    // Currently concurrent assignments can result into invalid value for 'active'
    const availableIsbnRangePublisherRanges = await getAvailableIsbnPublisherRanges(isbnRange, ctx.transaction);
    const isAvailable = availableIsbnRangePublisherRanges.includes(publisher_identifier);
    const isLastAvailable = availableIsbnRangePublisherRanges.filter((v) => v !== publisher_identifier).length === 0;

    if (!isAvailable) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN range id ${isbn_range_id} available ISBN publisher ranges do not contain publisher identifier of ${publisher_identifier}.`,
      );
    }

    const monographPublisher = await ctx.transaction
      .selectFrom('monograph_publisher')
      .selectAll()
      .where('id', '=', monograph_publisher_id)
      .forUpdate()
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
        `Selected monograph publisher id ${monograph_publisher_id} has quitted and cannot be assigned ISBN publisher identifiers to.`,
      );
    }

    const existingIsbnPublisherRange = await ctx.transaction
      .selectFrom('isbn_publisher_range')
      .selectAll()
      .where('publisher_identifier', '=', publisher_identifier)
      .executeTakeFirst();

    if (existingIsbnPublisherRange !== undefined) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN publisher range ${publisher_identifier} has already been created and assigned to a monograph publisher.`,
      );
    }

    const associatedIsbnIdentifiers = getIsbnIdentifiers(publisher_identifier);

    // Start creation process
    const currentTime = getCurrentTime();

    // When last ISBN publisher range is assigned, deactivate range
    if (isLastAvailable) {
      const rangeActiveUpdate = await ctx.transaction
        .updateTable('isbn_range')
        .set({
          active: false,
          modified_by: user.id,
          modified: currentTime,
        })
        .where('id', '=', isbn_range_id)
        .executeTakeFirstOrThrow();

      validateRowsUpdatedExact(rangeActiveUpdate, 1);
    }

    const isbnPublisherRangeData = {
      publisher_identifier,
      monograph_publisher_id,
      isbn_range_id,
      created: currentTime,
      created_by: user.id,
      modified: currentTime,
      modified_by: user.id,
    };

    const result = await ctx.transaction
      .insertInto('isbn_publisher_range')
      .values(isbnPublisherRangeData)
      .executeTakeFirstOrThrow();

    validateRowsInserted(result, 1);

    const publisherRangeId = Number(result.insertId);

    await createMonographAuditEntry(
      {
        user: user.id,
        operation: ISBN_PUBLISHER_RANGE_AUDIT_OPERATIONS.CREATE,
        primary_table: DB_TABLES.ISBN_PUBLISHER_RANGE,
        primary_table_primary_key: publisherRangeId,
        created: currentTime,
      },
      ctx.transaction,
    );

    const numBatches = Math.ceil(associatedIsbnIdentifiers.length / 1000);

    // Note: do not change to concurrent processing using Promise.all
    // Note: in here batch is processing reference - it does not reference identifier batch entity which considers set of monograph identifiers that are publisher controlled!
    for (const batchIdx of generateRangeArray(numBatches)) {
      const batchStart = 1000 * batchIdx;
      const batchMaxEnd = batchStart + 1000;
      const batchEnd = associatedIsbnIdentifiers.length >= batchMaxEnd ? batchMaxEnd : associatedIsbnIdentifiers.length;

      const batchIdentifiers = associatedIsbnIdentifiers.slice(batchStart, batchEnd);
      const batchDbEntries = batchIdentifiers.map((identifier) =>
        generateIsbnIdentifierDbEntry(identifier, publisherRangeId),
      );

      const identifierInsertResult = await ctx.transaction
        .insertInto('isbn_identifier')
        .values(batchDbEntries)
        .executeTakeFirstOrThrow();

      validateRowsInserted(identifierInsertResult, batchIdentifiers.length);
    }

    const createResult = {
      id: publisherRangeId,
      publisher_identifier: isbnPublisherRangeData.publisher_identifier,
      identifier_total: associatedIsbnIdentifiers.length,
      identifier_used: 0,
      identifier_free: associatedIsbnIdentifiers.length,
      monograph_identifier_batches: [],
      created: isbnPublisherRangeData.created,
    };

    await finalizeTransaction(ctx, true);

    return createResult;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function readIsbnPublisherRange(
  isbnPublisherRangeId: number,
  trx?: Transaction<Database>,
): Promise<IsbnPublisherRangeSelect> {
  const ctx = await getTransaction(trx);

  try {
    const isbnPublisherRange = await ctx.transaction
      .selectFrom('isbn_publisher_range')
      .selectAll()
      .where('id', '=', isbnPublisherRangeId)
      .forUpdate()
      .executeTakeFirst();

    if (!isbnPublisherRange) {
      throw new ApiError(
        HttpStatus.NOT_FOUND,
        'Not found',
        `ISBN publisher range id ${isbnPublisherRangeId} could not be found.`,
      );
    }

    await finalizeTransaction(ctx, true);

    return isbnPublisherRange;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function readIsbnPublisherRangePublicInfo(
  isbnPublisherRangeId: number,
): Promise<IsbnPublisherRangePublicInfo> {
  const db = getKysely();

  const result = await db
    .selectFrom('isbn_publisher_range')
    .leftJoin('monograph_publisher', 'monograph_publisher.id', 'isbn_publisher_range.monograph_publisher_id')
    .select([
      'isbn_publisher_range.publisher_identifier as publisher_identifier',
      'monograph_publisher.official_name as publisher_name',
    ])
    .where('isbn_publisher_range.id', '=', isbnPublisherRangeId)
    .execute();

  const [responseEntry] = result;
  if (result.length !== 1 || !responseEntry) {
    throw new ApiError(
      HttpStatus.NOT_FOUND,
      'Not found',
      `ISBN publisher range id ${isbnPublisherRangeId} could not be found.`,
    );
  }

  const { publisher_identifier, publisher_name } = responseEntry;
  if (!publisher_identifier || !publisher_name) {
    throw new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Unprocessable entity',
      `ISBN publisher range id ${isbnPublisherRangeId} information was not available.`,
    );
  }

  return {
    publisher_identifier,
    publisher_name,
  };
}

export async function deleteIsbnPublisherRange(isbnPublisherRangeId: number, user: RequestUser) {
  const ctx = await getTransaction();

  try {
    const isbnPublisherRange = await readIsbnPublisherRange(isbnPublisherRangeId, ctx.transaction);
    const allowRangeDeletion = await canDeleteIsbnPublisherRange(isbnPublisherRange, ctx.transaction);

    if (allowRangeDeletion.result === false) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN publisher range id ${isbnPublisherRangeId} cannot be deleted due to a constraint: ${allowRangeDeletion.reason}`,
      );
    }

    // Remove all associated identifiers in same transaction where the ISBN publisher identifier is removed
    const isbnIdentifierResult = await ctx.transaction
      .deleteFrom('isbn_identifier')
      .where('isbn_publisher_range_id', '=', isbnPublisherRangeId)
      .executeTakeFirstOrThrow();

    // Verify removal of identifiers succeeded
    const expectedIdentifierDeleteCount = getNumberOfIsbnIdentifiers(isbnPublisherRange);

    if (Number(isbnIdentifierResult.numDeletedRows) !== expectedIdentifierDeleteCount) {
      throw new Error(
        `Expected ${expectedIdentifierDeleteCount} ISBN identifiers to be deleted, however ${Number(isbnIdentifierResult.numDeletedRows)} were.`,
      );
    }

    const publisherRangeResult = await ctx.transaction
      .deleteFrom('isbn_publisher_range')
      .where('id', '=', isbnPublisherRangeId)
      .executeTakeFirstOrThrow();

    if (Number(publisherRangeResult.numDeletedRows) !== 1) {
      throw new Error('Only ISBN publisher range should have been deleted.');
    }

    await createMonographAuditEntry(
      {
        user: user.id,
        operation: ISBN_PUBLISHER_RANGE_AUDIT_OPERATIONS.DELETE,
        primary_table: DB_TABLES.ISBN_PUBLISHER_RANGE,
        primary_table_primary_key: isbnPublisherRange.id,
        created: getCurrentTime(),
        comment: `Publisher identifier: ${isbnPublisherRange.publisher_identifier}`,
      },
      ctx.transaction,
    );

    await finalizeTransaction(ctx, true);

    return;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}
