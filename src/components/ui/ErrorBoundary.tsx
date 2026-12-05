import { translate } from '@/i18n/translate';
import React, { Component, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, errorInfo);
    this.setState({ errorInfo });
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
    this.props.onReset?.();
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="min-h-screen w-full flex items-center justify-center bg-bg-dark p-4">
          <div className="max-w-lg w-full bg-bg-card border border-border rounded-2xl p-8 shadow-xl">
            <div className="flex items-center justify-center w-16 h-16 rounded-full bg-danger/10 mb-6 mx-auto">
              <AlertTriangle className="w-8 h-8 text-danger" />
            </div>

            <h2 className="text-xl font-bold text-text-heading text-center mb-2">
              {translate("界面出现错误")}
            </h2>
            <p className="text-sm text-text-secondary text-center mb-6">
              {translate("应用程序遇到了意外错误，请尝试刷新或返回首页")}
            </p>

            <div className="bg-bg-dark rounded-lg p-4 mb-6 border border-border overflow-auto max-h-40">
              <p className="text-xs text-danger font-mono break-all">
                {this.state.error?.message || '未知错误'}
              </p>
              {this.state.errorInfo && (
                <details className="mt-2">
                  <summary className="text-xs text-text-muted cursor-pointer">{translate("查看详细信息")}</summary>
                  <pre className="text-xs text-text-muted mt-2 whitespace-pre-wrap">
                    {this.state.errorInfo.componentStack}
                  </pre>
                </details>
              )}
            </div>

            <div className="flex gap-3 justify-center">
              <button
                onClick={this.handleReset}
                className="flex items-center gap-2 px-4 py-2.5 bg-accent-primary text-white rounded-lg text-sm font-medium hover:bg-accent-primary/90 transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                {translate("重试")}
              </button>
              <button
                onClick={this.handleReload}
                className="flex items-center gap-2 px-4 py-2.5 bg-bg-dark border border-border text-text-primary rounded-lg text-sm font-medium hover:bg-bg-dark/80 transition-colors"
              >
                <Home className="w-4 h-4" />
                {translate("刷新页面")}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
