-- Запускать в тестовой БД после регистрации хотя бы одного химика.
BEGIN;
LOCK TABLE chemical_samples IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users)
     AND (SELECT COUNT(*) FROM chemical_samples WHERE status = 'published') <= 100000 THEN
    RAISE EXCEPTION 'Сначала зарегистрируйте химика в тестовой БД';
  END IF;
END $$;

INSERT INTO chemical_samples (
  title,
  description,
  status,
  image_url,
  video_url,
  impurities_percent,
  gas_volume,
  created_at,
  formation_date,
  creator_id
)
SELECT
  (ARRAY[
    'Известняк', 'Мрамор', 'Металлический цинк', 'Оксид кремния',
    'Доломит', 'Карбонат кальция', 'Сульфат меди', 'Магнезит',
    'Гипс технический', 'Кальцит'
  ])[1 + (i % 10)] || ' — партия №' || i,
  'Автоматически сформированный лабораторный образец №' || i || ' для анализа массовой доли примесей и газовыделения.',
  'published',
  (ARRAY['/media/limestone.jpg', '/media/marble.jpg', '/media/zinc.jpg', '/default.jpg'])[1 + (i % 4)],
  (ARRAY['/media/limestone.MP4', '/media/marble.MP4', '/media/zinc.MP4', '/default.mp4'])[1 + (i % 4)],
  ROUND(((i * 13) % 450)::numeric / 10.0, 2),
  1 + ((i * 37) % 100),
  NOW() - ((i % 365) || ' days')::interval,
  NOW() - ((i % 365) || ' days')::interval,
  (SELECT MIN(id) FROM users)
FROM generate_series(1, 200000) AS s(i)
WHERE (SELECT COUNT(*) FROM chemical_samples WHERE status = 'published') <= 100000;

ANALYZE chemical_samples;
COMMIT;
