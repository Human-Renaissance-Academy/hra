/** 열람을 허용받은 교수의 과거 과제 읽기 전용 화면입니다. 플래그가 꺼져 있으면 404입니다. */
import type { Metadata } from "next";
import { PortalArchive } from "../_components/portal-archive";

export const metadata: Metadata = { title: "담당 과거 과제" };
export const dynamic = "force-dynamic";

export default async function FacultyArchivePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <PortalArchive audience="FACULTY" searchParams={await searchParams} />;
}
