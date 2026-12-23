import { useEffect, useState } from "react";
import { screenState, ScreenState } from "@/lib/screenState";
import { useTouch } from "./useMediaQuery";

/**
 * What is left of the screen on a phone while its keyboard is open. Android
 * resizes the page (`interactive-widget` in index.html); iOS only moves it, so
 * there the height has to be given to it.
 */
export const useVisibleHeight = (): ScreenState => {
  const touch = useTouch();
  const [state, setState] = useState<ScreenState>({ typing: false, tight: false });

  useEffect(() => {
    const view = window.visualViewport;
    if (!touch || !view) {
      setState({ typing: false, tight: false });
      return;
    }
    // The height with no keyboard, for each width: turning the phone changes both.
    const full = new Map<number, number>();
    const update = () => {
      // Zoomed in with two fingers, it is small for another reason.
      if (view.scale > 1.05) return;
      const width = Math.round(view.width);
      const height = Math.round(view.height);
      full.set(width, Math.max(full.get(width) ?? 0, height));
      const next = screenState(full.get(width)!, height);
      if (next.typing) window.scrollTo(0, 0);
      setState((old) => (old.typing === next.typing && old.height === next.height ? old : next));
    };
    update();
    view.addEventListener("resize", update);
    return () => view.removeEventListener("resize", update);
  }, [touch]);

  return state;
};
