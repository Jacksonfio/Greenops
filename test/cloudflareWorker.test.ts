import { describe, it, expect } from 'vitest';
import worker, { WorkerEnv } from '../src/worker';
import {
  runWorkersAiCarbonAdvisory,
  classifyWorkloadWithWorkersAi,
  runWorkersAiCopilot,
  WorkersAiBinding
} from '../src/services/cloudflareAiService';

function createMockWorkersAi(): WorkersAiBinding {
  return {
    async run(model: string) {
      if (model.includes('8b')) {
        return {
          response: JSON.stringify({
            classification: 'REROUTE_CANDIDATE',
            confidence: 0.96,
            rationale: 'Origin grid exceeds threshold; eu-north-1 hydro window is optimal.'
          })
        };
      }
      return {
        response: JSON.stringify({
          recommendation: 'Shift workload to eu-north-1 via Cloudflare edge dispatch.',
          potentialSavingsKg: 1.92,
          optimalRegion: 'eu-north-1',
          actionableSteps: [
            'Dispatch to eu-north-1 runner pool',
            'Validate Pareto WAN egress margin',
            'Seal SHA-256 CSRD audit block'
          ]
        })
      };
    }
  };
}

describe('Cloudflare Workers & Workers AI Integration', () => {
  it('runs Workers AI carbon advisory with structured output', async () => {
    const res = await runWorkersAiCarbonAdvisory(createMockWorkersAi(), {
      originRegion: 'ap-south-1',
      carbonIntensity: 710,
      threshold: 250,
      workloadType: 'docker-build'
    });

    expect(res.provider).toBe('cloudflare-workers-ai');
    expect(res.optimalRegion).toBe('eu-north-1');
    expect(res.potentialSavingsKg).toBe(1.92);
    expect(res.actionableSteps.length).toBeGreaterThan(0);
  });

  it('classifies CI/CD workloads on the edge with Workers AI', async () => {
    const res = await classifyWorkloadWithWorkersAi(createMockWorkersAi(), {
      repo: 'jackson/greenops-api',
      branch: 'main',
      slaTier: 'P2_FEATURE',
      carbonIntensity: 680,
      threshold: 250
    });

    expect(res.provider).toBe('cloudflare-workers-ai');
    expect(res.classification).toBe('REROUTE_CANDIDATE');
    expect(res.confidence).toBeGreaterThan(0.9);
  });

  it('handles Cloudflare Worker /api/health and /api/cloudflare/status', async () => {
    const env: WorkerEnv = {
      AI: createMockWorkersAi(),
      GEMINI_API_KEY: 'test-gemini-key'
    };

    const healthRes = await worker.fetch(new Request('https://greenops.workers.dev/api/health'), env);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as any;
    expect(healthJson.status).toBe('ok');
    expect(healthJson.aiEngines.cloudflareWorkersAi).toBe(true);
    expect(healthJson.aiEngines.googleGemini).toBe(true);

    const statusRes = await worker.fetch(new Request('https://greenops.workers.dev/api/cloudflare/status'), env);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as any;
    expect(statusJson.workersAiBound).toBe(true);
    expect(statusJson.hybridGeminiConfigured).toBe(true);
  });

  it('enqueues workloads in Cloudflare Worker with KV persistence and Workers AI classification', async () => {
    const kvStore = new Map<string, string>();
    const env: WorkerEnv = {
      AI: createMockWorkersAi(),
      GREENOPS_KV: {
        async get(key, type) {
          const val = kvStore.get(key);
          if (!val) return null;
          return type === 'json' ? JSON.parse(val) : val;
        },
        async put(key, value) {
          kvStore.set(key, value);
        }
      }
    };

    const enqueueReq = new Request('https://greenops.workers.dev/api/queue/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'greenops/edge-ci',
        branch: 'main',
        awsRegion: 'ap-south-1',
        slaTier: 'P2_FEATURE',
        artifactSizeGb: 2.0
      })
    });

    const res = await worker.fetch(enqueueReq, env);
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.status).toBe('enqueued');
    expect(json.item.workersAiClassification.provider).toBe('cloudflare-workers-ai');
    expect(json.ledgerBlock.currentHash).toHaveLength(64);
    expect(kvStore.has('greenops:state')).toBe(true);
  });

  it('serves /api/ai-optimize and /api/cloudflare/copilot via Workers AI', async () => {
    const env: WorkerEnv = { AI: createMockWorkersAi() };

    const optRes = await worker.fetch(
      new Request('https://greenops.workers.dev/api/ai-optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ originRegion: 'ap-south-1', carbonIntensity: 710, threshold: 250 })
      }),
      env
    );
    expect(optRes.status).toBe(200);
    const optJson = (await optRes.json()) as any;
    expect(optJson.provider).toBe('cloudflare-workers-ai');
    expect(optJson.optimalRegion).toBe('eu-north-1');

    const copilotRes = await runWorkersAiCopilot(undefined, {
      prompt: 'Summarize carbon savings',
      threshold: 250,
      queueSize: 3
    });
    expect(copilotRes.reply).toContain('GreenOps Edge Copilot');
  });

  it('executes 50/50 Dual-AI Consensus (Cloudflare Workers AI + Google Gemini) via /api/ai-consensus', async () => {
    const env: WorkerEnv = { AI: createMockWorkersAi() };
    const req = new Request('https://greenops.workers.dev/api/ai-consensus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'greenops/core-api',
        branch: 'main',
        originRegion: 'ap-south-1',
        slaTier: 'P2_FEATURE',
        threshold: 250,
        artifactSizeGb: 2.5
      })
    });

    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.agreementScore).toBeGreaterThanOrEqual(50);
    expect(json.cloudflareBranch.provider).toBe('cloudflare-workers-ai');
    expect(json.cloudflareBranch.optimalRegion).toBe('eu-north-1');
    expect(json.geminiBranch).toBeDefined();
    expect(json.consensusHash).toMatch(/^[a-f0-9]{64}$/);
    expect(json.estimatedSavingsKg).toBeGreaterThan(0);
    expect(json.consensusStatus).toMatch(/UNANIMOUS_GREEN_CONSENSUS|PARTIAL_CONVERGENCE|DIVERGENT_REVIEW_REQUIRED/);
  });

  it('supports /api/integrations/status and 1-click /api/queue/:id/override on Cloudflare Worker', async () => {
    const env: WorkerEnv = { AI: createMockWorkersAi(), GEMINI_API_KEY: 'test-key' };

    const intRes = await worker.fetch(new Request('https://greenops.workers.dev/api/integrations/status'), env);
    expect(intRes.status).toBe(200);
    const intJson = (await intRes.json()) as any;
    expect(intJson.cloudflareWorkers.workersAiBound).toBe(true);
    expect(intJson.gemini.configured).toBe(true);

    const enqRes = await worker.fetch(
      new Request('https://greenops.workers.dev/api/queue/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: 'greenops/edge-override', awsRegion: 'ap-south-1', slaTier: 'P2_FEATURE' })
      }),
      env
    );
    const enqJson = (await enqRes.json()) as any;
    expect(enqJson.ledgerBlock.carbonSavedKg).toBeGreaterThan(0);

    const ovrRes = await worker.fetch(
      new Request(`https://greenops.workers.dev/api/queue/${enqJson.item.id}/override`, { method: 'POST' }),
      env
    );
    expect(ovrRes.status).toBe(200);
    const ovrJson = (await ovrRes.json()) as any;
    expect(ovrJson.status).toBe('overridden');
    expect(ovrJson.item.decision).toBe('OVERRIDE');
  });

  it('executes Multimodal Vision Audit (/api/ai-vision-audit) and GitHub Runner Dispatch (/api/runner/github-dispatch)', async () => {
    const visionAi: WorkersAiBinding = {
      async run(model: string) {
        if (model.includes('vision')) {
          return { description: 'Detected multi-stage Dockerfile targeting us-east-1; recommend eu-north-1.' };
        }
        return { response: '{}' };
      }
    };

    const env: WorkerEnv = { AI: visionAi };
    const visionRes = await worker.fetch(
      new Request('https://greenops.workers.dev/api/ai-vision-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          mimeType: 'image/png',
          prompt: 'Audit this architecture diagram'
        })
      }),
      env
    );
    expect(visionRes.status).toBe(200);
    const visionJson = (await visionRes.json()) as any;
    expect(visionJson.executedLive).toBe(true);
    expect(visionJson.provider).toBe('cloudflare-workers-ai-vision');
    expect(visionJson.cloudflareAnalysis).toContain('Dockerfile');

    const ghRes = await worker.fetch(
      new Request('https://greenops.workers.dev/api/runner/github-dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: 'Jacksonfio/Greenops',
          targetRegion: 'eu-north-1',
          carbonIntensity: 25,
          decision: 'REROUTED'
        })
      }),
      env
    );
    expect(ghRes.status).toBe(200);
    const ghJson = (await ghRes.json()) as any;
    expect(ghJson.repository).toBe('Jacksonfio/Greenops');
    expect(ghJson.executedLive).toBe(false);
    expect(ghJson.error).toContain('GITHUB_TOKEN');
  });
});
