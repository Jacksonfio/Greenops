/**
 * Real GitHub Actions Runner & Commit Status Integration
 * Dispatches real GitHub Actions workflows (`workflow_dispatch`) and posts
 * real GitHub Commit Statuses when `GITHUB_TOKEN` is configured.
 * Works in both Node.js Express and Cloudflare Workers.
 */

export interface GitHubDispatchInput {
  owner?: string;
  repo: string;
  workflowId?: string;
  ref?: string;
  commitSha?: string;
  targetRegion: string;
  carbonIntensity: number;
  decision: string;
  token?: string;
}

export interface GitHubDispatchResult {
  executedLive: boolean;
  workflowDispatched: boolean;
  commitStatusUpdated: boolean;
  repository: string;
  workflowUrl?: string;
  error?: string;
}

export async function dispatchRealGitHubWorkflow(input: GitHubDispatchInput): Promise<GitHubDispatchResult> {
  const token = input.token || (typeof process !== 'undefined' ? process.env.GITHUB_TOKEN : undefined);
  const fullRepo = input.repo.includes('/') ? input.repo : `${input.owner || 'Jacksonfio'}/${input.repo}`;
  const workflowId = input.workflowId || 'carbon-aware-pipeline.yml';
  const ref = input.ref || 'main';

  if (!token) {
    return {
      executedLive: false,
      workflowDispatched: false,
      commitStatusUpdated: false,
      repository: fullRepo,
      error: 'GITHUB_TOKEN not configured; real GitHub Actions dispatch skipped.'
    };
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'GreenOps-Carbon-Scheduler/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json'
  };

  let workflowDispatched = false;
  let commitStatusUpdated = false;
  let errorMsg: string | undefined;

  // 1. Trigger real GitHub Actions workflow_dispatch
  try {
    const dispatchRes = await fetch(
      `https://api.github.com/repos/${fullRepo}/actions/workflows/${workflowId}/dispatches`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ref,
          inputs: {
            target_region: input.targetRegion,
            carbon_intensity: String(input.carbonIntensity),
            greenops_decision: input.decision
          }
        })
      }
    );
    workflowDispatched = dispatchRes.status === 204 || dispatchRes.ok;
    if (!workflowDispatched) {
      errorMsg = `GitHub workflow_dispatch HTTP ${dispatchRes.status}`;
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  }

  // 2. Post real GitHub Commit Status if a valid 40-char SHA is provided
  if (input.commitSha && /^[a-f0-9]{40}$/i.test(input.commitSha)) {
    try {
      const state = input.decision === 'QUEUE' ? 'pending' : 'success';
      const statusRes = await fetch(
        `https://api.github.com/repos/${fullRepo}/statuses/${input.commitSha}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            state,
            target_url: `https://github.com/${fullRepo}/actions`,
            description: `GreenOps: ${input.decision} -> ${input.targetRegion} (${input.carbonIntensity} gCO2/kWh)`,
            context: 'greenops/carbon-gate'
          })
        }
      );
      commitStatusUpdated = statusRes.ok;
    } catch {
      // Non-fatal if commit status fails
    }
  }

  return {
    executedLive: workflowDispatched || commitStatusUpdated,
    workflowDispatched,
    commitStatusUpdated,
    repository: fullRepo,
    workflowUrl: `https://github.com/${fullRepo}/actions/workflows/${workflowId}`,
    error: errorMsg
  };
}
