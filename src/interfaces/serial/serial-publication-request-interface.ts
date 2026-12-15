import type { Transaction } from 'kysely';

import HttpStatus from 'http-status';

import { SERIAL_PUBLICATION_REQUEST_STATUS, SERIAL_PUBLICATION_STATUS } from '../../constants.ts';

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
import { getNewSerialPublicationArchiveEntryDbEntry } from './serial-publication-interface-utils.ts';
import {
  getNewSerialPublicationRequestArchiveDbEntry,
  getDbSerialPublicationRequestEntries,
  getSerialRequestPublications,
  getSerialPublicationRequestArchiveEntry,
  getSerialPublicationRequestMessages,
  changeSerialPublicationRequestPublisher,
  changeSerialPublicationRequestStatus,
  getSerialPublicationRequestStats,
} from './serial-publication-request-interface-utils.ts';

import { getKysely } from '../../db/database.ts';
import {
  asSerialPublicationRequestAdminRead,
  asSerialPublicationRequestAdminReadLite,
  asSerialPublicationRequestSearchResult,
  type SerialPublicationRequestAdminRead,
} from '../../dtl/serial/serial-publication-request-dtl.ts';
import {
  assignSerialPublicationIssnIdentifier,
  createSerialPublication,
  deleteSerialPublication,
  readSerialPublication,
} from './serial-publication-interface.ts';
import { createSerialPublisher } from './serial-publisher-interface.ts';

import type { Database } from '../../db/types.ts';
import type {
  SerialPublicationRequestSelect,
  SerialPublicationRequestUpdate,
} from '../../db/types/serial/types-serial-publication-request.ts';
import type { SerialPublicationInsert } from '../../db/types/serial/types-serial-publication.ts';
import type { SerialPublicationAdminRead } from '../../dtl/serial/serial-publication-dtl.ts';
import type { RequestUser } from '../../generic-types.ts';
import type {
  CreateSerialPublicationRequestHttp,
  SearchSerialPublicationRequestHttp,
  UpdateSerialPublicationRequestHttp,
} from '../../validations/serial/serial-publication-request-validation.ts';
import type { CreateSerialPublicationHttp } from '../../validations/serial/serial-publication-validation.ts';
import type { CreateSerialPublisherHttp } from '../../validations/serial/serial-publisher-validation.ts';

export async function createSerialPublicationRequest(
  serialPublicationRequestCreateDoc: CreateSerialPublicationRequestHttp,
  user: RequestUser,
) {
  const { request, publications } = getDbSerialPublicationRequestEntries(serialPublicationRequestCreateDoc, user);

  const db = getKysely();

  const resultId = await db.transaction().execute(async (trx) => {
    // 1. Create request
    const requestResult = await trx.insertInto('serial_publication_request').values(request).executeTakeFirstOrThrow();
    validateRowsInserted(requestResult, 1);

    const requestId = Number(requestResult.insertId);

    // 2. Create request archive entry
    const requestArchiveEntry = getNewSerialPublicationRequestArchiveDbEntry(request, requestId);
    const requestArchiveResult = await trx
      .insertInto('serial_publication_request_archive')
      .values(requestArchiveEntry)
      .executeTakeFirstOrThrow();
    validateRowsInserted(requestArchiveResult, 1);

    // 3. For each publication create publication entry and publication archive entry
    for (const p of publications) {
      const publicationInsertInfo: SerialPublicationInsert = {
        serial_publication_request_id: requestId,
        ...p,
      };
      const publicationResult = await trx
        .insertInto('serial_publication')
        .values(publicationInsertInfo)
        .executeTakeFirstOrThrow();

      validateRowsInserted(publicationResult, 1);

      const publicationResultId = Number(publicationResult.insertId);

      // 4. Create publication archive entry
      const publicationArchiveEntry = getNewSerialPublicationArchiveEntryDbEntry(
        publicationInsertInfo,
        publicationResultId,
      );

      const publicationArchiveResult = await trx
        .insertInto('serial_publication_archive')
        .values(publicationArchiveEntry)
        .executeTakeFirstOrThrow();
      validateRowsInserted(publicationArchiveResult, 1);
    }

    return requestId;
  });

  return { id: resultId };
}

/**
 * Return value is based on lite-parameter. If used, returns entry without publication and archive entry associations.
 */
export async function readSerialPublicationRequest(
  id: number,
  lite = false,
  trx?: Transaction<Database>,
): Promise<SerialPublicationRequestSelect | SerialPublicationRequestAdminRead> {
  const ctx = await getTransaction(trx);

  try {
    const dbResult = await ctx.transaction
      .selectFrom('serial_publication_request')
      .leftJoin('serial_publisher', 'serial_publisher.id', 'serial_publication_request.serial_publisher_id')
      .selectAll('serial_publication_request')
      .select(['serial_publisher.official_name as serial_publisher_name'])
      .where('serial_publication_request.id', '=', id)
      .execute();

    const serialPublicationRequestResult = validateGetById(dbResult);

    // For cases where associations are not required
    if (lite) {
      const result = asSerialPublicationRequestAdminReadLite(serialPublicationRequestResult);
      await finalizeTransaction(ctx, true);
      return result;
    }

    const publications = await getSerialRequestPublications(id, trx);
    const archiveEntry = await getSerialPublicationRequestArchiveEntry(id, trx);

    const result = asSerialPublicationRequestAdminRead(serialPublicationRequestResult, archiveEntry, publications);
    await finalizeTransaction(ctx, true);

    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

/**
 * Note: if serial_publisher_id or status is updated, no other other attributes may be updated at the same time.
 */
export async function updateSerialPublicationRequest(
  id: number,
  serialPublicationRequestUpdateDoc: UpdateSerialPublicationRequestHttp,
  user: RequestUser,
) {
  // @ts-expect-error enforcing return value from union based on second parameter to read
  const request: SerialPublicationRequestAdminRead = await readSerialPublicationRequest(id);

  const db = getKysely();
  const { publisher_name, contact_person, email, phone, address, zip, city, lang_code, serial_publisher_id, status } =
    serialPublicationRequestUpdateDoc;

  // Disallow changing publisher and making other adjustments at same time
  if (Object.keys(serialPublicationRequestUpdateDoc).length > 1 && serial_publisher_id !== undefined) {
    throw new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Unprocessable entity',
      'Serial publication request publisher may only be changed independently from other attributes.',
    );
  }

  if (serial_publisher_id !== undefined) {
    return await changeSerialPublicationRequestPublisher(request, serial_publisher_id, user);
  }

  // Disallow changing status and making other adjustments at same time
  if (Object.keys(serialPublicationRequestUpdateDoc).length > 1 && status) {
    throw new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Unprocessable entity',
      'Serial publication request status may only be changed independently from other attributes.',
    );
  }

  if (status) {
    return await changeSerialPublicationRequestStatus(request, status, user);
  }

  // Note: old system had restriction regarding changing status manually, but it has been since lifted to satisfy needs for administrators
  const updateValues: SerialPublicationRequestUpdate = {
    publisher_name,
    contact_person,
    email,
    phone,
    address,
    zip,
    city,
    lang_code,
    modified: getCurrentTime(),
    modified_by: user.id,
  };

  const dbUpdateValues = removeUndefinedProperties<SerialPublicationRequestUpdate>(updateValues);

  // Update within transaction to guarantee change of one row only
  await db.transaction().execute(async (trx) => {
    const updateResult = await trx
      .updateTable('serial_publication_request')
      .set(dbUpdateValues)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(updateResult, 1);
  });

  return readSerialPublicationRequest(id, true);
}

/**
 * Entry may be deleted only if no associated publication has ISSN and no messages has been sent
 */
export async function deleteSerialPublicationRequest(id: number) {
  // @ts-expect-error return type validation done later
  const request: SerialPublicationRequestAdminRead = await readSerialPublicationRequest(id);

  // if no request.publications are available, there is a problem in read functionality
  if (!request.publications) {
    throw new ApiError(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Internal server error',
      `Serial publication request id ${id} publication associations could not be read.`,
    );
  }

  const db = getKysely();
  const publicationIdsWithIdentifier = request.publications
    .filter((p) => Boolean(p.issn_identifier))
    .map(({ id }) => id);

  if (publicationIdsWithIdentifier.length > 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Serial publication request id ${id} is associated with publication ids ${publicationIdsWithIdentifier.join(', ')} that have ISSN identifier assigned.`,
    );
  }

  const associatedMessages = await getSerialPublicationRequestMessages(id);
  if (associatedMessages.length > 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Serial publication request id ${id} is associated with ${associatedMessages.length} messages and thus cannot be removed.`,
    );
  }

  // Deletion will delete all associated publications and archive entries
  await db.transaction().execute(async (trx) => {
    // 1. Delete publications and their archive entries using serial publication interface
    await Promise.all(
      request.publications.map(async ({ id: publicationId }) => {
        await deleteSerialPublication(publicationId, trx);
      }),
    );

    // 2. Delete request archive entry if there is one
    if (request.archive_entry) {
      const publicationRequestArchiveDeleteResult = await trx
        .deleteFrom('serial_publication_request_archive')
        .where('id', '=', request.archive_entry.id)
        .executeTakeFirstOrThrow();

      validateRowsDeleted(publicationRequestArchiveDeleteResult, 1);
    }

    // 3. Delete request
    const publicationRequestDeleteResult = await trx
      .deleteFrom('serial_publication_request')
      .where('id', '=', request.id)
      .executeTakeFirstOrThrow();

    validateRowsDeleted(publicationRequestDeleteResult, 1);
  });

  return;
}

export async function searchSerialPublicationRequest(searchParameters: SearchSerialPublicationRequestHttp) {
  const { search_text, status, serial_publisher_id, limit, offset } = searchParameters;

  const db = getKysely();
  let query = db.selectFrom('serial_publication_request');

  if (search_text) {
    const normalizedSearch = `%${preprocessSearchText(search_text)}%`.toLowerCase();

    query = query.where((eb) =>
      eb.or([
        eb(eb.fn('lower', ['publisher_name']), 'like', normalizedSearch),
        eb(eb.fn('lower', ['email']), 'like', normalizedSearch),
      ]),
    );
  }

  if (status) {
    query = query.where('status', '=', status);
  }

  if (serial_publisher_id) {
    query = query.where('serial_publisher_id', '=', serial_publisher_id);
  }

  const countQuery = query.clearSelect().select((eb) => eb.fn.countAll().as('total_doc'));
  const { total_doc } = await countQuery.executeTakeFirstOrThrow();

  query = query.selectAll('serial_publication_request').orderBy('id', 'desc').limit(limit).offset(offset);

  // @ts-expect-error query builder does not understand typing here
  const requestSearchResult: SerialPublisherSelect[] = await query.execute();

  // Avoid n+1
  const requestIds = requestSearchResult.map(({ id }) => id);
  const requestStats = await getSerialPublicationRequestStats(requestIds);

  return {
    total_doc,
    results: requestSearchResult.map((request) => {
      const publicationInfo = requestStats.get(request.id) ?? { total: 0, with_issn: 0 };
      return asSerialPublicationRequestSearchResult(request, publicationInfo.total, publicationInfo.with_issn);
    }),
  };
}

export async function addSerialPublication(
  requestId: number,
  publicationInformation: CreateSerialPublicationHttp,
  user: RequestUser,
): Promise<SerialPublicationAdminRead> {
  const request = await readSerialPublicationRequest(requestId, true);

  if (request.status === SERIAL_PUBLICATION_REQUEST_STATUS.COMPLETED) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Serial publication request id ${requestId} has already been completed. New publications cannot be added.`,
    );
  }

  if (request.status === SERIAL_PUBLICATION_REQUEST_STATUS.REJECTED) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Serial publication request id ${requestId} has already been rejected. New publications cannot be added.`,
    );
  }

  const db = getKysely();

  // Create publication, its archive entry and update request status (if need be) within a transaction
  const publicationId = await db.transaction().execute(async (trx) => {
    const publicationId = await createSerialPublication(
      publicationInformation,
      requestId,
      request.serial_publisher_id,
      user,
      trx,
    );

    // Update status for request, if it was "NOT_NOTIFIED"
    if (request.status === SERIAL_PUBLICATION_REQUEST_STATUS.NOT_NOTIFIED) {
      const requestDbUpdate = {
        status: SERIAL_PUBLICATION_REQUEST_STATUS.NOT_HANDLED,
        modified: getCurrentTime(),
        modified_by: user.id,
      };

      const requestUpdateResult = await trx
        .updateTable('serial_publication_request')
        .set(requestDbUpdate)
        .where('id', '=', requestId)
        .executeTakeFirstOrThrow();

      validateRowsUpdatedExact(requestUpdateResult, 1);
    }

    return publicationId;
  });

  return await readSerialPublication(publicationId);
}

export async function approveSerialPublicationRequest(id: number, user: RequestUser) {
  // @ts-expect-error TS does not understand dynamic return type
  const request: SerialPublicationRequestAdminRead = await readSerialPublicationRequest(id, false);

  // Allow only not handled entries to be approved
  if (request.status !== SERIAL_PUBLICATION_REQUEST_STATUS.NOT_HANDLED) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Only requests with status NOT_HANDLED can be approved. Serial publication request id ${id} has status of ${request.status}.`,
    );
  }

  // Require publisher to be defined
  if (!request.serial_publisher_id) {
    throw new ApiError(HttpStatus.CONFLICT, 'Conflict', 'Only requests with serial publisher defined can be approved.');
  }

  const db = getKysely();

  await db.transaction().execute(async (trx) => {
    const publicationsWithoutIssn = request.publications.filter((p) => !p.issn_identifier);

    // Do NOT replace this loop with Promise.all(). Parallel execution
    // may result in allocation conflicts and race conditions. Sequential processing is key to avoiding this.
    for (const publication of publicationsWithoutIssn) {
      await assignSerialPublicationIssnIdentifier(publication.id, user, trx);
    }

    const requestDbUpdate: SerialPublicationRequestUpdate = {
      status: SERIAL_PUBLICATION_REQUEST_STATUS.NOT_NOTIFIED,
      modified: getCurrentTime(),
      modified_by: user.id,
    };

    const requestUpdateResult = await trx
      .updateTable('serial_publication_request')
      .set(requestDbUpdate)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(requestUpdateResult, 1);
  });

  return readSerialPublicationRequest(id);
}

export async function rejectSerialPublicationRequest(id: number, user: RequestUser) {
  // @ts-expect-error TS does not understand dynamic return type
  const request: SerialPublicationRequestAdminRead = await readSerialPublicationRequest(id, false);

  if (request.status !== SERIAL_PUBLICATION_REQUEST_STATUS.NOT_HANDLED) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Only requests with status NOT_HANDLED can be rejected. Serial publication request id ${id} has status of ${request.status}.`,
    );
  }

  // Validate all publications do not have ISSN and have proper state
  const invalidPublicationIds = request.publications
    .filter((p) => p.issn_identifier || p.status !== SERIAL_PUBLICATION_STATUS.NO_ISSN_GRANTED)
    .map(({ id }) => id);

  if (invalidPublicationIds.length > 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Request contained publications with either ISSN identifier or incompatible status (ids ${invalidPublicationIds.join(', ')}) and cannot be rejected.`,
    );
  }

  const db = getKysely();
  await db.transaction().execute(async (trx) => {
    const requestDbUpdate: SerialPublicationRequestUpdate = {
      status: SERIAL_PUBLICATION_REQUEST_STATUS.REJECTED,
      modified: getCurrentTime(),
      modified_by: user.id,
    };

    const requestUpdateResult = await trx
      .updateTable('serial_publication_request')
      .set(requestDbUpdate)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(requestUpdateResult, 1);
  });

  return readSerialPublicationRequest(id);
}

// TODO: tests
export async function createSerialPublisherFromRequest(serialPublicationRequestId: number, user: RequestUser) {
  // @ts-expect-error TS does not understand dynamic return type
  const serialPublicationRequest: SerialPublicationRequestAdminRead = await readSerialPublicationRequest(
    serialPublicationRequestId,
    false,
  );

  // Block creation if:
  //   - TODO: has already been created from the form
  //   - publication request has publisher defined
  if (serialPublicationRequest.serial_publisher_id !== null) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Serial publication request id ${serialPublicationRequestId} already has publisher defined - cannot create new.`,
    );
  }

  const publisherInformation: CreateSerialPublisherHttp = {
    official_name: serialPublicationRequest.publisher_name,
    contact_persons: serialPublicationRequest.contact_person
      ? [{ name: serialPublicationRequest.contact_person, email: serialPublicationRequest.email }]
      : [],
    email_common: serialPublicationRequest.email,
    phone: serialPublicationRequest.phone,
    address: serialPublicationRequest.address,
    zip: serialPublicationRequest.zip,
    city: serialPublicationRequest.city,
    lang_code: serialPublicationRequest.lang_code,
  };

  const db = getKysely();
  const result = await db.transaction().execute(async (trx) => {
    // Create publisher
    const publisherCreateResult = await createSerialPublisher(publisherInformation, user, trx);

    // TODO: statistics entry?
    // TODO: change serial publication request information for avoiding creating duplicates
    // Change request and associated publication publisher
    const requestDbUpdate: SerialPublicationRequestUpdate = {
      serial_publisher_id: publisherCreateResult.id,
      modified: getCurrentTime(),
      modified_by: user.id,
    };

    const requestUpdateResult = await trx
      .updateTable('serial_publication_request')
      .set(requestDbUpdate)
      .where('id', '=', serialPublicationRequestId)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(requestUpdateResult, 1);

    // Update associated publications
    const publicationUpdateResult = await trx
      .updateTable('serial_publication')
      .set({ serial_publisher_id: publisherCreateResult.id, modified: getCurrentTime(), modified_by: user.id })
      .where('serial_publication_request_id', '=', serialPublicationRequestId)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(publicationUpdateResult, serialPublicationRequest.publications.length);

    return publisherCreateResult;
  });

  return result;
}
