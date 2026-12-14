import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Query,
  Body,
  UploadedFiles,
  UseInterceptors,
  ParseIntPipe,
  HttpCode,
  BadRequestException,
  UseGuards,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiCookieAuth,
  ApiConsumes,
  ApiBody,
  ApiQuery,
  ApiParam,
} from '@nestjs/swagger';
import { ChemicalSamplesService } from './chemical-samples.service';
import { SessionAuthGuard } from '../auth/session-auth.guard';
import {
  CurrentUser,
  CurrentUserData,
  OptionalUserId,
} from '../auth/current-user.decorator';
import { CreateSampleDto } from './dto/create-sample.dto';
import { PublishSampleDto } from './dto/publish-sample.dto';
import {
  ToggleLikeDto,
  ToggleLikeResponseDto,
} from './dto/toggle-like.dto';
import {
  SampleResponseDto,
  PaginatedSamplesResponseDto,
  IndexStatusResponseDto,
  DeleteSampleResponseDto,
} from './dto/sample-response.dto';

@Controller('api/samples')
export class ApiSamplesController {
  constructor(private readonly service: ChemicalSamplesService) {}

  // =========================================================================
  // ─── ПУБЛИЧНЫЕ МЕТОДЫ (Чтение / Доступны БЕЗ авторизации гостю) ───────────
  // =========================================================================

  // 1. GET /api/samples?gas_volume=5  — получение всех услуг / список с фильтрацией
  @Get()
  @ApiTags('Публичные методы (Чтение — без авторизации)')
  @ApiOperation({
    summary: 'GET получение услуг с пагинацией, фильтрацией и ограничением количества (max 50)',
  })
  @ApiQuery({ name: 'gas_volume', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 12 })
  @ApiResponse({ status: 200, type: PaginatedSamplesResponseDto })
  async getAll(
    @OptionalUserId() userId?: number,
    @Query('gas_volume') gasVolume?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<PaginatedSamplesResponseDto> {
    const vol =
      gasVolume && gasVolume.trim() !== '' ? Number(gasVolume) : undefined;
    const result = await this.service.findAll(
      userId,
      vol,
      search,
      page ? Number(page) : 1,
      limit ? Number(limit) : 12,
    );
    res?.setHeader('X-Query-Time-Ms', String(result.queryTimeMs));
    res?.setHeader('X-Index-Enabled', String(result.indexEnabled));
    return result;
  }

  @Get('index-status')
  @ApiTags('Публичные методы (Чтение — без авторизации)')
  @ApiOperation({ summary: 'Текущий статус индексов PostgreSQL' })
  @ApiResponse({ status: 200, type: IndexStatusResponseDto })
  async getIndexStatus(): Promise<IndexStatusResponseDto> {
    return this.service.getIndexStatus();
  }

  @Post('index-toggle')
  @HttpCode(200)
  @ApiTags('Диагностика ЛР-8')
  @ApiOperation({ summary: 'Включить или отключить индексы PostgreSQL для замера времени запроса' })
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: { enabled: { type: 'boolean', example: true } },
    },
  })
  @ApiResponse({ status: 200, type: IndexStatusResponseDto })
  async toggleIndex(
    @Body('enabled') enabled?: boolean,
  ): Promise<IndexStatusResponseDto> {
    return this.service.setIndexEnabled(enabled);
  }

  @Get('feed/batch')
  @ApiTags('Публичные методы (Чтение — без авторизации)')
  @ApiOperation({
    summary: 'Текущий набор 100 карточек ленты в Redis с порядковыми номерами',
  })
  async getFeedBatch(
    @OptionalUserId() userId?: number,
    @Req() req?: Request,
  ) {
    if (!userId && req?.session && !req.session.guestFeedId) {
      req.session.guestFeedId = req.sessionID;
    }
    return this.service.getFeedBatch(userId, req?.session?.guestFeedId);
  }

  // 2. GET /api/samples/feed  — лента в Redis (100 карточек на сессию)
  @Get(['feed', 'feed/:id'])
  @ApiTags('Публичные методы (Чтение — без авторизации)')
  @ApiOperation({
    summary: 'Лента опубликованных образцов из Redis (набор 100 случайных карточек на сессию)',
  })
  @ApiQuery({ name: 'id', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'next', required: false, type: String, example: 'true' })
  @ApiResponse({ status: 200, description: 'Данные карточки образца', type: SampleResponseDto })
  async getFeed(
    @OptionalUserId() userId?: number,
    @Req() req?: Request,
    @Param('id') paramId?: string,
    @Query('id') queryId?: string,
    @Query('next') next?: string,
  ): Promise<SampleResponseDto | null> {
    if (!userId && req?.session && !req.session.guestFeedId) {
      req.session.guestFeedId = req.sessionID;
    }
    const rawId = queryId || paramId;
    const id = rawId && !isNaN(Number(rawId)) ? Number(rawId) : undefined;
    return this.service.findFeed(
      userId,
      req?.session?.guestFeedId,
      id,
      next === 'true',
    );
  }

  // 3. GET /api/samples/draft  — черновик текущего пользователя
  @Get('creator/draft')
  @UseGuards(SessionAuthGuard)
  @ApiTags('Методы создателя (Защищенные — с авторизацией)')
  @ApiCookieAuth('connect.sid')
  @ApiOperation({
    summary: 'Получение текущего черновика авторизованного создателя',
    description:
      'Возвращает активный черновик текущего пользователя для редактирования и последующей публикации. Доступно только авторизованному создателю.',
  })
  @ApiResponse({
    status: 200,
    description: 'Активный черновик или null',
    type: SampleResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Не авторизован (гость не имеет доступа)',
  })
  async getDraft(
    @CurrentUser() user: CurrentUserData,
  ): Promise<SampleResponseDto | null> {
    return this.service.findDraft(user.userId);
  }

  // Также поддерживаем старый алиас /api/samples/draft
  @Get('draft')
  @UseGuards(SessionAuthGuard)
  @ApiTags('Методы создателя (Защищенные — с авторизацией)')
  @ApiCookieAuth('connect.sid')
  @ApiOperation({
    summary: 'Получение черновика текущего создателя (алиас)',
    description:
      'Возвращает активный черновик текущего пользователя (синоним creator/draft). Требует авторизации.',
  })
  @ApiResponse({ status: 200, type: SampleResponseDto })
  @ApiResponse({ status: 401, description: 'Не авторизован' })
  async getDraftLegacy(
    @CurrentUser() user: CurrentUserData,
  ): Promise<SampleResponseDto | null> {
    return this.service.findDraft(user.userId);
  }

  // 4. GET /api/samples/:id  — детальный просмотр одного опубликованного образца
  @Get(':id')
  @ApiTags('Публичные методы (Чтение — без авторизации)')
  @ApiOperation({
    summary: 'Детальный просмотр опубликованного образца по ID',
    description:
      'Возвращает подробные характеристики конкретного опубликованного химического образца. Доступно без авторизации.',
  })
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'Уникальный идентификатор образца',
    example: 1,
  })
  @ApiResponse({
    status: 200,
    description: 'Данные образца',
    type: SampleResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Образец не найден или не опубликован',
  })
  async getOne(
    @Param('id', ParseIntPipe) id: number,
    @OptionalUserId() userId?: number,
  ): Promise<SampleResponseDto> {
    return this.service.findOne(userId, id);
  }

  // =========================================================================
  // ─── МЕТОДЫ СОЗДАТЕЛЯ (Защищенные / Доступны ТОЛЬКО с авторизацией) ──────
  // =========================================================================

  // 5. POST /api/samples  — создание черновика + автозаполнение автора + загрузка файлов в MinIO
  @Post()
  @UseGuards(SessionAuthGuard)
  @ApiTags('Методы создателя (Защищенные — с авторизацией)')
  @ApiCookieAuth('connect.sid')
  @ApiOperation({
    summary: 'Создание нового черновика услуги с автозаполнением создателя',
    description:
      'Инициализирует новый черновик химического образца. creator_id АВТОМАТИЧЕСКИ заполняется из сессии текущего пользователя! Файлы изображения и видео загружаются в S3 хранилище MinIO. Требует авторизации.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CreateSampleDto })
  @ApiResponse({
    status: 201,
    description: 'Черновик успешно создан с автозаполнением автора',
    type: SampleResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Не заполнены обязательные файлы или уже есть активный черновик',
  })
  @ApiResponse({
    status: 401,
    description: 'Не авторизован (гость не имеет права создавать)',
  })
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'image', maxCount: 1 },
      { name: 'video', maxCount: 1 },
    ]),
  )
  async create(
    @CurrentUser() user: CurrentUserData,
    @Body('title') title?: string,
    @UploadedFiles()
    files?: { image?: any[]; video?: any[] },
  ): Promise<SampleResponseDto> {
    if (!title || !title.trim()) {
      throw new BadRequestException(
        'Название образца (поле "title") обязательно для заполнения',
      );
    }
    const imageFile = files?.image?.[0];
    const videoFile = files?.video?.[0];

    if (!imageFile) {
      throw new BadRequestException(
        'Необходимо выбрать файл изображения (поле формы "image")',
      );
    }
    if (!videoFile) {
      throw new BadRequestException(
        'Необходимо выбрать файл короткого видео (поле формы "video")',
      );
    }

    // Автозаполнение создателя: передается user.userId из сессии
    return this.service.createDraft(
      user.userId,
      title.trim(),
      imageFile,
      videoFile,
    );
  }

  // 6. PUT /api/samples/publish  — публикация черновика создателя
  @Put('publish')
  @UseGuards(SessionAuthGuard)
  @ApiTags('Методы создателя (Защищенные — с авторизацией)')
  @ApiCookieAuth('connect.sid')
  @ApiOperation({
    summary: 'Публикация черновика текущего создателя',
    description:
      'Переводит черновик текущего авторизованного пользователя из статуса "draft" в "published", фиксирует дату публикации formation_date = NOW() и параметры образца. Требует авторизации.',
  })
  @ApiBody({ type: PublishSampleDto })
  @ApiResponse({
    status: 200,
    description: 'Образец успешно опубликован',
    type: SampleResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Не авторизован',
  })
  @ApiResponse({
    status: 404,
    description: 'Черновик для публикации не найден',
  })
  async publish(
    @CurrentUser() user: CurrentUserData,
    @Body() dto?: PublishSampleDto,
  ): Promise<SampleResponseDto> {
    const imp =
      dto?.impurities_percent !== undefined &&
      dto?.impurities_percent !== null &&
      String(dto?.impurities_percent) !== ''
        ? parseFloat(String(dto.impurities_percent))
        : undefined;
    const gas =
      dto?.gas_volume !== undefined &&
      dto?.gas_volume !== null &&
      String(dto?.gas_volume) !== ''
        ? parseInt(String(dto.gas_volume), 10)
        : undefined;

    return this.service.publishDraft(
      user.userId,
      dto?.title,
      dto?.description,
      imp,
      gas,
    );
  }

  // 7. DELETE /api/samples/:id  — soft delete через SQL курсор (только свои образцы)
  @Delete(':id')
  @UseGuards(SessionAuthGuard)
  @ApiTags('Методы создателя (Защищенные — с авторизацией)')
  @ApiCookieAuth('connect.sid')
  @ApiOperation({
    summary: 'Логическое удаление образца (Soft Delete через курсор SQL)',
    description:
      'Логически удаляет образец (status = deleted) с использованием SQL-курсора FOR UPDATE в транзакции. Удалить разрешено ТОЛЬКО собственный образец создателя (creator_id == session.userId). Требует авторизации.',
  })
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID удаляемого химического образца',
    example: 1,
  })
  @ApiResponse({
    status: 200,
    description: 'Образец успешно удален',
    type: DeleteSampleResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Не авторизован',
  })
  @ApiResponse({
    status: 404,
    description: 'Образец не найден или принадлежит другому автору',
  })
  async remove(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<DeleteSampleResponseDto> {
    return this.service.deleteSample(user.userId, id);
  }

  // 8. POST /api/samples/:id/like  — лайк / отмена лайка от имени авторизованного пользователя
  @Post(':id/like')
  @HttpCode(200)
  @UseGuards(SessionAuthGuard)
  @ApiTags('Методы создателя (Защищенные — с авторизацией)')
  @ApiCookieAuth('connect.sid')
  @ApiOperation({
    summary: 'Поставить / отменить лайк образцу',
    description:
      'Ставит (value=1) или снимает (value=0) отметку "нравится" от имени текущего авторизованного пользователя. Требует авторизации.',
  })
  @ApiParam({
    name: 'id',
    type: Number,
    description: 'ID образца',
    example: 1,
  })
  @ApiBody({ type: ToggleLikeDto })
  @ApiResponse({
    status: 200,
    description: 'Результат операции лайка',
    type: ToggleLikeResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Некорректное значение value (должно быть 0 или 1)',
  })
  @ApiResponse({
    status: 401,
    description: 'Не авторизован',
  })
  @ApiResponse({
    status: 404,
    description: 'Образец не найден',
  })
  async like(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ToggleLikeDto,
  ): Promise<ToggleLikeResponseDto> {
    const value = dto?.value;
    if (
      value === undefined ||
      value === null ||
      (Number(value) !== 0 && Number(value) !== 1)
    ) {
      throw new BadRequestException(
        'Поле "value" обязательно и должно быть равным 0 (отмена) или 1 (лайк)',
      );
    }
    return this.service.toggleLike(user.userId, id, Number(value));
  }
}
