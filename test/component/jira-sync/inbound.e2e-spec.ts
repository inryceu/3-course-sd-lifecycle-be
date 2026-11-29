import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { SyncOutboxEntity } from '@common/outbox/infrastructure/persistence/sync-outbox.entity';
import { BoardEntity } from '@/modules/boards/infrastructure/persistence/board.entity';
import { CardEntity } from '@/modules/boards/infrastructure/persistence/card.entity';
import { JiraConnectionEntity } from '@/modules/jira-sync/infrastructure/persistence/jira-connection.entity';
import { JiraIssueMappingEntity } from '@/modules/jira-sync/infrastructure/persistence/jira-issue-mapping.entity';
import { JiraStub } from './support/jira-stub';
import { buildStatusPayload, deliverWebhook, DOING } from './support/fixtures';
import {
  bearer,
  BoardBody,
  CardBody,
  createBoard,
  createCard,
  PREFIX,
  registerUser,
  TestUser,
} from '../../helpers';

const CLOUD_ID = 'cloud-inbound-test';
const SITE = 'https://inbound.atlassian.net';
const PROJECT_KEY = 'INB';

/** Bad signature, duplicate delivery and the loop guard are asserted in `test/jira-webhook.e2e-spec.ts`. */
describe('jira-sync inbound webhooks (component, real gateway + stub)', () => {
  const stub = new JiraStub({ baseUrl: '', cloudId: CLOUD_ID });
  let app: INestApplication;
  let server: ReturnType<INestApplication['getHttpServer']>;
  let dataSource: DataSource;
  let admin: TestUser;
  let issueCounter = 0;

  const linkedBoard = async (): Promise<BoardBody> => {
    const b = await createBoard(app, admin, 'Inbound board');
    await dataSource.getRepository(BoardEntity).update(b.id, { jiraProjectKey: PROJECT_KEY });
    await dataSource.getRepository(JiraConnectionEntity).save({
      boardId: b.id,
      connectedById: admin.id,
      cloudId: CLOUD_ID,
      siteUrl: SITE,
      accessTokenEnc: 'enc-access',
      refreshTokenEnc: 'enc-refresh',
      expiresAt: new Date(Date.now() + 3_600_000),
      scopes: ['read:jira-work', 'write:jira-work', 'manage:jira-webhook', 'offline_access'],
      connectedAt: new Date(),
    });
    return b;
  };

  const linkedCard = async (
    boardId: string,
    columnId: string,
  ): Promise<{ card: CardBody; issueKey: string; issueId: string }> => {
    const card = await createCard(app, admin, columnId, `Inbound card ${++issueCounter}`);
    const issueKey = `${PROJECT_KEY}-${issueCounter}`;
    const issueId = String(20000 + issueCounter);
    await dataSource.getRepository(CardEntity).update(card.id, { jiraIssueKey: issueKey });
    await dataSource.getRepository(JiraIssueMappingEntity).save({
      boardId,
      cardId: card.id,
      jiraIssueKey: issueKey,
      jiraIssueId: issueId,
      jiraProjectKey: PROJECT_KEY,
    });
    return { card, issueKey, issueId };
  };

  const getCard = async (cardId: string): Promise<CardBody> => {
    const response = await request(server)
      .get(`${PREFIX}/cards/${cardId}`)
      .set(bearer(admin))
      .expect(200);
    return response.body as CardBody;
  };

  const outboxRows = (boardId: string) =>
    dataSource.getRepository(SyncOutboxEntity).find({ where: { boardId } });

  beforeAll(async () => {
    await stub.start();
    process.env.JIRA_AUTH_BASE_URL = stub.url;
    process.env.JIRA_API_BASE_URL = stub.url;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    configureApp(app);
    await app.init();

    server = app.getHttpServer();
    dataSource = app.get(DataSource);
    admin = await registerUser(app, 'inbound-admin');
  });

  afterAll(async () => {
    await app.close();
    await stub.stop();
    delete process.env.JIRA_AUTH_BASE_URL;
    delete process.env.JIRA_API_BASE_URL;
  });

  beforeEach(() => {
    stub.reset();
  });

  it('signed status webhook moves the synced card and writes no outbound intent', async () => {
    const b = await linkedBoard();
    const { card, issueKey, issueId } = await linkedCard(b.id, b.columns[0].id);

    await deliverWebhook(
      server,
      buildStatusPayload({
        site: SITE,
        issueKey,
        issueId,
        status: DOING,
        timestamp: Date.now(),
        changelogId: 'chg-move-1',
      }),
    ).expect(200);

    const moved = await getCard(card.id);
    expect(moved.columnId).toBe(b.columns[1].id);
    expect(moved.jiraIssueKey).toBe(issueKey);
    expect(await outboxRows(b.id)).toHaveLength(0);
  });
});
