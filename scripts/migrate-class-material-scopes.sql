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
-- 등록과 연결을 같은 트랜잭션 안에서 끝내야 합니다. 설정이 꺼진 서버의 저장도 거부합니다.
CREATE OR REPLACE FUNCTION public.require_class_material_scope()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $scope$
BEGIN
  IF EXISTS (SELECT FROM public.class_materials WHERE id = NEW.id) AND NOT EXISTS (
    SELECT FROM public.class_material_scopes m JOIN public.schedule_events se
      ON se.id = m.event_id AND se.cohort_id = m.cohort_id
    WHERE m.material_id = NEW.id AND se.event_type = 'CLASS'
  ) THEN RAISE EXCEPTION 'class_material_scope_required'; END IF;
  RETURN NULL;
END;
$scope$;
REVOKE ALL ON FUNCTION public.require_class_material_scope() FROM PUBLIC;
DROP TRIGGER IF EXISTS class_material_scope_required ON public.class_materials;
CREATE CONSTRAINT TRIGGER class_material_scope_required AFTER INSERT ON public.class_materials
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.require_class_material_scope();
COMMIT;
