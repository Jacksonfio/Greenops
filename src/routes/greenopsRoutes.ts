/**
 * GreenOps Semantic Contract & Conformance Runner Routes
 */

import { Router } from 'express';
import { getConformance, solveContract } from '../controllers/greenopsController';

const router = Router();

router.get('/greenops/conformance', getConformance);
router.post('/greenops/solve', solveContract);

export default router;
