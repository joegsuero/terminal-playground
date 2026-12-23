import { useEffect, useState } from "react";

/** Live result of a CSS media query. */
export const useMediaQuery = (query: string): boolean => {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [query]);

  return matches;
};

/** A finger is the pointer: a phone or a tablet, with no keyboard to count on. */
export const useTouch = () => useMediaQuery("(pointer: coarse)");
