import { describe, expect, it } from 'vite-plus/test';
import { ciJob, pageSize, testedAlready, testedTreeTitle } from './ci-tested.ts';
import type { Push } from './ci-tested.ts';

/** A made-up push run: a batch's merge into main. */
const push: Push = {
  api: 'https://api.example.test',
  repository: 'example/repo',
  sha: 'merge',
  runId: '900',
  token: 'token-1',
};

/** The tree of the merge, and of the batch's head. */
const tree = 'tree-batch';

/** The workflow of the push run, and of the runs that the lookup may trust. */
const workflow = 42;

/** The query of the passed runs of the workflow on `sha`. */
const runsOn = (sha: string) =>
  `/actions/workflows/${workflow}/runs?head_sha=${sha}&status=success&per_page=${pageSize}`;

/** The query of a run's latest jobs. */
const jobsOf = (run: number) => `/actions/runs/${run}/jobs?filter=latest&per_page=${pageSize}`;

/** The query of one page of a check run's annotations. */
const annotationsOf = (job: number, page = 1) =>
  `/check-runs/${job}/annotations?per_page=${pageSize}&page=${page}`;

/** The notice in which a CI job records the tree that it checked out. */
const notice = (message: string) => ({ title: testedTreeTitle, message });

/** A lint warning, as any other annotation on a CI job. */
const warning = { title: 'Lint', message: 'Unused import.' };

/**
 * The GitHub API of a batch's merge (parents `main` and `head`), whose pull request run 7 on the
 * batch's head has a CI job, 70, beside the job that ran before it.
 */
function batchMerge(conclusion: string | null, notes: object[]): Map<string, unknown> {
  return new Map<string, unknown>([
    ['/actions/runs/900', { id: 900, workflow_id: workflow, html_url: 'https://runs.test/900' }],
    ['/git/commits/merge', { tree: { sha: tree }, parents: [{ sha: 'main' }, { sha: 'head' }] }],
    [runsOn('main'), { workflow_runs: [] }],
    [
      runsOn('head'),
      { workflow_runs: [{ id: 7, workflow_id: workflow, html_url: 'https://runs.test/7' }] },
    ],
    [
      jobsOf(7),
      {
        jobs: [
          { id: 71, name: 'Still current', conclusion: 'success' },
          { id: 70, name: ciJob, conclusion },
        ],
      },
    ],
    [annotationsOf(70), notes],
  ]);
}

/** A fake GitHub API that answers each path from `answers`, and 404 for any other. */
function fakeApi(answers: Map<string, unknown>, status = 200) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const prefix = `${push.api}/repos/${push.repository}`;
  const request: typeof fetch = async (input, init) => {
    const { url } = new Request(input);
    requests.push({ url, init });
    const answer = answers.get(url.slice(prefix.length));
    return answer === undefined
      ? new Response('{"message":"Not Found"}', { status: 404 })
      : new Response(JSON.stringify(answer), { status });
  };
  return { request, requests };
}

describe('testedAlready', () => {
  it('trusts a passed CI job on a parent whose one notice names the pushed tree', async () => {
    const api = fakeApi(batchMerge('success', [warning, notice(tree)]));
    expect(await testedAlready(push, api.request)).toEqual({
      tested: true,
      why: `Tree ${tree} passed its checks in https://runs.test/7.`,
    });
  });

  it('only reads from GitHub, with the run token', async () => {
    const api = fakeApi(batchMerge('success', [notice(tree)]));
    await testedAlready(push, api.request);
    for (const { init } of api.requests) {
      expect(init?.method).toBeUndefined();
      expect(init?.body).toBeUndefined();
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-1' });
    }
  });

  it('does not trust a run that tested a different tree', async () => {
    const api = fakeApi(batchMerge('success', [notice('tree-other')]));
    expect(await testedAlready(push, api.request)).toEqual({
      tested: false,
      why: `No passed run of this workflow tested tree ${tree}.`,
    });
  });

  it('does not trust a run whose CI job was skipped or failed', async () => {
    for (const conclusion of ['skipped', 'failure', null]) {
      const api = fakeApi(batchMerge(conclusion, [notice(tree)]));
      expect(await testedAlready(push, api.request)).toMatchObject({ tested: false });
      expect(api.requests.map(({ url }) => url)).not.toContain(
        `${push.api}/repos/${push.repository}${annotationsOf(70)}`,
      );
    }
  });

  it('does not trust a CI job with no notice of its tree', async () => {
    const api = fakeApi(batchMerge('success', [warning]));
    expect(await testedAlready(push, api.request)).toMatchObject({ tested: false });
  });

  it('does not trust a CI job with a second notice, which a step forged', async () => {
    const api = fakeApi(batchMerge('success', [notice(tree), notice(tree)]));
    expect(await testedAlready(push, api.request)).toMatchObject({ tested: false });
  });

  it('reads every page of the annotations', async () => {
    const answers = batchMerge(
      'success',
      Array.from({ length: pageSize }, () => warning),
    );
    answers.set(annotationsOf(70, 2), [notice(tree)]);
    expect(await testedAlready(push, fakeApi(answers).request)).toMatchObject({ tested: true });
  });

  it('answers no when no run of the workflow passed on a parent', async () => {
    const answers = batchMerge('success', [notice(tree)]);
    answers.set(runsOn('head'), { workflow_runs: [] });
    expect(await testedAlready(push, fakeApi(answers).request)).toEqual({
      tested: false,
      why: `No passed run of this workflow tested tree ${tree}.`,
    });
  });

  it('answers no when GitHub answers a body of the wrong shape', async () => {
    const shapes: [string, unknown][] = [
      ['/actions/runs/900', { id: 900, workflow_id: '42', html_url: 'https://runs.test/900' }],
      ['/git/commits/merge', { tree: { sha: tree }, parents: [{ sha: 7 }] }],
      ['/git/commits/merge', { tree: null, parents: [] }],
      [runsOn('head'), { workflow_runs: [{ id: 7, workflow_id: workflow }] }],
      [jobsOf(7), { jobs: [{ id: 70, name: ciJob, conclusion: 1 }] }],
      [jobsOf(7), { jobs: [{ id: 70, name: ciJob }] }],
      [annotationsOf(70), [{ title: 3, message: tree }]],
      [annotationsOf(70), [{ title: null, message: null }]],
      [annotationsOf(70), { message: tree }],
    ];
    for (const [path, body] of shapes) {
      const answers = batchMerge('success', [notice(tree)]);
      answers.set(path, body);
      expect(await testedAlready(push, fakeApi(answers).request)).toEqual({
        tested: false,
        why: `The lookup failed. Error: GET ${path} answered a body of the wrong shape.`,
      });
    }
  });

  it('answers no, and says why, when GitHub refuses a request', async () => {
    const answers = batchMerge('success', [notice(tree)]);
    answers.delete(jobsOf(7));
    expect(await testedAlready(push, fakeApi(answers).request)).toEqual({
      tested: false,
      why: `The lookup failed. Error: GET ${jobsOf(7)} answered 404.`,
    });
    expect(
      await testedAlready(push, fakeApi(batchMerge('success', []), 500).request),
    ).toMatchObject({
      tested: false,
      why: 'The lookup failed. Error: GET /actions/runs/900 answered 500.',
    });
  });
});
