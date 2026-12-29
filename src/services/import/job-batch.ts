import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { importJobs, importSessions } from "@/storage/database/shared/schema";
import type { ImportJobType, ImportRecordError } from "@/types/import-contract";
import { refreshImportSessionStatus } from "./session-service";

interface ImportJobBatchState {
  jobId: string;
  priorSuccess: number;
  priorFailed: number;
  priorErrors: ImportRecordError[];
  offset: number;
}

function normalizeBatchErrors(value: unknown): ImportRecordError[] {
  return Array.isArray(value) ? (value as ImportRecordError[]) : [];
}

export async function beginOrAppendImportJob(params: {
  sessionId: string;
  jobType: ImportJobType;
  batchRows: number;
  append?: boolean;
  offset?: number;
}): Promise<ImportJobBatchState> {
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));

  if (params.append) {
    const existingJobs = await db
      .select()
      .from(importJobs)
      .where(and(eq(importJobs.session_id, params.sessionId), eq(importJobs.job_type, params.jobType)))
      .orderBy(desc(importJobs.started_at))
      .limit(1);
    const latest = existingJobs[0];
    if (latest) {
      await db
        .update(importJobs)
        .set({
          status: "running",
          total_rows: latest.total_rows + params.batchRows,
          finished_at: null,
        })
        .where(eq(importJobs.id, latest.id));
      await db
        .update(importSessions)
        .set({ status: "running", finished_at: null })
        .where(eq(importSessions.id, params.sessionId));
      return {
        jobId: latest.id,
        priorSuccess: latest.success_rows,
        priorFailed: latest.failed_rows,
        priorErrors: normalizeBatchErrors(latest.errors),
        offset,
      };
    }
  }

  const jobId = randomUUID();
  await db.insert(importJobs).values({
    id: jobId,
    session_id: params.sessionId,
    job_type: params.jobType,
    status: "running",
    total_rows: params.batchRows,
  });
  await db
    .update(importSessions)
    .set({ status: "running", finished_at: null })
    .where(eq(importSessions.id, params.sessionId));

  return {
    jobId,
    priorSuccess: 0,
    priorFailed: 0,
    priorErrors: [],
    offset,
  };
}

export async function finalizeImportJobBatch(params: {
  sessionId: string;
  state: ImportJobBatchState;
  batchSuccess: number;
  batchFailed: number;
  batchErrors: ImportRecordError[];
}): Promise<ImportRecordError[]> {
  const shiftedBatchErrors = params.batchErrors.map((err) => ({
    ...err,
    record_index: err.record_index >= 0 ? err.record_index + params.state.offset : err.record_index,
  }));
  const mergedErrors = [...params.state.priorErrors, ...shiftedBatchErrors];
  const mergedSuccess = params.state.priorSuccess + params.batchSuccess;
  const mergedFailed = params.state.priorFailed + params.batchFailed;
  const hasFatalError = mergedErrors.some((err) => err.record_index < 0);
  const allOk = mergedFailed === 0 && !hasFatalError;

  await db
    .update(importJobs)
    .set({
      status: allOk ? "completed" : "failed",
      success_rows: mergedSuccess,
      failed_rows: mergedFailed,
      errors: mergedErrors.length > 0 ? (mergedErrors as never) : null,
      finished_at: new Date(),
    })
    .where(eq(importJobs.id, params.state.jobId));

  await refreshImportSessionStatus(params.sessionId);
  return shiftedBatchErrors;
}
