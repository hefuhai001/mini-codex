import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/**
 * 渲染期异常兜底。
 * 没有错误边界时 React 会卸载整棵树，表现为「黑屏、界面无任何元素」，
 * 这里改成显示可读的错误信息并允许重试。
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary] 渲染出错：", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-bg px-8 text-center">
        <div className="flex flex-col items-center gap-1.5">
          <h1 className="text-[15px] font-medium text-fg">界面渲染出错</h1>
          <p className="max-w-md text-[12px] leading-relaxed text-muted">
            某个组件在渲染时抛出了异常。应用没有退出，你可以重试，或把下面的信息反馈出来。
          </p>
        </div>

        <pre className="max-h-44 w-full max-w-lg overflow-auto rounded-lg border border-line bg-panel px-3 py-2 text-left font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-rose-300/90">
          {error.message || String(error)}
        </pre>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="rounded-lg bg-fg px-3.5 py-1.5 text-[12px] font-medium text-bg transition hover:opacity-90"
          >
            重试
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg border border-line px-3.5 py-1.5 text-[12px] text-muted transition hover:border-line2 hover:text-fg"
          >
            重新加载
          </button>
        </div>
      </div>
    );
  }
}
