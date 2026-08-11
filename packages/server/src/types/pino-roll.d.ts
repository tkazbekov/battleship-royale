/**
 * pino-roll ships no type declarations (v4.0.0). It is normally used as a pino
 * worker transport, where types don't matter — we use it as an in-process
 * stream instead so that flushSync() is available on crash, which means we
 * need the shape here.
 *
 * The factory resolves to a SonicBoom instance.
 */
declare module 'pino-roll' {
  import type SonicBoom from 'sonic-boom';

  interface PinoRollOptions {
    /** Path prefix; pino-roll appends an index and the extension. */
    file: string;
    extension?: string;
    /** 'daily' | 'hourly' | milliseconds */
    frequency?: 'daily' | 'hourly' | number;
    /** Size cap per file, e.g. '20m'. */
    size?: string;
    mkdir?: boolean;
    /** Retention. `count` keeps only the N most recent files. */
    limit?: { count?: number; removeOtherLogFiles?: boolean };
    dateFormat?: string;
    symlink?: boolean;
  }

  export default function build(options: PinoRollOptions): Promise<SonicBoom>;
}
