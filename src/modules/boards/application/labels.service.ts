import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EVENT_PUBLISHER, EventPublisher, createEvent } from '../../../common/events';
import { BoardEntity } from '../infrastructure/persistence/board.entity';
import { CardEntity } from '../infrastructure/persistence/card.entity';
import { LabelEntity } from '../infrastructure/persistence/label.entity';
import { BoardAccessService } from './board-access.service';
import { toBoardSnapshot, toCardSnapshot } from './board-events';
import { isUniqueViolation } from './members.service';
import { CardView, toCardView } from './views';

@Injectable()
export class LabelsService {
  constructor(
    @InjectRepository(LabelEntity) private readonly labels: Repository<LabelEntity>,
    @InjectRepository(CardEntity) private readonly cards: Repository<CardEntity>,
    @InjectRepository(BoardEntity) private readonly boards: Repository<BoardEntity>,
    private readonly access: BoardAccessService,
    @Inject(EVENT_PUBLISHER) private readonly events: EventPublisher,
  ) {}

  async list(userId: string, boardId: string): Promise<LabelEntity[]> {
    await this.access.requireMember(userId, boardId);
    return this.labels.find({ where: { boardId }, order: { name: 'ASC' } });
  }

  async create(
    userId: string,
    boardId: string,
    name: string,
    color?: string,
  ): Promise<LabelEntity> {
    await this.access.requireEditor(userId, boardId);
    try {
      const label = this.labels.create({ boardId, name, color: color ?? undefined });
      return await this.labels.save(label);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('A label with this name already exists on this board');
      }
      throw error;
    }
  }

  async update(
    userId: string,
    labelId: string,
    name?: string,
    color?: string,
  ): Promise<LabelEntity> {
    const label = await this.labels.findOne({ where: { id: labelId } });
    if (!label) throw new NotFoundException('Label not found');
    await this.access.requireEditor(userId, label.boardId);

    if (name !== undefined) label.name = name;
    if (color !== undefined) label.color = color;

    try {
      return await this.labels.save(label);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('A label with this name already exists');
      }
      throw error;
    }
  }

  async delete(userId: string, labelId: string): Promise<void> {
    const label = await this.labels.findOne({ where: { id: labelId } });
    if (!label) throw new NotFoundException('Label not found');
    await this.access.requireEditor(userId, label.boardId);
    await this.labels.remove(label);
    const board = await this.boards.findOneOrFail({ where: { id: label.boardId } });

    await this.events.publish(
      createEvent('board.updated', {
        boardId: label.boardId,
        actorId: userId,
        origin: 'user',
        payload: { board: toBoardSnapshot(board) },
      }),
    );
  }

  /**
   * Attaches and detaches write the one `card_labels` row, so concurrent changes of a card's
   * labels never overwrite each other; a no-op answers the current card without an event.
   */
  async attachToCard(userId: string, cardId: string, labelId: string): Promise<CardView> {
    const boardId = await this.cardBoardId(userId, cardId);
    const label = await this.labels.findOne({ where: { id: labelId, boardId } });
    if (!label) throw new NotFoundException('Label not found');

    const { raw } = await this.cards.manager
      .createQueryBuilder()
      .insert()
      .into('card_labels', ['card_id', 'label_id'])
      .values({ card_id: cardId, label_id: labelId })
      .orIgnore()
      .returning('card_id')
      .execute();
    // ON CONFLICT DO NOTHING returns no row when the label was already attached.
    return this.cardView(userId, cardId, (raw as unknown[]).length > 0);
  }

  async detachFromCard(userId: string, cardId: string, labelId: string): Promise<CardView> {
    await this.cardBoardId(userId, cardId);
    const { affected } = await this.cards.manager
      .createQueryBuilder()
      .delete()
      .from('card_labels')
      .where('card_id = :cardId AND label_id = :labelId', { cardId, labelId })
      .execute();
    return this.cardView(userId, cardId, (affected ?? 0) > 0);
  }

  private async cardBoardId(userId: string, cardId: string): Promise<string> {
    const card = await this.cards.findOne({
      where: { id: cardId },
      select: { id: true, boardId: true },
    });
    if (!card) throw new NotFoundException('Card not found');
    await this.access.requireEditor(userId, card.boardId);
    return card.boardId;
  }

  private async cardView(userId: string, cardId: string, changed: boolean): Promise<CardView> {
    const [card] = await this.cards.find({ where: { id: cardId }, relations: { labels: true } });
    if (!card) throw new NotFoundException('Card not found');
    const view = toCardView(card);
    if (changed) {
      await this.events.publish(
        createEvent('card.updated', {
          boardId: card.boardId,
          actorId: userId,
          origin: 'user',
          payload: toCardSnapshot(view),
        }),
      );
    }
    return view;
  }
}
