/**
 * 页面路由（hash）：
 *   本机模式：没打开制作组 → 进门；没登录 → 登录；登录了 → 外壳 + 各页。
 *   服务器模式（SPEC §19.5，从服务器的 /app/ 打开）：没有会话 → 绑定页；读到制作组 → 外壳 + 各页，顶上一条同步状态。
 */
import { useEffect, useMemo } from "react";
import { FilesNotice, StorageNotices, StorageUiProvider } from "@/components/storage";
import { ErrorBoundary } from "@/components/app/ErrorBoundary";
import { AppShell, Toasts } from "@/components/app/shell";
import { navigate, useRoute, useScrollTopOnRoute } from "@/lib/router";
import { DesktopUpdate } from "@/components/app/DesktopUpdate";
import { FilesProvider, RemoteFilesContext, type RemoteFiles } from "@/lib/files/FilesProvider";
import { ArtworkProvider } from "@/lib/files/ArtworkProvider";
import { LinkProvider } from "@/lib/link/LinkProvider";
import { ProblemSender } from "@/lib/link/ProblemSender";
import { ServerStoreProvider, useServer, type Boot, type ServerBoot } from "@/lib/server/ServerStore";
import { BindPage, ServerLoading } from "@/pages/Bind";
import { I18nProvider, useI18n } from "@/i18n/I18n";
import { StoreProvider, useStore } from "@/lib/store";
import { AdminPage } from "@/pages/Admin";
import { BackupPage } from "@/pages/Backup";
import { CutPage } from "@/pages/Cut";
import { EnrollPage } from "@/pages/Enroll";
import { EntryPage } from "@/pages/Entry";
import { HallPage } from "@/pages/Hall";
import { LinkPage } from "@/pages/Link";
import { LocalPage } from "@/pages/Local";
import { LoginPage } from "@/pages/Login";
import { DocPage } from "@/pages/DocPage";
import { LibraryIndexPage, LibraryPage } from "@/pages/Library";
import { MemberPage, MembersPage } from "@/pages/Member";
import { NotFound } from "@/pages/NotFound";
import { ProjectPage } from "@/pages/Project";
import { ProjectsPage } from "@/pages/Projects";
import { StagePage } from "@/pages/StagePage";
import { MoneyPage } from "@/pages/Money";
import { ReviewPage } from "@/pages/Review";

const TITLE_KEYS = ["hall", "enroll", "projects", "project", "cut", "review", "money", "admin", "members", "member", "me", "backup", "link", "local", "library", "page", "login"] as const;
type TitleKey = (typeof TITLE_KEYS)[number];

function Page() {
  const route = useRoute();
  switch (route.segments[0]) {
    case "hall":
      return <HallPage />;
    case "enroll":
      return <EnrollPage />;
    case "projects":
      return <ProjectsPage />;
    case "project":
      if (route.segments[2] === "stage" && route.segments[3]) return <StagePage />;
      if (route.segments[2] === "settings") return <SettingsRedirect id={route.segments[1]} />;
      return <ProjectPage />;
    case "cut":
      return <CutPage />;
    case "review":
      return <ReviewPage />;
    case "money":
      return <MoneyPage />;
    case "admin":
      return <AdminPage />;
    case "members":
      return <MembersPage />;
    case "member":
    case "me":
      return <MemberPage />;
    case "backup":
      return <BackupPage />;
    case "link":
      return <LinkPage />;
    case "local":
      return <LocalPage />;
    case "library":
      return route.segments[1] ? <LibraryPage /> : <LibraryIndexPage />;
    case "page":
      return <DocPage />;
    default:
      return <NotFound />;
  }
}

/** 原来的「改项目」页（§17 去掉了）：旧链接转到项目档案。 */
function SettingsRedirect({ id }: { id: string }) {
  useEffect(() => {
    navigate(`/project/${id}?tab=profile`, { replace: true });
  }, [id]);
  return null;
}

function Routes() {
  const { ready, world, session } = useStore();
  const { L } = useI18n();
  const route = useRoute();
  useScrollTopOnRoute(route.path);
  const loggedIn = !!world && !!session?.memberId;
  const first = route.segments[0] ?? "";

  const key = (route.segments[0] === "project" && route.segments[2] === "stage" ? "stage" : route.segments[0] === "project" && route.segments[2] === "audit" ? "audit" : TITLE_KEYS.find((k) => k === first)) as TitleKey | "stage" | "audit" | undefined;
  const pageTitle = key ? L.nav[key] : null;
  useEffect(() => {
    document.title = `${pageTitle ? `${pageTitle} · ` : ""}${L.nav.appName}`;
  }, [pageTitle, L]);

  useEffect(() => {
    if (!ready) return;
    if (loggedIn && (first === "" || first === "login")) navigate("/hall", { replace: true });
    if (world && !loggedIn && first !== "login") navigate(first ? `/login?back=${encodeURIComponent(route.path)}` : "/login", { replace: true });
  }, [ready, loggedIn, world, first, route.path]);

  if (!ready) return null;
  if (!world) return <EntryPage />;
  if (!loggedIn) return <LoginPage />;
  return (
    <AppShell>
      <ErrorBoundary resetKey={route.path}>
        <Page />
      </ErrorBoundary>
    </AppShell>
  );
}

/** 服务器模式的路由：没会话 → 绑定页；制作组还没读到 → 等一下；其余和本机模式一样。 */
function ServerRoutes() {
  const { world, session } = useStore();
  const server = useServer()!;
  const { L } = useI18n();
  const route = useRoute();
  useScrollTopOnRoute(route.path);
  const first = route.segments[0] ?? "";
  const loggedIn = !!server.me && !!world && !!session?.memberId;
  const key = (route.segments[0] === "project" && route.segments[2] === "stage" ? "stage" : route.segments[0] === "project" && route.segments[2] === "audit" ? "audit" : TITLE_KEYS.find((k) => k === first)) as TitleKey | "stage" | "audit" | undefined;
  const pageTitle = key ? L.nav[key] : null;
  useEffect(() => {
    document.title = `${pageTitle ? `${pageTitle} · ` : ""}${L.nav.appName}`;
  }, [pageTitle, L]);
  useEffect(() => {
    if (loggedIn && (first === "" || first === "login" || first === "bind")) navigate("/hall", { replace: true });
  }, [loggedIn, first]);
  if (!server.me) return <BindPage />;
  if (!loggedIn) return <ServerLoading />;
  return (
    <AppShell>
      <ErrorBoundary resetKey={route.path}>
        <Page />
      </ErrorBoundary>
    </AppShell>
  );
}

function ServerApp({ boot }: { boot: ServerBoot }) {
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
              <StorageUiProvider>
                <ServerRoutes />
                <ProblemSender />
                <FilesNotice />
                <Toasts />
              </StorageUiProvider>
            </ArtworkProvider>
          </FilesProvider>
        </RemoteFilesContext.Provider>
      </I18nProvider>
    </ServerStoreProvider>
  );
}

export function App({ boot }: { boot?: Boot } = {}) {
  if (boot?.mode === "server") return <ServerApp boot={boot} />;
  return (
    <StoreProvider>
      <I18nProvider>
        <LinkProvider>
          <FilesProvider>
            <ArtworkProvider>
              <StorageUiProvider>
                <Routes />
                <StorageNotices />
                <FilesNotice />
                <Toasts />
                <DesktopUpdate />
              </StorageUiProvider>
            </ArtworkProvider>
          </FilesProvider>
        </LinkProvider>
      </I18nProvider>
    </StoreProvider>
  );
}
