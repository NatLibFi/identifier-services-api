import type { Request, Response, NextFunction } from 'express';

import HttpStatus from 'http-status';

import * as isbnPublisherRangeInterface from '../../interfaces/monograph/isbn-publisher-range-interface.ts';

export async function createIsbnPublisherRange(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await isbnPublisherRangeInterface.createIsbnPublisherRange(req.body, req.user);
    return res.status(HttpStatus.CREATED).json(result);
  } catch (error) {
    return next(error);
  }
}

export async function readIsbnPublisherRangePublicInfo(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await isbnPublisherRangeInterface.readIsbnPublisherRangePublicInfo(Number(req.params['id']));
    return res.status(HttpStatus.OK).json(result);
  } catch (error) {
    return next(error);
  }
}

export async function deleteIsbnPublisherRange(req: Request, res: Response, next: NextFunction) {
  try {
    await isbnPublisherRangeInterface.deleteIsbnPublisherRange(Number(req.params['id']), req.user);
    return res.status(HttpStatus.NO_CONTENT).end();
  } catch (error) {
    return next(error);
  }
}
