import { useTimer } from '../hooks/useTimer';
import './Timer.css';

interface TimerProps {
  endsAt: number | null;
  label?: string;
  warn?: number;
}

/** "45s" for short countdowns, "4:05" once a minute or more remains. */
function format(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  return `${mins}:${String(seconds % 60).padStart(2, '0')}`;
}

export function Timer({ endsAt, label, warn = 5 }: TimerProps) {
  const seconds = useTimer(endsAt);
  const isUrgent = seconds > 0 && seconds <= warn;

  return (
    <div className={`timer ${isUrgent ? 'timer--urgent' : ''}`}>
      {label && <span className="timer__label">{label}</span>}
      <span className="timer__value">{format(seconds)}</span>
    </div>
  );
}
