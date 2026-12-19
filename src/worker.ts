/**
 * GreenOps Unified Cloudflare Worker Entrypoint
 * Combines static React SPA hosting (Workers Assets), REST API routing,
 * Cloudflare Workers AI (edge inference), optional Cloudflare KV persistence,
 * and Google Gemini 2.5 Flash autonomous tool calling on one unified platform.
 */

import {
  getAllRegionsTelemetry,
  getServerSideRegionIntensity
} from './services/regionalCarbonService';
import {
  decideDeployment,
  evaluateCrossRegionMigration,
  SlaTier
} from './services/carbonDecisionEngine';
import {
  AuditLedger,
  CSRD_SCOPE3_CATEGORY,
  LedgerBlock
} from './services/auditLedger';
import {
  runWorkersAiCarbonAdvisory,
  classifyWorkloadWithWorkersAi,
  runWorkersAiCopilot,
  WorkersAiBinding,
  WORKERS_AI_REASONING_MODEL,
  WORKERS_AI_CLASSIFIER_MODEL
} from './services/cloudflareAiService';
import {
  generateAiSustainabilityAdvisory,
  proposeCandidateRerouting,
  runCopilotMultiTurn
} from './services/geminiService';
import {
  runGreenOpsConformanceRunner,
  solveGreenOpsDecision,
  SolveDecisionInput
} from './contracts/greenopsContract';
import { runDualAiConsensus, DualAiConsensusInput } from './services/dualAiConsensusService';
import { runMultimodalVisionAudit, VisionAuditInput } from './services/visionAuditService';
import { dispatchRealGitHubWorkflow, GitHubDispatchInput } from './services/githubRunnerService';

export interface WorkerKvNamespace {
  get(key: string, type?: 'text' | 'json'): Promise<any>;
  put(key: string, value: string): Promise<void>;
}

export interface WorkerFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  AI?: WorkersAiBinding;
  ASSETS?: WorkerFetcher;
  GREENOPS_KV?: WorkerKvNamespace;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ELECTRICITY_API_KEY?: string;
  GITHUB_TOKEN?: string;
  DEMO_MODE?: string;
}

interface EdgeState {
  threshold: number;
  queue: Array<Record<string, unknown>>;
  ledger: LedgerBlock[];
}

const memoryEdgeState: EdgeState = {
  threshold: 250,
  queue: [],
  ledger: []
};

async function loadEdgeState(env: WorkerEnv): Promise<EdgeState> {
  if (!env.GREENOPS_KV) return memoryEdgeState;
  try {
    const stored = await env.GREENOPS_KV.get('greenops:state', 'json');
    if (stored && typeof stored === 'object') {
      return {
        threshold: typeof stored.threshold === 'number' ? stored.threshold : 250,
        queue: Array.isArray(stored.queue) ? stored.queue : [],
        ledger: Array.isArray(stored.ledger) ? stored.ledger : []
      };
    }
  } catch (err) {
    console.warn('KV read fallback:', err instanceof Error ? err.message : String(err));
  }
  return memoryEdgeState;
}

async function saveEdgeState(env: WorkerEnv, state: EdgeState): Promise<void> {
  memoryEdgeState.threshold = state.threshold;
  memoryEdgeState.queue = state.queue;
  memoryEdgeState.ledger = state.ledger;
  if (!env.GREENOPS_KV) return;
  try {
    await env.GREENOPS_KV.put('greenops:state', JSON.stringify(state));
  } catch (err) {
    console.warn('KV write fallback:', err instanceof Error ? err.message : String(err));
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-hub-signature-256',
      'X-GreenOps-Runtime': 'Cloudflare-Workers'
    }
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-hub-signature-256'
        }
      });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const cfColo = (request as Request & { cf?: { colo?: string } }).cf?.colo || 'EDGE';

    // Sync runtime env vars for shared Gemini & Electricity Maps services
    if (typeof process !== 'undefined' && process.env) {
      if (env.GEMINI_API_KEY) process.env.GEMINI_API_KEY = env.GEMINI_API_KEY;
      if (env.GEMINI_MODEL) process.env.GEMINI_MODEL = env.GEMINI_MODEL;
      if (env.ELECTRICITY_API_KEY) process.env.ELECTRICITY_API_KEY = env.ELECTRICITY_API_KEY;
    }

    try {
      // 1. Health & Unified Platform Status
      if (path === '/health' || path === '/healthz' || path === '/api/health') {
        return jsonResponse({
          status: 'ok',
          service: 'GreenOps CI/CD Carbon Scheduler',
          version: '1.0.0',
          runtime: 'Cloudflare Workers + Workers AI + Google Gemini',
          edgeColo: cfColo,
          aiEngines: {
            cloudflareWorkersAi: Boolean(env.AI),
            googleGemini: Boolean(env.GEMINI_API_KEY)
          },
          timestamp: new Date().toISOString()
        });
      }

      if (path === '/api/cloudflare/status') {
        return jsonResponse({
          platform: 'Cloudflare Workers',
          edgeColo: cfColo,
          workersAiBound: Boolean(env.AI),
          kvBound: Boolean(env.GREENOPS_KV),
          assetsBound: Boolean(env.ASSETS),
          models: {
            reasoning: WORKERS_AI_REASONING_MODEL,
            classifier: WORKERS_AI_CLASSIFIER_MODEL
          },
          hybridGeminiConfigured: Boolean(env.GEMINI_API_KEY),
          status: 'OPERATIONAL'
        });
      }

      if (path === '/api/gemini/status') {
        return jsonResponse({
          configured: Boolean(env.GEMINI_API_KEY),
          model: env.GEMINI_MODEL || 'gemini-2.5-flash',
          workersAiFallbackReady: Boolean(env.AI),
          tools: [
            'inspectRegionalGridTelemetry',
            'evaluateWanEgressVeto',
            'dispatchWorkloadMigration',
            'escalateP1Hotfix',
            'evaluateCrossRegionMigration',
            'queryRegionalGridTelemetry',
            'inspectPersistentWorkloadQueue',
            'dispatchWorkloadNow'
          ]
        });
      }

      if (path === '/api/integrations/status' && request.method === 'GET') {
        return jsonResponse({
          timestamp: new Date().toISOString(),
          runtime: 'Cloudflare Workers Unified Edge',
          edgeColo: cfColo,
          cloudflareWorkers: {
            platform: 'Cloudflare Workers + Workers AI',
            workersAiBound: Boolean(env.AI),
            kvBound: Boolean(env.GREENOPS_KV),
            assetsBound: Boolean(env.ASSETS),
            status: 'OPERATIONAL'
          },
          gemini: {
            mode: env.GEMINI_API_KEY ? 'LIVE' : 'SANDBOX',
            configured: Boolean(env.GEMINI_API_KEY),
            model: env.GEMINI_MODEL || 'gemini-2.5-flash',
            criticalPathToolCalling: true
          },
          electricityMaps: {
            provider: 'Electricity Maps v3 + Diurnal GSF Baseline',
            mode: env.ELECTRICITY_API_KEY ? 'LIVE' : 'CALIBRATED_BASELINE',
            configured: true,
            status: 'OPERATIONAL'
          }
        });
      }

      // 2. Regional Carbon Telemetry
      if (path === '/api/carbon/all-regions' && request.method === 'GET') {
        const telemetry = await getAllRegionsTelemetry();
        return jsonResponse({ ...telemetry, edgeColo: cfColo });
      }

      // 3. Queue & Hybrid Edge-AI + Gemini Orchestration
      if (path === '/api/queue' && request.method === 'GET') {
        const state = await loadEdgeState(env);
        return jsonResponse({
          threshold: state.threshold,
          queue: state.queue,
          storage: env.GREENOPS_KV ? 'cloudflare-kv' : 'edge-memory'
        });
      }

      if (path === '/api/settings/threshold' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { threshold?: number };
        const val = Number(body.threshold);
        if (!Number.isFinite(val) || val < 50 || val > 1000) {
          return jsonResponse({ error: 'Threshold must be between 50 and 1000 gCO2eq/kWh' }, 400);
        }
        const state = await loadEdgeState(env);
        state.threshold = val;
        await saveEdgeState(env, state);
        return jsonResponse({ status: 'updated', threshold: val });
      }

      if (path === '/api/queue/enqueue' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          repo?: string;
          branch?: string;
          awsRegion?: string;
          slaTier?: SlaTier;
          artifactSizeGb?: number;
          includeAiAdvice?: boolean;
        };

        const state = await loadEdgeState(env);
        const repo = body.repo || 'greenops/sample-service';
        const branch = body.branch || 'main';
        const awsRegion = body.awsRegion || 'us-east-1';
        const slaTier: SlaTier = body.slaTier || 'P2_FEATURE';
        const artifactSizeGb = body.artifactSizeGb ?? 2.5;

        const telemetry = await getServerSideRegionIntensity(awsRegion);
        const decisionResult = decideDeployment({
          carbonIntensity: telemetry.intensity,
          threshold: state.threshold,
          slaTier
        });

        // Edge classification via Cloudflare Workers AI
        const workersAiClassification = await classifyWorkloadWithWorkersAi(env.AI, {
          repo,
          branch,
          slaTier,
          carbonIntensity: telemetry.intensity,
          threshold: state.threshold
        });

        let migrationCandidate: unknown = null;
        if (decisionResult.decision === 'QUEUE') {
          const allTelemetry = await getAllRegionsTelemetry();
          const greenest = [...allTelemetry.regions].sort((a, b) => a.carbonIntensity - b.carbonIntensity)[0];
          if (greenest && greenest.awsRegion !== awsRegion) {
            migrationCandidate = evaluateCrossRegionMigration({
              originRegion: awsRegion,
              originIntensity: telemetry.intensity,
              targetRegion: greenest.awsRegion,
              targetIntensity: greenest.carbonIntensity,
              artifactSizeGb,
              computeHours: 1.5
            });
          }
        }

        const workloadId = `cf-job-${Date.now()}`;

        // Optional Gemini 2.5 Flash deep tool-calling orchestration when key is present
        let geminiOrchestration: unknown = null;
        if (body.includeAiAdvice && env.GEMINI_API_KEY && decisionResult.decision === 'QUEUE') {
          geminiOrchestration = await proposeCandidateRerouting({
            workloadId,
            repo,
            branch,
            commitSha: 'edge-cf-commit',
            originRegion: awsRegion,
            carbonIntensity: telemetry.intensity,
            threshold: state.threshold,
            slaTier,
            artifactSizeGb
          });
        }
        const item = {
          id: workloadId,
          repo,
          branch,
          awsRegion,
          carbonIntensity: telemetry.intensity,
          threshold: state.threshold,
          slaTier,
          decision: decisionResult.decision,
          status: decisionResult.status,
          reason: decisionResult.reason,
          edgeColo: cfColo,
          workersAiClassification,
          migrationCandidate,
          geminiOrchestration,
          createdAt: new Date().toISOString()
        };

        state.queue.unshift(item);
        const computedSavedKg =
          migrationCandidate && typeof (migrationCandidate as { netCarbonSavedKg?: number }).netCarbonSavedKg === 'number'
            ? Number((migrationCandidate as { netCarbonSavedKg: number }).netCarbonSavedKg.toFixed(3))
            : 0;
        const computedEgressCost =
          migrationCandidate && typeof (migrationCandidate as { egressCostUsd?: number }).egressCostUsd === 'number'
            ? Number((migrationCandidate as { egressCostUsd: number }).egressCostUsd.toFixed(2))
            : 0;
        const ledger = new AuditLedger(state.ledger);
        const block = await ledger.appendBlock({
          deploymentId: workloadId,
          repo,
          decision: decisionResult.decision,
          carbonIntensity: telemetry.intensity,
          carbonSavedKg: computedSavedKg,
          costUsd: computedEgressCost,
          csrdScope3Category: CSRD_SCOPE3_CATEGORY
        });
        state.ledger = ledger.getChain();
        await saveEdgeState(env, state);

        return jsonResponse({ status: 'enqueued', item, ledgerBlock: block });
      }

      // 3b. 1-Click Self-Serve SLA Override on Cloudflare Edge
      const overrideMatch = path.match(/^\/api\/queue\/([^/]+)\/override$/);
      if (overrideMatch && request.method === 'POST') {
        const targetId = overrideMatch[1];
        const state = await loadEdgeState(env);
        const item = state.queue.find((q) => q.id === targetId);
        if (!item) {
          return jsonResponse({ error: `Workload ${targetId} not found in edge queue` }, 404);
        }
        item.decision = 'OVERRIDE';
        item.status = 'DEPLOYED';
        item.reason = '1-Click Self-Serve SLA Override approved at Cloudflare Edge';

        const ledger = new AuditLedger(state.ledger);
        const block = await ledger.appendBlock({
          deploymentId: targetId,
          repo: String(item.repo || 'greenops/service'),
          decision: 'OVERRIDE',
          carbonIntensity: Number(item.carbonIntensity || 0),
          carbonSavedKg: 0,
          costUsd: 0,
          csrdScope3Category: CSRD_SCOPE3_CATEGORY
        });
        state.ledger = ledger.getChain();
        await saveEdgeState(env, state);
        return jsonResponse({ status: 'overridden', item, ledgerBlock: block });
      }

      // 4. Unified AI Optimize (Cloudflare Workers AI + Google Gemini)
      if (path === '/api/ai-optimize' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          provider?: 'cloudflare' | 'gemini' | 'hybrid';
          originRegion?: string;
          carbonIntensity?: number;
          threshold?: number;
          workloadType?: string;
          artifactSizeGb?: number;
        };
        const provider = body.provider || (env.AI ? 'cloudflare' : 'gemini');

        if (provider === 'gemini' && env.GEMINI_API_KEY) {
          const geminiResult = await generateAiSustainabilityAdvisory();
          return jsonResponse({
            provider: 'google-gemini',
            model: env.GEMINI_MODEL || 'gemini-2.5-flash',
            ...geminiResult
          });
        }

        const workersAiResult = await runWorkersAiCarbonAdvisory(env.AI, body);
        return jsonResponse(workersAiResult);
      }

      // 4b. 50/50 Dual-AI Consensus (Cloudflare Workers AI + Google Gemini 2.5 Flash)
      if (path === '/api/ai-consensus' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as DualAiConsensusInput;
        const consensus = await runDualAiConsensus({ ...body, edgeColo: cfColo }, env.AI);
        return jsonResponse(consensus);
      }

      // 4c. Real Multimodal Vision Audit (Gemini 2.5 Flash + Cloudflare Workers AI Vision)
      if (path === '/api/ai-vision-audit' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Partial<VisionAuditInput>;
        if (!body.imageBase64) {
          return jsonResponse({ error: 'Missing required field: imageBase64' }, 400);
        }
        const visionRes = await runMultimodalVisionAudit(
          { imageBase64: body.imageBase64, mimeType: body.mimeType, prompt: body.prompt },
          { geminiApiKey: env.GEMINI_API_KEY, aiBinding: env.AI }
        );
        return jsonResponse(visionRes);
      }

      // 4d. Real GitHub Actions Runner Dispatch & Commit Status
      if (path === '/api/runner/github-dispatch' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Partial<GitHubDispatchInput>;
        if (!body.repo || !body.targetRegion) {
          return jsonResponse({ error: 'Missing required fields: repo and targetRegion' }, 400);
        }
        const ghRes = await dispatchRealGitHubWorkflow({
          owner: body.owner,
          repo: body.repo,
          workflowId: body.workflowId,
          ref: body.ref,
          commitSha: body.commitSha,
          targetRegion: body.targetRegion,
          carbonIntensity: Number(body.carbonIntensity ?? 25),
          decision: String(body.decision || 'REROUTED'),
          token: env.GITHUB_TOKEN
        });
        return jsonResponse(ghRes);
      }

      // 5. Unified Copilot (Workers AI + Gemini)
      if ((path === '/api/gemini/copilot' || path === '/api/cloudflare/copilot') && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          prompt?: string;
          mode?: string;
          provider?: 'cloudflare' | 'gemini';
        };
        const state = await loadEdgeState(env);
        const useCloudflare =
          path === '/api/cloudflare/copilot' || body.provider === 'cloudflare' || (Boolean(env.AI) && !env.GEMINI_API_KEY);

        if (useCloudflare) {
          const result = await runWorkersAiCopilot(env.AI, {
            prompt: body.prompt || 'How can we reduce our CI/CD carbon footprint?',
            mode: body.mode,
            queueSize: state.queue.length,
            threshold: state.threshold
          });
          return jsonResponse({ ...result, edgeColo: cfColo });
        }

        const copilotRes = await runCopilotMultiTurn(
          body.prompt || 'How can we optimize our CI/CD carbon footprint?',
          body.mode || 'advisor'
        );
        return jsonResponse({
          provider: 'google-gemini',
          model: env.GEMINI_MODEL || 'gemini-2.5-flash',
          ...copilotRes
        });
      }

      // 6. Audit Ledger & Conformance
      if (path === '/api/ledger' && request.method === 'GET') {
        const state = await loadEdgeState(env);
        const ledger = new AuditLedger(state.ledger);
        const verification = await ledger.verifyChain();
        return jsonResponse({
          blocks: state.ledger,
          verification
        });
      }

      if (path === '/api/greenops/conformance' && request.method === 'GET') {
        return jsonResponse(runGreenOpsConformanceRunner());
      }

      if (path === '/api/greenops/solve' && request.method === 'POST') {
        const input = (await request.json()) as SolveDecisionInput;
        return jsonResponse(solveGreenOpsDecision(input));
      }

      // 7. Serve React SPA Static Assets from Cloudflare Workers Assets
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: 'Not Found', path }, 404);
    } catch (err) {
      return jsonResponse(
        {
          error: 'Worker Execution Error',
          message: err instanceof Error ? err.message : String(err)
        },
        500
      );
    }
  }
};
