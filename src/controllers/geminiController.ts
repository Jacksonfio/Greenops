/**
 * GreenOps Gemini AI Controller
 * Handles interactive Copilot conversations, multi-turn tool-calling,
 * and AI sustainability advisories.
 */

import { Request, Response } from 'express';
import { runCopilotMultiTurn, generateAiSustainabilityAdvisory } from '../services/geminiService';
import { runDualAiConsensus } from '../services/dualAiConsensusService';
import { runMultimodalVisionAudit } from '../services/visionAuditService';
import { dispatchRealGitHubWorkflow } from '../services/githubRunnerService';

export async function handleCopilot(req: Request, res: Response): Promise<void> {
  const { prompt, mode = 'advisor', history = [] } = req.body;
  if (!prompt || typeof prompt !== 'string') {
    res.status(400).json({ error: 'Missing required string parameter: prompt' });
    return;
  }

  try {
    const result = await runCopilotMultiTurn(prompt, mode, history);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gemini Copilot execution error' });
  }
}

export async function handleAiOptimize(req: Request, res: Response): Promise<void> {
  try {
    const result = await generateAiSustainabilityAdvisory();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gemini AI optimization advisory error' });
  }
}

export async function handleDualAiConsensus(req: Request, res: Response): Promise<void> {
  try {
    const result = await runDualAiConsensus({
      ...(req.body || {}),
      edgeColo: (req.headers['cf-ray'] as string)?.split('-')[1] || 'LOCAL'
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Dual-AI Consensus execution error' });
  }
}

export async function handleVisionAudit(req: Request, res: Response): Promise<void> {
  const { imageBase64, mimeType, prompt } = req.body || {};
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    res.status(400).json({ error: 'Missing required string parameter: imageBase64' });
    return;
  }
  try {
    const result = await runMultimodalVisionAudit({ imageBase64, mimeType, prompt });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Multimodal vision audit error' });
  }
}

export async function handleGitHubDispatch(req: Request, res: Response): Promise<void> {
  const { owner, repo, workflowId, ref, commitSha, targetRegion, carbonIntensity, decision } = req.body || {};
  if (!repo || !targetRegion) {
    res.status(400).json({ error: 'Missing required parameters: repo and targetRegion' });
    return;
  }
  try {
    const result = await dispatchRealGitHubWorkflow({
      owner,
      repo,
      workflowId,
      ref,
      commitSha,
      targetRegion,
      carbonIntensity: Number(carbonIntensity ?? 25),
      decision: String(decision || 'REROUTED')
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'GitHub dispatch error' });
  }
}
