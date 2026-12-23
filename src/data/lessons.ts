/** The lessons of every environment that has them. */
import type { ReadyEnvironmentId } from "@/lib/environments";
import type { Lesson } from "@/types/types";
import { dockerLessons } from "./dockerLessons";
import { gitLessons } from "./gitLessons";
import { kubernetesLessons } from "./kubernetesLessons";
import { lessons as linuxLessons } from "./linuxLessons";

export const LESSONS: Record<ReadyEnvironmentId, Lesson[]> = {
  linux: linuxLessons,
  docker: dockerLessons,
  git: gitLessons,
  kubernetes: kubernetesLessons,
};
