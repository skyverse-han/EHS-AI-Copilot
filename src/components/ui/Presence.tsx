import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';

interface PresenceProps extends HTMLAttributes<HTMLDivElement> {
  show: boolean;
  children: ReactNode;
  onExitComplete?: () => void;
}

const PresenceContext = createContext(true);

export function usePresenceVisible() {
  return useContext(PresenceContext);
}

export function Presence({
  show: requested, children, onExitComplete, onTransitionEnd, className, ...props
}: PresenceProps) {
  const ancestorVisible = usePresenceVisible();
  const show = requested && ancestorVisible;
  const [retained, setRetained] = useState(show);
  const element = useRef<HTMLDivElement>(null);
  const visibleChildren = useRef(children);
  const exitCallback = useRef(onExitComplete);
  const exitPending = useRef(false);

  if (show && !retained) setRetained(true);

  useLayoutEffect(() => {
    if (show) visibleChildren.current = children;
    exitCallback.current = onExitComplete;
  }, [children, onExitComplete, show]);

  function finishExit() {
    if (!exitPending.current) return;
    exitPending.current = false;
    setRetained(false);
    exitCallback.current?.();
  }

  useLayoutEffect(() => {
    if (show || !retained || !element.current) return;
    exitPending.current = true;
    const duration = getComputedStyle(element.current).transitionDuration.split(',')[0].trim();
    const milliseconds = parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000);
    if (!milliseconds) {
      finishExit();
      return;
    }
    const timer = window.setTimeout(finishExit, milliseconds + 34);
    return () => {
      exitPending.current = false;
      window.clearTimeout(timer);
    };
  }, [show, retained]);

  if (!show && !retained) return null;

  return (
    <div
      {...props}
      {...(!show ? { inert: '' } : undefined)}
      ref={element}
      className={className}
      aria-hidden={show ? props['aria-hidden'] : true}
      data-presence={show ? 'visible' : 'exiting'}
      onTransitionEnd={event => {
        onTransitionEnd?.(event);
        if (!show && event.target === event.currentTarget && event.propertyName === 'opacity') finishExit();
      }}
    >
      <PresenceContext.Provider value={show}>
        {show ? children : visibleChildren.current}
      </PresenceContext.Provider>
    </div>
  );
}
