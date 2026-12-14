import express from 'express';
import { createLyricsController } from '../controllers/lyricsController.js';

export function createLyricsRouter({ lyricsService, searchService = null, config = {} }) {
  const router = express.Router();
  const controller = createLyricsController({ lyricsService, searchService, config });

  router.get('/', controller.getLyrics);
  router.get('/:trackId', controller.getLyricsByTrackId);

  return router;
}
