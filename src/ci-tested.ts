/**
 * Whether CI already tested the tree of a push to main. A batch's merge into main has the tree of
 * the batch's head, which its pull request run just tested. CI's `CI` job records the tree that it
 * checked out as a notice, and this finds a passed `CI` job of the same workflow, on a parent of
 * the pushed commit, whose one such notice names the pushed commit's tree.
 */

/** The push run that asks, and the GitHub API that it reads through. */
export interface Push {
  /** `GITHUB_API_URL`. */
  api: string;
  /** `GITHUB_REPOSITORY`, as `owner/name`. */
  repository: string;
  /** The pushed commit. */
  sha: string;
  /** The id of this workflow run, which names its workflow. */
  runId: string;
  token: string;
}

/** What the lookup found, and why. */
export interface Tested {
  tested: boolean;
  why: string;
}

/** The name of the job that runs CI's checks, in `.github/workflows/ci.yml`. */
export const ciJob = 'CI';

/** The title of the notice in which the `CI` job records the tree that it checked out. */
export const testedTreeTitle = 'Tested tree';

/** GitHub's largest page. */
export const pageSize = 100;

/** The fields of a commit that the lookup reads (Git database API). */
interface Commit {
  tree: { sha: string };
  parents: { sha: string }[];
}

/** The fields of a workflow run that the lookup reads. */
interface WorkflowRun {
  id: number;
  workflow_id: number;
  html_url: string;
}

/** The fields of a job that the lookup reads. */
interface Job {
  id: number;
  name: string;
  conclusion: string | null;
}

/** The fields of a check run annotation that the lookup reads. */
interface Annotation {
  title: string | null;
  message: string;
}

/** Whether `value` is an object, whose fields a guard can read. */
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Whether `value` is a list whose every item passes `isItem`. */
const isListOf = <T>(value: unknown, isItem: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.every(isItem);

const hasSha = (value: unknown): value is { sha: string } =>
  isObject(value) && typeof value.sha === 'string';

const isCommit = (value: unknown): value is Commit =>
  isObject(value) && hasSha(value.tree) && isListOf(value.parents, hasSha);

const isRun = (value: unknown): value is WorkflowRun =>
  isObject(value) &&
  typeof value.id === 'number' &&
  typeof value.workflow_id === 'number' &&
  typeof value.html_url === 'string';

const isRunList = (value: unknown): value is { workflow_runs: WorkflowRun[] } =>
  isObject(value) && isListOf(value.workflow_runs, isRun);

const isJob = (value: unknown): value is Job =>
  isObject(value) &&
  typeof value.id === 'number' &&
  typeof value.name === 'string' &&
  (typeof value.conclusion === 'string' || value.conclusion === null);

const isJobList = (value: unknown): value is { jobs: Job[] } =>
  isObject(value) && isListOf(value.jobs, isJob);

const isAnnotation = (value: unknown): value is Annotation =>
  isObject(value) &&
  (typeof value.title === 'string' || value.title === null) &&
  typeof value.message === 'string';

const isAnnotationList = (value: unknown): value is Annotation[] => isListOf(value, isAnnotation);

/**
 * A GET of `path` from the GitHub API. It fails on any answer but 200, and on a body that `isBody`
 * does not take.
 */
async function get<T>(
  push: Push,
  path: string,
  isBody: (body: unknown) => body is T,
  request: typeof fetch,
): Promise<T> {
  const response = await request(`${push.api}/repos/${push.repository}${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${push.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (response.status !== 200) {
    throw new Error(`GET ${path} answered ${response.status}`);
  }
  const body: unknown = await response.json();
  if (!isBody(body)) {
    throw new Error(`GET ${path} answered a body of the wrong shape`);
  }
  return body;
}

/** Each annotation on the check run `id`, a job's own id, through every page. */
async function annotations(push: Push, id: number, request: typeof fetch): Promise<Annotation[]> {
  const all: Annotation[] = [];
  for (let page = 1; ; page++) {
    const batch = await get(
      push,
      `/check-runs/${id}/annotations?per_page=${pageSize}&page=${page}`,
      isAnnotationList,
      request,
    );
    all.push(...batch);
    if (batch.length < pageSize) {
      return all;
    }
  }
}

/**
 * The trees that a passed `CI` job of `run` says that it tested. It says so in one notice, so
 * more than one means that a step forged one, and the run is not trusted.
 */
async function testedTrees(push: Push, run: WorkflowRun, request: typeof fetch): Promise<string[]> {
  const { jobs } = await get(
    push,
    `/actions/runs/${run.id}/jobs?filter=latest&per_page=${pageSize}`,
    isJobList,
    request,
  );
  const ci = jobs.find((job) => job.name === ciJob && job.conclusion === 'success');
  if (ci === undefined) {
    return [];
  }
  return (await annotations(push, ci.id, request))
    .filter((annotation) => annotation.title === testedTreeTitle)
    .map((annotation) => annotation.message);
}

/**
 * Whether a passed run of this workflow tested the pushed commit's tree. It looks only at runs on
 * the pushed commit's parents: a batch's merge has the batch's head as a parent. Any failure of the
 * lookup answers no, so CI runs its checks.
 */
export async function testedAlready(push: Push, request: typeof fetch): Promise<Tested> {
  try {
    const { workflow_id: workflow } = await get(
      push,
      `/actions/runs/${push.runId}`,
      isRun,
      request,
    );
    const commit = await get(push, `/git/commits/${push.sha}`, isCommit, request);
    const tree = commit.tree.sha;
    for (const parent of commit.parents) {
      const { workflow_runs: runs } = await get(
        push,
        `/actions/workflows/${workflow}/runs?head_sha=${parent.sha}&status=success&per_page=${pageSize}`,
        isRunList,
        request,
      );
      for (const run of runs) {
        const trees = await testedTrees(push, run, request);
        if (trees.length === 1 && trees[0] === tree) {
          return { tested: true, why: `Tree ${tree} passed its checks in ${run.html_url}.` };
        }
      }
    }
    return { tested: false, why: `No passed run of this workflow tested tree ${tree}.` };
  } catch (error) {
    return { tested: false, why: `The lookup failed. ${String(error)}.` };
  }
}
