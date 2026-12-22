import { expect, it } from 'vitest';
import { canPopGraphEntry, dagPath, dagReturnPath, graphEntryState } from './navigation';
it('only pops a recorded graph entry at its original history index and route', () => {
 const pathname = '/project/t/jobs/j';
 const thread = { pathname, search: '?occurrenceId=abc', hash: '', key: 'thread', state: { inboxReturnTo: '/project/t/jobs' } };
 const previous = window.history.state;
 try {
  window.history.replaceState({idx: 3}, '');
  const graph = { ...thread, search: '?tab=dag', state: graphEntryState(thread) };
  expect(canPopGraphEntry(graph)).toBe(false);
  window.history.replaceState({idx: 4}, '');
  expect(canPopGraphEntry(graph)).toBe(true);
  expect(canPopGraphEntry({...graph, pathname: '/project/t/jobs/other'})).toBe(false);
  expect(canPopGraphEntry({...graph, state: null})).toBe(false);
  window.history.replaceState({idx: 5}, '');
  expect(canPopGraphEntry(graph)).toBe(false);
 } finally {
  window.history.replaceState(previous, '');
 }
});

it('pops a legacy graph entry only for the same project, job, and history index', () => {
 const pathname = '/project/team%20name/jobs/job%2B1';
 const origin = { path: '/project/team%20name/jobs/job+1/story/', index: 4 };
 const graph = { pathname, search: '?tab=dag', hash: '', key: 'graph', state: { graphOrigin: origin } };
 const previous = window.history.state;
 try {
  window.history.replaceState({idx: 4}, '');
  expect(canPopGraphEntry(graph)).toBe(true);
  expect(canPopGraphEntry({...graph, pathname: '/project/team%20name/jobs/other'})).toBe(false);
  expect(canPopGraphEntry({...graph, pathname: '/project/other/jobs/job%2B1'})).toBe(false);
  expect(canPopGraphEntry({...graph, state: { graphOrigin: {...origin, path: `${pathname}/tree`} }})).toBe(false);
  expect(canPopGraphEntry({...graph, state: { graphOrigin: {...origin, index: '4'} }})).toBe(false);
  window.history.replaceState({idx: 5}, '');
  expect(canPopGraphEntry(graph)).toBe(false);
  window.history.replaceState({idx: 0}, '');
  expect(canPopGraphEntry({...graph, state: { graphOrigin: {...origin, index: 0} }})).toBe(false);
 } finally {
  window.history.replaceState(previous, '');
 }
});

it('DAG-09 routes known recipes to the story DAG and generic jobs to standalone', () => {
 expect(dagPath('t','j','recipe')).toBe('/project/t/jobs/j?tab=dag');
 expect(dagPath('t','j','generic')).toBe('/project/t/jobs/j/tree');
});
it.each(['/project/t/jobs/entry/tree','/project/t/jobs/entry?tab=dag'])('DAG-10 accepts entry destinations %s', value => expect(dagReturnPath(value,'t')).toBe(value));
it.each([
 '/t/jobs/entry?tab=dag',
 '/project/t/jobs/entry/story?tab=dag',
])('normalizes a DAG return alias %s to the canonical thread path', value => {
 expect(dagReturnPath(value,'t')).toBe('/project/t/jobs/entry?tab=dag');
});
it.each(['https://evil.test/project/t/jobs/j/tree','//evil.test/project/t/jobs/j/tree','/project/other/jobs/j/tree','/project/t/jobs/j?tab=summary','/project/t/jobs/j?tab=dag&other=1','/project/t/jobs/../tree','/project/t/jobs/%2e%2e/tree','/project/t/jobs/%2F/tree','/project/t/jobs/%/tree',null,{}])('DAG-10 rejects unsafe or unrelated return %s', value => expect(dagReturnPath(value,'t')).toBeUndefined());
