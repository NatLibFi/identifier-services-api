import type { Transaction } from 'kysely';

import { finalizeTransaction, getTransaction } from '../shared-interface-utils.ts';

import type { Database } from '../../db/types.ts';

export async function getSerialPublisherMessageCount(
  serialPublisherId: number,
  trx?: Transaction<Database>,
): Promise<number> {
  const ctx = await getTransaction(trx);

  try {
    const { message_count } = await ctx.transaction
      .selectFrom('serial_message')
      .select(ctx.transaction.fn.countAll<number>().as('message_count'))
      .where('serial_publisher_id', '=', serialPublisherId)
      .executeTakeFirstOrThrow();

    await finalizeTransaction(ctx, true);
    return message_count;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function getSerialPublisherPublicationCount(
  serialPublisherId: number,
  trx?: Transaction<Database>,
): Promise<number> {
  const ctx = await getTransaction(trx);

  try {
    const { publication_count } = await ctx.transaction
      .selectFrom('serial_publication')
      .select(ctx.transaction.fn.countAll<number>().as('publication_count'))
      .where('serial_publisher_id', '=', serialPublisherId)
      .executeTakeFirstOrThrow();

    await finalizeTransaction(ctx, true);
    return publication_count;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function getSerialPublisherPublicationRequestCount(
  serialPublisherId: number,
  trx?: Transaction<Database>,
): Promise<number> {
  const ctx = await getTransaction(trx);

  try {
    const { publication_request_count } = await ctx.transaction
      .selectFrom('serial_publication_request')
      .select(ctx.transaction.fn.countAll<number>().as('publication_request_count'))
      .where('serial_publisher_id', '=', serialPublisherId)
      .executeTakeFirstOrThrow();

    await finalizeTransaction(ctx, true);
    return publication_request_count;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}
