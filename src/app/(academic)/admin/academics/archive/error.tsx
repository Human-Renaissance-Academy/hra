"use client";
/** 아카이브 조회 실패 안내입니다. 내부 오류 내용은 표시하지 않습니다. */
export default function ArchiveLoadError({ reset }: { reset: () => void }) {
  return (
    <div role="alert" className="space-y-3">
      <p>아카이브를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</p>
      <button type="button" onClick={reset} className="rounded border border-[#D9D9D9] px-4 py-2">
        다시 시도
      </button>
    </div>
  );
}
