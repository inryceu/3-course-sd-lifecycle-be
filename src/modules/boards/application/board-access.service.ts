import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { BoardAccess } from '../../../common/ports';
import { BoardRole, roleCanEdit, roleCanManage } from '../domain/board-role';
import { BoardMembershipEntity } from '../infrastructure/persistence/board-membership.entity';

const NOT_FOUND = 'Board not found';

@Injectable()
export class BoardAccessService implements BoardAccess {
  constructor(
    @InjectRepository(BoardMembershipEntity)
    private readonly memberships: Repository<BoardMembershipEntity>,
  ) {}

  /** `manager` reads inside the caller's transaction (e.g. after it locked the board). */
  async getRole(
    userId: string,
    boardId: string,
    manager?: EntityManager,
  ): Promise<BoardRole | null> {
    const repository = manager?.getRepository(BoardMembershipEntity) ?? this.memberships;
    const membership = await repository.findOne({ where: { boardId, userId } });
    return membership?.role ?? null;
  }

  async canView(userId: string, boardId: string): Promise<boolean> {
    return (await this.getRole(userId, boardId)) !== null;
  }

  async requireMember(
    userId: string,
    boardId: string,
    manager?: EntityManager,
  ): Promise<BoardRole> {
    const role = await this.getRole(userId, boardId, manager);
    if (!role) throw new NotFoundException(NOT_FOUND);
    return role;
  }

  async requireEditor(userId: string, boardId: string): Promise<BoardRole> {
    const role = await this.requireMember(userId, boardId);
    if (!roleCanEdit(role)) throw new ForbiddenException('Viewers cannot change cards');
    return role;
  }

  async requireAdmin(
    userId: string,
    boardId: string,
    manager?: EntityManager,
  ): Promise<BoardRole> {
    const role = await this.requireMember(userId, boardId, manager);
    if (!roleCanManage(role)) throw new ForbiddenException('Only a board admin can do this');
    return role;
  }
}
