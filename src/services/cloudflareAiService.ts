/**
 * Cloudflare Workers AI Edge Inference Service
 * Provides serverless AI inference on Cloudflare's global edge network using `env.AI.run()`.
 * Works in tandem with Google Gemini 2.5 Flash for hybrid edge-to-cloud AI orchestration.
 */

import { AWS_REGIONS_CATALOG } from './regionalCarbonService';

export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export const WORKERS_AI_REASONING_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const WORKERS_AI_CLASSIFIER_MODEL = '@cf/meta/llama-3.1-8b-instruct';

export interface WorkersAiAdvisoryResult {
  provider: 'cloudflare-workers-ai' | 'deterministic-edge-fallback';
  model: string;
  recommendation: string;
  potentialSavingsKg: number;
  optimalRegion: string;
  actionableSteps: string[];
}

export interface WorkersAiClassificationResult {
  provider: 'cloudflare-workers-ai' | 'deterministic-edge-fallback';
  model: string;
  classification: 'EDGE_FAST_PATH' | 'REROUTE_CANDIDATE' | 'DEFER_TO_SOLAR_WINDOW';
  confidence: number;
  rationale: string;
}

function extractTextFromWorkersAiResponse(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.response === 'string') return obj.response;
    if (Array.isArray(obj.choices) && obj.choices[0] && typeof obj.choices[0] === 'object') {
      const msg = (obj.choices[0] as Record<string, unknown>).message as Record<string, unknown> | undefined;
      if (msg && typeof msg.content === 'string') return msg.content;
    }
  }
  return JSON.stringify(raw ?? {});
}

function parseJsonSafe<T>(text: string): T | null {
  try {
    const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    return JSON.parse(cleaned) as T;
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]) as T;
    } catch {
      return null;
    }
  }
}

/**
 * Generates a structured carbon-aware scheduling advisory via Cloudflare Workers AI.
 */
export async function runWorkersAiCarbonAdvisory(
  ai: WorkersAiBinding | undefined,
  params: {
    originRegion?: string;
    carbonIntensity?: number;
    threshold?: number;
    workloadType?: string;
    artifactSizeGb?: number;
  }
): Promise<WorkersAiAdvisoryResult> {
  const originRegion = params.originRegion || 'us-east-1';
  const threshold = params.threshold ?? 250;
  const currentIntensity = params.carbonIntensity ?? 412;

  const greenest = [...AWS_REGIONS_CATALOG].sort((a, b) => a.baseIntensity - b.baseIntensity)[0];
  const fallbackDelta = Math.max(0, currentIntensity - greenest.baseIntensity);
  const fallbackSavingsKg = Number(((fallbackDelta * 4.3125) / 1000).toFixed(2));

  if (!ai) {
    return {
      provider: 'deterministic-edge-fallback',
      model: WORKERS_AI_REASONING_MODEL,
      recommendation: `Route ${params.workloadType || 'CI/CD'} workload from ${originRegion} (${currentIntensity} gCO2/kWh) to ${greenest.awsRegion} (${greenest.baseIntensity} gCO2/kWh) to stay below the ${threshold} gCO2/kWh SLA threshold.`,
      potentialSavingsKg: fallbackSavingsKg,
      optimalRegion: greenest.awsRegion,
      actionableSteps: [
        `Dispatch runner ticket from ${originRegion} to ${greenest.awsRegion} (${greenest.regionName}).`,
        'Verify Pareto WAN egress cost ($0.02/GB) against $50/ton carbon abatement value.',
        'Record signed decision block in SHA-256 CSRD audit ledger.'
      ]
    };
  }

  try {
    const prompt = `You are GreenOps Edge AI running on Cloudflare Workers AI.
Evaluate this CI/CD workload:
- Origin Region: ${originRegion} (${currentIntensity} gCO2eq/kWh)
- Carbon Threshold: ${threshold} gCO2eq/kWh
- Workload Type: ${params.workloadType || 'standard-ci'}
- Artifact Size: ${params.artifactSizeGb ?? 2.5} GB
- Greenest Candidate Region: ${greenest.awsRegion} (${greenest.baseIntensity} gCO2eq/kWh, ${greenest.baseRenewable}% renewable)

Return ONLY valid JSON with keys:
"recommendation" (string), "potentialSavingsKg" (number), "optimalRegion" (string), "actionableSteps" (array of 3 concise strings).`;

    const raw = await ai.run(WORKERS_AI_REASONING_MODEL, {
      messages: [
        { role: 'system', content: 'You are a concise, deterministic carbon-aware DevOps scheduler. Respond with strict JSON only.' },
        { role: 'user', content: prompt }
      ],
      max_tokens: 450
    });

    const parsed = parseJsonSafe<Partial<WorkersAiAdvisoryResult>>(extractTextFromWorkersAiResponse(raw));
    if (parsed && parsed.recommendation && parsed.optimalRegion) {
      return {
        provider: 'cloudflare-workers-ai',
        model: WORKERS_AI_REASONING_MODEL,
        recommendation: parsed.recommendation,
        potentialSavingsKg: typeof parsed.potentialSavingsKg === 'number' ? parsed.potentialSavingsKg : fallbackSavingsKg,
        optimalRegion: parsed.optimalRegion,
        actionableSteps: Array.isArray(parsed.actionableSteps) && parsed.actionableSteps.length > 0
          ? parsed.actionableSteps.slice(0, 4).map(String)
          : [`Migrate workload to ${parsed.optimalRegion}`, 'Verify WAN egress Pareto check', 'Seal CSRD audit block']
      };
    }
  } catch (err) {
    console.warn('Workers AI advisory fallback triggered:', err instanceof Error ? err.message : String(err));
  }

  return {
    provider: 'deterministic-edge-fallback',
    model: WORKERS_AI_REASONING_MODEL,
    recommendation: `Route workload from ${originRegion} to ${greenest.awsRegion} (${greenest.baseIntensity} gCO2/kWh) for ${fallbackSavingsKg} kg CO2e savings.`,
    potentialSavingsKg: fallbackSavingsKg,
    optimalRegion: greenest.awsRegion,
    actionableSteps: [
      `Dispatch job to ${greenest.awsRegion}`,
      'Confirm artifact egress parity',
      'Append SHA-256 ledger block'
    ]
  };
}

/**
 * Fast edge classifier using Cloudflare Workers AI to categorize incoming CI/CD webhooks.
 */
export async function classifyWorkloadWithWorkersAi(
  ai: WorkersAiBinding | undefined,
  params: {
    repo: string;
    branch: string;
    slaTier: string;
    carbonIntensity: number;
    threshold: number;
  }
): Promise<WorkersAiClassificationResult> {
  const defaultClass: WorkersAiClassificationResult['classification'] =
    params.slaTier === 'P1_HOTFIX' || params.carbonIntensity <= params.threshold
      ? 'EDGE_FAST_PATH'
      : params.slaTier === 'P3_BATCH'
        ? 'DEFER_TO_SOLAR_WINDOW'
        : 'REROUTE_CANDIDATE';

  if (!ai) {
    return {
      provider: 'deterministic-edge-fallback',
      model: WORKERS_AI_CLASSIFIER_MODEL,
      classification: defaultClass,
      confidence: 0.94,
      rationale: `Classified ${params.repo}@${params.branch} (${params.slaTier}) at ${params.carbonIntensity} gCO2/kWh vs ${params.threshold} threshold.`
    };
  }

  try {
    const raw = await ai.run(WORKERS_AI_CLASSIFIER_MODEL, {
      messages: [
        {
          role: 'system',
          content: 'Classify CI/CD job routing into one of: EDGE_FAST_PATH, REROUTE_CANDIDATE, DEFER_TO_SOLAR_WINDOW. Return JSON: {"classification": "...", "confidence": 0.0-1.0, "rationale": "..."}.'
        },
        {
          role: 'user',
          content: JSON.stringify(params)
        }
      ],
      max_tokens: 180
    });

    const parsed = parseJsonSafe<Partial<WorkersAiClassificationResult>>(extractTextFromWorkersAiResponse(raw));
    if (
      parsed &&
      (parsed.classification === 'EDGE_FAST_PATH' ||
        parsed.classification === 'REROUTE_CANDIDATE' ||
        parsed.classification === 'DEFER_TO_SOLAR_WINDOW')
    ) {
      return {
        provider: 'cloudflare-workers-ai',
        model: WORKERS_AI_CLASSIFIER_MODEL,
        classification: parsed.classification,
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.9,
        rationale: parsed.rationale || `Workers AI classified as ${parsed.classification}`
      };
    }
  } catch (err) {
    console.warn('Workers AI classifier fallback triggered:', err instanceof Error ? err.message : String(err));
  }

  return {
    provider: 'deterministic-edge-fallback',
    model: WORKERS_AI_CLASSIFIER_MODEL,
    classification: defaultClass,
    confidence: 0.92,
    rationale: `Edge fallback classification for ${params.slaTier} at ${params.carbonIntensity} gCO2/kWh.`
  };
}

/**
 * Edge Copilot powered by Cloudflare Workers AI.
 */
export async function runWorkersAiCopilot(
  ai: WorkersAiBinding | undefined,
  params: { prompt: string; mode?: string; queueSize?: number; threshold?: number }
): Promise<{ provider: string; model: string; reply: string }> {
  if (!ai) {
    return {
      provider: 'deterministic-edge-fallback',
      model: WORKERS_AI_REASONING_MODEL,
      reply: `GreenOps Edge Copilot (${params.mode || 'devops_advisor'}): Current threshold is ${params.threshold ?? 250} gCO2/kWh with ${params.queueSize ?? 0} queued workloads. Recommend routing deferrable builds to eu-north-1 (25 gCO2/kWh) or us-west-2 (110 gCO2/kWh) when Pareto egress parity holds.`
    };
  }

  try {
    const raw = await ai.run(WORKERS_AI_REASONING_MODEL, {
      messages: [
        {
          role: 'system',
          content: `You are GreenOps Copilot running on Cloudflare Workers AI (${params.mode || 'devops_advisor'}). Give concise, technically accurate DevOps and carbon-aware CI/CD guidance.`
        },
        {
          role: 'user',
          content: `${params.prompt}\nContext: threshold=${params.threshold ?? 250} gCO2/kWh, queued=${params.queueSize ?? 0}.`
        }
      ],
      max_tokens: 550
    });

    const reply = extractTextFromWorkersAiResponse(raw).trim();
    if (reply) {
      return {
        provider: 'cloudflare-workers-ai',
        model: WORKERS_AI_REASONING_MODEL,
        reply
      };
    }
  } catch (err) {
    console.warn('Workers AI copilot fallback triggered:', err instanceof Error ? err.message : String(err));
  }

  return {
    provider: 'deterministic-edge-fallback',
    model: WORKERS_AI_REASONING_MODEL,
    reply: `GreenOps Edge Copilot: Recommend routing P2/P3 workloads to eu-north-1 (25 gCO2/kWh) while honoring P1_HOTFIX 0ms SLA overrides.`
  };
}
