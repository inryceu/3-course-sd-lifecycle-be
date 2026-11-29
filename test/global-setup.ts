import './setup-env';
import { rmSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../src/config/database-config';
import { DEFAULT_LATENCY_RESULTS_PATH } from './system/support/latency';

/**
 * Brings the test database to a known state: drops everything and applies all migrations, so the
 * integration tests also prove that the migrations build the schema the entities expect.
 */
export default async function globalSetup(): Promise<void> {
  // Latency samples are per run: the system suites add to this file, never to an older run's.
  rmSync(DEFAULT_LATENCY_RESULTS_PATH, { force: true });
  const dataSource = new DataSource({ ...dataSourceOptions, logging: false });
  await dataSource.initialize();
  try {
    await dataSource.dropDatabase();
    await dataSource.runMigrations({ transaction: 'each' });
  } finally {
    await dataSource.destroy();
  }
}
