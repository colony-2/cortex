import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { BrowserRouter, Link, matchPath, Navigate, Route, Routes, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';
import { CloudServerOutlined, MenuFoldOutlined, MenuUnfoldOutlined, MenuOutlined, SearchOutlined, SettingOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Empty, Input, Layout, Tooltip, Typography } from 'antd';
import {
  InputActivityProvider,
  getUserEmail,
  clearUserEmail,
  isAuthenticated,
  getProject,
  useInputActivity,
} from '@colony2/shared';
import RunnersPage from './runners/RunnersPage';
import TreePage from './executionTree/TreePage';
import CellsList from './components/CellsList';
import CellPage from './components/CellPage';
import AdminPage from './components/AdminPage';
import JobsListPage from './components/JobsListPage';
import JobStoryPage, { type StoryThread } from './components/JobStoryPage';
import PlanningQuestionsRoute from './components/PlanningQuestionsPage';
import { planningQuestionsRoute } from './utils/planningInterview';
import { jobDetailTab } from './components/JobDetailTabs';
import { ThreadSnapshotContext, type ThreadSnapshot } from './hooks/useThreadInput';
import { useCompact } from './hooks/useCompact';
import AccountMenu from './components/AccountMenu';
import LoginPage from './components/LoginPage';
import InboxNavigation from './components/InboxNavigation';
import { createRequestId } from '@colony2/shared/cellProtocol';
import { useSavedMessageDrafts } from './hooks/useMessageDrafts';
import { useSavedReviewDrafts } from './hooks/useReviewDraft';
import ComposeJob from './components/ComposeJob';
import { ReviewReplyWindow } from './components/ReviewReply';
import { ReviewReplyDock, reviewReplyKey, type ReviewReplyTarget } from './hooks/useReviewReplyDock';
import InboxDraftsPage from './components/InboxDraftsPage';
import ProjectsPage, { projectHome } from './components/ProjectsPage';
import { JobInboxProvider } from './hooks/useJobInbox';
import { reviewInboxPath } from './utils/reviewDocumentLocation';
import { jobThreadPath, jobThreadRoute, legacyJobThreadRoute } from './utils/jobThreadPath';
import './inbox.css';

const { Header, Content, Sider } = Layout;
const headerTooltipClassNames = { root: 'inbox-header-tooltip' };

function App() {
  return (
    <BrowserRouter>
      <InputActivityProvider>
        <AppShell />
      </InputActivityProvider>
    </BrowserRouter>
  );
}

function routeProject(pathname: string): string {
  const encoded = pathname.match(/^\/project\/([^/]+)/)?.[1] ?? matchPath(shortJobThreadRoute, pathname)?.params.projectId;
  if (!encoded) return 'c2';
  try { return decodeURIComponent(encoded); } catch { return encoded; }
}

const reviewDetailPath = '/project/:projectId/reviews/:jobId';
const shortJobThreadRoute = '/:projectId/jobs/:jobId';
const loadingStoryThread: ThreadSnapshot = { refresh: async () => {} };
type DockEntry = { id:string; tenant:string; review?:ReviewReplyTarget; fromNavigationDrawer?:boolean };
const sidebarWidth = 256;
const railWidth = 76;

export function AppShell() {
  const [identity, setIdentity] = useState(getUserEmail);
  useEffect(() => {
    const changed = () => setIdentity(getUserEmail());
    window.addEventListener('cortex-ui-identity', changed);
    return () => window.removeEventListener('cortex-ui-identity', changed);
  }, []);
  return <ProjectRouter key={identity ?? ''} />;
}

function useDockState() {
  const [composers, setComposers] = useState<DockEntry[]>([]);
  const [activeComposer, setActiveComposer] = useState<string>();
  return { composers, setComposers, activeComposer, setActiveComposer };
}

function ProjectRouter() {
  const location = useLocation();
  const dock = useDockState();
  if (location.pathname === '/') return <Navigate to={projectHome('c2')} replace />;
  if (matchPath('/projects', location.pathname)) return <ProjectsPage />;
  const tenant = routeProject(location.pathname);
  if (matchPath('/project/:projectId', location.pathname)) {
    const params = new URLSearchParams(location.search);
    if (!params.has('inbox')) params.set('inbox', 'reviews');
    return <Navigate to={{ pathname: `${projectHome(tenant)}jobs`, search: params.toString(), hash: location.hash }}
      state={location.state} replace />;
  }
  return <JobInboxProvider tenant={tenant}><InboxShell tenantId={tenant} dock={dock} /></JobInboxProvider>;
}
function InboxShell({ tenantId, dock }: { tenantId: string; dock: ReturnType<typeof useDockState> }) {
  const compact = useCompact();
  const location = useLocation();
  const selectors = new URLSearchParams(location.search);
  const storyRoute = useMatch(jobThreadRoute);
  const [storyThread, setStoryThread] = useState<StoryThread>();
  const replyThread = (target: ReviewReplyTarget) => {
    if (storyRoute?.params.projectId !== target.tenant || storyRoute.params.jobId !== target.job ||
      jobDetailTab(selectors) !== 'conversation') return undefined;
    return storyThread?.projectId === target.tenant && storyThread.jobId === target.job
      ? storyThread.snapshot : loadingStoryThread;
  };
  const useNavigationDrawer = compact;
  const [metadata, setMetadata] = useState<{id: string; name: string}>();
  const projectName = metadata?.id === tenantId ? metadata.name : tenantId;
  const [collapsed, setCollapsed] = useState(false);
  const { composers, setComposers, activeComposer, setActiveComposer } = dock;
  const visibleComposers = composers.filter(entry => entry.review || entry.tenant === tenantId);
  const [sendingComposers, setSendingComposers] = useState<Set<string>>(() => new Set());
  const activeEntry = visibleComposers.find(entry => entry.id === activeComposer) ?? visibleComposers[visibleComposers.length-1];
  const activeId = activeEntry?.id;
  const backgroundInert = compact && !!activeId;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const restoreNavigationFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreNavigationFocus.current) return;
    restoreNavigationFocus.current = false;
    if (compact && !activeId && !menuOpen) menuButton.current?.focus({ preventScroll: true });
  }, [compact, activeId, menuOpen]);
  const composerDock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dock = composerDock.current;
    const active = dock?.querySelector('.inbox-composer.active');
    if (!dock || !active || dock.scrollWidth <= dock.clientWidth) return;
    const offset = active.getBoundingClientRect().right - dock.getBoundingClientRect().right;
    if (offset > 0) dock.scrollLeft += offset;
    const left = active.getBoundingClientRect().left - dock.getBoundingClientRect().left;
    if (left < 0) dock.scrollLeft += left;
  }, [activeComposer, visibleComposers.length]);
  const openComposer = (id: string, review?:ReviewReplyTarget, fromNavigationDrawer = false) => {
    setComposers(previous => previous.some(entry => entry.id === id) ? previous : [...previous, {id,tenant:review?.tenant ?? tenantId,review,fromNavigationDrawer}]);
    setActiveComposer(id);
  };
  const closeComposer = (id: string) => {
    if (compact && visibleComposers.length === 1 && activeEntry?.id === id && activeEntry.fromNavigationDrawer) {
      restoreNavigationFocus.current = true;
    }
    setComposers(previous => previous.filter(entry => entry.id !== id));
    setActiveComposer(previous => previous === id ? undefined : previous);
  };
  useEffect(() => { setMenuOpen(false); }, [useNavigationDrawer, tenantId]);
  useEffect(() => { setCollapsed(false); }, [tenantId]);
  const closeMenu = () => {
    if (!useNavigationDrawer) return;
    setMenuOpen(false);
    requestAnimationFrame(() => menuButton.current?.focus({ preventScroll: true }));
  };
  const [authenticated, setAuthenticated] = useState(isAuthenticated());
  const navigate = useNavigate();
  const { setCurrentProjectId } = useInputActivity();
  const messageDrafts = useSavedMessageDrafts(tenantId);
  const reviewDrafts = useSavedReviewDrafts(tenantId);
  const draftJobCount = new Set(reviewDrafts.map(draft => draft.job)).size;
  const showDrafts = selectors.get('inbox') === 'drafts';
  const showThreadList = !showDrafts && !!(matchPath('/jobs', location.pathname) || matchPath('/project/:projectId/jobs', location.pathname));
  const searchQuery = selectors.get('q') ?? '';
  const [searchDraft, setSearchDraft] = useState(searchQuery);
  useEffect(() => setSearchDraft(searchQuery), [location.pathname, searchQuery]);

  useEffect(() => {
    if (!authenticated) return;
    setCurrentProjectId(tenantId);
    return () => setCurrentProjectId(null);
  }, [authenticated, tenantId, setCurrentProjectId]);

  useEffect(() => {
    document.title = `cortex: ${projectName}`;
  }, [projectName]);

  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    getProject(tenantId, controller.signal).then(project => {
      if (!controller.signal.aborted && project.id === tenantId && project.name) setMetadata(project);
    }).catch(() => {});
    return () => controller.abort();
  }, [authenticated, tenantId]);

  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (query.get('executionState') === 'cells-v1') return;
    const obsolete = ['cell', 'cellSelection', 'pageToken', 'expanded', 'detail', 'inspect'];
    if (!obsolete.some(key => query.has(key))) return;
    obsolete.forEach(key => query.delete(key));
    query.set('executionState', 'cells-v1');
    navigate({ pathname: location.pathname, search: query.toString() }, { replace: true, state: null });
  }, [location.pathname, location.search, navigate]);

  if (!authenticated) {
    return <LoginPage onLogin={() => setAuthenticated(true)} />;
  }

  const searchThreads = (query: string) => {
    const params = showThreadList ? new URLSearchParams(location.search) : new URLSearchParams();
    if (query) params.set('q', query);
    else params.delete('q');
    navigate({ pathname: showThreadList ? location.pathname : `/project/${encodeURIComponent(tenantId)}/jobs`, search: params.toString() }, { replace: showThreadList });
  };

  const handleLogout = () => {
    clearUserEmail();
    setAuthenticated(false);
  };

  const rail = !useNavigationDrawer && collapsed;
  const navigation = <InboxNavigation key={tenantId} rail={rail} draftCount={draftJobCount} onCompose={() => openComposer(createRequestId(), undefined, useNavigationDrawer)} onNavigate={closeMenu}
    onExpand={() => setCollapsed(false)} />;
  const draftsPage = <InboxDraftsPage tenant={tenantId} messages={messageDrafts} reviews={reviewDrafts} sending={sendingComposers}
    openComposer={openComposer} closeComposer={closeComposer} />;
  const markSending = (id:string, sending:boolean) => setSendingComposers(previous => {
    const next = new Set(previous);
    if (sending) next.add(id); else next.delete(id);
    return next;
  });
  const backgroundProps = backgroundInert ? { inert: '' } : {};
  return <ReviewReplyDock.Provider value={{
    open: target => openComposer(reviewReplyKey(target),target),
    has: id => composers.some(entry => entry.id === id),
    activate: setActiveComposer,
  }}>
    <Layout className={`app-shell${rail ? ' inbox-rail' : ''}`}
      style={{ '--inbox-sidebar-width': useNavigationDrawer ? 'auto' : `${rail ? railWidth : sidebarWidth}px` } as CSSProperties}>
      <Header className="app-header" {...backgroundProps}>
        <div className="app-brand">
          <Button type="text" className="inbox-navigation-toggle" ref={menuButton}
            aria-label={useNavigationDrawer ? 'Open navigation' : rail ? 'Expand navigation' : 'Collapse navigation'}
            aria-expanded={useNavigationDrawer ? menuOpen : !rail}
            icon={useNavigationDrawer ? <MenuOutlined /> : rail ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => useNavigationDrawer ? setMenuOpen(true) : setCollapsed(value => !value)} />
          <Link className="inbox-brand-link" to={reviewInboxPath(tenantId, '')} aria-label="Cortex Inbox">cortex</Link>
        </div>
        <Input className="inbox-thread-search" prefix={<SearchOutlined aria-hidden />} type="search" aria-label="Search threads" placeholder="Search threads"
          allowClear value={showThreadList ? searchQuery : searchDraft}
          onChange={event => showThreadList ? searchThreads(event.target.value) : setSearchDraft(event.target.value)}
          onPressEnter={() => { if (!showThreadList && searchDraft.trim()) searchThreads(searchDraft.trim()); }} />
        <div className="project-header-control">
          <Typography.Text strong className="project-header-name" title={projectName}>{projectName}</Typography.Text>
          <Link className="project-switch" to="/projects" state={{ currentProject: tenantId }}>Switch project</Link>
        </div>
        <div className="inbox-header-actions">
          <Tooltip title="Runners" classNames={headerTooltipClassNames}><Link className="inbox-settings" aria-label="Runners" to={`/project/${encodeURIComponent(tenantId)}/runners`}><CloudServerOutlined /></Link></Tooltip>
          <Tooltip title="Settings" classNames={headerTooltipClassNames}><Link className="inbox-settings" aria-label="Settings" to={`/project/${encodeURIComponent(tenantId)}/admin`}><SettingOutlined /></Link></Tooltip>
          <AccountMenu onLogout={handleLogout} />
        </div>
      </Header>
      <Layout className="app-body" {...backgroundProps}>
        {useNavigationDrawer ? <Drawer title="Navigation" width="min(320px, 100%)" open={menuOpen} onClose={closeMenu} afterOpenChange={open => {
          // rc-drawer restores its captured element after this callback. Restore
          // our explicit opener afterwards, including interrupted animations.
          if (!open) queueMicrotask(() => menuButton.current?.focus({ preventScroll: true }));
        }}>{navigation}</Drawer>
          : <Sider className="desktop-navigation" width={sidebarWidth} collapsedWidth={railWidth} collapsed={rail} theme="light" trigger={null}>{navigation}</Sider>}
        <Content className="app-content">
          <Routes key={tenantId}>
            <Route path="/jobs" element={showDrafts ? draftsPage : <JobsListPage key={tenantId} projectId={tenantId} />} />
            <Route path="/project/:projectId/jobs" element={showDrafts ? draftsPage : <JobsRoute fallbackProjectId={tenantId} />} />
            <Route path="/project/:projectId/goals" element={<Navigate to={`/project/${encodeURIComponent(tenantId)}/jobs`} replace />} />
            <Route path="/project/:projectId/goals/:goalId" element={<Alert type="info" message="Goal links have been retired" description={<Link to={`/project/${encodeURIComponent(tenantId)}/jobs`}>Open All jobs</Link>} />} />
            <Route path="/project/:projectId/jobs/:jobId/tree" element={<TreePage />} />
            <Route path={jobThreadRoute} element={<StoryRoute fallbackProjectId={tenantId} onThreadChange={setStoryThread} />} />
            <Route path={shortJobThreadRoute} element={<JobThreadRedirect />} />
            <Route path={legacyJobThreadRoute} element={<JobThreadRedirect />} />
            <Route path={planningQuestionsRoute} element={<PlanningQuestionsRoute />} />
            <Route path="/reviews" element={<LegacyReviewRedirect fallbackProjectId={tenantId} />} />
            <Route path="/project/:projectId/reviews" element={<LegacyReviewRedirect fallbackProjectId={tenantId} />} />
            <Route path={reviewDetailPath} element={<LegacyReviewRedirect fallbackProjectId={tenantId} />} />
            <Route path="/cells" element={<CellsList key={tenantId} projectId={tenantId} />} />
            <Route path="/project/:projectId/cells/:cellId" element={<CellRoute fallbackProjectId={tenantId} />} />
            <Route path="/project/:projectId/cells" element={<CellsRoute fallbackProjectId={tenantId} />} />
            <Route path="/project/:projectId/runners/*" element={<RunnersPage />} />
            <Route path="/project/:projectId/admin" element={<AdminRoute fallbackProjectId={tenantId} />} />
            <Route path="*" element={<Navigate to={reviewInboxPath(tenantId, '')} replace />} />
          </Routes>
        </Content>
      </Layout>
      {!!visibleComposers.length && <div ref={composerDock} className="inbox-composer-dock">
        {visibleComposers.map(({id,review}) => review ? <ThreadSnapshotContext.Provider key={id} value={replyThread(review)}>
          <ReviewReplyWindow target={review} active={activeId === id} onActivate={() => setActiveComposer(id)}
            onClose={() => closeComposer(id)} onSendingChange={sending=>markSending(id,sending)} />
        </ThreadSnapshotContext.Provider>
          : <ComposeJob key={id} id={id} open active={activeId === id} onActivate={() => setActiveComposer(id)}
            onClose={() => closeComposer(id)} onRemove={() => closeComposer(id)} onSendingChange={sending=>markSending(id,sending)} />)}
      </div>}
    </Layout>
  </ReviewReplyDock.Provider>;
}

function useRouteProjectId(fallbackProjectId: string): string {
  const { projectId } = useParams<{ projectId: string }>();
  return projectId || fallbackProjectId;
}

function JobsRoute({ fallbackProjectId }: { fallbackProjectId: string }) {
  const projectId = useRouteProjectId(fallbackProjectId);
  return <JobsListPage key={projectId} projectId={projectId} />;
}

function LegacyReviewRedirect({ fallbackProjectId }: { fallbackProjectId: string }) {
  const projectId = useRouteProjectId(fallbackProjectId);
  const { jobId } = useParams();
  const location = useLocation();
  const selectors = new URLSearchParams(location.search);
  const path = `/project/${encodeURIComponent(projectId)}/jobs`;
  if (jobId) selectors.set('input','1'); else selectors.set('inbox','reviews');
  const state = jobId ? { inboxReturnTo: reviewInboxPath(projectId, location.search), ...location.state } : location.state;
  return <Navigate replace state={state} to={{pathname:jobId ? jobThreadPath(projectId, jobId) : path, search:`?${selectors}`, hash:location.hash}} />;
}

function JobThreadRedirect() {
  const { projectId, jobId } = useParams();
  const { search, hash, state } = useLocation();
  return <Navigate replace to={{ pathname: jobThreadPath(projectId!, jobId!), search, hash }} state={state} />;
}

function CellsRoute({ fallbackProjectId }: { fallbackProjectId: string }) {
  const projectId = useRouteProjectId(fallbackProjectId);
  return <CellsList key={projectId} projectId={projectId} />;
}

function AdminRoute({ fallbackProjectId }: { fallbackProjectId: string }) {
  const projectId = useRouteProjectId(fallbackProjectId);
  return <AdminPage key={projectId} projectId={projectId} />;
}

function CellRoute({ fallbackProjectId }: { fallbackProjectId: string }) {
  const projectId = useRouteProjectId(fallbackProjectId);
  const { cellId } = useParams();
  return <CellPage key={`${projectId}/${cellId}`} projectId={projectId} cellId={cellId!} />;
}

function StoryRoute({ fallbackProjectId, onThreadChange }: { fallbackProjectId: string; onThreadChange: (thread?: StoryThread) => void }) {
  const projectId = useRouteProjectId(fallbackProjectId);
  const { jobId } = useParams<{ jobId: string }>();
  if (!jobId) {
    return <Empty description="Missing job ID" />;
  }
  return <JobStoryPage key={`${projectId}/${jobId}`} projectId={projectId} onThreadChange={onThreadChange} />;
}

export default App;
