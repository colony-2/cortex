import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';
import type { StoryNode } from '../utils/storyTree';
import RecordedTaskInfo from './RecordedTaskInfo';

afterEach(cleanup);

const repo = 'https://github.com/colony-2/recipes.git';
const initial = '1e435a95a28c8eed11199bc4482e94e41b8ba5f5';
const upgraded = 'cb78fc93'.repeat(5);
const selector = `git+${repo}//build.yaml@${initial}`;

function info(task: Pick<StoryNode, 'title'> & Partial<StoryNode>) {
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <RecordedTaskInfo projectId="my project" task={{ kind: 'task', status: 'succeeded', path: [], ...task }} />
  </MemoryRouter>);
}

function fact(label: string) {
  return screen.getByRole('columnheader', { name: label }).parentElement!;
}

it('shows the exact source and full hash for initial recipe resolution, regardless of task ordinal', () => {
  info({ title: 'recipe_root_source_resolve', task_ordinal: 41, output: {
    source_kind: 'git', submitted_selector: 'build', resolved_selector: selector, resolved_commit: initial,
  } });
  expect(screen.getByText('Initial recipe resolution')).toBeVisible();
  expect(fact('Recipe')).toHaveTextContent(selector);
  expect(fact('Requested selector')).toHaveTextContent('build');
  expect(fact('Commit')).toHaveTextContent(initial);
});

it.each([
  ['recipe_late_select', 'root/check/[1]', 'Compatibility probe', 'resolve recipe', initial],
  ['recipe_late_capture', 'root/takeover', 'Takeover', 'capture recipe', upgraded],
] as const)('shows the recorded upgrade source for %s', (title, callsite_path, phase, action, commit) => {
  const target = `git+${repo}//recipes/adaptive4/continue.yaml@${commit}`;
  const selection = {
    selector: target, commit, path: 'recipes/adaptive4/continue.yaml', repository: repo,
    declaration: { callsite_path, declaring_source: { resolved_selector: `git+${repo}//recipes/adaptive4/activities/upgrade.yaml@${initial}` } },
  };
  info({ title, output: title === 'recipe_late_capture' ? { selection } : selection });
  expect(screen.getByText(`Workflow upgrade — ${action}`)).toBeVisible();
  expect(fact('Upgrade phase')).toHaveTextContent(phase);
  expect(fact('Recipe')).toHaveTextContent(target);
  expect(fact('Commit')).toHaveTextContent(commit);
});

it('does not call an unrelated late include an upgrade', () => {
  info({ title: 'recipe_late_select', output: { selector, commit: initial, declaration: {
    callsite_path: 'root/takeover', declaring_source: { resolved_selector: selector },
  } } });
  expect(screen.getByText('Late recipe include — resolve recipe')).toBeVisible();
  expect(screen.queryByText(/Workflow upgrade/)).not.toBeInTheDocument();
});

it('shows the recorded merge destination and outcome, distinguishing already present from a new publication', () => {
  info({ title: 'merge:merge', op_type: 'merge', input: { upstream_repo: repo, upstream_branch: 'main', repo_path: '/tmp/local' }, output: {
    target_branch: 'main', publication_branch: 'refs/heads/main', publication_disposition: 'already_present', merged_hash: upgraded,
  } });
  expect(screen.getByText('Merge to Git destination')).toBeVisible();
  expect(fact('Repository')).toHaveTextContent(repo);
  expect(fact('Branch')).toHaveTextContent('refs/heads/main');
  expect(fact('Publication')).toHaveTextContent('Already present');
  expect(fact('Merged commit')).toHaveTextContent(upgraded);
  expect(screen.queryByText('/tmp/local')).not.toBeInTheDocument();
});

it('keeps recorded merge inputs and the error when no publication was recorded', () => {
  info({ title: 'merge:merge', status: 'failed', input: { upstream_branch: 'main' }, error: { message: 'Remote advanced' } });
  expect(fact('Task status')).toHaveTextContent('Failed');
  expect(fact('Branch')).toHaveTextContent('main');
  expect(fact('Publication')).toHaveTextContent('Not recorded');
  expect(fact('Merged commit')).toHaveTextContent('Not recorded');
  expect(screen.getByText('Remote advanced')).toBeVisible();
});

it('shows launched child links and the requested recipe', () => {
  info({ title: 'recipes.run:start', input: { recipes: [{ name: 'build' }] }, output: {
    job_ids: ['child-1', 'child-2'], items: [{ job_id: 'child-1', cell: 'test' }, { job_id: 'child-2', tenant_id: 'other project' }],
  } });
  expect(screen.getByText('Start child jobs')).toBeVisible();
  expect(fact('Recipe')).toHaveTextContent('build');
  expect(fact('Child jobs')).toHaveTextContent('child-1 — test');
  expect(screen.getByRole('link', { name: 'child-1' })).toHaveAttribute('href', '/project/my%20project/jobs/child-1/story');
  expect(screen.getByRole('link', { name: 'child-2' })).toHaveAttribute('href', '/project/other%20project/jobs/child-2/story');
});

it('distinguishes the requested child and the child that returned a wait result', () => {
  info({ title: 'recipe.await_result_soft:await_replacement', input: {
    replacement_wait: { slots: [{ condition: 'complete', path: ['requested', 'replacement'] }] },
  }, output: { job_id: 'replacement', status: 'failed', terminal: true } });
  expect(screen.getByText('Wait for child jobs')).toBeVisible();
  expect(fact('Requested child')).toHaveTextContent('requested');
  expect(fact('Result from')).toHaveTextContent('replacement');
  expect(fact('Wait condition')).toHaveTextContent('complete');
  expect(fact('Child status')).toHaveTextContent('failed');
});

it('shows the recorded wait target when the child result is not yet available', () => {
  info({ title: 'recipe.await_result_soft:inspect', status: 'running', input: { target: { job: 'pending-child' }, wait: { condition: 'complete' } } });
  expect(fact('Task status')).toHaveTextContent('Running');
  expect(screen.getByRole('link', { name: 'pending-child' })).toHaveAttribute('href', '/project/my%20project/jobs/pending-child/story');
  expect(screen.queryByRole('columnheader', { name: 'Child status' })).not.toBeInTheDocument();
});

it('shows the child result link without dumping the result payload', () => {
  info({ title: 'recipe.get_result:get', output: { result: { job: 'child' }, outputs: { arbitrary: 'raw result' } } });
  expect(screen.getByText('Read child results')).toBeVisible();
  expect(screen.getByRole('link', { name: 'child' })).toHaveAttribute('href', '/project/my%20project/jobs/child/story');
  expect(screen.queryByText('raw result')).not.toBeInTheDocument();
});

it('shows the native launch branch, job link, and recorded launch status', () => {
  info({ title: 'parallel-launch', input: { branch_id: 'ubuntu-amd64' }, output: { job_id: 'ubuntu-child', status: 'started' } });
  expect(screen.getByText('Start parallel child job')).toBeVisible();
  expect(fact('Branch')).toHaveTextContent('ubuntu-amd64');
  expect(fact('Task status')).toHaveTextContent('Succeeded');
  expect(fact('Launch status')).toHaveTextContent('started');
  expect(screen.getByRole('link', { name: 'ubuntu-child' })).toHaveAttribute('href', '/project/my%20project/jobs/ubuntu-child/story');
});

it('does not guess a missing branch or job ID for a rejected launch', () => {
  info({ title: 'parallel-launch', invocation_id: 'parallel-launch:ubuntu-amd64', output: { status: 'failed' } });
  expect(fact('Branch')).toHaveTextContent('Not recorded');
  expect(fact('Child job')).toHaveTextContent('Not recorded');
  expect(fact('Launch status')).toHaveTextContent('failed');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('shows collected links and branch outcomes independently of the collect task status', () => {
  info({ title: 'parallel-collect', input: { branches: { 'ubuntu-amd64': { status: 'started' } } }, output: { branches: {
    'macos-arm64': { job_id: 'mac-child', status: 'completed', outputs: { result: 'raw payload' } },
    'ubuntu-amd64': { job_id: 'ubuntu-child', status: 'failed' },
    'ubuntu-arm64': { status: 'skipped' },
    custom: { job_id: 'custom-child' },
  } } });
  expect(screen.getByText('Collect parallel child results')).toBeVisible();
  expect(fact('Task status')).toHaveTextContent('Succeeded');
  expect(fact('Branches')).toHaveTextContent('macos-arm64mac-childChild status: completed');
  expect(fact('Branches')).toHaveTextContent('ubuntu-amd64ubuntu-childChild status: failed');
  expect(fact('Branches')).toHaveTextContent('ubuntu-arm64Child job not recordedChild status: skipped');
  expect(fact('Branches')).toHaveTextContent('customcustom-childChild status: Not recorded');
  expect(screen.getByRole('link', { name: 'mac-child' })).toHaveAttribute('href', '/project/my%20project/jobs/mac-child/story');
  expect(screen.getByRole('link', { name: 'ubuntu-child' })).toHaveAttribute('href', '/project/my%20project/jobs/ubuntu-child/story');
  expect(screen.queryByText('raw payload')).not.toBeInTheDocument();
});

it.each([undefined, { branches: [] }, { branches: 'invalid' }])('does not present pending input as a collected result (%j)', output => {
  info({ title: 'parallel-collect', status: 'running', input: { branches: { draft: { job_id: 'pending-child', status: 'started' } } }, output });
  expect(fact('Branches')).toHaveTextContent('No collected results recorded');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('handles missing and malformed facts without inventing a resolution', () => {
  info({ title: 'recipe_root_source_resolve', input: { selector: 'build' }, output: { resolved_commit: 12 } });
  expect(fact('Requested selector')).toHaveTextContent('build');
  expect(fact('Recipe')).toHaveTextContent('Not recorded');
  expect(fact('Commit')).toHaveTextContent('Not recorded');
});

it('keeps generic activities compact and ignores misleading field names', () => {
  info({ title: 'command_execution:command_execution', output: { resolved_commit: upgraded, job_id: 'unrelated' } });
  expect(screen.getByText(/See Overview/)).toBeVisible();
  expect(screen.queryByText(upgraded)).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});
