import type { AccountStorage } from "./account-storage.js";
import type { ReviewResponse } from "./api.js";

export type InputModeType = "pr" | "path" | "diff" | "zip" | "repo";

export interface HistoryRecord {
  id: string;
  timestamp: number;
  inputMode: InputModeType;
  target: string; // The URL or path or 'Custom Diff'
  model: string;
  result: ReviewResponse;
  projectId?: string | undefined;
  mergeRequestId?: string | undefined;
}

const STORAGE_KEY = "ai_review_history";
const MAX_HISTORY = 50;

export function saveReviewToHistory(
  storage: AccountStorage,
  inputMode: InputModeType,
  target: string,
  model: string,
  result: ReviewResponse,
  projectId?: string,
  mergeRequestId?: string,
): void {
  try {
    const existing = getHistory(storage);
    const newRecord: HistoryRecord = {
      id: Math.random().toString(36).substring(2, 9),
      timestamp: Date.now(),
      inputMode,
      target,
      model,
      result,
      projectId: projectId || result.project?.id,
      mergeRequestId: mergeRequestId || result.mergeRequest?.id,
    };

    existing.unshift(newRecord);

    // Keep only the last MAX_HISTORY items
    if (existing.length > MAX_HISTORY) {
      for (const row of existing.splice(MAX_HISTORY)) removeDraft(storage, row);
    }

    storage.setItem(STORAGE_KEY, JSON.stringify(existing));
  } catch (e) {
    console.warn(
      "Failed to save review to history (possibly quota exceeded):",
      e,
    );
    // If quota exceeded, try to aggressively clear older items
    try {
      const existing = getHistory(storage);
      if (existing.length > 5) {
        for (const row of existing.splice(5)) removeDraft(storage, row); // drop down to 5 most recent
        existing.unshift({
          id: Math.random().toString(36).substring(2, 9),
          timestamp: Date.now(),
          inputMode,
          target,
          model,
          result,
        });
        storage.setItem(STORAGE_KEY, JSON.stringify(existing));
      }
    } catch (innerErr) {
      console.warn("Still failed after shrinking array:", innerErr);
    }
  }
}

export function getHistory(storage: AccountStorage): HistoryRecord[] {
  try {
    const data = storage.getItem(STORAGE_KEY);
    if (!data) return [];
    return JSON.parse(data) as HistoryRecord[];
  } catch {
    return [];
  }
}

function removeDraft(storage: AccountStorage, row: HistoryRecord) {
  if (row.result.draftId) storage.removeItem("rv_comments:" + row.result.draftId);
}

export function clearHistory(storage: AccountStorage): void {
  for (const row of getHistory(storage)) removeDraft(storage, row);
  storage.removeItem(STORAGE_KEY);
}

export function deleteHistoryItem(storage: AccountStorage, id: string): void {
  try {
    const existing = getHistory(storage);
    for (const row of existing) if (row.id === id) removeDraft(storage, row);
    const filtered = existing.filter((r) => r.id !== id);
    storage.setItem(STORAGE_KEY, JSON.stringify(filtered));
  } catch (e) {
    console.warn("Failed to delete history item:", e);
  }
}
