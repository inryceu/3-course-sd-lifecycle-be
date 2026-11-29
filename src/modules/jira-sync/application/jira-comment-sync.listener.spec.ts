import { CommentSnapshot, DomainEventOf } from '../../../common/events/domain-events';
import { JiraCommentSyncListener } from './jira-comment-sync.listener';

function makeEvent(origin: 'user' | 'jira'): DomainEventOf<'card.commented'> {
  const payload: CommentSnapshot = {
    id: 'comment-1',
    cardId: 'card-1',
    authorId: 'user-1',
    text: 'Looks good',
    syncedToJira: false,
    createdAt: '2026-10-01T10:00:00.000Z',
  };
  return {
    type: 'card.commented',
    boardId: 'board-1',
    actorId: 'user-1',
    origin,
    occurredAt: new Date().toISOString(),
    payload,
  };
}

describe('JiraCommentSyncListener', () => {
  it('wakes the outbox worker for a user comment', () => {
    const worker = { kick: jest.fn() };
    new JiraCommentSyncListener(worker as never).onCardCommented(makeEvent('user'));
    expect(worker.kick).toHaveBeenCalledTimes(1);
  });

  it('ignores Jira-originated comments', () => {
    const worker = { kick: jest.fn() };
    new JiraCommentSyncListener(worker as never).onCardCommented(makeEvent('jira'));
    expect(worker.kick).not.toHaveBeenCalled();
  });
});
