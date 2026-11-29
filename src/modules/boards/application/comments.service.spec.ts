import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { EventPublisher } from '../../../common/events';
import { BoardRole } from '../domain/board-role';
import { BoardEntity } from '../infrastructure/persistence/board.entity';
import { CardEntity } from '../infrastructure/persistence/card.entity';
import { CommentEntity } from '../infrastructure/persistence/comment.entity';
import { BoardAccessService } from './board-access.service';
import { CommentsService } from './comments.service';

const events = (): EventPublisher & { publish: jest.Mock } => ({ publish: jest.fn() });

const access = (role: BoardRole | null) =>
  ({
    requireEditor: jest.fn().mockResolvedValue(role),
    requireMember: jest.fn().mockResolvedValue(role),
    getRole: jest.fn().mockResolvedValue(role),
  }) as unknown as BoardAccessService;

const repo = <T extends object>(methods: Record<string, unknown>) =>
  methods as unknown as Repository<T>;

const board = { id: 'b1', title: 'B', createdAt: new Date(), updatedAt: new Date() };
const boards = repo<BoardEntity>({ findOneOrFail: jest.fn().mockResolvedValue(board) });

describe('CommentsService', () => {
  it('creates a comment and publishes card.commented', async () => {
    const publisher = events();
    const cards = repo<CardEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'c1', boardId: 'b1' }),
    });
    const comments = repo<CommentEntity>({
      create: jest.fn().mockReturnValue({ id: 'cm1', text: 'Hi', createdAt: new Date() }),
      save: jest.fn().mockResolvedValue({ id: 'cm1', text: 'Hi', createdAt: new Date() }),
    });

    const service = new CommentsService(
      comments,
      cards,
      boards,
      access(BoardRole.MEMBER),
      publisher,
      undefined as never,
      undefined as never,
    );
    const result = await service.create('u1', 'c1', 'Hi');

    expect(result.id).toBe('cm1');
    expect(publisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'card.commented', origin: 'user' }),
    );
  });

  describe('Jira-linked card (KAN-69)', () => {
    const linked = (jiraProjectKey: string | null) => {
      const saved = {
        id: 'cm1',
        cardId: 'c1',
        authorId: 'u1',
        text: 'Hi',
        syncedToJira: false,
        createdAt: new Date(),
      };
      const manager = {
        save: jest.fn().mockResolvedValue(saved),
        findOne: jest.fn().mockResolvedValue({ id: 'b1', jiraProjectKey }),
      };
      const dataSource = {
        transaction: jest.fn((work: (m: typeof manager) => unknown) => work(manager)),
      };
      const outbox = { enqueue: jest.fn().mockResolvedValue({ id: 'o1', coalesced: false }) };
      const service = new CommentsService(
        repo<CommentEntity>({ create: jest.fn().mockReturnValue(saved), save: jest.fn() }),
        repo<CardEntity>({
          findOne: jest.fn().mockResolvedValue({ id: 'c1', boardId: 'b1', jiraIssueKey: 'KAN-1' }),
        }),
        boards,
        access(BoardRole.MEMBER),
        events(),
        dataSource as never,
        outbox as never,
      );
      return { service, manager, outbox };
    };

    it('writes the comment and its ADD_COMMENT outbox row in one transaction', async () => {
      const { service, manager, outbox } = linked('KAN');
      await service.create('u1', 'c1', 'Hi');
      expect(manager.save).toHaveBeenCalled();
      expect(outbox.enqueue).toHaveBeenCalledWith(manager, {
        operation: 'ADD_COMMENT',
        boardId: 'b1',
        cardId: 'c1',
        actorId: 'u1',
        payload: expect.objectContaining({
          commentId: 'cm1',
          jiraIssueKey: 'KAN-1',
          authorId: 'u1',
          text: 'Hi',
        }),
      });
    });

    it('does not queue a mirror when the board is not linked to a Jira project', async () => {
      const { service, outbox } = linked(null);
      await service.create('u1', 'c1', 'Hi');
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });
  });

  it('allows the author to delete their comment and publishes board.updated with the board', async () => {
    const publisher = events();
    const cards = repo<CardEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'c1', boardId: 'b1' }),
    });
    const comments = repo<CommentEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'cm1', authorId: 'u1' }),
      remove: jest.fn().mockResolvedValue(undefined),
    });

    const service = new CommentsService(
      comments,
      cards,
      boards,
      access(BoardRole.MEMBER),
      publisher,
      undefined as never,
      undefined as never,
    );
    await expect(service.delete('u1', 'c1', 'cm1')).resolves.toBeUndefined();
    expect(publisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'board.updated',
        payload: { board: expect.objectContaining({ id: 'b1', title: 'B' }) },
      }),
    );
  });

  it('prevents non-authors from deleting a comment if not admin', async () => {
    const cards = repo<CardEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'c1', boardId: 'b1' }),
    });
    const comments = repo<CommentEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'cm1', authorId: 'u2' }),
    });

    const service = new CommentsService(
      comments,
      cards,
      boards,
      access(BoardRole.MEMBER),
      events(),
      undefined as never,
      undefined as never,
    );
    await expect(service.delete('u1', 'c1', 'cm1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws NotFoundException if the user is not a member of the board', async () => {
    const cards = repo<CardEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'c1', boardId: 'b1' }),
    });
    const comments = repo<CommentEntity>({
      findOne: jest.fn().mockResolvedValue({ id: 'cm1', authorId: 'u1' }),
    });
    const accessMock = access(null);
    accessMock.requireMember = jest.fn().mockRejectedValue(new NotFoundException());

    const service = new CommentsService(
      comments,
      cards,
      boards,
      accessMock,
      events(),
      undefined as never,
      undefined as never,
    );
    await expect(service.delete('u1', 'c1', 'cm1')).rejects.toBeInstanceOf(NotFoundException);
    expect(accessMock.requireMember).toHaveBeenCalledWith('u1', 'b1');
  });
});
