import React, { useEffect, useState } from "react";
import { Header } from "./Header";
import { HeroSection } from "./HeroSection";
import { MainInterface } from "./MainInterface";
import { FooterSection } from "./FooterSection";
import { TrainingMode } from "@/types/types";
import { useTerminalStore } from "@/store/terminalStore";

const Index = () => {
  const [suggestedCommand, setSuggestedCommand] = useState<
    string | undefined
  >();
  const [mode, setMode] = useState<TrainingMode>("linux");

  // One visit per calendar day feeds the return streak.
  const updateStreak = useTerminalStore((s) => s.updateStreak);
  useEffect(() => updateStreak(), [updateStreak]);

  const handleCommandSuggest = (command: string) => {
    setSuggestedCommand(command);
    setTimeout(() => setSuggestedCommand(undefined), 100);
  };

  const handleModeChange = (newMode: TrainingMode) => {
    setMode(newMode);
    setSuggestedCommand(undefined);
  };

  return (
    <div
      className={`min-h-screen bg-background ${
        mode === "docker" ? "docker-theme" : ""
      }`}
    >
      <Header mode={mode} onModeChange={handleModeChange} />

      <div className="lg:h-[calc(100vh-6rem)] overflow-y-auto snap-y snap-mandatory terminal-scroll">
        <div className="lg:h-[calc(100vh-6rem)] snap-start">
          <HeroSection mode={mode} />
        </div>

        <div className="snap-start">
          <MainInterface mode={mode} onCommandSuggest={handleCommandSuggest} />
          <FooterSection mode={mode} />
        </div>
      </div>
    </div>
  );
};

export default Index;
