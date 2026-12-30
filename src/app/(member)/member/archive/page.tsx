/** 학생 본인의 과거 과제 읽기 전용 화면입니다. 플래그가 꺼져 있으면 404입니다. */
import type { Metadata } from "next";
import { PortalArchive } from "./_components/portal-archive";

export const metadata: Metadata = { title: "내 과거 과제" };
export const dynamic = "force-dynamic";

export default async function StudentArchivePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <PortalArchive audience="STUDENT" searchParams={await searchParams} />;
}
