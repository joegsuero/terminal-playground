import React from "react";
import { ArrowLeft, Check, CircleAlert, RotateCcw, SkipForward } from "lucide-react";
import { cn } from "@/lib/utils";
import { ENVIRONMENTS_BY_ID } from "@/lib/environments";
import type { LessonRunner } from "@/hooks/useLessonRunner";

const pad = (n: number) => String(n).padStart(2, "0");

/** The current step, front and centre, with the lesson list below it. */
export const LearnTab: React.FC<{ runner: LessonRunner }> = ({ runner }) => {
  const { lesson, lessonIndex, step, totalSteps, expected, stepState, doneSteps, outcome } = runner;
  const done = stepState.kind === "done";
  const explanation = lesson.commandExplanations[step];
  const expectedOutput = lesson.expectedOutputs?.[step];

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      {outcome && <OutcomeBanner runner={runner} />}

      <header>
        <p className="font-mono text-xs text-faint">
          {ENVIRONMENTS_BY_ID[runner.env].name} · Lesson {lessonIndex + 1}
        </p>
        <h2 className="text-[17px] font-semibold tracking-tight mt-1">{lesson.title}</h2>
        <p className="text-[13px] text-muted-foreground mt-0.5">{lesson.description}</p>
      </header>

      {/* Segmented progress: one bar per step. */}
      <div className="flex gap-1" aria-label={`Step ${step + 1} of ${totalSteps}`}>
        {Array.from({ length: totalSteps }, (_, i) => (
          <span
            key={i}
            className={cn(
              "h-1 flex-1 rounded-full transition-colors",
              doneSteps.has(i) ? "bg-success" : i === step ? "bg-primary/50" : "bg-accent"
            )}
          />
        ))}
      </div>

      <section
        aria-live="polite"
        className={cn(
          "rounded-lg border p-3.5 transition-colors",
          done ? "border-success/50 bg-success/[0.07]" : "border-border-strong bg-secondary"
        )}
      >
        <div className="flex justify-between font-mono text-[11px] font-semibold uppercase tracking-wider text-faint">
          <span>
            Step {step + 1} of {totalSteps}
          </span>
          <span className={done ? "text-success" : undefined}>{done ? "✓ done" : "your turn"}</span>
        </div>

        <p className="text-sm mt-2 mb-3">{explanation}</p>

        <div className="flex items-center gap-2 rounded-md border bg-terminal px-3 py-2.5 font-mono text-sm max-sm:items-start">
          <span className="text-primary select-none">$</span>
          <span className="break-all">{expected}</span>
          <span className="max-sm:hidden ml-auto pl-2 text-[11px] font-sans text-faint whitespace-nowrap select-none">
            type it ↵
          </span>
        </div>

        <StepStatus runner={runner} />
      </section>

      {expectedOutput && (
        <p className="text-[13px] text-muted-foreground border-l-2 border-border-strong pl-3">
          <span className="text-foreground font-medium">Expect: </span>
          {expectedOutput}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={runner.back}
          disabled={step === 0}
          className="inline-flex items-center gap-1.5 h-8 touch:h-10 px-2.5 rounded-md text-[12.5px] text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-40 disabled:pointer-events-none"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={runner.skip}
          disabled={done}
          title="Move on without running it. The lesson will not count as completed."
          className="inline-flex items-center gap-1.5 h-8 touch:h-10 px-2.5 rounded-md border whitespace-nowrap text-[12.5px] text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:pointer-events-none"
        >
          Skip step <SkipForward className="h-3.5 w-3.5" />
        </button>
      </div>

      <LessonList runner={runner} />
    </div>
  );
};

const StepStatus: React.FC<{ runner: LessonRunner }> = ({ runner }) => {
  const s = runner.stepState;
  const dot = (cls: string) => (
    <span aria-hidden className={cn("mt-1 h-2 w-2 shrink-0 rounded-full ring-4", cls)} />
  );

  if (s.kind === "done") {
    return (
      <p className="flex gap-2 mt-3 text-[12.5px] text-success">
        {dot("bg-success ring-success/20")}
        {s.errored
          ? "That's the command. It ended with an error: read what it says in the terminal. Next step in a moment…"
          : "Nice — that's it. Next step in a moment…"}
      </p>
    );
  }
  if (s.kind === "mismatch") {
    return (
      <p className="flex gap-2 mt-3 text-[12.5px] text-muted-foreground">
        {dot("bg-warning ring-warning/20")}
        <span>
          You ran <code className="font-mono text-foreground break-all">{s.line}</code>. Exploring is
          fine — run the command above when you're ready.
        </span>
      </p>
    );
  }
  return (
    <p className="flex gap-2 mt-3 text-[12.5px] text-muted-foreground">
      {dot("bg-warning ring-warning/20 animate-pulse")}
      Waiting for you to run it in the terminal
    </p>
  );
};

const OutcomeBanner: React.FC<{ runner: LessonRunner }> = ({ runner }) => {
  const o = runner.outcome!;
  const clean = o.skipped === 0;
  return (
    <div
      role="status"
      className={cn(
        "flex gap-3 rounded-lg border p-3 text-[13px]",
        clean ? "border-success/50 bg-success/[0.07]" : "border-warning/40 bg-warning/[0.06]"
      )}
    >
      {clean ? (
        <Check className="h-4 w-4 mt-0.5 shrink-0 text-success" />
      ) : (
        <CircleAlert className="h-4 w-4 mt-0.5 shrink-0 text-warning" />
      )}
      <div className="flex-1">
        <p className="font-medium">
          {clean ? `Lesson complete: ${o.title}` : `${o.title}: finished with ${o.skipped} skipped step${o.skipped === 1 ? "" : "s"}`}
        </p>
        <p className="text-muted-foreground mt-0.5">
          {clean
            ? "Every step ran in the terminal. On to the next one."
            : "Run every step to mark the lesson as completed."}
        </p>
        <div className="flex gap-3 mt-2 touch:gap-5 touch:[&>button]:py-2">
          {!clean && (
            <button type="button" onClick={runner.redo} className="inline-flex items-center gap-1 font-medium text-foreground hover:underline underline-offset-4">
              <RotateCcw className="h-3.5 w-3.5" /> Redo it
            </button>
          )}
          <button type="button" onClick={runner.dismissOutcome} className="text-muted-foreground hover:text-foreground">
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
};

const LessonList: React.FC<{ runner: LessonRunner }> = ({ runner }) => (
  <nav aria-label="Lessons" className="border-t pt-3 mt-1">
    <h3 className="font-mono text-[11px] uppercase tracking-wider text-faint mb-1.5">
      All lessons
    </h3>
    <ol>
      {runner.lessons.map((l, i) => {
        const current = i === runner.lessonIndex;
        const completed = runner.completedIds.includes(l.id);
        return (
          <li key={l.id}>
            <button
              type="button"
              onClick={() => runner.selectLesson(i)}
              aria-current={current ? "step" : undefined}
              className={cn(
                "w-full flex items-center gap-3 px-2 py-1.5 touch:py-2.5 rounded-md text-left text-[13px] transition-colors",
                current ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-accent/60"
              )}
            >
              <span
                className={cn(
                  "font-mono text-xs w-5",
                  completed ? "text-success" : current ? "text-primary" : "text-faint"
                )}
              >
                {completed ? "✓" : pad(i + 1)}
              </span>
              <span className="flex-1 truncate">{l.title}</span>
              <span className="font-mono text-[11px] text-faint">
                {current ? `${runner.step + 1}/${runner.totalSteps}` : l.commands.length}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  </nav>
);
