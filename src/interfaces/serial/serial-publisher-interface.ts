import type { Transaction } from 'kysely';

import HttpStatus from 'http-status';

import { ApiError } from '../../utils/api-error.ts';
import {
  finalizeTransaction,
  getCurrentTime,
  getTransaction,
  preprocessSearchText,
  removeUndefinedProperties,
  validateGetById,
  validateRowsDeleted,
  validateRowsInserted,
  validateRowsUpdatedExact,
} from '../shared-interface-utils.ts';
import {
  getSerialPublisherMessageCount,
  getSerialPublisherPublicationCount,
  getSerialPublisherPublicationRequestCount,
} from './serial-publisher-interface-utils.ts';

import { getKysely } from '../../db/database.ts';
import {
  asSerialPublisherAdminRead,
  asSerialPublisherAutocompleteRead,
} from '../../dtl/serial/serial-publisher-dtl.ts';

import type { Database } from '../../db/types.ts';
import type {
  SerialPublisherInsert,
  SerialPublisherSelect,
  SerialPublisherUpdate,
} from '../../db/types/serial/types-serial-publisher.ts';
import type { RequestUser } from '../../generic-types.ts';
import type {
  CreateSerialPublisherHttp,
  SearchSerialPublisherHttp,
  UpdateSerialPublisherHttp,
} from '../../validations/serial/serial-publisher-validation.ts';

export async function createSerialPublisher(
  serialPublisherCreateDoc: CreateSerialPublisherHttp,
  user: RequestUser,
  trx?: Transaction<Database>,
) {
  const ctx = await getTransaction(trx);

  try {
    // Block creating publisher with duplicate official name
    // TODO: boolean-based control for forms
    const normalizedName = serialPublisherCreateDoc.official_name.toLowerCase().trim();
    const { num_matching } = await ctx.transaction
      .selectFrom('serial_publisher')
      .select(ctx.transaction.fn.countAll<number>().as('num_matching'))
      .where((eb) => eb(eb.fn('lower', ['official_name']), '=', normalizedName))
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (num_matching > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `Serial publisher with name "${serialPublisherCreateDoc.official_name}" already exists.`,
      );
    }

    const { official_name, contact_persons, lang_code, email_common, phone, address, zip, city, additional_info } =
      serialPublisherCreateDoc;

    const currentTime = getCurrentTime();

    const dbEntry: SerialPublisherInsert = {
      official_name,
      contact_persons: JSON.stringify(contact_persons),
      lang_code,
      email_common,
      phone,
      address,
      zip,
      city,
      additional_info,
      created: currentTime,
      created_by: user.id,
      modified: currentTime,
      modified_by: user.id,
    };

    const insertResult = await ctx.transaction.insertInto('serial_publisher').values(dbEntry).executeTakeFirstOrThrow();
    validateRowsInserted(insertResult, 1);

    const result = { id: Number(insertResult.insertId) };

    await finalizeTransaction(ctx, true);

    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function readSerialPublisher(id: number, trx?: Transaction<Database>): Promise<SerialPublisherSelect> {
  const ctx = await getTransaction(trx);

  try {
    const dbResult = await ctx.transaction.selectFrom('serial_publisher').selectAll().where('id', '=', id).execute();
    const serialPublisherResult = validateGetById(dbResult);

    const result = asSerialPublisherAdminRead(serialPublisherResult);

    await finalizeTransaction(ctx, true);
    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function deleteSerialPublisher(id: number): Promise<void> {
  const ctx = await getTransaction();

  try {
    await readSerialPublisher(id, ctx.transaction);

    // constraints
    const numAssociatedRequests = await getSerialPublisherPublicationRequestCount(id, ctx.transaction);
    if (numAssociatedRequests > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `Cannot remove serial publisher id ${id} because it is associated with ${numAssociatedRequests} serial publication requests.`,
      );
    }

    const numAssociatedMessages = await getSerialPublisherMessageCount(id, ctx.transaction);
    if (numAssociatedMessages > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `Cannot remove serial publisher id ${id} because it is associated with ${numAssociatedMessages} messages.`,
      );
    }

    const numAssociatedPublications = await getSerialPublisherPublicationCount(id, ctx.transaction);
    if (numAssociatedPublications > 0) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        `Cannot remove serial publisher id ${id} because it is associated with ${numAssociatedPublications} serial publications.`,
      );
    }

    const deleteResult = await ctx.transaction
      .deleteFrom('serial_publisher')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsDeleted(deleteResult, 1);

    await finalizeTransaction(ctx, true);
    return;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function updateSerialPublisher(
  id: number,
  serialPublisherUpdateDoc: UpdateSerialPublisherHttp,
  user: RequestUser,
): Promise<SerialPublisherSelect> {
  await readSerialPublisher(id);

  const db = getKysely();
  const { official_name, contact_persons, email_common, phone, address, zip, city, lang_code, additional_info } =
    serialPublisherUpdateDoc;

  const serialPublisherUpdateValues = {
    official_name,
    contact_persons: contact_persons ? JSON.stringify(contact_persons) : undefined,
    email_common,
    phone,
    address,
    zip,
    city,
    lang_code,
    additional_info,
    modified: getCurrentTime(),
    modified_by: user.id,
  };

  const dbUpdateValues = removeUndefinedProperties<SerialPublisherUpdate>(serialPublisherUpdateValues);

  // Update within transaction to guarantee change of one row only
  await db.transaction().execute(async (trx) => {
    const updateResult = await trx
      .updateTable('serial_publisher')
      .set(dbUpdateValues)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(updateResult, 1);
  });

  // Use consistent return value between processing
  return readSerialPublisher(id);
}

export async function searchSerialPublisher(searchParameters: SearchSerialPublisherHttp) {
  const { search_text, limit, offset } = searchParameters;

  const db = getKysely();
  let query = db.selectFrom('serial_publisher');

  if (search_text) {
    const normalizedSearch = `%${preprocessSearchText(search_text)}%`.toLowerCase();

    query = query.where((eb) =>
      eb.or([
        eb(eb.fn('lower', ['official_name']), 'like', normalizedSearch),
        eb(eb.fn('lower', ['additional_info']), 'like', normalizedSearch),
      ]),
    );
  }

  const countQuery = query.clearSelect().select((eb) => eb.fn.countAll<number>().as('total_doc'));
  const { total_doc } = await countQuery.executeTakeFirstOrThrow();

  query = query.selectAll('serial_publisher').orderBy('id', 'desc').limit(limit).offset(offset);

  // @ts-expect-error query builder does not understand typing here
  const result: SerialPublisherSelect[] = await query.execute();

  return {
    total_doc,
    results: await Promise.all(result.map((p) => asSerialPublisherAdminRead(p))),
  };
}

export async function serialPublisherAutocomplete(search_text: string) {
  const normalizedSearch = `%${preprocessSearchText(search_text)}%`.toLowerCase();

  const db = getKysely();
  const result = await db
    .selectFrom('serial_publisher')
    .selectAll()
    .where((eb) => eb(eb.fn('lower', ['official_name']), 'like', normalizedSearch))
    .orderBy('official_name', 'asc')
    .limit(10)
    .offset(0)
    .execute();

  return result.map(asSerialPublisherAutocompleteRead);
}
