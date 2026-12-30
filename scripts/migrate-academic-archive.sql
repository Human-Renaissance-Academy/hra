-- #164 과거 과제 Drive 아카이브의 메타데이터·학적 연결·교수 열람 허용·감사 추가형 SQL입니다(기능 비활성 검토 후보).
-- 선행: 웹 기본 표(users·cohorts·faculty)와 G1 학적(scripts/migrate-academic-students.sql).
-- 교수 열람은 #161 교수 계정 연결 SQL(scripts/migrate-academic-faculty-reviewers.sql)이 있을 때만 성립하며,
-- 없으면 허용 목록은 항상 비고 열람 허용 기록도 거부합니다.
-- 검토 가능한 G1 과제만 읽으며 과제·제출 상태는 변경하지 않습니다. 원본 파일은 DB에 저장하지 않습니다.
-- 지정 승인자(ACADEMIC_APPROVER_USER_ID) 판정은 서버가 매 요청 수행하며, 함수는 계정 상태를 다시 확인합니다.
-- 운영 적용은 docs/developer/database-change-procedure.md 절차와 별도 승인이 선행합니다.
-- 이 파일은 같은 DB에 두 번 적용할 수 있습니다. 기존 표는 열(이름·형식·NOT NULL), 검증된 제약의 개수,
-- 두 유일 인덱스의 이름·유효성만 대조해 다르면 롤백합니다. 제약·인덱스의 정의 내용까지 비교하지는 않으므로
-- 전체 구조 일치의 증명이 아닙니다(함수·트리거는 이 원문으로 다시 만듭니다).
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtextextended('hra:academic-archive:v1', 0));

DO $prerequisites$
BEGIN
  IF to_regclass('public.users') IS NULL OR to_regclass('public.cohorts') IS NULL
    OR to_regclass('public.cohort_enrollments') IS NULL OR to_regclass('public.faculty') IS NULL THEN
    RAISE EXCEPTION 'archive_migration_prerequisite_missing';
  END IF;
END;
$prerequisites$;

-- 항목: 시트의 한 출처(source_key)와 Drive 파일 하나. 행 번호는 저장하지 않습니다.
-- source_scope는 관리 시트 문서·탭의 해시이며 동기화는 같은 범위의 항목만 갱신·누락 처리합니다.
CREATE TABLE IF NOT EXISTS public.academic_archive_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type text NOT NULL DEFAULT 'SHEET_DRIVE',
  source_scope text NOT NULL,
  source_key text NOT NULL,
  drive_file_id text,
  head_revision_id text,
  md5 text,
  sha256 text,
  mime_type text,
  size_bytes bigint,
  file_name text NOT NULL,
  cohort integer,
  class_date date,
  submitted_date date,
  submitted_time text,
  professor text NOT NULL,
  field text NOT NULL,
  assignment_title text NOT NULL,
  group_label text NOT NULL,
  unit text NOT NULL,
  unit_confirmed_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  unit_confirmed_at timestamptz,
  -- 미연결 검토에 필요한 제출자 표기만 둡니다(보존 기간은 #142). 계정·학적 연결 근거가 아닙니다.
  submitters jsonb NOT NULL,
  version_status text NOT NULL,
  availability text NOT NULL,
  has_mail_reference boolean NOT NULL,
  issues jsonb NOT NULL,
  content_hash text NOT NULL,
  access_status text NOT NULL,
  source_status text NOT NULL,
  link_status text NOT NULL DEFAULT 'UNLINKED',
  row_version integer NOT NULL DEFAULT 1,
  registered_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT academic_archive_items_source_type_check CHECK (source_type = 'SHEET_DRIVE'),
  CONSTRAINT academic_archive_items_source_scope_check CHECK (source_scope ~ '^[0-9a-f]{64}$'),
  CONSTRAINT academic_archive_items_source_key_check CHECK (source_key ~ '^[0-9a-f]{64}$'),
  CONSTRAINT academic_archive_items_drive_file_check CHECK (drive_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  CONSTRAINT academic_archive_items_size_check CHECK (size_bytes >= 0),
  CONSTRAINT academic_archive_items_unit_check CHECK (unit IN ('INDIVIDUAL', 'GROUP', 'UNKNOWN')),
  CONSTRAINT academic_archive_items_unit_confirm_check CHECK (
    (unit_confirmed_by IS NULL) = (unit_confirmed_at IS NULL)
    AND (unit_confirmed_by IS NULL OR unit <> 'UNKNOWN')),
  CONSTRAINT academic_archive_items_version_check CHECK (version_status IN ('FINAL', 'PREVIOUS', 'UNKNOWN')),
  CONSTRAINT academic_archive_items_availability_check
    CHECK (availability IN ('DRIVE', 'SEPARATE_STORAGE', 'MAIL_ONLY', 'EXTERNAL_LINK', 'MISSING')),
  CONSTRAINT academic_archive_items_access_check CHECK (
    access_status IN ('ACCESSIBLE', 'INACCESSIBLE', 'NO_FILE')
    AND (access_status = 'NO_FILE') = (drive_file_id IS NULL)),
  CONSTRAINT academic_archive_items_source_status_check CHECK (source_status IN ('PRESENT', 'MISSING')),
  CONSTRAINT academic_archive_items_link_check CHECK (link_status IN ('UNLINKED', 'LINKED', 'RECHECK'))
);
-- 파일이 없는 항목(NULL)도 같은 출처에서 하나만 허용합니다.
CREATE UNIQUE INDEX IF NOT EXISTS academic_archive_items_source_unique
  ON public.academic_archive_items (source_key, COALESCE(drive_file_id, ''));

-- 승인자가 직접 확인한 학적 연결. 해제는 삭제가 아니라 시각 기록입니다.
CREATE TABLE IF NOT EXISTS public.academic_archive_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.academic_archive_items(id) ON DELETE RESTRICT,
  enrollment_id uuid NOT NULL REFERENCES public.cohort_enrollments(id) ON DELETE RESTRICT,
  linked_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  -- 승인 뒤 파일·메타데이터가 바뀌면 연결마다 다시 확인받습니다.
  needs_recheck boolean NOT NULL DEFAULT false,
  CONSTRAINT academic_archive_links_revoke_check CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS academic_archive_links_active_unique
  ON public.academic_archive_links (item_id, enrollment_id) WHERE revoked_at IS NULL;

-- 승인자가 항목별로 직접 허용한 교수 열람. 시트의 교수명이나 FACULTY 역할로는 만들지 않습니다.
CREATE TABLE IF NOT EXISTS public.academic_archive_faculty_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.academic_archive_items(id) ON DELETE RESTRICT,
  faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  -- 승인자가 선택한 과제·계정 연결·검토자 지정 조합입니다. 재지정 시 승계하지 않습니다.
  review_target text NOT NULL,
  granted_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  -- 허용 뒤 원본이 바뀌면 다시 허용받기 전까지 열람할 수 없습니다.
  needs_recheck boolean NOT NULL DEFAULT false,
  CONSTRAINT academic_archive_faculty_grants_revoke_check CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS academic_archive_faculty_grants_active_unique
  ON public.academic_archive_faculty_grants (item_id, faculty_id) WHERE revoked_at IS NULL;

-- 추가 전용 감사. 파일명·이메일·Drive ID·URL은 저장하지 않습니다.
CREATE TABLE IF NOT EXISTS public.academic_archive_access_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  item_id uuid REFERENCES public.academic_archive_items(id) ON DELETE RESTRICT,
  action text NOT NULL,
  result text NOT NULL,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT academic_archive_access_log_action_check CHECK (action IN
    ('SYNC_APPLY', 'SYNC_INSERT', 'SYNC_UPDATE', 'LINK', 'UNLINK', 'CONFIRM_UNIT', 'VIEW', 'DOWNLOAD',
     'GRANT', 'UNGRANT', 'STUDENT_DOWNLOAD', 'FACULTY_DOWNLOAD')),
  CONSTRAINT academic_archive_access_log_result_check CHECK (result ~ '^[A-Z_]{1,40}$')
);

-- 다른 모양의 같은 이름 표를 조용히 쓰지 않도록 커밋 전에 열·제약 개수·인덱스 존재를 확인합니다.
DO $verification$
DECLARE
  expected record;
BEGIN
  -- 구버전 감사 제약은 새 동작을 기록하지 못하므로 별도 전환 전 설치를 중단합니다.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.academic_archive_access_log'::regclass
      AND conname = 'academic_archive_access_log_action_check'
      AND pg_get_constraintdef(oid) LIKE ALL (ARRAY['%''GRANT''%', '%''UNGRANT''%', '%''STUDENT_DOWNLOAD''%', '%''FACULTY_DOWNLOAD''%'])
  ) THEN RAISE EXCEPTION 'archive_access_log_upgrade_required'; END IF;
  FOR expected IN SELECT * FROM (VALUES
    ('academic_archive_items', 'id:uuid:t,source_type:text:t,source_scope:text:t,source_key:text:t,drive_file_id:text:f,head_revision_id:text:f,md5:text:f,sha256:text:f,mime_type:text:f,size_bytes:bigint:f,file_name:text:t,cohort:integer:f,class_date:date:f,submitted_date:date:f,submitted_time:text:f,professor:text:t,field:text:t,assignment_title:text:t,group_label:text:t,unit:text:t,unit_confirmed_by:uuid:f,unit_confirmed_at:timestamp with time zone:f,submitters:jsonb:t,version_status:text:t,availability:text:t,has_mail_reference:boolean:t,issues:jsonb:t,content_hash:text:t,access_status:text:t,source_status:text:t,link_status:text:t,row_version:integer:t,registered_at:timestamp with time zone:t,updated_at:timestamp with time zone:t', 14),
    ('academic_archive_links', 'id:uuid:t,item_id:uuid:t,enrollment_id:uuid:t,linked_by:uuid:t,linked_at:timestamp with time zone:t,revoked_by:uuid:f,revoked_at:timestamp with time zone:f,needs_recheck:boolean:t', 6),
    ('academic_archive_faculty_grants', 'id:uuid:t,item_id:uuid:t,faculty_id:uuid:t,review_target:text:t,granted_by:uuid:t,granted_at:timestamp with time zone:t,revoked_by:uuid:f,revoked_at:timestamp with time zone:f,needs_recheck:boolean:t', 6),
    ('academic_archive_access_log', 'id:uuid:t,actor_user_id:uuid:t,item_id:uuid:f,action:text:t,result:text:t,correlation_id:uuid:t,created_at:timestamp with time zone:t', 5)
  ) AS shape(name, columns, constraints) LOOP
    IF (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' ||
          CASE WHEN a.attnotnull THEN 't' ELSE 'f' END, ',' ORDER BY a.attnum)
        FROM pg_attribute a WHERE a.attrelid = ('public.' || expected.name)::regclass
          AND a.attnum > 0 AND NOT a.attisdropped) IS DISTINCT FROM expected.columns THEN
      RAISE EXCEPTION 'archive_migration_column_mismatch';
    END IF;
    IF (SELECT count(*) FROM pg_constraint WHERE conrelid = ('public.' || expected.name)::regclass
          AND contype <> 'n' AND convalidated) <> expected.constraints THEN
      RAISE EXCEPTION 'archive_migration_constraint_mismatch';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indisunique AND i.indisvalid
        AND c.relname IN ('academic_archive_items_source_unique', 'academic_archive_links_active_unique',
          'academic_archive_faculty_grants_active_unique')) <> 3 THEN
    RAISE EXCEPTION 'archive_migration_index_mismatch';
  END IF;
END;
$verification$;

-- 이력 보존: 항목·연결은 삭제할 수 없고 감사는 추가만 가능합니다. 파기는 #142 결정 후 별도 SQL로 다룹니다.
CREATE OR REPLACE FUNCTION public.guard_academic_archive_history()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
BEGIN
  RAISE EXCEPTION 'archive_history_immutable';
END;
$guard$;
DROP TRIGGER IF EXISTS academic_archive_items_guard ON public.academic_archive_items;
CREATE TRIGGER academic_archive_items_guard BEFORE DELETE ON public.academic_archive_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_items_truncate_guard ON public.academic_archive_items;
CREATE TRIGGER academic_archive_items_truncate_guard BEFORE TRUNCATE ON public.academic_archive_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_links_guard ON public.academic_archive_links;
CREATE TRIGGER academic_archive_links_guard BEFORE DELETE ON public.academic_archive_links
  FOR EACH ROW EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_links_truncate_guard ON public.academic_archive_links;
CREATE TRIGGER academic_archive_links_truncate_guard BEFORE TRUNCATE ON public.academic_archive_links
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_faculty_grants_guard ON public.academic_archive_faculty_grants;
CREATE TRIGGER academic_archive_faculty_grants_guard BEFORE DELETE ON public.academic_archive_faculty_grants
  FOR EACH ROW EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_faculty_grants_truncate_guard ON public.academic_archive_faculty_grants;
CREATE TRIGGER academic_archive_faculty_grants_truncate_guard BEFORE TRUNCATE ON public.academic_archive_faculty_grants
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_access_log_guard ON public.academic_archive_access_log;
CREATE TRIGGER academic_archive_access_log_guard BEFORE UPDATE OR DELETE ON public.academic_archive_access_log
  FOR EACH ROW EXECUTE FUNCTION public.guard_academic_archive_history();
DROP TRIGGER IF EXISTS academic_archive_access_log_truncate_guard ON public.academic_archive_access_log;
CREATE TRIGGER academic_archive_access_log_truncate_guard BEFORE TRUNCATE ON public.academic_archive_access_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_academic_archive_history();

-- 승인·삭제 상태가 바뀐 계정은 서버 인가 뒤에도 다시 거부합니다.
CREATE OR REPLACE FUNCTION public.require_academic_archive_actor(p_actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $actor$
BEGIN
  PERFORM 1 FROM public.users WHERE id = p_actor AND role::text IN ('ADMIN', 'FACULTY', 'MEMBER') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'archive_forbidden'; END IF;
END;
$actor$;

-- 동기화 반영은 한 문장(한 트랜잭션)입니다. 하나라도 실패하면 전체가 취소됩니다.
-- p_plan = {"inserts": [항목], "updates": [{"id","expectedVersion","row": 항목}]}
CREATE OR REPLACE FUNCTION public.apply_academic_archive_sync(p_actor uuid, p_correlation uuid, p_plan jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $apply$
DECLARE
  entry jsonb;
  item public.academic_archive_items;
  item_id uuid;
  inserted integer := 0;
  updated integer := 0;
BEGIN
  PERFORM public.require_academic_archive_actor(p_actor);
  PERFORM pg_advisory_xact_lock(hashtextextended('hra:academic-archive:apply', 0));
  FOR entry IN SELECT * FROM jsonb_array_elements(p_plan->'updates') LOOP
    item := jsonb_populate_record(NULL::public.academic_archive_items, entry->'row');
    -- 연결 함수와 같은 순서(항목 → 연결)로 잠가 교착을 막습니다.
    PERFORM 1 FROM public.academic_archive_items WHERE id = (entry->>'id')::uuid FOR UPDATE;
    -- 연결 승인 뒤 내용·메타데이터·파일이 달라지면 모든 활성 연결을 다시 확인받습니다.
    IF EXISTS (SELECT 1 FROM public.academic_archive_items t WHERE t.id = (entry->>'id')::uuid
        AND (t.content_hash IS DISTINCT FROM item.content_hash OR t.md5 IS DISTINCT FROM item.md5
          OR t.sha256 IS DISTINCT FROM item.sha256 OR t.head_revision_id IS DISTINCT FROM item.head_revision_id
          OR t.drive_file_id IS DISTINCT FROM item.drive_file_id)) THEN
      UPDATE public.academic_archive_links l SET needs_recheck = true
        WHERE l.item_id = (entry->>'id')::uuid AND l.revoked_at IS NULL;
      IF FOUND THEN
        UPDATE public.academic_archive_items SET link_status = 'RECHECK' WHERE id = (entry->>'id')::uuid;
      END IF;
      UPDATE public.academic_archive_faculty_grants g SET needs_recheck = true
        WHERE g.item_id = (entry->>'id')::uuid AND g.revoked_at IS NULL;
    END IF;
    UPDATE public.academic_archive_items AS t SET
      drive_file_id = item.drive_file_id, head_revision_id = item.head_revision_id, md5 = item.md5,
      sha256 = item.sha256, mime_type = item.mime_type, size_bytes = item.size_bytes,
      file_name = item.file_name, cohort = item.cohort, class_date = item.class_date,
      submitted_date = item.submitted_date, submitted_time = item.submitted_time,
      professor = item.professor, field = item.field, assignment_title = item.assignment_title,
      group_label = item.group_label, submitters = item.submitters, version_status = item.version_status,
      availability = item.availability, has_mail_reference = item.has_mail_reference,
      issues = item.issues, content_hash = item.content_hash, access_status = item.access_status,
      source_status = item.source_status,
      -- 승인자가 확인한 단위는 시트의 '조' 값이 바뀐 경우에만 해제합니다.
      unit = CASE WHEN t.unit_confirmed_by IS NOT NULL AND t.group_label = item.group_label
        THEN t.unit ELSE item.unit END,
      unit_confirmed_by = CASE WHEN t.group_label = item.group_label THEN t.unit_confirmed_by END,
      unit_confirmed_at = CASE WHEN t.group_label = item.group_label THEN t.unit_confirmed_at END,
      row_version = t.row_version + 1, updated_at = now()
    WHERE t.id = (entry->>'id')::uuid AND t.row_version = (entry->>'expectedVersion')::integer;
    IF NOT FOUND THEN RAISE EXCEPTION 'archive_plan_stale'; END IF;
    INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
      VALUES (p_actor, (entry->>'id')::uuid, 'SYNC_UPDATE', 'OK', p_correlation);
    updated := updated + 1;
  END LOOP;
  FOR entry IN SELECT * FROM jsonb_array_elements(p_plan->'inserts') LOOP
    item := jsonb_populate_record(NULL::public.academic_archive_items, entry);
    INSERT INTO public.academic_archive_items(source_scope, source_key, drive_file_id, head_revision_id, md5, sha256,
      mime_type, size_bytes, file_name, cohort, class_date, submitted_date, submitted_time, professor,
      field, assignment_title, group_label, unit, submitters, version_status, availability,
      has_mail_reference, issues, content_hash, access_status, source_status)
    VALUES (item.source_scope, item.source_key, item.drive_file_id, item.head_revision_id, item.md5, item.sha256,
      item.mime_type, item.size_bytes, item.file_name, item.cohort, item.class_date, item.submitted_date,
      item.submitted_time, item.professor, item.field, item.assignment_title, item.group_label, item.unit,
      item.submitters, item.version_status, item.availability, item.has_mail_reference, item.issues,
      item.content_hash, item.access_status, item.source_status)
    RETURNING id INTO item_id;
    INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
      VALUES (p_actor, item_id, 'SYNC_INSERT', 'OK', p_correlation);
    inserted := inserted + 1;
  END LOOP;
  INSERT INTO public.academic_archive_access_log(actor_user_id, action, result, correlation_id)
    VALUES (p_actor, 'SYNC_APPLY', 'OK', p_correlation);
  RETURN jsonb_build_object('inserted', inserted, 'updated', updated);
END;
$apply$;

-- 수동 연결·해제. 이메일·이름으로 찾지 않고 승인자가 고른 학적만 받으며 기수가 같아야 합니다.
CREATE OR REPLACE FUNCTION public.set_academic_archive_link(
  p_actor uuid, p_correlation uuid, p_item uuid, p_enrollment uuid, p_linked boolean, p_expected integer)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, public AS $link$
DECLARE
  item public.academic_archive_items;
  outcome text := 'OK';
BEGIN
  PERFORM public.require_academic_archive_actor(p_actor);
  SELECT * INTO item FROM public.academic_archive_items WHERE id = p_item FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'archive_not_found'; END IF;
  -- 승인자가 본 뒤에 바뀐 항목에는 연결을 기록하지 않습니다.
  IF item.row_version IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'archive_item_stale'; END IF;
  IF p_linked THEN
    IF NOT EXISTS (SELECT 1 FROM public.cohort_enrollments e JOIN public.cohorts c ON c.id = e.cohort_id
        WHERE e.id = p_enrollment AND item.cohort IS NOT NULL
          AND c.name ~ ('^\s*' || item.cohort::text || '\s*기')) THEN
      RAISE EXCEPTION 'archive_cohort_mismatch';
    END IF;
    IF item.unit = 'INDIVIDUAL' AND EXISTS (SELECT 1 FROM public.academic_archive_links
        WHERE item_id = p_item AND enrollment_id <> p_enrollment AND revoked_at IS NULL) THEN
      RAISE EXCEPTION 'archive_individual_conflict';
    END IF;
    INSERT INTO public.academic_archive_links(item_id, enrollment_id, linked_by)
      VALUES (p_item, p_enrollment, p_actor)
      ON CONFLICT (item_id, enrollment_id) WHERE revoked_at IS NULL DO NOTHING;
    IF NOT FOUND THEN
      -- 기존 연결의 재승인은 그 연결 하나만 확인 처리합니다.
      UPDATE public.academic_archive_links SET needs_recheck = false
        WHERE item_id = p_item AND enrollment_id = p_enrollment AND revoked_at IS NULL AND needs_recheck;
      IF NOT FOUND THEN outcome := 'UNCHANGED'; END IF;
    END IF;
  ELSE
    UPDATE public.academic_archive_links SET revoked_by = p_actor, revoked_at = now()
      WHERE item_id = p_item AND enrollment_id = p_enrollment AND revoked_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'archive_not_found'; END IF;
  END IF;
  -- 확인되지 않은 연결이 하나라도 남으면 항목은 LINKED가 아닙니다.
  UPDATE public.academic_archive_items SET
    link_status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM public.academic_archive_links
        WHERE item_id = p_item AND revoked_at IS NULL) THEN 'UNLINKED'
      WHEN EXISTS (SELECT 1 FROM public.academic_archive_links
        WHERE item_id = p_item AND revoked_at IS NULL AND needs_recheck) THEN 'RECHECK'
      ELSE 'LINKED' END,
    row_version = row_version + 1, updated_at = now()
  WHERE id = p_item;
  INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
    VALUES (p_actor, p_item, CASE WHEN p_linked THEN 'LINK' ELSE 'UNLINK' END, outcome, p_correlation);
  RETURN outcome;
END;
$link$;

CREATE OR REPLACE FUNCTION public.confirm_academic_archive_unit(
  p_actor uuid, p_correlation uuid, p_item uuid, p_unit text, p_expected integer)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, public AS $unit$
BEGIN
  PERFORM public.require_academic_archive_actor(p_actor);
  PERFORM 1 FROM public.academic_archive_items WHERE id = p_item FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'archive_not_found'; END IF;
  IF (SELECT row_version FROM public.academic_archive_items WHERE id = p_item) IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'archive_item_stale';
  END IF;
  IF p_unit IS NULL OR p_unit NOT IN ('INDIVIDUAL', 'GROUP') THEN RAISE EXCEPTION 'archive_invalid_unit'; END IF;
  IF p_unit = 'INDIVIDUAL' AND (SELECT count(*) FROM public.academic_archive_links
      WHERE item_id = p_item AND revoked_at IS NULL) > 1 THEN
    RAISE EXCEPTION 'archive_individual_conflict';
  END IF;
  UPDATE public.academic_archive_items SET unit = p_unit, unit_confirmed_by = p_actor,
    unit_confirmed_at = now(), row_version = row_version + 1, updated_at = now() WHERE id = p_item;
  INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
    VALUES (p_actor, p_item, 'CONFIRM_UNIT', 'OK', p_correlation);
  RETURN 'OK';
END;
$unit$;

CREATE OR REPLACE FUNCTION public.log_academic_archive_access(
  p_actor uuid, p_correlation uuid, p_item uuid, p_action text, p_result text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $log$
BEGIN
  PERFORM public.require_academic_archive_actor(p_actor);
  IF p_action IS NULL OR p_action NOT IN ('VIEW', 'DOWNLOAD') THEN RAISE EXCEPTION 'archive_invalid_action'; END IF;
  INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
    VALUES (p_actor, p_item, p_action, p_result, p_correlation);
END;
$log$;

-- 학생이 지금 열람할 수 있는 항목. 목록·다운로드·감사가 모두 이 판정 하나를 씁니다.
-- 본인 계정의 유효 학적에 직접 연결되고 재확인이 필요 없는 최종본만이며, 이름·이메일·조 표기는 보지 않습니다.
CREATE OR REPLACE FUNCTION public.list_academic_archive_student_items(p_user uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $student$
  SELECT i.id FROM public.academic_archive_items i
  WHERE i.source_status = 'PRESENT' AND i.version_status = 'FINAL' AND EXISTS (
    SELECT 1 FROM public.academic_archive_links l
    JOIN public.cohort_enrollments e ON e.id = l.enrollment_id
    JOIN public.cohorts c ON c.id = e.cohort_id
    JOIN public.academic_students s ON s.id = e.student_id
    JOIN public.users u ON u.id = s.user_id
    WHERE l.item_id = i.id AND l.revoked_at IS NULL AND NOT l.needs_recheck
      AND s.user_id = p_user AND u.role::text = 'MEMBER'
      AND e.status::text = 'ENROLLED' AND e.ended_at IS NULL AND e.enrolled_at <= now() AND e.created_at <= now()
      AND i.cohort IS NOT NULL AND c.name ~ ('^\s*' || i.cohort::text || '\s*기'));
$student$;

-- #161 지정과 계정 연결이 같은 교수에게 유효하고, 원본 기수와 과제 기수가 일치해야 합니다.
-- 승인 당시 세 식별자를 모두 보존하여 재연결·재지정이 과거 허용을 되살리지 않도록 합니다.
CREATE OR REPLACE FUNCTION public.list_academic_archive_grantable_faculty(p_item uuid)
RETURNS TABLE (faculty_id uuid, user_id uuid, target text, assignment_title text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $grantable$
BEGIN
  IF to_regprocedure('public.can_review_assignment(uuid,uuid)') IS NULL
    OR to_regclass('public.academic_faculty_account_links') IS NULL
    OR to_regclass('public.academic_class_reviewer_designations') IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT l.faculty_id, l.user_id, a.id::text || ':' || l.id::text || ':' || d.id::text, a.title::text
    FROM public.academic_archive_items i
    JOIN public.cohorts c ON c.name ~ ('^\s*' || i.cohort::text || '\s*기')
    JOIN public.assignments a ON a.cohort_id = c.id
    JOIN public.schedule_events e ON e.id = a.schedule_event_id AND e.cohort_id = c.id
    JOIN public.academic_class_reviewer_designations d ON d.schedule_event_id = e.id
      AND (d.schedule_session_id IS NULL OR d.schedule_session_id = a.schedule_session_id)
    JOIN public.academic_faculty_account_links l ON l.faculty_id = d.faculty_id
    WHERE i.id = p_item AND i.source_status = 'PRESENT' AND i.version_status = 'FINAL'
      AND i.class_date = (e.event_date AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Seoul')::date
      AND d.valid_from <= now() AND (d.valid_to IS NULL OR now() < d.valid_to)
      AND l.valid_from <= now() AND (l.valid_to IS NULL OR now() < l.valid_to)
      AND d.designated_by_user_id <> l.user_id AND public.can_review_assignment(l.user_id, a.id);
END;
$grantable$;

-- 목록·검색·단건·다운로드 감사에서 같은 현재 권한을 확인합니다.
CREATE OR REPLACE FUNCTION public.list_academic_archive_faculty_items(p_user uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $faculty$
  SELECT g.item_id FROM public.academic_archive_faculty_grants g
    JOIN LATERAL public.list_academic_archive_grantable_faculty(g.item_id) f
      ON f.faculty_id = g.faculty_id AND f.target = g.review_target
    WHERE g.revoked_at IS NULL AND NOT g.needs_recheck AND f.user_id = p_user;
$faculty$;

-- 교수 열람 허용·철회. 학적 연결과 같이 승인자가 본 버전에서만 기록합니다.
CREATE OR REPLACE FUNCTION public.set_academic_archive_faculty_grant(
  p_actor uuid, p_correlation uuid, p_item uuid, p_faculty uuid, p_granted boolean, p_expected integer, p_target text)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, public AS $grant$
DECLARE
  item public.academic_archive_items;
  outcome text := 'OK';
BEGIN
  PERFORM public.require_academic_archive_actor(p_actor);
  SELECT * INTO item FROM public.academic_archive_items WHERE id = p_item FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'archive_not_found'; END IF;
  IF item.row_version IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'archive_item_stale'; END IF;
  IF p_granted THEN
    IF item.version_status <> 'FINAL' THEN RAISE EXCEPTION 'archive_not_grantable'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.list_academic_archive_grantable_faculty(p_item) f
        WHERE f.faculty_id = p_faculty AND f.target = p_target) THEN
      RAISE EXCEPTION 'archive_faculty_unlinked';
    END IF;
    INSERT INTO public.academic_archive_faculty_grants(item_id, faculty_id, review_target, granted_by)
      VALUES (p_item, p_faculty, p_target, p_actor)
      ON CONFLICT (item_id, faculty_id) WHERE revoked_at IS NULL DO NOTHING;
    IF NOT FOUND THEN
      UPDATE public.academic_archive_faculty_grants SET needs_recheck = false
        WHERE item_id = p_item AND faculty_id = p_faculty AND review_target = p_target AND revoked_at IS NULL AND needs_recheck;
      IF NOT FOUND THEN outcome := 'UNCHANGED'; END IF;
    END IF;
  ELSE
    UPDATE public.academic_archive_faculty_grants SET revoked_by = p_actor, revoked_at = now()
      WHERE item_id = p_item AND faculty_id = p_faculty AND revoked_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'archive_not_found'; END IF;
  END IF;
  UPDATE public.academic_archive_items SET row_version = row_version + 1, updated_at = now() WHERE id = p_item;
  INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
    VALUES (p_actor, p_item, CASE WHEN p_granted THEN 'GRANT' ELSE 'UNGRANT' END, outcome, p_correlation);
  RETURN outcome;
END;
$grant$;

-- 학생·교수 다운로드 감사. 승인자용 함수와 달리 연결·허용을 기록 시점에 다시 판정합니다.
-- 'FAILED'는 같은 상관 ID로 이미 인가된 요청의 실패만 남기며, 그사이 철회돼도 기록합니다.
CREATE OR REPLACE FUNCTION public.log_academic_archive_portal_download(
  p_user uuid, p_audience text, p_correlation uuid, p_item uuid, p_result text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $portal$
BEGIN
  IF p_audience IS NULL OR p_audience NOT IN ('STUDENT', 'FACULTY') OR p_result IS NULL
    OR p_result NOT IN ('AUTHORIZED', 'NOT_DOWNLOADABLE', 'FAILED') THEN
    RAISE EXCEPTION 'archive_invalid_action';
  END IF;
  IF p_result = 'FAILED' THEN
    IF NOT EXISTS (SELECT 1 FROM public.academic_archive_access_log
        WHERE correlation_id = p_correlation AND actor_user_id = p_user AND item_id = p_item
          AND action = p_audience || '_DOWNLOAD') THEN
      RAISE EXCEPTION 'archive_forbidden';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.list_academic_archive_student_items(p_user) AS s(id)
      WHERE p_audience = 'STUDENT' AND s.id = p_item
    UNION ALL
    SELECT 1 FROM public.list_academic_archive_faculty_items(p_user) AS f(id)
      WHERE p_audience = 'FACULTY' AND f.id = p_item) THEN
    RAISE EXCEPTION 'archive_forbidden';
  END IF;
  INSERT INTO public.academic_archive_access_log(actor_user_id, item_id, action, result, correlation_id)
    VALUES (p_user, p_item, p_audience || '_DOWNLOAD', p_result, p_correlation);
END;
$portal$;

REVOKE ALL ON FUNCTION public.guard_academic_archive_history() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_academic_archive_student_items(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_academic_archive_faculty_items(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_academic_archive_grantable_faculty(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_academic_archive_faculty_grant(uuid, uuid, uuid, uuid, boolean, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_academic_archive_portal_download(uuid, text, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.require_academic_archive_actor(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_academic_archive_sync(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_academic_archive_link(uuid, uuid, uuid, uuid, boolean, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_academic_archive_unit(uuid, uuid, uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_academic_archive_access(uuid, uuid, uuid, text, text) FROM PUBLIC;
COMMIT;
