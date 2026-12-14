import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SampleResponseDto {
  @ApiProperty({ description: 'Идентификатор образца', example: 1 })
  id: number;

  @ApiProperty({ description: 'Название образца', example: 'Известняк' })
  title: string;

  @ApiPropertyOptional({ description: 'Описание образца', example: 'Технический образец...' })
  description?: string;

  @ApiProperty({ description: 'Статус образца', example: 'published', enum: ['draft', 'published', 'deleted'] })
  status: string;

  @ApiProperty({ description: 'Ссылка на изображение в MinIO S3', example: 'http://127.0.0.1:9000/chemistry1/img_123.jpg' })
  image_url: string;

  @ApiProperty({ description: 'Ссылка на видео в MinIO S3', example: 'http://127.0.0.1:9000/chemistry1/vid_123.mp4' })
  video_url: string;

  @ApiPropertyOptional({ description: 'Массовая доля примесей (%)', example: 15.5 })
  impurities_percent?: number;

  @ApiPropertyOptional({ description: 'Объем выделившегося газа (мл)', example: 45 })
  gas_volume?: number;

  @ApiProperty({ description: 'Дата создания записи', example: '2026-10-21T00:00:00.000Z' })
  created_at: Date;

  @ApiPropertyOptional({ description: 'Дата публикации образца', example: '2026-10-21T01:00:00.000Z' })
  formation_date?: Date;

  @ApiProperty({ description: 'Общее количество лайков', example: 5 })
  likes: number;

  @ApiProperty({
    description: 'Признак (0/1): является ли текущий пользователь автором образца (0 для гостя)',
    example: 1,
  })
  is_creator: number;

  @ApiProperty({
    description: 'Признак (0/1): поставил ли текущий пользователь лайк данному образцу (0 для гостя)',
    example: 0,
  })
  is_liked: number;

  @ApiPropertyOptional({ description: 'Порядковый номер карточки в текущей ленте Redis (1..100)', example: 1 })
  feed_position?: number;

  @ApiPropertyOptional({ description: 'Количество карточек в текущем наборе ленты Redis', example: 100 })
  feed_total?: number;

  @ApiPropertyOptional({ description: 'Номер партии ленты (увеличивается каждые 100 карточек)', example: 1 })
  feed_batch?: number;

  @ApiPropertyOptional({ description: 'Ключ набора ленты в Redis', example: 'feed:guest:abc' })
  feed_key?: string;
}

export class PaginatedSamplesResponseDto {
  @ApiProperty({ type: [SampleResponseDto] })
  items: SampleResponseDto[];

  @ApiProperty({ example: 200006 })
  total: number;

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 12 })
  limit: number;

  @ApiProperty({ example: 16668 })
  totalPages: number;

  @ApiProperty({ example: 1.25 })
  queryTimeMs: number;

  @ApiProperty({ example: true })
  indexEnabled: boolean;
}

export class IndexStatusResponseDto {
  @ApiProperty({ example: true })
  indexEnabled: boolean;

  @ApiProperty({ type: [String] })
  indexes: string[];

  @ApiPropertyOptional()
  message?: string;
}

export class DeleteSampleResponseDto {
  @ApiProperty({ description: 'Сообщение об удалении', example: 'Образец успешно удалён (soft delete)' })
  message: string;

  @ApiProperty({ description: 'Идентификатор удаленного образца', example: 1 })
  id: number;
}
