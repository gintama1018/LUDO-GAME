import { Component, type ErrorInfo, type ReactNode } from 'react';
import { captureClientException } from '../lib/sentry';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  public override state: State = { hasError: false };

  public static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    captureClientException(error, { componentStack: info.componentStack ?? '' });
  }

  public override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="mx-auto flex min-h-dvh w-full max-w-[430px] flex-col items-center justify-center bg-[#090612] p-6 text-center">
        <div className="thunder-glow w-full rounded-2xl border border-[#8B5CF6]/50 bg-[#130D24] p-6">
          <h1 className="text-xl font-extrabold text-[#F8FAFC]">Something glitched</h1>
          <p className="mt-2 text-sm text-[#A7A0BD]">
            Your live match state is safely stored on the server. Reload to jump right back in.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="touch-target mt-5 w-full rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] py-3 text-sm font-extrabold text-white"
          >
            Reload Arena
          </button>
        </div>
      </div>
    );
  }
}
