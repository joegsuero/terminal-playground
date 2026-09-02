import React from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { CheckCircle2, Flame, Lightbulb, Target, Trophy } from "lucide-react";
import { useChallenges } from "@/hooks/useChallenges";
import { useAchievements } from "@/hooks/useAchievements";

const DIFFICULTY_STYLES: Record<string, string> = {
  easy: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
  medium: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  hard: "bg-rose-500/15 text-rose-500 border-rose-500/30",
};

interface DailyChallengeCardProps {
  /** Puts the challenge command on the terminal prompt. */
  onCommandSuggest: (command: string) => void;
}

export const DailyChallengeCard: React.FC<DailyChallengeCardProps> = ({
  onCommandSuggest,
}) => {
  const {
    challenge,
    completed,
    completeChallenge,
    hints,
    hasMoreHints,
    showNextHint,
  } = useChallenges();
  const { achievements, unlockedCount, totalCount, progressPercentage, streak } =
    useAchievements();

  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Card className="md:col-span-2 border-border/50">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <CardTitle className="flex items-center gap-2 text-base">
              <Target className="w-4 h-4 text-primary" />
              Daily challenge
            </CardTitle>
            <div className="flex items-center gap-2">
              {streak > 0 && (
                <Badge variant="outline" className="gap-1">
                  <Flame className="w-3 h-3 text-orange-500" />
                  {streak} day{streak === 1 ? "" : "s"}
                </Badge>
              )}
              <Badge
                variant="outline"
                className={DIFFICULTY_STYLES[challenge.difficulty]}
              >
                {challenge.difficulty}
              </Badge>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <div>
            <h3 className="font-semibold mb-1">{challenge.title}</h3>
            <p className="text-sm text-muted-foreground">
              {challenge.description}
            </p>
          </div>

          {hints.length > 0 && (
            <ul className="space-y-1.5">
              {hints.map((hint) => (
                <li
                  key={hint}
                  className="flex items-start gap-2 text-sm text-muted-foreground"
                >
                  <Lightbulb className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-500" />
                  {hint}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {completed ? (
              <span className="flex items-center gap-2 text-sm font-medium text-emerald-500">
                <CheckCircle2 className="w-4 h-4" />
                Done for today — come back tomorrow for a new one
              </span>
            ) : (
              <>
                <Button
                  size="sm"
                  onClick={() => onCommandSuggest(challenge.commands[0])}
                >
                  Try it in the terminal
                </Button>
                {hasMoreHints && (
                  <Button size="sm" variant="outline" onClick={showNextHint}>
                    {hints.length === 0 ? "Need a hint?" : "Another hint"}
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={completeChallenge}>
                  Mark as done
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/50">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Trophy className="w-4 h-4 text-primary" />
            Achievements
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <div className="flex justify-between text-sm mb-1.5">
              <span className="text-muted-foreground">Unlocked</span>
              <span className="font-medium">
                {unlockedCount} / {totalCount}
              </span>
            </div>
            <Progress value={progressPercentage} className="h-2" />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {achievements.map((a) => (
              <span
                key={a.id}
                title={
                  a.unlocked
                    ? `${a.title} — ${a.description}`
                    : `Locked: ${a.description}`
                }
                className={`text-lg leading-none transition-opacity ${
                  a.unlocked ? "opacity-100" : "opacity-25 grayscale"
                }`}
              >
                {a.icon}
              </span>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
};
