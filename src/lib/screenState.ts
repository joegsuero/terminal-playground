export interface ScreenState {
  /** The on-screen keyboard is open. */
  typing: boolean;
  /** And it leaves room for the terminal and its keys only: a phone on its side. */
  tight: boolean;
  /** Pixels the page has while typing. */
  height?: number;
}

/** Browser bars come and go too, but none is this tall. */
const KEYBOARD = 120;
const TIGHT = 300;

/** Tell whether a keyboard took part of the screen, from its height without one. */
export const screenState = (full: number, height: number): ScreenState =>
  full - height > KEYBOARD ? { typing: true, tight: height < TIGHT, height } : { typing: false, tight: false };
