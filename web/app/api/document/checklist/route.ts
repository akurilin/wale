import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import { readChecklist, updateChecklist } from "@/lib/document/checklist";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { isValidDocumentId } from "@/lib/document/storage";

const BAD_REQUEST = 400;
const NOT_FOUND = 404;

const changes = z.object({
  tasks: z.array(z.object({
    id: z.uuid(),
    text: z.string().trim().min(1),
    done: z.boolean(),
  })),
  removed: z.array(z.uuid()),
});

function notFound() {
  return NextResponse.json({ error: "Document not found." }, { status: NOT_FOUND });
}

/** The editor refetches after the assistant changes the checklist. */
export const GET = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !isValidDocumentId(id)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: BAD_REQUEST });
  }
  try {
    return NextResponse.json({ checklist: await readChecklist(id) });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return notFound();
    throw error;
  }
});

export const PATCH = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const patch = changes.safeParse(await req.json().catch(() => null));
  if (!id || !isValidDocumentId(id) || !patch.success) {
    return NextResponse.json({ error: "Invalid checklist update." }, { status: BAD_REQUEST });
  }

  try {
    // Merge only the changed rows so a checkmark on one device preserves
    // tasks added from another (or by the assistant).
    await updateChecklist(id, (tasks) => {
      const byId = new Map(tasks.map((task) => [task.id, task]));
      for (const task of patch.data.tasks) byId.set(task.id, task);
      for (const removed of patch.data.removed) byId.delete(removed);
      tasks.splice(0, tasks.length, ...byId.values());
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return notFound();
    throw error;
  }
});
