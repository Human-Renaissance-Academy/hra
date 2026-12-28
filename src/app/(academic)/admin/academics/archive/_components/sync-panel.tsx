"use client";
/** 미리보기 → 확인 → 반영 순서의 동기화 조작부입니다. */
import Link from "next/link";
import { useActionState } from "react";
import { syncArchive, type ArchiveSyncState } from "@/features/academics/archive/actions";
import { CATEGORY_LABELS, ISSUE_LABELS } from "@/features/academics/archive/labels";

export function SyncPanel() {
  const [state, action, pending] = useActionState<ArchiveSyncState, FormData>(syncArchive, {});
  const { preview } = state;
  const changes = preview ? preview.writes.inserts + preview.writes.updates : 0;

  return (
    <div className="space-y-6">
      <form action={action}>
        <input type="hidden" name="intent" value="preview" />
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-[#1a1a1a] px-4 py-2 text-white disabled:opacity-60"
        >
          {preview ? "다시 미리 보기" : "미리 보기"}
        </button>
      </form>
      {pending && <p role="status">원본을 확인하는 중입니다…</p>}
      {state.error && (
        <p role="alert" className="text-red-700">
          {state.error}
        </p>
      )}
      {state.applied && (
        <p role="status">
          반영했습니다. 추가 {state.applied.inserted}건 · 갱신 {state.applied.updated}건.{" "}
          <Link href="/admin/academics/archive" className="text-[#2563EB] underline">
            자료 목록 확인
          </Link>
        </p>
      )}

      {preview && (
        <section aria-labelledby="archive-preview" className="space-y-4">
          <h2 id="archive-preview" className="text-xl font-bold">
            미리보기 결과 (저장 전)
          </h2>
          <p>
            이 원본에서 확인한 기수:{" "}
            {preview.cohorts.covered.map((cohort) => `${cohort}기`).join(", ") || "없음"}
          </p>
          {preview.cohorts.unverified.length > 0 && (
            <p className="rounded border border-amber-600 p-3 text-amber-800">
              확인하지 못한 기수:{" "}
              {preview.cohorts.unverified.map((cohort) => `${cohort}기`).join(", ")}. 폴더에 파일이
              있어도 이 관리 시트에 없으면 동기화하지 않습니다. 과제가 없다는 뜻이 아닙니다.
            </p>
          )}
          {preview.otherSourceItems > 0 && (
            <p className="rounded border border-amber-600 p-3 text-amber-800">
              다른 원본(시트 문서·탭)에서 저장한 항목 {preview.otherSourceItems}건은 이번 동기화에서
              바꾸지 않습니다. 시트 설정을 바꾼 것이 아닌지 확인해 주세요.
            </p>
          )}
          <p>
            저장 예정: 추가 {preview.writes.inserts}건 · 갱신 {preview.writes.updates}건
          </p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {Object.entries(CATEGORY_LABELS).map(([category, label]) => (
              <div key={category} className="rounded border border-[#D9D9D9] p-3">
                <dt className="text-sm text-[#666666]">{label}</dt>
                <dd className="text-xl font-bold">
                  {preview.summary[category as keyof typeof CATEGORY_LABELS]}
                </dd>
              </div>
            ))}
          </dl>
          {preview.entries.length > 0 && (
            <details>
              <summary className="cursor-pointer font-bold">
                확인할 항목 {preview.total}건
                {preview.total > preview.entries.length && ` (앞 ${preview.entries.length}건 표시)`}
              </summary>
              <ul className="mt-3 space-y-2 text-sm">
                {preview.entries.map((entry, index) => (
                  <li key={index} className="border-b border-[#D9D9D9] pb-2">
                    <span className="font-bold">
                      {entry.rowNumber === null ? "시트에 없음" : `시트 ${entry.rowNumber}행`}
                    </span>
                    {" · "}
                    {entry.categories.map((category) => CATEGORY_LABELS[category]).join(", ")}
                    {entry.issues.length > 0 &&
                      ` — ${entry.issues.map((issue) => ISSUE_LABELS[issue]).join(", ")}`}
                    {entry.itemId && (
                      <>
                        {" "}
                        <Link
                          href={`/admin/academics/archive/${entry.itemId}`}
                          className="underline"
                        >
                          저장된 항목 보기
                        </Link>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="break-all text-sm text-[#666666]">계획 식별값: {preview.planHash}</p>

          {changes === 0 ? (
            <p>저장할 변경이 없습니다.</p>
          ) : !preview.applyAllowed ? (
            <p className="rounded border border-amber-600 p-3 text-amber-800">
              이 계획은 아직 반영할 수 없습니다. 운영 책임자가 내용을 검토하고 위 계획 식별값을 서버
              설정에 승인해야 합니다.
            </p>
          ) : (
            <form action={action} className="space-y-3 rounded border border-[#D9D9D9] p-4">
              <input type="hidden" name="intent" value="apply" />
              <input type="hidden" name="planHash" value={preview.planHash} />
              <label className="flex items-start gap-2">
                <input type="checkbox" name="confirm" required className="mt-1 h-4 w-4 shrink-0" />
                미리보기의 추가·갱신 건수와 검토 항목을 확인했습니다.
              </label>
              <button
                type="submit"
                disabled={pending}
                className="rounded bg-[#1a1a1a] px-4 py-2 text-white disabled:opacity-60"
              >
                확인한 계획 반영
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
