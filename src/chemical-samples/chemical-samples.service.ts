import {
  Injectable,
  BadRequestException,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager, In } from 'typeorm';
import { Client as MinioClient } from 'minio';
import { v4 as uuidv4 } from 'uuid';
import * as path from 'path';
import { ChemicalSample } from './entities/chemical-sample.entity';
import { SampleLike } from './entities/sample-like.entity';
import { User } from './entities/user.entity';
import { FeedRedisService } from './feed-redis.service';

export const MAX_SAMPLES_LIMIT = 50;
const SAMPLE_INDEXES = [
  ['idx_samples_status_gas_volume_id', 'ON chemical_samples (status, gas_volume, id)'],
  ['idx_samples_status_id', 'ON chemical_samples (status, id)'],
  ['idx_samples_title_trgm', 'ON chemical_samples USING gin (title gin_trgm_ops)'],
] as const;

@Injectable()
export class ChemicalSamplesService implements OnModuleInit {
  private readonly minio: MinioClient;
  private readonly bucket = 'chemistry1';

  constructor(
    @InjectRepository(ChemicalSample)
    private readonly sampleRepo: Repository<ChemicalSample>,
    @InjectRepository(SampleLike)
    private readonly likeRepo: Repository<SampleLike>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly feedRedis: FeedRedisService,
  ) {
    this.minio = new MinioClient({
      endPoint: '127.0.0.1',
      port: 9000,
      useSSL: false,
      accessKey: 'minioadmin',
      secretKey: 'minioadmin',
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.setIndexEnabled(true);
    } catch (err: any) {
      console.warn('[IndexInit] Failed to ensure indexes:', err.message);
    }
  }

  async getIndexStatus(manager: EntityManager = this.dataSource.manager) {
    const rows: Array<{ indexname: string }> = await manager.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = current_schema()
         AND tablename = 'chemical_samples'
         AND indexname = ANY($1::text[])
       ORDER BY indexname`,
      [SAMPLE_INDEXES.map(([name]) => name)],
    );
    return {
      indexEnabled: rows.length === SAMPLE_INDEXES.length,
      indexes: rows.map(({ indexname }) => indexname),
    };
  }

  async setIndexEnabled(enabled?: boolean) {
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      throw new BadRequestException('enabled должен быть логическим значением');
    }

    return this.dataSource.transaction(async (manager) => {
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('chemlab.sample-indexes'))");
      const current = await this.getIndexStatus(manager);
      const target = enabled ?? !current.indexEnabled;

      if (target) {
        await manager.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
        for (const [name, definition] of SAMPLE_INDEXES) {
          await manager.query(`CREATE INDEX IF NOT EXISTS ${name} ${definition}`);
        }
        await manager.query('ANALYZE chemical_samples');
      } else {
        for (const [name] of SAMPLE_INDEXES) {
          await manager.query(`DROP INDEX IF EXISTS ${name}`);
        }
      }

      const updated = await this.getIndexStatus(manager);
      return {
        ...updated,
        message: updated.indexEnabled ? 'Индексы БД включены' : 'Индексы БД отключены',
      };
    });
  }

  // ─── GET: Пагинированный список опубликованных с ограничением количества ───
  async findAll(
    currentUserId?: number,
    gasVolume?: number,
    search?: string,
    page = 1,
    limit = 12,
  ) {
    const safeLimit = Math.min(Math.max(1, Math.floor(Number(limit) || 12)), MAX_SAMPLES_LIMIT);
    const safePage = Math.max(1, Math.floor(Number(page) || 1));
    const offset = (safePage - 1) * safeLimit;

    const conditions: string[] = [`status = 'published'`];
    const params: any[] = [];
    if (gasVolume !== undefined && gasVolume !== null && !isNaN(gasVolume)) {
      params.push(gasVolume);
      conditions.push(`gas_volume = $${params.length}`);
    }
    if (search && search.trim() !== '') {
      params.push(`%${search.trim()}%`);
      conditions.push(`title ILIKE $${params.length}`);
    }
    const whereSql = conditions.join(' AND ');

    const t0 = performance.now();
    const countRows = await this.dataSource.query(
      `SELECT COUNT(*)::int AS cnt FROM chemical_samples WHERE ${whereSql}`,
      params,
    );
    const total = Number(countRows?.[0]?.cnt || 0);
    const dataParams = [...params, safeLimit, offset];
    const rows: ChemicalSample[] = await this.dataSource.query(
      `SELECT * FROM chemical_samples WHERE ${whereSql} ORDER BY id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams,
    );
    const queryTimeMs = Number((performance.now() - t0).toFixed(2));

    const ids = rows.map((r) => r.id);
    const likes = ids.length > 0 ? await this.likeRepo.find({ where: { sample_id: In(ids) } }) : [];
    const likesMap = new Map<number, SampleLike[]>();
    for (const like of likes) {
      const list = likesMap.get(like.sample_id) || [];
      list.push(like);
      likesMap.set(like.sample_id, list);
    }

    const items = rows.map((row) => {
      row.likes = likesMap.get(row.id) || [];
      return this.serializeSample(row, currentUserId);
    });
    const { indexEnabled } = await this.getIndexStatus();
    return {
      items,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      queryTimeMs,
      indexEnabled,
    };
  }

  // ─── GET: Лента в Redis (100 случайных неповторяющихся карточек на сессию) ───
  async findFeed(
    currentUserId?: number,
    sessionKey?: string,
    id?: number,
    next?: boolean,
  ) {
    const sessionType = currentUserId ? 'user' : 'guest';
    const effectiveKey = currentUserId
      ? `user:${currentUserId}`
      : `guest:${sessionKey || 'anon'}`;

    if (id && !next) {
      const feedState = await this.feedRedis.getOrAdvanceFeed(effectiveKey, sessionType, false);
      const sample = await this.sampleRepo.findOne({
        where: { id, status: 'published' },
        relations: { likes: true },
      });
      if (sample) {
        return {
          ...this.serializeSample(sample, currentUserId),
          feed_position: feedState?.position ?? 1,
          feed_total: feedState?.total ?? 100,
          feed_batch: feedState?.batch ?? 1,
          feed_key: feedState?.feedKey,
        };
      }
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const feedRes = await this.feedRedis.getOrAdvanceFeed(
        effectiveKey,
        sessionType,
        Boolean(next) || attempt > 0,
      );
      if (!feedRes) return null;

      const sample = await this.sampleRepo.findOne({
        where: { id: feedRes.sampleId, status: 'published' },
        relations: { likes: true },
      });
      if (sample) {
        return {
          ...this.serializeSample(sample, currentUserId),
          feed_position: feedRes.position,
          feed_total: feedRes.total,
          feed_batch: feedRes.batch,
          feed_key: feedRes.feedKey,
        };
      }
    }
    return null;
  }

  async getFeedBatch(currentUserId?: number, sessionKey?: string) {
    const effectiveKey = currentUserId
      ? `user:${currentUserId}`
      : `guest:${sessionKey || 'anon'}`;
    return this.feedRedis.getBatchDetails(effectiveKey);
  }

  // ─── GET: Один опубликованный образец по ID ───
  async findOne(currentUserId?: number, id?: number) {
    if (!id) throw new BadRequestException('ID образца обязателен');
    const sample = await this.sampleRepo.findOne({
      where: { id, status: 'published' },
      relations: { likes: true },
    });
    if (!sample) {
      throw new NotFoundException(`Опубликованный образец с ID ${id} не найден`);
    }
    return this.serializeSample(sample, currentUserId);
  }

  // ─── GET: Черновик текущего пользователя ───
  // Требует авторизации (только для создателя)
  async findDraft(currentUserId: number) {
    const entity = await this.sampleRepo.findOne({
      where: { creator_id: currentUserId, status: 'draft' },
      relations: { likes: true },
    });
    if (!entity) return null;
    return this.serializeSample(entity, currentUserId);
  }

  // ─── POST: Создание черновика + автозаполнение автора из сессии ───
  // Требует авторизации (только для создателя).
  // creator_id АВТОМАТИЧЕСКИ заполняется из currentUserId!
  async createDraft(
    currentUserId: number,
    title: string,
    imageFile?: any,
    videoFile?: any,
  ) {
    if (!title || !title.trim()) {
      throw new BadRequestException('Название образца (поле "title") обязательно');
    }
    if (!imageFile || !imageFile.buffer) {
      throw new BadRequestException('Необходимо выбрать файл изображения (поле "image")');
    }
    if (!videoFile || !videoFile.buffer) {
      throw new BadRequestException('Необходимо выбрать файл видео (поле "video")');
    }

    // Проверка: не более 1 черновика для одного пользователя
    const existingDraft = await this.sampleRepo.findOne({
      where: { creator_id: currentUserId, status: 'draft' },
    });
    if (existingDraft) {
      throw new BadRequestException(
        `У вас уже есть незавершённый черновик (ID: ${existingDraft.id}). Опубликуйте или удалите текущий черновик перед созданием нового.`,
      );
    }

    // Проверка/создание бакета в MinIO S3
    try {
      const bucketExists = await this.minio.bucketExists(this.bucket);
      if (!bucketExists) {
        await this.minio.makeBucket(this.bucket, 'us-east-1');
      }
    } catch {
      // Игнорируем ошибку при повторном существовании
    }

    // Генерация уникальных имён файлов на латинице (UUID)
    const imageExt = path.extname(imageFile.originalname) || '.jpg';
    const videoExt = path.extname(videoFile.originalname) || '.mp4';
    const imageFilename = `img_${uuidv4()}${imageExt}`;
    const videoFilename = `vid_${uuidv4()}${videoExt}`;

    await this.minio.putObject(
      this.bucket,
      imageFilename,
      imageFile.buffer,
      imageFile.size,
      { 'Content-Type': imageFile.mimetype || 'image/jpeg' },
    );

    await this.minio.putObject(
      this.bucket,
      videoFilename,
      videoFile.buffer,
      videoFile.size,
      { 'Content-Type': videoFile.mimetype || 'video/mp4' },
    );

    const imageUrl = `http://127.0.0.1:9000/${this.bucket}/${imageFilename}`;
    const videoUrl = `http://127.0.0.1:9000/${this.bucket}/${videoFilename}`;

    // Автозаполнение создателя: creator_id = currentUserId
    const sample = this.sampleRepo.create({
      title: title.trim(),
      status: 'draft',
      creator_id: currentUserId,
      created_at: new Date(),
      image_url: imageUrl,
      video_url: videoUrl,
    });

    const saved = await this.sampleRepo.save(sample);
    saved.likes = [];
    return this.serializeSample(saved, currentUserId);
  }

  // ─── PUT: Публикация черновика создателя ───
  // Требует авторизации (только для создателя)
  async publishDraft(
    currentUserId: number,
    title?: string,
    description?: string,
    impuritiesPercent?: number,
    gasVolume?: number,
  ) {
    const draft = await this.sampleRepo.findOne({
      where: { creator_id: currentUserId, status: 'draft' },
      relations: { likes: true },
    });

    if (!draft) {
      throw new NotFoundException('Активный черновик текущего пользователя не найден');
    }

    if (title && title.trim()) draft.title = title.trim();
    if (description !== undefined && description !== null) draft.description = description;
    if (impuritiesPercent !== undefined && impuritiesPercent !== null && !isNaN(impuritiesPercent)) {
      draft.impurities_percent = impuritiesPercent;
    }
    if (gasVolume !== undefined && gasVolume !== null && !isNaN(gasVolume)) {
      draft.gas_volume = gasVolume;
    }

    // Системные поля — фиксируются сервером
    draft.status = 'published';
    draft.formation_date = new Date();

    const saved = await this.sampleRepo.save(draft);
    return this.serializeSample(saved, currentUserId);
  }

  // ─── DELETE: Soft delete через курсор SQL (только для автора) ───
  // Требует авторизации: удалять разрешено только образцы текущего создателя
  async deleteSample(currentUserId: number, sampleId: number) {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await queryRunner.query(
        `DECLARE delete_cursor CURSOR FOR SELECT id FROM chemical_samples WHERE id = $1 AND creator_id = $2 AND status != 'deleted' FOR UPDATE`,
        [sampleId, currentUserId],
      );
      const fetched = await queryRunner.query(`FETCH NEXT FROM delete_cursor`);
      if (!fetched || fetched.length === 0) {
        await queryRunner.query(`CLOSE delete_cursor`);
        throw new NotFoundException(
          'Образец не найден, уже удалён или принадлежит другому создателю',
        );
      }
      await queryRunner.query(
        `UPDATE chemical_samples SET status = 'deleted' WHERE CURRENT OF delete_cursor`,
      );
      await queryRunner.query(`CLOSE delete_cursor`);
      await queryRunner.commitTransaction();
      return { message: 'Образец успешно удалён (soft delete)', id: sampleId };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ─── POST: Лайк / отмена лайка (только для авторизованного пользователя) ───
  async toggleLike(currentUserId: number, sampleId: number, value: number) {
    const sample = await this.sampleRepo.findOne({
      where: { id: sampleId, status: 'published' },
    });
    if (!sample) throw new NotFoundException('Опубликованный образец не найден');

    if (value !== 0 && value !== 1) {
      throw new BadRequestException(
        'Поле "value" должно быть 0 (отмена лайка) или 1 (поставить лайк)',
      );
    }

    if (value === 1) {
      const existing = await this.likeRepo.findOne({
        where: { user_id: currentUserId, sample_id: sampleId },
      });
      if (!existing) {
        const like = this.likeRepo.create({
          user_id: currentUserId,
          sample_id: sampleId,
        });
        await this.likeRepo.save(like);
      }
      return { liked: 1, message: 'Лайк успешно поставлен' };
    } else {
      await this.likeRepo.delete({
        user_id: currentUserId,
        sample_id: sampleId,
      });
      return { liked: 0, message: 'Лайк успешно снят' };
    }
  }

  // ─── Для фронтенда SSR Handlebars ───
  async findAllForTile(gasVolume?: number) {
    const qb = this.sampleRepo
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.likes', 'l')
      .where('s.status != :deleted', { deleted: 'deleted' });

    if (gasVolume !== undefined && gasVolume !== null) {
      qb.andWhere('s.gas_volume = :vol', { vol: gasVolume });
    }
    qb.orderBy('s.id', 'ASC').limit(MAX_SAMPLES_LIMIT);
    const entities = await qb.getMany();

    return entities.map((e) => ({
      ...this.serializeSample(e),
      isDraft: e.status === 'draft',
    }));
  }

  async findDraftByUser(userId: number) {
    return this.sampleRepo.findOne({
      where: { creator_id: userId, status: 'draft' },
    });
  }

  async findOneForFeed(id?: number, next?: boolean) {
    return this.findFeed(undefined, 'ssr', id, next);
  }

  async createDraftFrontend(userId: number, title: string) {
    const sample = this.sampleRepo.create({
      title,
      status: 'draft',
      creator_id: userId,
      created_at: new Date(),
    });
    return this.sampleRepo.save(sample);
  }

  async publishDraftFrontend(
    userId: number,
    title: string,
    description: string,
    impuritiesPercent: number,
    gasVolume: number,
  ) {
    const draft = await this.sampleRepo.findOne({
      where: { creator_id: userId, status: 'draft' },
    });
    if (!draft) return null;
    if (title) draft.title = title;
    draft.description = description;
    draft.impurities_percent = impuritiesPercent;
    draft.gas_volume = gasVolume;
    draft.status = 'published';
    draft.formation_date = new Date();
    return this.sampleRepo.save(draft);
  }

  async deleteSampleRaw(userId: number, sampleId: number) {
    return this.deleteSample(userId, sampleId);
  }

  // ─── Сериализатор (рассчитывает 0/1 признаки относительно текущего пользователя) ───
  private serializeSample(e: ChemicalSample, currentUserId?: number) {
    const isCreator =
      currentUserId && Number(e.creator_id) === Number(currentUserId) ? 1 : 0;
    const isLiked =
      currentUserId && e.likes && Array.isArray(e.likes)
        ? e.likes.some((l) => Number(l.user_id) === Number(currentUserId))
          ? 1
          : 0
        : 0;

    return {
      id: e.id,
      title: e.title,
      description: e.description,
      status: e.status,
      image_url: e.image_url,
      video_url: e.video_url,
      impurities_percent: e.impurities_percent,
      gas_volume: e.gas_volume,
      created_at: e.created_at,
      formation_date: e.formation_date,
      likes: e.likes ? e.likes.length : 0,
      is_creator: isCreator,
      is_mine: isCreator,
      is_liked: isLiked,
      liked: isLiked,
    };
  }
}
