import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { DomainEventOf } from '../../../common/events/domain-events';
import { OutboxWorker } from '../../../common/outbox/outbox.worker';

/** Wakes the outbox worker after a committed user comment; the mirror itself is an outbox row. */
@Injectable()
export class JiraCommentSyncListener {
  constructor(private readonly worker: OutboxWorker) {}

  @OnEvent('card.commented')
  onCardCommented(event: DomainEventOf<'card.commented'>): void {
    if (event.origin !== 'user') return;
    this.worker.kick();
  }
}
