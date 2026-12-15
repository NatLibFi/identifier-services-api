import type {
  Command,
  DeleteResult,
  ExpressionBuilder,
  InsertResult,
  ReferenceExpression,
  Transaction,
  UpdateResult,
} from 'kysely';

import HttpStatus from 'http-status';
import { sql } from 'kysely';
import { DateTime } from 'luxon';

import { ApiError } from '../utils/api-error.ts';

import { getKysely } from '../db/database.ts';

import type { Database } from '../db/types.ts';

/**
 Transaction usage in interface:

 export async function exampleFunction(
  entityId: number,
  user: RequestUser,
  trx?: Transaction<Database>,
  ) {
    const ctx = await getTransaction(trx);

    try {
      const entity = await readEntity(entityId, ctx.transaction);
      // ... work using ctx.transaction ...
      await finalizeTransaction(ctx, true);
      return entity;
    } catch (error) {
      await finalizeTransaction(ctx, false);
      throw error;
    }
  }
*/

interface TransactionContext {
  transaction: Transaction<Database>;
  /** True when this context created the transaction and is responsible for committing/rolling it back. */
  owned: boolean;
}

export async function getTransaction(trx?: Transaction<Database>): Promise<TransactionContext> {
  if (trx) {
    return { transaction: trx, owned: false };
  }

  const db = getKysely();
  const transaction = await db.startTransaction().execute();
  return { transaction, owned: true };
}

export async function finalizeTransaction(ctx: TransactionContext, success: boolean) {
  if (!ctx.owned) {
    return;
  }

  // When owned=true, the transaction was created by startTransaction().execute(),
  // which returns a type that includes commit/rollback beyond the base
  // Transaction<Database> query interface.
  const controlled = ctx.transaction as Transaction<Database> & {
    commit(): Command<void>;
    rollback(): Command<void>;
  };

  if (success) {
    return await controlled.commit().execute();
  }

  return await controlled.rollback().execute();
}

export function validateGetById<T>(dbResult: T[]): T {
  if (dbResult.length > 1) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      'Found multiple entities with given ID. Refusing to process.',
    );
  }

  const result = dbResult[0];

  if (result === undefined) {
    throw new ApiError(HttpStatus.NOT_FOUND, 'Not found', 'Requested entry could not be found');
  }

  return result;
}

// Validates that number of rows that were updated is exactly as given in parameter.
export function validateRowsUpdatedExact(updateResult: UpdateResult, expectedChangedRows: number) {
  if (updateResult.numUpdatedRows === null) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to change ${expectedChangedRows} rows, but operation returned null instead.`,
    );
  }

  if (updateResult.numUpdatedRows !== BigInt(expectedChangedRows)) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to change ${expectedChangedRows} rows, but operation changed ${Number(updateResult.numUpdatedRows)} rows instead.`,
    );
  }

  return;
}

// Validates that number of rows that were updated is at most as given in parameter. Updates updating less than max number of rows are also accepted.
export function validateRowsUpdatedMax(updateResult: UpdateResult, expectedMaxChangedRows: number) {
  if (updateResult.numUpdatedRows === null) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to change ${expectedMaxChangedRows} rows at maximum, but operation returned null instead.`,
    );
  }

  if (updateResult.numUpdatedRows > BigInt(expectedMaxChangedRows)) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to change ${expectedMaxChangedRows} rows at maximum, but operation changed ${Number(updateResult.numUpdatedRows)} rows instead.`,
    );
  }

  return;
}

export function validateRowsDeleted(deleteResult: DeleteResult, expectedDeletedRows: number) {
  if (deleteResult.numDeletedRows === null) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to delete ${expectedDeletedRows} rows, but operation returned null instead.`,
    );
  }

  if (deleteResult.numDeletedRows !== BigInt(expectedDeletedRows)) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to delete ${expectedDeletedRows} rows, but operation deleted ${Number(deleteResult.numDeletedRows)} rows instead.`,
    );
  }

  return;
}

export function validateRowsInserted(insertResult: InsertResult, expectedInsertedRows: number) {
  if (insertResult.numInsertedOrUpdatedRows === null) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to insert ${expectedInsertedRows} rows, but operation returned null instead.`,
    );
  }

  if (insertResult.numInsertedOrUpdatedRows !== BigInt(expectedInsertedRows)) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Expected operation to insert ${expectedInsertedRows} rows, but operation inserted ${Number(insertResult.numInsertedOrUpdatedRows)} rows instead.`,
    );
  }

  return;
}

export function getCurrentTime() {
  return DateTime.utc().toJSDate();
}

export function removeUndefinedProperties<T>(entity: Partial<T>) {
  if (typeof entity !== 'object' || entity === null) {
    throw new Error('Given entry is not supported for removeUndefinedAttributes: verify parameter is an object');
  }

  const result: Partial<T> = {};

  Object.keys(entity).forEach((key) => {
    const value = entity[key as keyof T];
    if (value !== undefined) {
      // @ts-expect-error dynamically extended type
      result[key] = value;
    }
    return;
  });

  return result;
}

export function preprocessSearchText(searchText: string): string {
  // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/replace#specifying_a_string_as_the_replacement
  return searchText
    .replace(/[\\%_]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function constructTextLikeSearch<DB, TB extends keyof DB>(
  eb: ExpressionBuilder<DB, TB>,
  attributeList: string[],
  preprocessedSearchText: string,
) {
  // @ts-expect-error dynamically constructed conditions
  const conditions = attributeList.map((attr) => eb(eb.fn('lower', attr), 'like', preprocessedSearchText));
  return eb.or(conditions);
}

export function constructJsonContainsSearch<DB, TB extends keyof DB>(
  eb: ExpressionBuilder<DB, TB>,
  attribute: ReferenceExpression<DB, TB>,
  preprocessedSearchText: string,
) {
  return eb(eb.fn('lower', [eb.fn('json_extract', [attribute, sql.lit('$')])]), 'like', preprocessedSearchText);
}
