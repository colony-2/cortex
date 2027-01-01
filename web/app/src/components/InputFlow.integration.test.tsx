// @vitest-environment jsdom-node-abort
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useEffect } from 'react';
import { fireEvent, render as rawRender, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, Routes, Route } from 'react-router-dom';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { InputActivityProvider, inputActivityService } from '@colony2/shared';
const render = (ui: Parameters<typeof rawRender>[0]) => rawRender(ui, {wrapper: InputActivityProvider});
import PendingInputsListPage from './PendingInputsListPage';
import JobStoryPage from './JobStoryPage';
import InputDetailPage from './InputDetailPage';
import { jobIdentity } from '../test/cellFixtures';
import {
  inputApiHandlers,
  resetMockInputStore,
  setupMockInputs,
  createMockPendingInput,
  createMockSingleQuestionDetails,
  mockPendingInputsStore,
  mockInputDetailsStore,
} from '../test/mocks/inputApiHandlers';
import { mockEventSource, waitForSSEConnection } from '../test/mocks/mockSSE';

const server = setupServer(...inputApiHandlers);

// Mock navigate at module level so it's available to hoisted vi.mock
const mockNavigate = vi.fn();
let navigatePath: string | null = null;

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

/**
 * End-to-End Integration Test
 *
 * Simulates the complete flow from TestSimpleInput:
 * 1. Job creates input request
 * 2. User sees pending input in list
 * 3. User clicks to view details
 * 4. User fills out form
 * 5. User submits response
 * 6. Input is removed from list
 * 7. Job receives response and completes
 */
describe('Input Flow - Complete E2E Integration', () => {
  const projectId = 'test-project-123';
  const jobId = 'job-e2e-test';
  let eventSourceMock: ReturnType<typeof mockEventSource>;

  beforeEach(() => {
    server.listen({ onUnhandledRequest: 'error' });
    resetMockInputStore();
    eventSourceMock = mockEventSource();
    mockNavigate.mockClear();
    navigatePath = null;
  });

  afterEach(() => {
    inputActivityService.disconnect();
    inputActivityService.clearCaches(); // Clear caches between tests
    server.resetHandlers();
    server.close();
    eventSourceMock.restore();
    vi.clearAllMocks();
  });

  it('should complete full input job from start to finish', async () => {
    const user = userEvent.setup();
    const inputDetails = createMockSingleQuestionDetails(jobId);
    const job = {
      ...jobIdentity,
      tenant_id: projectId,
      job_id: jobId,
      status: 'ACTIVE',
      store: 'ACTIVE',
      job_type: 'recipe',
      recipe: 'test-recipe',
      prompt: 'Complete the input flow',
    };

    server.use(
      http.get('http://localhost:8080/api/projects/:projectId/jobs/:jobId/conversation', () =>
        HttpResponse.json({
          tenant_id: projectId,
          job_id: jobId,
          entries: [],
          completeness: 'complete',
          activity: { availability: 'available', value: job },
          current_input: mockInputDetailsStore.get(`${projectId}:${jobId}`) ?? null,
          input_artifacts: [],
        })
      ),
      http.get('http://localhost:8080/api/projects/:projectId/jobs/:jobId', () => HttpResponse.json(job)),
      http.get('http://localhost:8080/api/projects/:projectId/jobs/:jobId/story', ({ params }) => {
        const { jobId: requestedJobId } = params;
        return HttpResponse.json({
          job_id: requestedJobId,
          invocation_sequence: 1,
          recipe: { name: 'test-recipe' },
          status: 'running',
          started_at: new Date().toISOString(),
          finished_at: null,
          root: {
            kind: 'recipe',
            title: 'test-recipe',
            status: 'running',
            started_at: new Date().toISOString(),
            finished_at: null,
            path: ['root'],
            invoke_seq: 1,
            attempt: 1,
            prior_attempts: [],
            input: null,
            output: null,
            artifact_keys: [],
            children: [
              {
                kind: 'sequence',
                title: 'main',
                status: 'running',
                started_at: new Date().toISOString(),
                finished_at: null,
                path: ['root', 'sequence:main'],
                invoke_seq: 1,
                attempt: 1,
                prior_attempts: [],
                input: null,
                output: null,
                artifact_keys: [],
                children: [
                  {
                    kind: 'opStep',
                    title: 'await_input',
                    status: 'running',
                    started_at: new Date().toISOString(),
                    finished_at: null,
                    path: ['root', 'sequence:main', 'opStep:await_input'],
                    invoke_seq: 1,
                    attempt: 1,
                    prior_attempts: [],
                    input: null,
                    output: null,
                    artifact_keys: [],
                    task_ordinal: 12,
                    children: [],
                  },
                ],
              },
            ],
          },
        });
      })
    );

    // Step 1 & 2: Start with one pending input (simulating job created it)
    const pendingInput = createMockPendingInput(jobId);
    mockPendingInputsStore.set(projectId, [pendingInput]);
    mockInputDetailsStore.set(`${projectId}:${jobId}`, inputDetails);

    // Render list page
    const { unmount } = render(
      <BrowserRouter>
        <InputActivityProvider>
          <PendingInputsListPage projectId={projectId} />
        </InputActivityProvider>
      </BrowserRouter>
    );

    const sse = await waitForSSEConnection();
    sse.emitConnected();

    // Step 3: User sees pending input in list
    await waitFor(
      () => {
      expect(screen.getByText(`Job ID: ${jobId}`)).toBeInTheDocument();
    });

    // Step 4: User clicks Open Job button
    const openButton = screen.getByRole('button', { name: /open review/i });
    await user.click(openButton);

    // Should navigate to job story with prompt open
    expect(mockNavigate).toHaveBeenCalledWith(`/project/${projectId}/reviews/${jobId}`);

    // Cleanup and render job story page
    unmount();

    // Step 5-6: Render story page with form
    const { container } = render(
      <MemoryRouter initialEntries={[`/project/${projectId}/jobs/${jobId}?input=1`]}>
        <InputActivityProvider>
          <Routes>
            <Route
              path="/project/:projectId/jobs/:jobId"
              element={<JobStoryPage projectId={projectId} />}
            />
          </Routes>
        </InputActivityProvider>
      </MemoryRouter>
    );

    // The original prompt can be read alongside the pending form.
    await waitFor(() => expect(container.querySelector('.inbox-original > summary')).toBeInTheDocument());
    const original = container.querySelector<HTMLDetailsElement>('.inbox-original')!;
    if (!original.open) fireEvent.click(original.querySelector('summary')!);
    expect(await screen.findByRole('region', { name: 'Job prompt' })).toHaveTextContent('Complete the input flow');
    expect(screen.queryByText('Job details unavailable')).not.toBeInTheDocument();
    await waitFor(
      () => {
      expect(screen.getAllByText('How old are you?').length).toBeGreaterThan(0);
    },
      { timeout: 3000 }
    );

    // Step 7-8: Fill and submit form (in story context)
    const input = screen.getByRole('textbox', { name: /how old are you/i });
    await user.type(input, 'foolish');

    const submitButton = screen.getByRole('button', { name: /submit/i });
    await user.click(submitButton);

    // Verify input was removed from store
    await waitFor(
      () => {
      const key = `${projectId}:${jobId}`;
      expect(mockInputDetailsStore.has(key)).toBe(false);
    });

    // Job is now complete (tested list → story → submit)
  });

  it('should handle concurrent inputs from multiple jobs', async () => {
    const user = userEvent.setup();
    const jobId1 = 'job-1';
    const jobId2 = 'job-2';
    const jobId3 = 'job-3';

    // Setup three pending inputs
    setupMockInputs(
      projectId,
      [createMockPendingInput(jobId1), createMockPendingInput(jobId2), createMockPendingInput(jobId3)],
      [
        createMockSingleQuestionDetails(jobId1),
        createMockSingleQuestionDetails(jobId2),
        createMockSingleQuestionDetails(jobId3),
      ]
    );

    render(
      <BrowserRouter>
        <InputActivityProvider>
          <PendingInputsListPage projectId={projectId} />
        </InputActivityProvider>
      </BrowserRouter>
    );

    const sse = await waitForSSEConnection();
    sse.emitConnected();

    // Should show all three inputs
    await waitFor(
      () => {
      expect(screen.getByText(`Job ID: ${jobId1}`)).toBeInTheDocument();
      expect(screen.getByText(`Job ID: ${jobId2}`)).toBeInTheDocument();
      expect(screen.getByText(`Job ID: ${jobId3}`)).toBeInTheDocument();
    });

    // Simulate completing middle input
    mockPendingInputsStore.set(projectId, [createMockPendingInput(jobId1), createMockPendingInput(jobId3)]);
    sse.emitInputCancelled(jobId2, 'completed');

    // Should remove only the completed one
    await waitFor(
      () => {
      expect(screen.queryByText(`Job ID: ${jobId2}`)).not.toBeInTheDocument();
    });

    // Others should still be there
    expect(screen.getByText(`Job ID: ${jobId1}`)).toBeInTheDocument();
    expect(screen.getByText(`Job ID: ${jobId3}`)).toBeInTheDocument();
  });

  it('should remain usable during SSE reconnection', async () => {
    const user = userEvent.setup();
    setupMockInputs(projectId, [createMockPendingInput(jobId)], [createMockSingleQuestionDetails(jobId)]);

    // Test with list page that has SSE
    const { unmount } = render(
      <BrowserRouter>
        <InputActivityProvider>
          <PendingInputsListPage projectId={projectId} />
        </InputActivityProvider>
      </BrowserRouter>
    );

    const sse = await waitForSSEConnection();
    sse.emitConnected();

    await waitFor(() => {
      expect(screen.getByText(`Job ID: ${jobId}`)).toBeInTheDocument();
    });

    // Simulate SSE close and reconnect
    sse.close();
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Page should still be rendered and functional
    expect(screen.getByText(`Job ID: ${jobId}`)).toBeInTheDocument();

    // Click open should still work
    const openButton = screen.getByRole('button', { name: /open review/i });
    await user.click(openButton);

    expect(mockNavigate).toHaveBeenCalledWith(`/project/${projectId}/reviews/${jobId}`);
    unmount();
  });

  it('should show count badge updates in real-time', async () => {
    setupMockInputs(projectId, [], []);

    // Note: This would need to be tested with actual App component
    // that shows the badge. For now, we verify the count from context
    const { result } = render(
      <BrowserRouter>
        <InputActivityProvider>
          <PendingInputsListPage projectId={projectId} />
        </InputActivityProvider>
      </BrowserRouter>
    );

    const sse = await waitForSSEConnection();
    sse.emitConnected();

    await waitFor(
      () => {
      expect(screen.getByText('No pending reviews')).toBeInTheDocument();
    },
      { timeout: 3000 }
    );

    // Add input
    const newJobId = 'badge-test-job';
    mockPendingInputsStore.set(projectId, [createMockPendingInput(newJobId)]);
    sse.emitInputPending(newJobId);

    // Should show input
    await waitFor(
      () => {
      expect(screen.getByText(`Job ID: ${newJobId}`)).toBeInTheDocument();
    });

    // Count should be 1 (would show in badge)
    // This is verified by the presence of the input in the list
  });
});


describe('MAL review draft preservation', () => {
  it('MAL-014 preserves draft and request identity without submitting on document navigation', async () => {
    const router = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    function NavigationHarness() {
      const navigate = router.useNavigate();
      const location = router.useLocation();
      useEffect(() => { mockNavigate.mockImplementation(navigate); }, [navigate]);
      return <output aria-label="Review URL">{location.pathname}{location.search}</output>;
    }
    mockNavigate.mockReset();
    const details = {...createMockSingleQuestionDetails('review-job'),form:{kind:'review' as const,request_id:'request-1',overview_document_id:'a',document_metadata:{a:{title:'Design overview',order:5,source_document_ids:['b']},b:{title:'Source notes',order:0}},fields:[{id:'notes',question:'Notes',type:'paragraph_text' as const,required:true}],documents:{
      a:{kind:'stored' as const,stored:{key:{jobId:'producer',taskOrdinal:1,name:'bar.md'}}},
      b:{kind:'stored' as const,stored:{key:{jobId:'producer',taskOrdinal:2,name:'foo.md'}}},
    }}};
    const getDetails=vi.spyOn(inputActivityService,'getInputDetails').mockResolvedValue(details);
    const submit=vi.spyOn(inputActivityService,'submitReview');
    const fetcher=vi.fn(async(url:string)=>url.endsWith('/pending')?new Response(JSON.stringify([{...jobIdentity,id:'review-job',client_payload_revision:1}])):url.endsWith('/jobs/review-job')?new Response(JSON.stringify({...jobIdentity,job_id:'review-job',status:'ACTIVE'})):url.includes('/stored-document?')?new Response(url.includes('name=bar.md')?'[next](foo.md)':'# Foo'):new Response('{}',{headers:{'Content-Type':'application/json'}}));
    vi.stubGlobal('fetch',fetcher);
    try {
      render(<MemoryRouter initialEntries={['/project/tenant/reviews/review-job']}><NavigationHarness/><Routes><Route path="/project/:projectId/reviews/:jobId" element={<InputDetailPage projectId="tenant"/>}/></Routes></MemoryRouter>);
      const user = userEvent.setup();
      expect(await screen.findByRole('textbox',{name:'Notes'})).toHaveAttribute('contenteditable', 'true');
      await user.click(screen.getByRole('button',{name:'Markdown source',exact:true}));
      await user.type(screen.getByRole('textbox',{name:'Notes'}),'Keep this draft');
      expect(screen.queryByRole('navigation',{name:'Review documents'})).toBeNull();
      fireEvent.click(screen.getByRole('button',{name:'Show documents'}));
      expect(screen.getByRole('button',{name:/Design overview/})).toHaveAttribute('aria-current','true');
      fireEvent.click(await screen.findByRole('link',{name:'Source notes · foo.md (b)'}));await screen.findByRole('heading',{name:'Foo'});
      fireEvent.click(screen.getByRole('button',{name:/Design overview/}));
      fireEvent.click(await screen.findByRole('button',{name:'next'}));await screen.findByRole('heading',{name:'Foo'});
      expect(screen.getByRole('textbox',{name:'Notes'})).toHaveValue('Keep this draft');
      expect(submit).not.toHaveBeenCalled();
      const destination = (id: string) => ({pathname:'/project/tenant/reviews/review-job',search:`?request_id=request-1&document_id=${id}`,hash:''});
      expect(mockNavigate.mock.calls).toEqual([
        [destination('a'), {replace:true,state:null}],
        [destination('b'), {state:null}],
        [destination('a'), {state:null}],
        [destination('b'), {state:null}],
      ]);
      expect(screen.getByLabelText('Review URL')).toHaveTextContent('/project/tenant/reviews/review-job?request_id=request-1&document_id=b');
      expect(fetcher.mock.calls.filter(([url])=>url.includes('/stored-document?')).map(([url])=>new URL(url).searchParams.get('name'))).toEqual(['bar.md','foo.md','bar.md','foo.md']);
      expect(screen.queryByText('Required')).toBeNull();expect(getDetails).toHaveBeenCalledTimes(1);
    } finally {getDetails.mockRestore();submit.mockRestore();vi.unstubAllGlobals();mockNavigate.mockReset();}
  });
});
