import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            padding: "1.25rem",
            borderRadius: "10px",
            border: "1px solid rgba(244, 63, 94, 0.45)",
            background: "rgba(244, 63, 94, 0.1)",
            color: "#fecdd3",
          }}
        >
          <strong style={{ display: "block", marginBottom: "0.35rem" }}>
            {this.props.fallbackTitle ?? "Interactive module unavailable"}
          </strong>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.84rem" }}>
            {this.state.message}
          </span>
        </div>
      );
    }
    return this.props.children;
  }
}
