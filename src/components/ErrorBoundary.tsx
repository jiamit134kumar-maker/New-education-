import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Something went wrong.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Application Error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      const offline = typeof navigator !== 'undefined' && !navigator.onLine;
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#0B0F17] text-[#F8FAFC]">
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#121826] p-6 text-center shadow-2xl">
            <h1 className="text-lg font-bold text-[#F8FAFC]">
              {offline ? 'Offline Recovery' : 'Unable to load view'}
            </h1>
            <p className="mt-2 text-sm text-[#94A3B8] leading-relaxed">
              {offline
                ? 'This view needs a quick reload to restore your saved offline content.'
                : 'A display error occurred. Reload the app to continue safely.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold active:scale-[0.97] transition-all cursor-pointer"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
