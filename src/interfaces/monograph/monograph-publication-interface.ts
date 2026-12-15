import type { Transaction } from 'kysely';

import {
  finalizeTransaction,
  getCurrentTime,
  getTransaction,
  preprocessSearchText,
  validateGetById,
  validateRowsUpdatedExact,
} from '../shared-interface-utils.ts';
import {
  getAssociatedPublicationRequestId,
  getExpressionsManifestations,
  getPublicationExpressions,
} from './monograph-publication-interface-utils.ts';
import { changeStatusNewToProcessed } from './monograph-publication-request-interface-utils.ts';

import { getKysely } from '../../db/database.ts';
import { asMonographPublicationAdminRead } from '../../dtl/monograph/monograph-publication-dtl.ts';
import { asMonographPublicationExpressionAdminRead } from '../../dtl/monograph/monograph-publication-expression-dtl.ts';

import type { Database } from '../../db/types.ts';
import type { MonographPublicationSelect } from '../../db/types/monograph/types-monograph-publication.ts';
import type { RequestUser } from '../../generic-types.ts';
import type {
  SearchMonographPublicationHttp,
  UpdateMonographPublicationHttp,
} from '../../validations/monograph/monograph-publication-validation.ts';

export async function readMonographPublication(id: number, trx?: Transaction<Database>) {
  const ctx = await getTransaction(trx);

  try {
    const dbResult = await ctx.transaction
      .selectFrom('monograph_publication')
      .selectAll()
      .where('id', '=', id)
      .execute();

    const monographPublication = validateGetById<MonographPublicationSelect>(dbResult);
    const expressions = await getPublicationExpressions(id, ctx.transaction);

    const result = asMonographPublicationAdminRead(monographPublication, expressions);
    await finalizeTransaction(ctx, true);
    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function updateMonographPublication(
  id: number,
  updateDoc: UpdateMonographPublicationHttp,
  user: RequestUser,
) {
  const ctx = await getTransaction();

  try {
    const dbResult = await ctx.transaction
      .selectFrom('monograph_publication')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .execute();

    validateGetById<MonographPublicationSelect>(dbResult);

    // primary_title can be updated directly since it does not have an effect to any association
    const updateResult = await ctx.transaction
      .updateTable('monograph_publication')
      .set({
        primary_title: updateDoc.primary_title,
        modified: getCurrentTime(),
        modified_by: user.id,
      })
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    validateRowsUpdatedExact(updateResult, 1);

    // Change associated request state if need be
    const publicationRequestId = await getAssociatedPublicationRequestId(id, ctx.transaction);
    if (publicationRequestId) {
      await changeStatusNewToProcessed(publicationRequestId, user, ctx.transaction);
    }

    const result = await readMonographPublication(id, ctx.transaction);
    await finalizeTransaction(ctx, true);

    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function searchMonographPublication(searchParameters: SearchMonographPublicationHttp) {
  const { search_text, monograph_publisher_id, limit, offset } = searchParameters;

  const db = getKysely();
  let query = db.selectFrom('monograph_publication').select('monograph_publication.id');

  if (search_text) {
    const normalizedSearch = `%${preprocessSearchText(search_text)}%`.toLowerCase();

    query = query.where((eb) => {
      return eb.or([eb(eb.fn('lower', ['primary_title']), 'like', normalizedSearch)]);
    });
  }

  if (monograph_publisher_id) {
    query = query.where('monograph_publisher_id', '=', monograph_publisher_id);
  }

  const countQuery = query.clearSelect().select((eb) => eb.fn.countAll<number>().as('total_doc'));
  query = query.orderBy('id', 'desc').limit(limit).offset(offset);

  const result = await query.execute();
  const { total_doc } = await countQuery.executeTakeFirstOrThrow();

  // Avoiding n+1
  const publicationIds = result.map(({ id }) => id);

  // Edge case: result set is empty
  if (publicationIds.length === 0) {
    return {
      total_doc,
      results: [],
    };
  }

  const publications = await db
    .selectFrom('monograph_publication')
    .selectAll()
    .where('id', 'in', publicationIds)
    .orderBy('id', 'desc')
    .execute();

  const expressions = await db
    .selectFrom('monograph_publication_expression')
    .selectAll()
    .where('monograph_publication_id', 'in', publicationIds)
    .execute();

  const expressionIds = expressions.map(({ id }) => id);
  const manifestations = await getExpressionsManifestations(expressionIds);
  const publicationRequests = await db
    .selectFrom('monograph_publication_request')
    .select(['id', 'monograph_publication_id'])
    .where('monograph_publication_id', 'in', publicationIds)
    .execute();

  const results = publications.map((publication) => {
    const publicationExpressions = expressions
      .filter((e) => e.monograph_publication_id === publication.id)
      .map((e) => {
        const expressionManifestations = manifestations[e.id];

        // For typing
        if (expressionManifestations === undefined) {
          return asMonographPublicationExpressionAdminRead(e, []);
        }

        return asMonographPublicationExpressionAdminRead(e, expressionManifestations);
      });

    const base = asMonographPublicationAdminRead(publication, publicationExpressions);
    return {
      ...base,
      monograph_publication_request_id:
        publicationRequests.find((r) => r.monograph_publication_id === publication.id)?.id ?? null,
    };
  });

  return {
    total_doc,
    results,
  };
}
