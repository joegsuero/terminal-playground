import { Toaster } from "@/components/ui/sonner";
import { AchievementToaster } from "@/components/Gamification/AchievementToaster";
import { CloudflareAnalytics } from "@/components/Analytics/CloudflareAnalytics";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import NotFound from "./pages/NotFound";
import Index from "./pages/Index/Index";

const App = () => (
  <TooltipProvider>
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
      <Toaster />
      <AchievementToaster />
      <CloudflareAnalytics />
      <BrowserRouter basename="/terminal-playground">
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  </TooltipProvider>
);

export default App;
