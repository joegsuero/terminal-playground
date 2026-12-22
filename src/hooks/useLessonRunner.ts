/**
 * Drives one environment's lessons: which lesson and step the learner is on,
 * and whether the command they just ran completes that step.
 *
 * Steps are validated, not clicked through: the store's `lastRun` is checked
 * against the step's expected command with `commandMatches`. A matching line
 * completes the step even when the simulator answered with an error (some
 * Docker lessons use commands the engine does not implement yet); the guide
 * says so instead of leaving the learner stuck.
 *
 * A lesson only counts as completed when every step was validated. Skipped
 * steps let the learner move on, but the lesson stays open until redone.
 *
 * Mount it once per environment and share the result (guide panel and mobile
 * coach), or each instance would react to the same run.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lesson } from "@/types/types";
import { commandMatches } from "@/lib/lessonCheck";
import { useTerminalStore } from "@/store/terminalStore";
import type { ReadyEnvironmentId } from "@/lib/environments";

const NONE: string[] = [];

/** How long a validated step stays green before the next one shows. */
export const ADVANCE_DELAY_MS = 1100;

export type StepState =
  | { kind: "waiting" }
  /** The learner ran something else since this step appeared. */
  | { kind: "mismatch"; line: string }
  | { kind: "done"; errored: boolean };

export interface LessonOutcome {
  lessonId: string;
  title: string;
  skipped: number;
}

export interface LessonRunner {
  env: ReadyEnvironmentId;
  lessons: Lesson[];
  lessonIndex: number;
  lesson: Lesson;
  step: number;
  totalSteps: number;
  expected: string;
  stepState: StepState;
  /** Steps of the current lesson validated so far. */
  doneSteps: ReadonlySet<number>;
  completedIds: string[];
  /** Set right after the last step of a lesson, until the learner moves on. */
  outcome: LessonOutcome | null;
  selectLesson: (index: number) => void;
  back: () => void;
  skip: () => void;
  /** Start the lesson that just finished again, from its first step. */
  redo: () => void;
  dismissOutcome: () => void;
}

export const useLessonRunner = (
  env: ReadyEnvironmentId,
  lessons: Lesson[]
): LessonRunner => {
  const cursor = useTerminalStore((s) => s.lessonCursor[env]);
  const setCursor = useTerminalStore((s) => s.setLessonCursor);
  const lastRun = useTerminalStore((s) => s.lastRun);
  const completedIds = useTerminalStore((s) => s.progress[env]) ?? NONE;
  const complete = useTerminalStore((s) => s.completeLesson);
  const completeLesson = useCallback((id: string) => complete(env, id), [complete, env]);

  const lessonIndex = Math.min(cursor?.lesson ?? 0, lessons.length - 1);
  const lesson = lessons[lessonIndex];
  const step = Math.min(cursor?.step ?? 0, lesson.commands.length - 1);
  const expected = lesson.commands[step];
  const doneList = cursor?.done;
  const doneSteps = useMemo(() => new Set(doneList ?? []), [doneList]);

  const [stepState, setStepState] = useState<StepState>({ kind: "waiting" });
  const [outcome, setOutcome] = useState<LessonOutcome | null>(null);

  // Runs that happened before this runner mounted belong to someone else.
  const seenSeq = useRef(lastRun?.seq ?? 0);
  const advanceTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(advanceTimer.current), []);

  // Switching environment: the banner and step state belong to the old one.
  // (A pending advance still lands on the old environment's cursor.)
  const prevEnv = useRef(env);
  useEffect(() => {
    if (prevEnv.current === env) return;
    prevEnv.current = env;
    setOutcome(null);
    setStepState({ kind: "waiting" });
  }, [env]);

  const goTo = useCallback(
    (lessonIdx: number, stepIdx: number, done: ReadonlySet<number>) => {
      clearTimeout(advanceTimer.current);
      setCursor(env, { lesson: lessonIdx, step: stepIdx, done: [...done] });
      setStepState({ kind: "waiting" });
    },
    [env, setCursor]
  );

  const finishLesson = useCallback(
    (done: ReadonlySet<number>) => {
      const skipped = lesson.commands.length - done.size;
      if (skipped === 0) completeLesson(lesson.id);
      setOutcome({ lessonId: lesson.id, title: lesson.title, skipped });
      goTo(Math.min(lessonIndex + 1, lessons.length - 1), 0, new Set());
    },
    [lesson, lessonIndex, lessons.length, completeLesson, goTo]
  );

  const advance = useCallback(
    (done: ReadonlySet<number>) => {
      if (step < lesson.commands.length - 1) goTo(lessonIndex, step + 1, done);
      else finishLesson(done);
    },
    [step, lesson.commands.length, lessonIndex, goTo, finishLesson]
  );

  // Validate every new run against the current step.
  useEffect(() => {
    if (!lastRun || lastRun.seq <= seenSeq.current) return;
    seenSeq.current = lastRun.seq;
    if (stepState.kind === "done") return; // already advancing

    if (!commandMatches(lastRun.line, expected)) {
      setStepState({ kind: "mismatch", line: lastRun.line });
      return;
    }

    const done = new Set(doneSteps).add(step);
    setCursor(env, { lesson: lessonIndex, step, done: [...done] });
    setOutcome(null);
    setStepState({ kind: "done", errored: !lastRun.success });
    clearTimeout(advanceTimer.current);
    advanceTimer.current = setTimeout(() => advance(done), ADVANCE_DELAY_MS);
  }, [lastRun, expected, step, doneSteps, stepState.kind, advance, setCursor, env, lessonIndex]);

  const selectLesson = useCallback(
    (index: number) => {
      if (index === lessonIndex) return;
      setOutcome(null);
      goTo(index, 0, new Set());
    },
    [lessonIndex, goTo]
  );

  const back = useCallback(() => {
    if (step > 0) goTo(lessonIndex, step - 1, doneSteps);
  }, [step, lessonIndex, goTo, doneSteps]);

  const skip = useCallback(() => advance(doneSteps), [advance, doneSteps]);

  const redo = useCallback(() => {
    const index = outcome ? lessons.findIndex((l) => l.id === outcome.lessonId) : lessonIndex;
    setOutcome(null);
    goTo(Math.max(index, 0), 0, new Set());
  }, [outcome, lessons, lessonIndex, goTo]);

  const dismissOutcome = useCallback(() => setOutcome(null), []);

  return useMemo(
    () => ({
      env,
      lessons,
      lessonIndex,
      lesson,
      step,
      totalSteps: lesson.commands.length,
      expected,
      stepState,
      doneSteps,
      completedIds,
      outcome,
      selectLesson,
      back,
      skip,
      redo,
      dismissOutcome,
    }),
    [env, lessons, lessonIndex, lesson, step, expected, stepState, doneSteps, completedIds, outcome, selectLesson, back, skip, redo, dismissOutcome]
  );
};
