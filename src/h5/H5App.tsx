/**
 * 手机 H5（SPEC §19.6）：同一个前端工程里一个轻入口（h5.html），同一套组件、样式、词典。375 宽为主。
 *   绑定页 · 我的任务（#/tasks）· 交一版（#/submit/:taskId?）· 收到的意见（#/notes）· 登录和设备（#/me，右上角小人）。
 * 和电脑端的服务器模式用同一个 store（src/lib/server/ServerStore.tsx）：IndexedDB 里存快照、日志、待上传队列，
 * 断网能看、能交（排队），联网自动补传。不靠 service worker（没有也照样排队）。
 */
import { useEffect, useMemo, type ReactNode } from "react";
import { ErrorBoundary } from "@/components/app/ErrorBoundary";
import { Toasts } from "@/components/app/shell";
import { ServerSyncStrip } from "@/components/app/sync";
import { CheckIcon, EyeIcon, HomeIcon, Icon } from "@/components/ui/icons";
import { emptyWorldState } from "@/domain/model";
import { theWorld } from "@/domain/queries";
import { I18nProvider, LangSwitch, U, useI18n } from "@/i18n/I18n";
import { FilesProvider, RemoteFilesContext, type RemoteFiles } from "@/lib/files/FilesProvider";
import { ArtworkProvider } from "@/lib/files/ArtworkProvider";
import { LookSwitch } from "@/lib/look";
import { Link, navigate, useRoute, useScrollTopOnRoute } from "@/lib/router";
import { ProblemSender } from "@/lib/link/ProblemSender";
import { ServerStoreProvider, useServer, type Boot, type ServerBoot } from "@/lib/server/ServerStore";
import { MemoryStoreProvider, useStore } from "@/lib/store";
import { isDemoTitle } from "@/lib/worlds";
import { AccountCard } from "@/pages/AdminServer";
import { BindPage, ServerLoading } from "@/pages/Bind";
import { NotesPage } from "./Notes";
import { SubmitPage } from "./Submit";
import { TasksPage } from "./Tasks";

function Tab({ to, label, icon, current, testId }: { to: string; label: string; icon: ReactNode; current: boolean; testId: string }) {
  return (
    <Link to={to} className="h5-tab" aria-current={current ? "page" : undefined} data-testid={testId}>
      {icon}
      <span>{label}</span>
    </Link>
  );
}

function H5Shell({ children }: { children: ReactNode }) {
  const { world, base } = useStore();
  const { L } = useI18n();
  const route = useRoute();
  const first = route.segments[0] ?? "tasks";
  const raw = world ? theWorld(world)?.title : null;
  const title = base === "demo" && isDemoTitle(raw) ? L.entry.kindDemo : raw ?? L.nav.guild;
  return (
    <div className="h5">
      <header className="h5-top">
        <span className="guild-mark" aria-hidden="true" data-uc="">
          {title.slice(0, 1)}
        </span>
        <span className="h5-top-title">
          <U>{title}</U>
        </span>
        <LangSwitch />
        <Link to="/me" className="h5-top-link label" aria-label={L.server.accountTitle} aria-current={first === "me" ? "page" : undefined} data-testid="h5-account">
          <Icon of="person" />
        </Link>
        <a className="h5-top-link label" href="/app/" data-testid="h5-desktop">
          {L.h5.desktop}
        </a>
      </header>
      <main className="h5-main">
        <ServerSyncStrip />
        {children}
      </main>
      <nav className="h5-tabs" aria-label={L.h5.tabsAria}>
        <Tab to="/tasks" label={L.h5.tabTasks} icon={<HomeIcon />} current={first === "tasks"} testId="h5-tab-tasks" />
        <Tab to="/submit" label={L.h5.tabSubmit} icon={<CheckIcon />} current={first === "submit"} testId="h5-tab-submit" />
        <Tab to="/notes" label={L.h5.tabNotes} icon={<EyeIcon />} current={first === "notes"} testId="h5-tab-notes" />
      </nav>
    </div>
  );
}

function H5Routes() {
  const { world, session } = useStore();
  const server = useServer()!;
  const { L } = useI18n();
  const route = useRoute();
  useScrollTopOnRoute(route.path);
  const first = route.segments[0] ?? "";
  const loggedIn = !!server.me && !!world && !!session?.memberId;
  const title = first === "submit" ? L.h5.tabSubmit : first === "notes" ? L.h5.tabNotes : first === "me" ? L.server.accountTitle : L.h5.tabTasks;
  useEffect(() => {
    document.title = `${title} · ${L.nav.appName}`;
  }, [title, L]);
  useEffect(() => {
    if (loggedIn && (first === "" || first === "bind" || first === "login")) navigate("/tasks", { replace: true });
  }, [loggedIn, first]);
  if (!server.me) return <BindPage home="/tasks" />;
  if (!loggedIn) return <ServerLoading />;
  let page: ReactNode;
  if (first === "submit") page = <SubmitPage />;
  else if (first === "notes") page = <NotesPage />;
  else if (first === "me") page = <MePage />;
  else page = <TasksPage />;
  return (
    <H5Shell>
      <ErrorBoundary resetKey={route.path}>{page}</ErrorBoundary>
    </H5Shell>
  );
}

/** 我的：登录和设备 + 外观（手机顶上放不下，收在这里）。 */
function MePage() {
  const { L } = useI18n();
  return (
    <div className="stack">
      <AccountCard />
      <section className="card" aria-label={L.nav.look}>
        <div className="row" data-justify="between">
          <h2 className="t-heading-18">
            <Icon of="sliders" className="h-icon" />
            {L.nav.look}
          </h2>
          <LookSwitch />
        </div>
      </section>
    </div>
  );
}

function NeedServer() {
  const { L } = useI18n();
  return (
    <div className="door">
      <LangSwitch className="page-lang" />
      <div className="door-inner" style={{ maxWidth: 560 }}>
        <header className="door-hero">
          <h1 className="t-title-32">{L.h5.localTitle}</h1>
          <p className="muted">{L.h5.localLead}</p>
        </header>
      </div>
    </div>
  );
}

function H5Server({ boot }: { boot: ServerBoot }) {
  const remote = useMemo<RemoteFiles>(
    () => ({
      list: async () => {
        const r = await boot.api.files();
        return r.ok ? r.files.map((f) => f.sha256) : [];
      },
      get: (sha) => boot.api.file(sha),
    }),
    [boot.api]
  );
  return (
    <ServerStoreProvider boot={boot}>
      <I18nProvider>
        <RemoteFilesContext.Provider value={remote}>
          <FilesProvider>
            <ArtworkProvider>
              <H5Routes />
            </ArtworkProvider>
            <ProblemSender />
            <Toasts />
          </FilesProvider>
        </RemoteFilesContext.Provider>
      </I18nProvider>
    </ServerStoreProvider>
  );
}

export function H5App({ boot }: { boot: Boot }) {
  if (boot.mode === "server") return <H5Server boot={boot} />;
  return <LocalNotice />;
}

/** 不是从服务器打开的（直接打开文件、静态站）：只说一句。词典要 I18nProvider，它又要一个 store：给一个空的。 */
function LocalNotice() {
  return (
    <EmptyStore>
      <I18nProvider>
        <NeedServer />
      </I18nProvider>
    </EmptyStore>
  );
}

function EmptyStore({ children }: { children: ReactNode }) {
  const world = useMemo(() => emptyWorldState(), []);
  return (
    <MemoryStoreProvider world={world} worldId="wld_none" base="empty" memberId={null}>
      {children}
    </MemoryStoreProvider>
  );
}
