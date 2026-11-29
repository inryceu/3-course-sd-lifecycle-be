import {
  Logger,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { EVENT_PUBLISHER, EventPublisher, createEvent } from '../../../common/events';
import { AUTH_FACADE, AuthFacade } from '../../auth';
import { BoardRole } from '../domain/board-role';
import { BoardMembershipEntity } from '../infrastructure/persistence/board-membership.entity';
import { BoardEntity } from '../infrastructure/persistence/board.entity';
import { CardEntity } from '../infrastructure/persistence/card.entity';
import { BoardAccessService } from './board-access.service';
import { toBoardSnapshot } from './board-events';
import { NotificationsService } from './notifications.service';

export interface MemberView {
  boardId: string;
  userId: string;
  email: string;
  displayName: string;
  role: BoardRole;
  invitedAt: string;
}

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(BoardMembershipEntity)
    private readonly memberships: Repository<BoardMembershipEntity>,
    private readonly access: BoardAccessService,
    @Inject(AUTH_FACADE) private readonly auth: AuthFacade,
    @Inject(EVENT_PUBLISHER) private readonly events: EventPublisher,
    private readonly notifications: NotificationsService,
  ) {}

  async list(userId: string, boardId: string): Promise<MemberView[]> {
    await this.access.requireMember(userId, boardId);
    const members = await this.memberships.find({
      where: { boardId },
      order: { createdAt: 'ASC' },
    });

    return Promise.all(
      members.map(async (m) => {
        const user = await this.auth.getUserById(m.userId);
        return {
          boardId: m.boardId,
          userId: m.userId,
          email: user?.email ?? 'Unknown',
          displayName: user?.displayName ?? 'Unknown',
          role: m.role,
          invitedAt: m.invitedAt.toISOString(),
        };
      }),
    );
  }

  async invite(
    actorId: string,
    boardId: string,
    email: string,
    role: BoardRole,
  ): Promise<MemberView> {
    await this.access.requireAdmin(actorId, boardId);

    const targetUser = await this.auth.getUserByEmail(email);
    if (!targetUser) {
      throw new BadRequestException('User with this email not found');
    }

    const existing = await this.memberships.findOne({ where: { boardId, userId: targetUser.id } });
    if (existing) {
      throw new ConflictException('User is already a member of this board');
    }

    let saved: BoardMembershipEntity;
    try {
      saved = await this.memberships.save(
        this.memberships.create({
          boardId,
          userId: targetUser.id,
          role,
        }),
      );
    } catch (error) {
      // A concurrent identical invite passed the check above; the unique index decides.
      if (isUniqueViolation(error)) {
        throw new ConflictException('User is already a member of this board');
      }
      throw error;
    }

    // Tells the invitee (bell + `notification.created` on `user:{id}`) so the board shows up.
    const board = await this.dataSource.getRepository(BoardEntity).findOneBy({ id: boardId });
    // The membership is committed; a failed notification must not turn the invite into an error.
    try {
      await this.notifications.notifyUser(targetUser.id, boardId, 'board.invited', {
        boardId,
        boardTitle: board?.title ?? '',
        role: saved.role,
        invitedBy: actorId,
      });
    } catch (error) {
      this.logger.warn(`board.invited notification failed for board ${boardId}: ${String(error)}`);
    }

    return {
      boardId: saved.boardId,
      userId: saved.userId,
      email: targetUser.email,
      displayName: targetUser.displayName,
      role: saved.role,
      invitedAt: saved.invitedAt.toISOString(),
    };
  }

  async updateRole(
    actorId: string,
    boardId: string,
    targetUserId: string,
    role: BoardRole,
  ): Promise<MemberView> {
    return this.dataSource.transaction(async (manager) => {
      await manager
        .createQueryBuilder(BoardEntity, 'b')
        .setLock('pessimistic_write')
        .where('b.id = :boardId', { boardId })
        .getOne();
      // Checked under the board lock, so an Admin demoted meanwhile cannot finish the change.
      await this.access.requireAdmin(actorId, boardId, manager);

      const membership = await manager.findOne(BoardMembershipEntity, {
        where: { boardId, userId: targetUserId },
      });
      if (!membership) {
        throw new NotFoundException('Member not found');
      }

      if (membership.role === BoardRole.ADMIN && role !== BoardRole.ADMIN) {
        const adminCount = await manager.count(BoardMembershipEntity, {
          where: { boardId, role: BoardRole.ADMIN },
        });
        if (adminCount <= 1) {
          throw new ConflictException('Cannot remove or demote the last admin of the board');
        }
      }

      membership.role = role;
      const saved = await manager.save(membership);

      const user = await this.auth.getUserById(saved.userId);
      return {
        boardId: saved.boardId,
        userId: saved.userId,
        email: user?.email ?? 'Unknown',
        displayName: user?.displayName ?? 'Unknown',
        role: saved.role,
        invitedAt: saved.invitedAt.toISOString(),
      };
    });
  }

  async remove(actorId: string, boardId: string, targetUserId: string): Promise<void> {
    const unassigned = await this.dataSource.transaction(async (manager) => {
      const board = await manager
        .createQueryBuilder(BoardEntity, 'b')
        .setLock('pessimistic_write')
        .where('b.id = :boardId', { boardId })
        .getOne();
      // Checked under the board lock, so an Admin demoted meanwhile cannot finish the removal.
      await this.access.requireAdmin(actorId, boardId, manager);

      const membership = await manager.findOne(BoardMembershipEntity, {
        where: { boardId, userId: targetUserId },
      });
      if (!membership) {
        throw new NotFoundException('Member not found');
      }

      if (membership.role === BoardRole.ADMIN) {
        const adminCount = await manager.count(BoardMembershipEntity, {
          where: { boardId, role: BoardRole.ADMIN },
        });
        if (adminCount <= 1) {
          throw new ConflictException('Cannot remove or demote the last admin of the board');
        }
      }

      await manager.remove(membership);
      // A former member keeps no assignments (and so no deadline reminders) on the board.
      const { affected } = await manager.update(
        CardEntity,
        { boardId, assigneeId: targetUserId },
        { assigneeId: null, reminderSentAt: null },
      );
      return affected && board ? board : null;
    });

    // Lets realtime evict the user's sockets from the board room.
    await this.events.publish(
      createEvent('member.removed', { boardId, actorId, payload: { userId: targetUserId } }),
    );
    if (unassigned) {
      // Cards lost their assignee: clients refetch the board.
      await this.events.publish(
        createEvent('board.updated', {
          boardId,
          actorId,
          payload: { board: toBoardSnapshot(unassigned) },
        }),
      );
    }
  }
}

/** Postgres `unique_violation`. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === '23505'
  );
}
