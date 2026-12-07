import type { Transaction } from 'kysely';

import HttpStatus from 'http-status';

import { ApiError } from '../../utils/api-error.ts';
import { isAdmin } from '../../utils/permission-utils.ts';
import { finalizeTransaction, getTransaction } from '../shared-interface-utils.ts';

import type { Database } from '../../db/types.ts';
import type { RequestUser } from '../../generic-types.ts';

// Verifies that if administrator adds manifestation, it must have a proper monograph_publication_request_id defined
export async function validateAddManifestationRequest(
  user: RequestUser,
  insertMonographPublicationId: number,
  insertMonographPublicationRequestId: number | null | undefined,
  trx?: Transaction<Database>,
) {
  // This check considers only admin users who add manifestations
  // Authorizing operation to publisher users must be checked elsewhere
  if (!isAdmin(user)) {
    return;
  }

  const ctx = await getTransaction(trx);

  try {
    if (!insertMonographPublicationRequestId) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        'Administrators cannot add manifestation that is not related to a monograph publication request.',
      );
    }

    const monographPublicationRequests = await ctx.transaction
      .selectFrom('monograph_publication_request')
      .select('id')
      .where('monograph_publication_id', '=', insertMonographPublicationId)
      .forUpdate()
      .execute();

    const [monographPublicationRequest] = monographPublicationRequests;

    if (!monographPublicationRequest) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        'Administrators cannot add manifestation that is not related to a monograph publication request.',
      );
    }

    if (monographPublicationRequests.length > 1) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        'Given monograph publication belongs into many request. This should not ever happen. Please contact system administrator.',
      );
    }

    if (monographPublicationRequest.id !== insertMonographPublicationRequestId) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'Conflict',
        'Given monograph publication belongs to different request the manifestation was attempted to be associated with.',
      );
    }

    await finalizeTransaction(ctx, true);
    return;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}
