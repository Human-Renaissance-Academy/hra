"use client";
/** 승인자가 직접 고른 학적만 연결·재승인·해제하고 개인/조 구분을 확인합니다. */
import { useActionState } from "react";
import {
  DUPLICATE_NAME_NOTICE,
  hasDuplicateNames,
  studentLabel,
} from "@/features/academics/archive/labels";
import { updateArchiveItem, type ArchiveFormState } from "@/features/academics/archive/actions";
import type {
  ArchiveEnrollmentOption,
  ArchiveLinkDetail,
} from "@/features/academics/archive/application-service";

interface Props {
  itemId: string;
  /** 화면에서 본 항목의 버전. 그 뒤에 바뀌면 저장하지 않습니다. */
  rowVersion: number;
  unit: "INDIVIDUAL" | "GROUP" | "UNKNOWN";
  links: ArchiveLinkDetail[];
  candidates: ArchiveEnrollmentOption[];
}

const control = "max-w-full rounded border border-[#D9D9D9] bg-white p-2";
const secondary = "rounded border border-[#D9D9D9] px-4 py-2 disabled:opacity-60";

export function LinkForms({ itemId, rowVersion, unit, links, candidates }: Props) {
  const [state, action, pending] = useActionState<ArchiveFormState, FormData>(
    updateArchiveItem,
    {},
  );
  const linked = new Set(links.map((link) => link.enrollmentId));
  const selectable = candidates.filter((candidate) => !linked.has(candidate.enrollmentId));
  const hidden = (intent: string, enrollmentId?: string) => (
    <>
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="expectedVersion" value={rowVersion} />
      <input type="hidden" name="intent" value={intent} />
      {enrollmentId && <input type="hidden" name="enrollmentId" value={enrollmentId} />}
    </>
  );

  return (
    <section aria-labelledby="archive-links" className="space-y-4">
      <h2 id="archive-links" className="text-xl font-bold">
        학적 연결
      </h2>
      {state.error && (
        <p role="alert" className="rounded border border-red-700 p-3 text-red-700">
          {state.error}
        </p>
      )}
      {state.success && <p role="status">{state.success}</p>}
      {links.some((link) => link.needsRecheck) && (
        <p className="text-amber-800">
          연결한 뒤 원본이 바뀌었습니다. 연결마다 내용을 확인해 다시 승인하거나 해제하세요.
        </p>
      )}
      {unit === "GROUP" && (
        <p className="text-sm text-[#666666]">
          조별 과제의 연결은 선택한 학생 한 명에게만 기록됩니다. 조원 전원의 실적으로 보지 않습니다.
        </p>
      )}

      <form action={action} className="flex flex-wrap items-end gap-3">
        {hidden("unit")}
        <label className="flex flex-col gap-1">
          과제 구분
          <select
            key={unit}
            name="unit"
            required
            defaultValue={unit === "UNKNOWN" ? "" : unit}
            className={control}
          >
            <option value="" disabled>
              선택하세요
            </option>
            <option value="INDIVIDUAL">개인</option>
            <option value="GROUP">조별</option>
          </select>
        </label>
        <button type="submit" disabled={pending} className={secondary}>
          구분 확인
        </button>
      </form>

      <ul aria-label="연결된 학적" className="space-y-2">
        {links.map((link) => (
          <li key={link.enrollmentId} className="flex flex-wrap items-center gap-3">
            <span>{studentLabel(link.displayName, link.studentId, link.cohortName)}</span>
            {link.needsRecheck && (
              <>
                <span className="text-sm text-amber-800">재확인 필요</span>
                <form action={action}>
                  {hidden("link", link.enrollmentId)}
                  <button
                    type="submit"
                    disabled={pending}
                    className={secondary}
                    aria-label={`${link.displayName} 연결 다시 승인`}
                  >
                    다시 승인
                  </button>
                </form>
              </>
            )}
            <form action={action}>
              {hidden("unlink", link.enrollmentId)}
              <button
                type="submit"
                disabled={pending}
                className="rounded border border-red-700 px-3 py-2 text-red-700 disabled:opacity-60"
                aria-label={`${link.displayName} 연결 해제`}
              >
                연결 해제
              </button>
            </form>
          </li>
        ))}
      </ul>
      {links.length === 0 && <p>연결된 학적이 없습니다(미연결).</p>}

      {selectable.length === 0 ? (
        <p className="text-sm text-[#666666]">더 연결할 수 있는 같은 기수의 학적이 없습니다.</p>
      ) : (
        <form action={action} className="space-y-3 rounded border border-[#D9D9D9] p-4">
          {hidden("link")}
          {hasDuplicateNames(candidates) && (
            <p className="text-sm text-amber-800">{DUPLICATE_NAME_NOTICE}</p>
          )}
          <label className="flex min-w-0 flex-col gap-1">
            연결할 학생
            <select
              name="enrollmentId"
              required
              defaultValue=""
              className={`${control} w-full min-w-0`}
            >
              <option value="" disabled>
                학생을 직접 선택하세요
              </option>
              {selectable.map((candidate) => (
                <option key={candidate.enrollmentId} value={candidate.enrollmentId}>
                  {studentLabel(candidate.displayName, candidate.studentId, candidate.cohortName)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" required className="mt-1 h-4 w-4 shrink-0" />
            근거를 확인했으며 이 자료가 선택한 학생의 것임을 승인합니다.
          </label>
          <button
            type="submit"
            disabled={pending}
            className="rounded bg-[#1a1a1a] px-4 py-2 text-white disabled:opacity-60"
          >
            {pending ? "처리 중…" : "연결 승인"}
          </button>
        </form>
      )}
    </section>
  );
}
