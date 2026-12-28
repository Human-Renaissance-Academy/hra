/** 지정 승인자가 원본을 미리 보고(쓰기 없음) 허용된 경우에만 반영하는 화면입니다. */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  isArchiveEnabled,
  requireArchiveApprover,
} from "@/features/academics/archive/authorization";
import { SOURCE_KEY_NOTICE } from "@/features/academics/archive/labels";
import { SyncPanel } from "../_components/sync-panel";

export const metadata: Metadata = { title: "아카이브 원본 동기화" };
export const dynamic = "force-dynamic";
/** 원본 전체를 읽는 작업이 화면의 Server Action에서 실행됩니다. */
export const maxDuration = 60;

export default async function ArchiveSyncPage() {
  // layout과 병렬로 실행되므로 화면에서도 먼저 확인합니다.
  if (!isArchiveEnabled()) notFound();
  await requireArchiveApprover();
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold">원본 동기화</h1>
      <p className="text-[#666666]">
        관리 시트와 Drive 를 읽어 저장할 내용을 비교합니다. 미리보기는 아무것도 저장하지 않습니다.
        자동 실행은 없으며, 원본에서 사라진 자료도 삭제하지 않고 상태만 바꿉니다.
      </p>
      <p className="rounded border border-amber-600 p-3 text-sm text-amber-800">
        {SOURCE_KEY_NOTICE}
      </p>
      <SyncPanel />
    </div>
  );
}
