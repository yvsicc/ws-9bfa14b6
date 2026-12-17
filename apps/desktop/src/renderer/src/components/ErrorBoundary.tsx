import { Component, type ReactNode } from "react";

/** Keeps one broken screen from blanking the whole window. */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null; key?: string }> {
  state: { error: Error | null; key?: string } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: { resetKey?: string }, state: { error: Error | null; key?: string }) {
    // Moving to another screen clears the error.
    if (props.resetKey !== state.key) return { error: null, key: props.resetKey };
    return null;
  }

  componentDidCatch(error: Error) {
    console.error("Screen crashed:", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <p className="text-[15px] font-medium">This screen hit a problem.</p>
        <p className="max-w-[460px] text-[12.5px] text-dim">{this.state.error.message}</p>
        <div className="flex gap-2">
          <button onClick={() => this.setState({ error: null })} className="h-8 rounded-lg border border-line px-3.5 text-[13px] hover:bg-panel2">
            Try again
          </button>
          <button onClick={() => location.reload()} className="h-8 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-[#06281d] hover:brightness-110">
            Reload Adapt
          </button>
        </div>
      </div>
    );
  }
}
