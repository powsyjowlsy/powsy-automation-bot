import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from "react";

/**
 * For a box whose buttons come and go. When the button with focus disappears, focus moves to
 * `fallback` instead of dropping to the top of the page. Put the two handlers on the box.
 */
export function useKeepFocus(box: RefObject<HTMLElement | null>, fallback: RefObject<HTMLElement | null>, changes: string) {
  const inside = useRef(false);

  useLayoutEffect(() => {
    if (!inside.current || box.current === null || box.current.contains(document.activeElement)) return;
    fallback.current?.focus({ preventScroll: true });
  }, [box, fallback, changes]);

  return {
    onFocus: (): void => {
      inside.current = true;
    },
    onBlur: (e: FocusEvent): void => {
      // No new target means the button was removed, so focus still belongs to the box.
      if (e.relatedTarget !== null && !e.currentTarget.contains(e.relatedTarget)) inside.current = false;
    },
  };
}
