import express from 'express';
import { createSearchController } from '../controllers/searchController.js';

export function createSearchRouter({ searchService, config }) {
  const router = express.Router();
  const controller = createSearchController({ searchService, config });

  router.get('/', controller.search);

  return router;
}
