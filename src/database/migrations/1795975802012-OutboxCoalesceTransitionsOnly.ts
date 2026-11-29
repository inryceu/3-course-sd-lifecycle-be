import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * KAN-69: comment mirrors (`ADD_COMMENT`) go through the outbox and every comment is its own row,
 * so the "one PENDING row per card and operation" index applies to card moves only.
 * `down` fails while two PENDING `ADD_COMMENT` rows exist for one card; drain them first.
 */
export class OutboxCoalesceTransitionsOnly1795975802012 implements MigrationInterface {
  name = 'OutboxCoalesceTransitionsOnly1795975802012';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_sync_outbox_card_operation_pending"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_sync_outbox_card_operation_pending" ON "sync_outbox" ("card_id", "operation") WHERE status = 'PENDING' AND operation = 'TRANSITION_ISSUE'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_sync_outbox_card_operation_pending"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_sync_outbox_card_operation_pending" ON "sync_outbox" ("card_id", "operation") WHERE status = 'PENDING'`,
    );
  }
}
