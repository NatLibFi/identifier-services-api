import HttpStatus from 'http-status';
import { sql } from 'kysely';

import {
  ISBN_PUBLISHER_IDENTIFIER_CATEGORY_TO_LENGTH,
  ISMN_PUBLISHER_IDENTIFIER_CATEGORY_TO_LENGTH,
  MONOGRAPH_IDENTIFIERS,
} from '../../constants.ts';

import { ApiError } from '../../utils/api-error.ts';
import { isAdmin } from '../../utils/permission-utils.ts';
import {
  constructJsonContainsSearch,
  getCurrentTime,
  preprocessSearchText,
  removeUndefinedProperties,
  validateGetById,
  validateRowsDeleted,
  validateRowsUpdatedExact,
  validateRowsUpdatedMax,
} from '../shared-interface-utils.ts';
import {
  getMonographPublisherIsbnRanges,
  getMonographPublisherIsbnRangesLite,
  getMonographPublisherIsmnRanges,
  getMonographPublisherIsmnRangesLite,
  getMonographPublisherMessages,
  getMonographPublisherPublicationRequests,
  getMonographPublisherPublications,
  getJoinMsgSent,
  searchMonographPublisherWithRange,
  useIsbnPublisherIdentifierSearch,
  useIsmnPublisherIdentifierSearch,
} from './monograph-publisher-interface-utils.ts';

import { getKysely } from '../../db/database.ts';
import {
  asMonographPublisherAdminRead,
  asMonographPublisherAdminReadSearch,
  asMonographPublisherArchiveEntry,
  asMonographPublisherAutocompleteRead,
  asMonographPublisherGuestRead,
} from '../../dtl/monograph/monograph-publisher-dtl.ts';

import type { MonographPublisherRequestArchiveSelect } from '../../db/types/monograph/types-monograph-publisher-request-archive.ts';
import type { MonographPublisherRequestInsert } from '../../db/types/monograph/types-monograph-publisher-request.ts';
import type {
  MonographPublisherAdminRead,
  MonographPublisherSelect,
  MonographPublisherUpdate,
} from '../../db/types/monograph/types-monograph-publisher.ts';
import type { RequestUser } from '../../generic-types.ts';
import type {
  SearchMonographPublisherHttp,
  UpdateMonographPublisherHttp,
} from '../../validations/monograph/monograph-publisher-validation.ts';

// useAdminLite -> reserved for searching using publisher identifier as this relies on using read for found entries
// Utility of not having dynamic attributes associated with DB schema models (e.g., publisher identifier and total/free/used)
// has cost of requiring these type complex optimizations within some functionalities
export async function readMonographPublisher(id: number, user?: RequestUser, useDtl = true, useAdminLite = false) {
  const db = getKysely();
  const dbResult = await db.selectFrom('monograph_publisher').selectAll().where('id', '=', id).execute();
  const monographPublisherResult = validateGetById<MonographPublisherSelect>(dbResult);

  // Manage guest users and cases where user information is not defined
  if (!user || !isAdmin(user)) {
    const isbnPublisherRanges = await getMonographPublisherIsbnRangesLite(id);
    const ismnPublisherRanges = await getMonographPublisherIsmnRangesLite(id);

    return asMonographPublisherGuestRead(monographPublisherResult, isbnPublisherRanges, ismnPublisherRanges);
  }

  // Disallow skipping DTL for other than admin users
  if (isAdmin(user) && !useDtl) {
    return monographPublisherResult;
  }

  if (isAdmin(user) && useAdminLite) {
    const isbnPublisherRanges = await getMonographPublisherIsbnRangesLite(id);
    const ismnPublisherRanges = await getMonographPublisherIsmnRangesLite(id);

    return asMonographPublisherAdminReadSearch(monographPublisherResult, isbnPublisherRanges, ismnPublisherRanges);
  } else if (isAdmin(user)) {
    const isbnPublisherRanges = await getMonographPublisherIsbnRanges(id);
    const ismnPublisherRanges = await getMonographPublisherIsmnRanges(id);
    const joinMsgSent = await getJoinMsgSent(id);

    return asMonographPublisherAdminRead(
      monographPublisherResult,
      isbnPublisherRanges,
      ismnPublisherRanges,
      joinMsgSent,
    );
  }

  throw new ApiError(
    HttpStatus.INTERNAL_SERVER_ERROR,
    'Internal server error',
    'This code should not have been reached and is there only for sanity check.',
  );
}

export async function deleteMonographPublisher(monographPublisherId: number) {
  const db = getKysely();

  // Note: throws ApiError if necessary
  await canDeleteMonographPublisher(monographPublisherId);

  // Delete within transaction to simulatenously remove archive entry
  await db.transaction().execute(async (trx) => {
    // 1. Remove archive entry
    const archiveEntryDelete = await trx
      .deleteFrom('monograph_publisher_request_archive')
      .where('monograph_publisher_id', '=', monographPublisherId)
      .where('monograph_publisher_request_id', 'is', null)
      .executeTakeFirstOrThrow();

    validateRowsDeleted(archiveEntryDelete, 1);

    // 2. Remove entry from monograph publisher table
    const publisherDelete = await trx
      .deleteFrom('monograph_publisher')
      .where('id', '=', monographPublisherId)
      .executeTakeFirstOrThrow();

    validateRowsDeleted(publisherDelete, 1);

    return;
  });

  return;
}

export async function updateMonographPublisher(
  id: number,
  monographPublisherUpdateDoc: UpdateMonographPublisherHttp,
  user: RequestUser,
) {
  const db = getKysely();

  // Read to confirm monograph publisher exists - this will also take care of returning 404
  await readMonographPublisher(id, user, false);

  // Update
  const {
    official_name,
    other_names,
    previous_names,
    address,
    zip,
    city,
    phone,
    email,
    www,
    lang_code,
    contact_persons,
    additional_info,
    year_quitted,
    has_quitted,
    frequency_current,
    frequency_next,
    affiliate_of,
    affiliates,
    distributor_of,
    distributors,
    classifications,
    classification_other,
    promote_sorting,
  } = monographPublisherUpdateDoc;

  const monographPublisherUpdateValues = {
    official_name,
    other_names: other_names ? JSON.stringify(other_names) : undefined,
    previous_names: previous_names ? JSON.stringify(previous_names) : undefined,
    address,
    zip,
    city,
    phone,
    email,
    www,
    lang_code,
    contact_persons: contact_persons ? JSON.stringify(contact_persons) : undefined,
    additional_info,
    year_quitted,
    has_quitted,
    frequency_current,
    frequency_next,
    affiliate_of,
    affiliates,
    distributor_of,
    distributors,
    classifications: classifications ? JSON.stringify(classifications) : undefined,
    classification_other,
    promote_sorting,
    modified: getCurrentTime(),
    modified_by: user.id,
  };

  const dbUpdateValues = removeUndefinedProperties<MonographPublisherUpdate>(monographPublisherUpdateValues);

  // Update within transaction to guarantee change of one row only
  await db.transaction().execute(async (trx) => {
    const updateResult = await trx
      .updateTable('monograph_publisher')
      .set(dbUpdateValues)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(updateResult, 1);
  });

  // Use consistent return value between processing. This will be one additional read as overhead, but currently it's acceptable.
  return readMonographPublisher(id, user);
}

export async function searchMonographPublisher(searchParameters: SearchMonographPublisherHttp, user: RequestUser) {
  const { search_text, has_quitted, identifier_type, category, limit, offset } = searchParameters;

  const publisherIdentifierLength =
    identifier_type === MONOGRAPH_IDENTIFIERS.ISBN
      ? ISBN_PUBLISHER_IDENTIFIER_CATEGORY_TO_LENGTH[`${category}`]
      : ISMN_PUBLISHER_IDENTIFIER_CATEGORY_TO_LENGTH[`${category}`];

  // As of now certain filters are available only for administrator users
  if (!isAdmin(user) && (identifier_type || category)) {
    throw new ApiError(
      HttpStatus.FORBIDDEN,
      'Forbidden',
      'Identifier type and category filtering is only available for administrator users.',
    );
  }

  const db = getKysely();

  let query = db.selectFrom('monograph_publisher');

  const onlyIsbn = identifier_type && identifier_type === MONOGRAPH_IDENTIFIERS.ISBN;
  const onlyIsmn = identifier_type && identifier_type === MONOGRAPH_IDENTIFIERS.ISMN;
  const trimmedSearchText = search_text?.trim();

  // Process search that targets ISBN publisher identifier as separate block
  if (trimmedSearchText && useIsbnPublisherIdentifierSearch(trimmedSearchText) && !onlyIsmn) {
    const result = await searchMonographPublisherWithRange(
      preprocessSearchText(trimmedSearchText),
      limit,
      offset,
      user,
    );
    return result;
  }

  // Process search that targets ISMN publisher identifier as separate block
  if (trimmedSearchText && useIsmnPublisherIdentifierSearch(trimmedSearchText) && !onlyIsbn) {
    const result = await searchMonographPublisherWithRange(
      preprocessSearchText(trimmedSearchText),
      limit,
      offset,
      user,
    );
    return result;
  }

  if (trimmedSearchText) {
    const normalizedSearch = `%${preprocessSearchText(trimmedSearchText)}%`.toLowerCase();

    query = query.where((eb) => {
      if (isAdmin(user)) {
        return eb.or([
          eb(eb.fn('lower', ['official_name']), 'like', normalizedSearch),
          eb(eb.fn('lower', ['email']), 'like', normalizedSearch),
          constructJsonContainsSearch(eb, 'other_names', normalizedSearch),
          constructJsonContainsSearch(eb, 'previous_names', normalizedSearch),
        ]);
      }

      return eb.or([
        eb(eb.fn('lower', ['official_name']), 'like', normalizedSearch),
        constructJsonContainsSearch(eb, 'other_names', normalizedSearch),
        constructJsonContainsSearch(eb, 'previous_names', normalizedSearch),
      ]);
    });
  }

  if (typeof has_quitted === 'boolean') {
    query = query.where('has_quitted', '=', has_quitted);
  }

  // Publisher identifier type filtering
  if (identifier_type === MONOGRAPH_IDENTIFIERS.ISBN && !publisherIdentifierLength) {
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('isbn_publisher_range')
          .select('isbn_publisher_range.id')
          .whereRef('isbn_publisher_range.monograph_publisher_id', '=', 'monograph_publisher.id'),
      ),
    );
  }

  if (identifier_type === MONOGRAPH_IDENTIFIERS.ISBN && publisherIdentifierLength) {
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('isbn_publisher_range')
          .select('isbn_publisher_range.id')
          .whereRef('isbn_publisher_range.monograph_publisher_id', '=', 'monograph_publisher.id')
          .where(sql<number>`length(isbn_publisher_range.publisher_identifier)`, '=', publisherIdentifierLength),
      ),
    );
  }

  if (identifier_type === MONOGRAPH_IDENTIFIERS.ISMN && !publisherIdentifierLength) {
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('ismn_publisher_range')
          .select('ismn_publisher_range.id')
          .whereRef('ismn_publisher_range.monograph_publisher_id', '=', 'monograph_publisher.id'),
      ),
    );
  }

  if (identifier_type === MONOGRAPH_IDENTIFIERS.ISMN && publisherIdentifierLength) {
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('ismn_publisher_range')
          .select('ismn_publisher_range.id')
          .whereRef('ismn_publisher_range.monograph_publisher_id', '=', 'monograph_publisher.id')
          .where(sql<number>`length(ismn_publisher_range.publisher_identifier)`, '=', publisherIdentifierLength),
      ),
    );
  }

  const countQuery = query.clearSelect().select((eb) => eb.fn.countAll().as('total_doc'));
  query = query.selectAll('monograph_publisher').orderBy('id', 'desc').limit(limit).offset(offset);

  // @ts-expect-error query builder does not understand typing here
  const result: MonographPublisherSelect[] = await query.execute();
  const { total_doc } = await countQuery.executeTakeFirstOrThrow();

  // Avoiding n+1 regarding publisher range information by gathering all entries result needs at once
  const monographPublisherIds = result.map(({ id }) => id);

  // Early return if no results
  if (monographPublisherIds.length === 0) {
    return {
      total_doc,
      results: [],
    };
  }

  const resultSetIsbnPublisherRanges = await db
    .selectFrom('isbn_publisher_range')
    .select(['id', 'publisher_identifier', 'monograph_publisher_id'])
    .where('monograph_publisher_id', 'in', monographPublisherIds)
    .orderBy('id', 'desc')
    .execute();

  const resultSetIsmnPublisherRanges = await db
    .selectFrom('ismn_publisher_range')
    .select(['id', 'publisher_identifier', 'monograph_publisher_id'])
    .where('monograph_publisher_id', 'in', monographPublisherIds)
    .orderBy('id', 'desc')
    .execute();

  // Format result set based on user role
  const rowFormatFunction = isAdmin(user) ? asMonographPublisherAdminReadSearch : asMonographPublisherGuestRead;

  return {
    total_doc,
    results: result.map((publisher) => {
      const isbnPublisherRanges = resultSetIsbnPublisherRanges
        .filter((pr) => pr.monograph_publisher_id === publisher.id)
        .map(({ id, publisher_identifier }) => ({ id, publisher_identifier }));

      const ismnPublisherRanges = resultSetIsmnPublisherRanges
        .filter((pr) => pr.monograph_publisher_id === publisher.id)
        .map(({ id, publisher_identifier }) => ({ id, publisher_identifier }));

      return rowFormatFunction(publisher, isbnPublisherRanges, ismnPublisherRanges);
    }),
  };
}

export async function monographPublisherAutocomplete(search_text: string) {
  const db = getKysely();

  const normalizedSearch = `%${search_text}%`.toLowerCase();

  const query = db
    .selectFrom('monograph_publisher')
    .selectAll()
    .where((eb) => {
      return eb.or([
        eb(eb.fn('lower', ['official_name']), 'like', normalizedSearch),
        constructJsonContainsSearch(eb, 'other_names', normalizedSearch),
        constructJsonContainsSearch(eb, 'previous_names', normalizedSearch),
      ]);
    })
    .orderBy('promote_sorting', 'desc')
    .orderBy('official_name', 'asc')
    .limit(10)
    .offset(0);

  const result: MonographPublisherSelect[] = await query.execute();

  return result.map(asMonographPublisherAutocompleteRead);
}

export async function readMonographPublisherArchiveEntry(id: number) {
  const db = getKysely();
  const dbResult = await db
    .selectFrom('monograph_publisher_request_archive')
    .selectAll()
    .where('monograph_publisher_id', '=', id)
    .execute();
  const monographPublisherArchiveResult = validateGetById<MonographPublisherRequestArchiveSelect>(dbResult);

  return asMonographPublisherArchiveEntry(monographPublisherArchiveResult);
}

async function canDeleteMonographPublisher(monographPublisherId: number): Promise<void> {
  // Read to confirm monograph publisher exists - this will also take care of returning 404
  await readMonographPublisher(monographPublisherId);

  // If there are any associations (other than archive entry) deletion is not currently allowed through API
  const isbnPublisherRanges = await getMonographPublisherIsbnRangesLite(monographPublisherId);
  if (isbnPublisherRanges.length !== 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Monograph publisher id ${monographPublisherId} has ${isbnPublisherRanges.length} associated ISBN publisher ranges.`,
    );
  }

  const ismnPublisherRanges = await getMonographPublisherIsmnRangesLite(monographPublisherId);
  if (ismnPublisherRanges.length !== 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Monograph publisher id ${monographPublisherId} has ${ismnPublisherRanges.length} associated ISMN publisher ranges.`,
    );
  }

  const monographMessages = await getMonographPublisherMessages(monographPublisherId);
  if (monographMessages.length !== 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Monograph publisher id ${monographPublisherId} has ${monographMessages.length} associated messages.`,
    );
  }

  const monographPublicationRequests = await getMonographPublisherPublicationRequests(monographPublisherId);
  if (monographPublicationRequests.length !== 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Monograph publisher id ${monographPublisherId} has ${monographPublicationRequests.length} associated monograph publication requests.`,
    );
  }

  const monographPublications = await getMonographPublisherPublications(monographPublisherId);
  if (monographPublications.length !== 0) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      'Conflict',
      `Monograph publisher id ${monographPublisherId} has ${monographPublications.length} associated monograph publications.`,
    );
  }

  return;
}

export async function cancelApproveMonographPublisherRequest(monographPublisherId: number, user: RequestUser) {
  // Transferring entry back to monograph publisher request uses shared logic with deletion
  // Note: throws ApiError if necessary
  await canDeleteMonographPublisher(monographPublisherId);

  // Update within transaction to simulatenously update archive entry association
  const db = getKysely();

  // @ts-expect-error dynamic return value
  const monographPublisher: MonographPublisherAdminRead = await readMonographPublisher(
    monographPublisherId,
    user,
    true,
    false,
  );

  const [archiveInfo] = await db
    .selectFrom('monograph_publisher_request_archive')
    .select(['monograph_publisher_id', 'created_by', 'created'])
    .where('monograph_publisher_id', '=', monographPublisher.id)
    .execute();

  const originalCreator = archiveInfo?.created_by;
  const originalCreated = archiveInfo?.created;

  const monographPublisherRequestInsert: MonographPublisherRequestInsert = {
    official_name: monographPublisher.official_name,
    other_names: JSON.stringify(monographPublisher.other_names),
    address: monographPublisher.address,
    zip: monographPublisher.zip,
    city: monographPublisher.city,
    phone: monographPublisher.phone,
    email: monographPublisher.email,
    www: monographPublisher.www,
    lang_code: monographPublisher.lang_code,
    contact_persons: JSON.stringify(monographPublisher.contact_persons),
    additional_info: monographPublisher.additional_info,
    frequency_current: monographPublisher.frequency_current,
    frequency_next: monographPublisher.frequency_next,
    affiliate_of: monographPublisher.affiliate_of,
    affiliates: monographPublisher.affiliates,
    distributor_of: monographPublisher.distributor_of,
    distributors: monographPublisher.distributors,
    classifications: JSON.stringify(monographPublisher.classifications),
    classification_other: monographPublisher.classification_other,
    created: originalCreated || getCurrentTime(), // Attempt on preserving generation timestamp
    created_by: originalCreator || user.id, // Attempt on preserving user
    modified: getCurrentTime(),
    modified_by: user.id,
  };

  const resultId = await db.transaction().execute(async (trx) => {
    // 1. Insert entry to monograph_publisher table
    const { insertId } = await trx
      .insertInto('monograph_publisher_request')
      .values(monographPublisherRequestInsert)
      .executeTakeFirstOrThrow();

    const monographPublisherRequestId = Number(insertId);

    // 2. Change archive entry association
    const archiveEntryUpdate = await trx
      .updateTable('monograph_publisher_request_archive')
      .set({
        monograph_publisher_request_id: monographPublisherRequestId,
        monograph_publisher_id: null,
      })
      .where('monograph_publisher_id', '=', monographPublisherId)
      .executeTakeFirstOrThrow();

    // Note: it's possible for entry to not have archive entry
    validateRowsUpdatedMax(archiveEntryUpdate, 1);

    // 3. Remove entry from monograph publisher table
    const monographPublisherDeleteResult = await trx
      .deleteFrom('monograph_publisher')
      .where('id', '=', monographPublisherId)
      .executeTakeFirstOrThrow();

    validateRowsDeleted(monographPublisherDeleteResult, 1);

    return monographPublisherRequestId;
  });

  // Return new id for redirect
  return { id: resultId };
}
