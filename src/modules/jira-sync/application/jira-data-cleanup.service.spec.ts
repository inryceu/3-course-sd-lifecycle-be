import { Logger } from '@nestjs/common';
import { createEvent } from '../../../common/events';
import { JiraDataCleanupService } from './jira-data-cleanup.service';

function setup(webhookRows: Array<{ webhook_id: number }> = [{ webhook_id: 7 }]) {
  const manager = { query: jest.fn().mockResolvedValue([[], 0]) };
  const dataSource = {
    query: jest.fn().mockResolvedValue(webhookRows),
    transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) => work(manager)),
  };
  const gateway = { deleteWebhooks: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const service = new JiraDataCleanupService(
    dataSource as never,
    gateway as never,
    config as never,
  );
  const statements = () => manager.query.mock.calls.map((call) => call[0] as string);
  return { service, dataSource, manager, gateway, config, statements };
}

describe('JiraDataCleanupService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('deregisters the webhook first, then deletes every board row in one transaction', async () => {
    const ctx = setup();

    await ctx.service.purgeBoard('b1');

    expect(ctx.gateway.deleteWebhooks).toHaveBeenCalledWith({
      boardId: 'b1',
      webhookIds: [7],
      timeBudgetMs: 5000,
    });
    expect(ctx.gateway.deleteWebhooks.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.dataSource.transaction.mock.invocationCallOrder[0],
    );
    expect(ctx.dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(ctx.statements()).toEqual([
      'DELETE FROM jira_issue_mappings WHERE board_id = $1',
      'DELETE FROM sync_conflict_log WHERE board_id = $1',
      'DELETE FROM jira_status_mappings WHERE board_id = $1',
      'DELETE FROM jira_webhooks WHERE board_id = $1',
      'DELETE FROM jira_oauth_states WHERE board_id = $1',
      'DELETE FROM jira_connections WHERE board_id = $1',
      `DELETE FROM sync_outbox WHERE board_id = $1 AND status <> 'IN_PROGRESS'`,
    ]);
  });

  it('still deletes the rows when Atlassian refuses the deregistration', async () => {
    const ctx = setup();
    ctx.gateway.deleteWebhooks.mockRejectedValue(new Error('401'));

    await ctx.service.purgeBoard('b1');

    expect(ctx.statements()).toHaveLength(7);
  });

  it('makes no Jira call for a board without a registered webhook', async () => {
    const ctx = setup([]);

    await ctx.service.purgeBoard('b1');

    expect(ctx.gateway.deleteWebhooks).not.toHaveBeenCalled();
    expect(ctx.statements()).toHaveLength(7);
  });

  it('runs the board purge in the background on board.deleted and logs a failure', async () => {
    const ctx = setup();
    ctx.dataSource.transaction.mockRejectedValue(new Error('db down'));
    const error = jest.spyOn(Logger.prototype, 'error');

    expect(
      ctx.service.onBoardDeleted(createEvent('board.deleted', { boardId: 'b1', payload: {} })),
    ).toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));

    expect(error).toHaveBeenCalledWith(expect.stringContaining('board=b1 outcome=cleanup-failed'));
  });

  it("deletes a deleted card's link, conflicts and queued work", async () => {
    const ctx = setup();

    await ctx.service.onCardDeleted(
      createEvent('card.deleted', { boardId: 'b1', payload: { cardId: 'c1' } }),
    );

    expect(ctx.manager.query.mock.calls).toEqual([
      ['DELETE FROM jira_issue_mappings WHERE card_id = $1', ['c1']],
      ['DELETE FROM sync_conflict_log WHERE card_id = $1', ['c1']],
      [`DELETE FROM sync_outbox WHERE card_id = $1 AND status <> 'IN_PROGRESS'`, ['c1']],
    ]);
  });

  it('purges sync logs older than the retention days (default 30)', async () => {
    const ctx = setup();
    ctx.dataSource.query.mockResolvedValue([[], 4]);
    const now = new Date('2026-11-30T00:00:00Z');

    await expect(ctx.service.purgeSyncLogs(now)).resolves.toBe(4);
    expect(ctx.dataSource.query).toHaveBeenCalledWith(
      'DELETE FROM sync_logs WHERE "createdAt" < $1',
      [new Date('2026-10-31T00:00:00Z')],
    );

    ctx.config.get.mockReturnValue(7);
    await ctx.service.purgeSyncLogs(now);
    expect(ctx.dataSource.query).toHaveBeenLastCalledWith(expect.any(String), [
      new Date('2026-11-23T00:00:00Z'),
    ]);
  });
});
