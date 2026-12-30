/** 자료 한 건의 상세·버전·학적 수동 연결 화면입니다. 조회는 감사에 남습니다. */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isArchiveEnabled } from "@/features/academics/archive/authorization";
import {
  ArchiveServiceError,
  getArchiveItem,
} from "@/features/academics/archive/application-service";
import {
  AVAILABILITY_LABELS,
  ISSUE_LABELS,
  LINK_LABELS,
  SOURCE_KEY_NOTICE,
  UNIT_LABELS,
  VERSION_LABELS,
  formatSize,
  unavailableReason,
} from "@/features/academics/archive/labels";
import { formatKstDateTime } from "@/lib/date-time";
import { FacultyForms } from "../_components/faculty-forms";
import { LinkForms } from "../_components/link-forms";

export const metadata: Metadata = { title: "과거 과제 상세" };
export const dynamic = "force-dynamic";

async function load(id: string) {
  try {
    return await getArchiveItem(id);
  } catch (error) {
    if (
      error instanceof ArchiveServiceError &&
      (error.code === "NOT_FOUND" || error.code === "INVALID_INPUT")
    ) {
      notFound();
    }
    throw error;
  }
}

export default async function ArchiveItemPage({ params }: { params: Promise<{ id: string }> }) {
  // layout과 병렬로 실행되므로 화면에서도 먼저 확인합니다.
  if (!isArchiveEnabled()) notFound();
  const item = await load((await params).id);
  const reason = unavailableReason(item);
  const facts = [
    ["기수", item.cohort === null ? "미확인" : `${item.cohort}기`],
    ["수업일", item.classDate ?? "미확인"],
    ["제출일", [item.submittedDate ?? "미확인", item.submittedTime].filter(Boolean).join(" ")],
    ["분야", item.field || "미확인"],
    ["담당교수", item.professor || "미확인"],
    ["조", item.groupLabel || "표기 없음"],
    ["과제 구분", `${UNIT_LABELS[item.unit]}${item.unitConfirmed ? " (확인함)" : " (미확인)"}`],
    ["버전", VERSION_LABELS[item.versionStatus]],
    ["연결 상태", LINK_LABELS[item.linkStatus]],
    ["보관 위치", AVAILABILITY_LABELS[item.availability]],
    ["파일", item.fileName || "파일 이름 없음"],
    ["크기", formatSize(item.sizeBytes)],
    ["형식", item.mimeType ?? "미확인"],
    ["등록 시각(한국 시간)", formatKstDateTime(new Date(item.registeredAt))],
  ];

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <Link href="/admin/academics/archive" className="text-sm underline">
          목록으로
        </Link>
        <h1 className="break-words text-3xl font-bold">
          {item.assignmentTitle || "(과제명 없음)"}
        </h1>
        {reason ? (
          <p role="status" className="text-amber-800">
            내려받을 수 없습니다: {reason}
          </p>
        ) : (
          <a
            href={`/api/academic/archive/${item.id}/file`}
            className="inline-block rounded bg-[#1a1a1a] px-4 py-2 text-white"
          >
            원본 내려받기
          </a>
        )}
        {item.sourceStatus === "MISSING" && (
          <p className="text-sm text-[#666666]">{SOURCE_KEY_NOTICE}</p>
        )}
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        {facts.map(([term, value]) => (
          <div key={term} className="min-w-0 border-b border-[#D9D9D9] pb-2">
            <dt className="text-sm text-[#666666]">{term}</dt>
            <dd className="break-all">{value}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="archive-submitters" className="space-y-2">
        <h2 id="archive-submitters" className="text-xl font-bold">
          시트의 제출자 표기
        </h2>
        <p className="text-sm text-[#666666]">
          표기일 뿐 계정·학적이 확인된 것은 아닙니다. 이름이나 이메일로 자동 연결하지 않습니다.
        </p>
        <ul className="list-disc pl-5">
          {item.submitters.map((submitter) => (
            <li key={`${submitter.label}/${submitter.email}`} className="break-all">
              {submitter.label}
              {submitter.email && ` (${submitter.email})`}
            </li>
          ))}
        </ul>
        {item.submitters.length === 0 && <p>제출자 표기가 없습니다.</p>}
        {item.issues.length > 0 && (
          <p className="text-sm text-amber-800">
            확인할 점: {item.issues.map((issue) => ISSUE_LABELS[issue]).join(", ")}
          </p>
        )}
      </section>

      <section aria-labelledby="archive-versions" className="space-y-2">
        <h2 id="archive-versions" className="text-xl font-bold">
          같은 과제·제출자의 다른 버전
        </h2>
        {item.versions.length === 0 ? (
          <p>다른 버전이 없습니다.</p>
        ) : (
          <ul className="space-y-1">
            {item.versions.map((version) => (
              <li key={version.id} className="break-all">
                <Link href={`/admin/academics/archive/${version.id}`} className="underline">
                  {VERSION_LABELS[version.versionStatus]} ·{" "}
                  {version.submittedDate ?? "제출일 미확인"} ·{" "}
                  {version.fileName || "파일 이름 없음"}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <LinkForms
        key={item.id}
        itemId={item.id}
        rowVersion={item.rowVersion}
        unit={item.unit}
        links={item.links}
        candidates={item.candidates}
      />

      {item.faculty && (
        <FacultyForms
          key={`faculty-${item.id}`}
          itemId={item.id}
          rowVersion={item.rowVersion}
          previous={item.versionStatus === "PREVIOUS"}
          {...item.faculty}
        />
      )}
    </div>
  );
}
