import HttpStatus from 'http-status';

import { ApiError } from '../../utils/api-error.ts';
import {
  finalizeTransaction,
  getCurrentTime,
  getTransaction,
  validateGetById,
  validateRowsDeleted,
  validateRowsInserted,
  validateRowsUpdatedExact,
} from '../shared-interface-utils.ts';
import {
  getAllIsbnPublisherRanges,
  getAvailableIsbnPublisherRanges,
  getIsbnRangeConflicts,
} from './isbn-range-interface-utils.ts';

import { getKysely } from '../../db/database.ts';
import {
  asIsbnRangeAdminReadList,
  asIsbnRangeAdminRead,
  type IsbnRangeAdminRead,
} from '../../dtl/monograph/isbn-range-dtl.ts';

import type { IsbnRangeSelect } from '../../db/types/monograph/types-isbn-range.ts';
import type { RequestUser } from '../../generic-types.ts';
import type { CreateIsbnRangeHttp, UpdateIsbnRangeHttp } from '../../validations/monograph/isbn-range-validation.ts';

export async function getIsbnRanges() {
  const db = getKysely();
  const result = await db.selectFrom('isbn_range').selectAll().execute();

  return await Promise.all(
    result.map(async (r) => {
      const total = getAllIsbnPublisherRanges(r).length;
      const { taken } = await db
        .selectFrom('isbn_publisher_range')
        .select(db.fn.countAll<number>().as('taken'))
        .where('isbn_range_id', '=', r.id)
        .executeTakeFirstOrThrow();

      const free = total - taken;
      return asIsbnRangeAdminReadList(r, free, taken);
    }),
  );
}

export async function createIsbnRange(isbnRangeCreateDoc: CreateIsbnRangeHttp, user: RequestUser) {
  const { gs1, registration_group, range_begin, range_end } = isbnRangeCreateDoc;
  const db = getKysely();

  const result = await db.transaction().execute(async (trx) => {
    const conflictingIsbnRanges = await getIsbnRangeConflicts(isbnRangeCreateDoc, trx);

    if (conflictingIsbnRanges.length > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN range cannot be created due to conflict between existing ISBN ranges (ids: ${conflictingIsbnRanges.map(({ id }) => id).join(', ')})`,
      );
    }

    const createResult = await trx
      .insertInto('isbn_range')
      .values({
        gs1,
        registration_group,
        range_begin,
        range_end,
        active: true,
        created: getCurrentTime(),
        created_by: user.id,
        modified: getCurrentTime(),
        modified_by: user.id,
      })
      .executeTakeFirstOrThrow();

    validateRowsInserted(createResult, 1);

    return Number(createResult.insertId);
  });

  return { id: result };
}

export async function readIsbnRange(id: number): Promise<IsbnRangeAdminRead> {
  const ctx = await getTransaction();

  try {
    const dbResult = await ctx.transaction.selectFrom('isbn_range').selectAll().where('id', '=', id).execute();

    const isbnRangeResult = validateGetById<IsbnRangeSelect>(dbResult);
    const availablePublisherRanges = await getAvailableIsbnPublisherRanges(isbnRangeResult, ctx.transaction);

    const result = asIsbnRangeAdminRead(isbnRangeResult, availablePublisherRanges);

    await finalizeTransaction(ctx, true);
    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function updateIsbnRange(id: number, isbnRangeUpdateDoc: UpdateIsbnRangeHttp, user: RequestUser) {
  const { active, range_begin, range_end } = isbnRangeUpdateDoc;

  // Process update depending on its type: Zod disallows simultaneous updates on active and other attributes
  if (active !== undefined) {
    await processIsbnRangeActiveEdit(id, active, user);
  } else {
    await processIsbnRangeEdit(id, range_begin, range_end, user);
  }

  return;
}

export async function deleteIsbnRange(id: number) {
  const db = getKysely();

  // Read to confirm range exists - this will also take care of returning 404
  await readIsbnRange(id);

  await db.transaction().execute(async (trx) => {
    const { count: numAssociatedPublisherRanges } = await trx
      .selectFrom('isbn_publisher_range')
      .select(trx.fn.countAll<number>().as('count'))
      .where('isbn_range_id', '=', id)
      .executeTakeFirstOrThrow();

    if (numAssociatedPublisherRanges !== 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN range id ${id} has ${numAssociatedPublisherRanges} associated ISBN publisher ranges.`,
      );
    }

    const deleteResult = await trx.deleteFrom('isbn_range').where('id', '=', id).executeTakeFirstOrThrow();
    validateRowsDeleted(deleteResult, 1);
  });

  return;
}

export async function processIsbnRangeActiveEdit(id: number, active: boolean, user: RequestUser) {
  const db = getKysely();

  await db.transaction().execute(async (trx) => {
    const dbResult = await trx
      .selectFrom('isbn_range')
      .selectAll()
      .where('id', '=', id)
      .forUpdate() // lock row
      .execute();

    const currentRange = validateGetById<IsbnRangeSelect>(dbResult);

    const noStateChange =
      (active === true && currentRange.active === true) || (active === false && currentRange.active === false);

    if (noStateChange) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN range id ${currentRange.id} has already active=${active}`,
      );
    }

    if (active) {
      const { taken } = await trx
        .selectFrom('isbn_publisher_range')
        .select(trx.fn.countAll<number>().as('taken'))
        .where('isbn_range_id', '=', id)
        .executeTakeFirstOrThrow();

      const rangeMaxPublisherRanges = getAllIsbnPublisherRanges(currentRange).length;

      // Sanity check: if number of taken ranges is equal to number of publisher ranges that may be given from the range, the range cannot be set to active
      if (taken === rangeMaxPublisherRanges) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'Conflict',
          `Cannot activate ISBN range id ${currentRange.id} as it does not have any more available ISBN publisher ranges.`,
        );
      }
    }

    const updateResult = await trx
      .updateTable('isbn_range')
      .set({
        active,
        modified_by: user.id,
        modified: getCurrentTime(),
      })
      .where('id', '=', currentRange.id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(updateResult, 1);
  });

  return;
}

export async function processIsbnRangeEdit(
  id: number,
  range_begin: string | undefined,
  range_end: string | undefined,
  user: RequestUser,
) {
  const db = getKysely();
  await db.transaction().execute(async (trx) => {
    const dbResult = await trx
      .selectFrom('isbn_range')
      .selectAll()
      .where('id', '=', id)
      .forUpdate() // lock row
      .execute();

    const currentRange = validateGetById<IsbnRangeSelect>(dbResult);

    // Verify range adjustment does not conflict with other existing ranges
    const proposedRangeEdit = {
      gs1: currentRange.gs1,
      registration_group: currentRange.registration_group,
      range_begin: range_begin || currentRange.range_begin,
      range_end: range_end || currentRange.range_end,
    };

    // Sanity check: verify there would be adjustment (API validation should confirm this, but just in case)
    const rangeBeginAdjusted = proposedRangeEdit.range_begin !== currentRange.range_begin;
    const rangeEndAdjusted = proposedRangeEdit.range_end !== currentRange.range_end;

    if (!rangeBeginAdjusted && !rangeEndAdjusted) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Unprocessable entity',
        `ISBN range id ${id} range_begin and range_end would not have been adjusted. Refusing to process noop.`,
      );
    }

    // Validate proposed outcome
    const proposedBeginNumber = Number(proposedRangeEdit.range_begin);
    const proposedEndNumber = Number(proposedRangeEdit.range_end);

    if (proposedBeginNumber > proposedEndNumber) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Unprocessable entity',
        `ISBN range id ${id} range adjustment is invalid: range_begin must not exceed range_end.`,
      );
    }

    // Sanity check: length must remain equal
    if (proposedRangeEdit.range_begin.length !== proposedRangeEdit.range_end.length) {
      throw new ApiError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Unprocessable entity',
        `ISBN range id ${id} range adjustment is invalid: range_begin must have equal length with range_end.`,
      );
    }

    // Find potential conflicts with other ranges that what is being processed
    const conflictingIsbnRanges = await getIsbnRangeConflicts(proposedRangeEdit, trx);
    const filteredConflictingIsbnRanges = conflictingIsbnRanges.filter((isbnRange) => isbnRange.id !== currentRange.id);

    if (filteredConflictingIsbnRanges.length > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `ISBN range cannot be updated due to conflict between existing ISBN ranges (ids: ${filteredConflictingIsbnRanges.map(({ id }) => id).join(', ')})`,
      );
    }

    const updateResult = await trx
      .updateTable('isbn_range')
      .set({
        range_begin: proposedRangeEdit.range_begin,
        range_end: proposedRangeEdit.range_end,
        modified_by: user.id,
        modified: getCurrentTime(),
      })
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(updateResult, 1);
  });

  return;
}
