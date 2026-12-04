import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { isValidDocumentId, updateDocumentMeta } from "@/lib/document/storage";

const BAD_REQUEST = 400;
const NOT_FOUND = 404;

const changes = z.object({
  tasks: z.array(z.object({
    id: z.uuid(),
    text: z.string().trim().min(1),
    done: z.boolean(),
  })),
  removed: z.array(z.uuid()),
  notes: z.string().optional(),
});

export const PATCH = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const temporary = req.nextUrl.searchParams.get("tmp") === "true";
  const patch = changes.safeParse(await req.json().catch(() => null));
  if (!id || !isValidDocumentId(id) || !patch.success) {
    return NextResponse.json({ error: "Invalid checklist update." }, { status: BAD_REQUEST });
  }

  try {
    // Merge under the existing document lock so writing a note on one
    // device preserves tasks added from another.
    await updateDocumentMeta(id, { temporary }, (meta) => {
      const current = meta.checklist;
      const tasks = new Map(current?.tasks.map((task) => [task.id, task]));
      for (const task of patch.data.tasks) tasks.set(task.id, task);
      for (const removed of patch.data.removed) tasks.delete(removed);
      meta.checklist = {
        tasks: Array.from(tasks.values()),
        notes: patch.data.notes ?? current?.notes ?? "",
      };
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: NOT_FOUND });
    }
    throw error;
  }
});
