-- #718 수업과 기수를 자료 생성 시 함께 고정합니다. 기존 자료는 자동 분류하지 않습니다.
-- 운영 적용 전 G1 학적과 #161 교수 지정, 백업·복구 및 기존 자료 분류 승인이 필요합니다.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;
SELECT pg_advisory_xact_lock(hashtextextended('hra:class-material-scopes:v1', 0));
CREATE TABLE IF NOT EXISTS public.class_material_scopes (
  material_id uuid PRIMARY KEY REFERENCES public.class_materials(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.schedule_events(id) ON DELETE RESTRICT,
  cohort_id uuid NOT NULL REFERENCES public.cohorts(id) ON DELETE RESTRICT
);
DO $verify$
BEGIN
  IF (SELECT string_agg(attname || ':' || atttypid::regtype::text, ',' ORDER BY attnum)
    FROM pg_attribute WHERE attrelid='public.class_material_scopes'::regclass AND attnum>0 AND NOT attisdropped AND attnotnull)
    IS DISTINCT FROM 'material_id:uuid,event_id:uuid,cohort_id:uuid'
    OR (SELECT count(*) FROM pg_constraint WHERE conrelid='public.class_material_scopes'::regclass
      AND convalidated AND ((contype='p' AND conkey=ARRAY[1]::smallint[]) OR
      (contype='f' AND confkey=ARRAY[1]::smallint[] AND (
        (conkey=ARRAY[1]::smallint[] AND confrelid='public.class_materials'::regclass AND confdeltype='c') OR
        (conkey=ARRAY[2]::smallint[] AND confrelid='public.schedule_events'::regclass AND confdeltype='r') OR
        (conkey=ARRAY[3]::smallint[] AND confrelid='public.cohorts'::regclass AND confdeltype='r'))))) <> 4
  THEN RAISE EXCEPTION 'class_material_scope_shape_mismatch'; END IF;
END;
$verify$;
COMMIT;
