import { useTimer } from '../hooks/useTimer';
import './Timer.css';

interface TimerProps {
  endsAt: number | null;
  label?: string;
  warn?: number;
}

export function Timer({ endsAt, label, warn = 5 }: TimerProps) {
  const seconds = useTimer(endsAt);
  const isUrgent = seconds > 0 && seconds <= warn;

  return (
    <div className={`timer ${isUrgent ? 'timer--urgent' : ''}`}>
      {label && <span className="timer__label">{label}</span>}
      <span className="timer__value">{seconds}s</span>
    </div>
  );
}
