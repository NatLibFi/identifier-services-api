import type { Kysely } from 'kysely';
import type { PoolOptions } from 'mysql2';

import { createConnection } from 'mysql2/promise';
import { v4 as UUIDv4 } from 'uuid';
import { expect } from 'vitest';

import { createKyselySingleton, dropKyselySingleton, getKysely } from '../db/database.ts';
import { createIsbnIdentifierTable } from './test-migrations/monograph/isbn-identifier-test-migrations.ts';
import { createIsbnPublisherRangeTable } from './test-migrations/monograph/isbn-publisher-range-test-migrations.ts';
import { createIsbnRangeTable } from './test-migrations/monograph/isbn-range-test-migrations.ts';
import { createIsmnIdentifierTable } from './test-migrations/monograph/ismn-identifier-test-migrations.ts';
import { createIsmnPublisherRangeTable } from './test-migrations/monograph/ismn-publisher-range-test-migrations.ts';
import { createIsmnRangeTable } from './test-migrations/monograph/ismn-range-test-migrations.ts';
import { createMessageTemplateTable } from './test-migrations/monograph/message-template-test-migrations.ts';
import { createMonographAuditEntryTable } from './test-migrations/monograph/monograph-audit-entry-test-migrations.ts';
import { createMonographIdentifierBatchDownloadTable } from './test-migrations/monograph/monograph-identifier-batch-download.ts';
import { createMonographIdentifierBatchTable } from './test-migrations/monograph/monograph-identifier-batch.ts';
import { createMonographMessagePublicationManifestationTable } from './test-migrations/monograph/monograph-message-publication-manifestation-test-migrations.ts';
import { createMonographMessageTable } from './test-migrations/monograph/monograph-message-test-migrations.ts';
import { createMonographPublicationExpressionTable } from './test-migrations/monograph/monograph-publication-expression-test-migrations.ts';
import { createMonographPublicationManifestationTable } from './test-migrations/monograph/monograph-publication-manifestation-test-migrations.ts';
import { createMonographPublicationRequestTable } from './test-migrations/monograph/monograph-publication-request-test-migrations.ts';
import { createMonographPublicationTable } from './test-migrations/monograph/monograph-publication-test-migrations.ts';
import { createMonographPublisherRequestArchiveTable } from './test-migrations/monograph/monograph-publisher-request-archive-test-migrations.ts';
import { createMonographPublisherRequestTable } from './test-migrations/monograph/monograph-publisher-request-test-migrations.ts';
import { createMonographPublisherTable } from './test-migrations/monograph/monograph-publisher-test-migrations.ts';
import { createIssnIdentifierTable } from './test-migrations/serial/issn-identifier-test-migrations.ts';
import { createIssnRangeTable } from './test-migrations/serial/issn-range-test-migrations.ts';
import { createSerialAuditEntryTable } from './test-migrations/serial/serial-audit-entry-test-migrations.ts';
import { createSerialMessageTable } from './test-migrations/serial/serial-message-test-migrations.ts';
import { createSerialPublicationArchiveTable } from './test-migrations/serial/serial-publication-archive-test-migrations.ts';
import { createSerialPublicationRequestArchiveTable } from './test-migrations/serial/serial-publication-request-archive-migrations.ts';
import { createSerialPublicationRequestTable } from './test-migrations/serial/serial-publication-request-test-migrations.ts';
import { createSerialPublicationTable } from './test-migrations/serial/serial-publication-test-migrations.ts';
import { createSerialPublisherTable } from './test-migrations/serial/serial-publisher-test-migrations.ts';

import type { Database } from '../db/types.ts';
import type { UnknownObject } from '../generic-types.ts';

interface TestDatabaseConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

type TestDatabaseTableInit = Record<string, string>;

interface TestDatabaseTableInfo {
  table: string;
  constructorFn: (db: Kysely<Database>) => Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dataEntries: Record<string, any>[];
  jsonColumns: string[];
}

// Creates test database using UUIDv4 as db name to avoid collisions to reasonable degree.
export async function createTestDatabase(dbConfig: PoolOptions): Promise<string> {
  const database = UUIDv4();

  const mysql2Connection = await createConnection(dbConfig);
  await mysql2Connection.query(`CREATE DATABASE \`${database}\``);
  await mysql2Connection.destroy();

  return database;
}

export async function dropTestDatabase(dbConfig: TestDatabaseConfig, database: string): Promise<boolean> {
  const mysql2Connection = await createConnection(dbConfig);
  await mysql2Connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await mysql2Connection.destroy();

  await dropKyselySingleton();

  return true;
}

export async function initializeTestDb(dbConfig: PoolOptions, dbInit: Record<string, TestDatabaseTableInit[]>) {
  const database = await createTestDatabase(dbConfig);
  const db = createKyselySingleton({ ...dbConfig, database });

  const tables = Object.keys(dbInit);
  const tableInfos = tables.map((table) => getTableInfo(dbInit, table));
  await Promise.all(tableInfos.map((tableInfo) => initTable(db, tableInfo)));

  // Note: This return value is needed for dropping db later in tests
  return database;
}

export async function validateDbState(dbExpected: UnknownObject) {
  const db = getKysely();

  const expectedTables = Object.keys(dbExpected);
  const dbTablesRaw = await db.introspection.getTables();
  const dbTables = dbTablesRaw.map(({ name }) => name);

  // Verify there are no more or less tables than expected
  // and content is exactly as expected for each table
  expectedTables.sort();
  dbTables.sort();
  expect(expectedTables).toStrictEqual(dbTables);

  // Now it's safe to verify table content by iterating through each expected table as we know tables match
  await Promise.all(
    expectedTables.map(async (table) => {
      const expectedTableContent = dbExpected[table];
      expectedTableContent.forEach(fixObjectDateInfo);

      // @ts-expect-error dynamically inserted table name
      const dbTableContent = await db.selectFrom(table).selectAll().execute();
      expect(dbTableContent).toStrictEqual(expectedTableContent);
    }),
  );
}

function getTableInfo(dbInit: Record<string, TestDatabaseTableInit[]>, table: string): TestDatabaseTableInfo {
  const tableInfoMap: Record<string, TestDatabaseTableInfo> = {
    monograph_publisher: {
      table: 'monograph_publisher',
      constructorFn: createMonographPublisherTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publisher'],
      jsonColumns: ['other_names', 'previous_names', 'contact_persons', 'classifications'],
    },
    monograph_publisher_request: {
      table: 'monograph_publisher_request',
      constructorFn: createMonographPublisherRequestTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publisher_request'],
      jsonColumns: ['other_names', 'contact_persons', 'classifications'],
    },
    monograph_publisher_request_archive: {
      table: 'monograph_publisher_request_archive',
      constructorFn: createMonographPublisherRequestArchiveTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publisher_request_archive'],
      jsonColumns: ['other_names', 'contact_persons', 'classifications'],
    },
    isbn_range: {
      table: 'isbn_range',
      constructorFn: createIsbnRangeTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['isbn_range'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    isbn_publisher_range: {
      table: 'isbn_publisher_range',
      constructorFn: createIsbnPublisherRangeTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['isbn_publisher_range'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    isbn_identifier: {
      table: 'isbn_identifier',
      constructorFn: createIsbnIdentifierTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['isbn_identifier'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    ismn_range: {
      table: 'ismn_range',
      constructorFn: createIsmnRangeTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['ismn_range'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    ismn_publisher_range: {
      table: 'ismn_publisher_range',
      constructorFn: createIsmnPublisherRangeTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['ismn_publisher_range'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    ismn_identifier: {
      table: 'ismn_identifier',
      constructorFn: createIsmnIdentifierTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['ismn_identifier'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    monograph_identifier_batch: {
      table: 'monograph_identifier_batch',
      constructorFn: createMonographIdentifierBatchTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_identifier_batch'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    monograph_identifier_batch_download: {
      table: 'monograph_identifier_batch_download',
      constructorFn: createMonographIdentifierBatchDownloadTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_identifier_batch_download'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    monograph_publication: {
      table: 'monograph_publication',
      constructorFn: createMonographPublicationTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publication'],
      jsonColumns: [],
    },
    monograph_publication_request: {
      table: 'monograph_publication_request',
      constructorFn: createMonographPublicationRequestTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publication_request'],
      jsonColumns: [],
    },
    monograph_publication_expression: {
      table: 'monograph_publication_expression',
      constructorFn: createMonographPublicationExpressionTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publication_expression'],
      jsonColumns: ['authors'],
    },
    monograph_publication_manifestation: {
      table: 'monograph_publication_manifestation',
      constructorFn: createMonographPublicationManifestationTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_publication_manifestation'],
      jsonColumns: ['authors', 'series', 'printing_information'],
    },
    monograph_message: {
      table: 'monograph_message',
      constructorFn: createMonographMessageTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_message'],
      jsonColumns: [],
    },
    monograph_message_publication_manifestation: {
      table: 'monograph_message_publication_manifestation',
      constructorFn: createMonographMessagePublicationManifestationTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_message_publication_manifestation'],
      jsonColumns: [],
    },
    monograph_audit_entry: {
      table: 'monograph_audit_entry',
      constructorFn: createMonographAuditEntryTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['monograph_audit_entry'],
      jsonColumns: [],
    },
    message_template: {
      table: 'message_template',
      constructorFn: createMessageTemplateTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['message_template'],
      jsonColumns: [],
    },
    // SERIAL
    issn_range: {
      table: 'issn_range',
      constructorFn: createIssnRangeTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['issn_range'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    issn_identifier: {
      table: 'issn_identifier',
      constructorFn: createIssnIdentifierTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['issn_identifier'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_publisher: {
      table: 'serial_publisher',
      constructorFn: createSerialPublisherTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_publisher'],
      jsonColumns: ['contact_persons'], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_publication: {
      table: 'serial_publication',
      constructorFn: createSerialPublicationTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_publication'],
      jsonColumns: ['previous', 'main_series', 'subseries', 'another_medium'], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_publication_archive: {
      table: 'serial_publication_archive',
      constructorFn: createSerialPublicationArchiveTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_publication_archive'],
      jsonColumns: ['previous', 'main_series', 'subseries', 'another_medium'], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_publication_request: {
      table: 'serial_publication_request',
      constructorFn: createSerialPublicationRequestTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_publication_request'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_publication_request_archive: {
      table: 'serial_publication_request_archive',
      constructorFn: createSerialPublicationRequestArchiveTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_publication_request_archive'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_message: {
      table: 'serial_message',
      constructorFn: createSerialMessageTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_message'],
      jsonColumns: [], // For inserts JSON.stringify must be called manually. This is a quick hack for doing so for entries in db-init.json
    },
    serial_audit_entry: {
      table: 'serial_audit_entry',
      constructorFn: createSerialAuditEntryTable,
      // @ts-expect-error implicit expectation of having defined key for tests
      dataEntries: dbInit['serial_audit_entry'],
      jsonColumns: [],
    },
  };

  const result = tableInfoMap[table];

  if (!result) {
    throw new Error(
      `Database initialization defined key of ${table} which is not supported currently. Please check test-database-utils.ts:getTableInfo regarding available keys for dbInit.json.`,
    );
  }

  const hasDataEntries = result.dataEntries && Array.isArray(result.dataEntries);
  const dataEntriesAreObjects =
    hasDataEntries && result.dataEntries.every((dataEntry) => typeof dataEntry === 'object');

  if (!hasDataEntries || !dataEntriesAreObjects) {
    throw new Error(
      `Table ${table} was defined to be included to test database initialization, but it does not contain any entries that seem valid`,
    );
  }

  return result;
}

async function initTable(db: Kysely<Database>, tableInfo: TestDatabaseTableInfo) {
  const { dataEntries, jsonColumns, table } = tableInfo;
  await tableInfo.constructorFn(db);

  // These fixes are needed due to limitations of json as fixture data type
  dataEntries.forEach(fixObjectDateInfo);
  dataEntries.forEach((dataEntry: UnknownObject) => fixObjectJsonInfo(dataEntry, jsonColumns));

  // Insert entries to table if they have been defined.
  // Note that for all tables defined in db-expected an initialization definition is required
  // Some initialization definitions may not contain entries

  if (dataEntries.length > 0) {
    // @ts-expect-error dynamic insert
    await db.insertInto(table).values(dataEntries).execute();
  }
}

// Note: fixes object attribute in place so it's not a pure function
// This fix is required due to not being able to store Date objects within json definitions
function fixObjectDateInfo(object: UnknownObject) {
  const dateAttributes = ['created', 'modified', 'sent'];

  dateAttributes.forEach((dateAttribute) => {
    const hasAttribute = Object.keys(object).includes(dateAttribute);
    if (!hasAttribute) {
      return;
    }

    const attrAsDate = new Date(object[dateAttribute]);
    object[dateAttribute] = attrAsDate;
  });
}

// Fixes JSON attribute in place so that db initialization object will have stringified JSON as required by DB handling library
function fixObjectJsonInfo(object: UnknownObject, jsonColumns: string[]) {
  jsonColumns.forEach((jsonColumn) => {
    object[jsonColumn] = JSON.stringify(object[jsonColumn]);
  });
}
