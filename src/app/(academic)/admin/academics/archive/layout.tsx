/**
 * 과거 과제 아카이브(16~20기) 화면의 공통 경계입니다.
 * 플래그가 꺼져 있으면 404이며, 지정 승인자 확인은 상위 proxy·학사 layout과 각 서비스 호출이 수행합니다.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { isArchiveEnabled } from "@/features/academics/archive/authorization";

export default function ArchiveLayout({ children }: { children: React.ReactNode }) {
  if (!isArchiveEnabled()) notFound();
  return (
    <div className="space-y-6">
      <div className="space-y-2 rounded border border-[#D9D9D9] bg-[#f7f7f7] p-4 text-sm">
        <p className="font-bold">과거 자료 보관함 — 현재 과제 현황이 아닙니다.</p>
        <p className="text-[#666666]">
          16~20기의 과거 제출 자료를 읽기 전용으로 보여 줍니다. 과제 관리의 제출 상태·미제출자
          집계에는 반영되지 않습니다.
        </p>
      </div>
      <nav aria-label="아카이브 메뉴" className="flex flex-wrap gap-4 text-sm">
        <Link href="/admin/academics/archive" className="font-bold underline">
          자료 목록
        </Link>
        <Link href="/admin/academics/archive/sync" className="font-bold underline">
          원본 동기화
        </Link>
      </nav>
      {children}
    </div>
  );
}
