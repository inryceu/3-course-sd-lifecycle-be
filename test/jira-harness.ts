import { createHmac } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { JiraStatus } from '../src/modules/jira-sync/application/jira-gateway.port';
import { BoardBody, CardBody, createBoard, createCard, PREFIX, TestUser } from './helpers';

/**
 * Signed-webhook harness for Jira e2e specs: a board linked to a Jira project without OAuth or
 * import, linked cards, and deliveries signed with the app's `WEBHOOK_SECRET` as Jira signs them.
 */
export const jiraStatus = (id: string, name: string, key: string): JiraStatus => ({
  id,
  name,
  statusCategory: { id: 1, key, name: key },
});

export interface LinkedCard {
  board: BoardBody;
  card: CardBody;
  issueKey: string;
  mappingId: string;
  /** Column ids in board order: To Do, In Progress, Done. */
  columns: string[];
}

export class JiraHarness {
  private readonly dataSource: DataSource;
  private readonly secret: string;
  private issues = 0;
  private deliveries = 0;

  constructor(
    private readonly app: INestApplication,
    private readonly site: string,
    private readonly projectKey: string,
  ) {
    this.dataSource = app.get(DataSource);
    this.secret = app.get(ConfigService).getOrThrow<{ secret: string }>('webhook').secret;
  }

  /** A board with the project key and a stored connection on `site` (tokens are dummies). */
  async linkedBoard(admin: TestUser, title = 'Harness board'): Promise<BoardBody> {
    const board = await createBoard(this.app, admin, title);
    await this.dataSource.query(`UPDATE boards SET "jiraProjectKey" = $2 WHERE id = $1`, [
      board.id,
      this.projectKey,
    ]);
    await this.dataSource.query(
      `INSERT INTO jira_connections (board_id, connected_by_id, "cloudId", "siteUrl",
         "accessTokenEnc", "refreshTokenEnc", "expiresAt", scopes, "connectedAt")
       VALUES ($1, $2, $3, $4, 'enc', 'enc', now() + interval '1 hour', $5, now())`,
      [
        board.id,
        admin.id,
        `cloud-${board.id}`,
        this.site,
        ['read:jira-work', 'write:jira-work', 'manage:jira-webhook', 'offline_access'],
      ],
    );
    return board;
  }

  /** A card in the first column linked to a fresh issue key. */
  async linkedCard(admin: TestUser, board: BoardBody): Promise<LinkedCard> {
    const columns = board.columns.map((column) => column.id);
    const card = await createCard(this.app, admin, columns[0], 'Linked card');
    const issueKey = `${this.projectKey}-${++this.issues}`;
    await this.dataSource.query(`UPDATE cards SET "jiraIssueKey" = $2 WHERE id = $1`, [
      card.id,
      issueKey,
    ]);
    const [row] = await this.dataSource.query<Array<{ id: string }>>(
      `INSERT INTO jira_issue_mappings ("jiraIssueKey", "jiraIssueId", "jiraProjectKey",
         board_id, card_id, created_by_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [issueKey, String(30_000 + this.issues), this.projectKey, board.id, card.id, admin.id],
    );
    return { board, card, issueKey, mappingId: row.id, columns };
  }

  /** The raw body of a status change delivery for `issueKey`, made in Jira at `timestamp`. */
  statusChange(issueKey: string, to: JiraStatus, timestamp = Date.now()): string {
    this.deliveries += 1;
    return JSON.stringify({
      webhookEvent: 'jira:issue_updated',
      timestamp,
      issue: {
        id: String(this.deliveries),
        self: `${this.site}/rest/api/2/issue/${this.deliveries}`,
        key: issueKey,
        fields: {
          status: {
            id: to.id,
            name: to.name,
            statusCategory: { id: 2, key: to.statusCategory.key, name: to.name },
          },
        },
      },
      changelog: { id: `harness-${this.deliveries}`, items: [{ field: 'status' }] },
    });
  }

  /** Posts a signed delivery; resolves with the response (200 expected). */
  deliver(raw: string) {
    return request(this.app.getHttpServer())
      .post(`${PREFIX}/jira/webhook`)
      .set('Content-Type', 'application/json')
      .set(
        'X-Hub-Signature',
        `sha256=${createHmac('sha256', this.secret).update(raw).digest('hex')}`,
      )
      .send(raw)
      .expect(200);
  }
}
