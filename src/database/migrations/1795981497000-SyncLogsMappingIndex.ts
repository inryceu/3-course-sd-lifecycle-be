import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Release audit P-2: `sync_logs` had only its primary key, so the per-mapping lookups of the
 * comment and status sync (`hadAttempt`, `findEarlier`), the admin list (joined by mapping, newest
 * first) and the cascade from `jira_issue_mappings` scanned the whole table.
 */
export class SyncLogsMappingIndex1795981497000 implements MigrationInterface {
  name = 'SyncLogsMappingIndex1795981497000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_sync_logs_mapping_created" ON "sync_logs" ("mapping_id", "createdAt" DESC, "id" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_sync_logs_mapping_created"`);
  }
}
