/**
 * Central API Router
 * Aggregates all modular route handlers under the /api namespace.
 */

import { Router } from 'express';
import queueRoutes from './queueRoutes';
import carbonRoutes from './carbonRoutes';
import geminiRoutes from './geminiRoutes';
import greenopsRoutes from './greenopsRoutes';
import systemRoutes from './systemRoutes';

const apiRouter = Router();

apiRouter.use(queueRoutes);
apiRouter.use(carbonRoutes);
apiRouter.use(geminiRoutes);
apiRouter.use(greenopsRoutes);
apiRouter.use(systemRoutes);

export default apiRouter;
