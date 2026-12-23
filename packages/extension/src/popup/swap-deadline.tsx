import { useEffect, useState } from 'preact/hooks';
import { formatClock, formatRelative } from '@smirk/ui';

/** Offer and session timers only. Chain refund eligibility comes from the settlement view. */
export function SwapDeadline({label, seconds}: {label:string; seconds:number}) {
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 15_000);
    document.addEventListener('visibilitychange',tick);
    return () => {clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
  },[seconds]);
  const remaining = seconds * 1000 - now;
  const valid = Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8_640_000_000_000;
  return <div data-testid="swap-activity-deadline" style={{color:valid && remaining <= 600000 ? 'var(--smirk-warning, currentColor)' : 'inherit'}}>
    {label} · {valid ? <>{formatClock(seconds,now)} ({remaining > 0 ? formatRelative(seconds,now) : 'passed'})</> : 'Time unknown'}
  </div>;
}
