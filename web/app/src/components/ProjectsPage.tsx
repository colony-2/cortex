import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Alert, Button, Input, Modal, Spin, Tag, type InputRef } from 'antd';
import { APIError, clearUserEmail, createProject, isAuthenticated, listProjects, type Project } from '@colony2/shared';
import { createRequestId } from '@colony2/shared/cellProtocol';
import AccountMenu from './AccountMenu';
import LoginPage from './LoginPage';
import { reviewInboxPath } from '../utils/reviewDocumentLocation';

export const projectHome = (id: string) => `/project/${encodeURIComponent(id)}/`;

const denied = (error: unknown) => error instanceof APIError && [401, 403].includes(error.status);

function CreateProjectDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<InputRef>(null);
  const active = useRef<AbortController | null>(null);
  const submission = useRef<{ name: string; requestId: string }>();
  useEffect(() => () => active.current?.abort(), []);

  const submit = async () => {
    if (active.current) return;
    const value = name.trim();
    if (!value) { setError('Enter a project name.'); return; }
    if (submission.current?.name !== value) submission.current = { name: value, requestId: createRequestId() };
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const project = await createProject(value, submission.current.requestId, controller.signal);
      if (!controller.signal.aborted) navigate(projectHome(project.id), { replace: true });
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(denied(error) ? 'You do not have access to create projects.'
        : error instanceof APIError && error.status === 400 ? 'JobDB rejected this project name. Check the name and try again.'
        : error instanceof APIError && error.status === 409 ? 'This submission conflicts with an existing request or project. Edit the name and try again.'
        : 'Could not confirm creation. Retry with the same name to avoid creating a duplicate.');
    } finally {
      if (!controller.signal.aborted) { active.current = null; setBusy(false); }
    }
  };

  return <Modal open title="Create project" onCancel={onClose} onOk={submit} okText="Create project"
    confirmLoading={busy} cancelButtonProps={{ disabled: busy }} closable={!busy} keyboard={!busy} maskClosable={false}
    afterOpenChange={open => { if (open) input.current?.focus(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p id="project-name-description">JobDB generates a permanent project ID. Use the name to recognize the project.</p>
      <label htmlFor="new-project-name">Project name</label>
      <Input ref={input} id="new-project-name" autoComplete="off" value={name} readOnly={busy}
        aria-invalid={!!error} aria-describedby={`project-name-description${error ? ' project-create-error' : ''}`}
        onChange={event => { setName(event.target.value); setError(''); }} />
      {error && <p id="project-create-error" role="alert">{error}</p>}
    </form>
  </Modal>;
}

function ProjectCatalog() {
  const navigate = useNavigate();
  const location = useLocation();
  const currentProject = location.state?.currentProject;
  const [projects, setProjects] = useState<Project[]>([]);
  const [next, setNext] = useState<string>();
  const [pending, setPending] = useState(true);
  const [failure, setFailure] = useState<'denied' | 'unavailable'>();
  const [creating, setCreating] = useState(false);
  const active = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const load = async (token?: string) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      const page = await listProjects(token, controller.signal);
      if (controller.signal.aborted) return;
      setProjects(previous => token ? [...previous, ...page.projects.filter(project => !previous.some(item => item.id === project.id))] : page.projects);
      setNext(page.nextPageToken);
    } catch (error) {
      if (!controller.signal.aborted) setFailure(denied(error) ? 'denied' : 'unavailable');
    } finally {
      if (!controller.signal.aborted) { active.current = null; setPending(false); }
    }
  };

  useEffect(() => {
    document.title = 'cortex: Projects';
    heading.current?.focus();
    void load();
    return () => { active.current?.abort(); active.current = null; };
  }, []);

  return <main className="projects-page">
    {currentProject ? <Button type="link" onClick={() => navigate(-1)}>← Back</Button> : <Link to={projectHome('c2')}>← Default project</Link>}
    <div className="projects-title-row">
      <div><h1 ref={heading} tabIndex={-1}>Projects</h1><p>Choose a project or create a new one.</p></div>
      <Button ref={trigger} type="primary" disabled={pending && !projects.length || failure === 'denied'} onClick={() => setCreating(true)}>Create project</Button>
    </div>
    {failure && <Alert showIcon type={failure === 'denied' ? 'warning' : 'error'}
      message={failure === 'denied' ? 'You do not have access to the project catalog.' : 'Project catalog unavailable.'}
      action={<Button onClick={() => void load(next)}>Retry</Button>} />}
    {pending && !projects.length && <div role="status"><Spin size="small" /> Loading projects…</div>}
    {!pending && !failure && !projects.length && <p className="project-empty">No projects yet.</p>}
    {!!projects.length && <ul className="project-list" aria-label="Project catalog">
      {projects.map(project => <li key={project.id}>
        <div><strong>{project.name}</strong> <code>{project.id}</code></div>
        {project.id === currentProject && <Tag color="blue">Current project</Tag>}
        <Link className="project-switch" to={projectHome(project.id)} aria-label={`Open ${project.name}`}>Open</Link>
      </li>)}
    </ul>}
    {next && !failure && <Button loading={pending} onClick={() => void load(next)}>Load more projects</Button>}
    {creating && <CreateProjectDialog onClose={() => { setCreating(false); requestAnimationFrame(() => trigger.current?.focus()); }} />}
  </main>;
}

export default function ProjectsPage() {
  const [authenticated, setAuthenticated] = useState(isAuthenticated());
  const currentProject = useLocation().state?.currentProject;
  const inboxProject = typeof currentProject === 'string' ? currentProject : 'c2';
  if (!authenticated) return <LoginPage onLogin={() => setAuthenticated(true)} />;
  return <div className="projects-shell">
    <header>
      <Link className="inbox-brand-link" to={reviewInboxPath(inboxProject, '')} aria-label="Cortex Inbox">cortex</Link>
      <AccountMenu onLogout={() => { clearUserEmail(); setAuthenticated(false); }} />
    </header>
    <ProjectCatalog />
  </div>;
}
