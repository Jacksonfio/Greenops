/**
 * GreenOps Dual-AI Carbon Consensus Engine (50/50 Cloudflare Workers AI + Google Gemini 2.5 Flash)
 *
 * Runs independent edge inference (Cloudflare Workers AI) and autonomous tool-calling
 * (Google Gemini 2.5 Flash) in parallel, compares their regional routing & SLA decisions,
 * and produces a verifiable consensus verdict with automatic cross-provider failover.
 */

import {
  runWorkersAiCarbonAdvisory,
  classifyWorkloadWithWorkersAi,
  WorkersAiBinding,
  WORKERS_AI_REASONING_MODEL
} from './cloudflareAiService';
import {
  proposeCandidateRerouting,
  EnqueueWorkloadContext
} from './geminiService';
import { getServerSideRegionIntensity } from './regionalCarbonService';
import { SlaTier, evaluateCrossRegionMigration } from './carbonDecisionEngine';

async function sha256Hex(payload: string): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface DualAiConsensusInput {
  repo?: string;
  branch?: string;
  originRegion?: string;
  slaTier?: SlaTier;
  threshold?: number;
  artifactSizeGb?: number;
  edgeColo?: string;
}

export interface DualAiConsensusResult {
  consensusStatus: 'UNANIMOUS_GREEN_CONSENSUS' | 'PARTIAL_CONVERGENCE' | 'DIVERGENT_REVIEW_REQUIRED';
  agreementScore: number; // 0 - 100
  selectedRegion: string;
  recommendedAction: 'PROCEED' | 'REROUTE' | 'DEFER_LOCAL' | 'P1_BYPASS';
  estimatedSavingsKg: number;
  edgeColo: string;
  cloudflareBranch: {
    provider: string;
    model: string;
    classification: string;
    optimalRegion: string;
    potentialSavingsKg: number;
    recommendation: string;
    latencyMs: number;
  };
  geminiBranch: {
    provider: string;
    model: string;
    action: string;
    optimalRegion: string;
    toolCallsExecuted: number;
    reasoning: string;
    latencyMs: number;
  };
  arbitrationSummary: string;
  consensusHash: string;
  timestamp: string;
}

export async function runDualAiConsensus(
  input: DualAiConsensusInput,
  aiBinding?: WorkersAiBinding
): Promise<DualAiConsensusResult> {
  const repo = input.repo || 'greenops/core-api';
  const branch = input.branch || 'main';
  const originRegion = input.originRegion || 'ap-south-1';
  const slaTier: SlaTier = input.slaTier || 'P2_FEATURE';
  const threshold = input.threshold ?? 250;
  const artifactSizeGb = input.artifactSizeGb ?? 2.5;
  const edgeColo = input.edgeColo || 'EDGE';

  const telemetry = await getServerSideRegionIntensity(originRegion);

  const cfStart = Date.now();
  const cfPromise = (async () => {
    const [classification, advisory] = await Promise.all([
      classifyWorkloadWithWorkersAi(aiBinding, {
        repo,
        branch,
        slaTier,
        carbonIntensity: telemetry.intensity,
        threshold
      }),
      runWorkersAiCarbonAdvisory(aiBinding, {
        originRegion,
        carbonIntensity: telemetry.intensity,
        threshold,
        workloadType: `${repo}:${slaTier}`,
        artifactSizeGb
      })
    ]);
    return {
      classification,
      advisory,
      latencyMs: Math.max(1, Date.now() - cfStart)
    };
  })();

  const geminiStart = Date.now();
  const geminiCtx: EnqueueWorkloadContext = {
    workloadId: `consensus-${Date.now()}`,
    repo,
    branch,
    commitSha: 'dual-ai-consensus',
    originRegion,
    carbonIntensity: telemetry.intensity,
    threshold,
    slaTier,
    artifactSizeGb
  };

  const geminiPromise = proposeCandidateRerouting(geminiCtx).then((res) => ({
    res,
    latencyMs: Math.max(1, Date.now() - geminiStart)
  }));

  const [cfOut, geminiOut] = await Promise.all([cfPromise, geminiPromise]);

  const cfRegion = cfOut.advisory.optimalRegion;
  const geminiRegion = geminiOut.res.candidateRegion || originRegion;

  // Compute 50/50 agreement score
  let agreementScore = 50;
  if (cfRegion === geminiRegion) {
    agreementScore += 35;
  } else if (
    (cfRegion.startsWith('eu-') && geminiRegion.startsWith('eu-')) ||
    (cfRegion.startsWith('us-') && geminiRegion.startsWith('us-'))
  ) {
    agreementScore += 20;
  }

  const cfWantsReroute = cfOut.classification.classification === 'REROUTE_CANDIDATE';
  const geminiWantsReroute = Boolean(geminiOut.res.proposed && geminiOut.res.egressAllowed);
  if (cfWantsReroute === geminiWantsReroute) {
    agreementScore += 15;
  }

  agreementScore = Math.min(100, Math.max(0, agreementScore));

  let consensusStatus: DualAiConsensusResult['consensusStatus'] = 'PARTIAL_CONVERGENCE';
  if (agreementScore >= 85) {
    consensusStatus = 'UNANIMOUS_GREEN_CONSENSUS';
  } else if (agreementScore < 65) {
    consensusStatus = 'DIVERGENT_REVIEW_REQUIRED';
  }

  const geminiAction = geminiOut.res.proposed
    ? geminiOut.res.egressAllowed
      ? 'REROUTE'
      : 'HOLD_FOR_SOLAR_WINDOW'
    : 'PROCEED';

  let recommendedAction: DualAiConsensusResult['recommendedAction'] = 'REROUTE';
  if (slaTier === 'P1_HOTFIX') {
    recommendedAction = 'P1_BYPASS';
  } else if (telemetry.intensity <= threshold) {
    recommendedAction = 'PROCEED';
  } else if (!geminiOut.res.egressAllowed) {
    recommendedAction = 'DEFER_LOCAL';
  }

  const selectedRegion =
    recommendedAction === 'PROCEED' || recommendedAction === 'P1_BYPASS' || recommendedAction === 'DEFER_LOCAL'
      ? originRegion
      : geminiRegion || cfRegion;

  const targetIntensity =
    selectedRegion === geminiRegion
      ? geminiOut.res.candidateIntensity
      : telemetry.intensity;

  const paretoEval =
    selectedRegion !== originRegion
      ? evaluateCrossRegionMigration({
          originRegion,
          originIntensity: telemetry.intensity,
          targetRegion: selectedRegion,
          targetIntensity,
          artifactSizeGb,
          computeHours: 1.5
        })
      : null;

  const estimatedSavingsKg = paretoEval
    ? Number(paretoEval.netCarbonSavedKg.toFixed(3))
    : cfOut.advisory.potentialSavingsKg;

  const timestamp = new Date().toISOString();
  const consensusHash = await sha256Hex(
    JSON.stringify({
      repo,
      originRegion,
      selectedRegion,
      cfRegion,
      geminiRegion,
      agreementScore,
      estimatedSavingsKg,
      timestamp
    })
  );

  const arbitrationSummary =
    consensusStatus === 'UNANIMOUS_GREEN_CONSENSUS'
      ? `Both Cloudflare Workers AI (${cfOut.advisory.provider}) and Google Gemini 2.5 Flash (${geminiOut.res.modeStatus}) independently converged on ${selectedRegion} (${agreementScore}% consensus).`
      : `Cloudflare Workers AI proposed ${cfRegion} while Gemini 2.5 Flash proposed ${geminiRegion}; Pareto + SLA tie-breaker selected ${selectedRegion} (${agreementScore}% convergence).`;

  return {
    consensusStatus,
    agreementScore,
    selectedRegion,
    recommendedAction,
    estimatedSavingsKg,
    edgeColo,
    cloudflareBranch: {
      provider: cfOut.advisory.provider,
      model: WORKERS_AI_REASONING_MODEL,
      classification: cfOut.classification.classification,
      optimalRegion: cfRegion,
      potentialSavingsKg: cfOut.advisory.potentialSavingsKg,
      recommendation: cfOut.advisory.recommendation,
      latencyMs: cfOut.latencyMs
    },
    geminiBranch: {
      provider: geminiOut.res.modeStatus === 'LIVE' ? 'google-gemini-live' : 'gemini-deterministic-fallback',
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      action: geminiAction,
      optimalRegion: geminiRegion,
      toolCallsExecuted: geminiOut.res.toolsExecuted.length,
      reasoning: geminiOut.res.reasoning,
      latencyMs: geminiOut.latencyMs
    },
    arbitrationSummary,
    consensusHash,
    timestamp
  };
}
