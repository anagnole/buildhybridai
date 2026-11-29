import React from "react";

interface Props {
  /** Shown in the message, e.g. "chat" or "graph". */
  area: string;
  children: React.ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Keeps one crashed panel from blanking the whole app, and shows the error
 * so it can be reported instead of a black screen.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[${this.props.area}] crashed`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="panel-crash">
        <strong>The {this.props.area} panel hit an error.</strong>
        <pre className="privacy-json">{`${error.name}: ${error.message}\n${(error.stack ?? "").split("\n").slice(1, 6).join("\n")}`}</pre>
        <button type="button" className="ask-cloud-btn" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    );
  }
}
