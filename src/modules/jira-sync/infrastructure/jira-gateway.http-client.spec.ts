import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { Logger } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AtlassianOAuth, AtlassianTokens } from '../application/atlassian-oauth.port';
import {
  AddCommentInput,
  DEFAULT_SEARCH_FIELDS,
  JiraComment,
  JiraIssue,
} from '../application/jira-gateway.port';
import { plainTextToAdf } from '../application/helpers/plain-text-to-adf';
import { TokenCipher } from '../application/token-cipher.port';
import { AtlassianRejectedError, AtlassianUnavailableError } from '../domain/errors';
import {
  JiraClientError,
  JiraPersistenceError,
  JiraRateLimitedError,
  JiraServerError,
  JiraTimeBudgetExceededError,
  JiraTimeoutError,
  JiraUnauthorizedError,
} from '../domain/jira-gateway.errors';
import { JiraConnectionEntity } from './persistence/jira-connection.entity';
import { JiraGatewayHttpClient } from './jira-gateway.http-client';

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

interface ResponseSpec {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Responder = (request: Recorded) => ResponseSpec;

interface FakeConnection {
  boardId: string;
  cloudId: string;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  expiresAt: Date;
  scopes: string[];
}

const BOARD = 'board-1';
const CLOUD = 'cloud-1';
const BASE_NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

const cipher: TokenCipher = {
  encrypt: (plaintext) => `enc(${plaintext})`,
  decrypt: (stored) => stored.replace(/^enc\((.*)\)$/, '$1'),
};

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let respond: Responder;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded: Recorded = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(recorded);
      const { status, body, headers } = respond(recorded);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  requests = [];
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

function makeConnection(overrides: Partial<FakeConnection> = {}): FakeConnection {
  return {
    boardId: BOARD,
    cloudId: CLOUD,
    accessTokenEnc: 'enc(access-1)',
    refreshTokenEnc: 'enc(refresh-1)',
    expiresAt: new Date(BASE_NOW + HOUR),
    scopes: ['read:jira-work', 'write:jira-work', 'manage:jira-webhook', 'offline_access'],
    ...overrides,
  };
}

interface SetupOptions {
  connection?: FakeConnection | null;
  now?: number;
  timeoutMs?: number;
  timeBudgetMs?: number;
  random?: () => number;
}

function setup(options: SetupOptions = {}) {
  let nowValue = options.now ?? BASE_NOW;
  const state: { connection: FakeConnection | null } = {
    connection: options.connection === null ? null : { ...makeConnection(options.connection) },
  };
  const findOne = jest.fn(() =>
    Promise.resolve(state.connection === null ? null : { ...state.connection }),
  );
  const update = jest.fn((criteria: Partial<FakeConnection>, patch: Partial<FakeConnection>) => {
    if (state.connection === null) {
      return Promise.resolve({ affected: 0 });
    }
    const matches = Object.entries(criteria).every(
      ([key, value]) => (state.connection as unknown as Record<string, unknown>)[key] === value,
    );
    if (!matches) {
      return Promise.resolve({ affected: 0 });
    }
    Object.assign(state.connection, patch);
    return Promise.resolve({ affected: 1 });
  });
  const atlassian: jest.Mocked<AtlassianOAuth> = {
    exchangeCode: jest.fn(),
    refreshAccessToken: jest.fn(),
    listAccessibleResources: jest.fn(),
  };
  const sleep = jest.fn((ms: number) => {
    nowValue += ms;
    return Promise.resolve();
  });
  const values: Record<string, string> = {
    'jira.apiBaseUrl': baseUrl,
    'jira.authBaseUrl': baseUrl,
  };
  const client = new JiraGatewayHttpClient(
    { getOrThrow: (key: string) => values[key] } as never,
    cipher,
    { findOne, update } as unknown as Repository<JiraConnectionEntity>,
    atlassian,
    {
      now: () => nowValue,
      sleep,
      random: options.random ?? (() => 0.5),
      timeoutMs: options.timeoutMs,
      timeBudgetMs: options.timeBudgetMs,
    },
  );
  return {
    client,
    state,
    findOne,
    update,
    atlassian,
    sleep,
    now: () => nowValue,
  };
}

const ISSUE: JiraIssue = {
  id: '10001',
  key: 'KAN-1',
  self: 'https://example.test/rest/api/3/issue/10001',
  fields: {
    summary: 'Fix it',
    status: {
      id: '1',
      name: 'To Do',
      statusCategory: { id: 2, key: 'new', name: 'To Do' },
    },
    assignee: null,
    reporter: null,
    created: '2026-10-01T10:00:00.000Z',
    updated: '2026-10-02T10:00:00.000Z',
  },
};

const COMMENT: JiraComment = {
  id: '20001',
  self: 'https://example.test/rest/api/3/issue/10001/comment/20001',
  author: { accountId: 'user-1', displayName: 'User', active: true },
  body: plainTextToAdf('hello'),
  created: '2026-10-01T10:00:00.000Z',
  updated: '2026-10-01T10:00:00.000Z',
};

const NEW_TOKENS: AtlassianTokens = {
  accessToken: 'access-2',
  refreshToken: 'refresh-2',
  expiresIn: 3600,
  scopes: ['read:jira-work', 'offline_access'],
};

function query(request: Recorded): URLSearchParams {
  return new URL(request.url, 'http://localhost').searchParams;
}

describe('JiraGatewayHttpClient.searchIssues', () => {
  it('merges the default fields with caller fields and sends the query', async () => {
    respond = () => ({
      status: 200,
      body: { issues: [ISSUE], nextPageToken: 'next-token', isLast: false },
    });
    const { client } = setup();

    const result = await client.searchIssues({
      boardId: BOARD,
      jql: 'project = KAN',
      fields: ['labels', 'summary'],
      expand: ['renderedFields'],
      maxResults: 25,
    });

    expect(result).toEqual({
      issues: [ISSUE],
      nextPageToken: 'next-token',
      isLast: false,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('GET');
    expect(requests[0].url.startsWith(`/ex/jira/${CLOUD}/rest/api/3/search/jql?`)).toBe(true);
    const params = query(requests[0]);
    expect(params.get('jql')).toBe('project = KAN');
    expect(params.get('maxResults')).toBe('25');
    expect(params.get('expand')).toBe('renderedFields');
    const fields = (params.get('fields') ?? '').split(',');
    for (const field of DEFAULT_SEARCH_FIELDS) {
      expect(fields).toContain(field);
    }
    expect(fields).toContain('labels');
    expect(fields.filter((field) => field === 'summary')).toHaveLength(1);
    expect(requests[0].headers.authorization).toBe('Bearer access-1');
  });

  it('sends the default fields when the caller omits fields', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const { client } = setup();

    await client.searchIssues({ boardId: BOARD, jql: 'project = KAN' });

    expect(query(requests[0]).get('fields')).toBe(DEFAULT_SEARCH_FIELDS.join(','));
  });

  it('defaults an empty response to no issues and no next page', async () => {
    respond = () => ({ status: 200, body: {} });
    const { client } = setup();
    await expect(client.searchIssues({ boardId: BOARD, jql: 'project = KAN' })).resolves.toEqual({
      issues: [],
      nextPageToken: null,
      isLast: false,
    });
  });

  it('maps a 400 response to JiraClientError', async () => {
    respond = () => ({
      status: 400,
      body: { errorMessages: ['bad jql'], errors: { jql: 'invalid' } },
    });
    const { client } = setup();
    const failure = client.searchIssues({ boardId: BOARD, jql: 'nope' });
    await expect(failure).rejects.toBeInstanceOf(JiraClientError);
    await expect(failure).rejects.toMatchObject({
      status: 400,
      providerError: 'bad jql',
      errorMessages: ['bad jql'],
      fieldErrors: { jql: 'invalid' },
    });
  });
});

describe('JiraGatewayHttpClient getIssue', () => {
  it('reads the issue id, key and current status', async () => {
    respond = () => ({
      status: 200,
      body: {
        id: ISSUE.id,
        key: ISSUE.key,
        fields: { status: ISSUE.fields.status },
      },
    });
    const { client } = setup();

    await expect(client.getIssue({ boardId: BOARD, issueIdOrKey: 'KAN-1' })).resolves.toEqual({
      id: ISSUE.id,
      key: ISSUE.key,
      status: ISSUE.fields.status,
    });
    expect(requests[0].method).toBe('GET');
    expect(requests[0].url).toContain('/issue/KAN-1?fields=status');
  });

  it('maps a missing issue to JiraClientError', async () => {
    respond = () => ({ status: 404, body: { errorMessages: ['Issue does not exist'] } });
    const { client } = setup();

    const failure = client.getIssue({ boardId: BOARD, issueIdOrKey: 'KAN-404' });
    await expect(failure).rejects.toBeInstanceOf(JiraClientError);
    await expect(failure).rejects.toMatchObject({
      status: 404,
      providerError: 'Issue does not exist',
    });
  });

  it('caps the per-request timeout by a shortened caller budget', async () => {
    respond = () => ({
      status: 200,
      body: { id: ISSUE.id, key: ISSUE.key, fields: { status: ISSUE.fields.status } },
    });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 5_000, timeoutMs: 10_000 });

    await client.getIssue({ boardId: BOARD, issueIdOrKey: 'KAN-1', timeBudgetMs: 250 });

    expect(timeoutSpy).toHaveBeenCalledWith(250);
  });

  it('caps a caller budget above the configured budget', async () => {
    respond = () => ({
      status: 200,
      body: { id: ISSUE.id, key: ISSUE.key, fields: { status: ISSUE.fields.status } },
    });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 5_000, timeoutMs: 10_000 });

    await client.getIssue({ boardId: BOARD, issueIdOrKey: 'KAN-1', timeBudgetMs: 60_000 });

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
  });

  it('uses the configured budget when the caller omits the override', async () => {
    respond = () => ({
      status: 200,
      body: { id: ISSUE.id, key: ISSUE.key, fields: { status: ISSUE.fields.status } },
    });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 4_000, timeoutMs: 10_000 });

    await client.getIssue({ boardId: BOARD, issueIdOrKey: 'KAN-1' });

    expect(timeoutSpy).toHaveBeenCalledWith(4_000);
  });

  it('rejects before calling Jira when the caller budget is already exhausted', async () => {
    const { client } = setup({ timeBudgetMs: 5_000 });

    const failure = client.getIssue({ boardId: BOARD, issueIdOrKey: 'KAN-1', timeBudgetMs: 0 });
    await expect(failure).rejects.toBeInstanceOf(JiraTimeBudgetExceededError);
    await expect(failure).rejects.toMatchObject({ timeBudgetMs: 0, attempts: 0 });
    expect(requests).toHaveLength(0);
  });
});

describe('JiraGatewayHttpClient transitions and comments', () => {
  it('lists transitions with filters', async () => {
    respond = () => ({
      status: 200,
      body: {
        transitions: [
          {
            id: '31',
            name: 'Done',
            to: ISSUE.fields.status,
            hasScreen: false,
            isGlobal: true,
            isInitial: false,
            isConditional: false,
            isAvailable: true,
          },
        ],
      },
    });
    const { client } = setup();

    const result = await client.listTransitions({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      expand: 'transitions.fields',
      transitionId: '31',
      includeUnavailableTransitions: true,
    });

    expect(result.transitions).toHaveLength(1);
    expect(requests[0].url).toContain('/issue/KAN-1/transitions?');
    expect(query(requests[0]).get('expand')).toBe('transitions.fields');
    expect(query(requests[0]).get('transitionId')).toBe('31');
    expect(query(requests[0]).get('includeUnavailableTransitions')).toBe('true');
  });

  it('maps a missing issue or transition to JiraClientError', async () => {
    respond = () => ({ status: 404, body: { errorMessages: ['Issue does not exist'] } });
    const { client } = setup();

    const failure = client.listTransitions({ boardId: BOARD, issueIdOrKey: 'KAN-404' });
    await expect(failure).rejects.toBeInstanceOf(JiraClientError);
    await expect(failure).rejects.toMatchObject({
      status: 404,
      providerError: 'Issue does not exist',
    });
  });

  it('returns an empty transition list when no transition is available', async () => {
    respond = () => ({ status: 200, body: { transitions: [] } });
    const { client } = setup();

    await expect(
      client.listTransitions({ boardId: BOARD, issueIdOrKey: 'KAN-1' }),
    ).resolves.toEqual({ transitions: [] });
  });

  it('executes a transition and accepts only 204', async () => {
    respond = () => ({ status: 204 });
    const { client } = setup();

    await client.doTransition({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      transitionId: '31',
      fields: { resolution: { id: '10000' } },
    });

    expect(requests[0].method).toBe('POST');
    expect(requests[0].headers.authorization).toBe('Bearer access-1');
    expect(JSON.parse(requests[0].body)).toEqual({
      transition: { id: '31' },
      fields: { resolution: { id: '10000' } },
    });
  });

  it('rejects a 200 response where the transition endpoint must return 204', async () => {
    respond = () => ({ status: 200, body: { ok: true } });
    const { client } = setup();
    const failure = client.doTransition({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      transitionId: '31',
    });
    await expect(failure).rejects.toBeInstanceOf(JiraClientError);
    await expect(failure).rejects.toMatchObject({
      status: 200,
      providerError: 'unexpected_status',
    });
  });

  it('lists and adds comments', async () => {
    respond = (request) =>
      request.method === 'GET'
        ? {
            status: 200,
            body: { comments: [COMMENT], startAt: 0, maxResults: 50, total: 1 },
          }
        : { status: 201, body: COMMENT };
    const { client } = setup();

    const page = await client.getComments({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      startAt: 0,
      maxResults: 50,
      orderBy: 'created',
      expand: 'renderedBody',
    });
    expect(page).toEqual({ comments: [COMMENT], startAt: 0, maxResults: 50, total: 1 });
    expect(query(requests[0]).get('orderBy')).toBe('created');

    const created = await client.addComment({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      body: plainTextToAdf('hello'),
    });
    expect(created).toEqual(COMMENT);
    expect(requests[1].method).toBe('POST');
    expect(JSON.parse(requests[1].body)).toEqual({ body: plainTextToAdf('hello') });
  });
});

describe('JiraGatewayHttpClient addComment budget', () => {
  function addCommentInput(timeBudgetMs?: number): AddCommentInput {
    return {
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      body: plainTextToAdf('hello'),
      ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
    };
  }

  it('caps the per-request timeout by a shortened caller budget', async () => {
    respond = () => ({ status: 201, body: COMMENT });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 5_000, timeoutMs: 10_000 });

    await client.addComment(addCommentInput(250));

    expect(timeoutSpy).toHaveBeenCalledWith(250);
  });

  it('uses the configured budget when the caller omits the override', async () => {
    respond = () => ({ status: 201, body: COMMENT });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 4_000, timeoutMs: 10_000 });

    await client.addComment(addCommentInput());

    expect(timeoutSpy).toHaveBeenCalledWith(4_000);
  });

  it('caps a caller budget above the configured budget', async () => {
    respond = () => ({ status: 201, body: COMMENT });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 5_000, timeoutMs: 10_000 });

    await client.addComment(addCommentInput(60_000));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
  });

  it('stops before a wait that would exceed the caller budget', async () => {
    respond = () => ({ status: 429, headers: { 'Retry-After': '2' }, body: {} });
    const { client, sleep } = setup({ timeBudgetMs: 5_000 });

    const failure = client.addComment(addCommentInput(1_000));
    await expect(failure).rejects.toBeInstanceOf(JiraTimeBudgetExceededError);
    await expect(failure).rejects.toMatchObject({ timeBudgetMs: 1_000, attempts: 1 });
    expect(sleep).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it('rejects before calling Jira when the caller budget is already exhausted', async () => {
    const { client } = setup({ timeBudgetMs: 5_000 });

    const failure = client.addComment(addCommentInput(0));
    await expect(failure).rejects.toBeInstanceOf(JiraTimeBudgetExceededError);
    await expect(failure).rejects.toMatchObject({ timeBudgetMs: 0, attempts: 0 });
    expect(requests).toHaveLength(0);
  });

  it('does not retry the non-idempotent POST on a server error', async () => {
    respond = () => ({ status: 503, body: {} });
    const { client } = setup();

    const failure = client.addComment(addCommentInput());
    await expect(failure).rejects.toBeInstanceOf(JiraServerError);
    await expect(failure).rejects.toMatchObject({ attempts: 1, maxAttempts: 1 });
    expect(requests).toHaveLength(1);
  });

  it('does not retry the non-idempotent POST after a timeout', async () => {
    const timeout = new Error('timed out');
    timeout.name = 'TimeoutError';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(timeout);
    const { client } = setup();

    await expect(client.addComment(addCommentInput())).rejects.toMatchObject({
      code: 'TIMEOUT',
      attempts: 1,
      maxAttempts: 1,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('JiraGatewayHttpClient webhooks', () => {
  it('registers, lists and refreshes webhooks', async () => {
    respond = (request) => {
      if (request.method === 'POST') {
        return {
          status: 200,
          body: {
            webhookRegistrationResult: [
              { createdWebhookId: 7 },
              { errors: ['jql filter is invalid'] },
            ],
          },
        };
      }
      if (request.method === 'PUT') {
        return { status: 200, body: { expirationDate: '2026-11-01T00:00:00.000Z' } };
      }
      return {
        status: 200,
        body: {
          values: [
            {
              id: 7,
              url: 'https://example.test/hook',
              jqlFilter: 'project = KAN',
              events: ['jira:issue_updated'],
              expirationDate: '2026-11-01T00:00:00.000Z',
            },
          ],
          startAt: 0,
          maxResults: 50,
          total: 1,
          isLast: true,
        },
      };
    };
    const { client } = setup();

    const registered = await client.registerWebhook({
      boardId: BOARD,
      url: 'https://example.test/hook',
      webhooks: [{ events: ['jira:issue_updated'], jqlFilter: 'project = KAN' }],
    });
    expect(registered).toEqual({
      webhookRegistrationResult: [{ createdWebhookId: 7 }, { errors: ['jql filter is invalid'] }],
    });
    expect(JSON.parse(requests[0].body)).toEqual({
      url: 'https://example.test/hook',
      webhooks: [{ events: ['jira:issue_updated'], jqlFilter: 'project = KAN' }],
    });

    const listed = await client.listWebhooks({ boardId: BOARD, startAt: 0, maxResults: 50 });
    expect(listed.total).toBe(1);
    expect(listed.isLast).toBe(true);
    expect(query(requests[1]).get('maxResults')).toBe('50');

    const refreshed = await client.refreshWebhooks({ boardId: BOARD, webhookIds: [7] });
    expect(refreshed.expirationDate).toBe('2026-11-01T00:00:00.000Z');
    expect(requests[2].method).toBe('PUT');
    expect(JSON.parse(requests[2].body)).toEqual({ webhookIds: [7] });

    respond = () => ({ status: 202 });
    await expect(
      client.deleteWebhooks({ boardId: BOARD, webhookIds: [7] }),
    ).resolves.toBeUndefined();
    expect(requests[3].method).toBe('DELETE');
    expect(requests[3].url).toContain('/rest/api/3/webhook');
    expect(JSON.parse(requests[3].body)).toEqual({ webhookIds: [7] });
  });
});

describe('JiraGatewayHttpClient scope preflight', () => {
  const nearExpiry = new Date(BASE_NOW + 30_000);
  const withoutManage = ['read:jira-work', 'write:jira-work', 'offline_access'];
  const withoutWrite = ['read:jira-work', 'manage:jira-webhook', 'offline_access'];
  const withoutRead = ['write:jira-work', 'manage:jira-webhook', 'offline_access'];

  it('rejects all webhook operations without manage:jira-webhook before HTTP or refresh', async () => {
    respond = () => ({ status: 200, body: {} });
    const { client, atlassian } = setup({
      connection: makeConnection({ scopes: withoutManage, expiresAt: nearExpiry }),
    });

    const registered = client.registerWebhook({
      boardId: BOARD,
      url: 'https://example.test/hook',
      webhooks: [{ events: ['jira:issue_updated'], jqlFilter: 'project = KAN' }],
    });
    await expect(registered).rejects.toBeInstanceOf(JiraClientError);
    await expect(registered).rejects.toMatchObject({
      status: 403,
      providerError: 'missing_scope',
    });

    const listed = client.listWebhooks({ boardId: BOARD });
    await expect(listed).rejects.toBeInstanceOf(JiraClientError);
    await expect(listed).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    const refreshed = client.refreshWebhooks({ boardId: BOARD, webhookIds: [7] });
    await expect(refreshed).rejects.toBeInstanceOf(JiraClientError);
    await expect(refreshed).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    expect(requests).toHaveLength(0);
    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('rejects doTransition without write:jira-work before HTTP or refresh', async () => {
    respond = () => ({ status: 204 });
    const { client, atlassian } = setup({
      connection: makeConnection({ scopes: withoutWrite, expiresAt: nearExpiry }),
    });

    const failure = client.doTransition({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      transitionId: '31',
    });
    await expect(failure).rejects.toBeInstanceOf(JiraClientError);
    await expect(failure).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    expect(requests).toHaveLength(0);
    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('rejects addComment without write:jira-work before HTTP or refresh', async () => {
    respond = () => ({ status: 201, body: COMMENT });
    const { client, atlassian } = setup({
      connection: makeConnection({ scopes: withoutWrite, expiresAt: nearExpiry }),
    });

    const failure = client.addComment({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      body: plainTextToAdf('hello'),
    });
    await expect(failure).rejects.toBeInstanceOf(JiraClientError);
    await expect(failure).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    expect(requests).toHaveLength(0);
    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('rejects read operations without read:jira-work before HTTP or refresh', async () => {
    respond = () => ({ status: 200, body: {} });
    const { client, atlassian } = setup({
      connection: makeConnection({ scopes: withoutRead, expiresAt: nearExpiry }),
    });

    const searched = client.searchIssues({ boardId: BOARD, jql: 'project = KAN' });
    await expect(searched).rejects.toBeInstanceOf(JiraClientError);
    await expect(searched).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    const listed = client.listTransitions({ boardId: BOARD, issueIdOrKey: 'KAN-1' });
    await expect(listed).rejects.toBeInstanceOf(JiraClientError);
    await expect(listed).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    const comments = client.getComments({ boardId: BOARD, issueIdOrKey: 'KAN-1' });
    await expect(comments).rejects.toBeInstanceOf(JiraClientError);
    await expect(comments).rejects.toMatchObject({ status: 403, providerError: 'missing_scope' });

    expect(requests).toHaveLength(0);
    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('allows a webhook call when manage:jira-webhook is stored', async () => {
    respond = () => ({
      status: 200,
      body: { values: [], startAt: 0, maxResults: 50, total: 0, isLast: true },
    });
    const { client } = setup();

    await expect(client.listWebhooks({ boardId: BOARD })).resolves.toMatchObject({
      values: [],
      total: 0,
      isLast: true,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('GET');
    expect(requests[0].url).toContain('/webhook');
  });

  it('does not block when the stored scopes are empty', async () => {
    respond = () => ({
      status: 200,
      body: { values: [], startAt: 0, maxResults: 50, total: 0, isLast: true },
    });
    const { client } = setup({ connection: makeConnection({ scopes: [] }) });

    await expect(client.listWebhooks({ boardId: BOARD })).resolves.toMatchObject({ total: 0 });
    expect(requests).toHaveLength(1);
  });
});

describe('JiraGatewayHttpClient token freshness', () => {
  it('proactively refreshes and persists rotated tokens before the request', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const { client, state, atlassian, update } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockResolvedValue(NEW_TOKENS);

    await client.searchIssues({ boardId: BOARD, jql: 'project = KAN' });

    expect(atlassian.refreshAccessToken).toHaveBeenCalledWith('refresh-1');
    expect(state.connection?.accessTokenEnc).toBe('enc(access-2)');
    expect(state.connection?.refreshTokenEnc).toBe('enc(refresh-2)');
    expect(state.connection?.expiresAt).toEqual(new Date(BASE_NOW + HOUR));
    expect(update).toHaveBeenCalled();
    expect(requests[0].headers.authorization).toBe('Bearer access-2');
  });

  it('throws JiraUnauthorizedError for an expired token without a refresh token', async () => {
    const { client, atlassian } = setup({
      connection: makeConnection({
        expiresAt: new Date(BASE_NOW - 1_000),
        refreshTokenEnc: null,
      }),
    });

    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraUnauthorizedError,
    );
    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('uses a still-valid token when no refresh token exists', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const { client, atlassian } = setup({
      connection: makeConnection({
        expiresAt: new Date(BASE_NOW + 10 * 60_000),
        refreshTokenEnc: null,
      }),
    });

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
    expect(requests[0].headers.authorization).toBe('Bearer access-1');
  });

  it('does not refresh when a concurrent refresh already extended the expiry', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const connection = makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) });
    const { client, atlassian, findOne } = setup({ connection });
    findOne.mockReset();
    findOne
      .mockResolvedValueOnce({ ...connection })
      .mockResolvedValueOnce({ ...connection, expiresAt: new Date(BASE_NOW + HOUR) });

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
    expect(requests[0].headers.authorization).toBe('Bearer access-1');
  });

  it('returns a token refreshed by another caller during the repository re-read', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const connection = makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) });
    const { client, atlassian, findOne } = setup({ connection });
    findOne.mockReset();
    findOne
      .mockResolvedValueOnce({ ...connection })
      .mockResolvedValueOnce({ ...connection, accessTokenEnc: 'enc(access-2)' });

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
    expect(requests[0].headers.authorization).toBe('Bearer access-2');
  });

  it('refreshes after a 401 even when the expiry is in the future', async () => {
    respond = (request) =>
      request.headers.authorization === 'Bearer access-2'
        ? { status: 200, body: { issues: [] } }
        : { status: 401, body: {} };
    const { client, atlassian, state } = setup();
    atlassian.refreshAccessToken.mockResolvedValue(NEW_TOKENS);

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(atlassian.refreshAccessToken).toHaveBeenCalledWith('refresh-1');
    expect(requests).toHaveLength(2);
    expect(requests[1].headers.authorization).toBe('Bearer access-2');
    expect(state.connection?.accessTokenEnc).toBe('enc(access-2)');
    expect(state.connection?.refreshTokenEnc).toBe('enc(refresh-2)');
  });

  it('reuses a token refreshed by another caller instead of refreshing again', async () => {
    const { client, state, atlassian } = setup();
    respond = (request) => {
      if (request.headers.authorization === 'Bearer access-1') {
        if (state.connection !== null) {
          state.connection.accessTokenEnc = 'enc(access-2)';
        }
        return { status: 401, body: {} };
      }
      return { status: 200, body: { issues: [] } };
    };

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(atlassian.refreshAccessToken).not.toHaveBeenCalled();
    expect(requests[1].headers.authorization).toBe('Bearer access-2');
  });

  it('single-flights concurrent refreshes and removes the in-flight entry', async () => {
    respond = (request) =>
      request.headers.authorization === 'Bearer access-2'
        ? { status: 200, body: { issues: [] } }
        : { status: 401, body: {} };
    const { client, atlassian } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    let resolveRefresh: ((tokens: AtlassianTokens) => void) | undefined;
    atlassian.refreshAccessToken.mockImplementation(
      () =>
        new Promise<AtlassianTokens>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    const first = client.searchIssues({ boardId: BOARD, jql: 'x' });
    const second = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(atlassian.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(resolveRefresh).toBeDefined();
    resolveRefresh?.(NEW_TOKENS);
    await Promise.all([first, second]);

    const inFlight = (client as unknown as { refreshInFlight: Map<string, Promise<string>> })
      .refreshInFlight;
    expect(inFlight.size).toBe(0);
    expect(requests).toHaveLength(2);
  });

  it('single-flights concurrent 401 refreshes', async () => {
    respond = (request) =>
      request.headers.authorization === 'Bearer access-2'
        ? { status: 200, body: { issues: [] } }
        : { status: 401, body: {} };
    const { client, atlassian } = setup();
    let resolveRefresh: ((tokens: AtlassianTokens) => void) | undefined;
    atlassian.refreshAccessToken.mockImplementation(
      () =>
        new Promise<AtlassianTokens>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    const first = client.searchIssues({ boardId: BOARD, jql: 'x' });
    const second = client.searchIssues({ boardId: BOARD, jql: 'x' });
    while (requests.length < 2) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(atlassian.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(resolveRefresh).toBeDefined();
    resolveRefresh?.(NEW_TOKENS);
    await Promise.all([first, second]);

    expect(requests).toHaveLength(4);
    expect(requests.slice(2).map((request) => request.headers.authorization)).toEqual([
      'Bearer access-2',
      'Bearer access-2',
    ]);
  });

  it('throws JiraUnauthorizedError when the connection is missing', async () => {
    const { client } = setup({ connection: null });
    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraUnauthorizedError,
    );
  });
});

describe('JiraGatewayHttpClient refresh failures', () => {
  it('conditionally clears refreshTokenEnc on invalid_grant', async () => {
    const { client, state, atlassian, update } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockRejectedValue(
      new AtlassianRejectedError('invalid_grant', 403),
    );

    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraUnauthorizedError,
    );

    expect(update).toHaveBeenCalledWith(
      { boardId: BOARD, refreshTokenEnc: 'enc(refresh-1)' },
      { refreshTokenEnc: null },
    );
    expect(state.connection?.refreshTokenEnc).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('does not overwrite a concurrent reconnect when marking invalid_grant', async () => {
    const { client, state, atlassian } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockImplementation(() => {
      if (state.connection !== null) {
        state.connection.refreshTokenEnc = 'enc(refresh-new)';
      }
      return Promise.reject(new AtlassianRejectedError('invalid_grant', 403));
    });

    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraUnauthorizedError,
    );
    expect(state.connection?.refreshTokenEnc).toBe('enc(refresh-new)');
  });

  it('surfaces a 5xx refresh failure as JiraServerError without clearing tokens', async () => {
    const { client, state, atlassian, update } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockRejectedValue(new AtlassianUnavailableError('HTTP 503'));

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraServerError);
    await expect(failure).rejects.toMatchObject({ status: 503, attempts: 1, maxAttempts: 1 });

    expect(state.connection?.refreshTokenEnc).toBe('enc(refresh-1)');
    expect(update.mock.calls.filter(([, patch]) => patch.refreshTokenEnc === null)).toHaveLength(0);
  });

  it('surfaces a refresh timeout as JiraTimeoutError without clearing tokens', async () => {
    const { client, state, atlassian } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockRejectedValue(new AtlassianUnavailableError('TimeoutError'));

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraTimeoutError);
    await expect(failure).rejects.toMatchObject({ attempts: 1, maxAttempts: 1 });
    expect(state.connection?.refreshTokenEnc).toBe('enc(refresh-1)');
  });

  it('does not clear tokens for a non-invalid_grant rejection', async () => {
    const { client, state, atlassian } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockRejectedValue(
      new AtlassianRejectedError('invalid_client', 401),
    );

    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraUnauthorizedError,
    );
    expect(state.connection?.refreshTokenEnc).toBe('enc(refresh-1)');
  });
});

describe('JiraGatewayHttpClient persistence', () => {
  it('retries a failed token persistence once', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const { client, atlassian, update, state } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockResolvedValue(NEW_TOKENS);
    update.mockRejectedValueOnce(new Error('database unavailable'));

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(update).toHaveBeenCalledTimes(2);
    expect(state.connection?.accessTokenEnc).toBe('enc(access-2)');
    expect(requests[0].headers.authorization).toBe('Bearer access-2');
  });

  it('preserves a reconnect during refresh and uses the newer stored token', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const { client, state, atlassian, update } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockImplementation(() => {
      if (state.connection !== null) {
        state.connection.accessTokenEnc = 'enc(reconnect-access)';
        state.connection.refreshTokenEnc = 'enc(reconnect-refresh)';
        state.connection.expiresAt = new Date(BASE_NOW + 2 * HOUR);
      }
      return Promise.resolve(NEW_TOKENS);
    });

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      { boardId: BOARD, refreshTokenEnc: 'enc(refresh-1)' },
      expect.objectContaining({
        accessTokenEnc: 'enc(access-2)',
        refreshTokenEnc: 'enc(refresh-2)',
      }),
    );
    expect(state.connection?.accessTokenEnc).toBe('enc(reconnect-access)');
    expect(state.connection?.refreshTokenEnc).toBe('enc(reconnect-refresh)');
    expect(requests[0].headers.authorization).toBe('Bearer reconnect-access');
  });

  it('throws JiraPersistenceError after both persistence attempts fail', async () => {
    const { client, atlassian, update } = setup({
      connection: makeConnection({ expiresAt: new Date(BASE_NOW + 30_000) }),
    });
    atlassian.refreshAccessToken.mockResolvedValue(NEW_TOKENS);
    update.mockRejectedValue(new Error('database unavailable'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraPersistenceError);
    await expect(failure).rejects.toMatchObject({ attempts: 2, maxAttempts: 2 });
    expect(requests).toHaveLength(0);

    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain('access-2');
    expect(logged).not.toContain('refresh-2');
  });
});

describe('JiraGatewayHttpClient retries', () => {
  it('honours a numeric Retry-After and retries once', async () => {
    let calls = 0;
    respond = () => {
      calls += 1;
      return calls === 1
        ? { status: 429, headers: { 'Retry-After': '2' }, body: {} }
        : { status: 200, body: { issues: [] } };
    };
    const { client, sleep } = setup();

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(sleep).toHaveBeenCalledWith(2_000);
    expect(requests).toHaveLength(2);
  });

  it('honours an HTTP-date Retry-After', async () => {
    let calls = 0;
    respond = () => {
      calls += 1;
      return calls === 1
        ? {
            status: 429,
            headers: { 'Retry-After': new Date(BASE_NOW + 30_000).toUTCString() },
            body: {},
          }
        : { status: 200, body: { issues: [] } };
    };
    const { client, sleep } = setup();

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(sleep).toHaveBeenCalledWith(30_000);
    expect(requests).toHaveLength(2);
  });

  it('throws immediately for a Retry-After above 60 seconds', async () => {
    respond = () => ({ status: 429, headers: { 'Retry-After': '61' }, body: {} });
    const { client, sleep } = setup();

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraRateLimitedError);
    await expect(failure).rejects.toMatchObject({ retryAfterSeconds: 61 });
    expect(sleep).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it('throws immediately when Retry-After is missing', async () => {
    respond = () => ({ status: 429, body: {} });
    const { client } = setup();
    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraRateLimitedError,
    );
  });

  it('throws immediately when Retry-After is not a number or date', async () => {
    respond = () => ({ status: 429, headers: { 'Retry-After': 'soon' }, body: {} });
    const { client, sleep } = setup();

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraRateLimitedError);
    await expect(failure).rejects.toMatchObject({ retryAfterSeconds: null });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('throws on a second 429 after one retry', async () => {
    respond = () => ({ status: 429, headers: { 'Retry-After': '5' }, body: {} });
    const { client, sleep } = setup();

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraRateLimitedError);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
  });

  it('retries GET 5xx three times with exponential backoff and jitter', async () => {
    respond = () => ({ status: 500, body: {} });
    const { client, sleep } = setup();

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraServerError);
    await expect(failure).rejects.toMatchObject({ status: 500, attempts: 3, maxAttempts: 3 });
    expect(requests).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[1_000], [2_000]]);
  });

  it('does not retry a POST 5xx', async () => {
    respond = () => ({ status: 503, body: {} });
    const { client } = setup();

    const failure = client.doTransition({
      boardId: BOARD,
      issueIdOrKey: 'KAN-1',
      transitionId: '31',
    });
    await expect(failure).rejects.toBeInstanceOf(JiraServerError);
    await expect(failure).rejects.toMatchObject({ attempts: 1, maxAttempts: 1 });
    expect(requests).toHaveLength(1);
  });

  it('retries a timed-out GET twice, but a timed-out POST never', async () => {
    const timeout = new Error('timed out');
    timeout.name = 'TimeoutError';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(timeout);
    const { client } = setup();

    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toMatchObject({
      code: 'TIMEOUT',
      attempts: 2,
      maxAttempts: 2,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fetchSpy.mockClear();
    await expect(
      client.doTransition({ boardId: BOARD, issueIdOrKey: 'KAN-1', transitionId: '31' }),
    ).rejects.toMatchObject({ code: 'TIMEOUT', attempts: 1, maxAttempts: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('retries connection-phase network errors and does not retry others for POST', async () => {
    const network = (code: string) =>
      Object.assign(new TypeError('fetch failed'), { cause: { code } });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const { client } = setup();

    fetchSpy.mockRejectedValue(network('ECONNREFUSED'));
    await expect(
      client.doTransition({ boardId: BOARD, issueIdOrKey: 'KAN-1', transitionId: '31' }),
    ).rejects.toMatchObject({ status: 503, attempts: 2, maxAttempts: 2 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fetchSpy.mockClear();
    fetchSpy.mockRejectedValue(network('ECONNRESET'));
    await expect(
      client.doTransition({ boardId: BOARD, issueIdOrKey: 'KAN-1', transitionId: '31' }),
    ).rejects.toMatchObject({ status: 503, attempts: 1, maxAttempts: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockClear();
    fetchSpy.mockRejectedValue(network('ECONNREFUSED'));
    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toMatchObject({
      status: 503,
      attempts: 3,
      maxAttempts: 3,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('caps the per-request timeout by the remaining call budget', async () => {
    respond = () => ({ status: 200, body: { issues: [] } });
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    const { client } = setup({ timeBudgetMs: 5_000, timeoutMs: 10_000 });

    await client.searchIssues({ boardId: BOARD, jql: 'x' });

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
  });

  it('stops before a wait that would exceed the call budget', async () => {
    respond = () => ({ status: 500, body: {} });
    const { client, sleep } = setup({ timeBudgetMs: 2_500 });

    const failure = client.searchIssues({ boardId: BOARD, jql: 'x' });
    await expect(failure).rejects.toBeInstanceOf(JiraTimeBudgetExceededError);
    await expect(failure).rejects.toMatchObject({ timeBudgetMs: 2_500, attempts: 2 });
    expect(requests).toHaveLength(2);
    expect(sleep.mock.calls).toEqual([[1_000]]);
  });

  it('stops before sleeping when Retry-After would exceed the budget', async () => {
    respond = () => ({ status: 429, headers: { 'Retry-After': '2' }, body: {} });
    const { client, sleep } = setup({ timeBudgetMs: 1_000 });

    await expect(client.searchIssues({ boardId: BOARD, jql: 'x' })).rejects.toBeInstanceOf(
      JiraTimeBudgetExceededError,
    );
    expect(sleep).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });
});

describe('JiraGatewayHttpClient.listProjects', () => {
  const project = (id: string, key: string, name: string) => ({
    id,
    key,
    name,
    self: `https://jira/project/${id}`,
    projectTypeKey: 'software',
  });

  it('follows the offset pagination until isLast and returns id, key and name', async () => {
    respond = (request) =>
      query(request).get('startAt') === '0'
        ? {
            status: 200,
            body: {
              startAt: 0,
              maxResults: 2,
              isLast: false,
              values: [project('1', 'KAN', 'Kanban'), project('2', 'OPS', 'Ops')],
            },
          }
        : {
            status: 200,
            body: { startAt: 2, maxResults: 2, isLast: true, values: [project('3', 'WEB', 'Web')] },
          };
    const { client } = setup();

    const result = await client.listProjects({ boardId: BOARD });

    expect(result).toEqual([
      { id: '1', key: 'KAN', name: 'Kanban' },
      { id: '2', key: 'OPS', name: 'Ops' },
      { id: '3', key: 'WEB', name: 'Web' },
    ]);
    expect(requests.map((r) => r.url.split('?')[0])).toEqual([
      `/ex/jira/${CLOUD}/rest/api/3/project/search`,
      `/ex/jira/${CLOUD}/rest/api/3/project/search`,
    ]);
    expect(requests.map((r) => query(r).get('startAt'))).toEqual(['0', '2']);
    expect(query(requests[0]).get('maxResults')).toBe('50');
  });

  it('stops on an empty page even when isLast is false', async () => {
    respond = () => ({ status: 200, body: { isLast: false, values: [] } });
    const { client } = setup();

    await expect(client.listProjects({ boardId: BOARD })).resolves.toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it('rejects without read:jira-work before calling Jira', async () => {
    respond = () => ({ status: 200, body: { isLast: true, values: [] } });
    const { client } = setup({ connection: makeConnection({ scopes: ['write:jira-work'] }) });

    await expect(client.listProjects({ boardId: BOARD })).rejects.toMatchObject({
      status: 403,
      providerError: 'missing_scope',
    });
    expect(requests).toHaveLength(0);
  });
});

describe('JiraGatewayHttpClient.listProjectStatuses', () => {
  const status = (id: string, name: string, key: string) => ({
    id,
    name,
    statusCategory: { id: 1, key, name: key },
  });

  it('returns each status once across issue types', async () => {
    respond = () => ({
      status: 200,
      body: [
        {
          id: 't1',
          name: 'Task',
          statuses: [status('1', 'To Do', 'new'), status('3', 'Done', 'done')],
        },
        {
          id: 't2',
          name: 'Bug',
          statuses: [status('1', 'To Do', 'new'), status('2', 'In Progress', 'indeterminate')],
        },
      ],
    });
    const { client } = setup();

    const result = await client.listProjectStatuses({ boardId: BOARD, projectKey: 'KAN' });

    expect(result.map((s) => s.name)).toEqual(['To Do', 'Done', 'In Progress']);
    expect(requests[0].url).toBe(`/ex/jira/${CLOUD}/rest/api/3/project/KAN/statuses`);
  });

  it('reports an unknown project as a 404 client error', async () => {
    respond = () => ({
      status: 404,
      body: { errorMessages: ["No project could be found with key 'NOPE'."] },
    });
    const { client } = setup();

    await expect(
      client.listProjectStatuses({ boardId: BOARD, projectKey: 'NOPE' }),
    ).rejects.toMatchObject({ code: 'CLIENT_ERROR', status: 404 });
  });
});
