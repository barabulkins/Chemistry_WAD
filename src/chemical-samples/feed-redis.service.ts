import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RedisService } from '../redis/redis.service';

export interface FeedCursorResult {
  sampleId: number;
  position: number;
  total: number;
  batch: number;
  feedKey: string;
}

const FEED_BATCH_SIZE = 100;
const FEED_TTL_SECONDS = 86400;

@Injectable()
export class FeedRedisService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly redisService: RedisService,
  ) {}

  private getKeys(sessionKey: string) {
    return {
      cardsKey: `feed:${sessionKey}`,
      metaKey: `feed:${sessionKey}:meta`,
    };
  }

  private async pickRandomPublishedIds(
    count: number,
    excludeIds: Set<number> = new Set(),
  ): Promise<number[]> {
    const bounds = await this.dataSource.query(
      `SELECT MIN(id) AS min_id, MAX(id) AS max_id FROM chemical_samples WHERE status = 'published'`,
    );
    const minId = Number(bounds?.[0]?.min_id || 0);
    const maxId = Number(bounds?.[0]?.max_id || 0);
    if (!minId || !maxId || maxId < minId) return [];

    const selected: number[] = [];
    const seen = new Set<number>(excludeIds);
    const span = maxId - minId + 1;

    for (let attempt = 0; attempt < 3 && selected.length < count; attempt++) {
      const candidates = new Set<number>();
      const targetCandidates = Math.min(span, Math.max(count * 3, 300));
      while (candidates.size < targetCandidates) {
        const rnd = minId + Math.floor(Math.random() * span);
        if (!seen.has(rnd)) candidates.add(rnd);
        if (candidates.size + seen.size >= span) break;
      }
      if (candidates.size === 0) break;
      const rows = await this.dataSource.query(
        `SELECT id FROM chemical_samples WHERE id = ANY($1::int[]) AND status = 'published'`,
        [Array.from(candidates)],
      );
      for (const r of rows) {
        const id = Number(r.id);
        if (!seen.has(id)) {
          seen.add(id);
          selected.push(id);
        }
      }
    }
    return this.finishSelection(selected, seen, count);
  }

  private async finishSelection(
    selected: number[],
    seen: Set<number>,
    count: number,
  ): Promise<number[]> {
    if (selected.length < count) {
      const need = count - selected.length;
      const excludeArr = Array.from(seen);
      const extraRows =
        excludeArr.length > 0
          ? await this.dataSource.query(
              `SELECT id FROM chemical_samples WHERE status = 'published' AND id != ALL($1::int[]) ORDER BY RANDOM() LIMIT $2`,
              [excludeArr, need],
            )
          : await this.dataSource.query(
              `SELECT id FROM chemical_samples WHERE status = 'published' ORDER BY RANDOM() LIMIT $1`,
              [need],
            );
      for (const r of extraRows) selected.push(Number(r.id));
    }
    for (let i = selected.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [selected[i], selected[j]] = [selected[j], selected[i]];
    }
    return selected.slice(0, count);
  }

  async createNewBatch(
    sessionKey: string,
    sessionType: 'guest' | 'user',
    excludeIds: Set<number> = new Set(),
    batchNum = 1,
  ): Promise<FeedCursorResult | null> {
    let ids = await this.pickRandomPublishedIds(FEED_BATCH_SIZE, excludeIds);
    if (ids.length === 0 && excludeIds.size > 0) {
      ids = await this.pickRandomPublishedIds(FEED_BATCH_SIZE, new Set());
    }
    if (ids.length === 0) return null;

    const { cardsKey, metaKey } = this.getKeys(sessionKey);
    const redis = this.redisService.getClient();
    if (redis) {
      const members = ids.map((id, idx) => ({ score: idx + 1, value: String(id) }));
      const multi = redis.multi();
      multi.del(cardsKey);
      multi.zAdd(cardsKey, members);
      multi.hSet(metaKey, {
        cursor: '1',
        batch: String(batchNum),
        total: String(ids.length),
        sessionType,
        updatedAt: new Date().toISOString(),
      });
      multi.expire(cardsKey, FEED_TTL_SECONDS);
      multi.expire(metaKey, FEED_TTL_SECONDS);
      await multi.exec();
    }
    return { sampleId: ids[0], position: 1, total: ids.length, batch: batchNum, feedKey: cardsKey };
  }

  async getOrAdvanceFeed(
    sessionKey: string,
    sessionType: 'guest' | 'user',
    next: boolean,
  ): Promise<FeedCursorResult | null> {
    const { cardsKey, metaKey } = this.getKeys(sessionKey);
    const redis = this.redisService.getClient();
    if (!redis) {
      const ids = await this.pickRandomPublishedIds(1);
      if (ids.length === 0) return null;
      return { sampleId: ids[0], position: 1, total: 1, batch: 1, feedKey: 'fallback' };
    }

    const [meta, cardCount] = await Promise.all([
      redis.hGetAll(metaKey),
      redis.zCard(cardsKey),
    ]);
    if (!meta || !meta.total || cardCount === 0) {
      return this.createNewBatch(sessionKey, sessionType, new Set(), 1);
    }

    let cursor = Math.max(1, Number(meta.cursor) || 1);
    const batch = Math.max(1, Number(meta.batch) || 1);
    const total = cardCount;

    if (next) {
      cursor += 1;
      if (cursor > total) {
        const prevValues = await redis.zRange(cardsKey, 0, -1);
        const exclude = new Set<number>(prevValues.map((v) => Number(v)));
        return this.createNewBatch(sessionKey, sessionType, exclude, batch + 1);
      }
      await redis.hSet(metaKey, 'cursor', String(cursor));
    }

    await Promise.all([
      redis.expire(cardsKey, FEED_TTL_SECONDS),
      redis.expire(metaKey, FEED_TTL_SECONDS),
    ]);
    const slice = await redis.zRange(cardsKey, cursor - 1, cursor - 1);
    if (!slice || slice.length === 0) {
      return this.createNewBatch(sessionKey, sessionType, new Set(), batch);
    }
    return { sampleId: Number(slice[0]), position: cursor, total, batch, feedKey: cardsKey };
  }

  async getBatchDetails(sessionKey: string) {
    const { cardsKey, metaKey } = this.getKeys(sessionKey);
    const redis = this.redisService.getClient();
    if (!redis) {
      return { feedKey: cardsKey, sessionType: 'none', batch: 0, cursor: 0, total: 0, cards: [] };
    }
    const [meta, entries] = await Promise.all([
      redis.hGetAll(metaKey),
      redis.zRangeWithScores(cardsKey, 0, -1),
    ]);
    return {
      feedKey: cardsKey,
      sessionType: meta?.sessionType || 'guest',
      batch: Number(meta?.batch || 0),
      cursor: Number(meta?.cursor || 0),
      total: entries.length,
      cards: entries.map((e) => ({ order: e.score, sampleId: Number(e.value) })),
    };
  }
}
