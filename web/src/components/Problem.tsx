import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { ApiError } from '@/lib/errors';
import { cn } from '@/lib/utils';

// One way to show a problem everywhere: what happened, what to do, a retry, and the request id for reports.
export function ErrorNote({ error, onRetry, compact, className }: { error: ApiError; onRetry?: () => void; compact?: boolean; className?: string }) {
  const tone = error.kind === 'offline' ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-red-200 bg-red-50 text-red-950';
  return (
    <div role="alert" className={cn('rounded-md border px-3 py-2 text-[13px]', tone, className)}>
      <span className="font-medium">{error.message}</span>
      {!compact && error.hint && <span className="ml-1.5 opacity-80">{error.hint}</span>}
      {onRetry && error.kind !== 'offline' && <button onClick={onRetry} className="ml-2 underline underline-offset-2 hover:no-underline">Try again</button>}
      {error.kind === 'offline' && <span className="ml-2 opacity-70">Retrying</span>}
      {!compact && error.requestId && <span className="ml-2 opacity-60 text-[11.5px]">Request {error.requestId}</span>}
    </div>
  );
}

// A bug while drawing one part of the page shows a note in that part instead of a blank page.
export class Boundary extends Component<{ name: string; children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`[${this.props.name}]`, error, info.componentStack); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-950">
        <span className="font-medium">The {this.props.name} couldn't be shown.</span>
        <button onClick={() => this.setState({ error: undefined })} className="ml-2 underline underline-offset-2">Try again</button>
        <button onClick={() => location.reload()} className="ml-2 underline underline-offset-2">Reload the page</button>
        <span className="block mt-1 opacity-70 text-[12px] break-words">{this.state.error.message}</span>
      </div>
    );
  }
}
