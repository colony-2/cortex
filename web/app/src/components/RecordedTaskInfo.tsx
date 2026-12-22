import { Alert, Descriptions, Space, Typography } from 'antd';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { StoryNode } from '../utils/storyTree';
import { jobThreadPath } from '../utils/jobThreadPath';

function field(value: unknown, ...path: string[]): unknown {
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) return;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function text(value: unknown, ...path: string[]) {
  const item = field(value, ...path);
  return typeof item === 'string' && item.trim() ? item : undefined;
}

function records(value: unknown) {
  return Array.isArray(value) ? value as unknown[] : [];
}

function code(value: string | undefined) {
  return value ? <Typography.Text code>{value}</Typography.Text> : 'Not recorded';
}

type Fact = [label: string, value: ReactNode];
type Summary = { title: string; facts: Fact[] };

function recipeInfo(task: StoryNode): Summary | undefined {
  const { title, input, output } = task;
  if (title === 'recipe_root_source_resolve') {
    const facts: Fact[] = [['Recipe', code(text(output, 'resolved_selector') ?? text(output, 'artifact_name'))]];
    const requested = text(output, 'submitted_selector') ?? text(input, 'selector');
    if (requested) facts.push(['Requested selector', code(requested)]);
    if (text(output, 'source_kind') !== 'artifact') facts.push(['Commit', code(text(output, 'resolved_commit'))]);
    return { title: 'Initial recipe resolution', facts };
  }
  const capture = title === 'recipe_late_capture';
  if (title !== 'recipe_late_select' && !capture) return;

  const selection = capture ? field(output, 'selection') ?? field(input, 'selection') : output ?? input;
  const declaring = text(selection, 'declaration', 'declaring_source', 'resolved_selector') ?? '';
  const callsite = text(selection, 'declaration', 'callsite_path');
  const upgrade = /(?:^|\/)recipes\/(?:adaptive3\/upgrade|adaptive4\/activities\/upgrade)\.yaml(?:@[^/]+)?$/.test(declaring);
  const phase = !upgrade ? undefined : callsite?.endsWith('/takeover') ? 'Takeover'
    : callsite?.endsWith('/check/[1]') ? 'Compatibility probe' : undefined;
  const facts: Fact[] = [
    ['Recipe', code(text(selection, 'selector'))], ['Commit', code(text(selection, 'commit'))],
  ];
  if (phase) facts.push(['Upgrade phase', phase]);
  return {
    title: `${upgrade ? 'Workflow upgrade' : 'Late recipe include'} — ${capture ? 'capture recipe' : 'resolve recipe'}`,
    facts,
  };
}

const publicationLabels = new Map([
  ['published', 'Published'], ['already_present', 'Already present'], ['no_changes', 'No changes'],
]);

function mergeInfo(task: StoryNode): Summary | undefined {
  const { input, output } = task;
  if (task.op_type !== 'merge' && !task.title.startsWith('merge:')) return;
  const disposition = text(output, 'publication_disposition');
  return { title: 'Merge to Git destination', facts: [
    ['Repository', code(text(input, 'upstream_repo'))],
    ['Branch', code(text(output, 'publication_branch') ?? text(output, 'target_branch') ?? text(input, 'upstream_branch'))],
    ['Publication', disposition ? publicationLabels.get(disposition) ?? disposition : 'Not recorded'],
    ['Merged commit', code(text(output, 'merged_hash'))],
  ] };
}

const childActions = new Map([
  ['recipe.run_and_get_result:start', 'Start'], ['recipes.run:start', 'Start'], ['recipes.run_and_wait:start', 'Start'],
  ['recipe.child_group.start:start', 'Start'], ['recipe.child_group.run_and_get_result:start', 'Start'],
  ['recipe.await_result:wait_and_get', 'Wait'], ['recipe.await_result_soft:inspect', 'Wait'],
  ['recipe.run_and_get_result:finish', 'Wait'], ['recipes.run_and_wait:await', 'Wait'],
  ['recipe.child_group.run_and_get_result:await', 'Wait'],
  ['recipe.await_result:await_replacement', 'Wait'], ['recipe.await_result_soft:await_replacement', 'Wait'],
  ['recipe.run_and_get_result:await_replacement', 'Wait'], ['recipes.run_and_wait:await_replacement', 'Wait'],
  ['recipe.child_group.run_and_get_result:await_replacement', 'Wait'],
  ['recipe.get_result:get', 'Read'], ['recipe.child_group.run_and_get_result:collect', 'Read'],
]);

function childInfo(task: StoryNode, project: string): Summary | undefined {
  const { title, input, output } = task;
  const job = (id: string | undefined, tenant = project) => id ? <Link to={jobThreadPath(tenant, id)}>{id}</Link> : 'Not recorded';
  if (title === 'parallel-launch') {
    return { title: 'Start parallel child job', facts: [
      ['Branch', text(input, 'branch_id') ?? 'Not recorded'],
      ['Child job', job(text(output, 'job_id'))],
      ['Launch status', text(output, 'status') ?? 'Not recorded'],
    ] };
  }
  if (title === 'parallel-collect') {
    const branches = field(output, 'branches');
    const results = branches && typeof branches === 'object' && !Array.isArray(branches) ? Object.entries(branches) : [];
    return { title: 'Collect parallel child results', facts: [
      ['Branches', results.length ? <Space direction="vertical" size="small">
        {results.map(([branch, result]) => {
          const id = text(result, 'job_id');
          return <div key={branch}>
            <Typography.Text strong>{branch}</Typography.Text>
            <div>{id ? job(id) : 'Child job not recorded'}</div>
            <Typography.Text type="secondary">Child status: {text(result, 'status') ?? 'Not recorded'}</Typography.Text>
          </div>;
        })}
      </Space> : 'No collected results recorded'],
    ] };
  }
  const action = childActions.get(title);
  if (!action) return;

  const resultId = text(output, 'result', 'job') ?? text(output, 'job_id');
  const slots = records(field(input, 'replacement_wait', 'slots'));
  const replacementSlot = slots.length === 1 ? slots[0] : undefined;
  const targetId = text(input, 'target', 'job') ?? text(input, 'job_id') ?? text(replacementSlot, 'path', '0');
  const condition = text(input, 'wait', 'condition') ?? text(replacementSlot, 'condition');
  const facts: Fact[] = [];

  if (action === 'Start') {
    const recipes = [...new Set([input, ...records(field(input, 'recipes'))].flatMap(item => text(item, 'name') ?? []))];
    if (recipes.length) facts.push(['Recipe', recipes.map(name => <div key={name}>{code(name)}</div>)]);
    const cell = text(output, 'cell') ?? text(input, 'cell_name');
    if (cell) facts.push(['Cell', cell]);
    if (resultId) facts.push(['Child job', job(text(output, 'job_id') ?? resultId, text(output, 'tenant_id'))]);
  } else {
    if (targetId) facts.push([resultId && resultId !== targetId ? 'Requested child' : 'Child job', job(targetId)]);
    if (resultId && resultId !== targetId) facts.push([targetId ? 'Result from' : 'Child job', job(resultId)]);
    if (action === 'Wait' && condition) facts.push(['Wait condition', condition]);
    const status = text(output, 'status');
    if (status) facts.push(['Child status', status]);
  }

  const children = (value: unknown) => [...records(field(value, 'items')), ...records(field(value, 'children'))];
  const outputChildren = children(output);
  const batch = outputChildren.length || action === 'Start' ? outputChildren : children(input);
  const childLinks = batch.flatMap(item => {
    const id = text(item, 'job_id');
    if (!id) return [];
    const result = text(item, 'result', 'job');
    const detail = text(item, 'status') ?? text(item, 'cell') ?? text(item, 'cell_name');
    return <div key={id}>{job(id, text(item, 'tenant_id'))}{detail && ` — ${detail}`}
      {result && result !== id && <> → {job(result, text(item, 'tenant_id'))}</>}</div>;
  });
  if (childLinks.length) facts.push(['Child jobs', childLinks]);
  if (!targetId && !resultId && !childLinks.length) facts.push(['Child job', 'Not recorded']);
  return { title: action === 'Wait' ? 'Wait for child jobs' : action === 'Start' ? 'Start child jobs' : 'Read child results', facts };
}

export default function RecordedTaskInfo({ task, projectId }: { task: StoryNode; projectId: string }) {
  const summary = recipeInfo(task) ?? mergeInfo(task) ?? childInfo(task, projectId);
  const status = task.status.charAt(0).toUpperCase() + task.status.slice(1);
  const facts: Fact[] = [['Task status', status], ...(summary?.facts ?? [])];
  return <Space direction="vertical" size="small" style={{ width: '100%' }}>
    {summary && <Typography.Text strong>{summary.title}</Typography.Text>}
    {task.error && <Alert type="error" showIcon message={task.error.code || 'Task failure'}
      description={<span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{task.error.message}</span>} />}
    <Descriptions column={1} bordered size="small" styles={{ label: { width: 150 }, content: { overflowWrap: 'anywhere' } }}
      items={facts.map(([label, children]) => ({ key: label, label, children }))} />
    {!summary && <Typography.Text type="secondary">No activity-specific summary is available. See Overview for task details.</Typography.Text>}
  </Space>;
}
