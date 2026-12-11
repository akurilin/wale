"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  useAuiState,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  X,
} from "lucide-react";
import type { PlateEditor } from "platejs/react";
import {
  resolveStep,
  scrollToPassage,
  showStep,
} from "@/components/editor/passage-navigation";
import {
  snapshotText,
  walkthroughSchema,
  type Walkthrough,
} from "@/lib/assistant/walkthrough";
import { cn } from "@/lib/utils";

export type Presentation = {
  tour: Walkthrough;
  autoplay: boolean;
  sourceText: string;
};

export const WalkthroughContext = createContext<{
  docId: string;
  active: Presentation | null;
  start: (presentation: Presentation) => void;
  exit: () => void;
  disabled: boolean;
  currentText: () => string;
  canvas: RefObject<HTMLDivElement | null>;
  version: number;
} | null>(null);

export const WalkthroughCard: ToolCallMessagePartComponent = ({
  args,
  toolCallId,
  result,
  status,
}) => {
  const host = useContext(WalkthroughContext);
  const hostDocId = host?.docId;
  // A later read in this reply must not change the baseline of an earlier card.
  // Only select successful reads targeting the currently open article (legacy
  // persisted calls without a `documentId` arg are treated as active-article).
  const snapshot = useAuiState(({ message }) => {
    let latest: unknown;
    for (const part of message.parts) {
      if (part.type !== "tool-call") continue;
      if (part.toolCallId === toolCallId) break;
      if (part.toolName !== "read_document") continue;
      const res = part.result as
        | {
            ok?: unknown;
            documentId?: unknown;
            deleted?: unknown;
            truncated?: unknown;
          }
        | undefined;
      if (
        !res ||
        res.ok === false ||
        res.deleted === true ||
        res.truncated === true
      )
        continue;
      const argDocId = (part.args as { documentId?: unknown } | undefined)?.documentId;
      const targetDocId =
        typeof res.documentId === "string"
          ? res.documentId
          : typeof argDocId === "string"
            ? argDocId
            : undefined;
      if (targetDocId && hostDocId && targetDocId !== hostDocId) continue;
      latest = part.result;
    }
    return latest;
  });
  const sourceText = useMemo(() => snapshotText(snapshot), [snapshot]);
  if (!host) return null;
  if (status.type === "running") return <p>Preparing walkthrough…</p>;
  const parsed = walkthroughSchema.safeParse(args);
  if (!parsed.success || !(result as { ok?: boolean })?.ok) {
    return (
      <p className="text-sm text-muted-foreground">
        Some passages couldn’t be matched.
      </p>
    );
  }
  const tour = parsed.data;
  const changed = sourceText !== host.currentText();
  const disabled = host.disabled || changed;
  const start = (autoplay: boolean) => {
    if (sourceText !== null) host.start({ tour, autoplay, sourceText });
  };
  return (
    <div className="my-3 rounded-xl border bg-muted/30 p-4">
      <div className="text-xs text-muted-foreground">
        Walkthrough · {tour.steps.length}{" "}
        {tour.steps.length === 1 ? "step" : "steps"}
      </div>
      <h3 className="my-2 font-medium">{tour.title}</h3>
      {changed && (
        <p className="mb-3 text-sm text-muted-foreground" role="status">
          {sourceText === null
            ? "The original text is unavailable. Ask Wale for a new walkthrough."
            : "The text has changed. Restore the original wording to play this walkthrough again."}
        </p>
      )}
      <div className="flex flex-wrap gap-2 text-sm">
        <button
          className="rounded-lg border bg-background px-3 py-2 disabled:opacity-50"
          disabled={disabled}
          onClick={() => start(false)}
        >
          Step by step
        </button>
        <button
          className="flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
          disabled={disabled}
          onClick={() => start(true)}
        >
          <Play size={14} />
          Autoplay
        </button>
      </div>
    </div>
  );
};

const WORDS_PER_MINUTE = 210;
const MILLISECONDS_PER_MINUTE = 60_000;
const MIN_READING_MS = 4500;
const SPEEDS = [0.75, 1, 1.5];
const iconButton =
  "flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-muted disabled:opacity-30";

export function WalkthroughPlayer({
  editor,
  presentation,
  ask,
}: {
  editor: PlateEditor;
  presentation: Presentation;
  ask: (question: string, context: string) => void;
}) {
  const { canvas, version, exit } = useContext(WalkthroughContext)!;
  const { tour, autoplay } = presentation;
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(autoplay);
  const [finished, setFinished] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [question, setQuestion] = useState("");
  const [discussion, setDiscussion] = useState<number | null>(null);
  const messages = useAuiState((s) => s.thread.messages);
  const running = useAuiState((s) => s.thread.isRunning);
  const progress = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const step = tour.steps[index];
  const last = index === tour.steps.length - 1;
  const targets = useMemo(
    () => resolveStep(editor, step),
    [editor, step, version],
  );
  const reading = [
    step.title,
    step.explanation,
    ...step.passages.map((p) => p.quotedText),
  ].join(" ");
  const duration = Math.max(
    MIN_READING_MS,
    (reading.trim().split(/\s+/).length * MILLISECONDS_PER_MINUTE) /
      WORDS_PER_MINUTE,
  );

  // Change the playback rate without jumping ahead or losing time already read.
  useEffect(() => {
    progress.current?.getAnimations()[0]?.updatePlaybackRate(speed);
  }, [index, speed]);

  // The panel and canvas stay mounted while questions stream into the original chat.
  useLayoutEffect(() => {
    const clear = showStep(
      editor,
      targets.filter((target) => target !== null),
    );
    const first = targets.find((target) => target !== null);
    if (first && canvas.current) scrollToPassage(editor, canvas.current, first);
    body.current?.scrollTo(0, 0);
    return clear;
  }, [canvas, editor, targets]);

  useEffect(() => {
    panel.current?.focus();
    const pause = () => setPlaying(false);
    const surface = canvas.current;
    surface?.addEventListener("wheel", pause);
    surface?.addEventListener("touchmove", pause);
    surface?.addEventListener("pointerdown", pause);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", pause);
    return () => {
      surface?.removeEventListener("wheel", pause);
      surface?.removeEventListener("touchmove", pause);
      surface?.removeEventListener("pointerdown", pause);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [canvas]);

  useEffect(() => {
    if (discussion !== null && body.current)
      body.current.scrollTop = body.current.scrollHeight;
  }, [discussion, messages]);

  function go(next: number) {
    if (next < 0 || next >= tour.steps.length || running) return;
    setFinished(false);
    setIndex(next);
    setDiscussion(null);
  }

  function togglePlayback() {
    if (finished) go(0);
    if (discussion !== null) {
      setDiscussion(null);
      body.current?.scrollTo(0, 0);
    }
    setPlaying(!playing);
  }

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Walkthrough"
      className="flex min-h-0 flex-1 flex-col wrap-break-word outline-none"
      onKeyDown={(event) => {
        if (event.key === "Escape") return exit();
        if (
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLSelectElement ||
          running
        )
          return;
        if (event.key === "ArrowLeft") go(index - 1);
        if (event.key === "ArrowRight") go(index + 1);
        if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          togglePlayback();
        }
      }}
    >
      <header className="flex items-center gap-3 border-b px-5 py-2 lg:py-4">
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={tour.title}
        >
          {tour.title}
        </span>
        <button
          aria-label="Exit walkthrough"
          title="Exit walkthrough"
          className={iconButton}
          onClick={exit}
        >
          <X size={18} />
        </button>
      </header>
      <div
        ref={body}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-4 lg:px-8 lg:py-10"
        onWheel={() => setPlaying(false)}
        onTouchMove={() => setPlaying(false)}
      >
        <div aria-live="polite" className="space-y-3">
          <p className="text-xs font-medium text-muted-foreground">
            Step {index + 1} of {tour.steps.length}
          </p>
          {step.title && (
            <h2 className="text-xl font-semibold tracking-tight lg:text-2xl">
              {step.title}
            </h2>
          )}
          <p className="whitespace-pre-wrap text-base leading-relaxed">
            {step.explanation}
          </p>
        </div>
        {step.passages.map((passage, i) => {
          const target = targets[i];
          if (target && targets.length === 1) return null;
          return (
            <button
              key={i}
              disabled={!target}
              className="mt-3 block w-full rounded-lg border p-3 text-left text-sm enabled:hover:bg-muted"
              onClick={() => {
                setPlaying(false);
                if (target && canvas.current)
                  scrollToPassage(editor, canvas.current, target);
              }}
            >
              {!target && (
                <span className="block text-xs text-muted-foreground">
                  Passage changed or unavailable
                </span>
              )}
              <span className={target ? "line-clamp-2" : ""}>
                “{passage.quotedText}”
              </span>
            </button>
          );
        })}
        {discussion !== null &&
          messages.slice(discussion).map((message) => (
            <div
              key={message.id}
              className="mt-4 whitespace-pre-wrap text-sm leading-relaxed"
            >
              <strong className="block">
                {message.role === "user" ? "You" : "Wale"}
              </strong>
              {message.parts
                .map((part) => (part.type === "text" ? part.text : ""))
                .join("")}
              {message.status?.type === "incomplete" && (
                <p>Answer interrupted. Try asking again.</p>
              )}
            </div>
          ))}
        {running && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            Answering…
          </p>
        )}
      </div>
      <form
        className="mx-5 mb-3 flex items-center rounded-xl border pl-3 focus-within:ring-1 focus-within:ring-ring"
        onSubmit={(event) => {
          event.preventDefault();
          if (!question.trim() || running) return;
          setPlaying(false);
          setDiscussion(discussion ?? messages.length);
          ask(
            question.trim(),
            `Walkthrough step ${index + 1} of ${tour.steps.length} in "${tour.title}"\n${JSON.stringify(step)}`,
          );
          setQuestion("");
        }}
      >
        <input
          className="min-w-0 flex-1 py-2 text-base outline-none lg:text-sm"
          placeholder="Ask about this step…"
          aria-label="Ask about this step"
          value={question}
          onFocus={() => setPlaying(false)}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button
          className={iconButton}
          aria-label="Send question"
          disabled={running || !question.trim()}
        >
          <ArrowUp size={17} />
        </button>
      </form>
      <div className="flex px-5" aria-label="Walkthrough steps">
        {tour.steps.map((_, i) => (
          <button
            key={i}
            disabled={running}
            aria-label={`Go to step ${i + 1}`}
            aria-current={index === i ? "step" : undefined}
            className="flex h-5 min-w-0 flex-1 items-center px-px"
            onClick={() => go(i)}
          >
            <span
              className={cn(
                "h-1 w-full overflow-hidden rounded-full bg-muted",
                i < index && "bg-foreground",
                i === index && "bg-amber-300",
              )}
            >
              {i === index && (
                <span
                  key={index}
                  className="block h-full origin-left bg-foreground"
                  ref={progress}
                  style={{
                    animationName: "walkthrough-progress",
                    animationDuration: `${duration}ms`,
                    animationTimingFunction: "linear",
                    animationFillMode: "forwards",
                    animationPlayState: playing ? "running" : "paused",
                  }}
                  onAnimationEnd={() => {
                    if (!last) return go(index + 1);
                    setFinished(true);
                    setPlaying(false);
                  }}
                />
              )}
            </span>
          </button>
        ))}
      </div>
      <footer className="flex items-center justify-between gap-1 px-5 pb-3 pt-1 lg:pb-6">
        <button
          className={iconButton}
          aria-label="Previous step"
          disabled={!index || running}
          onClick={() => go(index - 1)}
        >
          <ChevronLeft />
        </button>
        <button
          className="flex h-10 items-center gap-2 rounded-full bg-primary px-4 text-sm text-primary-foreground disabled:opacity-50"
          disabled={running}
          onClick={togglePlayback}
        >
          {playing ? <Pause size={15} /> : <Play size={15} />}
          {playing
            ? "Pause"
            : finished
              ? "Replay"
              : discussion !== null
                ? "Resume"
                : "Play"}
        </button>
        <button
          className={iconButton}
          aria-label={last ? "Finish walkthrough" : "Next step"}
          disabled={running}
          onClick={() => (last ? exit() : go(index + 1))}
        >
          <ChevronRight />
        </button>
        <select
          className="text-sm"
          aria-label="Playback speed"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
        >
          {SPEEDS.map((value) => (
            <option key={value} value={value}>
              {value}×
            </option>
          ))}
        </select>
      </footer>
    </aside>
  );
}
