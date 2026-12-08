import type { Transaction } from 'kysely';

import { finalizeTransaction, getTransaction } from '../shared-interface-utils.ts';

import { asMonographPublicationExpressionAdminRead } from '../../dtl/monograph/monograph-publication-expression-dtl.ts';
import { asMonographPublicationManifestationAdminRead } from '../../dtl/monograph/monograph-publication-manifestation-dtl.ts';

import type { Database } from '../../db/types.ts';
import type { ValidatedMonographPublicationManifestationAdminRead } from '../../dtl/monograph/monograph-publication-manifestation-dtl.ts';

export async function getPublicationExpressions(publicationId: number, trx?: Transaction<Database>) {
  const ctx = await getTransaction(trx);

  try {
    const expressions = await ctx.transaction
      .selectFrom('monograph_publication_expression')
      .selectAll()
      .where('monograph_publication_id', '=', publicationId)
      .execute();

    if (expressions.length === 0) {
      return [];
    }
    const expressionIds = expressions.map(({ id }) => id);

    // Avoid n+1 via helper
    const manifestations = await getExpressionsManifestations(expressionIds, ctx.transaction);

    const result = expressions.map((expression) => {
      const expressionManifestations = manifestations[expression.id];

      if (expressionManifestations === undefined) {
        return asMonographPublicationExpressionAdminRead(expression, []);
      }

      return asMonographPublicationExpressionAdminRead(expression, expressionManifestations);
    });

    await finalizeTransaction(ctx, true);
    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

// Note: returns manifestations for given expressionIds in format where object key is expressionId and value is array of manifestations
// E.g. for expression id 91 the object has key -> {"91": [{"id": 1, "manifestation_type": ...}]}
export async function getExpressionsManifestations(
  expressionIds: number[],
  trx?: Transaction<Database>,
): Promise<Record<string, ValidatedMonographPublicationManifestationAdminRead[]>> {
  // Sanity check as otherwise 'IN' might fail within SQL
  if (expressionIds.length === 0) {
    return {};
  }

  const ctx = await getTransaction(trx);

  try {
    const manifestations = await ctx.transaction
      .selectFrom('monograph_publication_manifestation')
      .leftJoin(
        'isbn_identifier',
        'isbn_identifier.monograph_publication_manifestation_id',
        'monograph_publication_manifestation.id',
      )
      .leftJoin(
        'ismn_identifier',
        'ismn_identifier.monograph_publication_manifestation_id',
        'monograph_publication_manifestation.id',
      )
      .selectAll('monograph_publication_manifestation')
      .select(['isbn_identifier.identifier as isbn_identifier', 'isbn_identifier.modified as isbn_identifier_assigned'])
      .select(['ismn_identifier.identifier as ismn_identifier', 'ismn_identifier.modified as ismn_identifier_assigned'])
      .where('monograph_publication_expression_id', 'in', expressionIds)
      .forUpdate()
      .execute();

    // Access return value using result[expressionId] to get manifestations belonging to given expression
    const result: Record<string, ValidatedMonographPublicationManifestationAdminRead[]> = {};

    // Avoid n+1
    const manifestationIds = manifestations.map(({ id }) => id);

    const manifestationMessages =
      manifestationIds.length > 0
        ? await ctx.transaction
            .selectFrom('monograph_message_publication_manifestation')
            .select(['id', 'monograph_publication_manifestation_id'])
            .where('monograph_publication_manifestation_id', 'in', manifestationIds)
            .execute()
        : [];

    for (const manifestation of manifestations) {
      const hasMessage =
        manifestationMessages.filter((message) => message.monograph_publication_manifestation_id === manifestation.id)
          .length > 0;
      const validatedManifestation = asMonographPublicationManifestationAdminRead(manifestation, hasMessage);

      // Learning opportunity regarding modern JS/TS
      (result[`${manifestation.monograph_publication_expression_id}`] ??= []).push(validatedManifestation);
    }

    await finalizeTransaction(ctx, true);
    return result;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}

export async function getAssociatedPublicationRequestId(
  monographPublicationId: number,
  trx?: Transaction<Database>,
): Promise<number | null> {
  const ctx = await getTransaction(trx);

  try {
    const result = await ctx.transaction
      .selectFrom('monograph_publication_request')
      .select('id')
      .where('monograph_publication_id', '=', monographPublicationId)
      .execute();

    if (result.length > 1) {
      throw new Error(
        `Publication had more than one associated publication request (ids: ${result.map((v) => v.id).join(', ')})`,
      );
    }

    await finalizeTransaction(ctx, true);

    if (result[0]?.id) {
      return result[0].id;
    }

    return null;
  } catch (error) {
    await finalizeTransaction(ctx, false);
    throw error;
  }
}
