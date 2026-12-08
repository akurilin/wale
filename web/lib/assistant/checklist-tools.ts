import { tool } from "ai";
import { z } from "zod";
import { readChecklist, updateChecklist } from "@/lib/document/checklist";
import { DocumentNotFoundError } from "@/lib/document/errors";
import type { ArticleTask } from "@/lib/document/envelope";
import type { AssistantDocumentHandle } from "./types";

/**
 * Tools over the article checklist (the to-do list in the top bar). Each
 * write returns the full updated list so the model never has to re-read it.
 * Writes must keep their names in `checklist-tool-names.ts` so the editor
 * refetches the list when they finish.
 */

const MAX_TASK_LENGTH = 500;

const taskText = z
  .string()
  .trim()
  .min(1)
  .max(MAX_TASK_LENGTH)
  .describe("The whole task in one line. Tasks have no separate notes field.");

const taskId = z
  .string()
  .trim()
  .min(1)
  .describe("Task id from read_checklist (or from a Checklist task request context).");

const CHECKLIST_TOOLS_INSTRUCTIONS = [
  "This article has a checklist (the user may call it a to-do list or tasks). Use read_checklist to see it, add_checklist_tasks to add tasks, update_checklist_task to rename a task or mark it done or not done, and delete_checklist_task to remove one.",
  "Only change the checklist when the user asks, or to mark a task done once you have fully completed it. Prefer marking a task done over deleting it; delete only when the user asks or the task was added by mistake.",
  "Keep each task to one short, actionable line. Do not claim a checklist change unless the tool returned ok: true.",
].join(" ");

function view(tasks: ArticleTask[]) {
  return {
    tasks: tasks.map(({ id, text, done }) => ({ id, text, done })),
    openCount: tasks.filter((task) => !task.done).length,
  };
}

/** Runs a checklist write and turns a missing task or document into a tool error. */
async function write(
  docId: string,
  mutate: (tasks: ArticleTask[]) => string | undefined,
) {
  try {
    const { checklist, result: error } = await updateChecklist(docId, mutate);
    if (error) return { ok: false as const, error };
    return { ok: true as const, ...view(checklist.tasks) };
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      return { ok: false as const, error: "Document not found." };
    }
    throw error;
  }
}

function missing(id: string) {
  return `No checklist task with id ${JSON.stringify(id)}. Call read_checklist for current ids.`;
}

export function buildChecklistCapabilities(document: AssistantDocumentHandle) {
  const tools = {
    read_checklist: tool({
      description:
        "Read the article checklist: every task's id, text and done state, in order.",
      inputSchema: z.object({}),
      execute: async () => ({ ok: true as const, ...view((await readChecklist(document.id)).tasks) }),
    }),
    add_checklist_tasks: tool({
      description: "Append one or more open tasks to the end of the article checklist.",
      inputSchema: z.object({ tasks: z.array(taskText).min(1) }),
      execute: async ({ tasks: texts }) =>
        write(document.id, (tasks) => {
          for (const text of texts) {
            tasks.push({ id: crypto.randomUUID(), text, done: false });
          }
          return undefined;
        }),
    }),
    update_checklist_task: tool({
      description:
        "Change one checklist task: set done to true (complete) or false (reopen), and/or replace its text.",
      inputSchema: z
        .object({
          taskId,
          done: z.boolean().optional(),
          text: taskText.optional(),
        })
        .refine((input) => input.done !== undefined || input.text !== undefined, {
          message: "Pass done, text, or both.",
        }),
      execute: async ({ taskId: id, done, text }) =>
        write(document.id, (tasks) => {
          const index = tasks.findIndex((task) => task.id === id);
          if (index === -1) return missing(id);
          tasks[index] = {
            ...tasks[index]!,
            ...(done === undefined ? {} : { done }),
            ...(text === undefined ? {} : { text }),
          };
          return undefined;
        }),
    }),
    delete_checklist_task: tool({
      description: "Permanently remove one task from the article checklist.",
      inputSchema: z.object({ taskId }),
      execute: async ({ taskId: id }) =>
        write(document.id, (tasks) => {
          const index = tasks.findIndex((task) => task.id === id);
          if (index === -1) return missing(id);
          tasks.splice(index, 1);
          return undefined;
        }),
    }),
  };
  return { tools, instructions: [CHECKLIST_TOOLS_INSTRUCTIONS] };
}
