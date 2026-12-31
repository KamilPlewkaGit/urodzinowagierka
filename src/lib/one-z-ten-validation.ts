import "server-only";

import { z } from "zod";
import { quizQuestionSchema } from "@/lib/one-z-ten-bank";
import { teamIdSchema } from "@/lib/validation";

const playerId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const seconds = z.number().int().min(1).max(60);
const actions = ["open-betting", "close-betting", "start", "show", "advance", "self",
  "open-buzz", "stop-buzz", "no-buzz", "start-timer", "stop-timer", "nomination-timeout",
  "reveal", "undo", "finish-survival", "settle", "void"] as const;

export const quizActionSchema = z.object({
  revision: z.uuid(),
  command: z.union([
    z.object({ action: z.enum(actions) }),
    z.object({
      action: z.literal("configure"),
      teamIds: z.tuple([teamIdSchema, teamIdSchema, teamIdSchema, teamIdSchema])
        .refine((ids) => new Set(ids).size === ids.length),
    }),
    z.object({ action: z.literal("timer-settings"), response: seconds, nomination: seconds, buzzer: seconds }),
    z.object({ action: z.literal("answer-time"), response: seconds }),
    z.object({ action: z.literal("judge"), verdict: z.enum(["correct", "wrong", "timeout"]) }),
    z.object({ action: z.literal("nominate"), playerId }),
    z.object({ action: z.literal("confirm"), playerId }),
    z.object({ action: z.literal("confirm"), teamId: teamIdSchema }),
    z.object({ action: z.literal("add-questions"), items: z.array(quizQuestionSchema).min(1).max(104) }),
    z.object({ action: z.literal("buzz"), windowId: z.uuid() }),
    z.object({ action: z.literal("bet"), runId: z.uuid(), target: playerId }),
    z.object({ action: z.literal("bet"), runId: z.uuid(), teamId: teamIdSchema }),
  ]),
});

export type QuizAction = z.infer<typeof quizActionSchema>;
export type QuizCommand = QuizAction["command"];
