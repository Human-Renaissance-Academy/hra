"use client";
/** 승인자가 항목 하나의 교수 열람을 직접 허용·철회합니다. */
import { useActionState } from "react";
import { updateArchiveItem, type ArchiveFormState } from "@/features/academics/archive/actions";
import type { ArchiveFacultyAccess } from "@/features/academics/archive/application-service";

interface Props extends ArchiveFacultyAccess {
  itemId: string;
  rowVersion: number;
  /** 이전 버전은 새로 허용할 수 없습니다. */
  previous: boolean;
}

export function FacultyForms({ itemId, rowVersion, previous, grants, candidates }: Props) {
  const [state, action, pending] = useActionState<ArchiveFormState, FormData>(
    updateArchiveItem,
    {},
  );
  const hidden = (intent: string, facultyId?: string) => (
    <>
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="expectedVersion" value={rowVersion} />
      <input type="hidden" name="intent" value={intent} />
      {facultyId && <input type="hidden" name="facultyId" value={facultyId} />}
    </>
  );

  return (
    <section aria-labelledby="archive-faculty" className="space-y-3">
      <h2 id="archive-faculty" className="text-xl font-bold">
        교수 열람 허용
      </h2>
      <p className="text-sm text-[#666666]">
        시트의 담당교수 표기로는 열람할 수 없습니다. 여기서 허용한 교수만 이 자료를 볼 수 있습니다.
      </p>
      {state.error && (
        <p role="alert" className="rounded border border-red-700 p-3 text-red-700">
          {state.error}
        </p>
      )}
      {state.success && <p role="status">{state.success}</p>}

      <ul aria-label="열람을 허용한 교수" className="space-y-2">
        {grants.map((grant) => (
          <li key={grant.facultyId} className="flex flex-wrap items-center gap-3">
            <span className="break-all">{grant.name}</span>
            {!grant.linked && <span className="text-sm text-amber-800">계정 연결 만료</span>}
            {grant.needsRecheck && (
              <>
                <span className="text-sm text-amber-800">원본 변경 · 재확인 필요</span>
                <form action={action}>
                  {hidden("grant", grant.facultyId)}
                  <button
                    type="submit"
                    disabled={pending}
                    className="rounded border border-[#D9D9D9] px-3 py-2 disabled:opacity-60"
                    aria-label={`${grant.name} 열람 다시 허용`}
                  >
                    다시 허용
                  </button>
                </form>
              </>
            )}
            <form action={action}>
              {hidden("ungrant", grant.facultyId)}
              <button
                type="submit"
                disabled={pending}
                className="rounded border border-red-700 px-3 py-2 text-red-700 disabled:opacity-60"
                aria-label={`${grant.name} 열람 철회`}
              >
                열람 철회
              </button>
            </form>
          </li>
        ))}
      </ul>
      {grants.length === 0 && <p>열람을 허용한 교수가 없습니다.</p>}

      {previous ? (
        <p className="text-sm text-[#666666]">이전 버전은 교수에게 열람을 허용할 수 없습니다.</p>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-[#666666]">더 허용할 수 있는 계정 연결 교수가 없습니다.</p>
      ) : (
        <form action={action} className="flex flex-wrap items-end gap-3">
          {hidden("grant")}
          <label className="flex min-w-0 flex-col gap-1">
            허용할 교수
            <select
              name="facultyId"
              required
              defaultValue=""
              className="w-full min-w-0 max-w-full rounded border border-[#D9D9D9] bg-white p-2"
            >
              <option value="" disabled>
                교수를 직접 선택하세요
              </option>
              {candidates.map((candidate) => (
                <option key={candidate.facultyId} value={candidate.facultyId}>
                  {candidate.name} · 식별자 끝 {candidate.facultyId.slice(-8)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={pending}
            className="rounded bg-[#1a1a1a] px-4 py-2 text-white disabled:opacity-60"
          >
            열람 허용
          </button>
        </form>
      )}
    </section>
  );
}
