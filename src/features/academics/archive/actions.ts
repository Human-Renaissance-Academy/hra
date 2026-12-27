"use server";
/**
 * 아카이브 화면의 Server Action입니다. 인가·검증·트랜잭션은 application-service가 매 호출 수행합니다.
 * 클라이언트로 돌려주는 값에는 sourceKey·Drive 파일 ID·공급자 오류 원문을 담지 않습니다.
 */
import { revalidatePath } from "next/cache";
import { logServerError } from "@/lib/errors";
import {
  applyArchiveSync,
  confirmArchiveUnit,
  linkArchiveItem,
  previewArchiveSync,
  unlinkArchiveItem,
} from "./application-service";
import { ArchiveServiceError, type ArchiveServiceErrorCode } from "./authorization";
import type { ArchiveIssue } from "./contracts";
import type { ArchiveCategory } from "./sync-planner";

const PATH = "/admin/academics/archive";
/** 화면에 나열하는 검토 대상의 상한. 분류별 건수는 전체 기준입니다. */
const MAX_ENTRIES = 200;

const MESSAGES: Partial<Record<ArchiveServiceErrorCode, string>> = {
  DISABLED: "아카이브 기능이 꺼져 있습니다.",
  FORBIDDEN: "학사 운영 책임자만 사용할 수 있습니다.",
  INVALID_INPUT: "입력 내용을 확인해 주세요.",
  NOT_FOUND: "대상을 찾을 수 없습니다. 화면을 새로고침해 주세요.",
  COHORT_MISMATCH: "항목과 같은 기수의 학적만 연결할 수 있습니다.",
  INDIVIDUAL_CONFLICT: "개인 과제에는 한 명만 연결할 수 있습니다.",
  PLAN_STALE: "미리보기 이후 원본이나 저장 내용이 바뀌었습니다. 다시 미리 보세요.",
  ITEM_STALE:
    "화면을 연 뒤 이 항목이 바뀌어 저장하지 않았습니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.",
  APPLY_NOT_ALLOWED: "이 계획은 검토·승인 설정이 없어 반영할 수 없습니다.",
  NOT_CONFIGURED: "원본 연결 설정이 없어 동기화할 수 없습니다.",
};
const FALLBACK = "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";

function message(error: unknown): string {
  if (error instanceof ArchiveServiceError) return MESSAGES[error.code] ?? FALLBACK;
  logServerError("academic-archive/action", error);
  return FALLBACK;
}

export interface ArchivePreviewView {
  planHash: string;
  applyAllowed: boolean;
  summary: Record<ArchiveCategory, number>;
  writes: { inserts: number; updates: number };
  total: number;
  entries: {
    itemId: string | null;
    rowNumber: number | null;
    categories: ArchiveCategory[];
    issues: ArchiveIssue[];
  }[];
}
export interface ArchiveSyncState {
  preview?: ArchivePreviewView;
  applied?: { inserted: number; updated: number };
  error?: string;
}

export async function syncArchive(
  _previous: ArchiveSyncState,
  formData: FormData,
): Promise<ArchiveSyncState> {
  try {
    if (formData.get("intent") === "apply") {
      if (formData.get("confirm") !== "on") return { error: "미리보기 확인란을 선택해 주세요." };
      const applied = await applyArchiveSync({ planHash: String(formData.get("planHash")) });
      revalidatePath(PATH, "layout");
      return { applied };
    }
    const { entries, summary, writes, planHash, applyAllowed } = await previewArchiveSync();
    // 확인이 필요한 항목만 나열합니다.
    const review = entries
      .filter((entry) => entry.categories.some((category) => category !== "UNLINKED"))
      .sort((a, b) => (a.rowNumber ?? Infinity) - (b.rowNumber ?? Infinity));
    return {
      preview: {
        planHash,
        applyAllowed,
        summary,
        writes,
        total: review.length,
        // sourceKey는 개인정보이므로 화면에 필요한 열만 골라 담습니다.
        entries: review.slice(0, MAX_ENTRIES).map(({ itemId, rowNumber, categories, issues }) => ({
          itemId,
          rowNumber,
          categories,
          issues,
        })),
      },
    };
  } catch (error) {
    return { error: message(error) };
  }
}

export interface ArchiveFormState {
  error?: string;
  success?: string;
}

async function run(success: string, work: () => Promise<void>): Promise<ArchiveFormState> {
  try {
    await work();
  } catch (error) {
    // 낡은 화면은 최신 내용으로 다시 그립니다.
    if (error instanceof ArchiveServiceError && error.code === "ITEM_STALE") {
      revalidatePath(PATH, "layout");
    }
    return { error: message(error) };
  }
  revalidatePath(PATH, "layout");
  return { success };
}

/** 연결·재승인·해제·과제 단위 확인. 어떤 작업인지는 intent로 구분합니다. */
export async function updateArchiveItem(
  _previous: ArchiveFormState,
  formData: FormData,
): Promise<ArchiveFormState> {
  const itemId = String(formData.get("itemId"));
  const enrollmentId = String(formData.get("enrollmentId"));
  const expectedVersion = Number(formData.get("expectedVersion"));
  const link = { itemId, enrollmentId, expectedVersion };
  switch (formData.get("intent")) {
    case "link":
      return run("학적 연결을 승인했습니다.", () => linkArchiveItem(link));
    case "unlink":
      return run("연결을 해제했습니다.", () => unlinkArchiveItem(link));
    case "unit":
      return run("과제 구분을 확인했습니다.", () =>
        confirmArchiveUnit({
          itemId,
          expectedVersion,
          unit: formData.get("unit") as "INDIVIDUAL" | "GROUP",
        }),
      );
    default:
      return { error: MESSAGES.INVALID_INPUT };
  }
}
