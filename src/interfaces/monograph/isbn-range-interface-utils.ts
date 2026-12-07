import type { Transaction } from 'kysely';

import { ISBN_RANGE_MAX_LENGTH } from '../../constants/monograph/isbn-constants.ts';

import { generateRangeArray } from '../../utils/generic-utils.ts';
import { testRangeOverlap } from './monograph-range-utils.ts';

import { getKysely } from '../../db/database.ts';

import type { Database } from '../../db/types.ts';
import type { IsbnRangeSelect } from '../../db/types/monograph/types-isbn-range.ts';
import type { CreateIsbnRangeHttp } from '../../validations/monograph/isbn-range-validation.ts';

export async function getIsbnRangeConflicts(isbnRangeCreateDoc: CreateIsbnRangeHttp, trx: Transaction<Database>) {
  const currentIsbnRanges = await trx
    .selectFrom('isbn_range')
    .selectAll()
    .forUpdate() // Locking read
    .execute();

  const conflictingRanges = currentIsbnRanges.filter((currentIsbnRange) => {
    const gs1Matches = currentIsbnRange.gs1 === isbnRangeCreateDoc.gs1;
    const registrationGroupMatches = currentIsbnRange.registration_group === isbnRangeCreateDoc.registration_group;

    // Range normalization between categories is done via right padding range_begin with zeroes and right padding range end with 9.
    // This is so that existing range of 10-19 would for example block range of 000-150 or 19000-21000.

    const currentRangeStartNumber = Number(currentIsbnRange.range_begin.padEnd(ISBN_RANGE_MAX_LENGTH, '0'));
    const currentRangeEndNumber = Number(currentIsbnRange.range_end.padEnd(ISBN_RANGE_MAX_LENGTH, '9'));
    const currentRangeTestDoc = { rangeBegin: currentRangeStartNumber, rangeEnd: currentRangeEndNumber };

    const testedRangeStartNumber = Number(isbnRangeCreateDoc.range_begin.padEnd(ISBN_RANGE_MAX_LENGTH, '0'));
    const testedRangeEndNumber = Number(isbnRangeCreateDoc.range_end.padEnd(ISBN_RANGE_MAX_LENGTH, '9'));
    const testedRangeTestDoc = { rangeBegin: testedRangeStartNumber, rangeEnd: testedRangeEndNumber };

    const rangesOverlap = testRangeOverlap(currentRangeTestDoc, testedRangeTestDoc);

    return gs1Matches && registrationGroupMatches && rangesOverlap;
  });

  return conflictingRanges;
}

export async function getAvailableIsbnPublisherRanges(isbnRange: IsbnRangeSelect) {
  const db = getKysely();

  const isbnRangePublisherIdentifiers = getAllIsbnPublisherRanges(isbnRange);
  const associatedIsbnPublisherRanges = await db
    .selectFrom('isbn_publisher_range')
    .selectAll()
    .where('isbn_range_id', '=', isbnRange.id)
    .execute();

  const associatedPublisherIdentifiers = associatedIsbnPublisherRanges.map(
    ({ publisher_identifier }) => publisher_identifier,
  );

  return isbnRangePublisherIdentifiers.filter(
    (publisherIdentifier) => !associatedPublisherIdentifiers.includes(publisherIdentifier),
  );
}

export function getAllIsbnPublisherRanges(isbnRange: IsbnRangeSelect) {
  const { gs1, registration_group, range_begin, range_end } = isbnRange;

  return generateRangeArray(Number(range_end) - Number(range_begin) + 1)
    .map((_, i) => i + Number(range_begin))
    .map((v) => String(v).padStart(range_begin.length, '0'))
    .map((registrant) => `${gs1}-${registration_group}-${registrant}`);
}
