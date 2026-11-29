import { createHmac } from 'crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { OutboxClock } from '@common/outbox/outbox.config';
import { SyncOutboxEntity } from '@common/outbox/infrastructure/persistence/sync-outbox.entity';
import { JiraStatus, JiraStub, JiraTransition } from './jira-stub';
import { bearer, PREFIX, TestUser } from '../../../helpers';

/** Shared fixtures of the jira-sync component suites. */

export const STUB_SITE = 'https://stub.atlassian.net';

export function makeStatus(id: string, name: string, key: string): JiraStatus {
  return {
    id,
    name,
    statusCategory: { id: key === 'done' ? 3 : key === 'indeterminate' ? 2 : 1, key, name: key },
  };
}

export const TODO = makeStatus('1', 'To Do', 'new');
export const DOING = makeStatus('3', 'In Progress', 'indeterminate');
export const DONE = makeStatus('9', 'Done', 'done');
export const ALL_STATUSES = [TODO, DOING, DONE];

export function makeTransition(to: JiraStatus): JiraTransition {
  return {
    id: `${to.id}1`,
    name: `To ${to.name}`,
    to,
    hasScreen: false,
    isGlobal: true,
    isInitial: false,
    isConditional: false,
    isAvailable: true,
  };
}

/** Clock the tests move by hand; injected as `OUTBOX_CLOCK`. */
export class MutableClock implements OutboxClock {
  private current: Date;

  constructor(start: Date = new Date()) {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  /** Back to the real time; call before each test so a leftover jump cannot leak into the next. */
  reset(): void {
    this.current = new Date();
  }
}

export interface WebhookPayload {
  webhookEvent: string;
  timestamp: number;
  issue: {
    id: string;
    self: string;
    key: string;
    fields: { status: JiraStatus };
  };
  changelog: {
    id: string;
    items: Array<Record<string, string>>;
  };
}

export function buildStatusPayload(input: {
  site: string;
  issueKey: string;
  issueId: string;
  status: JiraStatus;
  timestamp: number;
  changelogId: string;
}): WebhookPayload {
  const { site, issueKey, issueId, status, timestamp, changelogId } = input;
  return {
    webhookEvent: 'jira:issue_updated',
    timestamp,
    issue: {
      id: issueId,
      self: `${site}/rest/api/2/issue/${issueId}`,
      key: issueKey,
      fields: { status },
    },
    changelog: {
      id: changelogId,
      items: [
        {
          field: 'status',
          fieldtype: 'jira',
          from: TODO.id,
          fromString: TODO.name,
          to: status.id,
          toString: status.name,
        },
      ],
    },
  };
}

export function signWebhook(raw: string): string {
  const secret = process.env.WEBHOOK_SECRET ?? '';
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
}

/** POSTs a signed webhook delivery (raw body, as Jira sends it). */
export function deliverWebhook(
  server: Parameters<typeof request>[0],
  payload: WebhookPayload,
  signature?: string,
) {
  const raw = JSON.stringify(payload);
  return request(server)
    .post(`${PREFIX}/jira/webhook`)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature', signature ?? signWebhook(raw))
    .send(raw);
}

type Server = Parameters<typeof request>[0];

/** `PATCH /cards/:id/move` to position 0 of `columnId`. */
export function moveCard(server: Server, user: TestUser, cardId: string, columnId: string) {
  return request(server)
    .patch(`${PREFIX}/cards/${cardId}/move`)
    .set(bearer(user))
    .send({ columnId, position: 0 })
    .expect(200);
}

export function outboxRows(dataSource: DataSource, boardId: string) {
  return dataSource
    .getRepository(SyncOutboxEntity)
    .find({ where: { boardId }, order: { sequence: 'ASC' } });
}

export function transitionPosts(stub: JiraStub) {
  return stub.findCalls((c) => c.method === 'POST' && c.path.endsWith('/transitions'));
}
