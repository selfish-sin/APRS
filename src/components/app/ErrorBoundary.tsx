/**
 * 一页出错时不让整个程序白屏（SPEC §27.6）：记下来 → 自己再试一次 → 还不行就说清楚，给「再试一次」和「回大厅」。
 * 做过的步骤每一步都存了，出错的只是这一页的显示。
 */
import { Component, type ReactNode } from "react";
import { Icon } from "@/components/ui/icons";
import { DICTS } from "@/i18n/I18n";
import { Button } from "@/components/ui/Button";
import { recordProblem } from "@/lib/link/problems";
import { navigate } from "@/lib/router";

interface Props {
  /** 换了页就重新来过。 */
  resetKey?: string;
  children: ReactNode;
}

export class ErrorBoundary extends Component<Props, { failed: boolean; tries: number }> {
  state = { failed: false, tries: 0 };
  private timer: ReturnType<typeof setTimeout> | null = null;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    recordProblem(error);
    if (this.state.tries === 0) this.timer = setTimeout(() => this.setState({ failed: false, tries: 1 }), 300);
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && (this.state.failed || this.state.tries)) this.setState({ failed: false, tries: 0 });
  }

  componentWillUnmount() {
    if (this.timer) clearTimeout(this.timer);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.tries === 0) return null;
    // 最外面那一层在语言设置之外，所以照页面上的 lang 选
    const L = DICTS[document.documentElement.lang.startsWith("en") ? "en" : "zh"].link;
    return (
      <section className="card" role="alert" data-testid="crash">
        <h2 className="t-heading-18">
          <Icon of="alert" className="h-icon" />
          {L.crashTitle}
        </h2>
        <p className="muted">{L.crashLead}</p>
        <div className="form-actions">
          <Button Label={L.crashRetry} Style="Accent" onClick={() => this.setState({ failed: false })} />
          <Button
            Label={L.crashHome}
            Style="Secondary"
            onClick={() => {
              navigate("/hall");
              this.setState({ failed: false });
            }}
          />
        </div>
      </section>
    );
  }
}
