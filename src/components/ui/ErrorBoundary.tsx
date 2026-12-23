import React from 'react';

interface ErrorBoundaryState {
  failed: boolean;
}

export class ErrorBoundary extends React.Component<
  { children?: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="kf-error-boundary" role="alert">
        <p className="kf-body">This section could not be displayed.</p>
        <button
          type="button"
          className="kf-btn kf-btn--primary"
          onClick={() => location.reload()}
        >
          Reload page
        </button>
      </div>
    );
  }
}
