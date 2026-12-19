/**
 * GreenOps Gemini 2.5 Flash AI Copilot & Optimization Routes
 */

import { Router } from 'express';
import { handleCopilot, handleAiOptimize, handleDualAiConsensus, handleVisionAudit, handleGitHubDispatch } from '../controllers/geminiController';

const router = Router();

router.post('/gemini/copilot', handleCopilot);
router.post('/ai-optimize', handleAiOptimize);
router.post('/ai-consensus', handleDualAiConsensus);
router.post('/ai-vision-audit', handleVisionAudit);
router.post('/runner/github-dispatch', handleGitHubDispatch);

export default router;
